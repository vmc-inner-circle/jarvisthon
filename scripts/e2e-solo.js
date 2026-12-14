// node scripts/e2e-solo.js [--serve] — 실제 로컬 채점기로 계정 격리와 재접속을 확인한다.
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { createPractice } from "../server/practice.js";
import { createArena, signToken, verifyToken } from "../server/arena.js";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "solo-"));
const stateFile = path.join(tmp, "arena.json");
const logFile = path.join(tmp, "practice.jsonl");
const alice = randomUUID();
const event = JSON.stringify({
  teams: { [alice]: { team: 1, name: "행사" } },
  solved: { "1:p01": { uid: alice, name: "행사", points: 1, at: new Date().toISOString() } },
});
fs.writeFileSync(stateFile, event);
const dir = fileURLToPath(new URL("../server/problems", import.meta.url));
const practice = createPractice({ dir, logFile, isMember: () => false, log: () => {} });
const secret = randomUUID();
const serve = process.argv.includes("--serve");
const exp = Date.now() + 3600000;
const token = (uid, name, attrs = {}) => signToken(secret, { uid, name, mode: "solo", exp, ...attrs });
const A = token(alice, "참가자");
const B = token("bob", "사용자");
const eventClaims = { uid: alice, name: "참가자", exp: Date.parse("2026-12-13T06:00:00+09:00") };
const old = signToken(secret, eventClaims);
const server = http.createServer(async (req, res) => {
  if (serve && req.url === "/preview") return res.writeHead(302, { location: "/portal#t=" + A }).end();
  if (!(await arena(req, res))) res.writeHead(404).end();
});
await new Promise((r) => server.listen(serve ? 8798 : 0, "127.0.0.1", r));
const baseUrl = "http://127.0.0.1:" + server.address().port;
const start = (soloUntil = new Date(exp).toISOString()) =>
  createArena({ practice, stateFile, logFile, secret, baseUrl, soloUntil });
let arena = start(serve ? "2027-01-13T00:00:00+09:00" : undefined);
const call = (p, t, body) => fetch(baseUrl + p, {
  method: body ? "POST" : "GET", headers: { authorization: "Bearer " + t }, body: JSON.stringify(body),
});
const get = async (p, t) => (await call(p, t)).json();
const rpc = async (t, method, params) =>
  (await (await call("/mcp", t, { jsonrpc: "2.0", id: 1, method, params })).json()).result;
const tool = async (t, name, args) =>
  (await rpc(t, "tools/call", { name, arguments: args })).content[0].text;

if (serve) console.log(baseUrl + "/preview");
else try {
  for (const bad of [
    "bad", old + ".extra", signToken(randomUUID(), eventClaims),
    signToken(secret, { ...eventClaims, exp: eventClaims.exp - 1 }),
    signToken(secret, { ...eventClaims, uid: "asset" }),
    signToken(secret, { ...eventClaims, mode: "team" }),
    signToken(secret, { ...eventClaims, mode: "solo" }),
    token(alice, "X", { mode: undefined }), token(alice, "X", { exp: 1 }),
  ])
    assert.equal((await call("/api/me", bad)).status, 401);
  assert.equal((await call("/api/team", A, { team: 1 })).status, 404);
  assert.equal(verifyToken(secret, old), null);
  const init = await call("/mcp?t=" + old, "", { jsonrpc: "2.0", id: 1, method: "initialize" });
  assert.equal((await init.json()).result.serverInfo.name, "jarvisthon");
  for (const t of [A, B, old]) {
    const me = await get("/api/me", t);
    assert.equal(me.solo, true);
    assert.equal(me.team, null);
    assert.equal(me.score.solved, 0);
    assert.equal((await get("/api/problems", t)).problems.length, 95);
  }
  assert.doesNotMatch(JSON.stringify(await rpc(A, "tools/list")), /report_usage|팀원/);
  assert.match(await tool(A, "list_problems", {}), /개인 재도전/);
  assert.match(await tool(A, "get_problem", { id: "p01" }), /get_assets/);
  for (const id of ["p34", "p61", "p63", "p64", "p65"]) {
    assert.match(await tool(A, "get_problem", { id }), /닫았어요/);
    assert.match(await tool(A, "get_assets", { id }), /닫았어요/);
    assert.match(await tool(A, "submit_answer", { id, answer: {}, method: "닫힌 문항 제출 확인용" }), /닫았어요/);
    assert.equal((await call("/api/problem/" + id, A)).status, 410);
  }
  assert.doesNotMatch(await tool(A, "list_problems", {}), /p6[1345] \|/);
  assert.match(await tool(A, "get_problem", { id: "p62" }), /get_assets/);
  assert.equal((await get("/api/problems", B)).problems.some((p) => p.mine || p.solvers.length), false);
  const answer = JSON.parse(fs.readFileSync(path.join(dir, practice.byId.get("p01").folder, "answer.json")));
  const submit = (t, value) => tool(t, "submit_answer", { id: "p01", answer: value, method: "로컬에서 채점기와 저장 결과를 대조" });
  const wrong = structuredClone(answer);
  wrong.overdue[0].amount += 1;
  assert.match(await submit(B, wrong), /p01: FAIL/);
  arena.flush();
  const saved = JSON.parse(fs.readFileSync(path.join(tmp, "solo.json")));
  assert.equal(saved.fails["bob:p01"], 1);
  assert.equal(saved.fails[alice + ":p01"], undefined);
  assert.match(await submit(old, answer), /PASS.*\n.*1문항/);
  assert.equal((await get("/api/me", B)).score.solved, 0);
  assert.match(await tool(B, "list_problems", {}), /0문항 해결/);
  assert.doesNotMatch(await tool(A, "list_problems", { only_open: true }), /p01 \|/);
  arena.flush();
  arena = start();
  assert.equal((await get("/api/me", old)).score.solved, 1);
  assert.equal((await get("/api/me", token(alice, "다른 이름"))).score.solved, 1);
  assert.equal((await get("/api/me", B)).score.solved, 0);
  assert.match(await submit(B, answer), /PASS/);
  const board = await get("/api/board", "");
  assert.equal(board.teams.length, 1);
  assert.equal(board.teams[0].solved, 1);
  assert.deepEqual(board.recent, []);
  arena.flush();
  assert.equal(fs.readFileSync(stateFile, "utf8"), event);
  assert.equal(fs.existsSync(logFile), false);
  arena = start(new Date(1).toISOString());
  assert.equal((await call("/api/me", A)).status, 401);
  assert.equal((await call("/mcp", A, { method: "tools/list", id: 1 })).status, 401);
  assert.equal((await call("/mcp?t=" + old, "", { method: "tools/list", id: 1 })).status, 401);
  console.log("PASS 행사 MCP 호환 · 개인 95문항(비용 문항 5개 닫힘) · MCP 실채점 · 계정 분리 · 재접속 · 행사 보존 · 마감");
} finally {
  server.close();
  arena.flush();
  fs.rmSync(tmp, { recursive: true, force: true });
}
