#!/usr/bin/env bash
# Edith Lite installer for Mac.
#   curl -fsSL https://raw.githubusercontent.com/EasyAIHenry/edith-lite/main/install.sh | bash
# What it does, in order (read it before you run it, that is good practice for any one-line installer):
#   1. checks for Homebrew (asks before installing it if it is missing)
#   2. installs ffmpeg, whisper-cpp and node with Homebrew if you don't have them
#   3. downloads Edith Lite into ~/.edith-lite (no sudo, nothing outside your home folder except the brew packages)
#   4. downloads the speech model (190 MB, from the official whisper.cpp page) and checks its fingerprint
#   5. adds the "edith-lite" command and opens the app
set -euo pipefail

REPO="EasyAIHenry/edith-lite"
BRANCH="${EDITH_BRANCH:-main}"
HOME_DIR="${EDITH_HOME:-$HOME/.edith-lite}"
MODEL="ggml-small.en-q5_1.bin"
MODEL_SHA="bfdff4894dcb76bbf647d56263ea2a96645423f1669176f4844a1bf8e478ad30"
MODEL_URL="https://huggingface.co/ggerganov/whisper.cpp/resolve/main/$MODEL"

say()  { printf "\033[1;32m›\033[0m %s\n" "$*"; }
warn() { printf "\033[1;33m!\033[0m %s\n" "$*"; }
die()  { printf "\033[1;31m✗\033[0m %s\n" "$*" >&2; exit 1; }
ask()  { local a; read -r -p "$1 [y/N] " a </dev/tty || true; [[ "$a" =~ ^[Yy] ]]; }

[[ "$(uname -s)" == "Darwin" ]] || die "This installer is for Mac. On Windows, use install.ps1 (see the README)."

echo
echo "  Edith Lite: cuts the dead air, pauses and retakes out of your talking videos. Runs on your Mac."
echo

# 1. Homebrew
if ! command -v brew >/dev/null 2>&1; then
  for b in /opt/homebrew/bin/brew /usr/local/bin/brew; do [[ -x "$b" ]] && eval "$("$b" shellenv)"; done
fi
if ! command -v brew >/dev/null 2>&1; then
  warn "Homebrew (the Mac package manager from brew.sh) is not installed. Edith Lite uses it to get ffmpeg and whisper."
  ask "Install Homebrew now? It will ask for your Mac password." || die "Install Homebrew from https://brew.sh, then run this again."
  /bin/bash -c "$(curl -fsSL https://raw.githubusercontent.com/Homebrew/install/HEAD/install.sh)" </dev/tty
  for b in /opt/homebrew/bin/brew /usr/local/bin/brew; do [[ -x "$b" ]] && eval "$("$b" shellenv)"; done
  command -v brew >/dev/null 2>&1 || die "Homebrew did not install. Try again from https://brew.sh."
fi

# 2. the three tools
need=()
command -v ffmpeg >/dev/null 2>&1 || need+=(ffmpeg)
command -v whisper-cli >/dev/null 2>&1 || need+=(whisper-cpp)
if command -v node >/dev/null 2>&1; then
  v="$(node -p 'process.versions.node.split(".")[0]')"; (( v >= 22 )) || need+=(node)
else need+=(node); fi
if (( ${#need[@]} )); then
  say "Installing ${need[*]} with Homebrew (a few minutes the first time)…"
  brew install "${need[@]}"
else
  say "ffmpeg, whisper and node are already here."
fi

# 3. the app
say "Downloading Edith Lite into $HOME_DIR"
mkdir -p "$HOME_DIR/models"
tmp="$(mktemp -d)"; trap 'rm -rf "$tmp"' EXIT
if [[ -n "${EDITH_SOURCE:-}" ]]; then cp -R "$EDITH_SOURCE"/. "$tmp/src"
else curl -fsSL "https://github.com/$REPO/archive/refs/heads/$BRANCH.tar.gz" -o "$tmp/app.tgz"; mkdir "$tmp/src"; tar -xzf "$tmp/app.tgz" -C "$tmp/src" --strip-components 1; fi
[[ -n "$HOME_DIR" && "$HOME_DIR" != "/" && "$HOME_DIR" != "$HOME" ]] || die "Odd install folder: $HOME_DIR"
rm -rf "$HOME_DIR/app"; mv "$tmp/src" "$HOME_DIR/app"

# 4. the speech model, checked against the fingerprint published on huggingface.co
check() { [[ -f "$1" ]] && [[ "$(shasum -a 256 "$1" | cut -d' ' -f1)" == "$MODEL_SHA" ]]; }
if check "$HOME_DIR/models/$MODEL"; then say "Speech model already downloaded."
else
  say "Downloading the speech model (190 MB, one time)…"
  curl -fL --progress-bar "$MODEL_URL" -o "$HOME_DIR/models/$MODEL.part"
  check "$HOME_DIR/models/$MODEL.part" || { rm -f "$HOME_DIR/models/$MODEL.part"; die "The model download did not match its fingerprint. Run the installer again."; }
  mv "$HOME_DIR/models/$MODEL.part" "$HOME_DIR/models/$MODEL"
fi

# 5. the command
mkdir -p "$HOME_DIR/bin"
cat > "$HOME_DIR/bin/edith-lite" <<EOF
#!/usr/bin/env bash
export EDITH_WHISPER_MODEL="\${EDITH_WHISPER_MODEL:-$HOME_DIR/models/$MODEL}"
exec node "$HOME_DIR/app/cli.mjs" "\$@"
EOF
chmod +x "$HOME_DIR/bin/edith-lite"
link="$(brew --prefix)/bin/edith-lite"
if [[ -z "${EDITH_NO_LINK:-}" ]]; then ln -sf "$HOME_DIR/bin/edith-lite" "$link"; fi

echo
say "Done. To open Edith Lite any time, type:  edith-lite"
say "Or edit a clip straight away:              edith-lite ~/Movies/my-take.mp4"
say "Your edits are saved in ~/Movies/Edith Lite. To remove everything: rm -rf $HOME_DIR \"$link\""
echo
[[ -n "${EDITH_NO_START:-}" ]] || exec "$HOME_DIR/bin/edith-lite"
