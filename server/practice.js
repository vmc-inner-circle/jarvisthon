// 연습 채점 — 풀이 중 팀 자비스가 연습 입력의 답을 내면 결과 한 단어(PASS·FAIL·FORMAT)만 돌려준다.
// 정답·채점기·실패 이유는 참가자에게 주지 않는다(REQUIREMENTS §4·§5-1). 이유는 운영 기록에만 남긴다.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { spawn } from "node:child_process";

const WORD = { 0: "PASS", 1: "FAIL", 2: "FORMAT" };
const MAX_BODY = 2 * 1024 * 1024;
const MIN_GAP_MS = 1000;

export function createPractice({ dir, logFile, isMember, log = console.log }) {
  const indexFile = path.join(dir, "index.json");
  const index = fs.existsSync(indexFile) ? JSON.parse(fs.readFileSync(indexFile, "utf8")) : [];
  const byId = new Map(index.map((q) => [q.id.toLowerCase(), q]));
  const busy = new Map(); // key → 마지막 제출 시각
  log(`practice: 문항 ${index.length}개`);

  const json = (res, code, body) => {
    res.writeHead(code, { "content-type": "application/json; charset=utf-8" });
    res.end(JSON.stringify(body));
  };

  function filesOf(folder) {
    const root = path.join(dir, folder, "input");
    const out = [];
    const walk = (d) => {
      for (const e of fs.readdirSync(d, { withFileTypes: true })) {
        const full = path.join(d, e.name);
        if (e.isDirectory()) walk(full);
        else out.push({ path: path.relative(root, full).split(path.sep).join("/"), size: fs.statSync(full).size });
      }
    };
    walk(root);
    return out;
  }

  function grade(q, submission, submitter = "") {
    return new Promise((resolve) => {
      const tmp = path.join(os.tmpdir(), `sub-${crypto.randomUUID()}.json`);
      fs.writeFileSync(tmp, submission);
      const folder = path.join(dir, q.folder);
      const answer = path.join(folder, "answer.json");
      const args =
        q.checker === "check.py"
          ? ["run", "-q", path.join(folder, "check.py"), "--answer", answer, "--submission", tmp, "--verbose", ...(q.single ? [] : ["--part", q.part])]
          : ["run", "-q", path.join(dir, "judge.py"), "--problem", folder, "--answer", answer, "--submission", tmp, "--verbose", ...(q.single ? [] : ["--part", q.part])];
      // p61·p62는 같은 토큰을 다른 사람이 내면 돌려쓰기로 본다 — 채점기에 제출자를 넘긴다
      const child = spawn("uv", args, { cwd: folder, env: { ...process.env, JARVISTHON_SUBMITTER: submitter } });
      let out = "";
      child.stdout.on("data", (d) => (out += d));
      child.stderr.on("data", (d) => (out += d));
      const timer = setTimeout(() => child.kill("SIGKILL"), 60000);
      child.on("close", (code) => {
        clearTimeout(timer);
        fs.rmSync(tmp, { force: true });
        resolve({ word: WORD[code] ?? "ERROR", detail: out.trim().slice(-500) });
      });
    });
  }

  // 반환 true면 이 모듈이 응답했다
  async function handle(req, res) {
    const url = new URL(req.url, "http://x");
    if (!url.pathname.startsWith("/practice/")) return false;
    const key = req.headers["x-jarvisthon-key"];
    const member = typeof key === "string" && isMember(key);
    if (!member) return json(res, 401, { error: "자비스톤 디스코드 채널에 연결된 런타임만 쓸 수 있어요" }), true;

    if (url.pathname === "/practice/problems" && req.method === "GET") {
      return json(res, 200, index.map(({ id, title, ask, difficulty, folder }) => ({ id, title, ask, difficulty, folder }))), true;
    }

    const m = url.pathname.match(/^\/practice\/problems\/([^/]+)\/(files|prompt|file)$/);
    if (m && req.method === "GET") {
      const folder = m[1];
      if (!index.some((q) => q.folder === folder)) return json(res, 404, { error: "없는 문항" }), true;
      if (m[2] === "files") return json(res, 200, filesOf(folder)), true;
      if (m[2] === "prompt") {
        res.writeHead(200, { "content-type": "text/markdown; charset=utf-8" });
        return res.end(fs.readFileSync(path.join(dir, folder, "prompt.md"))), true;
      }
      const rel = url.searchParams.get("path") ?? "";
      const root = path.join(dir, folder, "input");
      const full = path.resolve(root, rel);
      if (!full.startsWith(root + path.sep) || !fs.existsSync(full)) return json(res, 404, { error: "없는 파일" }), true;
      res.writeHead(200, { "content-type": "application/octet-stream", "content-length": fs.statSync(full).size });
      fs.createReadStream(full).pipe(res);
      return true;
    }

    if (url.pathname === "/practice/submit" && req.method === "POST") {
      // 행사 중에는 포털 MCP submit_answer만 받는다 — 여기는 횟수 상한이 없어 답을 찍어 보는 통로가 된다(12/11 최수민 찍기 금지)
      if (process.env.PRACTICE_SUBMIT !== "on") return json(res, 410, { error: "제출은 자비스톤 포털 MCP의 submit_answer로만 받아요" }), true;
      const last = busy.get(key) ?? 0;
      if (Date.now() - last < MIN_GAP_MS) return json(res, 429, { error: "잠시 뒤 다시 내 주세요" }), true;
      busy.set(key, Date.now());
      let body = "";
      for await (const chunk of req) {
        body += chunk;
        if (body.length > MAX_BODY) return json(res, 413, { error: "답이 너무 커요" }), true;
      }
      let id, answer;
      try {
        ({ id, answer } = JSON.parse(body));
      } catch {
        return json(res, 400, { error: "형식: {id, answer}" }), true;
      }
      const q = byId.get(String(id ?? "").toLowerCase());
      if (!q) return json(res, 404, { error: `없는 문항 번호: ${id}` }), true;
      const submission = typeof answer === "string" ? answer : JSON.stringify(answer);
      const t0 = Date.now();
      const who = isMember(key);
      const r = await grade(q, submission, who?.userName ?? "");
      fs.appendFile(
        logFile,
        JSON.stringify({ at: new Date().toISOString(), id: q.id, result: r.word, ms: Date.now() - t0, user: who?.userName, runtime: who?.name, detail: r.detail }) + "\n",
        () => {},
      );
      log(`practice ${q.id} ${r.word} ${who?.userName ?? "?"}`);
      return json(res, 200, { id: q.id, result: r.word }), true;
    }
    return json(res, 404, { error: "없는 주소" }), true;
  }
  // 자비스톤 포털·MCP(arena.js)가 같은 문항·채점기를 쓴다
  handle.index = index;
  handle.byId = byId;
  handle.filesOf = filesOf;
  handle.grade = grade;
  handle.dir = dir;
  return handle;
}
