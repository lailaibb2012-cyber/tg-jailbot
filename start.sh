#!/data/data/com.termux/files/usr/bin/bash
# 后台启动 bot（脱离终端，关掉终端也不会死），日志写到 data/bot.log
set -e
DIR="$(cd "$(dirname "$0")" && pwd)"
cd "$DIR"
mkdir -p data
# 先杀掉旧实例，避免两个 bot 抢消息（409 Conflict）。只匹配 comm=node，别误杀自己
for pid in $(ps -A -o pid,comm,args 2>/dev/null | awk '$2=="node" && /src\/index\.js/ {print $1}'); do
  [ "$pid" = "$$" ] && continue
  kill "$pid" 2>/dev/null || true
done
sleep 1
setsid node src/index.js </dev/null >> data/bot.log 2>&1 &
echo "bot pid=$!  日志: $DIR/data/bot.log"
