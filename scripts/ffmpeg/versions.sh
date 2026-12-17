# 精简版 FFmpeg 及其依赖的固定版本（审计 B3：可复现 + 防篡改）。
# tarball 用 SHA-256 校验；git 源码按提交哈希检出（提交哈希即内容校验）。
# 升级任何一项都要同时更新校验值；CI 缓存键基于本文件和 build.sh 的哈希。

FFMPEG_URL=https://ffmpeg.org/releases/ffmpeg-7.1.1.tar.xz
FFMPEG_SHA256=733984395e0dbbe5c046abda2dc49a5544e7e0e1e2366bba849222ae9e3a03b1

ZLIB_URL=https://github.com/madler/zlib/releases/download/v1.3.1/zlib-1.3.1.tar.gz
ZLIB_SHA256=9a93b2b7dfdac77ceba5a558a580e74667dd6fede4585b91eefb60f03b72df23

LAME_URL=https://downloads.sourceforge.net/project/lame/lame/3.100/lame-3.100.tar.gz
LAME_SHA256=ddfe36cab873794038ae2c1210557ad34857a4b6bdc515785d1da9e175b1da1e

OPUS_URL=https://downloads.xiph.org/releases/opus/opus-1.5.2.tar.gz
OPUS_SHA256=65c1d2f78b9f2fb20082c38cbe47c951ad5839345876e46941612ee87f9a7ce1

WEBP_URL=https://storage.googleapis.com/downloads.webmproject.org/releases/webp/libwebp-1.5.0.tar.gz
WEBP_SHA256=7d6fab70cf844bf6769077bd5d7a74893f8ffd4dfb42861745750c63c2a5c92c

X265_URL=https://bitbucket.org/multicoreware/x265_git/downloads/x265_4.1.tar.gz
X265_SHA256=a31699c6a89806b74b0151e5e6a7df65de4b49050482fe5ebf8a4379d7af8f29

X264_GIT=https://code.videolan.org/videolan/x264.git
X264_COMMIT=b35605ace3ddf7c1a5d67a2eb553f034aef41d55   # stable 分支

DAV1D_GIT=https://code.videolan.org/videolan/dav1d.git
DAV1D_COMMIT=42b2b24fb8819f1ed3643aa9cf2a62f03868e3aa  # 1.5.1

NVHEADERS_GIT=https://github.com/FFmpeg/nv-codec-headers.git
NVHEADERS_COMMIT=451da99614412a7f9526ef301a5ee0c7a6f9ad76  # n12.0.16.1（NVIDIA 驱动 ≥ 522）

AMF_GIT=https://github.com/GPUOpen-LibrariesAndSDKs/AMF.git
AMF_COMMIT=16f7d73e0b45c473e903e46981ed0b91efc4c091  # v1.4.36

VPL_GIT=https://github.com/intel/libvpl.git
VPL_COMMIT=025d43d086a3e663184cb49febe86152bf05409f  # v2.14.0
