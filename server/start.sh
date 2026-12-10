#!/bin/sh
# 서버형 문항 서버(problems/*/server/serve.sh)를 띄우고 중계 서버(node)를 앞에 둔다.
# 문항 서버가 죽으면 2초 뒤 다시 띄운다(세션은 메모리에만 있어 사라진다).
for s in problems/*/server/serve.sh; do
  [ -f "$s" ] || continue
  ( while true; do sh "$s"; echo "[start] $s 종료 — 2초 뒤 다시 띄움"; sleep 2; done ) &
done
exec node index.js
