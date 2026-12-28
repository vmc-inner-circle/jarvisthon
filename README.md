# 자비스톤 런타임

팀 디스코드 채널에 **내가 쓴 메시지**를 **내 PC의 에이전트**(Claude Code · Codex · Antigravity)가 받아 이 폴더에서 일하고, 내가 정한 이름·사진으로 답합니다.

```
내 PC: 런타임 ──(나가는 연결 하나)──▶ 운영진 서버 ◀──▶ 디스코드 봇(하나) ── 팀 채널
         └─ claude -p / codex exec / agy -p (이미 로그인된 내 구독)
```

- 구독 토큰은 내 PC 밖으로 나가지 않습니다. 서버로는 메시지 글자만 오갑니다.
- 내 자비스는 **내 메시지에만** 답합니다. 다른 팀원은 내 자비스에게 시킬 수 없습니다.

## 참가자: 설치와 연결

준비물: Node.js 18 이상, Claude Code·Codex·Antigravity 중 하나 이상(설치 + 로그인 완료).

```bash
cd 팀-레포-폴더
npx github:vmc-inner-circle/jarvisthon
```

1. 쓸 에이전트, 디스코드에 보일 이름, 프로필 이미지 주소(선택)를 고릅니다. 다시 고르려면 `--setup`
2. 화면에 나온 `연결 123456`을 자비스톤 디스코드 채널에 그대로 보냅니다(10분 안)
3. 자비스가 "연결됐어요"라고 답하면 끝. 런타임 창은 켜 둡니다

채널에서 쓰는 말

| 보내는 말 | 하는 일 |
|---|---|
| 아무 메시지 | 내 자비스가 이 폴더에서 일하고 답한다(채널마다 대화가 이어진다) |
| `새 대화` | 이 채널의 대화를 처음부터 |
| `멈춰` | 진행 중인 작업과 대기열을 멈춘다 |

에이전트는 확인 없이 명령을 실행하는 모드로 돈다(내 메시지만 받으므로 내가 터미널에서 시키는 것과 같다). 작업 폴더는 런타임을 켠 폴더다.

## 연습 채점

런타임이 켜져 있으면 에이전트가 터미널에서 바로 부를 수 있다(런타임이 PATH에 넣어 준다). 사람이 쳐도 된다.

| 명령 | 하는 일 |
|---|---|
| `jarvisthon problems` | 연습 문항 목록(번호·난이도·질문) |
| `jarvisthon get <번호\|all>` | 지문(`prompt.md`)과 입력(`input/`)을 `./problems/<문항>/`로 받는다 |
| `jarvisthon submit <번호> <답.json>` | 연습 채점 — **PASS · FAIL · FORMAT 한 단어만** 나온다. 정답·틀린 이유는 주지 않는다. **행사 서버에서는 닫혀 있다**(상한 없는 찍기 통로라, 12/11) — 제출은 포털 MCP `submit_answer`로 한다. 시험 서버는 `PRACTICE_SUBMIT=on` |

- 디스코드에 연결된 런타임만 쓸 수 있다. 제출은 1초에 한 번.
- **풀면 통과**(12/11): 따로 본 채점이 없다 — 풀이 시간 안에 여기서 받은 PASS가 곧 점수다. 사람이 만든 답·인증번호는 시상 전 세션 로그 감사로 0점 처리한다. **찍기도 금지**(12/11 최수민) — `submit_answer`는 풀이 방법(`method`)을 필수로 받아 답 원문과 함께 `/data/practice.jsonl`에 남기고, 팀×문항 FAIL 상한에 닿으면 더 받지 않는다(FORMAT은 세지 않음). 상한은 답 형식으로 정한다(12/12, `arena.js` `failCapOf`) — 선택 하나(`one_of`·지점·이름) 1번 · 숫자 1~2개 3번 · 미끼가 있는 관문(p64·p65) 1번 · 나머지 `ARENA_MAX_FAILS`(기본 20). 답 칸이 작으면 20번 안에 모든 경우를 낼 수 있어서다(p10 지점 6곳 → 4번째, p04 단순 순위 → 2번째에 PASS). 문항 상한은 `get_problem`에 적힌다. **상한은 10분마다(벽시계 :00·:10·…) 모두 초기화된다**(12/12 최수민, `ARENA_FAIL_WINDOW_MS`). 운영진은 `GET·POST /api/admin/attempts`(`x-admin-key`, POST `{team, id}`)로 보고 되돌린다.

## 행사 후 개인 재도전

행사 때 연결한 MCP 주소는 재로그인이나 재설정 없이 그대로 쓴다. 처음 연결할 때는 `https://www.vibemafiaclub.com/jarvisthon/mcp`에 로그인하고 개인 연결 안내를 복사한다. 개인 모드는 행사 때 발급한 서명 토큰(원래 만료 시각 12월 13일 06시)과 개인용 토큰을 `ARENA_SOLO_UNTIL`(2027년 1월 13일 0시, 한국 시간)까지만 받는다. 팀 선택 없이 두 주소 모두 같은 계정의 개인 기록을 쓴다. 사용량 보고는 받지 않는다.

개인 포털의 **실시간 개인 현황판**을 누르면 `/stage/solo`가 새 탭에서 열린다. 포털과 같은 브라우저에서 저장한 토큰으로 `/api/solo-board`를 3초마다 조회한다. 직접 링크에는 토큰을 넣지 않는다. 내 계정은 난이도별 진행도와 이름을 보고, 다른 계정은 고정 별칭으로만 표시된다. 열린 문제를 하나 이상 해결하면 순위에 오른다. 해결 수가 같으면 레이싱 최단 기록(기록 있는 사람 먼저), 초고급 해결 수 순으로 비교한다. 모두 같으면 공동 순위다. 새 초고급 해결은 배너로 알리며 소리는 화면에서 켤 수 있다.

`/api/board`와 현장 화면은 행사 때의 `arena.json`과 레이싱 기록만 읽는다. 재도전은 `/data/solo.json`, `retry-gates.json`, `solo-races.jsonl`을 쓴다. 시한이 지나면 개인 로그인과 제출은 닫히며 파일은 보존한다. 풀 때마다 운영진 비용이 드는 p61(SOLAPI 문자)·p63(SOLAPI 음성)·p64(Resend 메일)·p65(Vapi 통화 — 12/14 번호·assistant 삭제)·p34(거래처 AI = Claude API, 문항 서버도 띄우지 않음)는 개인 모드에서 목록·지문·입력·제출·발송·상담봇 도구를 모두 닫는다(12/14 최수민, `challenge.js` `SOLO_CLOSED`) — 95문항. 환경 변수를 제거하면 기존 행사 모드가 된다. 로컬 검증은 `node scripts/e2e-solo.js`.

## 자비스톤 포털 · MCP · 현황판 (12/11 — 행사 본 경로)

12/11 싱크 5에서 참가 방식을 바꿨다: 디스코드 대신 **각자 쓰던 에이전트에 자비스톤 MCP만 붙여** 푼다. 위 런타임·디스코드 경로는 예비로 남는다.

```
참가자: vibemafiaclub.com/jarvisthon/mcp (구글 로그인 → 참가자 확인) ─서명 토큰→ jarvisthon.vibemafiaclub.com/portal
        포털: 팀(TEAM 1~12) 고르기 · 팀 문제 목록 · 문제 상세(지문) · 지금 풀고 있는 사람 · MCP 연결 안내문(토큰 포함 주소)
에이전트: 포털 안내문을 그대로 붙여 넣는다 — "https://jarvisthon.vibemafiaclub.com/mcp?t=<토큰>\n\n위 링크의 MCP를 연결해줘"
          (에이전트가 스스로 claude mcp add·codex mcp add 등을 실행한다)
현장 화면: https://jarvisthon.vibemafiaclub.com/board (로그인 없음)
초고급 현황 화면: https://jarvisthon.vibemafiaclub.com/stage (로그인 없음) — 팀별 해결 수·초고급 칩. 팀이 초고급을 처음 풀면 소리·컨페티·5초 배너, 겹치면 차례로. 띄운 뒤 화면을 한 번 클릭해야 소리가 난다
```

- MCP 도구(`server/arena.js`): `list_problems`(문항·팀 진행 상태, `only_open`) · `get_problem`(지문·입력 파일 목록, 부르면 '지금 풀고 있는 사람'에 오름 — 점유 아님, 여럿이 같이 풀어도 된다) · `get_assets`(입력 파일 받기 셸 명령, 30분 유효, `os: posix|windows`) · `submit_answer`(`id`·`answer`·`method` 필수 → PASS·FAIL·FORMAT, PASS면 그 자리에서 팀 점수, FAIL이면 남은 횟수) · `stop_solving`(풀고 있는 사람에서 빠짐)
- 팀이 이미 푼 문항도 누구나 다시 풀어 낼 수 있다. 사람·문항마다 첫 PASS를 개인 기록(`arena.json` `personal`)으로 남기고, 포털·`list_problems`에 해결한 팀원 전부와 '나: 해결'을 보인다. 팀 점수·현황판은 그대로 팀 첫 PASS만
- 채점기는 연습 채점과 같다(풀면 통과). 팀·문항당 첫 PASS만 점수, 배점 왕초보 1 · 초급 3 · 중급 5 · 고급 7 · 초고급 10(`ARENA_POINTS` JSON으로 바꾼다)
- 기록: `/data/arena.json`(팀·풀고 있는 사람·해결) · `/data/practice.jsonl`(`source: "mcp"` — 시상 전 감사용 시각·사람·팀)
- 토큰: www가 `JARVISTHON_ARENA_SECRET`(Vercel)으로 서명, 서버는 `ARENA_SECRET`(fly secrets, 같은 값)으로 확인. 만료 12/13 06:00
- 토큰 사용량(12/12): MCP `report_usage`가 작업 폴더의 Claude Code(`~/.claude/projects/<폴더>`)·Codex(`~/.codex/sessions`, 그 폴더 cwd만) 세션 로그에서 모델·토큰 숫자만 grep해 `/api/usage`로 보내는 셸 명령을 준다(30분 서명 주소, 대화 내용은 안 보냄). `submit_answer` 응답과 MCP instructions가 제출마다·30분마다 부르게 안내한다. 보기: `curl -H "x-admin-key: $CHALLENGE_ADMIN_KEY" https://jarvisthon.vibemafiaclub.com/api/admin/usage` (사람별 마지막 보고 + 팀 합계)
- 팀 바로잡기(12/12): `GET /api/admin/team`(배정 목록) · `POST /api/admin/team {"name":"조성근","team":4}`(`x-admin-key`). `team: 0`이면 팀에서 뺀다(운영진 계정). 그 사람이 지금 팀에서 딴 첫 해결은 새 팀으로 옮기고, 옛 팀에 같은 문항을 푼 팀원이 있으면 그 사람 이름으로 점수를 남긴다. 참가자가 포털에서 직접 옮긴 경우(`/api/team`)는 점수가 옛 팀에 남는다
- 마감: `curl -X POST https://jarvisthon.vibemafiaclub.com/api/admin/config -H "x-admin-key: $CHALLENGE_ADMIN_KEY" -d '{"closeAt":"2026-12-12T18:00:00+09:00"}'` — 현황판이 카운트다운하고, 그 뒤 제출을 닫는다
- 로컬 시험: `node scripts/e2e-arena.js`(자동) · `--serve`(띄워 두고 포털·MCP 주소 출력)

## 운영진: 서버

**운영 중: Fly.io app `jarvisthon`**(도쿄 nrt, shared-cpu-1x 1GB — 12/12 행사 중엔 shared-cpu-1x가 CPU 한도 소진으로 막혀 performance-4x 8GB로 올렸다가 12/14 개인 재도전만 남아 내림, 볼륨 `jarvisthon_data`→`/data`, 상시 1대) · 주소 `wss://jarvisthon.vibemafiaclub.com/runtime`(호스팅케이알 CNAME → `jarvisthon.fly.dev`) · Free 플랜(월 $5 사용량 안) · **행사 후 정리는 context-hub `system/queue/079_자비스톤-행사후-정리.md`(최수민이 "자비스톤 행사 끝났어"라고 하면 브리핑 → 승인 → 일괄 정리. 앱 삭제는 `/data` 백업 뒤)**

```bash
uv run server/ship.py --dry-run   # 두 레포 main 확인 → 빌드(약 2분) → 배포본과 무엇이 다른지(배포 안 함)
uv run server/ship.py             # 위 + fly deploy + 배포 뒤 재대조·포트 점검. 문항 원본은 ../jarvisthon-problems
uv run server/ship.py --verify    # 빌드·배포 없이 배포본 대조 + 포트 점검(20초) — fly secrets만 바꾼 뒤에도
# 손으로 할 때: uv run server/build-problems.py <문항 원본 폴더> → cd server && fly deploy --remote-only --ha=false
fly logs -a jarvisthon
```

**상태 파일 보호(12/12)**: `/data/arena.json`(점수판)·`state.json`·`challenge.json`은 임시 파일에 쓰고 바꿔 끼운다(`server/store.js`) — 저장 중 0바이트인 순간이 없다. 종료 신호(배포·재시작)를 받으면 모아 둔 점수 저장을 마치고 끈다. 본 파일을 못 읽으면 `/data/backups/<이름>-<시각>.json` 중 최신 정상본으로 시작하고(로그 `[store]`), 그것도 없으면 빈 판으로 덮어쓰지 않고 멈춘다. `ship.py`는 배포 직전 이 백업을 뜨고(JSON 확인), 배포 뒤 팀별 해결 수가 줄었는지 대조한다. 되돌리기는 `ship.py`가 실패 때 출력하는 명령(복사 후 `pkill -9`)을 쓴다 — `fly machine restart`는 종료 저장이 지금 상태로 다시 덮어쓴다.

로컬에서 띄울 때:

```bash
cd server && npm install
DISCORD_TOKEN=… ALLOWED_GUILDS=<서버ID> STATE_FILE=./state.json node index.js
```

- 런타임 접속 주소: `wss://<호스트>/runtime` (기본값은 `runtime/cli.js`의 `DEFAULT_SERVER`), 상태: `GET /health`
- **봇 끄기**: `DISCORD_BOT=off`면 디스코드에 접속하지 않고 포털·MCP·채점만 돈다. 2026-12-29부터 `server/fly.toml`에 넣어 봇을 꺼 둔 상태 — 다시 켜려면 그 줄을 지우고 배포한다
- 봇 권한: 메시지 읽기·보내기, **웹훅 관리**(에이전트 이름·사진을 웹훅으로 보인다). 개발자 포털에서 **Message Content Intent**를 켠다
- 진행 상황은 웹훅 메시지 하나를 1.5초마다 고쳐 쓴다(채널 전송 한도)
- `state.json`: 런타임 키 ↔ 디스코드 사용자 연결
- **인증 관문**(`server/challenge.js`, 문항 p61·p62·p63·p64): `/c/sms/<요청번호>`(SOLAPI 실제 문자 인증 — 문자·전화·메일 모두 아무 번호·주소나 받는다(12/12 허용목록 해제), 번호·주소당·시간당 발송 상한만) · `/c/gate/<요청번호>`(「에이전트 접근 금지」 확인 페이지 + 봇 탐지 + 레이아웃 증명 — 확인마다 무작위 CSS 배치를 뒤섞은 스크립트로 보내 브라우저가 그린 너비를 서버 계산과 맞춘다, 12/11) · `/c/ars/<요청번호>`(SOLAPI 음성 전화로 24자리 — 건당 약 200원, 발신번호와 같은 번호로는 못 받음) · `/c/mail/<요청번호>`(Resend 인증 메일 + 4초 뒤 미끼 메일, 링크는 요청한 브라우저 쿠키로만 · 한 요청에서 링크 하나만 열린다) · `/c/redeem`(채점기 전용, `x-admin-key`). 기록 `/data/challenge.json`. secrets: `CHALLENGE_SECRET` · `CHALLENGE_ADMIN_KEY`(채점 엔진의 `JARVISTHON_CHALLENGE_ADMIN`과 같은 값) · `SOLAPI_KEY` · `SOLAPI_SECRET` · `SOLAPI_SENDER`. `EMAIL_SALT` · `RESEND_API_KEY` · `MAIL_FROM`. 로컬 시험은 `SOLAPI_DRYRUN=1` · `MAIL_DRYRUN=1`(발송 대신 로그)

## 시험

```bash
npm test            # 디스코드 없이: 중계 + 실제 런타임 + 실제 에이전트 CLI (claude codex agy)
node scripts/e2e-local.js claude   # 하나만
```

확인하는 것: 연결 코드 → 파일 만들기 → 대화 이어 가기 → 남의 메시지 무시.

```bash
node scripts/e2e-practice.js claude   # 연습 채점: 연결 전 거절 · 목록 · 받기 · PASS/FAIL/FORMAT · 에이전트가 스스로 p01을 받아 풀고 제출
```
