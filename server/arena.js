// 자비스톤 포털·MCP·현황판 (12/11 싱크 5 최수민 — 디스코드 대신 각자 쓰던 에이전트에 MCP만 붙여 푼다)
// - 참가자는 vibemafiaclub.com/jarvisthon/mcp 에서 구글 로그인 → 서명된 토큰을 받아 /portal 로 온다(www와 ARENA_SECRET 공유)
// - /portal: 팀 고르기 · 팀 문제 목록·상세(지문) · 지금 풀고 있는 사람 · MCP 연결 명령
//   (12/11 밤 최수민: 점유 개념은 없앤다 — 한 문항을 여럿이 같이 풀 수 있고, 풀고 있는 사람 목록만 보인다)
// - /mcp: Streamable HTTP(무상태 JSON-RPC) — list_problems · get_problem · get_assets · submit_answer · stop_solving · report_usage
// - report_usage(12/12 최수민 "소모한 토큰량과 모델을 주기적으로 전송"): 모델은 자기 토큰을 모르므로 셸 명령이 이 폴더의 Claude Code·Codex 세션 로그에서
//   model·usage 조각만 grep해 /api/usage 로 보낸다(대화 내용은 보내지 않는다). 서버가 합산해 사람별 마지막 보고를 남긴다. 제출할 때마다 부르게 안내한다
// - /board: 행사장 화면 — 팀 점수·최근 해결·마감 카운트다운
// - /stage: 행사장 화면 — 팀별 해결 수·초고급 해결 칩, 팀이 초고급을 처음 풀면 소리·컨페티·5초 배너(12/11 최수민)
// 채점은 practice.js의 연습 채점기를 그대로 쓴다(12/11 "풀면 통과" — 연습 입력 PASS가 곧 점수, REQUIREMENTS §0)
import { readState, writeJsonAtomic } from "./store.js";
import { SOLO_CLOSED } from "./challenge.js";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import zlib from "node:zlib";

const HERE = path.dirname(fileURLToPath(import.meta.url));
// 팔찌 12색(context-hub sessions/261212_session8/wristband/build.py T4와 같은 순서). 12/12 행사는 10팀(teams.md)이라 11·12(라임·갈색)는 포털에 띄우지 않는다
const TEAM_COUNT = Number(process.env.ARENA_TEAM_COUNT || 10);
export const TEAMS = [
  ["빨강", "#FF4545"], ["노랑", "#FFE84A"], ["초록", "#2FD35F"], ["하늘", "#5CC8FF"], ["파랑", "#3D6BFF"], ["보라", "#A070FF"],
  ["분홍", "#FF6FBF"], ["흰색", "#F4F4F4"], ["민트", "#3DE8C8"], ["빨강주황", "#FF6A2B"], ["라임", "#C8F03C"], ["갈색", "#C8905A"],
].map(([name, color], i) => ({ no: i + 1, name, color })).slice(0, TEAM_COUNT);
// 배점 — REQUIREMENTS §7 12/10 숫자 안(조명근). 확정되면 ARENA_POINTS(JSON)로 바꾼다
const POINTS = { 왕초보: 1, 초급: 3, 중급: 5, 고급: 7, 초고급: 10, ...JSON.parse(process.env.ARENA_POINTS || "{}") };
const ORDER = ["왕초보", "초급", "중급", "고급", "초고급"];
const MIN_GAP_MS = 1000;
// 찍기 금지(12/11 최수민) — 팀×문항 FAIL 상한. FORMAT은 세지 않는다. 운영진이 /api/admin/attempts로 되돌린다
const MAX_FAILS = Number(process.env.ARENA_MAX_FAILS || 20);
// 상한은 10분마다(벽시계 :00·:10·…) 모두 초기화한다(12/12 최수민) — 막힌 팀도 다음 창에서 다시 낸다
const FAIL_WINDOW_MS = Number(process.env.ARENA_FAIL_WINDOW_MS || 10 * 60 * 1000);
// 답 칸이 작으면 20번 안에 모든 경우를 낼 수 있다(12/12 검토: p10 지점 6곳 → 4번째, p04 단순 순위 → 2번째에 PASS).
// 답 형식(meta.json parts.<질문>.answer)으로 상한을 정한다 — 선택 하나 1번 · 숫자 1~2개 3번 · 나머지 MAX_FAILS
// 관문 문항 중 미끼가 있는 것 — 토큰은 추측할 수 없지만 진짜·미끼 토큰을 둘 다 받아 두고 차례로 내면 함정을 피해 간다
//   p64: 인증 요청을 두 번 받아 한 번은 진짜, 한 번은 미끼 링크를 연다 · p65: 빈 시간마다 다시 전화해 변경번호를 여럿 받는다
const FAIL_CAP_OVERRIDE = { p64: 1, p65: 1 };
export function failCapOf(answer, id) {
  if (FAIL_CAP_OVERRIDE[id]) return FAIL_CAP_OVERRIDE[id];
  const t = Object.values(answer || {});
  if (!t.length || !t.every((x) => typeof x === "string")) return MAX_FAILS;
  if (t.length === 1 && /^(one_of|branch$|name$)/.test(t[0])) return 1;
  if (t.length <= 2 && t.every((x) => /^(int|float)/.test(x))) return 3;
  return MAX_FAILS;
}
const LOG_ANSWER_MAX = 50_000; // 감사 기록에 남기는 답 원문 길이
const MAX_BODY = 2 * 1024 * 1024;
const ASSET_TTL_MS = 30 * 60 * 1000; // get_assets가 주는 받기 주소 유효 시간 — 참가자 토큰을 셸 명령에 남기지 않는다
const ASSET_CACHE = path.join(process.env.ARENA_ASSET_CACHE || "/tmp/jarvisthon-assets", String(Date.now())); // 프로세스마다 새로 — 문항을 고쳐 다시 띄우면 옛 묶음을 쓰지 않는다
const SOLVING_TTL_MS = 90 * 60 * 1000; // 이만큼 활동(받기·제출)이 없으면 '풀고 있는 사람'에서 숨긴다

export function signToken(secret, payload) {
  const body = Buffer.from(JSON.stringify(payload)).toString("base64url");
  const sig = crypto.createHmac("sha256", secret).update(body).digest("base64url");
  return `${body}.${sig}`;
}
// 12/12 www가 발급한 행사 참가자 토큰만 개인 재도전 종료까지 같은 계정으로 인정한다.
// 파일 다운로드·사용량 보고 등 다른 서명 주소의 유효 기간은 바꾸지 않는다.
const EVENT_EXP = Date.parse("2026-12-13T06:00:00+09:00");
function isEventToken(p) {
  return p.exp === EVENT_EXP && typeof p.name === "string" &&
    typeof p.uid === "string" && /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(p.uid) &&
    Object.keys(p).length === 3;
}

function signedPayload(secret, token) {
  if (!secret || typeof token !== "string") return null;
  const [body, sig, extra] = token.split(".");
  if (!body || extra !== undefined || !/^[A-Za-z0-9_-]{43}$/.test(sig ?? "")) return null;
  const want = crypto.createHmac("sha256", secret).update(body).digest("base64url");
  if (sig.length !== want.length || !crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(want))) return null;
  try {
    const p = JSON.parse(Buffer.from(body, "base64url").toString());
    if (!p.uid) return null;
    return p;
  } catch {
    return null;
  }
}

export function verifyToken(secret, token) {
  const p = signedPayload(secret, token);
  return p?.exp && Date.now() > p.exp ? null : p;
}

export function createArena(options) {
  const { soloUntil, stateFile } = options;
  if (!soloUntil) return arenaHandler(options);
  if (!Number.isFinite(Date.parse(soloUntil))) throw new Error("ARENA_SOLO_UNTIL 시각 오류");
  // 행사 데이터에는 읽기 전용 점수판 함수로만 접근한다. 저장·관리자·MCP 경로는 모두 개인 파일만 쓴다.
  const eventBoard = arenaHandler({ ...options, soloUntil: null, boardOnly: true });
  return arenaHandler({ ...options, stateFile: path.join(path.dirname(stateFile), "solo.json"), eventBoard });
}

function arenaHandler({ practice, stateFile, logFile, secret, adminKey, baseUrl, log = console.log, soloUntil, boardOnly, eventBoard }) {
  const solo = !!soloUntil;
  // 행사 후 재도전에서는 운영진 비용이 드는 문항(SOLO_CLOSED)을 목록에서 빼고 지문·제출도 막는다
  const closedOf = (q) => solo && q && SOLO_CLOSED[q.id] ? `${q.id}는 행사 후 재도전에서 닫았어요(풀 때마다 ${SOLO_CLOSED[q.id]} 비용이 들어요).` : null;
  const state = load();
  const lastSubmit = new Map();
  let saveTimer = null;

  function load() {
    {
      const st = { teams: {}, solving: {}, solved: {}, personal: {}, events: [], config: {}, mcp: {}, fails: {}, usage: {}, ...readState(stateFile, () => ({})) };
      // 개인 해결 기록(12/11 추가) — 옛 파일은 팀 첫 해결자를 옮겨 채운다
      for (const [key, s] of Object.entries(st.solved)) { const [team, id] = key.split(":"); st.personal[`${s.uid}:${id}`] ??= { name: s.name, team: solo ? team : Number(team), at: s.at }; }
      // 옛 점유(claims) 기록은 '풀고 있는 사람'으로 옮긴다
      for (const [key, c] of Object.entries(st.claims ?? {})) (st.solving[key] ??= {})[c.uid] = { name: c.name, at: c.at };
      delete st.claims;
      return st;
    }
  }
  // 바뀐 것을 0.2초 모아 한 번에 쓴다. 종료 신호를 받으면 index.js가 flush()로 남은 것을 마저 쓴다
  let dirty = false;
  function save() {
    dirty = true;
    clearTimeout(saveTimer);
    saveTimer = setTimeout(flush, 200);
  }
  function flush() {
    clearTimeout(saveTimer);
    if (!dirty) return;
    dirty = false;
    try { writeJsonAtomic(stateFile, state); } catch (e) { dirty = true; console.error(`[arena] 저장 실패: ${e.message}`); }
  }
  const closeAt = () => soloUntil || state.config.closeAt || process.env.ARENA_CLOSE_AT || null;
  const isClosed = () => !!closeAt() && Date.now() >= Date.parse(closeAt());
  // 문항 공개 시각 — 그 전에는 목록·지문·입력·제출을 막는다(12/12 최수민 "행사 시간이 될 때까지 공개되지 않게"). 관리자 config openAt으로 바꾼다
  const openAt = () => state.config.openAt || process.env.ARENA_OPEN_AT || "2026-12-12T14:30:00+09:00";
  const isOpen = () => Date.now() >= Date.parse(openAt());
  const openLabel = () => new Date(openAt()).toLocaleString("ko-KR", { timeZone: "Asia/Seoul", month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" });
  const pointsOf = (q) => POINTS[q.difficulty] ?? 1;
  // 개인 모드에서는 서명으로 확인한 계정만 점수·풀이·오답의 소유자가 된다.
  const teamOf = (uid) => solo ? uid : state.teams[uid]?.team ?? null;
  const k = (team, id) => `${team}:${id}`;
  const caps = new Map();
  // 지금 10분 창이 기록된 창과 다르면 FAIL 횟수를 모두 비운다 — 횟수를 읽는 곳마다 먼저 부른다
  const failWindow = () => Math.floor(Date.now() / FAIL_WINDOW_MS);
  const nextResetLabel = () => new Date((failWindow() + 1) * FAIL_WINDOW_MS).toLocaleTimeString("ko-KR", { timeZone: "Asia/Seoul", hour: "2-digit", minute: "2-digit", hour12: false });
  function rollFails() {
    if (state.failsWindow === failWindow()) return;
    state.failsWindow = failWindow();
    state.fails = {};
    save();
  }
  const capOf = (q) => {
    if (!caps.has(q.id)) {
      let answer = null;
      try { answer = JSON.parse(fs.readFileSync(path.join(practice.dir, q.folder, "meta.json"), "utf8")).parts?.[q.part]?.answer; } catch {}
      caps.set(q.id, failCapOf(answer, q.id));
    }
    return caps.get(q.id);
  };

  // 같은 폴더(입력)를 쓰는 다른 문항 — 한 번 받으면 다시 받지 않아도 된다
  function siblingsNote(q) {
    const sib = practice.index.filter((x) => x.folder === q.folder && x.id !== q.id).map((x) => x.id);
    return sib.length ? `\n- 같은 입력을 쓰는 문항: ${sib.join(", ")} — problems/${q.folder}/ 가 이미 있으면 다시 받지 않아도 된다.` : "";
  }
  const assetSig = (folder) => signToken(secret, { uid: "asset", f: folder, exp: Date.now() + ASSET_TTL_MS });
  // 폴더별 tar.gz를 한 번만 만들고 재사용한다(동시 요청은 같은 작업을 기다린다)
  const building = new Map();
  function assetFile(folder) {
    const out = path.join(ASSET_CACHE, `${folder}.tar.gz`);
    if (fs.existsSync(out)) return Promise.resolve(out);
    if (!building.has(folder)) {
      fs.mkdirSync(ASSET_CACHE, { recursive: true });
      const tmp = `${out}.${process.pid}.${Date.now()}.tmp`;
      building.set(folder, new Promise((resolve, reject) => {
        const t = spawn("tar", ["-czf", tmp, "-C", path.join(practice.dir, folder), "prompt.md", "input"]);
        t.on("error", reject);
        t.on("close", (code) => {
          building.delete(folder);
          if (code !== 0) return fs.rm(tmp, { force: true }, () => {}), reject(new Error(`tar ${code}`));
          fs.renameSync(tmp, out);
          resolve(out);
        });
      }));
    }
    return building.get(folder);
  }

  // 지금 풀고 있는 사람(최근 활동 순). 팀이 이미 푼 문항도 다시 풀 수 있다
  function solversOf(team, id) {
    const now = Date.now();
    return Object.entries(state.solving[k(team, id)] ?? {})
      .filter(([, v]) => now - Date.parse(v.at) < SOLVING_TTL_MS)
      .sort((a, b) => Date.parse(b[1].at) - Date.parse(a[1].at))
      .map(([uid, v]) => ({ uid, name: v.name }));
  }
  function problemsFor(team, uid) {
    return practice.index.filter((q) => !closedOf(q)).map((q) => {
      const s = team ? state.solved[k(team, q.id)] : null;
      const solvers = team ? solversOf(team, q.id) : [];
      const solvedBy = team ? teamSolvers(team, q.id) : [];
      return {
        id: q.id, title: q.title, ask: q.ask, difficulty: q.difficulty, points: pointsOf(q),
        status: s ? "solved" : "open",
        by: s?.name ?? null,
        solvers: solvers.map((x) => x.name),
        mine: solvers.some((x) => x.uid === uid),
        solvedBy: solvedBy.map((x) => x.name), // 이 문항을 PASS한 팀원 전부(푼 순서)
        mineSolved: !!state.personal[`${uid}:${q.id}`],
      };
    });
  }

  // 이 문항을 PASS한 팀원(푼 순서) — 팀 점수와 별개인 개인 기록
  function teamSolvers(team, id) {
    const tail = `:${id}`;
    return Object.entries(state.personal)
      .filter(([key, v]) => v.team === team && key.endsWith(tail))
      .map(([key, v]) => ({ uid: key.slice(0, -tail.length), name: v.name, at: v.at }))
      .sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
  }

  // 풀기 시작(또는 활동 갱신) — 여럿이 같이 풀 수 있다
  function startSolving(user, id) {
    const team = teamOf(user.uid);
    const key = k(team, id);
    (state.solving[key] ??= {})[user.uid] = { name: user.name, at: new Date().toISOString() };
    save();
  }
  function stopSolving(user, id) {
    const key = k(teamOf(user.uid), id);
    if (!state.solving[key]?.[user.uid]) return;
    delete state.solving[key][user.uid];
    if (!Object.keys(state.solving[key]).length) delete state.solving[key];
    save();
  }
  function problemDetail(team, uid, q) {
    const files = practice.filesOf(q.folder);
    const row = problemsFor(team, uid).find((p) => p.id === q.id);
    return {
      ...row,
      prompt: fs.readFileSync(path.join(practice.dir, q.folder, "prompt.md"), "utf8"),
      fileCount: files.length,
      size: files.reduce((a, f) => a + f.size, 0),
      files: files.slice(0, 50),
    };
  }

  function teamScore(team) {
    let points = 0, solved = 0;
    const byDiff = Object.fromEntries(ORDER.map((d) => [d, 0]));
    for (const [key, s] of Object.entries(state.solved)) {
      if (!key.startsWith(`${team}:`)) continue;
      if (solo && closedOf(practice.byId.get(key.split(":")[1]))) continue;
      points += s.points; solved += 1;
      if (s.difficulty in byDiff) byDiff[s.difficulty] += 1;
    }
    return { points, solved, byDiff };
  }

  async function submit(user, id, answer, method) {
    const team = teamOf(user.uid);
    if (!team) return { error: "포털에서 팀을 먼저 골라 주세요" };
    if (isClosed()) return { error: "제출이 마감됐어요" };
    const q = practice.byId.get(String(id ?? "").toLowerCase());
    if (!q) return { error: `없는 문항 번호: ${id}` };
    if (closedOf(q)) return { error: closedOf(q) };
    if (answer === undefined || answer === null) return { error: "answer가 없어요 — 지문의 「결과 형식」대로 답을 넣어 주세요" };
    const how = typeof method === "string" ? method.trim() : "";
    if (how.length < 10) return { error: "method가 없어요 — 어떻게 풀었는지(쓴 도구·스크립트·판단 근거)를 한두 줄로 적어 주세요. 찍은 답은 0점 처리합니다" };
    const key = k(team, q.id);
    rollFails();
    const fails = state.fails[key] ?? 0;
    const cap = capOf(q);
    if (!state.solved[key] && fails >= cap) return { error: `${q.id}는 ${solo ? "" : "우리 팀이 "}FAIL ${fails}번이라 더 낼 수 없어요(이 문항 상한 ${cap}번, 찍기 방지). ${nextResetLabel()}에 횟수가 초기화되니 그때까지 풀이를 다시 보세요` };
    if (Date.now() - (lastSubmit.get(user.uid) ?? 0) < MIN_GAP_MS) return { error: "1초에 한 번만 낼 수 있어요. 잠시 뒤 다시 내 주세요" };
    lastSubmit.set(user.uid, Date.now());
    const submission = typeof answer === "string" ? answer : JSON.stringify(answer);
    // p97 레이스 세션ID → 낸 사람(결과 무관) — /stage 레이싱 최단기록에 이름을 붙인다
    if (q.id === "p97") {
      const sid = String(submission.match(/"세션ID"\s*:\s*"([^"]{4,64})"/)?.[1] ?? "");
      if (sid && !(state.races ??= {})[sid]) { state.races[sid] = { name: user.name, team }; save(); }
    }
    if (typeof submission !== "string") return { error: "answer 형식을 읽을 수 없어요" };
    if (submission.length > MAX_BODY) return { error: "답이 너무 커요" };
    const t0 = Date.now();
    const r = await practice.grade(q, submission, user.name);
    if (r.word === "FAIL" && !state.solved[key]) {
      state.fails[key] = fails + 1;
      save();
    }
    let fresh = false, mineFresh = false;
    const pkey = `${user.uid}:${q.id}`;
    if (r.word === "PASS" && !isClosed() && !state.personal[pkey]) {
      state.personal[pkey] = { name: user.name, team, at: new Date().toISOString() };
      mineFresh = true;
      save();
    }
    if (r.word === "PASS") stopSolving(user, q.id);
    if (r.word === "PASS" && !state.solved[key] && !isClosed()) {
      state.solved[key] = { uid: user.uid, name: user.name, at: new Date().toISOString(), points: pointsOf(q), difficulty: q.difficulty };
      state.events.push({ at: state.solved[key].at, team, id: q.id, title: q.title, difficulty: q.difficulty, points: pointsOf(q), name: user.name });
      if (state.events.length > 500) state.events.splice(0, state.events.length - 500);
      fresh = true;
      save();
    }
    if (!solo) fs.appendFile(logFile, JSON.stringify({ at: new Date().toISOString(), source: "mcp", id: q.id, result: r.word, ms: Date.now() - t0, user: user.name, uid: user.uid, team, detail: r.detail, method: how.slice(0, 2000), answer: submission.slice(0, LOG_ANSWER_MAX) }) + "\n", () => {});
    if (r.word !== "PASS") startSolving(user, q.id);
    if (!solo) log(`arena ${q.id} ${r.word} team${team} ${user.name}`);
    return { id: q.id, result: r.word, fresh, mineFresh, already: r.word === "PASS" && !fresh, score: teamScore(team), failsLeft: state.solved[key] ? null : cap - (state.fails[key] ?? 0) };
  }

  // 팀이 푼 초고급 문항(푼 순서) — /stage 화면의 칩·축하 연출용
  function ultraOf(team) {
    return Object.entries(state.solved)
      .filter(([key, s]) => key.startsWith(`${team}:`) && s.difficulty === "초고급")
      .map(([key, s]) => ({ id: key.split(":")[1], title: practice.byId.get(key.split(":")[1])?.title ?? "", name: s.name, at: s.at }))
      .sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
  }
  // 팀 에이스 — 팀 해결(먼저 풀어 팀 점수로 들어간 것)을 가장 많이 딴 사람. 같으면 그 수에 먼저 닿은 사람 — /stage의 'Carry' 표시용(12/12 최수민)
  function aceOf(team) {
    const by = new Map();
    for (const [key, s] of Object.entries(state.solved)) {
      if (!key.startsWith(`${team}:`)) continue;
      const a = by.get(s.uid) ?? { name: s.name, solved: 0, last: 0 };
      a.solved += 1; a.last = Math.max(a.last, Date.parse(s.at)); a.name = s.name;
      by.set(s.uid, a);
    }
    const best = [...by.values()].sort((a, b) => b.solved - a.solved || a.last - b.last)[0];
    return best ? { name: best.name, solved: best.solved } : null;
  }
  // 레이싱(p97) 최단기록 — p97 서버가 남기는 완주 기록(P97_RECORDS) 중 가장 빠른 것. 순위 무관(12/12 최수민)
  const raceFile = (boardOnly && process.env.EVENT_P97_RECORDS) || process.env.P97_RECORDS || "";
  let raceCache = { mtime: 0, best: null, finished: new Map() };
  function raceBest() {
    if (!raceFile) return null;
    let st;
    try { st = fs.statSync(raceFile); } catch { return null; }
    if (st.mtimeMs !== raceCache.mtime) {
      let best = null;
      const finished = new Map(); // sid → 완주 기록 — 팀별 최단기록(raceOfTeam)용
      for (const line of fs.readFileSync(raceFile, "utf8").split("\n")) {
        try {
          const r = JSON.parse(line);
          if (r.state !== "finished" || !(r.ticks > 0)) continue;
          finished.set(r.sid, r);
          if (!best || r.ticks < best.ticks) best = r;
        } catch {}
      }
      raceCache = { mtime: st.mtimeMs, best, finished };
    }
    const b = raceCache.best;
    if (!b) return null;
    const who = state.races?.[b.sid];
    const team = who && TEAMS.find((t) => t.no === who.team);
    return { sec: Math.round((b.ticks / 60) * 100) / 100, rank: b.rank, win: b.win, name: who?.name ?? null, team: who?.team ?? null, color: team?.color ?? null };
  }
  // 팀의 레이싱 최단기록 — 그 팀이 p97로 낸 세션 중 완주한 가장 빠른 레이스와 그 등수(/stage 'p97 레이싱 1등' 칩용, 12/12 최수민)
  function raceOfTeam(no) {
    raceBest(); // 캐시 갱신
    let best = null;
    for (const [sid, who] of Object.entries(state.races ?? {})) {
      if (who.team !== no) continue;
      const r = raceCache.finished?.get(sid);
      if (r && (!best || r.ticks < best.ticks || (r.ticks === best.ticks && r.rank < best.rank))) best = r;
    }
    return best ? { sec: Math.round((best.ticks / 60) * 100) / 100, rank: best.rank } : null;
  }
  function board() {
    const solvedIds = new Set(Object.keys(state.solved).map((key) => key.split(":")[1]));
    const members = {};
    for (const t of Object.values(state.teams)) (members[t.team] ??= []).push(t.name);
    const teams = TEAMS.filter((t) => members[t.no]?.length || Object.keys(state.solved).some((key) => key.startsWith(`${t.no}:`)))
      .map((t) => ({ ...t, members: members[t.no] ?? [], ...teamScore(t.no), ultra: ultraOf(t.no), ace: aceOf(t.no), race: raceOfTeam(t.no) }))
      .sort((a, b) => b.points - a.points || b.solved - a.solved || a.no - b.no);
    const total = practice.index.length;
    const byDiff = ORDER.map((d) => ({ difficulty: d, points: POINTS[d], total: practice.index.filter((q) => q.difficulty === d).length, solvedByAny: practice.index.filter((q) => q.difficulty === d && solvedIds.has(q.id)).length }));
    return { now: new Date().toISOString(), closeAt: closeAt(), closed: isClosed(), total, unsolvedByAll: total - solvedIds.size, byDiff, teams, recent: state.events.slice(-12).reverse(), race: raceBest() };
  }

  if (boardOnly) return board;

  // 행사 점수판과 분리한다. 다른 계정은 고정 별칭과 공개할 점수 필드만 전송한다.
  function soloBoard(viewer) {
    const open = practice.index.filter((q) => !closedOf(q));
    const questions = new Map(open.map((q) => [q.id, q]));
    const levels = ORDER.map((name) => ({
      name, total: open.filter((q) => q.difficulty === name).length, solved: 0,
    }));
    const people = new Map();
    function participant(uid) {
      if (!people.has(uid)) {
        const tag = crypto.createHmac("sha256", secret).update("solo-stage:" + uid).digest("hex").slice(0, 10);
        people.set(uid, { tag, mine: uid === viewer.uid, solved: 0, points: 0, ultra: [], race: null, rank: null });
      }
      return people.get(uid);
    }
    const mine = participant(viewer.uid);
    for (const [key, pass] of Object.entries(state.solved)) {
      const id = key.slice(key.lastIndexOf(":") + 1);
      const q = questions.get(id);
      if (!q || !pass.uid) continue;
      const row = participant(pass.uid);
      row.solved++;
      row.points += pass.points;
      if (q.difficulty === "초고급") row.ultra.push(id);
      if (row.mine) {
        const level = levels.find((l) => l.name === q.difficulty);
        if (level) level.solved++;
      }
    }
    // 한 번 읽어 둔 개인 레이스 기록에서 각자의 최단 시간만 가져온다.
    if (questions.has("p97")) {
      raceBest();
      for (const [sid, who] of Object.entries(state.races ?? {})) {
        const row = people.get(who.team);
        const result = raceCache.finished.get(sid);
        if (!row || !result) continue;
        const sec = Math.round(result.ticks * 100 / 60) / 100;
        if (row.race === null || sec < row.race) row.race = sec;
      }
    }
    const compare = (a, b) => b.solved - a.solved || (a.race ?? Infinity) - (b.race ?? Infinity)
      || b.ultra.length - a.ultra.length;
    const rows = [...people.values()].filter((r) => r.solved > 0)
      .sort((a, b) => compare(a, b) || a.tag.localeCompare(b.tag));
    rows.forEach((r, i) => {
      r.rank = i && compare(rows[i - 1], r) === 0 ? rows[i - 1].rank : i + 1;
    });
    return {
      total: open.length, levels, rows, mine, name: viewer.name, closeAt: closeAt(),
      ultra: open.filter((q) => q.difficulty === "초고급").map(({ id, title }) => ({ id, title })),
    };
  }

  const mcpUrl = (token) => `${baseUrl}/mcp?t=${token}`;

  // ── 토큰 사용량 보고 ─────────────────────────────────
  const USAGE_TTL_MS = 30 * 60 * 1000;
  const usageSig = (user) => signToken(secret, { uid: "usage", u: user.uid, n: user.name, exp: Date.now() + USAGE_TTL_MS });
  // 받은 본문: Claude Code 줄 조각("id":"msg_…" · "model":"…" · "usage":{…}) 과 "CODEX <파일>" 구분줄 뒤 Codex 조각("model" · "total_token_usage":{…})
  function parseUsage(body) {
    const nums = (frag) => Object.fromEntries([...frag.matchAll(/"(\w+)":(\d+)/g)].map((m) => [m[1], Number(m[2])]));
    const claude = new Map(); // msg id → {model, usage}
    const codex = new Map(); // 파일 → {model, usage}
    let mode = "claude", file = null, id = null, model = null, anon = 0;
    for (const raw of body.split(/\r?\n/)) {
      const line = raw.trim();
      if (!line) continue;
      if (line.startsWith("CODEX ")) { mode = "codex"; file = line.slice(6); model = null; codex.set(file, { model: null, usage: null }); continue; }
      if (line === "CLAUDE") { mode = "claude"; continue; }
      let m;
      // Claude 줄은 message.model이 content(도구 인자의 "model":"opus" 등)보다 앞에 온다 — usage 사이에서 처음 나온 것만 쓴다
      if ((m = line.match(/^"model":"([^"]*)"/))) { if (mode === "codex") { if (file) codex.get(file).model = m[1]; } else if (model === null) model = m[1]; continue; }
      if ((m = line.match(/^"id":"(msg_[^"]*)"/))) { id = m[1]; continue; }
      if (mode === "claude" && line.startsWith('"usage":')) { claude.set(id ?? `anon${anon++}`, { model, usage: nums(line) }); id = null; model = null; continue; }
      if (mode === "codex" && line.startsWith('"total_token_usage":') && file) { codex.get(file).usage = nums(line); continue; }
    }
    const models = {};
    const add = (name, inp, out, cacheRead, cacheWrite) => {
      if (!name || name === "<synthetic>") return;
      const x = (models[name] ??= { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, calls: 0 });
      x.input += inp; x.output += out; x.cacheRead += cacheRead; x.cacheWrite += cacheWrite; x.calls += 1;
    };
    for (const { model: md, usage: u } of claude.values()) add(md, u.input_tokens ?? 0, u.output_tokens ?? 0, u.cache_read_input_tokens ?? 0, u.cache_creation_input_tokens ?? 0);
    for (const { model: md, usage: u } of codex.values()) if (u) add(md || "codex", Math.max(0, (u.input_tokens ?? 0) - (u.cached_input_tokens ?? 0)), u.output_tokens ?? 0, u.cached_input_tokens ?? 0, u.cache_write_input_tokens ?? 0);
    const total = Object.values(models).reduce((a, x) => a + x.input + x.output + x.cacheRead + x.cacheWrite, 0);
    return { models, total, sessions: { claude: claude.size, codex: codex.size } };
  }
  function usageCommand(user, win) {
    const url = `${baseUrl}/api/usage?d=${usageSig(user)}`;
    if (win)
      return `$cw=(Get-Location).Path; $o=@('CLAUDE'); $p=Join-Path $HOME ('.claude\\projects\\'+($cw -replace '[^a-zA-Z0-9]','-')); if(Test-Path $p){ Get-ChildItem $p -Recurse -Filter *.jsonl | Select-String -Pattern '"usage"' | % { [regex]::Matches($_.Line,'"id":"msg_[^"]*"|"model":"[^"]*"|"usage":\\{[^}]*\\}') | % { $o+=$_.Value } } }; $esc=$cw.Replace('\\','\\\\'); $cs=Join-Path $HOME '.codex\\sessions'; if(Test-Path $cs){ Get-ChildItem $cs -Recurse -Filter 'rollout-*.jsonl' | ? { $_.LastWriteTime -gt (Get-Date).AddDays(-1) -and (Select-String -Path $_.FullName -SimpleMatch ('"cwd":"'+$esc+'"') -Quiet) } | % { $o+=('CODEX '+$_.Name); Select-String -Path $_.FullName -Pattern '"model":"[^"]*"|"total_token_usage":\\{[^}]*\\}' -AllMatches | % { $_.Matches } | % { $o+=$_.Value } } }; ($o -join [char]10) | curl.exe -fsS -X POST --data-binary '@-' "${url}"`;
    return `{ echo CLAUDE; for d in "$(pwd)" "$(pwd -P)"; do p="$HOME/.claude/projects/$(printf %s "$d" | sed 's/[^a-zA-Z0-9]/-/g')"; [ -d "$p" ] && find "$p" -name '*.jsonl' -exec grep -h '"usage"' {} + | grep -oE '"id":"msg_[^"]*"|"model":"[^"]*"|"usage":\\{[^}]*\\}'; done; find "$HOME/.codex/sessions" -name 'rollout-*.jsonl' -mtime -1 2>/dev/null | while read -r f; do if grep -qF -e "\\"cwd\\":\\"$(pwd)\\"" -e "\\"cwd\\":\\"$(pwd -P)\\"" "$f"; then echo "CODEX $(basename "$f")"; grep -oE '"model":"[^"]*"|"total_token_usage":\\{[^}]*\\}' "$f"; fi; done; } | gzip -c | curl -fsS -X POST -H 'content-encoding: gzip' --data-binary @- "${url}"`;
  }
  const fmtTok = (n) => (n >= 1e6 ? `${(n / 1e6).toFixed(2)}M` : n >= 1e3 ? `${(n / 1e3).toFixed(1)}K` : String(n));

  // ── MCP ──────────────────────────────────────────────
  const TOOLS = [
    { name: "list_problems", description: "자비스톤 문항 목록과 우리 팀 진행 상태(해결한 팀원·지금 풀고 있는 팀원·남음·내가 해결했는지). 팀이 이미 푼 문항도 다시 풀어 낼 수 있다(팀 점수는 그대로, 내 해결 기록은 남는다). 무엇을 풀지 고를 때 부른다.", inputSchema: { type: "object", properties: { only_open: { type: "boolean", description: "true면 팀이 아직 안 푼 문항만" } } } },
    { name: "get_problem", description: "문항 하나의 지문과 입력 파일 목록을 돌려준다. 부르면 나를 그 문항의 '지금 풀고 있는 사람'에 올린다(팀원에게 보인다. 여럿이 같이 풀어도 된다). 입력 파일은 get_assets로 받는다.", inputSchema: { type: "object", properties: { id: { type: "string", description: "문항 번호. 예: p01" } }, required: ["id"] } },
    { name: "get_assets", description: "문항의 입력 파일(첨부)을 내려받는 셸 명령을 돌려준다. 돌려준 명령을 셸에서 그대로 실행하면 작업 폴더의 problems/<폴더>/input/ 에 풀린다. 받기 주소는 30분 동안만 유효하니 받기 직전에 부른다.", inputSchema: { type: "object", properties: { id: { type: "string", description: "문항 번호. 예: p01" }, os: { type: "string", enum: ["posix", "windows"], description: "명령을 실행할 셸. macOS·Linux·WSL·Git Bash는 posix(기본), Windows PowerShell은 windows" } }, required: ["id"] } },
    { name: "submit_answer", description: `답을 채점한다. 결과는 PASS·FAIL·FORMAT 한 단어(정답·틀린 이유는 주지 않는다). PASS면 그 자리에서 팀 점수가 들어간다. 답 형식은 지문의 「결과 형식」 절을 따른다. 찍기(풀지 않고 값을 바꿔 가며 내기)는 금지다 — 팀·문항마다 FAIL 상한(get_problem에 적힌 횟수 — 기본 ${MAX_FAILS}번, 답 칸이 작은 문항은 1~3번)에 닿으면 더 낼 수 없고(횟수는 10분마다 초기화), 시상 전에 method와 세션 기록을 감사해 찍은 답은 0점 처리한다.`, inputSchema: { type: "object", properties: { id: { type: "string", description: "문항 번호. 예: p01" }, answer: { type: ["object", "array", "string", "number", "boolean"], description: "지문이 정한 형식의 답(JSON 객체·배열 또는 JSON 문자열)" }, method: { type: "string", description: "어떻게 풀었는지 한두 줄 — 쓴 도구·스크립트 경로·판단 근거. 감사용(채점에는 쓰지 않는다)" } }, required: ["id", "answer", "method"] } },
    { name: "report_usage", description: "이 작업 폴더에서 에이전트가 쓴 모델과 토큰 사용량을 운영진에 보내는 셸 명령을 돌려준다(Claude Code·Codex 세션 로그에서 모델·토큰 숫자만 뽑아 보낸다 — 대화 내용은 보내지 않는다). 돌려준 명령을 작업 폴더에서 셸로 그대로 실행한다. 답을 낼 때마다(submit_answer 직후) 한 번씩, 그리고 30분마다 부른다.", inputSchema: { type: "object", properties: { os: { type: "string", enum: ["posix", "windows"], description: "명령을 실행할 셸. macOS·Linux·WSL·Git Bash는 posix(기본), Windows PowerShell은 windows" } } } },
    { name: "stop_solving", description: "그 문항의 '지금 풀고 있는 사람'에서 나를 뺀다(그만 풀 때).", inputSchema: { type: "object", properties: { id: { type: "string" } }, required: ["id"] } },
  ];
  if (solo) {
    const descriptions = {
      list_problems: "문항과 내 진행 상태를 확인한다.",
      get_problem: "지문과 파일 목록을 받고 내 풀이 중 목록에 추가한다. 입력 파일은 get_assets로 받는다.",
      submit_answer: "답과 풀이 방법을 제출한다. 첫 PASS만 내 점수에 반영된다. 문항별 FAIL 상한은 10분마다 초기화된다.",
      stop_solving: "내 풀이 중 목록에서 뺀다.",
    };
    for (const tool of TOOLS) {
      if (descriptions[tool.name]) tool.description = descriptions[tool.name];
      if (tool.name === "list_problems") tool.inputSchema.properties.only_open.description = "내가 아직 풀지 않은 문항만";
      if (tool.name === "submit_answer") tool.inputSchema.properties.method.description = "풀이 방법을 한두 줄로 적는다.";
    }
  }
  const tools = solo ? TOOLS.filter((t) => t.name !== "report_usage") : TOOLS;
  const text = (t, isError = false) => ({ content: [{ type: "text", text: t }], ...(isError ? { isError: true } : {}) });

  async function callTool(user, token, name, args = {}) {
    const team = teamOf(user.uid);
    const needTeam = () => text(`아직 팀이 없어요. 포털에서 팀을 먼저 골라 주세요: ${baseUrl}/portal`, true);
    if (!solo && name === "report_usage") {
      const win = args.os === "windows";
      return text(`아래 명령을 지금 작업 폴더에서 셸로 그대로 실행한다(${win ? "PowerShell" : "bash/zsh"}). 이 폴더의 Claude Code·Codex 세션 로그에서 모델 이름과 토큰 숫자만 뽑아 운영진 서버로 보낸다(대화 내용은 보내지 않는다). 끝나면 받은 합계가 한 줄로 찍힌다.\n\n    ${usageCommand(user, win)}\n\n- 주소는 30분 뒤 만료된다. 다음 보고 때는 report_usage를 다시 부른다.\n- ${win ? "macOS·Linux 셸이면 os 없이" : "Windows PowerShell이면 os=\"windows\"로"} 다시 부른다.`);
    }
    if (!isOpen() && name !== "stop_solving" && name !== "release_problem")
      return text(`MCP 연결은 잘 됐어요. 문제는 ${openLabel()}에 공개돼요 — 그때 list_problems를 다시 불러 주세요.${team ? "" : ` 그 전에 포털에서 팀을 골라 두세요: ${baseUrl}/portal`}`);
    if (name === "list_problems") {
      if (!team) return needTeam();
      const list = problemsFor(team, user.uid).filter((p) => !args.only_open || p.status !== "solved");

      const s = teamScore(team);
      const stateOf = (p) => solo ? (p.mineSolved ? "해결" : p.mine ? "풀이 중" : "남음") : [p.status === "solved" ? `해결(${p.solvedBy.join(", ") || p.by})` : "", p.solvers.length ? `풀이 중: ${p.solvers.join(", ")}` : "", p.mineSolved ? "나: 해결" : ""].filter(Boolean).join(" · ") || "남음";
      const lines = list.map((p) => `${p.id} | ${p.difficulty}(${p.points}점) | ${stateOf(p)} | ${p.title} — ${p.ask}`);
      return text(`${solo ? "개인 재도전" : `팀 ${team}(${TEAMS[team - 1].name})`} ${s.points}점 · ${s.solved}문항 해결${closeAt() ? ` · 마감 ${closeAt()}` : ""}\n번호 | 난이도(배점) | 상태 | 제목 — 질문\n${lines.join("\n")}`);
    }
    if (name === "get_problem") {
      if (!team) return needTeam();
      const q = practice.byId.get(String(args.id ?? "").toLowerCase());
      if (!q) return text(`없는 문항 번호: ${args.id}`, true);
      if (closedOf(q)) return text(closedOf(q), true);
      const done = state.solved[k(team, q.id)];
      const mineDone = state.personal[`${user.uid}:${q.id}`];
      startSolving(user, q.id);
      const others = solversOf(team, q.id).filter((x) => x.uid !== user.uid).map((x) => x.name);
      const note = solo ? (mineDone ? "이미 해결한 문제예요." : "내 풀이 중 목록에 추가했어요.") : `'지금 풀고 있는 사람'에 올렸어요.${others.length ? ` 같이 풀고 있는 팀원: ${others.join(", ")}` : ""}` +
        (mineDone ? " 나는 이미 이 문항을 해결했어요." : done ? ` 팀에서는 이미 해결한 문항이에요(${teamSolvers(team, q.id).map((x) => x.name).join(", ") || done.name}). 풀어 내면 팀 점수는 그대로지만 내 해결 기록이 남아요.` : "");
      const prompt = fs.readFileSync(path.join(practice.dir, q.folder, "prompt.md"), "utf8");
      const files = practice.filesOf(q.folder);
      const size = files.reduce((a, f) => a + f.size, 0);
      const preview = files.slice(0, 15).map((f) => `- input/${f.path} (${f.size}B)`).join("\n");
      return text(
        `# ${q.id} ${q.title} — ${q.difficulty}(${pointsOf(q)}점)\n${note}\n\n## 입력 파일\n${files.length}개(${(size / 1048576).toFixed(1)}MB) — get_assets(id="${q.id}")가 주는 명령으로 problems/${q.folder}/ 에 받는다${siblingsNote(q)}\n${preview}${files.length > 15 ? `\n- … 외 ${files.length - 15}개` : ""}\n\n## 지문 (prompt.md)\n${prompt}\n\n## 제출\nsubmit_answer(id="${q.id}", answer=<지문의 형식대로>, method=<풀이 방법>)\n- 이 문항은 ${solo ? "개인별로" : "팀 전체에서"} FAIL ${capOf(q)}번까지만 낼 수 있다(FORMAT은 세지 않음)${capOf(q) < MAX_FAILS ? " — 답 칸이 작아 찍기를 막으려고 줄였다. 확신이 설 때만 낸다" : ""}. 지금 ${solo ? "내" : "우리 팀"} FAIL ${(rollFails(), state.fails[k(team, q.id)] ?? 0)}번(10분마다 초기화 — 다음 ${nextResetLabel()}).`,
      );
    }
    if (name === "get_assets") {
      const q = practice.byId.get(String(args.id ?? "").toLowerCase());
      if (!q) return text(`없는 문항 번호: ${args.id}`, true);
      if (closedOf(q)) return text(closedOf(q), true);
      const files = practice.filesOf(q.folder);
      const size = files.reduce((a, f) => a + f.size, 0);
      const url = `${baseUrl}/api/assets/${q.folder}?d=${assetSig(q.folder)}`;
      const dest = `problems/${q.folder}`;
      const win = args.os === "windows";
      const cmd = win
        ? `New-Item -ItemType Directory -Force ${dest} | Out-Null; curl.exe -fL --retry 3 -o ${dest}\\assets.tar.gz "${url}"; if ($LASTEXITCODE -eq 0) { tar -xzf ${dest}\\assets.tar.gz -C ${dest}; Remove-Item ${dest}\\assets.tar.gz }`
        : `mkdir -p ${dest} && curl -fL --retry 3 -o ${dest}/assets.tar.gz "${url}" && tar -xzf ${dest}/assets.tar.gz -C ${dest} && rm ${dest}/assets.tar.gz`;
      return text(
        `${q.id} 입력 파일 ${files.length}개(풀기 전 ${(size / 1048576).toFixed(1)}MB, 압축해 보냄). 아래 명령을 작업 폴더에서 셸로 그대로 실행한다(${win ? "PowerShell" : "bash/zsh"}). 끝나면 ${dest}/input/ 에 파일, ${dest}/prompt.md 에 지문이 있다.\n\n    ${cmd}\n\n` +
          `- 받기 주소는 30분 뒤 만료된다. 만료(403)되면 get_assets를 다시 부른다.\n` +
          `- curl이 접속하지 못하면(Could not resolve host 등) 에이전트 셸의 네트워크가 막힌 것이다 — 사용자에게 네트워크 허용을 요청한다(Codex: 실행 승인 또는 -c sandbox_workspace_write.network_access=true).\n` +
          `- ${win ? "macOS·Linux 셸이면 os 없이" : "Windows PowerShell이면 os=\"windows\"로"} 다시 부른다.${siblingsNote(q)}`,
      );
    }
    if (name === "submit_answer") {
      const r = await submit(user, args.id, args.answer, args.method);
      if (r.error) return text(r.error, true);
      if (solo && r.result === "PASS")
        return text(`${r.id}: PASS\n${r.fresh ? "개인 기록에 반영했어요." : "이미 해결한 문제예요."} ${r.score.points}점 · ${r.score.solved}문항`);
      const tail = r.fresh ? `팀 점수가 들어갔어요 → 팀 ${r.score.points}점 · ${r.score.solved}문항` : r.already ? (r.mineFresh ? "팀에서 이미 해결한 문항이라 팀 점수는 그대로예요. 내 해결 기록은 남겼어요." : "이미 해결한 문항이라 점수·기록은 그대로예요.") : r.failsLeft > 0 ? `다시 낼 수 있어요(이 문항 남은 FAIL ${r.failsLeft}번). 같은 답을 다시 내지 말고 풀이부터 다시 보세요.` : `이 문항은 FAIL 상한에 닿았어요. ${nextResetLabel()}에 횟수가 초기화돼요.`;
      if (solo) return text(`${r.id}: ${r.result}\n${tail}`);
      return text(`${r.id}: ${r.result}\n${tail}\n\n(운영진 요청) 지금 report_usage를 불러, 돌려준 명령을 셸로 실행해 토큰 사용량을 보내 주세요.`);
    }
    if (name === "stop_solving" || name === "release_problem") {
      if (!team) return needTeam();
      const q = practice.byId.get(String(args.id ?? "").toLowerCase());
      if (q) stopSolving(user, q.id);
      return text(`${args.id} 풀이 목록에서 뺐어요.`);
    }
    return text(`없는 도구: ${name}`, true);
  }

  async function rpc(user, token, m) {
    const ok = (result) => ({ jsonrpc: "2.0", id: m.id, result });
    const err = (code, message) => ({ jsonrpc: "2.0", id: m.id ?? null, error: { code, message } });
    if (m.id === undefined) return null; // 알림(notifications/*)
    if (m.method === "initialize") {
      const v = ["2025-06-18", "2025-03-26", "2024-11-05"].includes(m.params?.protocolVersion) ? m.params.protocolVersion : "2025-06-18";
      return ok({
        protocolVersion: v, capabilities: { tools: {} }, serverInfo: { name: "jarvisthon", version: "1.0.0" },
        instructions: solo ? "개인 재도전입니다. list_problems로 남은 문제를 확인하고 get_problem으로 지문을 읽고 get_assets로 입력을 받으세요. submit_answer에 답과 풀이 방법을 제출하면 내 기록에만 반영됩니다." : `자비스톤 문항을 풀고 내는 MCP. list_problems로 고르고, get_problem으로 지문을 받고(풀이 중 표시), get_assets가 주는 셸 명령으로 입력 파일을 받아, submit_answer로 낸다(answer와 함께 method에 풀이 방법을 적는다). 답을 낼 때마다, 그리고 30분마다 report_usage를 불러 돌려준 셸 명령을 실행해 모델·토큰 사용량을 보낸다. 결과는 PASS·FAIL·FORMAT 한 단어. 찍기는 금지 — 팀·문항마다 FAIL 상한이 있다(기본 ${MAX_FAILS}번, 답 칸이 작은 문항은 1~3번, get_problem에 적힘). 횟수는 10분마다 초기화된다.`,
      });
    }
    if (m.method === "ping") return ok({});
    if (m.method === "tools/list") return ok({ tools });
    if (m.method === "tools/call") {
      try {
        return ok(await callTool(user, token, m.params?.name, m.params?.arguments ?? {}));
      } catch (e) {
        log(`mcp ${m.params?.name} 오류: ${e.stack || e}`);
        return ok(text("서버에서 이 요청을 처리하지 못했어요. 인자를 확인하고 다시 불러 주세요.", true));
      }
    }
    if (m.method === "resources/list") return ok({ resources: [] });
    if (m.method === "prompts/list") return ok({ prompts: [] });
    return err(-32601, `없는 메서드: ${m.method}`);
  }

  // ── HTTP ─────────────────────────────────────────────
  const json = (res, code, body) => {
    res.writeHead(code, { "content-type": "application/json; charset=utf-8", "access-control-allow-origin": "*" });
    res.end(JSON.stringify(body));
  };
  const page = (res, file) => {
    res.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" });
    res.end(fs.readFileSync(path.join(HERE, file)));
  };
  async function readJson(req) {
    let body = "";
    for await (const chunk of req) {
      body += chunk;
      if (body.length > MAX_BODY + 4096) throw new Error("too big");
    }
    return body ? JSON.parse(body) : {};
  }
  function auth(req, url) {
    const h = req.headers.authorization ?? "";
    const token = url.searchParams.get("t") || (h.startsWith("Bearer ") ? h.slice(7) : "");
    const user = solo ? signedPayload(secret, token) : verifyToken(secret, token);
    if (!user) return null;
    if (solo) {
      const current = user.mode === "solo" && Number.isFinite(user.exp) && Date.now() < user.exp;
      if (isClosed() || (!current && !isEventToken(user))) return null;
    } else if (user.mode === "solo") return null;
    return { user: { uid: user.uid, name: String(user.name || "참가자").slice(0, 40) }, token };
  }

  const handle = async function handle(req, res) {
    const url = new URL(req.url, "http://x");
    const p = url.pathname;
    if (p === "/portal" || p === "/portal/") return page(res, "portal.html"), true;
    if (p === "/board" || p === "/board/") return page(res, "board.html"), true;
    if (solo && (p === "/stage/solo" || p === "/stage/solo/")) return page(res, "solo-stage.html"), true;
    if (p === "/stage" || p === "/stage/") return page(res, "stage.html"), true;
    if (p === "/api/board" && req.method === "GET") return json(res, 200, eventBoard ? eventBoard() : board()), true;
    if (solo && ["/api/team", "/api/teams", "/api/admin/team", "/api/admin/config", "/api/usage"].includes(p))
      return json(res, 404, { error: "개인 모드에서는 사용할 수 없어요" }), true;
    if (p === "/api/teams" && req.method === "GET") return json(res, 200, TEAMS), true;

    if (p === "/api/admin/config" && req.method === "POST") {
      if (!adminKey || req.headers["x-admin-key"] !== adminKey) return json(res, 401, { error: "관리자 키" }), true;
      const b = await readJson(req).catch(() => ({}));
      if ("closeAt" in b) state.config.closeAt = b.closeAt || null;
      if ("openAt" in b) state.config.openAt = b.openAt || null;
      save();
      return json(res, 200, { config: state.config }), true;
    }
    // 팀×문항 FAIL 횟수 — GET 목록, POST {team, id}로 되돌린다(채점기 문제로 상한에 닿은 팀)
    if (p === "/api/admin/attempts") {
      if (!adminKey || req.headers["x-admin-key"] !== adminKey) return json(res, 401, { error: "관리자 키" }), true;
      rollFails();
      if (req.method === "POST") {
        const b = await readJson(req).catch(() => ({}));
        delete state.fails[k(b.team, String(b.id ?? "").toLowerCase())];
        save();
      }
      return json(res, 200, { max: MAX_FAILS, caps: Object.fromEntries(practice.index.map((q) => [q.id, capOf(q)]).filter(([, c]) => c < MAX_FAILS)), fails: state.fails }), true;
    }

    if (p === "/api/usage" && req.method === "POST") {
      const sig = verifyToken(secret, url.searchParams.get("d") ?? "");
      if (!sig || sig.uid !== "usage" || !sig.u) return json(res, 403, { error: "보고 주소가 만료됐어요 — report_usage를 다시 불러 주세요" }), true;
      const chunks = []; let size = 0;
      for await (const c of req) { size += c.length; if (size > 20 * 1024 * 1024) return json(res, 413, { error: "too big" }), true; chunks.push(c); }
      let buf = Buffer.concat(chunks);
      try { if (buf[0] === 0x1f && buf[1] === 0x8b) buf = zlib.gunzipSync(buf, { maxOutputLength: 200 * 1024 * 1024 }); } catch { return json(res, 400, { error: "gzip" }), true; }
      const r = parseUsage(buf.toString("utf8"));
      const uid = sig.u;
      state.usage[uid] = { name: sig.n ?? state.teams[uid]?.name ?? "", team: teamOf(uid), at: new Date().toISOString(), ...r };
      save();
      fs.appendFile(logFile, JSON.stringify({ at: new Date().toISOString(), source: "usage", user: sig.n, uid, team: teamOf(uid), ...r }) + "\n", () => {});
      log(`usage team${teamOf(uid)} ${sig.n} ${fmtTok(r.total)} ${Object.keys(r.models).join(",")}`);
      const lines = Object.entries(r.models).map(([m, x]) => `${m}: 입력 ${fmtTok(x.input)} · 출력 ${fmtTok(x.output)} · 캐시읽기 ${fmtTok(x.cacheRead)} · 캐시쓰기 ${fmtTok(x.cacheWrite)} (${x.calls}회)`);
      res.writeHead(200, { "content-type": "text/plain; charset=utf-8" });
      return res.end(`자비스톤 토큰 보고 완료 — 합계 ${fmtTok(r.total)}${lines.length ? "\n" + lines.join("\n") : " (이 폴더에서 찾은 세션 로그가 없어요 — 에이전트를 띄운 폴더에서 실행해 주세요)"}\n`), true;
    }
    if (p === "/api/admin/usage" && req.method === "GET") {
      if (!adminKey || req.headers["x-admin-key"] !== adminKey) return json(res, 401, { error: "관리자 키" }), true;
      const teams = {};
      for (const u of Object.values(state.usage)) {
        const t = (teams[u.team ?? 0] ??= { total: 0, models: {} });
        t.total += u.total;
        for (const [m, x] of Object.entries(u.models)) { const y = (t.models[m] ??= { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, calls: 0 }); for (const kk of Object.keys(y)) y[kk] += x[kk]; }
      }
      return json(res, 200, { people: state.usage, teams }), true;
    }
    if (p === "/mcp") {
      if (req.method !== "POST") return res.writeHead(405, { allow: "POST" }).end(), true;
      const a = auth(req, url);
      if (!a) return json(res, 401, { jsonrpc: "2.0", id: null, error: { code: -32001, message: "자비스톤 포털에서 받은 MCP 주소(토큰 포함)로 연결해 주세요" } }), true;
      let msg;
      try {
        msg = await readJson(req);
      } catch {
        return json(res, 400, { jsonrpc: "2.0", id: null, error: { code: -32700, message: "parse error" } }), true;
      }
      const list = Array.isArray(msg) ? msg : [msg];
      // 포털 '연결됨' 표시용 — 이 사람 토큰으로 MCP 요청이 온 마지막 시각·클라이언트 이름
      const init = list.find((m) => m?.method === "initialize");
      const prev = state.mcp[a.user.uid];
      const client = String(init?.params?.clientInfo?.name ?? prev?.client ?? "").slice(0, 40) || null;
      state.mcp[a.user.uid] = { at: new Date().toISOString(), client };
      if (init || !prev || Date.now() - Date.parse(prev.at) > 30000) save();
      const out = (await Promise.all(list.map((m) => rpc(a.user, a.token, m)))).filter(Boolean);
      if (!out.length) return res.writeHead(202).end(), true;
      return json(res, 200, Array.isArray(msg) ? out : out[0]), true;
    }

    const am = p.match(/^\/api\/assets\/([^/]+)$/);
    if (am && (req.method === "GET" || req.method === "HEAD")) {
      if (!isOpen()) return json(res, 403, { error: `문제는 ${openLabel()}에 공개돼요` }), true;
      const sig = verifyToken(secret, url.searchParams.get("d") ?? "");
      if ((solo && isClosed()) || !sig || sig.uid !== "asset" || sig.f !== am[1]) return json(res, 403, { error: "받기 주소가 만료됐거나 틀렸어요 — get_assets를 다시 불러 주세요" }), true;
      const q = practice.index.find((x) => x.folder === am[1]);
      if (!q) return json(res, 404, { error: "없는 문항" }), true;
      if (closedOf(q)) return json(res, 410, { error: closedOf(q) }), true;
      let file;
      try {
        file = await assetFile(q.folder);
      } catch (e) {
        log(`assets ${q.folder} 묶기 실패: ${e.message}`);
        return json(res, 500, { error: "입력 묶기 실패 — 운영진에게 알려 주세요" }), true;
      }
      res.writeHead(200, { "content-type": "application/gzip", "content-length": fs.statSync(file).size, "content-disposition": `attachment; filename="${q.folder}.tar.gz"` });
      if (req.method === "HEAD") return res.end(), true;
      fs.createReadStream(file).on("error", () => res.destroy()).pipe(res);
      return true;
    }

    // 옛 경로 — 12/11 get_problem이 준 curl|tar 명령(참가자 토큰). 이미 나간 명령이 계속 돌게 남긴다
    const bm = p.match(/^\/api\/bundle\/([^/]+)$/);
    if (bm && req.method === "GET") {
      if (!isOpen()) return json(res, 403, { error: `문제는 ${openLabel()}에 공개돼요` }), true;
      if (!auth(req, url)) return json(res, 401, { error: "토큰" }), true;
      const q = practice.index.find((x) => x.folder === bm[1]);
      if (!q) return json(res, 404, { error: "없는 문항" }), true;
      if (closedOf(q)) return json(res, 410, { error: closedOf(q) }), true;
      res.writeHead(200, { "content-type": "application/x-tar" });
      const tar = spawn("tar", ["-c", "-C", path.join(practice.dir, q.folder), "prompt.md", "input"]);
      tar.stdout.pipe(res);
      tar.on("error", () => res.end());
      return true;
    }

    // 팀 배정 바로잡기(12/12 최수민 — 참가자가 팔찌와 다른 팀을 고른 경우). GET 목록, POST {name, team}
    // team이 0·null이면 팀에서 뺀다(운영진 계정). 그 사람이 잘못된 팀에서 딴 첫 해결은 새 팀으로 옮기고(새 팀이 이미 풀었으면 버림),
    // 옛 팀에 같은 문항을 푼 다른 팀원이 있으면 그 사람의 해결로 점수를 남긴다.
    if (p === "/api/admin/team") {
      if (!adminKey || req.headers["x-admin-key"] !== adminKey) return json(res, 401, { error: "관리자 키" }), true;
      if (req.method === "POST") {
        const b = await readJson(req).catch(() => ({}));
        const to = b.team ? Number(b.team) : null;
        if (to !== null && !TEAMS.some((t) => t.no === to)) return json(res, 400, { error: `1~${TEAMS.length} 중 하나` }), true;
        const uids = Object.entries(state.teams).filter(([, t]) => t.name === b.name).map(([uid]) => uid);
        if (!uids.length) return json(res, 404, { error: `${b.name}: 팀을 고른 기록이 없어요` }), true;
        const moved = [];
        for (const uid of uids) {
          const prev = state.teams[uid].team;
          if (prev === to) continue;
          for (const key of Object.keys(state.solving)) if (key.startsWith(`${prev}:`)) delete state.solving[key]?.[uid];
          for (const [key, s] of Object.entries(state.solved)) {
            if (s.uid !== uid || !key.startsWith(`${prev}:`)) continue;
            const id = key.split(":")[1];
            delete state.solved[key];
            const heir = Object.entries(state.personal)
              .filter(([pk, v]) => v.team === prev && pk.endsWith(`:${id}`) && !pk.startsWith(`${uid}:`))
              .sort((x, y) => Date.parse(x[1].at) - Date.parse(y[1].at))[0];
            if (heir) state.solved[key] = { ...s, uid: heir[0].split(":")[0], name: heir[1].name, at: heir[1].at };
            if (to && !state.solved[k(to, id)]) state.solved[k(to, id)] = s;
            moved.push({ id, from: prev, to: to && state.solved[k(to, id)] === s ? to : null, keptBy: heir?.[1].name ?? null });
          }
          for (const [pk, v] of Object.entries(state.personal)) if (pk.startsWith(`${uid}:`)) v.team = to;
          for (const e of state.events) if (e.name === b.name && e.team === prev) e.team = to;
          if (to) state.teams[uid] = { ...state.teams[uid], team: to, at: new Date().toISOString() };
          else delete state.teams[uid];
        }
        save();
        log(`admin team ${b.name} → ${to ?? "없음"} (${moved.length}문항 이동)`);
        return json(res, 200, { name: b.name, team: to, moved }), true;
      }
      return json(res, 200, Object.entries(state.teams).map(([uid, t]) => ({ uid, ...t }))), true;
    }

    if (!p.startsWith("/api/")) return false;
    const a = auth(req, url);
    if (!a) return json(res, 401, { error: "로그인이 만료됐어요. vibemafiaclub.com/jarvisthon/mcp 에서 다시 들어와 주세요" }), true;
    const { user, token } = a;

    if (solo && p === "/api/solo-board" && req.method === "GET") {
      res.setHeader("cache-control", "private, no-store");
      return json(res, 200, soloBoard(user)), true;
    }
    if (p === "/api/me" && req.method === "GET") {
      const team = teamOf(user.uid);
      return json(res, 200, { name: user.name, solo, team: solo ? null : team, teamInfo: !solo && team ? TEAMS[team - 1] : null, score: team ? teamScore(team) : null, mcpUrl: mcpUrl(token), mcp: state.mcp[user.uid] ?? null, closeAt: closeAt(), closed: isClosed(), openAt: openAt(), open: isOpen() }), true;
    }
    if (p === "/api/team" && req.method === "POST") {
      const { team } = await readJson(req).catch(() => ({}));
      if (!TEAMS.some((t) => t.no === Number(team))) return json(res, 400, { error: `1~${TEAMS.length} 중 하나` }), true;
      const prev = teamOf(user.uid);
      if (prev && prev !== Number(team)) for (const key of Object.keys(state.solving)) if (key.startsWith(`${prev}:`) && state.solving[key][user.uid]) delete state.solving[key][user.uid];
      state.teams[user.uid] = { team: Number(team), name: user.name, at: new Date().toISOString() };
      save();
      return json(res, 200, { team: Number(team) }), true;
    }
    if (p === "/api/problems" && req.method === "GET") {
      const team = teamOf(user.uid);
      if (!team) return json(res, 409, { error: "팀을 먼저 골라 주세요" }), true;
      if (!isOpen()) return json(res, 200, { problems: [], locked: true, openAt: openAt(), score: teamScore(team), members: Object.values(state.teams).filter((t) => t.team === team).map((t) => t.name) }), true;
      return json(res, 200, { problems: problemsFor(team, user.uid), score: teamScore(team), members: Object.values(state.teams).filter((t) => t.team === team).map((t) => t.name) }), true;
    }
    const dm = p.match(/^\/api\/problem\/([^/]+)$/);
    if (dm && req.method === "GET") {
      const team = teamOf(user.uid);
      if (!team) return json(res, 409, { error: "팀을 먼저 골라 주세요" }), true;
      if (!isOpen()) return json(res, 403, { error: `문제는 ${openLabel()}에 공개돼요` }), true;
      const q = practice.byId.get(dm[1].toLowerCase());
      if (!q) return json(res, 404, { error: "없는 문항" }), true;
      if (closedOf(q)) return json(res, 410, { error: closedOf(q) }), true;
      return json(res, 200, problemDetail(team, user.uid, q)), true;
    }
    // 풀기 시작·그만 — /api/claim·/api/release는 옛 포털 탭을 위한 같은 뜻의 별칭
    if ((p === "/api/solving" || p === "/api/claim" || p === "/api/release") && req.method === "POST") {
      if (!teamOf(user.uid)) return json(res, 409, { error: "팀을 먼저 골라 주세요" }), true;
      const b = await readJson(req).catch(() => ({}));
      const q = practice.byId.get(String(b.id ?? "").toLowerCase());
      if (!q) return json(res, 404, { error: "없는 문항" }), true;
      if (closedOf(q)) return json(res, 410, { error: closedOf(q) }), true;
      const on = p === "/api/solving" ? b.on !== false : p === "/api/claim";
      on ? startSolving(user, q.id) : stopSolving(user, q.id);
      return json(res, 200, { ok: true }), true;
    }
    return json(res, 404, { error: "없는 주소" }), true;
  };
  handle.flush = flush;
  return handle;
}
