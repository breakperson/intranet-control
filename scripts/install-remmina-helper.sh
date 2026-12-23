#!/usr/bin/env bash
set -Eeuo pipefail

if [[ "$EUID" -eq 0 ]]; then
  printf '%s\n' "Run this installer as the desktop user, not with sudo."
  exit 1
fi

script_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)"
launcher_source="$script_dir/robot-rdp-launcher.py"
launcher_dir="${HOME}/.local/bin"
applications_dir="${XDG_DATA_HOME:-${HOME}/.local/share}/applications"
launcher="$launcher_dir/robot-rdp-launcher"
desktop_file="$applications_dir/robot-location-rdp.desktop"

if [[ ! -f "$launcher_source" ]]; then
  printf '%s\n' "The robot-rdp-launcher.py file must be next to this installer."
  exit 1
fi
for command_name in python3 remmina openssl xdg-mime; do
  if ! command -v "$command_name" >/dev/null 2>&1; then
    printf 'Required command not found: %s\n' "$command_name"
    exit 1
  fi
done

install -d -m 0755 "$launcher_dir" "$applications_dir"
install -m 0755 "$launcher_source" "$launcher"

escaped_launcher="${launcher//\\/\\\\}"
escaped_launcher="${escaped_launcher//\"/\\\"}"
printf '%s\n' \
  '[Desktop Entry]' \
  'Type=Application' \
  'Name=Robot monitor Remmina launcher' \
  'Comment=Open one-time robot RDP links in Remmina' \
  'NoDisplay=true' \
  'Terminal=false' \
  'MimeType=x-scheme-handler/robot-rdp;' \
  "Exec=\"$escaped_launcher\" %u" > "$desktop_file"
chmod 0644 "$desktop_file"
xdg-mime default robot-location-rdp.desktop x-scheme-handler/robot-rdp

if command -v update-desktop-database >/dev/null 2>&1; then
  update-desktop-database "$applications_dir"
fi

printf '%s\n' \
  "Installed the one-time RDP launcher for this desktop user." \
  "Registered robot-rdp:// links to retrieve credentials once and open Remmina."
