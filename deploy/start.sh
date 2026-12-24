#!/usr/bin/env bash
# Weekender 알림 중계기를 뒤에서 띄운다. 설정은 ~/.weekender.env에서 읽는다 (config/env.example 참고).
set -e
cd "$(dirname "$0")/.."
export WEEKENDER_ENV="${WEEKENDER_ENV:-$HOME/.weekender.env}"
[ -f "$WEEKENDER_ENV" ] || { echo "설정 파일이 없습니다: $WEEKENDER_ENV"; exit 1; }
if [ -f relay.pid ] && kill -0 "$(cat relay.pid)" 2>/dev/null; then echo "이미 실행 중입니다 (PID $(cat relay.pid))"; exit 0; fi
nohup node relay/server.js >> relay.log 2>&1 &
echo $! > relay.pid
sleep 1
if kill -0 "$(cat relay.pid)" 2>/dev/null; then echo "띄웠습니다 (PID $(cat relay.pid)). 로그: $(pwd)/relay.log"; tail -n 1 relay.log
else echo "뜨지 못했습니다. 로그를 확인해 주세요:"; tail -n 20 relay.log; exit 1; fi
