#!/usr/bin/env node
// 자비스톤 런타임 — 참가자 PC에서 켜 두면, 팀 디스코드 채널에 내가 쓴 메시지를
// 이 PC의 에이전트(Claude Code·Codex·Antigravity)가 받아 이 폴더에서 일하고 답한다.
// 연결은 이 PC → 운영진 서버로 나가는 것 하나뿐이다(포트를 열지 않는다).
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import readline from "node:readline/promises";
import WebSocket from "ws";
import { AGENTS, installedAgents, runTurn } from "./agents.js";
import { practiceCommand, shimDir, AGENT_GUIDE } from "./practice.js";
import { fileURLToPath } from "node:url";

const VERSION = "0.1.0";
const DEFAULT_SERVER = "wss://jarvisthon.vibemafiaclub.com/runtime";
const HOME = process.env.JARVISTHON_HOME || path.join(os.homedir(), ".jarvisthon");
const CONFIG = path.join(HOME, "config.json");
const SESSIONS = path.join(HOME, "sessions.json");

const argv = process.argv.slice(2);
const flag = (name) => argv.includes(`--${name}`);
const opt = (name) => {
  const i = argv.indexOf(`--${name}`);
  return i >= 0 ? argv[i + 1] : undefined;
};

if (flag("help") || flag("h")) {
  console.log(`자비스톤 런타임 ${VERSION}

  npx github:vmc-inner-circle/jarvisthon        이 폴더에서 자비스를 켠다
  --setup        이름·에이전트를 다시 고른다
  --server URL   서버 주소(운영진 안내가 있을 때만)

  jarvisthon problems                 연습 문항 목록
  jarvisthon get <번호|all>           연습 문항을 ./problems/ 로 받기
  jarvisthon submit <번호> <답.json>  연습 채점(PASS·FAIL·FORMAT)
`);
  process.exit(0);
}

const readJson = (f, d) => {
  try {
    return JSON.parse(fs.readFileSync(f, "utf8"));
  } catch {
    return d;
  }
};
const writeJson = (f, v) => {
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f, JSON.stringify(v, null, 2));
};

async function setup(prev = {}) {
  const found = installedAgents();
  if (!found.length) {
    console.error("\n이 PC에서 Claude Code·Codex·Antigravity를 찾지 못했어요. 하나를 설치하고 로그인한 뒤 다시 실행해 주세요.");
    process.exit(1);
  }
  // 한 줄씩 읽는다 — 키보드로 칠 때와 미리 넣은 입력(파이프) 모두 같은 순서로 받는다
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: process.stdin.isTTY });
  const lines = rl[Symbol.asyncIterator]();
  rl.question = async (q) => {
    process.stdout.write(q);
    const { value } = await lines.next();
    return value ?? "";
  };
  console.log("\n자비스톤 런타임 설정");
  let agent = found[0];
  if (found.length > 1) {
    found.forEach((id, i) => console.log(`  ${i + 1}. ${AGENTS[id].label}`));
    const a = (await rl.question(`쓸 에이전트 번호 [${found.indexOf(prev.agent) + 1 || 1}]: `)).trim();
    agent = found[Number(a) - 1] ?? (found.includes(prev.agent) ? prev.agent : found[0]);
  }
  console.log(`에이전트: ${AGENTS[agent].label}`);
  const name =
    (await rl.question(`디스코드에 보일 자비스 이름 [${prev.name ?? "나의 자비스"}]: `)).trim() || prev.name || "나의 자비스";
  const avatar =
    (await rl.question(`프로필 이미지 주소(https://…, 비우면 자동) [${prev.avatar ?? ""}]: `)).trim() || prev.avatar || "";
  rl.close();
  const cfg = { key: prev.key ?? crypto.randomBytes(24).toString("base64url"), agent, name: name.slice(0, 32), avatar };
  writeJson(CONFIG, cfg);
  return cfg;
}

const SUB = ["problems", "get", "submit"];
if (SUB.includes(argv[0])) {
  const c = readJson(CONFIG, null);
  if (!c) {
    console.error("런타임을 먼저 한 번 켜서 디스코드에 연결해 주세요.");
    process.exit(1);
  }
  const srv = opt("server") || process.env.JARVISTHON_SERVER || c.server || DEFAULT_SERVER;
  try {
    await practiceCommand(argv[0], argv.slice(1).filter((a, i, all) => a !== "--server" && all[i - 1] !== "--server"), { cfg: c, server: srv });
  } catch (e) {
    console.error(`실패: ${e.message}`);
    process.exitCode = 2;
  }
  process.exit();
}

let cfg = readJson(CONFIG, null);
if (!cfg || flag("setup")) cfg = await setup(cfg ?? {});
if (!installedAgents().includes(cfg.agent)) {
  console.log(`${AGENTS[cfg.agent]?.label ?? cfg.agent}를 찾지 못해 다시 설정합니다.`);
  cfg = await setup(cfg);
}

const cwd = process.cwd();
const server = opt("server") || process.env.JARVISTHON_SERVER || DEFAULT_SERVER;
const sessions = readJson(SESSIONS, {});
// 에이전트가 jarvisthon 명령(연습 채점)을 부를 수 있게
if (cfg.server !== server) writeJson(CONFIG, (cfg = { ...cfg, server }));
const bin = shimDir(HOME, fileURLToPath(import.meta.url));
process.env.PATH = `${bin}${path.delimiter}${process.env.PATH}`;
process.env.JARVISTHON_HOME = HOME;
const sessionKey = (channelId) => `${cwd}::${channelId}::${cfg.agent}`;

console.log(`\n${cfg.name} (${AGENTS[cfg.agent].label}) · 작업 폴더 ${cwd}`);

// 한 번에 한 턴. 나머지는 줄을 세운다.
const queue = [];
let running = null;

function pump(ws) {
  if (running || !queue.length) return;
  const task = queue.shift();
  const key = sessionKey(task.channelId);
  console.log(`▶ ${task.text.slice(0, 80).replace(/\n/g, " ")}`);
  const turn = runTurn({
    agent: cfg.agent,
    prompt: sessions[key] ? task.text : `${AGENT_GUIDE}\n${task.text}`,
    sessionId: sessions[key],
    cwd,
    onProgress: (p) => send(ws, { type: "progress", id: task.id, ...p }),
  });
  running = { id: task.id, cancel: turn.cancel };
  turn.done.then((r) => {
    running = null;
    if (r.sessionId) {
      sessions[key] = r.sessionId;
      writeJson(SESSIONS, sessions);
    }
    if (r.error) {
      console.log(`✗ ${r.error.split("\n")[0]}`);
      send(ws, { type: "error", id: task.id, message: r.error, text: r.text });
    } else {
      console.log("✓ 답을 보냈어요");
      send(ws, { type: "done", id: task.id, text: r.text });
    }
    pump(ws);
  });
}

function send(ws, msg) {
  if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(msg));
}

let backoff = 1000;
function connect() {
  const ws = new WebSocket(server);
  ws.on("open", () => {
    backoff = 1000;
    send(ws, { type: "hello", key: cfg.key, name: cfg.name, avatar: cfg.avatar, agent: cfg.agent, version: VERSION });
  });
  ws.on("message", (raw) => {
    let m;
    try {
      m = JSON.parse(raw);
    } catch {
      return;
    }
    if (m.type === "pair")
      console.log(`\n디스코드 자비스톤 채널에 아래처럼 보내 연결하세요 (10분 안에):\n\n    연결 ${m.code}\n`);
    else if (m.type === "ready") console.log(`연결됨 — ${m.user}님의 메시지를 기다려요. 끄려면 Ctrl+C`);
    else if (m.type === "paired") console.log(`연결 완료 — ${m.user}님의 메시지를 기다려요. 끄려면 Ctrl+C`);
    else if (m.type === "task") {
      queue.push(m);
      if (running) send(ws, { type: "queued", id: m.id, ahead: queue.length });
      pump(ws);
    } else if (m.type === "cancel") {
      queue.length = 0;
      running?.cancel();
    } else if (m.type === "reset") {
      delete sessions[sessionKey(m.channelId)];
      writeJson(SESSIONS, sessions);
    } else if (m.type === "notice") console.log(m.text);
  });
  ws.on("close", () => {
    console.log(`서버 연결이 끊겼어요. ${Math.round(backoff / 1000)}초 뒤 다시 연결합니다…`);
    setTimeout(connect, backoff);
    backoff = Math.min(backoff * 2, 30000);
  });
  ws.on("error", () => {});
}
connect();
