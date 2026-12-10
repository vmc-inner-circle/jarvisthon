// 자비스톤 중계 서버: 런타임 WebSocket(/runtime) + 디스코드 봇 하나.
import http from "node:http";
import path from "node:path";
import { WebSocketServer } from "ws";
import { createHub } from "./hub.js";
import { createDiscord } from "./discord.js";
import { createPractice } from "./practice.js";
import { createChallenge } from "./challenge.js";

const PORT = Number(process.env.PORT || 8787);
const token = process.env.DISCORD_TOKEN;
if (!token) {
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
const practice = createPractice({
  dir: process.env.PROBLEMS_DIR || path.resolve("problems"),
  logFile: path.join(dataDir, "practice.jsonl"),
  isMember: (key) => hub.member(key),
});

const challenge = createChallenge({ stateFile: path.join(dataDir, "challenge.json") });

const server = http.createServer(async (req, res) => {
  if (await challenge(req, res)) return;
  if (await practice(req, res)) return;
  if (req.url === "/health") {
    res.writeHead(200, { "content-type": "application/json" });
    return res.end(JSON.stringify({ ok: true, runtimes: hub.status().filter((r) => r.online).length }));
  }
  res.writeHead(404).end();
});
const wss = new WebSocketServer({ server, path: "/runtime" });
wss.on("connection", (ws) => hub.onRuntime(ws));
server.listen(PORT, () => console.log(`jarvisthon server :${PORT}`));
await discord.attach(hub);
