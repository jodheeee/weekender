#!/usr/bin/env bash
# start.sh로 띄운 알림 중계기만 끈다.
cd "$(dirname "$0")/.."
if [ -f relay.pid ] && kill -0 "$(cat relay.pid)" 2>/dev/null; then kill "$(cat relay.pid)" && echo "껐습니다 (PID $(cat relay.pid))"; else echo "실행 중이 아닙니다"; fi
rm -f relay.pid
