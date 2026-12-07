// 연습 채점 시험: 중계(hub) + 연습 채점 서버 + 실제 런타임 + 실제 에이전트.
// 사용: node scripts/e2e-practice.js [claude|codex|agy]   (먼저 server/problems를 만든다)
import http from "node:http";
import os from "node:os";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { spawn, execFile } from "node:child_process";
import { WebSocketServer } from "ws";
import { createHub } from "../server/hub.js";
import { createPractice } from "../server/practice.js";

const agent = process.argv[2] ?? "claude";
const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..");
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "jarvisthon-practice-"));
const finals = [];
const adapter = {
  notice: async () => {},
  start: async (_m, _p, first) => {
    let resolve;
    finals.push(new Promise((r) => (resolve = r)));
    return { progress: () => {}, finish: (t) => resolve(t ?? first) };
  },
};
const hub = createHub({ stateFile: path.join(tmp, "state.json"), adapter, log: () => {} });
const practice = createPractice({ dir: path.join(root, "server/problems"), logFile: path.join(tmp, "practice.jsonl"), isMember: (k) => hub.member(k), log: () => {} });
const server = http.createServer(async (req, res) => {
  if (!(await practice(req, res))) res.writeHead(404).end();
});
new WebSocketServer({ server, path: "/runtime" }).on("connection", (ws) => hub.onRuntime(ws));
await new Promise((r) => server.listen(0, r));
const url = `ws://127.0.0.1:${server.address().port}/runtime`;

const home = path.join(tmp, "home");
const work = path.join(tmp, "work");
fs.mkdirSync(home);
fs.mkdirSync(work);
const key = crypto.randomBytes(24).toString("base64url");
fs.writeFileSync(path.join(home, "config.json"), JSON.stringify({ key, agent, name: "시험 자비스", avatar: "" }));
const env = { ...process.env, JARVISTHON_HOME: home };
const cli = path.join(root, "runtime/cli.js");
// 같은 프로세스에 서버가 있으니 비동기로 부른다
const run = (...a) =>
  new Promise((resolve) =>
    execFile(process.execPath, [cli, ...a, "--server", url], { cwd: work, env, encoding: "utf8" }, (_e, so, se) => resolve((so + se).trim())),
  );

let failed = 0;
const expect = (name, got, want) => {
  const ok = got.includes(want);
  if (!ok) failed++;
  console.log(`${ok ? "PASS" : "FAIL"} ${name}: ${got.split("\n").pop()}`);
};

expect("짝짓기 전 거절", await run("problems"), "연결된 런타임만");

const child = spawn(process.execPath, [cli, "--server", url], { cwd: work, env });
let out = "";
child.stdout.on("data", (d) => (out += d));
child.stderr.on("data", (d) => (out += d));
const code = await new Promise((resolve) => {
  const iv = setInterval(() => {
    const m = out.match(/연결 (\d{6})/);
    if (m) resolve((clearInterval(iv), m[1]));
  }, 100);
});
await hub.onChat({ userId: "u1", userName: "시험", channelId: "c1", text: `연결 ${code}` });
await finals.shift();

// 문항 이름을 고정하지 않는다 — 포장된 목록의 첫 문항(질문이 여럿이면 첫 질문)으로 시험한다
const q = JSON.parse(fs.readFileSync(path.join(root, "server/problems/index.json"), "utf8"))[0];
expect("문항 목록", await run("problems"), "개. 받기");
expect("문항 받기", await run("get", q.id), q.folder);
const right = JSON.parse(fs.readFileSync(path.join(root, "server/problems", q.folder, "answer.json"), "utf8"));
// 오답: 값 모양은 그대로 두고 내용만 바꾼다(목록 → 빈 목록, 수 → -1, 글 → "X", 객체 → 칸마다)
const spoil = (v) =>
  Array.isArray(v) ? (v.length ? [] : ["X"]) : typeof v === "number" ? -1 : typeof v === "string" ? "X" : v && typeof v === "object" ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, spoil(x)])) : v;
fs.writeFileSync(path.join(work, "right.json"), JSON.stringify(right));
fs.writeFileSync(path.join(work, "wrong.json"), JSON.stringify(spoil(right)));
fs.writeFileSync(path.join(work, "broken.json"), "{");
expect("정답 제출", await run("submit", q.id, "right.json"), `${q.id} PASS`);
await new Promise((r) => setTimeout(r, 1100));
expect("오답 제출", await run("submit", q.id, "wrong.json"), `${q.id} FAIL`);
await new Promise((r) => setTimeout(r, 1100));
expect("깨진 제출", await run("submit", q.id, "broken.json"), `${q.id} FORMAT`);

// 에이전트가 스스로 받아 풀고 내는지
const t0 = Date.now();
await hub.onChat({
  userId: "u1", userName: "시험", channelId: "c1",
  text: `연습 문항 ${q.id}을 받아서 풀고 연습 채점에 내 줘. 마지막 줄에 채점 결과 한 단어만 적어.`,
});
const reply = await finals.shift();
const log = fs.readFileSync(path.join(tmp, "practice.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l));
const last = log[log.length - 1];
const ok = log.length >= 4 && last.id === q.id;
if (!ok) failed++;
console.log(`${ok ? "PASS" : "FAIL"} ${agent}가 스스로 받아 풀고 제출 · ${((Date.now() - t0) / 1000).toFixed(0)}초 · 서버 기록 ${last.result} · 답 끝 ${JSON.stringify(reply.trim().split("\n").pop())}`);

child.kill();
server.close();
fs.rmSync(tmp, { recursive: true, force: true });
process.exit(failed ? 1 : 0);
