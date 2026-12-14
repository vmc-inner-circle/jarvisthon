# /// script
# requires-python = ">=3.11"
# ///
"""문항 묶음 빌드 → 배포본과 대조 → 배포 → 배포 뒤 재대조 · 포트 점검을 한 번에.

  uv run server/ship.py --dry-run      # 빌드하고 배포본과 무엇이 다른지만 본다(배포 안 함)
  uv run server/ship.py                # 위 + 상태 백업·점수 스냅샷 + fly deploy + 배포 뒤 대조·포트 점검·점수 대조
  uv run server/ship.py --verify       # 빌드·배포 없이 지금 server/problems/와 배포본 대조 + 포트 점검

문항 원본은 이 레포 옆 ../jarvisthon-problems(JARVISTHON_PROBLEMS로 바꿀 수 있다).
두 레포 모두 main이고, 바뀐 파일이 없고, origin/main과 같아야 진행한다(push된 커밋만 배포).

대조 기준
- 엄격: 지문(prompt.md)·meta.json·answer.json·채점기·문항 서버·index.json·서버 코드(*.js·*.html) — 해시가 같아야 한다.
- 입력(*/input/**): 파일 목록이 같아야 한다. 생성기 문항은 PDF·이미지 바이트가 빌드마다 달라질 수 있어
  바이트 차이는 문항별 개수만 알린다(정답이 같으면 문제 아님).
정답 값은 출력하지 않는다 — 파일 경로와 개수만 낸다.
"""
from __future__ import annotations

import hashlib
import os
import re
import subprocess
import sys
import time
import unicodedata
import urllib.request
from collections import Counter
from pathlib import Path

SERVER = Path(__file__).resolve().parent
REPO = SERVER.parent
PROBLEMS_REPO = Path(os.environ.get("JARVISTHON_PROBLEMS", REPO.parent / "jarvisthon-problems")).resolve()
APP = "jarvisthon"
HOST = "jarvisthon.vibemafiaclub.com"
BUNDLE = SERVER / "problems"


def sh(cmd: list[str], cwd: Path | None = None, check: bool = True) -> str:
    r = subprocess.run(cmd, cwd=cwd, capture_output=True, text=True)
    if check and r.returncode:
        sys.exit(f"실패: {' '.join(cmd)}\n{r.stderr[-1500:]}")
    return r.stdout


def step(msg: str) -> float:
    print(f"\n▶ {msg}", flush=True)
    return time.time()


def done(t0: float) -> None:
    print(f"  ({time.time() - t0:.0f}초)", flush=True)


def ensure_clean_main(repo: Path) -> str:
    """main · 바뀐 파일 없음 · origin/main과 같음. 아니면 멈춘다."""
    sh(["git", "fetch", "-q", "origin", "main"], cwd=repo)
    branch = sh(["git", "branch", "--show-current"], cwd=repo).strip()
    dirty = sh(["git", "status", "--porcelain", "--untracked-files=no"], cwd=repo).strip()
    head, origin = (sh(["git", "rev-parse", "--short", r], cwd=repo).strip() for r in ("HEAD", "origin/main"))
    problems = []
    if branch != "main":
        problems.append(f"브랜치가 {branch}")
    if dirty:
        problems.append("커밋 안 한 변경이 있음")
    if head != origin:
        behind = sh(["git", "rev-list", "--count", "HEAD..origin/main"], cwd=repo).strip()
        ahead = sh(["git", "rev-list", "--count", "origin/main..HEAD"], cwd=repo).strip()
        if ahead == "0":
            sh(["git", "pull", "-q", "--ff-only"], cwd=repo)
            head = origin
            print(f"  {repo.name}: origin/main으로 당김(+{behind})")
        else:
            problems.append(f"push 안 한 커밋 {ahead}개")
    if problems:
        sys.exit(f"{repo.name}: " + ", ".join(problems) + " — push된 main에서만 배포한다")
    print(f"  {repo.name}: main {head}")
    return head


def local_manifest() -> dict[str, str]:
    out = {}
    for f in BUNDLE.rglob("*"):
        if f.is_file() and "__pycache__" not in f.parts:
            out[unicodedata.normalize("NFC", "problems/" + f.relative_to(BUNDLE).as_posix())] = hashlib.sha256(f.read_bytes()).hexdigest()
    for f in list(SERVER.glob("*.js")) + list(SERVER.glob("*.html")) + [SERVER / "start.sh"]:
        out[f.name] = hashlib.sha256(f.read_bytes()).hexdigest()
    return out


def remote_manifest() -> dict[str, str]:
    # fly ssh -C는 따옴표를 한 겹만 넘긴다 — 작은따옴표 한 겹 안에 공백 없는 인자만 둔다. __pycache__는 받은 뒤 거른다
    txt = sh(["fly", "ssh", "console", "-a", APP, "-C",
              "sh -c 'cd /app && find problems *.js *.html start.sh -type f -exec sha256sum {} +'"])
    out = {}
    for line in txt.splitlines():
        m = re.match(r"^([0-9a-f]{64})\s+(.+)$", line.strip())
        if m and "__pycache__" not in m.group(2):
            out[unicodedata.normalize("NFC", m.group(2))] = m.group(1)
    if not out:
        sys.exit("배포본 파일 목록을 받지 못했다(fly ssh)")
    return out


def compare(loc: dict[str, str], rem: dict[str, str]) -> int:
    """다른 곳을 출력하고, 엄격 차이 개수(파일 목록 차이 포함)를 돌려준다."""
    is_input = lambda p: "/input/" in p
    only_loc = sorted(set(loc) - set(rem))
    only_rem = sorted(set(rem) - set(loc))
    strict = sorted(p for p in set(loc) & set(rem) if loc[p] != rem[p] and not is_input(p))
    loose = Counter(p.split("/")[1] for p in set(loc) & set(rem) if loc[p] != rem[p] and is_input(p))
    folder = lambda p: p.split("/")[1] if p.startswith("problems/") else "(서버 코드)"
    for title, items in (("빌드에만 있음(배포하면 생김)", only_loc), ("배포본에만 있음(배포하면 사라짐)", only_rem),
                         ("내용 다름 — 지문·정답·채점기·서버", strict)):
        print(f"  {title}: {len(items)}")
        for k, n in Counter(folder(p) for p in items).most_common():
            sample = [p for p in items if folder(p) == k][:3]
            print(f"    {k} {n}개  " + " · ".join(Path(s).name for s in sample))
    print(f"  입력 바이트만 다름(생성기 재빌드, 정보): {sum(loose.values())}개 — " +
          (" · ".join(f"{k} {n}" for k, n in loose.most_common(8)) or "없음"))
    return len(only_loc) + len(only_rem) + len(strict)


def check_ports() -> int:
    ports = sorted(set(re.findall(r"^\s*port = (\d+)", (SERVER / "fly.toml").read_text(), re.M)))
    bad = 0
    for url in [f"https://{HOST}/health"] + [f"https://{HOST}:{p}/" for p in ports]:
        try:
            with urllib.request.urlopen(urllib.request.Request(url, headers={"User-Agent": "ship.py"}), timeout=15) as r:
                code = r.status
        except urllib.error.HTTPError as e:
            code = e.code
        except Exception as e:  # noqa: BLE001
            code = f"접속 실패 {type(e).__name__}"
        ok = isinstance(code, int) and code < 500
        bad += not ok
        print(f"  {'OK ' if ok else 'BAD'} {url} → {code}")
    return bad


STATE_FILES = ("arena", "state", "challenge", "solo", "retry-gates")  # /data/<이름>.json — 점수판·런타임 연결·관문


def backup_state() -> str:
    """배포 직전 /data/<이름>.json을 /data/backups/<이름>-<시각>.json으로 복사하고, 다시 읽어 JSON인지 확인한다.
    새 서버가 본 파일을 못 읽으면 이 백업 중 최신 정상본으로 시작한다(store.js). 옛 서버는 덮어쓰기 저장이라
    복사 순간 파일이 0바이트일 수 있어 확인될 때까지 다시 뜬다(12/12)."""
    import json
    ts = time.strftime("%Y%m%dT%H%M%SZ", time.gmtime())
    for name in STATE_FILES:
        dst = f"/data/backups/{name}-{ts}.json"
        for attempt in range(1, 6):
            result = sh(["fly", "ssh", "console", "-a", APP, "-C",
                f"sh -c 'mkdir -p /data/backups && if test -f /data/{name}.json; then "
                f"cp /data/{name}.json {dst} && echo COPIED; else echo ABSENT; fi'"]).strip()
            # 첫 개인 모드 배포에는 아직 개인 점수·인증 파일이 없다. fly는 cat 오류를 stderr에만 보낸다.
            if result == "ABSENT" and name in ("solo", "retry-gates"):
                print(f"  {name}: 개인 기록 생성 전 — 건너뜀")
                break
            if result != "COPIED":
                sys.exit(f"{name} 원본 또는 복사 결과를 확인하지 못했다 — 배포하지 않는다")
            txt = sh(["fly", "ssh", "console", "-a", APP, "-C", f"cat {dst}"])
            try:
                json.loads(txt)
                print(f"  {name}: {dst} ({len(txt.encode())}바이트, JSON 확인)")
                break
            except ValueError:
                print(f"  {name}: 복사본이 JSON이 아님({len(txt.encode())}바이트) — 다시 뜬다({attempt}/5)")
                time.sleep(1)
        else:
            sys.exit(f"{name} 백업을 확인하지 못했다 — 배포하지 않는다")
    return ts


def board_counts() -> dict[int, int]:
    import json
    for _ in range(30):
        try:
            with urllib.request.urlopen(urllib.request.Request(f"https://{HOST}/api/board", headers={"User-Agent": "ship.py"}), timeout=10) as r:
                return {t["no"]: t["solved"] for t in json.load(r)["teams"]}
        except Exception:  # noqa: BLE001 — 재시작 중
            time.sleep(2)
    sys.exit("/api/board를 받지 못했다")


def main() -> int:
    args = set(sys.argv[1:])
    # 빌드 → 대조 → 배포 동안 server/problems/를 혼자 쓴다 — 동시에 돌면 파일이 빠진 묶음이 나간다(12/12 p15)
    import fcntl
    lock = open(SERVER / ".build.lock", "w")
    try:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
    except BlockingIOError:
        sys.exit("다른 ship.py·build-problems.py가 돌고 있다 — 끝난 뒤 다시 돌린다")
    os.environ["JARVISTHON_BUILD_LOCKED"] = "1"
    if "--verify" not in args:
        t = step("두 레포 확인")
        ensure_clean_main(REPO)
        ensure_clean_main(PROBLEMS_REPO)
        done(t)
        t = step("문항 묶음 빌드")
        # 문항 레포 .python-version(3.14.6)이 이 맥에 없을 수 있다 — pyproject는 >=3.14만 요구
        env = os.environ | {"JARVISTHON_BUILD_LOCKED": "1", "UV_PYTHON": os.environ.get("UV_PYTHON", "3.14")}
        r = subprocess.run([sys.executable, str(SERVER / "build-problems.py"), str(PROBLEMS_REPO)], capture_output=True, text=True, env=env)
        if r.returncode:
            sys.exit(f"빌드 실패\n{r.stdout[-800:]}\n{r.stderr[-1500:]}")
        print("  " + r.stdout.strip().splitlines()[-1])
        done(t)
    t = step("배포본과 대조")
    diff = compare(local_manifest(), remote_manifest())
    done(t)
    if "--dry-run" in args:
        return 0
    if "--verify" in args:  # 시크릿만 바꾼 뒤 등 — 대조 + 포트 점검
        t = step("포트 점검")
        bad = check_ports()
        done(t)
        return 0 if diff == 0 and bad == 0 else 1
    if diff == 0:
        print("\n배포본과 같다 — 배포할 것 없음")
        return 0
    t = step("상태 백업(/data/backups) · 팀별 해결 수 스냅샷")
    ts = backup_state()
    before = board_counts()
    print("  " + " · ".join(f"{k}팀 {v}" for k, v in sorted(before.items())))
    done(t)
    t = step("fly deploy")
    r = subprocess.run(["fly", "deploy", "--remote-only", "--ha=false"], cwd=SERVER)
    if r.returncode:
        sys.exit("fly deploy 실패")
    done(t)
    t = step("배포 뒤 재대조")
    diff = compare(local_manifest(), remote_manifest())
    done(t)
    t = step("포트 점검")
    bad = check_ports()
    done(t)
    t = step("점수 대조 — 팀별 해결 수가 배포 전보다 줄면 안 된다")
    after = board_counts()
    lost = {k: (v, after.get(k, 0)) for k, v in before.items() if after.get(k, 0) < v}
    print("  " + " · ".join(f"{k}팀 {before.get(k, 0)}→{v}" for k, v in sorted(after.items())))
    if lost:
        # 되돌릴 때 restart를 쓰면 종료 저장(flush)이 지금 상태로 다시 덮어쓴다 — 복사 뒤 node를 -9로 내려 저장 없이 재시작시킨다
        print(f"  ❌ 줄어든 팀: {lost} — fly logs -a {APP}에서 [store] 줄을 먼저 본다. 되돌리기(배포 직전 백업으로): "
              f"fly ssh console -a {APP} -C \"sh -c 'cp /data/backups/arena-{ts}.json /data/arena.json && pkill -9 -f index.js'\"")
    done(t)
    ok = diff == 0 and bad == 0 and not lost
    print("\n" + ("✅ 배포본 = 빌드, 포트 정상, 점수 유지" if ok else f"❌ 엄격 차이 {diff} · 포트 실패 {bad} · 점수 줄어든 팀 {len(lost)}"))
    return 0 if ok else 1


if __name__ == "__main__":
    sys.exit(main())
