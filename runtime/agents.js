// 참가자 PC에 이미 로그인된 코딩 에이전트 CLI를 비대화형으로 한 턴씩 돌린다.
// 구독 토큰은 이 PC 밖으로 나가지 않는다 — 서버로는 메시지 글자만 오간다.
import spawn from "cross-spawn";
import { execFileSync } from "node:child_process";
import readline from "node:readline";

export const AGENTS = {
  claude: { label: "Claude Code", bin: "claude" },
  codex: { label: "Codex", bin: "codex" },
  agy: { label: "Antigravity", bin: "agy" },
};

export function installedAgents() {
  const which = process.platform === "win32" ? "where" : "which";
  return Object.keys(AGENTS).filter((id) => {
    try {
      execFileSync(which, [AGENTS[id].bin], { stdio: "ignore" });
      return true;
    } catch {
      return false;
    }
  });
}

function argsFor(agent, prompt, sessionId) {
  switch (agent) {
    case "claude":
      return {
        args: [
          "-p",
          "--output-format", "stream-json",
          "--verbose",
          "--permission-mode", "bypassPermissions",
          ...(sessionId ? ["--resume", sessionId] : []),
        ],
        stdin: prompt,
      };
    case "codex":
      // 프롬프트는 표준 입력('-')으로 — 따옴표·줄바꿈이 OS마다 깨지지 않게
      return {
        args: sessionId
          ? ["exec", "resume", "--json", "--skip-git-repo-check", "--dangerously-bypass-approvals-and-sandbox", sessionId, "-"]
          : ["exec", "--json", "--skip-git-repo-check", "--dangerously-bypass-approvals-and-sandbox", "-"],
        stdin: prompt,
      };
    case "agy":
      return {
        args: [
          "-p", prompt.startsWith("-") ? ` ${prompt}` : prompt,
          "--output-format", "stream-json",
          "--dangerously-skip-permissions",
          ...(sessionId ? ["--conversation", sessionId] : []),
        ],
        stdin: "",
      };
    default:
      throw new Error(`지원하지 않는 에이전트: ${agent}`);
  }
}

// 한 줄(JSON 이벤트)을 공통 모양으로 바꾼다: { session?, text?, delta?, tool?, final?, error? }
function parseLine(agent, ev) {
  if (agent === "claude") {
    if (ev.type === "system" && ev.subtype === "init") return { session: ev.session_id };
    if (ev.type === "assistant") {
      const out = {};
      for (const c of ev.message?.content ?? []) {
        if (c.type === "text") out.text = (out.text ?? "") + c.text;
        if (c.type === "tool_use") out.tool = c.name;
      }
      return out;
    }
    if (ev.type === "result")
      return { session: ev.session_id, final: ev.result ?? "", error: ev.is_error ? ev.result || "실패" : undefined };
  }
  if (agent === "codex") {
    if (ev.type === "thread.started") return { session: ev.thread_id };
    if (ev.type === "item.started" && ev.item?.type === "command_execution") return { tool: shorten(ev.item.command) };
    if (ev.type === "item.completed" && ev.item?.type === "agent_message") return { text: ev.item.text };
    if (ev.type === "turn.failed" || ev.type === "error") return { error: ev.error?.message ?? ev.message ?? "실패" };
  }
  if (agent === "agy") {
    if (ev.event === "init") return { session: ev.conversation_id };
    const s = ev.step_update;
    if (s) {
      if (s.step_type === "tool" && s.state === "ACTIVE") return { tool: s.tool_name };
      if (s.step_type === "agent_response" && s.text_delta) return { delta: s.text_delta };
    }
    if (ev.event === "result") {
      const r = ev.result ?? {};
      return { session: r.conversation_id, final: r.response ?? "", error: r.status && r.status !== "SUCCESS" ? r.status : undefined };
    }
  }
  return {};
}

function shorten(s, n = 60) {
  s = String(s ?? "").replace(/\s+/g, " ");
  return s.length > n ? s.slice(0, n) + "…" : s;
}

// onProgress({ steps, tool, text }) — 진행 상황. 반환: { text, sessionId }
export function runTurn({ agent, prompt, sessionId, cwd, onProgress }) {
  const { args, stdin } = argsFor(agent, prompt, sessionId);
  const child = spawn(AGENTS[agent].bin, args, { cwd, env: process.env, stdio: ["pipe", "pipe", "pipe"] });
  child.stdin.end(stdin);

  let session = sessionId;
  let steps = 0;
  let lastTool = "";
  let texts = []; // 메시지 단위 글(claude·codex)
  let delta = ""; // 글자 단위 글(agy)
  let final;
  let error;
  let stderr = "";

  const current = () => (final ?? (texts.length ? texts[texts.length - 1] : delta)).trim();

  const rl = readline.createInterface({ input: child.stdout });
  rl.on("line", (line) => {
    let ev;
    try {
      ev = JSON.parse(line);
    } catch {
      return;
    }
    const p = parseLine(agent, ev);
    if (p.session) session = p.session;
    if (p.tool) {
      steps++;
      lastTool = p.tool;
    }
    if (p.text) texts.push(p.text);
    if (p.delta) delta += p.delta;
    if (p.final !== undefined && p.final !== "") final = p.final;
    if (p.error) error = p.error;
    onProgress?.({ steps, tool: lastTool, text: current() });
  });
  child.stderr.on("data", (d) => {
    stderr = (stderr + d).slice(-2000);
  });

  const done = new Promise((resolve) => {
    child.on("error", (e) => resolve({ error: `${AGENTS[agent].bin} 실행 실패: ${e.message}`, sessionId: session }));
    child.on("close", (code) => {
      const text = current();
      if (error || (code !== 0 && !text))
        resolve({ error: String(error || stderr.trim().split("\n").slice(-3).join("\n") || `종료 코드 ${code}`), text, sessionId: session });
      else resolve({ text: text || "(답이 비었어요)", sessionId: session });
    });
  });
  return { done, cancel: () => child.kill("SIGTERM") };
}
