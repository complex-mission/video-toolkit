//! settings.json：合并写入（渲染端只更新关心的字段）；首次启动从 1.x（Electron）迁移。

use std::path::{Path, PathBuf};
use std::sync::Mutex;

use serde_json::{Map, Value};

pub struct Settings {
    path: PathBuf,
    lock: Mutex<()>,
}

/// 1.x 只在渲染端用到这些字段；窗口位置改由 window-state 插件管理，不迁移
const MIGRATE_KEYS: &[&str] = &["outputDir", "lang", "recentFiles", "presets", "sizeCalibration"];

impl Settings {
    pub fn new(config_dir: &Path, legacy_dir: Option<PathBuf>) -> Self {
        let _ = std::fs::create_dir_all(config_dir);
        let path = config_dir.join("settings.json");
        if !path.exists() {
            if let Some(old) = legacy_dir.map(|d| d.join("settings.json")) {
                if let Ok(Value::Object(m)) = std::fs::read(&old).map_err(|_| ()).and_then(|b| serde_json::from_slice::<Value>(&b).map_err(|_| ())) {
                    let kept: Map<String, Value> = m.into_iter().filter(|(k, _)| MIGRATE_KEYS.contains(&k.as_str())).collect();
                    let _ = std::fs::write(&path, serde_json::to_vec_pretty(&Value::Object(kept)).unwrap_or_default());
                }
            }
        }
        Self { path, lock: Mutex::new(()) }
    }

    fn read_unlocked(&self) -> Map<String, Value> {
        std::fs::read(&self.path)
            .ok()
            .and_then(|b| serde_json::from_slice::<Value>(&b).ok())
            .and_then(|v| match v {
                Value::Object(m) => Some(m),
                _ => None,
            })
            .unwrap_or_default()
    }

    pub fn load(&self) -> Value {
        let _g = self.lock.lock().unwrap_or_else(|e| e.into_inner());
        Value::Object(self.read_unlocked())
    }

    /// 浅合并后原子写入（先写临时文件再改名，写一半崩溃也不会损坏设置）
    pub fn save(&self, patch: Value) -> bool {
        let Value::Object(patch) = patch else { return false };
        let _g = self.lock.lock().unwrap_or_else(|e| e.into_inner());
        let mut cur = self.read_unlocked();
        cur.extend(patch);
        let tmp = self.path.with_extension("json.tmp");
        let ok = std::fs::write(&tmp, serde_json::to_vec_pretty(&Value::Object(cur)).unwrap_or_default()).is_ok();
        ok && std::fs::rename(&tmp, &self.path).is_ok()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn merge_and_migrate() {
        let legacy = tempfile::tempdir().unwrap();
        std::fs::write(legacy.path().join("settings.json"), r#"{"lang":"en","windowBounds":{"x":1},"presets":{"a":{}}}"#).unwrap();
        let cfg = tempfile::tempdir().unwrap();
        let s = Settings::new(cfg.path(), Some(legacy.path().to_path_buf()));
        let v = s.load();
        assert_eq!(v["lang"], "en");
        assert!(v.get("windowBounds").is_none());
        assert!(s.save(json!({ "outputDir": "D:/out" })));
        let v = s.load();
        assert_eq!(v["lang"], "en");
        assert_eq!(v["outputDir"], "D:/out");
    }
}
