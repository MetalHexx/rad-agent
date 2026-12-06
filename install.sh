#!/bin/sh
# Generated from templates/install.sh.tmpl by scripts/render.mjs. Edit the template, then run npm run render.
#
# Rad Agent installer for macOS and Linux. Run `sh install.sh --help` for usage.
#
# The whole script is functions plus a final `main "$@"`, so a download that is cut short never runs partway.
set -eu

NAME='Rad Agent'
COMMAND='rad-agent'
STATE_DIR_NAME='.rad'
DEFAULT_BASE_URL='https://github.com/MetalHexx/rad-agent/releases'
WINDOWS_ONE_LINER='irm https://github.com/MetalHexx/rad-agent/releases/latest/download/install.ps1 | iex'
MARKER="# added by the $NAME installer"

# In the next block, ${RAD_AGENT_X:-} renders as the product's own environment variable.
REQUESTED_VERSION=${RAD_AGENT_VERSION:-}
ROOT_DIR=${RAD_AGENT_INSTALL_DIR:-}
BIN_DIR=${RAD_AGENT_BIN_DIR:-}
BASE_URL=${RAD_AGENT_RELEASE_BASE_URL:-}
BASE_URL_OVERRIDDEN=0
[ -z "$BASE_URL" ] || BASE_URL_OVERRIDDEN=1

FORCE=0
ASSUME_YES=0
MODIFY_PATH=1
START=1
[ "${RAD_AGENT_NO_MODIFY_PATH:-}" != 1 ] || MODIFY_PATH=0
[ "${RAD_AGENT_NO_START:-}" != 1 ] || START=0

OS=""
ARCH=""
FETCHER=""
HASHER=""
VERSION=""
EXPLICIT=0
ASSET=""
TMP_DIR=""
PARTIAL_DIR=""
SHIM_TMP=""
CURRENT_TMP=""
PROFILE=""
PATH_LINE=""

usage() {
  cat <<'EOF'
Rad Agent installer

Usage:
  curl -fsSL https://github.com/MetalHexx/rad-agent/releases/latest/download/install.sh | sh
  curl -fsSL https://github.com/MetalHexx/rad-agent/releases/latest/download/install.sh | sh -s -- --version 0.1.0

Options:
  --version <v>      Install this version instead of the latest.
  --force            Re-extract even if that version is already present.
  --yes              Accept the PATH edit without asking.
  --no-modify-path   Do not edit any shell profile.
  --no-start         Do not offer to start Rad Agent when the install finishes.
  --help             Show this help.

Environment:
  RAD_AGENT_VERSION           Version to install, the same as --version.
  RAD_AGENT_INSTALL_DIR       Install folder (default: ${XDG_DATA_HOME:-$HOME/.local/share}/rad-agent).
  RAD_AGENT_BIN_DIR           Folder for the rad-agent launcher (default: $HOME/.local/bin).
  RAD_AGENT_RELEASE_BASE_URL  Where releases are downloaded from (default: https://github.com/MetalHexx/rad-agent/releases).
  RAD_AGENT_NO_MODIFY_PATH=1  Same as --no-modify-path.
  RAD_AGENT_NO_START=1        Same as --no-start.
EOF
}

log() {
  printf '%s\n' "$*"
}

warn() {
  printf 'Warning: %s\n' "$*" >&2
}

die() {
  printf 'Error: %s\n' "$*" >&2
  exit 1
}

step() {
  printf '\n[%s/5] %s\n' "$1" "$2"
}

have() {
  command -v "$1" >/dev/null 2>&1
}

cleanup() {
  [ -z "$PARTIAL_DIR" ] || rm -rf "$PARTIAL_DIR"
  [ -z "$SHIM_TMP" ] || rm -f "$SHIM_TMP"
  [ -z "$CURRENT_TMP" ] || rm -f "$CURRENT_TMP"
  [ -z "$TMP_DIR" ] || rm -rf "$TMP_DIR"
}

# Prints $1 as a single-quoted shell word.
sh_quote() {
  printf "'%s'" "$(printf '%s' "$1" | sed "s/'/'\\\\''/g")"
}

# Prints $1 as a single-quoted fish word.
fish_quote() {
  printf "'%s'" "$(printf '%s' "$1" | sed -e 's/\\/\\\\/g' -e "s/'/\\\\'/g")"
}

can_prompt() {
  ( : <>/dev/tty ) 2>/dev/null
}

# Asks $1 on the terminal; the default answer is yes.
ask() {
  printf '%s' "$1" >/dev/tty
  answer=""
  IFS= read -r answer </dev/tty || answer=""
  case $answer in
    "" | [Yy]*) return 0 ;;
    *) return 1 ;;
  esac
}

parse_args() {
  while [ $# -gt 0 ]; do
    case $1 in
      --version)
        [ $# -ge 2 ] || die "--version needs a value, for example: --version 0.1.0"
        REQUESTED_VERSION=$2
        shift 2
        ;;
      --version=*)
        REQUESTED_VERSION=${1#--version=}
        shift
        ;;
      --force)
        FORCE=1
        shift
        ;;
      --yes | -y)
        ASSUME_YES=1
        shift
        ;;
      --no-modify-path)
        MODIFY_PATH=0
        shift
        ;;
      --no-start)
        START=0
        shift
        ;;
      --help | -h)
        usage
        exit 0
        ;;
      *)
        usage >&2
        die "Unknown option: $1"
        ;;
    esac
  done
}

# Fills in defaults, requires absolute folders, and checks the release base URL.
setup_config() {
  if [ -z "$ROOT_DIR" ] || [ -z "$BIN_DIR" ]; then
    [ -n "${HOME:-}" ] || die "HOME is not set. Set RAD_AGENT_INSTALL_DIR and RAD_AGENT_BIN_DIR, or set HOME."
  fi
  [ -n "$ROOT_DIR" ] || ROOT_DIR="${XDG_DATA_HOME:-$HOME/.local/share}/$COMMAND"
  [ -n "$BIN_DIR" ] || BIN_DIR="$HOME/.local/bin"
  case $ROOT_DIR in
    /*) ;;
    *) die "RAD_AGENT_INSTALL_DIR must be an absolute path, but it is: $ROOT_DIR" ;;
  esac
  case $BIN_DIR in
    /*) ;;
    *) die "RAD_AGENT_BIN_DIR must be an absolute path, but it is: $BIN_DIR" ;;
  esac
  [ "$ROOT_DIR" = / ] || ROOT_DIR=${ROOT_DIR%/}
  [ "$BIN_DIR" = / ] || BIN_DIR=${BIN_DIR%/}

  [ -n "$BASE_URL" ] || BASE_URL=$DEFAULT_BASE_URL
  BASE_URL=${BASE_URL%/}
  case $BASE_URL in
    https://*) ;;
    http://*)
      [ "$BASE_URL_OVERRIDDEN" -eq 1 ] || die "Refusing to download over plain http."
      warn "Downloading over plain http from $BASE_URL."
      ;;
    *) die "RAD_AGENT_RELEASE_BASE_URL must start with https:// (or http:// for local testing), but it is: $BASE_URL" ;;
  esac
}

is_musl() {
  if have ldd && ldd --version 2>&1 | grep -qi musl; then
    return 0
  fi
  for loader in /lib/ld-musl-*; do
    if [ -e "$loader" ]; then
      return 0
    fi
  done
  return 1
}

detect_system() {
  kernel=$(uname -s 2>/dev/null || echo unknown)
  case $kernel in
    Linux) OS=linux ;;
    Darwin) OS=darwin ;;
    *) die "Unsupported system: $kernel. This installer supports macOS and Linux. On Windows, run this in PowerShell: $WINDOWS_ONE_LINER" ;;
  esac

  machine=$(uname -m 2>/dev/null || echo unknown)
  case $machine in
    x86_64 | amd64) ARCH=x64 ;;
    arm64 | aarch64) ARCH=arm64 ;;
    *) die "Unsupported CPU architecture: $machine. $NAME is built for x86_64 and arm64." ;;
  esac

  # A shell running under Rosetta reports x86_64 on an Apple Silicon Mac.
  if [ "$OS" = darwin ] && [ "$ARCH" = x64 ]; then
    if [ "$(sysctl -n sysctl.proc_translated 2>/dev/null || true)" = 1 ]; then
      ARCH=arm64
    fi
  fi

  if [ "$OS" = linux ] && is_musl; then
    die "This Linux uses musl libc (for example Alpine). $NAME needs a glibc-based Linux."
  fi

  if have curl; then
    FETCHER=curl
  elif have wget; then
    FETCHER=wget
  else
    die "Neither curl nor wget was found. Install one of them and run this again."
  fi
  have tar || die "tar was not found. Install it and run this again."
  if have sha256sum; then
    HASHER=sha256sum
  elif have shasum; then
    HASHER=shasum
  else
    die "Neither sha256sum nor shasum was found. Install one of them and run this again."
  fi

  ASSET="$COMMAND-$OS-$ARCH.tar.gz"
  log "Detected $OS-$ARCH."
}

sha256_of() {
  if [ "$HASHER" = sha256sum ]; then
    sha256sum "$1"
  else
    shasum -a 256 "$1"
  fi | cut -d ' ' -f 1
}

# Downloads $1 to $2. Returns 0 on success, 4 when the server answered 404, 1 for anything else.
fetch() {
  fetch_url=$1
  fetch_dest=$2
  fetch_err="$TMP_DIR/fetch.err"
  fetch_rc=0
  if [ "$FETCHER" = curl ]; then
    case $fetch_url in
      https://*) fetch_code=$(curl -fsSL --proto '=https' --tlsv1.2 -o "$fetch_dest" -w '%{http_code}' "$fetch_url" 2>"$fetch_err") || fetch_rc=$? ;;
      *) fetch_code=$(curl -fsSL -o "$fetch_dest" -w '%{http_code}' "$fetch_url" 2>"$fetch_err") || fetch_rc=$? ;;
    esac
    if [ "$fetch_rc" -eq 0 ]; then
      return 0
    fi
    if [ "$fetch_code" = 404 ]; then
      return 4
    fi
    return 1
  fi
  case $fetch_url in
    https://*) wget -q -S --https-only -O "$fetch_dest" "$fetch_url" 2>"$fetch_err" || fetch_rc=$? ;;
    *) wget -q -S -O "$fetch_dest" "$fetch_url" 2>"$fetch_err" || fetch_rc=$? ;;
  esac
  if [ "$fetch_rc" -eq 0 ]; then
    return 0
  fi
  if grep -q ' 404 ' "$fetch_err"; then
    return 4
  fi
  return 1
}

# Explains a failed download of $2 (return code $1 from fetch) and stops.
download_failed() {
  if [ "$1" -eq 4 ]; then
    if [ "$EXPLICIT" -eq 1 ]; then
      die "Version $VERSION was not found: $2 does not exist. Check the version number and run this again. Nothing was installed."
    fi
    die "No release was found at $2. Nothing was installed."
  fi
  die "Could not reach the release server at $2. Check your internet connection, or set HTTPS_PROXY if you are behind a proxy. Nothing was installed."
}

resolve_version() {
  step 2 "Finding the version to install"
  if [ -n "$REQUESTED_VERSION" ]; then
    VERSION=${REQUESTED_VERSION#v}
    EXPLICIT=1
  else
    release_url="$BASE_URL/latest/download/release.json"
    fetch_status=0
    fetch "$release_url" "$TMP_DIR/release.json" || fetch_status=$?
    [ "$fetch_status" -eq 0 ] || download_failed "$fetch_status" "$release_url"
    VERSION=$(sed -n 's/^[[:space:]]*"version":[[:space:]]*"\([^"]*\)".*/\1/p' "$TMP_DIR/release.json" | head -n 1)
    [ -n "$VERSION" ] || die "Could not read the latest version from $release_url. Nothing was installed."
  fi
  case $VERSION in
    "" | *[!0-9A-Za-z._+-]* | [!0-9A-Za-z]*) die "Not a valid version: $VERSION" ;;
  esac
  log "Installing $NAME $VERSION."
}

download_and_verify() {
  step 3 "Downloading and verifying $ASSET"
  release_dir_url="$BASE_URL/download/v$VERSION"
  sums_url="$release_dir_url/SHA256SUMS"
  asset_url="$release_dir_url/$ASSET"

  fetch_status=0
  fetch "$sums_url" "$TMP_DIR/SHA256SUMS" || fetch_status=$?
  [ "$fetch_status" -eq 0 ] || download_failed "$fetch_status" "$sums_url"

  expected=$(awk -v name="$ASSET" '{ file = $2; sub(/^\*/, "", file); if (file == name) { print tolower($1); exit } }' "$TMP_DIR/SHA256SUMS")
  [ -n "$expected" ] || die "Version $VERSION has no build for $OS-$ARCH ($ASSET is not listed in SHA256SUMS). Nothing was installed."

  fetch_status=0
  fetch "$asset_url" "$TMP_DIR/$ASSET" || fetch_status=$?
  [ "$fetch_status" -eq 0 ] || download_failed "$fetch_status" "$asset_url"

  actual=$(sha256_of "$TMP_DIR/$ASSET" | tr 'A-F' 'a-f')
  if [ "$actual" != "$expected" ]; then
    die "Checksum check failed for $ASSET. Nothing was installed. Run the installer again. If it fails again, do not use the download and report it at https://github.com/MetalHexx/rad-agent/issues."
  fi
  log "Checksum verified."
}

# Fails, naming $1 and the variable $2 that relocates it, unless $1 can be created and written.
require_writable() {
  probe="$1/.write-test.$$"
  if mkdir -p "$1" 2>/dev/null && : >"$probe" 2>/dev/null; then
    rm -f "$probe"
    return 0
  fi
  rm -f "$probe" 2>/dev/null || true
  die "Cannot write to $1. Set $2 to a folder you can write to and run this again. Nothing was installed."
}

# True when $1 holds a build of $VERSION that has an executable launcher.
build_is_valid() {
  grep -Fq "\"version\": \"$VERSION\"" "$1/build.json" 2>/dev/null && [ -x "$1/bin/$COMMAND" ]
}

# Moves $1 aside to $2 and removes it best-effort, so it never lingers under a real version name.
retire() {
  if mv "$1" "$2" 2>/dev/null; then
    rm -rf "$2" 2>/dev/null || true
  fi
}

write_shim() {
  SHIM_TMP="$BIN_DIR/.$COMMAND.tmp.$$"
  {
    printf '#!/bin/sh\n'
    printf '# %s launcher, written by the installer. Re-run the installer to repair it.\n' "$NAME"
    printf 'root=%s\n' "$(sh_quote "$ROOT_DIR")"
    cat <<'EOF'
v=$(cat "$root/current" 2>/dev/null) || { echo "rad-agent: no active version in $root. Re-run the installer." >&2; exit 1; }
exec "$root/versions/$v/bin/rad-agent" "$@"
EOF
  } >"$SHIM_TMP"
  chmod 755 "$SHIM_TMP"
  mv -f "$SHIM_TMP" "$BIN_DIR/$COMMAND"
  SHIM_TMP=""
}

# Keeps the new current version and the one it replaced. Does nothing when the pointer did not move
# (a re-run or a repair), so the rollback version survives.
prune_versions() {
  if [ -n "$PREVIOUS" ] && [ "$PREVIOUS" != "$VERSION" ]; then
    for entry in "$ROOT_DIR/versions"/*; do
      [ -d "$entry" ] || continue
      entry_name=${entry##*/}
      if [ "$entry_name" = "$VERSION" ] || [ "$entry_name" = "$PREVIOUS" ]; then
        continue
      fi
      retire "$entry" "$ROOT_DIR/versions/.$entry_name.old.$$"
    done
  fi
  for entry in "$ROOT_DIR/versions"/.*.old.* "$ROOT_DIR/versions"/.*.partial.*; do
    [ -e "$entry" ] || continue
    rm -rf "$entry" 2>/dev/null || true
  done
}

install_build() {
  step 4 "Installing"
  require_writable "$ROOT_DIR" RAD_AGENT_INSTALL_DIR
  require_writable "$BIN_DIR" RAD_AGENT_BIN_DIR

  versions_dir="$ROOT_DIR/versions"
  VERSION_DIR="$versions_dir/$VERSION"
  mkdir -p "$versions_dir"

  reuse=0
  if [ -e "$VERSION_DIR" ] || [ -L "$VERSION_DIR" ]; then
    if [ "$FORCE" -eq 0 ] && build_is_valid "$VERSION_DIR"; then
      reuse=1
      log "$NAME $VERSION is already installed; keeping it."
    elif [ "$FORCE" -eq 0 ]; then
      log "The existing $VERSION folder is damaged; replacing it."
    fi
  fi

  if [ "$reuse" -eq 0 ]; then
    PARTIAL_DIR="$versions_dir/.$VERSION.partial.$$"
    rm -rf "$PARTIAL_DIR"
    mkdir -p "$PARTIAL_DIR"
    tar -xzf "$TMP_DIR/$ASSET" -C "$PARTIAL_DIR" || die "Could not unpack $ASSET. Nothing was installed."
    build_is_valid "$PARTIAL_DIR" || die "$ASSET does not contain a valid $NAME $VERSION build. Nothing was installed."
    if ! "$PARTIAL_DIR/node/bin/node" --version >/dev/null 2>&1; then
      hint=""
      if [ "$OS" = linux ]; then
        hint=" On Linux this is usually a missing libatomic: install it (apt: libatomic1, dnf: libatomic) and run this again."
      fi
      die "The bundled Node could not start on this machine.$hint Nothing was installed."
    fi
    old_dir=""
    if [ -e "$VERSION_DIR" ] || [ -L "$VERSION_DIR" ]; then
      old_dir="$versions_dir/.$VERSION.old.$$"
      mv "$VERSION_DIR" "$old_dir" || die "Could not replace $VERSION_DIR. Nothing was installed."
    fi
    if ! mv "$PARTIAL_DIR" "$VERSION_DIR"; then
      [ -z "$old_dir" ] || mv "$old_dir" "$VERSION_DIR" 2>/dev/null || true
      die "Could not move the new build into $VERSION_DIR."
    fi
    PARTIAL_DIR=""
    [ -z "$old_dir" ] || rm -rf "$old_dir" 2>/dev/null || true
  fi

  PREVIOUS=""
  if [ -f "$ROOT_DIR/current" ]; then
    PREVIOUS=$(cat "$ROOT_DIR/current" 2>/dev/null || true)
  fi
  CURRENT_TMP="$ROOT_DIR/current.tmp.$$"
  printf '%s\n' "$VERSION" >"$CURRENT_TMP"
  mv -f "$CURRENT_TMP" "$ROOT_DIR/current"
  CURRENT_TMP=""

  write_shim
  prune_versions
  log "Installed to $ROOT_DIR."
}

on_path() {
  case ":$PATH:" in
    *":$BIN_DIR:"*) return 0 ;;
  esac
  return 1
}

pick_profile() {
  shell_name=${SHELL:-}
  shell_name=${shell_name##*/}
  case $shell_name in
    zsh) PROFILE="${ZDOTDIR:-$HOME}/.zshrc" ;;
    bash)
      if [ "$OS" = darwin ]; then
        PROFILE="$HOME/.bash_profile"
      else
        PROFILE="$HOME/.bashrc"
      fi
      ;;
    fish) PROFILE="$HOME/.config/fish/config.fish" ;;
    *) PROFILE="$HOME/.profile" ;;
  esac
  if [ "$shell_name" = fish ]; then
    PATH_LINE="fish_add_path $(fish_quote "$BIN_DIR")"
  else
    PATH_LINE="export PATH=$(sh_quote "$BIN_DIR"):\"\$PATH\""
  fi
}

print_path_instructions() {
  log "To run $COMMAND from anywhere, add this line to $PROFILE:"
  log "  $PATH_LINE"
}

add_to_profile() {
  mkdir -p "$(dirname "$PROFILE")"
  printf '\n%s\n%s\n' "$MARKER" "$PATH_LINE" >>"$PROFILE"
  log "Added $BIN_DIR to your PATH in $PROFILE."
}

setup_path() {
  step 5 "Setting up your PATH"
  if on_path; then
    log "$BIN_DIR is already on your PATH."
    return 0
  fi
  pick_profile
  if [ "$MODIFY_PATH" -eq 0 ]; then
    print_path_instructions
    return 0
  fi
  if [ -f "$PROFILE" ] && grep -Fq "$MARKER" "$PROFILE"; then
    log "$PROFILE already puts $BIN_DIR on your PATH."
    return 0
  fi
  if [ "$ASSUME_YES" -eq 1 ]; then
    add_to_profile
  elif can_prompt; then
    if ask "Add $BIN_DIR to your PATH in $PROFILE? [Y/n] "; then
      add_to_profile
    else
      print_path_instructions
    fi
  else
    print_path_instructions
  fi
}

finish() {
  pi_version=$(sed -n 's/^[[:space:]]*"pi":[[:space:]]*"\([^"]*\)".*/\1/p' "$VERSION_DIR/build.json" | head -n 1)
  printf '\nDone. %s %s (pi %s) is installed.\n' "$NAME" "$VERSION" "$pi_version"
  log "Start it with: $COMMAND"
  if ! on_path; then
    log "This terminal may not see it yet. Open a new terminal, or run: $BIN_DIR/$COMMAND"
  fi
  log "To remove it, delete $ROOT_DIR, $BIN_DIR/$COMMAND and the PATH line in your shell profile."
  log "Your settings and data in ~/$STATE_DIR_NAME are kept; delete that folder too only if you want them gone."

  if [ "$START" -eq 1 ] && can_prompt; then
    if ask "Start $NAME now? [Y/n] "; then
      cleanup
      exec "$BIN_DIR/$COMMAND" </dev/tty
    fi
  fi
}

main() {
  parse_args "$@"
  trap cleanup EXIT
  trap 'exit 1' HUP INT TERM
  setup_config

  step 1 "Checking your system"
  detect_system
  TMP_DIR=$(mktemp -d "${TMPDIR:-/tmp}/$COMMAND-install.XXXXXX") || die "Could not create a temporary folder."

  resolve_version
  download_and_verify
  install_build
  setup_path
  finish
}

main "$@"
