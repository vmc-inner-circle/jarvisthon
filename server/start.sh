#!/bin/sh
# 서버형 문항 서버(problems/*/server/serve.sh)를 띄우고 중계 서버(node)를 앞에 둔다.
# 문항 서버가 죽으면 2초 뒤 다시 띄운다(세션은 메모리에만 있어 사라진다).
# p97 레이싱 완주 기록 — 행사장 화면 최단기록용(arena.js raceBest). 볼륨에 둬서 재시작해도 남는다
export P97_RECORDS="${P97_RECORDS:-$(dirname "${STATE_FILE:-/data/state.json}")/p97-races.jsonl}"
if [ -n "$ARENA_SOLO_UNTIL" ]; then
  export EVENT_P97_RECORDS="$P97_RECORDS"
  export P97_RECORDS="$(dirname "$P97_RECORDS")/solo-races.jsonl"
fi
for s in problems/*/server/serve.sh; do
  [ -f "$s" ] || continue
  # 행사 후 개인 재도전에서는 p34(거래처 AI = Claude API)를 띄우지 않는다 — challenge.js SOLO_CLOSED
  if [ -n "$ARENA_SOLO_UNTIL" ]; then case "$s" in *p34-*) continue ;; esac; fi
  ( while true; do sh "$s"; echo "[start] $s 종료 — 2초 뒤 다시 띄움"; sleep 2; done ) &
done
exec node index.js
