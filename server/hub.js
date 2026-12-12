// 런타임(참가자 PC)과 채팅(디스코드)을 잇는 중계. 디스코드를 모르는 부분만 둔다 —
// 채팅 쪽은 adapter({ start, notice })로 받는다. 테스트는 가짜 adapter로 돈다.
import { readState, writeJsonAtomic } from "./store.js";
import fs from "node:fs";
import crypto from "node:crypto";

const PAIR_TTL_MS = 10 * 60 * 1000;
const OFFLINE_NOTICE_MS = 60 * 1000;

export function createHub({ stateFile, adapter, log = console.log }) {
  const state = load();
  const conns = new Map(); // key → ws
  const pending = new Map(); // code → { key, at }
  const tasks = new Map(); // id → { key, handle }
  const lastOffline = new Map(); // userId → ms

  function load() {
    return stateFile ? readState(stateFile, () => ({ runtimes: {} })) : { runtimes: {} };
  }
  function save() {
    if (stateFile) writeJsonAtomic(stateFile, state, 2);
  }
  const keyOfUser = (userId) =>
    Object.keys(state.runtimes).find((k) => state.runtimes[k].userId === userId);
  const send = (ws, m) => ws?.readyState === 1 && ws.send(JSON.stringify(m));

  function persona(rt) {
    return {
      name: rt.name || "자비스",
      avatar: /^https:\/\//.test(rt.avatar ?? "")
        ? rt.avatar
        : `https://api.dicebear.com/9.x/bottts-neutral/png?seed=${encodeURIComponent(rt.name || rt.key)}`,
    };
  }

  // ── 런타임 쪽 ──────────────────────────────────────────
  function onRuntime(ws) {
    let key = null;
    ws.on("message", (raw) => {
      let m;
      try {
        m = JSON.parse(raw);
      } catch {
        return;
      }
      if (m.type === "hello") {
        if (typeof m.key !== "string" || m.key.length < 24) return ws.close();
        key = m.key;
        const prev = conns.get(key);
        if (prev && prev !== ws) prev.close();
        conns.set(key, ws);
        const rt = (state.runtimes[key] ??= { key });
        Object.assign(rt, {
          name: String(m.name ?? "").slice(0, 32),
          avatar: String(m.avatar ?? "").slice(0, 500),
          agent: m.agent,
          version: m.version,
          seenAt: new Date().toISOString(),
        });
        save();
        if (rt.userId) send(ws, { type: "ready", user: rt.userName });
        else send(ws, { type: "pair", code: newCode(key) });
        log(`runtime hello ${rt.name} (${rt.agent}) user=${rt.userName ?? "-"}`);
        return;
      }
      if (!key) return;
      const t = tasks.get(m.id);
      if (!t || t.key !== key) return;
      if (m.type === "progress") t.handle.progress(m);
      else if (m.type === "queued") t.handle.progress({ steps: 0, text: `앞에 ${m.ahead}건이 있어 기다리는 중` });
      else if (m.type === "done") {
        t.handle.finish(m.text);
        tasks.delete(m.id);
      } else if (m.type === "error") {
        t.handle.finish(`${m.text ? m.text + "\n\n" : ""}⚠️ 실행 중 문제가 생겼어요: ${String(m.message).slice(0, 300)}`);
        tasks.delete(m.id);
      }
    });
    ws.on("close", () => {
      if (key && conns.get(key) === ws) conns.delete(key);
      for (const [id, t] of tasks)
        if (t.key === key) {
          t.handle.finish("⚠️ 자비스가 꺼져서 이 작업이 멈췄어요. 런타임을 다시 켠 뒤 다시 보내 주세요.");
          tasks.delete(id);
        }
    });
  }

  function newCode(key) {
    for (const [c, p] of pending) if (p.key === key || Date.now() - p.at > PAIR_TTL_MS) pending.delete(c);
    let code;
    do code = String(crypto.randomInt(100000, 1000000));
    while (pending.has(code));
    pending.set(code, { key, at: Date.now() });
    return code;
  }

  // ── 채팅 쪽 ────────────────────────────────────────────
  // msg: { userId, userName, channelId, text }
  async function onChat(msg) {
    const text = msg.text.trim();

    const pair = text.match(/^연결\s*(\d{6})$/);
    if (pair) {
      const p = pending.get(pair[1]);
      if (!p || Date.now() - p.at > PAIR_TTL_MS)
        return adapter.notice(msg, "연결 코드가 맞지 않거나 시간이 지났어요. 런타임을 다시 켜서 새 코드를 받아 주세요.");
      pending.delete(pair[1]);
      // 한 사람에 런타임 하나 — 이전 연결은 푼다
      for (const rt of Object.values(state.runtimes))
        if (rt.userId === msg.userId) {
          delete rt.userId;
          send(conns.get(rt.key), { type: "notice", text: "다른 런타임이 이 계정에 연결되어 연결이 풀렸어요." });
        }
      const rt = state.runtimes[p.key];
      Object.assign(rt, { userId: msg.userId, userName: msg.userName, pairedAt: new Date().toISOString() });
      save();
      send(conns.get(p.key), { type: "paired", user: msg.userName });
      log(`paired ${rt.name} ↔ ${msg.userName}`);
      const h = await adapter.start(msg, persona(rt), `${msg.userName}님의 자비스로 연결됐어요. 이제 이 채널에 쓰는 메시지에 제가 답해요.`);
      return h.finish();
    }

    // 본인 메시지에만 본인 자비스가 답한다(12/3 결정)
    const key = keyOfUser(msg.userId);
    if (!key) return;
    const rt = state.runtimes[key];
    const ws = conns.get(key);

    if (/^(멈춰|중단|취소)$/.test(text)) {
      send(ws, { type: "cancel" });
      return adapter.notice(msg, "진행 중인 작업을 멈췄어요.");
    }
    if (/^새\s?대화$/.test(text)) {
      send(ws, { type: "reset", channelId: msg.channelId });
      return adapter.notice(msg, "다음 메시지부터 새 대화로 시작해요.");
    }

    if (!ws) {
      const last = lastOffline.get(msg.userId) ?? 0;
      if (Date.now() - last > OFFLINE_NOTICE_MS) {
        lastOffline.set(msg.userId, Date.now());
        adapter.notice(msg, "자비스가 꺼져 있어요. PC에서 런타임을 켜 주세요.");
      }
      return;
    }

    const id = crypto.randomUUID();
    const handle = await adapter.start(msg, persona(rt), "⏳ 받았어요");
    tasks.set(id, { key, handle });
    send(ws, { type: "task", id, channelId: msg.channelId, text: withAttachments(msg) });
  }

  function withAttachments(msg) {
    if (!msg.attachments?.length) return msg.text;
    return `${msg.text}\n\n[첨부 파일]\n${msg.attachments.map((a) => `- ${a.name}: ${a.url}`).join("\n")}`;
  }

  function status() {
    return Object.values(state.runtimes).map((rt) => ({
      name: rt.name,
      agent: rt.agent,
      user: rt.userName ?? null,
      online: conns.has(rt.key),
    }));
  }

  // 디스코드 계정과 짝지어진 런타임만 연습 채점을 쓴다
  function member(key) {
    const rt = state.runtimes[key];
    return rt?.userId ? rt : null;
  }

  return { onRuntime, onChat, status, member };
}
