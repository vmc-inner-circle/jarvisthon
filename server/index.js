// 자비스톤 중계 서버: 런타임 WebSocket(/runtime) + 디스코드 봇 하나.
import http from "node:http";
import path from "node:path";
import { WebSocketServer } from "ws";
import { createHub } from "./hub.js";
import { createDiscord } from "./discord.js";
import { createPractice } from "./practice.js";
import { createChallenge } from "./challenge.js";
import { createArena } from "./arena.js";

const PORT = Number(process.env.PORT || 8787);
// DISCORD_BOT=off면 디스코드에 접속하지 않고 포털·MCP·채점만 돌린다(행사 후 봇 종료, 12/29)
const botOff = process.env.DISCORD_BOT === "off";
const token = process.env.DISCORD_TOKEN;
if (!token && !botOff) {
  console.error("DISCORD_TOKEN이 필요합니다");
  process.exit(1);
}
const discord = createDiscord({
  token,
  allowedGuilds: (process.env.ALLOWED_GUILDS || "").split(",").filter(Boolean),
});
const hub = createHub({
  stateFile: process.env.STATE_FILE || path.resolve("state.json"),
  adapter: discord.adapter,
});

const dataDir = path.dirname(process.env.STATE_FILE || path.resolve("state.json"));
const soloUntil = process.env.ARENA_SOLO_UNTIL;
const logFile = path.join(dataDir, soloUntil ? "solo.jsonl" : "practice.jsonl");
const practice = createPractice({
  dir: process.env.PROBLEMS_DIR || path.resolve("problems"),
  logFile,
  isMember: (key) => hub.member(key),
});

const challenge = createChallenge({ stateFile: path.join(dataDir, soloUntil ? "retry-gates.json" : "challenge.json"), paidClosed: !!soloUntil });
// 자비스톤 포털·MCP·현황판(12/11) — 토큰은 www /jarvisthon/mcp가 ARENA_SECRET으로 서명한다
const arena = createArena({
  practice,
  stateFile: path.join(dataDir, "arena.json"),
  soloUntil,
  logFile,
  secret: process.env.ARENA_SECRET,
  adminKey: process.env.ARENA_ADMIN_KEY || process.env.CHALLENGE_ADMIN_KEY,
  baseUrl: process.env.PUBLIC_URL || "https://jarvisthon.vibemafiaclub.com",
});

// 요청 하나의 오류가 프로세스를 내리지 않게 한다 — 재시작되면 메모리 상태(관문 세션·발송 횟수)가 날아간다
async function route(req, res) {
  if (await challenge(req, res)) return;
  if (await arena(req, res)) return;
  if (await practice(req, res)) return;
  if (req.url === "/health") {
    res.writeHead(200, { "content-type": "application/json" });
    return res.end(JSON.stringify({ ok: true, runtimes: hub.status().filter((r) => r.online).length }));
  }
  res.writeHead(404).end();
}
const server = http.createServer((req, res) => {
  route(req, res).catch((e) => {
    console.error(`요청 오류 ${req.method} ${req.url?.split("?")[0]}: ${e.stack || e}`);
    if (!res.headersSent) res.writeHead(500, { "content-type": "application/json" });
    res.end(JSON.stringify({ error: "서버 오류" }));
  });
});
process.on("unhandledRejection", (e) => console.error("unhandledRejection", e));
process.on("uncaughtException", (e) => console.error("uncaughtException", e));
// 배포·재시작 때 Fly가 SIGINT(기본)를 보낸다 — 모아 둔 점수 저장을 마저 쓰고 끈다(12/12). hub·challenge는 바뀔 때 바로 쓴다
let closing = false;
for (const sig of ["SIGINT", "SIGTERM"]) process.on(sig, () => {
  if (closing) return;
  closing = true;
  console.log(`[shutdown] ${sig} — 점수 저장을 마치고 끈다`);
  try { arena.flush(); } catch (e) { console.error("[shutdown] 저장 실패", e); }
  process.exit(0);
});
const wss = new WebSocketServer({ server, path: "/runtime" });
wss.on("connection", (ws) => hub.onRuntime(ws));
server.listen(PORT, () => console.log(`jarvisthon server :${PORT}`));
if (botOff) console.log("discord off (DISCORD_BOT=off)");
else await discord.attach(hub);
