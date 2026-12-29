#!/usr/bin/env bash
# No secrets at setup. Do not change host security settings if sandboxing is unavailable.
set -eu
if ! { test -x /usr/bin/bwrap && test -x /usr/bin/pdftotext && test -x /usr/bin/pdftoppm &&
    test -x /usr/bin/prlimit && test -x /usr/bin/tesseract &&
    /usr/bin/tesseract --list-langs 2>/dev/null | grep -qx deu &&
    /usr/bin/tesseract --list-langs 2>/dev/null | grep -qx eng; }; then
  apt=(sudo apt-get -o Acquire::Retries=1 -o Acquire::http::Timeout=15 -o Acquire::https::Timeout=15 -o DPkg::Lock::Timeout=15 -qq)
  if ! timeout --kill-after=5s 45s "${apt[@]}" update ||
     ! timeout --kill-after=5s 60s "${apt[@]}" install --no-install-recommends -y bubblewrap poppler-utils tesseract-ocr tesseract-ocr-deu tesseract-ocr-eng; then
    echo '::warning::Optional Vienna readers unavailable. Keep unresolved media on hold.'
  fi
fi
