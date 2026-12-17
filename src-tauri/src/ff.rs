//! FFmpeg / ffprobe 进程封装：定位可执行文件、运行（进度 + 取消 + stderr 收集）、探测。
//!
//! 所有参数都以数组形式传给子进程（无 shell），文件名里的空格/中文/引号天然安全；
//! 唯一需要关心转义的是 -vf 滤镜串和 concat 清单，它们只由 `media` 模块里的数值拼出。

use std::collections::VecDeque;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::Duration;

use serde_json::Value;
use tokio::io::{AsyncBufReadExt, AsyncReadExt, BufReader};
use tokio::process::Command;
use tokio::sync::Notify;

/// 取消令牌：标记 + 唤醒正在等待的子进程
#[derive(Clone, Default)]
pub struct Cancel {
    flag: Arc<AtomicBool>,
    notify: Arc<Notify>,
}

impl Cancel {
    pub fn new() -> Self {
        Self::default()
    }
    pub fn cancel(&self) {
        self.flag.store(true, Ordering::SeqCst);
        self.notify.notify_waiters();
    }
    pub fn is_cancelled(&self) -> bool {
        self.flag.load(Ordering::SeqCst)
    }
    pub fn check(&self) -> Result<(), FfError> {
        if self.is_cancelled() {
            Err(FfError::cancelled())
        } else {
            Ok(())
        }
    }
}

/// 任务失败信息：message 给用户看，details 是 ffmpeg stderr 尾部（可展开）
#[derive(Debug, Clone)]
pub struct FfError {
    pub message: String,
    pub details: String,
    pub cancelled: bool,
}

impl FfError {
    pub fn msg(m: impl Into<String>) -> Self {
        Self { message: m.into(), details: String::new(), cancelled: false }
    }
    pub fn cancelled() -> Self {
        Self { message: "CANCELLED".into(), details: String::new(), cancelled: true }
    }
}

impl std::fmt::Display for FfError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(&self.message)
    }
}

impl From<std::io::Error> for FfError {
    fn from(e: std::io::Error) -> Self {
        FfError::msg(e.to_string())
    }
}

#[derive(Clone, Debug)]
pub struct Ff {
    pub ffmpeg: PathBuf,
    pub ffprobe: PathBuf,
}

const EXE: &str = if cfg!(windows) { ".exe" } else { "" };

impl Ff {
    /// 依次查找：安装目录 resources/bin → 项目根 bin/（开发）→ 系统 PATH
    pub fn locate(resource_dir: Option<PathBuf>) -> Self {
        let mut dirs: Vec<PathBuf> = Vec::new();
        if let Some(r) = resource_dir {
            dirs.push(r.join("bin"));
        }
        dirs.push(PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("..").join("bin"));
        for d in dirs {
            let f = d.join(format!("ffmpeg{EXE}"));
            let p = d.join(format!("ffprobe{EXE}"));
            if f.is_file() && p.is_file() {
                return Self { ffmpeg: f, ffprobe: p };
            }
        }
        Self { ffmpeg: PathBuf::from(format!("ffmpeg{EXE}")), ffprobe: PathBuf::from(format!("ffprobe{EXE}")) }
    }

    pub fn command(program: &Path) -> Command {
        let mut c = Command::new(program);
        c.stdin(Stdio::null()).kill_on_drop(true);
        #[cfg(windows)]
        {
            // CREATE_NO_WINDOW：不弹黑色控制台窗口
            c.creation_flags(0x0800_0000);
        }
        c
    }

    /// 运行 ffmpeg。`args` 不含 -hide_banner/-y/-progress，由这里统一加。
    /// on_time 收到的是已处理的输出时间（秒）。
    pub async fn run<F>(&self, args: &[String], cancel: &Cancel, mut on_time: F) -> Result<(), FfError>
    where
        F: FnMut(f64) + Send,
    {
        cancel.check()?;
        let mut cmd = Self::command(&self.ffmpeg);
        cmd.args(["-hide_banner", "-nostdin", "-y", "-nostats", "-progress", "pipe:1"]);
        cmd.args(args);
        cmd.stdout(Stdio::piped()).stderr(Stdio::piped());
        let mut child = cmd.spawn().map_err(|e| FfError::msg(format!("无法启动 ffmpeg: {e}")))?;
        adopt(&child);

        let stdout = child.stdout.take().expect("stdout piped");
        let stderr = child.stderr.take().expect("stderr piped");

        // stderr 只保留尾部，避免长任务占用大量内存
        let err_task = tokio::spawn(async move {
            let mut tail: VecDeque<String> = VecDeque::new();
            let mut lines = BufReader::new(stderr).lines();
            while let Ok(Some(l)) = lines.next_line().await {
                if tail.len() >= 60 {
                    tail.pop_front();
                }
                tail.push_back(l);
            }
            tail.into_iter().collect::<Vec<_>>().join("\n")
        });

        let mut out_lines = BufReader::new(stdout).lines();
        let status = loop {
            // notify_waiters 只唤醒正在等待者；两轮 select 之间到达的取消靠标记兜底
            if cancel.is_cancelled() {
                let _ = child.kill().await;
                return Err(FfError::cancelled());
            }
            tokio::select! {
                line = out_lines.next_line() => {
                    match line {
                        Ok(Some(l)) => {
                            if let Some(v) = l.strip_prefix("out_time_us=").or_else(|| l.strip_prefix("out_time_ms=")) {
                                if let Ok(us) = v.trim().parse::<i64>() {
                                    if us >= 0 { on_time(us as f64 / 1_000_000.0); }
                                }
                            }
                        }
                        // stdout 关闭：等进程退出（仍可被取消）
                        _ => {
                            if cancel.is_cancelled() {
                                let _ = child.kill().await;
                                return Err(FfError::cancelled());
                            }
                            tokio::select! {
                                s = child.wait() => break s?,
                                _ = cancel.notify.notified() => {
                                    let _ = child.kill().await;
                                    return Err(FfError::cancelled());
                                }
                            }
                        }
                    }
                }
                _ = cancel.notify.notified() => {
                    let _ = child.kill().await;
                    return Err(FfError::cancelled());
                }
            }
        };

        let details = err_task.await.unwrap_or_default();
        if cancel.is_cancelled() {
            return Err(FfError::cancelled());
        }
        if status.success() {
            Ok(())
        } else {
            let last = details.lines().rev().find(|l| !l.trim().is_empty()).unwrap_or("").trim().to_string();
            let message = if last.is_empty() { format!("ffmpeg 退出码 {}", status.code().unwrap_or(-1)) } else { last };
            Err(FfError { message, details, cancelled: false })
        }
    }

    /// 运行 ffmpeg 并把 stdout 全部读成字节（用于抓取单帧图片）
    pub async fn capture(&self, args: &[String], timeout: Duration) -> Result<Vec<u8>, FfError> {
        let mut cmd = Self::command(&self.ffmpeg);
        cmd.args(["-hide_banner", "-nostdin", "-loglevel", "error"]);
        cmd.args(args);
        cmd.stdout(Stdio::piped()).stderr(Stdio::piped());
        let mut child = cmd.spawn().map_err(|e| FfError::msg(format!("无法启动 ffmpeg: {e}")))?;
        adopt(&child);
        let mut stdout = child.stdout.take().expect("stdout piped");
        let mut stderr = child.stderr.take().expect("stderr piped");
        let work = async {
            let mut out = Vec::new();
            let mut err = Vec::new();
            let (a, b) = tokio::join!(stdout.read_to_end(&mut out), stderr.read_to_end(&mut err));
            a?;
            b?;
            let st = child.wait().await?;
            Ok::<_, std::io::Error>((st, out, err))
        };
        match tokio::time::timeout(timeout, work).await {
            Err(_) => Err(FfError::msg("ffmpeg 超时")),
            Ok(Err(e)) => Err(e.into()),
            Ok(Ok((st, out, err))) => {
                if st.success() && !out.is_empty() {
                    Ok(out)
                } else {
                    let details = String::from_utf8_lossy(&err).to_string();
                    let message = details.lines().last().unwrap_or("ffmpeg 失败").to_string();
                    Err(FfError { message, details, cancelled: false })
                }
            }
        }
    }

    /// 短命令（自检/硬件探测）：只看退出码，带超时
    pub async fn quick_ok(&self, program: &Path, args: &[&str], timeout: Duration) -> bool {
        let mut cmd = Self::command(program);
        cmd.args(args).stdout(Stdio::null()).stderr(Stdio::null());
        let Ok(mut child) = cmd.spawn() else { return false };
        adopt(&child);
        match tokio::time::timeout(timeout, child.wait()).await {
            Ok(Ok(st)) => st.success(),
            _ => {
                let _ = child.kill().await;
                false
            }
        }
    }

    pub async fn version(&self) -> Result<String, String> {
        let out = Self::command(&self.ffmpeg)
            .args(["-hide_banner", "-version"])
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .output()
            .await
            .map_err(|e| e.to_string())?;
        if !out.status.success() {
            // 0xC0000135 = STATUS_DLL_NOT_FOUND
            let code = out.status.code().unwrap_or(-1);
            return Err(if code as u32 == 0xC000_0135 {
                "ffmpeg 缺少依赖的 DLL（0xC0000135）".to_string()
            } else {
                format!("ffmpeg 退出码 {code}")
            });
        }
        Ok(String::from_utf8_lossy(&out.stdout).lines().next().unwrap_or("").to_string())
    }

    pub async fn probe(&self, input: &Path) -> Result<Value, FfError> {
        let out = Self::command(&self.ffprobe)
            .args(["-v", "error", "-print_format", "json", "-show_format", "-show_streams"])
            .arg(input)
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .output()
            .await
            .map_err(|e| FfError::msg(format!("无法启动 ffprobe: {e}")))?;
        if !out.status.success() {
            let details = String::from_utf8_lossy(&out.stderr).to_string();
            // 只给用户看最后一行摘要；完整输出放 details
            let message = details.lines().rev().find(|l| !l.trim().is_empty()).unwrap_or("无法识别的文件").trim().to_string();
            return Err(FfError { message, details, cancelled: false });
        }
        serde_json::from_slice(&out.stdout).map_err(|e| FfError::msg(format!("ffprobe 输出解析失败: {e}")))
    }
}

/// 把 ffmpeg 子进程放进一个 Job Object（KILL_ON_JOB_CLOSE）：本应用退出或崩溃时句柄关闭，
/// 系统会连带结束仍在运行的 ffmpeg，避免残留进程继续占 CPU、写文件。
/// 注意只收子进程、不收应用自身：WebView2 的浏览器进程需要脱离父进程的 Job，否则建窗口会被拒绝。
#[cfg(windows)]
pub fn adopt(child: &tokio::process::Child) {
    use std::sync::OnceLock;
    use windows_sys::Win32::System::JobObjects::*;
    static JOB: OnceLock<usize> = OnceLock::new();
    let job = *JOB.get_or_init(|| unsafe {
        let job = CreateJobObjectW(std::ptr::null(), std::ptr::null());
        if job.is_null() {
            return 0;
        }
        let mut info: JOBOBJECT_EXTENDED_LIMIT_INFORMATION = std::mem::zeroed();
        info.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
        SetInformationJobObject(
            job,
            JobObjectExtendedLimitInformation,
            &info as *const _ as *const _,
            std::mem::size_of::<JOBOBJECT_EXTENDED_LIMIT_INFORMATION>() as u32,
        );
        // 句柄故意不关闭：随进程结束而关闭，触发 KILL_ON_JOB_CLOSE
        job as usize
    });
    if job == 0 {
        return;
    }
    if let Some(h) = child.raw_handle() {
        unsafe {
            AssignProcessToJobObject(job as _, h as _);
        }
    }
}

#[cfg(not(windows))]
pub fn adopt(_child: &tokio::process::Child) {}
