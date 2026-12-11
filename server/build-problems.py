# /// script
# requires-python = ">=3.11"
# ///
"""문항 원본 폴더 → 서버에 넣을 연습 묶음(server/problems/).

  uv run server/build-problems.py <문항 원본 폴더> [--only p01,p03]   (문항 원본 레포 뿌리 또는 그 problems/)

문항마다 넣는 것: 참가자 지문(운영진 메모 줄 `---` 아래는 뺀다) · meta.json · 연습 입력 · 연습 정답 ·
채점에 필요한 코드(check.py 또는 공용 judge.py + 채점 키트 jarvisthon/judge/ — 옛 구조는 judge_common.py·shared/·_scm …).
본 채점 한 벌(final/)·풀이·references/는 넣지 않는다.
문항 원본 구조(12/11~, skill 자리 나눔): requirement.md · meta.json · practice/ · scripts/{gen,check,solve…}.py · references/ · assets/.
옛 구조(prompt.md · 맨 위 gen.py·check.py · solution/)도 읽는다. 묶음 안 이름은 그대로 — prompt.md · check.py(맨 위) · input/ · answer.json.
연습 = practice/ 폴더, 없으면 gen.py seed 0(REQUIREMENTS §2). meta.json이 없는 폴더는 문항이 아니라 건너뛴다.
"""
from __future__ import annotations

import json
import re
import os
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

arg = Path(sys.argv[1]).resolve()
if (arg / "problems").is_dir():  # 문항 원본 레포 뿌리 — 문항은 problems/ 아래
    root, src = arg, arg / "problems"
elif arg.name == "problems" and (arg.parent / "pyproject.toml").is_file():  # problems/ 를 바로 준 경우
    root, src = arg.parent, arg
else:  # 옛 구조 — 문항이 뿌리에 바로
    root, src = arg, arg
kit = root / "src" / "jarvisthon" / "judge"  # 새 구조: 문항이 아닌 코드는 src/jarvisthon/, 서버에는 채점 키트(judge/)만 보낸다
only = None
if "--only" in sys.argv:
    only = set(sys.argv[sys.argv.index("--only") + 1].split(","))
out = Path(__file__).resolve().parent / "problems"
# 같은 server/problems/를 두 빌드가 동시에 지우고 쓰면 문항 파일이 빠진 묶음이 배포된다(12/12 p15 지문 누락).
# ship.py가 잠금을 쥐고 부르면(JARVISTHON_BUILD_LOCKED=1) 다시 잡지 않는다.
if os.environ.get("JARVISTHON_BUILD_LOCKED") != "1":
    import fcntl
    _lock = open(out.parent / ".build.lock", "w")
    try:
        fcntl.flock(_lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
    except BlockingIOError:
        sys.exit("다른 빌드·배포(ship.py 또는 build-problems.py)가 server/problems/를 쓰는 중이다 — 끝난 뒤 다시 돌린다")
shutil.rmtree(out, ignore_errors=True)
out.mkdir()

if kit.is_dir():  # out/judge.py(서버가 부르는 자리) + out/jarvisthon/judge/ — check.py·judge.py가 out/을 path에 넣어 찾는다
    shutil.copy(kit / "judge.py", out / "judge.py")
    (out / "jarvisthon").mkdir()
    (out / "jarvisthon" / "__init__.py").write_text("", encoding="utf-8")
    shutil.copytree(kit, out / "jarvisthon" / "judge", ignore=shutil.ignore_patterns("__pycache__"))
else:  # 옛 구조 — judge.py·judge_common.py + 공용 코드(_scm·_receipt … 또는 shared/)
    for f in ("judge.py", "judge_common.py"):
        shutil.copy(src / f, out / f)
    for d in [*src.glob("_*"), src / "shared"]:
        if d.is_dir() and not d.name.startswith("__"):
            shutil.copytree(d, out / d.name, ignore=shutil.ignore_patterns("__pycache__"))
env = os.environ | ({"PYTHONPATH": os.pathsep.join(x for x in [str(root / "src"), os.environ.get("PYTHONPATH", "")] if x)} if kit.is_dir() else {})

index = []
def code(p: Path, name: str) -> Path:
    """문항 코드 자리 — scripts/(새 구조) 또는 문항 맨 위(옛 구조)."""
    return p / "scripts" / name if (p / "scripts" / name).is_file() else p / name


for p in sorted(src.glob("p[0-9]*-*")):
    if not (p / "meta.json").is_file():  # 재료만 있는 폴더(문항 아님)
        continue
    meta = json.loads((p / "meta.json").read_text(encoding="utf-8"))
    if only and meta["id"] not in only:
        continue
    dst = out / p.name
    dst.mkdir()
    prompt = (p / "requirement.md" if (p / "requirement.md").is_file() else p / "prompt.md").read_text(encoding="utf-8").split("\n")
    if prompt and prompt[0].strip() == "---":  # 문서 머리말(frontmatter)을 뗀다
        end = next(i for i in range(1, len(prompt)) if prompt[i].strip() == "---")
        prompt = prompt[end + 1:]
    cut = next((i for i, line in enumerate(prompt) if line.strip() == "---"), len(prompt))  # 아래는 운영진 메모
    body = "\n".join(prompt[:cut]).strip()
    if "## 결과 형식" not in body:
        sys.exit(f"{p.name}: 참가자 지문에 '## 결과 형식'이 없다")
    (dst / "prompt.md").write_text(body + "\n", encoding="utf-8")
    shutil.copy(p / "meta.json", dst / "meta.json")
    if (p / "scripts").is_dir():  # 새 구조 — 서버에 가는 코드는 check.py 하나(풀이·gen은 운영진만)
        if (p / "scripts" / "check.py").is_file():
            shutil.copy(p / "scripts" / "check.py", dst / "check.py")
    else:
        for f in p.glob("*.py"):
            if f.name != "gen.py":
                shutil.copy(f, dst / f.name)
    serve = p / "server" / "serve.sh"
    host_only = serve.is_file() and "jarvisthon:host-only" in serve.read_text(encoding="utf-8")  # 맥에서 띄우는 문항 서버(p34 등)
    if (p / "server").is_dir() and not host_only:  # 서버형 문항 — 문항 서버 코드(start.sh가 server/serve.sh로 띄운다)
        shutil.copytree(p / "server", dst / "server", ignore=shutil.ignore_patterns("__pycache__"))

    if (p / "practice").is_dir():
        shutil.copytree(p / "practice" / "input", dst / "input")
        shutil.copy(p / "practice" / "answer.json", dst / "answer.json")
    elif code(p, "gen.py").is_file():
        with tempfile.TemporaryDirectory() as tmp:
            r = subprocess.run(["uv", "run", "-q", "--all-extras", "--project", str(root), str(code(p, "gen.py")), "--seed", "0", "--out", tmp],
                               capture_output=True, text=True, env=env)  # 문항 레포 의존성(옵션 포함 — p24 ortools 등) · 새 구조는 src/를 PYTHONPATH로
            if r.returncode:
                sys.exit(f"{p.name} gen 실패: {r.stderr[-500:]}")
            shutil.copytree(Path(tmp) / "public", dst / "input")
            shutil.copy(Path(tmp) / "answer.json", dst / "answer.json")
    else:
        sys.exit(f"{p.name}: practice/도 gen.py도 없다")

    parts = meta["parts"]
    for key, part in parts.items():
        index.append({
            "id": key if re.fullmatch(r"p\d+", key) else meta["id"] if list(parts) == ["main"] else f"{meta['id']}{key}",  # 12/11부터 질문 키 = 문항 번호(pNN)
            "folder": p.name,
            "part": key,
            "single": len(parts) == 1,
            "title": meta.get("title", ""),
            "ask": part.get("ask", ""),
            "difficulty": part.get("difficulty", ""),
            "checker": "check.py" if (dst / "check.py").exists() else "judge.py",
        })
    size = sum(f.stat().st_size for f in (dst / "input").rglob("*") if f.is_file())
    print(f"{p.name}: 질문 {len(parts)}개 · 입력 {size / 1e6:.1f}MB")

(out / "index.json").write_text(json.dumps(index, ensure_ascii=False, indent=1), encoding="utf-8")
print(f"문항 {len(index)}개 → {out}")
