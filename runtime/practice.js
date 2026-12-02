// jarvisthon problems | get <문항> | submit <문항번호> <답.json> — 연습 채점 명령.
// 에이전트가 터미널에서 부른다. 키는 런타임 설정(~/.jarvisthon/config.json)에서 읽는다.
import fs from "node:fs";
import path from "node:path";

const httpBase = (server) => server.replace(/^ws/, "http").replace(/\/runtime\/?$/, "");

async function call(cfg, server, p, init = {}) {
  const r = await fetch(httpBase(server) + p, {
    ...init,
    headers: { "x-jarvisthon-key": cfg.key, "content-type": "application/json", ...(init.headers ?? {}) },
  });
  if (!r.ok) {
    let msg = `${r.status}`;
    try {
      msg = (await r.json()).error ?? msg;
    } catch {}
    throw new Error(msg);
  }
  return r;
}

export async function practiceCommand(cmd, args, { cfg, server }) {
  if (cmd === "problems") {
    const list = await (await call(cfg, server, "/practice/problems")).json();
    for (const q of list) console.log(`${q.id.padEnd(6)} ${q.difficulty.padEnd(4)} ${q.title} — ${q.ask}`);
    console.log(`\n${list.length}개. 받기: jarvisthon get <번호>  ·  답 내기: jarvisthon submit <번호> <답.json>`);
    return;
  }

  if (cmd === "get") {
    const want = (args[0] ?? "").toLowerCase();
    if (!want) throw new Error("사용: jarvisthon get <문항 번호, 예: p03a 또는 all> [폴더]");
    const list = await (await call(cfg, server, "/practice/problems")).json();
    const folders = [...new Set(list.filter((q) => want === "all" || q.id.toLowerCase() === want || q.id.toLowerCase().startsWith(want) || q.folder === want).map((q) => q.folder))];
    if (!folders.length) throw new Error(`없는 문항: ${args[0]}`);
    const base = path.resolve(args[1] ?? "problems");
    for (const folder of folders) {
      const dst = path.join(base, folder);
      fs.mkdirSync(path.join(dst, "input"), { recursive: true });
      const asks = list.filter((q) => q.folder === folder).map((q) => `- \`${q.id}\` (${q.difficulty}) ${q.ask}`).join("\n");
      const prompt = await (await call(cfg, server, `/practice/problems/${folder}/prompt`)).text();
      fs.writeFileSync(path.join(dst, "prompt.md"), `${prompt}\n## 질문 (문항 번호마다 따로 채점)\n${asks}\n\n답 내기: \`jarvisthon submit <문항 번호> <답.json>\` — 결과는 PASS·FAIL·FORMAT 한 단어만 나온다.\n`);
      const files = await (await call(cfg, server, `/practice/problems/${folder}/files`)).json();
      let total = 0;
      for (const f of files) {
        const out = path.join(dst, "input", ...f.path.split("/"));
        if (fs.existsSync(out) && fs.statSync(out).size === f.size) continue;
        fs.mkdirSync(path.dirname(out), { recursive: true });
        const r = await call(cfg, server, `/practice/problems/${folder}/file?path=${encodeURIComponent(f.path)}`);
        fs.writeFileSync(out, Buffer.from(await r.arrayBuffer()));
        total += f.size;
      }
      console.log(`${folder} → ${path.relative(process.cwd(), dst) || dst} (파일 ${files.length}개, 새로 받은 것 ${(total / 1e6).toFixed(1)}MB)`);
    }
    return;
  }

  if (cmd === "submit") {
    const [id, file] = args;
    if (!id || !file) throw new Error("사용: jarvisthon submit <문항 번호> <답.json>");
    const answer = fs.readFileSync(file, "utf8");
    const r = await (await call(cfg, server, "/practice/submit", { method: "POST", body: JSON.stringify({ id, answer }) })).json();
    console.log(`${r.id} ${r.result}`);
    process.exitCode = r.result === "PASS" ? 0 : 1;
    return;
  }
  throw new Error(`모르는 명령: ${cmd}`);
}

// 에이전트가 `jarvisthon`을 바로 부를 수 있게 런타임 폴더에 실행 파일을 둔다
export function shimDir(home, cliPath) {
  const dir = path.join(home, "bin");
  fs.mkdirSync(dir, { recursive: true });
  const node = process.execPath;
  if (process.platform === "win32") fs.writeFileSync(path.join(dir, "jarvisthon.cmd"), `@"${node}" "${cliPath}" %*\r\n`);
  else {
    const f = path.join(dir, "jarvisthon");
    fs.writeFileSync(f, `#!/bin/sh\nexec "${node}" "${cliPath}" "$@"\n`);
    fs.chmodSync(f, 0o755);
  }
  return dir;
}

export const AGENT_GUIDE = `[자비스톤 안내 — 이 PC에는 jarvisthon 명령이 있다]
- jarvisthon problems : 연습 문항 목록
- jarvisthon get <번호|all> : 연습 문항(지문 prompt.md + input/)을 ./problems/ 아래로 받는다
- jarvisthon submit <번호> <답.json> : 연습 채점. PASS·FAIL·FORMAT 한 단어만 나온다(정답·이유는 안 나온다)
- 답은 디스코드에 보인다. 디스코드는 표를 그리지 못하니 표 대신 목록으로 쓴다
`;
