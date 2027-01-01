#!/data/data/com.termux/files/usr/bin/bash
# 启动管理后台（默认 3131 端口）
set -e
DIR="$(cd "$(dirname "$0")" && pwd)"
cd "$DIR"
mkdir -p data
for pid in $(ps -A -o pid,comm,args 2>/dev/null | awk '$2=="node" && /src\/web\/server\.js/ {print $1}'); do
  [ "$pid" = "$$" ] && continue
  kill "$pid" 2>/dev/null || true
done
sleep 1
setsid node src/web/server.js </dev/null >> data/web.log 2>&1 &
echo "web pid=$!  地址: http://127.0.0.1:${WEB_PORT:-3131}  日志: $DIR/data/web.log"
