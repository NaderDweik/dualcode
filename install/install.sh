#!/usr/bin/env bash
# Installs the DualCode terminal command.
#   curl -fsSL https://naderdweik.com/dualcode/install.sh | bash
# Downloads the binary for this system from the newest GitHub release, checks its SHA-256 and puts it in
# ~/.dualcode/bin (or $DUALCODE_INSTALL). Pin a version with DUALCODE_VERSION=1.1.0.
set -euo pipefail

REPO="NaderDweik/dualcode"
DIR="${DUALCODE_INSTALL:-$HOME/.dualcode/bin}"

bold=$'\033[1m' blue=$'\033[38;5;75m' red=$'\033[31m' gray=$'\033[90m' reset=$'\033[0m'
[ -t 1 ] || { bold='' blue='' red='' gray='' reset=''; }
fail() { printf '%s✖ %s%s\n' "$red" "$1" "$reset" >&2; exit 1; }

case "$(uname -s)" in
  Linux) os=linux ;;
  Darwin) os=darwin ;;
  MINGW*|MSYS*|CYGWIN*) fail "On Windows, run in PowerShell: irm https://naderdweik.com/dualcode/install.ps1 | iex" ;;
  *) fail "Unsupported system: $(uname -s)" ;;
esac
case "$(uname -m)" in
  x86_64|amd64) arch=x64 ;;
  arm64|aarch64) arch=arm64 ;;
  *) fail "Unsupported processor: $(uname -m)" ;;
esac
# An Intel build under Rosetta still runs best as the native Apple Silicon one.
if [ "$os" = darwin ] && [ "$arch" = x64 ] && [ "$(sysctl -n sysctl.proc_translated 2>/dev/null || echo 0)" = 1 ]; then arch=arm64; fi

name="dualcode-$os-$arch"
MIRROR="${DUALCODE_MIRROR:-https://naderdweik-dualcode.pages.dev}"
if [ -n "${DUALCODE_BASE_URL:-}" ]; then base="$DUALCODE_BASE_URL" # tests and mirrors
elif [ -n "${DUALCODE_VERSION:-}" ]; then base="https://github.com/$REPO/releases/download/v${DUALCODE_VERSION#v}"
else base="https://github.com/$REPO/releases/latest/download"; fi

# Download with a live bar: spinner, blue-to-green bar, percent, size, speed and time left. Plain curl when not a terminal.
# download OUT TOTAL URL... : the URLs are joined in order (the mirror serves each file in parts). TOTAL 0 asks the server.
download() {
  out="$1" total="$2"; shift 2
  if [ ! -t 1 ]; then curl -fsSL "$@" > "$out"; return; fi
  [ "$total" -gt 0 ] 2>/dev/null || total="$(curl -fsSIL "$1" 2>/dev/null | tr -d '\r' | awk 'tolower($1)=="content-length:"{n=$2} END{print n+0}')"
  : > "$out"
  curl -fsSL "$@" > "$out" & pid=$!
  spin=(⠋ ⠙ ⠹ ⠸ ⠼ ⠴ ⠦ ⠧ ⠇ ⠏) i=0 start=$SECONDS width=28
  printf '\033[?25l'
  while kill -0 "$pid" 2>/dev/null; do
    got=$(wc -c < "$out" 2>/dev/null | tr -d ' '); got=${got:-0}
    draw "$got" "$total"; i=$((i + 1)); sleep 0.1
  done
  wait "$pid"; code=$?
  got=$(wc -c < "$out" | tr -d ' ')
  if [ "$code" = 0 ]; then draw "$got" "$got"; secs=$((SECONDS - start)); [ "$secs" -lt 1 ] && secs=1
    printf '\r\033[2K  \033[38;2;94;214;140m✔\033[0m Downloaded %s MB in %ss\n' "$((got / 1048576))" "$secs"
  else printf '\r\033[2K'; fi
  printf '\033[?25h'
  return "$code"
}
draw() {
  got=$1 total=$2 bar='' k=0
  [ "$total" -gt 0 ] 2>/dev/null && full=$((got * width / total)) || full=0
  [ "$full" -gt "$width" ] && full=$width
  while [ "$k" -lt "$width" ]; do
    if [ "$k" -lt "$full" ]; then t=$((k * 100 / (width - 1)))
      bar="$bar$(printf '\033[38;2;%d;%d;%dm█' $((135 + (94 - 135) * t / 100)) $((175 + (214 - 175) * t / 100)) $((255 + (140 - 255) * t / 100)))"
    else bar="$bar\033[90m░"; fi
    k=$((k + 1))
  done
  el=$((SECONDS - start)); rate=0; [ "$el" -gt 0 ] && rate=$((got / el))
  pct=0; [ "$total" -gt 0 ] && pct=$((got * 100 / total))
  info="$((got / 1048576)) / $((total / 1048576)) MB"
  [ "$rate" -gt 0 ] && info="$info · $((rate * 10 / 1048576 / 10)).$((rate * 10 / 1048576 % 10)) MB/s" && [ "$total" -gt "$got" ] && info="$info · $(((total - got) / rate))s left"
  s=${spin[$((i % 10))]}
  printf '\r\033[2K  \033[38;2;135;175;255m%s\033[0m %b\033[0m %3d%%  \033[90m%s\033[0m' "$s" "$bar" "$pct" "$info"
}
command -v curl >/dev/null || fail "curl is needed."
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT

printf '%sDownloading DualCode for %s-%s…%s\n' "$gray" "$os" "$arch" "$reset"
file=""
# The smallest file this machine can unpack: .xz (about 60 MB), then .gz, then the raw binary (about 160 MB).
exts() { for e in xz gz ""; do case "$e" in xz) command -v xz >/dev/null || continue ;; gz) command -v gzip >/dev/null || continue ;; esac; echo "${e:-raw}"; done; }
# 1. The Cloudflare mirror, much faster than GitHub in many places (newest version only).
if [ -z "${DUALCODE_BASE_URL:-}" ] && [ -z "${DUALCODE_VERSION:-}" ] && [ -z "${DUALCODE_NO_MIRROR:-}" ] &&
   v="$(curl -fsS --max-time 8 "$MIRROR/VERSION" 2>/dev/null)" && curl -fsS --max-time 8 "$MIRROR/FILES" -o "$tmp/FILES" 2>/dev/null &&
   curl -fsS --max-time 8 "$MIRROR/SHA256SUMS" -o "$tmp/SHA256SUMS" 2>/dev/null; then
  v="$(echo "$v" | tr -d ' \r\n')"
  for e in $(exts); do
    [ "$e" = raw ] && continue
    f="$name.$e"; line="$(awk -v f="$f" '$1 == f' "$tmp/FILES")"; [ -n "$line" ] || continue
    size="$(echo "$line" | awk '{print $2}')" n="$(echo "$line" | awk '{print $3}')" urls=() k=0
    while [ "$k" -lt "$n" ]; do urls+=("$MIRROR/v$v/$f.part$(printf %02d "$k")"); k=$((k + 1)); done
    download "$tmp/$f" "$size" "${urls[@]}" && { file="$f"; break; }
    printf '%sThe fast mirror failed, trying GitHub…%s\n' "$gray" "$reset"; break
  done
fi
# 2. GitHub releases.
if [ -z "$file" ]; then
  curl -fsSL "$base/SHA256SUMS" -o "$tmp/SHA256SUMS" || fail "No DualCode build for $os-$arch was found at $base. The terminal version may not be released yet."
  for e in $(exts); do
    f="$name"; [ "$e" = raw ] || f="$name.$e"
    grep -q " \*\{0,1\}$f\$" "$tmp/SHA256SUMS" || continue
    download "$tmp/$f" 0 "$base/$f" && { file="$f"; break; }
  done
fi
[ -n "$file" ] || fail "No DualCode build for $os-$arch was found at $base."

want="$(awk -v f="$file" '$2 == f || $2 == "*"f { print $1 }' "$tmp/SHA256SUMS")"
if command -v sha256sum >/dev/null; then got="$(sha256sum "$tmp/$file" | awk '{print $1}')"
else got="$(shasum -a 256 "$tmp/$file" | awk '{print $1}')"; fi
[ -n "$want" ] && [ "$want" = "$got" ] || fail "The download does not match its checksum. Nothing was installed."
case "$file" in
  *.xz) xz -d "$tmp/$file" || fail "Could not unpack the download." ;;
  *.gz) gzip -d "$tmp/$file" || fail "Could not unpack the download." ;;
esac

mkdir -p "$DIR"
mv "$tmp/$name" "$DIR/dualcode"
chmod +x "$DIR/dualcode"
# Downloads from curl are not quarantined, but clear the flag in case a browser was used.
[ "$os" = darwin ] && xattr -d com.apple.quarantine "$DIR/dualcode" 2>/dev/null || true

version="$("$DIR/dualcode" --version 2>/dev/null || echo dualcode)"
printf '\n%s✔ Installed %s%s to %s\n' "$bold" "$version" "$reset" "$DIR/dualcode"

case ":$PATH:" in
  *":$DIR:"*) ;;
  *)
    shell_name="$(basename "${SHELL:-bash}")"
    case "$shell_name" in
      zsh) rc="$HOME/.zshrc" ;;
      bash) if [ "$os" = darwin ]; then rc="$HOME/.bash_profile"; else rc="$HOME/.bashrc"; fi ;;
      fish) rc="$HOME/.config/fish/config.fish" ;;
      *) rc="$HOME/.profile" ;;
    esac
    if [ "$shell_name" = fish ]; then line="fish_add_path $DIR"; else line="export PATH=\"$DIR:\$PATH\""; fi
    if ! grep -qsF "$line" "$rc"; then
      mkdir -p "$(dirname "$rc")"
      printf '\n# DualCode\n%s\n' "$line" >> "$rc"
      printf '%sAdded %s to your PATH in %s%s\n' "$gray" "$DIR" "$rc" "$reset"
    fi
    printf '\nOpen a new terminal, or run:  %s%s%s\n' "$blue" "$line" "$reset"
    ;;
esac

printf '\nGet started:\n  %scd your-project%s\n  %sdualcode "fix the failing tests"%s\n\n' "$blue" "$reset" "$blue" "$reset"
