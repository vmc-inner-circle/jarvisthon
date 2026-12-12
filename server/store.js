// 상태 파일(JSON) 저장·읽기 — 점수판이 배포 때 날아가지 않게 한다(12/12 최수민).
// - 쓰기: 임시 파일에 다 쓰고 fsync → rename. 파일이 0바이트·반쪽인 순간이 없다.
//   (예전에는 덮어쓰기라 220KB arena.json이 저장 중 0바이트로 보였고, 그 순간 꺼지면 다음 부팅이 빈 판으로 시작해 점수를 덮어썼다)
// - 읽기: 본 파일을 못 읽으면 /data/backups/<이름>-*.json 중 최신 정상본으로 시작하고 크게 로그를 남긴다.
//   정상본도 없으면 빈 상태로 시작하지 않고 멈춘다(덮어쓰기보다 멈춤이 낫다). 파일이 아예 없을 때만 빈 상태.
import fs from "node:fs";
import path from "node:path";

export function writeJsonAtomic(file, obj, space) {
  const tmp = `${file}.tmp`;
  const fd = fs.openSync(tmp, "w");
  try {
    fs.writeSync(fd, JSON.stringify(obj, null, space));
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
  fs.renameSync(tmp, file);
}

export const backupDir = (file) => path.join(path.dirname(file), "backups");
export const backupBase = (file) => path.basename(file, ".json");

export function readState(file, empty) {
  if (!fs.existsSync(file)) return empty();
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch (e) {
    const size = fs.statSync(file).size;
    console.error(`[store] ⚠️ ${file}을(를) 읽지 못했다(${size}바이트): ${e.message}`);
    const dir = backupDir(file), base = backupBase(file);
    const backups = fs.existsSync(dir)
      ? fs.readdirSync(dir).filter((f) => f.startsWith(`${base}-`) && f.endsWith(".json")).sort().reverse()
      : [];
    for (const f of backups) {
      try {
        const st = JSON.parse(fs.readFileSync(path.join(dir, f), "utf8"));
        console.error(`[store] ⚠️ 백업 ${f}로 시작한다 — 백업 뒤에 생긴 기록은 빠졌을 수 있다(practice.jsonl로 확인)`);
        fs.copyFileSync(file, `${file}.broken-${Date.now()}`);
        return st;
      } catch {}
    }
    throw new Error(`${file}도, 정상 백업도 없다 — 빈 상태로 시작하면 기록을 덮어쓰므로 멈춘다`);
  }
}
