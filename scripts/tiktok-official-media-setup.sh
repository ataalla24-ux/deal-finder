#!/usr/bin/env bash
# Run only before credentials are attached. Neither audio nor video is sent to the model host.
set -euo pipefail
umask 077
: "${RUNNER_TEMP:?runner temp directory required}"
project="$PWD"
root="$RUNNER_TEMP/tiktok-local-tools"
mkdir -m 700 -- "$root"
cd "$root"
case "${GITHUB_WORKFLOW_REF:-}" in
  */.github/workflows/instagram-media-worker.yml@*|*/.github/workflows/meta-instagram-deals.yml@*)
    # Keep basic OCR and video decoding usable even if audio setup times out.
    # Some queued runs still carry the earlier workflow order. Never remove
    # dpkg locks or start another installer on top of a surviving apt process.
    apt=(sudo apt-get -o Acquire::Retries=1 -o Acquire::http::Timeout=20
      -o Acquire::https::Timeout=20 -o DPkg::Lock::Timeout=90)
    if ! node "$project/scripts/coupon-tools-preflight.mjs" --instagram --require; then
      "${apt[@]}" update
      "${apt[@]}" install -y --no-install-recommends ffmpeg tesseract-ocr tesseract-ocr-deu tesseract-ocr-eng
      node "$project/scripts/coupon-tools-preflight.mjs" --instagram --require
    fi
    "${apt[@]}" install -y --no-install-recommends cmake g++ make espeak-ng fonts-dejavu-core util-linux
    ;;
  *)
    sudo apt-get -qq update
    sudo apt-get -qq install -y --no-install-recommends \
      cmake g++ make ffmpeg tesseract-ocr tesseract-ocr-deu tesseract-ocr-eng espeak-ng fonts-dejavu-core util-linux
    ;;
esac

# A local empty filesystem for the already installed runner binaries.
# No external container image or Docker socket is exposed to the decoder.
mkdir -p fs/{work,usr,etc,tmp}
chmod 755 fs fs/{work,usr,etc,tmp}
ln -s usr/bin fs/bin
ln -s usr/lib fs/lib
ln -s usr/lib64 fs/lib64
touch fs/etc/ld.so.cache fs/ggml-base.bin fs/whisper-cli
tar -C fs -cf - . | docker image import - freefinder-media:local
(cd "$project" && node --input-type=module -e "import {assertMediaIsolation} from './scripts/tiktok-official-media.mjs'; await assertMediaIsolation();")
echo 'Verified media runner UID and zero effective, permitted and bounding capabilities'

# whisper.cpp v1.9.6, multilingual Whisper base. Verify both before executing.
commit="96ec4d9823e9d0211944172da35f9f29134af990"
git init -q source
git -C source fetch -q --no-tags --depth=1 https://github.com/ggml-org/whisper.cpp.git "$commit"
git -C source checkout -q --detach FETCH_HEAD
test "$(git -C source rev-parse HEAD)" = "$commit"
curl --fail --silent --show-error --location --proto '=https' --proto-redir '=https' \
  --retry 2 --connect-timeout 10 --max-time 100 --max-filesize 147951465 \
  'https://huggingface.co/ggerganov/whisper.cpp/resolve/5359861c739e955e79d9a303bcbc70fb988958b1/ggml-base.bin' \
  --output ggml-base.bin
echo '60ed5bc3dd14eea856493d334349b405782ddcaf0028d4b5df4088345fba2efe  ggml-base.bin' | sha256sum --check -
cmake -S source -B build -DCMAKE_BUILD_TYPE=Release -DBUILD_SHARED_LIBS=OFF \
  -DWHISPER_CURL=OFF -DWHISPER_BUILD_SERVER=OFF -DWHISPER_BUILD_TESTS=OFF -DWHISPER_BUILD_EXAMPLES=ON \
  -DGGML_NATIVE=ON -DGGML_CCACHE=OFF
cmake --build build --config Release --target whisper-cli --parallel 3
install -m 700 build/bin/whisper-cli whisper-cli
