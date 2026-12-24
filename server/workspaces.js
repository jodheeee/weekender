// 작업 디렉토리. AI가 읽고(보강) 고쳐도(주말 실행) 되는 저장소의 목록과, 그중 기본으로 쓸 것.
//
// 목록에 오르는 길은 두 가지다.
//   - 서버 관리자가 WEEKENDER_REPOS에 적은 경로 (운영체제의 경로 구분자 ; 또는 : 로 나눈다). 화면에서 지울 수 없다.
//   - 설정 화면에서 등록한 경로. data/workspaces.json에 저장한다.
// 화면에서는 경로의 마지막 폴더 이름으로 보인다.
//
// 업무마다 어느 디렉토리를 쓸지는 업무 파일 머리말의 dir로 정한다.
//   dir 없음   기본 작업 디렉토리를 쓴다. 기본값도 없으면 저장소 없이 처리한다 (문서·조사 업무).
//   dir: -     기본값이 있어도 저장소 없이 처리한다.
//   dir: 이름  그 디렉토리를 쓴다.
// 하위 업무는 상위 업무의 것을 따른다.

import { mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';

export const NO_DIR = '-';

export class WorkspaceError extends Error {}

export async function createWorkspaces(dataDir) {
  const file = path.join(dataDir, 'workspaces.json');
  const fixed = (process.env.WEEKENDER_REPOS || '').split(path.delimiter).map((p) => p.trim()).filter(Boolean);
  let saved = { dirs: [], defaultDir: null };

  try {
    const raw = JSON.parse(await readFile(file, 'utf8'));
    saved = {
      dirs: Array.isArray(raw.dirs) ? raw.dirs.filter((d) => typeof d === 'string' && d) : [],
      defaultDir: typeof raw.defaultDir === 'string' ? raw.defaultDir : null,
    };
  } catch (err) {
    if (err.code !== 'ENOENT') console.error('workspaces.json을 읽지 못해 등록된 작업 디렉토리 없이 시작합니다:', err.message);
  }

  async function save() {
    await mkdir(dataDir, { recursive: true });
    await writeFile(file, `${JSON.stringify(saved, null, 2)}\n`, 'utf8');
  }

  // 이름은 경로의 마지막 폴더 이름. 겹치면 뒤에 -2를 붙여 구분한다.
  function entries() {
    const out = [];
    const same = (a, b) => path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase();
    for (const [dir, isFixed] of [...fixed.map((d) => [d, true]), ...saved.dirs.map((d) => [d, false])]) {
      if (out.some((e) => same(e.path, dir))) continue;
      let name = path.basename(dir) || dir;
      while (out.some((e) => e.name === name) || name === 'output' || name === NO_DIR) name += '-2';
      out.push({ name, path: dir, fixed: isFixed });
    }
    return out;
  }

  const list = () => entries();
  const pathOf = (name) => entries().find((e) => e.name === name)?.path || null;

  // 기본 작업 디렉토리의 이름. 목록에서 빠졌으면 없는 것으로 본다.
  const defaultDir = () => (saved.defaultDir && pathOf(saved.defaultDir) ? saved.defaultDir : null);

  // 그 업무가 실제로 쓸 디렉토리의 이름. 없으면 ''.
  function resolve(item, all) {
    const own = item.dir || (item.parent && all.find((it) => it.id === item.parent)?.dir) || '';
    if (own === NO_DIR) return '';
    return own || defaultDir() || '';
  }

  async function add(rawPath) {
    if (typeof rawPath !== 'string' || !rawPath.trim()) throw new WorkspaceError('디렉토리 경로를 입력해 주세요.');
    const dir = rawPath.trim().replace(/^"(.*)"$/, '$1');
    if (dir.length > 500 || /[\r\n]/.test(dir)) throw new WorkspaceError('경로가 올바르지 않습니다.');
    if (!path.isAbsolute(dir)) throw new WorkspaceError('폴더의 전체 경로를 입력해 주세요.');
    const info = await stat(dir).catch(() => null);
    if (!info?.isDirectory()) throw new WorkspaceError('그 폴더를 찾지 못했습니다.');
    // 주말 실행은 git 브랜치로 작업을 격리하므로 git 저장소여야 한다.
    const isRepo = await stat(path.join(dir, '.git')).catch(() => null);
    if (!isRepo) throw new WorkspaceError('git 저장소가 아닙니다. 주말 작업은 브랜치로 격리하므로 git 저장소만 등록할 수 있습니다.');
    const resolved = path.resolve(dir);
    if (entries().some((e) => path.resolve(e.path).toLowerCase() === resolved.toLowerCase())) throw new WorkspaceError('이미 등록된 디렉토리입니다.');
    saved.dirs.push(resolved);
    await save();
    return entries().find((e) => e.path === resolved);
  }

  async function remove(name) {
    const entry = entries().find((e) => e.name === name);
    if (!entry) throw new WorkspaceError('등록되지 않은 디렉토리입니다.');
    if (entry.fixed) throw new WorkspaceError('서버 설정(WEEKENDER_REPOS)으로 등록된 디렉토리는 화면에서 지울 수 없습니다.');
    saved.dirs = saved.dirs.filter((d) => d !== entry.path);
    if (saved.defaultDir === name) saved.defaultDir = null;
    await save();
  }

  async function setDefault(name) {
    if (name !== null && (typeof name !== 'string' || !pathOf(name))) throw new WorkspaceError('등록되지 않은 디렉토리입니다.');
    saved.defaultDir = name;
    await save();
  }

  return { list, pathOf, defaultDir, resolve, add, remove, setDefault };
}
