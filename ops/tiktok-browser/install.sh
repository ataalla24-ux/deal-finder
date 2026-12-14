#!/bin/bash
# Fresh installation from an unpacked, reviewed release bundle only.
set -euo pipefail
export PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin
export SENTRY_DISABLED=1
umask 022
cd -- "$(dirname -- "$0")/../.."
app=/opt/freefinder-tiktok
bin=/usr/local/bin/freefinder-tiktok
units=/etc/systemd/system
user=freefinder-tt
home=/home/freefinder-tt
fail() { echo "$*" >&2; exit 1; }

[[ $EUID -eq 0 ]] || fail 'Installation requires root'
. /etc/os-release
[[ $ID == ubuntu && ( $VERSION_ID == 22.04 || $VERSION_ID == 24.04 ) ]] || fail 'Requires Ubuntu 22.04 or 24.04'
case "$(dpkg --print-architecture)" in amd64|arm64) ;; *) fail 'Requires amd64 or arm64' ;; esac
for tool in systemctl runuser node npm gh xvfb-run Xvfb xauth flock; do
  command -v "$tool" >/dev/null || fail "Missing $tool"
done
node -e 'const [major, minor] = process.versions.node.split(".").map(Number); process.exit(major > 22 || major === 22 && minor >= 15 ? 0 : 1)' || fail 'Requires Node.js >= 22.15'
for target in "$app" "$bin" "$units"/freefinder-tiktok.{timer,service}; do
  [[ ! -e $target && ! -L $target ]] || fail "Already installed or path in use: $target"
done
[[ -f scripts/run-tiktok-server.mjs && -f package-lock.json && ! -e .git && ! -e node_modules ]] ||
  fail 'Use the clean unpacked bundle'
files=(package.json package-lock.json scraper scripts sentry ops/tiktok-browser)
[[ ! -f reviews/ai-credit-policy.json ]] || files+=(reviews/ai-credit-policy.json)
unexpected=$(find "${files[@]}" ! -type f ! -type d -print -quit)
[[ -z $unexpected ]] || fail 'Unexpected non-regular file in bundle'

if ! id "$user" >/dev/null 2>&1; then
  [[ ! -e $home && ! -L $home ]] || fail 'Home path already in use'
  useradd --create-home --user-group --home-dir "$home" --shell /bin/bash "$user"
fi
[[ $(id -u "$user") != 0 && $(getent passwd "$user" | cut -d: -f6) == "$home" &&
   ! -L $home && $(stat -c %u "$home") == "$(id -u "$user")" ]] || fail 'Unexpected runner account'
runuser -u "$user" -- bash -c 'umask 077; mkdir -p /home/freefinder-tt/.local/state/freefinder-tiktok'

stage=$(mktemp -d /opt/.freefinder-tiktok.XXXXXXXX)
trap 'if [[ -n $stage ]]; then rm -rf -- "$stage"; fi' EXIT
cp -R --parents -- "${files[@]}" "$stage/"
(
  cd "$stage"
  chmod -R u+rwX,go+rX,go-w .
  npm ci --include=dev --ignore-scripts --no-audit --no-fund
  node --test scripts/test-tiktok-server-{runner,state}.mjs
  PLAYWRIGHT_BROWSERS_PATH="$stage/.browsers" node_modules/.bin/playwright install --with-deps chromium
  node --check scripts/run-tiktok-server.mjs
)
chgrp "$(id -gn "$user")" "$stage"
chmod 0750 "$stage"
(
  cd "$stage"
  runuser -u "$user" -- env -i HOME="$home" PATH="$PATH" SENTRY_DISABLED=1 PLAYWRIGHT_BROWSERS_PATH="$stage/.browsers" \
    xvfb-run -a --server-args="-screen 0 1366x768x24 -nolisten tcp" node scripts/test-tiktok-server-profile.mjs
) || fail 'Sandboxed browser startup or profile isolation check failed. Installation stopped before service registration.'
mv -T -- "$stage" "$app"
stage=''
install -m 0755 "$app/ops/tiktok-browser/freefinder-tiktok" "$bin"
install -m 0644 "$app"/ops/tiktok-browser/freefinder-tiktok.{service,timer} "$units/"
systemctl daemon-reload
echo 'Installed. Timer remains disabled. Complete preflight, manual login and probe first.'
