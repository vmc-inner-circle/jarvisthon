// 디스코드 없이 중계 서버(hub) + 실제 런타임 프로세스 + 실제 에이전트 CLI로 한 바퀴 돈다.
// 사용: node scripts/e2e-local.js [claude codex agy]
import http from "node:http";
import os from "node:os";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { spawn } from "node:child_process";
import { WebSocketServer } from "ws";
import { createHub } from "../server/hub.js";

const agents = process.argv.slice(2).length ? process.argv.slice(2) : ["claude", "codex", "agy"];
const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..");
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "jarvisthon-e2e-"));

const waiters = [];
const adapter = {
  notice: async (_m, text) => console.log(`  [notice] ${text}`),
  start: async (msg, persona, first) => {
    const log = { persona, first, progress: 0, final: null };
    let resolve;
    const p = new Promise((r) => (resolve = r));
    waiters.push({ userId: msg.userId, p });
    return {
      progress: () => log.progress++,
      finish: (text) => {
        log.final = text ?? first;
        resolve(log);
      },
    };
  },
};
const hub = createHub({ stateFile: path.join(tmp, "state.json"), adapter, log: () => {} });
const server = http.createServer();
new WebSocketServer({ server, path: "/runtime" }).on("connection", (ws) => hub.onRuntime(ws));
await new Promise((r) => server.listen(0, r));
const url = `ws://127.0.0.1:${server.address().port}/runtime`;

async function chat(userId, text) {
  const before = waiters.length;
  await hub.onChat({ userId, userName: `user-${userId}`, channelId: "c1", text, raw: null });
  if (waiters.length === before) return null;
  return waiters[waiters.length - 1].p;
}

let failed = 0;
for (const agent of agents) {
  const home = path.join(tmp, agent);
  const work = path.join(tmp, `${agent}-work`);
  fs.mkdirSync(home, { recursive: true });
  fs.mkdirSync(work, { recursive: true });
  fs.writeFileSync(
    path.join(home, "config.json"),
    JSON.stringify({ key: crypto.randomBytes(24).toString("base64url"), agent, name: `${agent}의 자비스`, avatar: "" }),
  );
  const child = spawn(process.execPath, [path.join(root, "runtime/cli.js"), "--server", url], {
    cwd: work,
    env: { ...process.env, JARVISTHON_HOME: home },
  });
  let out = "";
  child.stdout.on("data", (d) => (out += d));
  child.stderr.on("data", (d) => (out += d));
  const code = await new Promise((resolve, reject) => {
    const t0 = Date.now();
    const iv = setInterval(() => {
      const m = out.match(/연결 (\d{6})/);
      if (m) resolve((clearInterval(iv), m[1]));
      else if (Date.now() - t0 > 15000) reject((clearInterval(iv), new Error(`pair code 없음:\n${out}`)));
    }, 100);
  });
  const user = `u-${agent}`;
  const t0 = Date.now();
  const paired = await chat(user, `연결 ${code}`);
  const r1 = await chat(user, "내 이름은 근명이야. 이 폴더에 hello.txt 파일을 만들고 안에 '안녕'이라고 써. 다 하면 '완료'라고만 답해.");
  const r2 = await chat(user, "내 이름이 뭐라고 했지? 이름만 답해.");
  const other = await chat("someone-else", "너 누구야?");
  const file = fs.existsSync(path.join(work, "hello.txt")) ? fs.readFileSync(path.join(work, "hello.txt"), "utf8").trim() : null;
  const ok = paired && /연결됐어요/.test(paired.final) && file?.includes("안녕") && /근명/.test(r2.final) && other === null;
  if (!ok) failed++;
  console.log(
    `${ok ? "PASS" : "FAIL"} ${agent} · ${((Date.now() - t0) / 1000).toFixed(0)}초 · 1턴 진행 ${r1.progress}회 · 답1 ${JSON.stringify(r1.final.slice(0, 40))} · 파일 ${JSON.stringify(file)} · 답2 ${JSON.stringify(r2.final.slice(0, 40))} · 남의 메시지 무시 ${other === null}`,
  );
  child.kill();
}
server.close();
fs.rmSync(tmp, { recursive: true, force: true });
process.exit(failed ? 1 : 0);
