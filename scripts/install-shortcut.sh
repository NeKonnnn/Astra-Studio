#!/bin/sh
# Create an AstraStudio application launcher for Linux desktops.
set -e

ROOT="$(CDPATH= cd -- "$(dirname "$0")/.." && pwd)"
START="$ROOT/scripts/start.sh"
ICON="$ROOT/frontend/public/astra.png"
if [ ! -f "$ICON" ]; then
  ICON="$ROOT/assets/Astra_logo.png"
fi

chmod +x "$START" "$ROOT/scripts/install-shortcut.sh" 2>/dev/null || true

DESKTOP_DIR="${XDG_DATA_HOME:-$HOME/.local/share}/applications"
mkdir -p "$DESKTOP_DIR"
APP_FILE="$DESKTOP_DIR/astrastudio.desktop"

cat >"$APP_FILE" <<EOF
[Desktop Entry]
Type=Application
Name=AstraStudio
Comment=Start AstraStudio
Exec=sh -c 'cd "$ROOT" && sh "$START"'
Icon=$ICON
Terminal=true
Categories=Office;
EOF
chmod +x "$APP_FILE"

DESKTOP_HOME="$(xdg-user-dir DESKTOP 2>/dev/null || true)"
if [ -z "$DESKTOP_HOME" ] || [ ! -d "$DESKTOP_HOME" ]; then
  DESKTOP_HOME="$HOME/Desktop"
fi
if [ -d "$DESKTOP_HOME" ]; then
  cp "$APP_FILE" "$DESKTOP_HOME/AstraStudio.desktop"
  chmod +x "$DESKTOP_HOME/AstraStudio.desktop"
fi

printf "[ok] Shortcuts created:\n  %s\n" "$APP_FILE"
if [ -d "$DESKTOP_HOME" ]; then
  printf "  %s\n" "$DESKTOP_HOME/AstraStudio.desktop"
fi
