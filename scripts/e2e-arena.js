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

  ok((await call("/api/me", "bad")).status === 401, "잘못된 토큰 401");
  ok((await call("/api/me", A)).j.team === null, "처음엔 팀 없음");
  const noTeam = await mcp(A, "tools/call", { name: "list_problems", arguments: {} });
  ok(noTeam.result.isError && /팀/.test(noTeam.result.content[0].text), "팀 없으면 MCP가 포털로 안내");
  await call("/api/team", A, { team: 3 }); await call("/api/team", B, { team: 3 });
  const init = await mcp(A, "initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "t", version: "0" } });
  ok(init.result?.serverInfo?.name === "jarvisthon", "initialize");
  const tl = await mcp(A, "tools/list", {});
  ok(tl.result.tools.length === 4, "tools/list 4개");
  const gp = await mcp(A, "tools/call", { name: "get_problem", arguments: { id: "p01" } });
  ok(/점유했어요/.test(gp.result.content[0].text), "get_problem이 점유");
  const pb = (await call("/api/problems", B)).j.problems.find((p) => p.id === "p01");
  ok(pb.status === "claimed" && pb.by === "수민", "팀원 화면에 점유자 표시");
  const cmd = gp.result.content[0].text.match(/^ {4}(mkdir .+)$/m)[1];
  await promisify(exec)(cmd, { cwd: tmp, shell: "/bin/sh" }); // 같은 프로세스의 서버가 응답해야 해서 비동기로
  ok(fs.existsSync(path.join(tmp, "problems/p01-overdue-ledger/prompt.md")) && fs.existsSync(path.join(tmp, "problems/p01-overdue-ledger/input")), "curl|tar로 지문·입력 받기");
  const bad = await mcp(A, "tools/call", { name: "submit_answer", arguments: { id: "p01", answer: { x: 1 } } });
  ok(/p01: (FAIL|FORMAT)/.test(bad.result.content[0].text), `틀린 답 → ${bad.result.content[0].text.split("\n")[0]}`);
  await new Promise((r) => setTimeout(r, 1100));
  const answer = JSON.parse(fs.readFileSync(path.join(ROOT, "server/problems/p01-overdue-ledger/answer.json"), "utf8"));
  const good = await mcp(A, "tools/call", { name: "submit_answer", arguments: { id: "p01", answer } });
  ok(/p01: PASS/.test(good.result.content[0].text) && /1점/.test(good.result.content[0].text), "맞는 답 → PASS·팀 점수");
  const b = (await call("/api/board", "")).j;
  ok(b.teams[0].no === 3 && b.teams[0].points === 1 && b.recent[0].id === "p01", "현황판 반영");
  ok((await call("/api/problems", B)).j.problems.find((p) => p.id === "p01").status === "solved", "팀원 화면에 해결 표시");
  await fetch(base + "/api/admin/config", { method: "POST", headers: { "x-admin-key": "adm" }, body: JSON.stringify({ closeAt: new Date(Date.now() - 1000).toISOString() }) });
  const closed = await mcp(B, "tools/call", { name: "submit_answer", arguments: { id: "p02", answer: {} } });
  ok(/마감/.test(closed.result.content[0].text), "마감 뒤 제출 거절");
  server.close();
  fs.rmSync(tmp, { recursive: true, force: true });
  process.exit(fail ? 1 : 0);
}
