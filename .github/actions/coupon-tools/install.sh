# Sourced by the composite action. Only apt may fetch and install packages.
# Its regular archive cache is shared between attempts, never unpacked by us.
coupon_ubuntu_suite() {
  local ID='' VERSION_CODENAME=''
  [[ -r /etc/os-release && -r /usr/share/keyrings/ubuntu-archive-keyring.gpg ]] || return 1
  . /etc/os-release
  [[ "$ID" == ubuntu && "$VERSION_CODENAME" =~ ^[a-z]+$ ]] || return 1
  printf '%s\n' "$VERSION_CODENAME"
}

coupon_install_packages() (
  set -euo pipefail
  local suite source='' pkg end remaining
  local -a packages common install archive
  read -r -a packages <<< "${MISSING_COUPON_PACKAGES:-}"
  (( ${#packages[@]} )) || return 1
  for pkg in "${packages[@]}"; do
    case "$pkg" in
      ffmpeg|poppler-utils|tesseract-ocr|tesseract-ocr-deu|tesseract-ocr-eng) ;;
      *) echo '::warning::Unexpected coupon package refused.'; return 1 ;;
    esac
  done
  common=(-o DPkg::Lock::Timeout=15 -o Acquire::Retries=1 -o Acquire::http::Timeout=20
          -o Acquire::https::Timeout=20 -o Acquire::AllowWeakRepositories=false -o Acquire::AllowInsecureRepositories=false
          -o Acquire::AllowDowngradeToInsecureRepositories=false -o APT::Get::AllowUnauthenticated=false)
  install=(install -y --no-install-recommends)
  if ! coupon_refresh_index "${common[@]}" update -qq; then
    echo '::warning::Runner index refresh incomplete. Checking signed package availability.'
  fi

  # Other Linux runners keep the existing single-source limit. A different
  # release or an absent Ubuntu trust anchor must never select a guessed suite.
  if ! suite=$(coupon_ubuntu_suite) || [[ ! "$suite" =~ ^[a-z]+$ ]]; then
    coupon_single_source_install "${common[@]}" "${install[@]}" "${packages[@]}"
    return
  fi

  # Stop a stalled mirror during downloads, before dpkg can start. The
  # alternative index refresh and final install share the remaining budget.
  end=$((SECONDS + 240))
  if ! timeout --kill-after=5s 75s sudo apt-get "${common[@]}" --download-only "${install[@]}" "${packages[@]}"; then
    echo '::notice::Trying the official Ubuntu archive within the remaining coupon setup budget.'
    source=$(mktemp /tmp/freefinder-coupon.XXXXXXXX.list) || return 1
    trap 'rm -f -- "$source"' EXIT
    for pocket in "$suite" "$suite-updates" "$suite-security"; do
      printf 'deb [signed-by=/usr/share/keyrings/ubuntu-archive-keyring.gpg] https://archive.ubuntu.com/ubuntu %s main universe\n' "$pocket" >> "$source" || return 1
    done
    chmod 0644 "$source" || return 1
    # Override sources only for these apt invocations. Retain the runner's
    # other lists and require complete, authenticated metadata for this mirror.
    archive=(-o "Dir::Etc::sourcelist=$source" -o Dir::Etc::sourceparts=-
             -o APT::Get::List-Cleanup=false -o APT::Update::Error-Mode=any
             -o Acquire::Languages=none -o Acquire::IndexTargets::deb::DEP-11::DefaultEnabled=false
             -o Acquire::IndexTargets::deb::CNF::DefaultEnabled=false)
    if (( end - SECONDS >= 65 )) &&
       timeout --kill-after=5s 50s sudo apt-get "${common[@]}" "${archive[@]}" update -qq; then
      common+=("${archive[@]}")
    else
      echo '::warning::Ubuntu archive index unavailable. Retrying the configured runner sources only.'
    fi
  fi
  remaining=$((end - SECONDS - 5))
  (( remaining >= 15 )) || return 1
  timeout --kill-after=5s "${remaining}s" sudo apt-get "${common[@]}" "${install[@]}" "${packages[@]}"
)
