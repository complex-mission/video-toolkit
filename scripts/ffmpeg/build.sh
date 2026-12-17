#!/usr/bin/env bash
# 在 Linux 上用 mingw-w64 交叉编译「按需裁剪」的 Windows x64 版 ffmpeg.exe / ffprobe.exe（静态链接，无 DLL）。
#
# 只启用本工具实际用到的组件：
#   编码器  libx264 libx265 libmp3lame libopus libwebp(+anim) png mjpeg gif aac
#           h264/hevc 的 NVENC / AMF / QSV 硬件编码
#   解码器  全部（用户可能导入任何格式），AV1 软解用 dav1d
#   滤镜    scale fps yadif tile palettegen paletteuse split format trim transpose ...（含自动插入的）
#   封装    mp4 mpegts matroska image2 gif webp mp3 ogg null；解封装全部
# ffprobe 单独以「仅解封装 + 解码」配置编译，不重复携带编码器。
#
# 用法（Ubuntu 24.04）：
#   sudo apt-get install -y mingw-w64 nasm cmake meson ninja-build pkg-config autoconf automake libtool curl git
#   scripts/ffmpeg/build.sh [输出目录，默认 ./bin]
set -euo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
# shellcheck source=versions.sh
source "$HERE/versions.sh"

OUT="$(mkdir -p "${1:-$PWD/bin}" && cd "${1:-$PWD/bin}" && pwd)"
WORK="${FFBUILD_DIR:-$PWD/.ffbuild}"
SRC="$WORK/src"
P="$WORK/prefix"
mkdir -p "$SRC" "$P/lib/pkgconfig" "$P/include"

HOST=x86_64-w64-mingw32
export CC="$HOST-gcc-posix" CXX="$HOST-g++-posix" AR="$HOST-ar" RANLIB="$HOST-ranlib" STRIP="$HOST-strip" WINDRES="$HOST-windres" NM="$HOST-nm"
export PKG_CONFIG_LIBDIR="$P/lib/pkgconfig" PKG_CONFIG_PATH="$P/lib/pkgconfig"
export CFLAGS="-O2 -I$P/include" CXXFLAGS="-O2 -I$P/include" LDFLAGS="-L$P/lib -static"
JOBS="$(nproc)"

log() { echo -e "\n==== $* ====\n"; }

fetch() { # url sha256 dir
  local f="$WORK/$(basename "$1")"
  [ -f "$f" ] || curl -fsSL --retry 3 -o "$f" "$1"
  echo "$2  $f" | sha256sum -c -
  rm -rf "${SRC:?}/$3" && mkdir -p "$SRC/$3"
  tar -xf "$f" -C "$SRC/$3" --strip-components=1
}

gitpin() { # url commit dir [sparse-path]
  rm -rf "${SRC:?}/$3" && git init -q "$SRC/$3"
  ( cd "$SRC/$3"
    git remote add origin "$1"
    if [ -n "${4:-}" ]; then git sparse-checkout set "$4"; fi
    git fetch -q --depth 1 --filter=blob:none origin "$2"
    git checkout -q FETCH_HEAD
    [ "$(git rev-parse HEAD)" = "$2" ] )
}

cmake_cross() { # 额外参数...
  cmake -G Ninja -DCMAKE_SYSTEM_NAME=Windows -DCMAKE_SYSTEM_PROCESSOR=x86_64 \
    -DCMAKE_C_COMPILER="$CC" -DCMAKE_CXX_COMPILER="$CXX" -DCMAKE_RC_COMPILER="$WINDRES" \
    -DCMAKE_FIND_ROOT_PATH="$P" -DCMAKE_FIND_ROOT_PATH_MODE_PROGRAM=NEVER \
    -DCMAKE_FIND_ROOT_PATH_MODE_LIBRARY=ONLY -DCMAKE_FIND_ROOT_PATH_MODE_INCLUDE=ONLY \
    -DCMAKE_INSTALL_PREFIX="$P" -DCMAKE_INSTALL_LIBDIR=lib -DCMAKE_BUILD_TYPE=Release \
    -DCMAKE_POLICY_VERSION_MINIMUM=3.5 "$@"
}

# ------------------------------------------------------------------ 依赖库
log zlib
fetch "$ZLIB_URL" "$ZLIB_SHA256" zlib
make -C "$SRC/zlib" -f win32/Makefile.gcc PREFIX="$HOST-" CC="$CC" -j"$JOBS" libz.a
install -m644 "$SRC/zlib/libz.a" "$P/lib/" && install -m644 "$SRC/zlib/zlib.h" "$SRC/zlib/zconf.h" "$P/include/"

log lame
fetch "$LAME_URL" "$LAME_SHA256" lame
( cd "$SRC/lame" && ./configure --host=$HOST --prefix="$P" --enable-static --disable-shared --disable-frontend --disable-decoder --enable-nasm \
  && make -j"$JOBS" && make install )

log opus
fetch "$OPUS_URL" "$OPUS_SHA256" opus
( cd "$SRC/opus" && ./configure --host=$HOST --prefix="$P" --enable-static --disable-shared --disable-doc --disable-extra-programs --disable-stack-protector \
  && make -j"$JOBS" && make install )

log libwebp
fetch "$WEBP_URL" "$WEBP_SHA256" webp
( cd "$SRC/webp" && ./configure --host=$HOST --prefix="$P" --enable-static --disable-shared --enable-libwebpmux \
  --disable-png --disable-jpeg --disable-tiff --disable-gif --disable-wic --disable-sdl \
  && make -j"$JOBS" && make install )

log x264
gitpin "$X264_GIT" "$X264_COMMIT" x264
( cd "$SRC/x264" && ./configure --host=$HOST --cross-prefix="$HOST-" --prefix="$P" --enable-static --disable-cli --bit-depth=8 --disable-opencl \
  && make -j"$JOBS" && make install )

log x265
fetch "$X265_URL" "$X265_SHA256" x265
mkdir -p "$SRC/x265/out" && ( cd "$SRC/x265/out" \
  && cmake_cross ../source -DENABLE_SHARED=OFF -DENABLE_CLI=OFF -DENABLE_ASSEMBLY=ON -DCMAKE_ASM_NASM_COMPILER=nasm \
  && ninja && ninja install )
# x265.pc 里的 -lgcc_s 等在 mingw 静态链接下不可用，只保留 C++ 运行库
sed -i 's/^Libs.private:.*/Libs.private: -lstdc++/' "$P/lib/pkgconfig/x265.pc"

log dav1d
gitpin "$DAV1D_GIT" "$DAV1D_COMMIT" dav1d
cat > "$WORK/meson-cross.txt" <<EOF
[binaries]
c = '$CC'
cpp = '$CXX'
ar = '$AR'
strip = '$STRIP'
windres = '$WINDRES'
pkg-config = 'pkg-config'
[host_machine]
system = 'windows'
cpu_family = 'x86_64'
cpu = 'x86_64'
endian = 'little'
EOF
( cd "$SRC/dav1d" && meson setup out --cross-file "$WORK/meson-cross.txt" --prefix "$P" --libdir lib --buildtype release \
  --default-library static -Denable_tools=false -Denable_tests=false -Denable_examples=false && ninja -C out install )

log nv-codec-headers
gitpin "$NVHEADERS_GIT" "$NVHEADERS_COMMIT" nvheaders
make -C "$SRC/nvheaders" PREFIX="$P" install

log AMF headers
gitpin "$AMF_GIT" "$AMF_COMMIT" amf amf/public/include
mkdir -p "$P/include/AMF" && cp -r "$SRC/amf/amf/public/include/"* "$P/include/AMF/"

log libvpl
gitpin "$VPL_GIT" "$VPL_COMMIT" vpl
mkdir -p "$SRC/vpl/out" && ( cd "$SRC/vpl/out" \
  && cmake_cross .. -DBUILD_SHARED_LIBS=OFF -DBUILD_TOOLS=OFF -DBUILD_EXAMPLES=OFF -DINSTALL_EXAMPLES=OFF -DBUILD_TESTS=OFF \
     -DBUILD_DEV=ON -DBUILD_PREVIEW=OFF -DINSTALL_EXAMPLE_CODE=OFF \
  && ninja && ninja install )
# 静态 dispatcher 依赖 C++ 运行库与系统库
sed -i 's/^Libs.private:.*/Libs.private: -lstdc++ -lole32 -lgdi32 -luuid -ladvapi32/' "$P/lib/pkgconfig/vpl.pc" || true

# ------------------------------------------------------------------ FFmpeg
fetch "$FFMPEG_URL" "$FFMPEG_SHA256" ffmpeg

COMMON=(
  --arch=x86_64 --target-os=mingw32 --cross-prefix="$HOST-" --cc="$CC" --cxx="$CXX"
  --pkg-config=pkg-config --pkg-config-flags=--static
  --extra-cflags="-I$P/include" --extra-ldflags="-L$P/lib -static" --extra-libs="-lstdc++ -lpthread"
  --disable-everything --disable-autodetect --disable-doc --disable-debug --disable-network
  --disable-ffplay --enable-static --disable-shared
  --enable-zlib --enable-libdav1d
  --enable-protocol=file,pipe
  --enable-demuxers --enable-decoders --enable-parsers --enable-bsfs
)

ENCODERS=libx264,libx265,libmp3lame,libopus,libwebp,libwebp_anim,png,mjpeg,gif,aac,wrapped_avframe,rawvideo,pcm_s16le
ENCODERS+=,h264_nvenc,hevc_nvenc,h264_amf,hevc_amf,h264_qsv,hevc_qsv
MUXERS=mp4,mov,ipod,mpegts,matroska,image2,image2pipe,gif,webp,mp3,ogg,opus,null
# 显式用到的 + ffmpeg 自动插入的（格式转换、自动旋转、精确裁剪、重采样）
FILTERS=scale,fps,yadif,tile,palettegen,paletteuse,split,format,null,anull,aresample,aformat,trim,atrim
FILTERS+=,transpose,hflip,vflip,rotate,setpts,asetpts,copy,acopy,testsrc,testsrc2,color,anullsrc,sine

log "ffmpeg（完整编码配置）"
rm -rf "$WORK/b-ffmpeg" && mkdir -p "$WORK/b-ffmpeg" && ( cd "$WORK/b-ffmpeg" && "$SRC/ffmpeg/configure" "${COMMON[@]}" \
  --enable-gpl --disable-ffprobe --enable-ffmpeg \
  --enable-avdevice --enable-indev=lavfi --enable-avfilter --enable-swscale --enable-swresample \
  --enable-libx264 --enable-libx265 --enable-libmp3lame --enable-libopus --enable-libwebp \
  --enable-ffnvcodec --enable-nvenc --enable-amf --enable-libvpl --enable-d3d11va --enable-dxva2 \
  --enable-encoder="$ENCODERS" --enable-muxer="$MUXERS" --enable-filter="$FILTERS" \
  && make -j"$JOBS" ffmpeg.exe )

log "ffprobe（仅解封装 + 解码）"
rm -rf "$WORK/b-ffprobe" && mkdir -p "$WORK/b-ffprobe" && ( cd "$WORK/b-ffprobe" && "$SRC/ffmpeg/configure" "${COMMON[@]}" \
  --disable-ffmpeg --enable-ffprobe --disable-avdevice --disable-avfilter --disable-swscale --disable-swresample \
  && make -j"$JOBS" ffprobe.exe )

"$STRIP" -o "$OUT/ffmpeg.exe" "$WORK/b-ffmpeg/ffmpeg.exe"
"$STRIP" -o "$OUT/ffprobe.exe" "$WORK/b-ffprobe/ffprobe.exe"

# GPL 合规：随包附带许可证与构建说明（源码地址 + 配置参数）
mkdir -p "$OUT/licenses"
cp "$SRC/ffmpeg/COPYING.GPLv3" "$OUT/licenses/FFmpeg-GPLv3.txt"
cp "$SRC/ffmpeg/COPYING.LGPLv2.1" "$OUT/licenses/FFmpeg-LGPLv2.1.txt"
cp "$SRC/x264/COPYING" "$OUT/licenses/x264-GPLv2.txt"
cp "$SRC/x265/COPYING" "$OUT/licenses/x265-GPLv2.txt"
cp "$SRC/lame/COPYING" "$OUT/licenses/lame-LGPLv2.txt"
cp "$SRC/opus/COPYING" "$OUT/licenses/opus-BSD.txt"
cp "$SRC/webp/COPYING" "$OUT/licenses/libwebp-BSD.txt"
cp "$SRC/dav1d/COPYING" "$OUT/licenses/dav1d-BSD.txt"
cp "$SRC/vpl/LICENSE" "$OUT/licenses/libvpl-MIT.txt"
{
  echo "FFmpeg build for CM Video Toolkit"
  echo "Built with scripts/ffmpeg/build.sh — all sources pinned in scripts/ffmpeg/versions.sh:"
  echo
  grep -E '^[A-Z0-9_]+=' "$HERE/versions.sh"
  echo
  echo "ffmpeg configuration:"
  grep -m1 FFMPEG_CONFIGURATION "$WORK/b-ffmpeg/config.h"
} > "$OUT/FFMPEG_BUILD.txt"

ls -la "$OUT"
