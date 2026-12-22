#!/bin/sh
# Installs or updates usman: the daily dashboard and its CLI for agents.
#
#   git clone https://github.com/Habibi-7/TUIforLife ~/.local/share/usman-app && ~/.local/share/usman-app/install.sh
#
# Run it again any time to update. It:
#   1. pulls the latest code (when it's a git checkout with no local changes),
#   2. installs dependencies and builds the native binary (falls back to Node if the build fails),
#   3. links `usman` into ~/.local/bin, and the agent skill into ~/.claude/skills when ~/.claude exists.
# Set USMAN_BIN to link somewhere else, or USMAN_NO_LINK=1 to skip linking.
set -eu

DIR=$(cd "$(dirname "$0")" && pwd)
BIN_DIR=${USMAN_BIN:-"$HOME/.local/bin"}
say() { printf '%s\n' "usman: $*"; }
die() { printf '%s\n' "usman: $*" >&2; exit 1; }

command -v node >/dev/null 2>&1 || die "needs Node.js 24 or newer (node not found)"
NODE_MAJOR=$(node -p 'process.versions.node.split(".")[0]')
[ "$NODE_MAJOR" -ge 24 ] || die "needs Node.js 24 or newer (found $(node -v))"
command -v npm >/dev/null 2>&1 || die "needs npm"

cd "$DIR"
if [ -d .git ] && [ -z "$(git status --porcelain 2>/dev/null)" ]; then
  git pull --ff-only --quiet 2>/dev/null && say "updated to $(git rev-parse --short HEAD)" || say "couldn't pull; using the code as it is"
fi

say "installing dependencies"
# Exact versions from package-lock.json.
npm ci --no-audit --no-fund --loglevel=error >/dev/null

if npx scriptc build app.ts -o usman >/dev/null 2>&1; then
  rm -f app.ll
  TARGET="$DIR/usman"
  say "built the native binary"
else
  # No native build on this machine: a small launcher that runs the same code with Node.
  printf '#!/bin/sh\nexec node "%s/app.ts" "$@"\n' "$DIR" > "$DIR/usman-node"
  chmod +x "$DIR/usman-node"
  TARGET="$DIR/usman-node"
  say "native build failed; using Node instead"
fi

if [ "${USMAN_NO_LINK:-}" != "1" ]; then
  mkdir -p "$BIN_DIR"
  # A launcher, not a symlink: the binary finds icudt78l.dat beside the path it was started from.
  rm -f "$BIN_DIR/usman"
  printf '#!/bin/sh\nexec "%s" "$@"\n' "$TARGET" > "$BIN_DIR/usman"
  chmod +x "$BIN_DIR/usman"
  say "linked $BIN_DIR/usman"
  case ":$PATH:" in *":$BIN_DIR:"*) ;; *) say "add $BIN_DIR to your PATH to run plain 'usman'" ;; esac
  if [ -d "$HOME/.claude" ]; then
    mkdir -p "$HOME/.claude/skills"
    ln -sfn "$DIR/skills/usman" "$HOME/.claude/skills/usman"
    say "linked the skill into ~/.claude/skills/usman"
  fi
fi

# Data lives in one folder shared by every copy (usman doctor shows it); the first run moves an older data/ there.
"$TARGET" score >/dev/null && say "ready. New here? Run: usman init. Check everything: usman doctor" || die "installed, but it doesn't start: run usman doctor to see why"
