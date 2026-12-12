// 포털·MCP 로컬 시험 — 디스코드 없이 practice + arena만 띄워 HTTP로 확인한다.
//   node scripts/e2e-arena.js            # 자동 확인
//   node scripts/e2e-arena.js --serve    # 띄워 두고 토큰 주소를 찍는다(브라우저·claude mcp add 시험용)
import http from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { exec } from "node:child_process";
import { promisify } from "node:util";
import { createPractice } from "../server/practice.js";
import { createArena, signToken } from "../server/arena.js";

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..");
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "arena-"));
const SECRET = "test-secret";
const PORT = Number(process.env.PORT || 8799);
const base = `http://localhost:${PORT}`;
const practice = createPractice({ dir: path.join(ROOT, "server/problems"), logFile: path.join(tmp, "practice.jsonl"), isMember: () => false, log: () => {} });
const arena = createArena({ practice, stateFile: path.join(tmp, "arena.json"), logFile: path.join(tmp, "practice.jsonl"), secret: SECRET, adminKey: "adm", baseUrl: base, log: () => {} });
const server = http.createServer(async (req, res) => { if (!(await arena(req, res))) res.writeHead(404).end(); });
await new Promise((r) => server.listen(PORT, r));
const exp = Date.now() + 86400000;
const A = signToken(SECRET, { uid: "u-a", name: "수민", exp });
const B = signToken(SECRET, { uid: "u-b", name: "명근", exp });

if (process.argv.includes("--serve")) {
  console.log(`portal  ${base}/portal#t=${A}\nboard   ${base}/board\nmcp     ${base}/mcp?t=${A}\nstate   ${tmp}`);
} else {
  let fail = 0;
  const ok = (c, m) => (console.log(`${c ? "PASS" : "FAIL"} ${m}`), c || fail++);
  const call = async (p, tok, body) => { const r = await fetch(base + p, { method: body ? "POST" : "GET", headers: { authorization: `Bearer ${tok}`, "content-type": "application/json" }, body: body && JSON.stringify(body) }); return { status: r.status, j: await r.json().catch(() => null) }; };
  const mcp = async (tok, method, params, id = 1) => (await call(`/mcp?t=${tok}`, "", { jsonrpc: "2.0", id, method, params })).j;

  const setCfg = (b) => fetch(base + "/api/admin/config", { method: "POST", headers: { "x-admin-key": "adm" }, body: JSON.stringify(b) });
  await setCfg({ openAt: "2000-01-01T00:00:00Z" });
  ok((await call("/api/me", "bad")).status === 401, "잘못된 토큰 401");
  ok((await call("/api/me", A)).j.team === null, "처음엔 팀 없음");
  ok((await call("/api/me", A)).j.mcp === null, "MCP 연결 전엔 '연결됨' 없음");
  const noTeam = await mcp(A, "tools/call", { name: "list_problems", arguments: {} });
  ok(noTeam.result.isError && /팀/.test(noTeam.result.content[0].text), "팀 없으면 MCP가 포털로 안내");
  await call("/api/team", A, { team: 3 }); await call("/api/team", B, { team: 3 });
  await setCfg({ openAt: new Date(Date.now() + 3600000).toISOString() });
  const lk = await mcp(A, "tools/call", { name: "list_problems", arguments: {} });
  ok(!lk.result.isError && /공개돼요/.test(lk.result.content[0].text) && !/p01/.test(lk.result.content[0].text), "공개 전 list_problems는 공개 시각만 안내");
  const lg = await mcp(A, "tools/call", { name: "get_problem", arguments: { id: "p01" } });
  ok(/공개돼요/.test(lg.result.content[0].text) && !/지문/.test(lg.result.content[0].text), "공개 전 get_problem 지문 없음");
  const la = await mcp(A, "tools/call", { name: "get_assets", arguments: { id: "p01" } });
  ok(!/curl/.test(la.result.content[0].text), "공개 전 get_assets 명령 없음");
  const lp = (await call("/api/problems", A)).j;
  ok(lp.locked === true && lp.problems.length === 0, "공개 전 포털 문제 목록 비어 있음");
  ok((await call("/api/problem/p01", A)).status === 403, "공개 전 포털 지문 403");
  ok((await call("/api/me", A)).j.open === false, "공개 전 /api/me open=false");
  await setCfg({ openAt: "2000-01-01T00:00:00Z" });
  const init = await mcp(A, "initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "t", version: "0" } });
  ok(init.result?.serverInfo?.name === "jarvisthon", "initialize");
  ok((await call("/api/me", A)).j.mcp?.client === "t", "MCP 연결 뒤 포털에 '연결됨 · 클라이언트 이름'");
  const tl = await mcp(A, "tools/list", {});
  ok(tl.result.tools.length === 6 && tl.result.tools.some((t) => t.name === "stop_solving") && !tl.result.tools.some((t) => t.name === "release_problem"), "tools/list 6개(report_usage 포함)");
  const gp = await mcp(A, "tools/call", { name: "get_problem", arguments: { id: "p01" } });
  ok(/풀고 있는 사람/.test(gp.result.content[0].text), "get_problem이 풀이 중 표시");
  const pb = (await call("/api/problems", B)).j.problems.find((p) => p.id === "p01");
  ok(pb.status === "open" && pb.solvers.join() === "수민" && !pb.mine, "팀원 화면에 풀고 있는 사람 표시");
  const gpB = await mcp(B, "tools/call", { name: "get_problem", arguments: { id: "p01" } });
  ok(/같이 풀고 있는 팀원: 수민/.test(gpB.result.content[0].text), "여럿이 같이 풀 수 있다(점유 없음)");
  ok((await call("/api/problems", A)).j.problems.find((p) => p.id === "p01").solvers.length === 2, "풀고 있는 사람 2명");
  const det = (await call("/api/problem/p01", A)).j;
  ok(det.prompt.length > 50 && det.fileCount > 0 && det.mine === true, "포털 상세(지문·파일 목록)");
  await call("/api/solving", B, { id: "p01", on: false });
  ok((await call("/api/problems", A)).j.problems.find((p) => p.id === "p01").solvers.join() === "수민", "그만 풀기");
  ok(!/curl/.test(gp.result.content[0].text) && /get_assets/.test(gp.result.content[0].text), "get_problem은 받기 명령 없이 get_assets로 안내");
  const ga = await mcp(B, "tools/call", { name: "get_assets", arguments: { id: "p01" } });
  ok(!/t=/.test(ga.result.content[0].text.match(/^ {4}(.+)$/m)[1]) && !ga.result.content[0].text.includes(A), "받기 명령에 참가자 토큰이 없다");
  ok((await call("/api/problems", B)).j.problems.find((p) => p.id === "p01").solvers.join() === "수민", "get_assets는 풀이 목록에 올리지 않는다");
  const sh = (c) => promisify(exec)(c, { cwd: tmp, shell: "/bin/sh" }); // 같은 프로세스의 서버가 응답해야 해서 비동기로
  await Promise.all([sh(ga.result.content[0].text.match(/^ {4}(mkdir .+)$/m)[1]), sh(ga.result.content[0].text.match(/^ {4}(mkdir .+)$/m)[1].replaceAll("problems/", "again/"))]);
  const dir = path.join(tmp, "problems/p01-overdue-ledger");
  ok(fs.existsSync(path.join(dir, "prompt.md")) && fs.readdirSync(path.join(dir, "input")).length > 0 && !fs.existsSync(path.join(dir, "assets.tar.gz")) && fs.existsSync(path.join(tmp, "again/p01-overdue-ledger/input")), "get_assets 명령으로 입력 받기(동시 2건)");
  const url = ga.result.content[0].text.match(/"(http[^"]+)"/)[1];
  ok((await fetch(url.replace("p01-overdue-ledger", "p02-x"))).status === 403, "다른 문항 폴더에 받기 주소 재사용 → 403");
  ok((await fetch(url.slice(0, -3) + "abc")).status === 403, "변조한 받기 주소 → 403");
  const gw = await mcp(B, "tools/call", { name: "get_assets", arguments: { id: "p01", os: "windows" } });
  ok(/curl\.exe/.test(gw.result.content[0].text) && /New-Item/.test(gw.result.content[0].text), "Windows용 명령");
  const idx = JSON.parse(fs.readFileSync(path.join(ROOT, "server/problems/index.json"), "utf8"));
  const twin = idx.find((q, i) => idx.findIndex((x) => x.folder === q.folder) !== i);
  if (twin) ok(/같은 입력을 쓰는 문항/.test((await mcp(B, "tools/call", { name: "get_assets", arguments: { id: twin.id } })).result.content[0].text), `같은 폴더 문항 안내(${twin.id})`);
  ok((await mcp(B, "tools/call", { name: "get_assets", arguments: { id: "p999" } })).result.isError, "없는 문항 → 오류");
  const old = await promisify(exec)(`mkdir -p old && curl -sfL "${base}/api/bundle/p01-overdue-ledger?t=${A}" | tar -x -C old`, { cwd: tmp, shell: "/bin/sh" }).then(() => fs.existsSync(path.join(tmp, "old/prompt.md")));
  ok(old, "옛 /api/bundle 명령도 계속 동작");
  const how = "p01 엑셀을 pandas로 읽어 연체 규칙대로 집계(solve.py)";
  const noAns = await mcp(A, "tools/call", { name: "submit_answer", arguments: { id: "p01" } });
  ok(noAns.result.isError && /answer/.test(noAns.result.content[0].text), "answer 없이 제출 → 오류(서버는 산다)");
  const weird = await mcp(A, "tools/call", { name: "submit_answer", arguments: "x" });
  ok(weird.result?.isError === true, "arguments가 객체가 아니어도 오류로 답한다");
  ok((await call("/api/board", "")).status === 200, "잘못된 제출 뒤에도 서버 응답");
  const noHow = await mcp(A, "tools/call", { name: "submit_answer", arguments: { id: "p01", answer: { x: 1 } } });
  ok(noHow.result.isError && /method/.test(noHow.result.content[0].text), "method 없이 제출 → 오류");
  ok(tl.result.tools.find((t) => t.name === "submit_answer").inputSchema.required.includes("method"), "submit_answer 스키마에 method 필수");
  const bad = await mcp(A, "tools/call", { name: "submit_answer", arguments: { id: "p01", answer: { x: 1 }, method: how } });
  ok(/p01: (FAIL|FORMAT)/.test(bad.result.content[0].text), `틀린 답 → ${bad.result.content[0].text.split("\n")[0]}`);
  await new Promise((r) => setTimeout(r, 1100));
  const answer = JSON.parse(fs.readFileSync(path.join(ROOT, "server/problems/p01-overdue-ledger/answer.json"), "utf8"));
  const good = await mcp(A, "tools/call", { name: "submit_answer", arguments: { id: "p01", answer, method: how } });
  ok(/p01: PASS/.test(good.result.content[0].text) && /1점/.test(good.result.content[0].text), "맞는 답 → PASS·팀 점수");
  const b = (await call("/api/board", "")).j;
  ok(b.teams[0].no === 3 && b.teams[0].points === 1 && b.recent[0].id === "p01", "현황판 반영");
  const solvedRow = (await call("/api/problems", B)).j.problems.find((p) => p.id === "p01");
  ok(solvedRow.status === "solved" && solvedRow.solvers.length === 0, "팀원 화면에 해결 표시·풀이 목록 비움");
  const logged = fs.readFileSync(path.join(tmp, "practice.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l)).filter((r) => r.source === "mcp");
  ok(logged.length >= 2 && logged.every((r) => r.method === how && typeof r.answer === "string"), "감사 기록에 답 원문·method");
  // 팀이 이미 푼 문항도 다시 풀어 내면 개인 기록이 남는다(팀 점수는 그대로)
  const again = await mcp(B, "tools/call", { name: "get_problem", arguments: { id: "p01" } });
  ok(/풀고 있는 사람/.test(again.result.content[0].text) && /이미 해결한 문항이에요\(수민\)/.test(again.result.content[0].text), "해결된 문항도 get_problem으로 다시 풀기 + 해결한 팀원 안내");
  ok((await call("/api/problems", A)).j.problems.find((p) => p.id === "p01").solvers.join() === "명근", "해결된 문항을 다시 푸는 팀원도 '풀고 있는 사람'에 보인다");
  const passB = await mcp(B, "tools/call", { name: "submit_answer", arguments: { id: "p01", answer, method: how } });
  ok(/p01: PASS/.test(passB.result.content[0].text) && /내 해결 기록은 남겼어요/.test(passB.result.content[0].text), "두 번째 팀원 PASS → 개인 기록");
  const rowB = (await call("/api/problems", B)).j.problems.find((p) => p.id === "p01");
  ok(rowB.solvedBy.join() === "수민,명근" && rowB.mineSolved && rowB.solvers.length === 0, "해결한 팀원 전부(푼 순서)·나: 해결·풀이 목록에서 빠짐");
  const b2 = (await call("/api/board", "")).j;
  ok(b2.teams[0].points === 1 && b2.teams[0].solved === 1 && b2.recent.filter((e) => e.id === "p01").length === 1, "팀 점수·현황판은 첫 PASS 1번만");
  await new Promise((r) => setTimeout(r, 1100));
  const passA2 = await mcp(A, "tools/call", { name: "submit_answer", arguments: { id: "p01", answer, method: how } });
  ok(/점수·기록은 그대로/.test(passA2.result.content[0].text), "같은 사람이 또 PASS → 기록 1건 그대로");
  ok(/해결\(수민, 명근\) · 나: 해결/.test((await mcp(A, "tools/call", { name: "list_problems", arguments: {} })).result.content[0].text), "list_problems에 해결한 팀원 전부·나: 해결");
  await new Promise((r) => setTimeout(r, 300)); // save() 디바운스
  const saved = JSON.parse(fs.readFileSync(path.join(tmp, "arena.json"), "utf8"));
  ok(Object.keys(saved.personal).filter((key) => key.endsWith(":p01")).length === 2, "arena.json에 개인 기록 2건");
  const oldFile = path.join(tmp, "old-arena.json");
  fs.writeFileSync(oldFile, JSON.stringify({ teams: { "u-z": { team: 7, name: "옛사람" } }, solved: { "7:p02": { uid: "u-z", name: "옛사람", at: "2026-12-11T12:00:00Z", points: 1, difficulty: "왕초보" } }, config: { openAt: "2000-01-01T00:00:00Z" } }));
  const oldArena = createArena({ practice, stateFile: oldFile, logFile: path.join(tmp, "x.jsonl"), secret: SECRET, adminKey: "adm", baseUrl: base, log: () => {} });
  const oldSrv = http.createServer(async (req, res) => { if (!(await oldArena(req, res))) res.writeHead(404).end(); });
  await new Promise((r) => oldSrv.listen(PORT + 1, r));
  const oldRow = (await (await fetch(`http://localhost:${PORT + 1}/api/problems`, { headers: { authorization: `Bearer ${signToken(SECRET, { uid: "u-z", name: "옛사람", exp })}` } })).json()).problems.find((p) => p.id === "p02");
  oldSrv.close();
  ok(oldRow.solvedBy.join() === "옛사람" && oldRow.mineSolved, "개인 기록 없던 옛 arena.json은 팀 첫 해결자로 채운다");
  // 찍기 상한 — 팀 5 사람 21명이 p01을 한 번씩 틀린다(1초 간격은 사람마다라 기다리지 않는다)
  const wrong = structuredClone(answer);
  wrong.overdue[0].amount += 1; // 형식은 맞고 한 칸만 틀린 p01 답(팀 5는 아직 안 풀었다)
  const crowd = Array.from({ length: 21 }, (_, i) => signToken(SECRET, { uid: `u-c${i}`, name: `c${i}`, exp }));
  for (const t of crowd) await call("/api/team", t, { team: 5 });
  const outs = [];
  for (const t of crowd) outs.push((await mcp(t, "tools/call", { name: "submit_answer", arguments: { id: "p01", answer: wrong, method: how } })).result);
  const fails = outs.filter((r) => /p01: FAIL/.test(r.content[0].text)).length;
  ok(fails === 20 && /남은 FAIL 19번/.test(outs[0].content[0].text), `FAIL ${fails}번까지 받고 남은 횟수 안내`);
  ok(outs[20].isError && /FAIL 20번/.test(outs[20].content[0].text), "21번째는 상한으로 거절");
  const att = (await (await fetch(base + "/api/admin/attempts", { headers: { "x-admin-key": "adm" } })).json());
  ok(att.fails["5:p01"] === 20, "관리 화면에 FAIL 횟수");
  await fetch(base + "/api/admin/attempts", { method: "POST", headers: { "x-admin-key": "adm" }, body: JSON.stringify({ team: 5, id: "p01" }) });
  await new Promise((r) => setTimeout(r, 1100));
  ok(/p01: FAIL/.test((await mcp(crowd[0], "tools/call", { name: "submit_answer", arguments: { id: "p01", answer: wrong, method: how } })).result.content[0].text), "운영진이 되돌리면 다시 낼 수 있다");
  // 답 칸이 작은 문항은 상한이 작다 — p10(지점 하나) 1번 · p03(숫자 하나) 3번 · p64(미끼 관문) 1번
  const { failCapOf } = await import("../server/arena.js");
  ok(failCapOf({ top_receivable_branch: "branch" }, "p10") === 1 && failCapOf({ supplier: "one_of<name>" }, "p04") === 1 && failCapOf({ total_sales: "int" }, "p03") === 3
    && failCapOf({ self: "int", child: "int" }, "p51") === 3 && failCapOf({ token: "text" }, "p64") === 1 && failCapOf({ token: "text" }, "p61") === 20 && failCapOf({ a: "set<code>" }, "p11") === 20, "답 형식별 상한(1·3·20)");
  const gp10 = await mcp(crowd[1], "tools/call", { name: "get_problem", arguments: { id: "p10" } });
  ok(/FAIL 1번까지만/.test(gp10.result.content[0].text), "get_problem에 문항 상한 안내");
  await new Promise((r) => setTimeout(r, 1100));
  const r10 = (await mcp(crowd[1], "tools/call", { name: "submit_answer", arguments: { id: "p10", answer: { top_receivable_branch: "없는점" }, method: how } })).result.content[0].text;
  await new Promise((r) => setTimeout(r, 1100));
  const r10b = (await mcp(crowd[1], "tools/call", { name: "submit_answer", arguments: { id: "p10", answer: { top_receivable_branch: "홍대점" }, method: how } })).result;
  ok(/p10: FAIL/.test(r10) && r10b.isError && /상한 1번/.test(r10b.content[0].text), "p10은 한 번 틀리면 더 못 낸다");
  ok(/에 횟수가 초기화/.test(r10b.content[0].text), "막힐 때 다음 초기화 시각을 알린다");
  // 10분 창이 바뀌면 모든 팀·문항 FAIL 횟수가 비워진다(12/12 최수민) — 시계를 10분 앞으로 돌려 확인
  const realNow = Date.now;
  Date.now = () => realNow() + 10 * 60 * 1000;
  const r10c = (await mcp(crowd[1], "tools/call", { name: "submit_answer", arguments: { id: "p10", answer: { top_receivable_branch: "홍대점" }, method: how } })).result;
  const attAfter = await (await fetch(base + "/api/admin/attempts", { headers: { "x-admin-key": "adm" } })).json();
  Date.now = realNow;
  ok(!r10c.isError && /p10: (FAIL|PASS)/.test(r10c.content[0].text) && !attAfter.fails["5:p01"], "10분이 지나면 상한이 초기화돼 다시 낼 수 있다");
  // 운영진 팀 바로잡기(12/12) — 수민(3팀 p01 첫 해결)을 4팀으로: 3팀 점수는 같이 푼 명근 이름으로 남고, 4팀에 p01이 들어간다
  const adm = (b) => fetch(base + "/api/admin/team", { method: b ? "POST" : "GET", headers: { "x-admin-key": "adm" }, body: b && JSON.stringify(b) }).then(async (r) => ({ status: r.status, j: await r.json() }));
  ok((await fetch(base + "/api/admin/team", { method: "POST", body: "{}" })).status === 401, "팀 바로잡기는 관리자 키 필요");
  const mv = await adm({ name: "수민", team: 4 });
  ok(mv.j.team === 4 && mv.j.moved.some((m) => m.id === "p01" && m.to === 4 && m.keptBy === "명근"), "잘못된 팀에서 딴 해결을 새 팀으로 옮기고 옛 팀은 같이 푼 팀원 이름으로 남긴다");
  ok((await call("/api/me", A)).j.team === 4, "옮긴 사람의 팀이 바뀐다");
  const bt = (await call("/api/board", "")).j.teams;
  ok(bt.find((t) => t.no === 3).solved >= 1 && bt.find((t) => t.no === 4).solved === 1 && bt.find((t) => t.no === 4).members.includes("수민"), "현황판에 두 팀 점수·멤버 반영");
  const C = signToken(SECRET, { uid: "u-staff", name: "운영진", exp });
  await call("/api/team", C, { team: 8 });
  ok((await adm({ name: "운영진", team: 0 })).j.team === null && (await call("/api/me", C)).j.team === null, "team 0이면 팀에서 뺀다");
  ok((await adm({ name: "없는사람", team: 2 })).status === 404, "팀 고른 기록 없는 이름은 404");
  ok((await adm()).j.some((t) => t.name === "수민" && t.team === 4), "GET으로 배정 목록");
  await adm({ name: "수민", team: 3 });
  await fetch(base + "/api/admin/config", { method: "POST", headers: { "x-admin-key": "adm" }, body: JSON.stringify({ closeAt: new Date(Date.now() - 1000).toISOString() }) });
  const closed = await mcp(B, "tools/call", { name: "submit_answer", arguments: { id: "p02", answer: {}, method: how } });
  ok(/마감/.test(closed.result.content[0].text), "마감 뒤 제출 거절");
  server.close();
  fs.rmSync(tmp, { recursive: true, force: true });
  process.exit(fail ? 1 : 0);
}
