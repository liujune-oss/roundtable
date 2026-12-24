#!/bin/zsh
set -eu
cd "${0:A:h}"
export PATH="$HOME/.local/bin:/opt/homebrew/bin:/usr/local/bin:$PATH"

if [[ ${1-} != --serve ]]; then
  if [[ ! -d 圆桌会议.app || scripts/roundtable.applescript -nt 圆桌会议.app/Contents/Resources/Scripts/main.scpt ]]; then
    /usr/bin/osacompile -s -o 圆桌会议.app scripts/roundtable.applescript
  fi
  if [[ ${1-} == --no-open ]]; then
    exec /usr/bin/open -g "$PWD/圆桌会议.app" --args --no-open
  fi
  exec /usr/bin/open "$PWD/圆桌会议.app"
fi

umask 077
mkdir -p "$HOME/Library/Logs"
exec >"$HOME/Library/Logs/Roundtable.log" 2>&1
if [[ ! -d node_modules ]]; then
  npm ci
fi
npm run build
exec node server/main.ts
