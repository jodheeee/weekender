// 파일 저장소. 업무 한 건이 마크다운 파일 하나다.
// data/inbox/<id>.md  — 쌓여 있는 업무
// data/trash/<id>.md  — 삭제한 업무 (바로 지우지 않고 옮겨 둔다)
// data/done/<id>.md   — 주말 실행이 끝낸 업무
//
// 하위 업무도 같은 형식의 파일이며, 머리말의 parent에 상위 업무 id를 적는다.
//
// 파일 본문은 네 구역으로 나뉜다.
//   (맨 위)   제목. 사람이 쓴 한 줄 메모
//   ## 상세   사람이 쓰는 상세 내용
//   ## 보강   새벽 3시 보강이 쓰는 내용
//   ## 질문   새벽 3시 보강이 남긴 질문과 사람의 답
//
// Claude가 그대로 읽고 쓸 수 있도록 DB 대신 파일을 쓴다.

import { unpackChecks } from './checks.js';
import { mkdir, readdir, readFile, writeFile, rename } from 'node:fs/promises';
import { randomBytes } from 'node:crypto';
import path from 'node:path';

const ID_PATTERN = /^\d{8}-\d{6}-[0-9a-f]{4}$/;
const SECTION_KEYS = { 상세: 'detail', 보강: 'enrichment', 질문: 'questions' };
const SECTION_LINE = /^## (상세|보강|질문)\s*$/;

export class NotFoundError extends Error {}
export class InvalidError extends Error {}

export function createStore(dataDir) {
  const inboxDir = path.join(dataDir, 'inbox');
  const trashDir = path.join(dataDir, 'trash');
  const doneDir = path.join(dataDir, 'done');

  async function init() {
    await mkdir(inboxDir, { recursive: true });
    await mkdir(trashDir, { recursive: true });
    await mkdir(doneDir, { recursive: true });
  }

  function fileOf(id) {
    if (!ID_PATTERN.test(id)) throw new NotFoundError('없는 항목입니다.');
    return path.join(inboxDir, `${id}.md`);
  }

  async function read(id) {
    let raw;
    try {
      raw = await readFile(fileOf(id), 'utf8');
    } catch (err) {
      if (err.code === 'ENOENT') throw new NotFoundError('없는 항목입니다.');
      throw err;
    }
    return parse(raw);
  }

  async function list() {
    const names = (await readdir(inboxDir)).filter((n) => n.endsWith('.md'));
    const records = await Promise.all(
      names.map(async (n) => parse(await readFile(path.join(inboxDir, n), 'utf8'))),
    );
    // 최근에 쓴 것이 위로
    return records.map(view).sort((a, b) => b.id.localeCompare(a.id));
  }

  // parentId를 주면 그 업무의 하위 업무로 등록한다. 하위 업무는 한 단계까지만 허용한다.
  async function add(text, parentId) {
    const cleaned = cleanTitle(text);
    if (parentId !== undefined && parentId !== null) {
      if (typeof parentId !== 'string') throw new InvalidError('상위 업무 지정이 올바르지 않습니다.');
      const parent = await read(parentId);
      if (parent.meta.parent) throw new InvalidError('하위 업무에는 하위 업무를 달 수 없습니다.');
    }
    const now = new Date();
    const meta = { id: newId(now) };
    if (parentId) meta.parent = parentId;
    meta.created = now.toISOString();
    meta.updated = meta.created;

    const record = { meta, text: cleaned, detail: '', enrichment: '', questions: [] };
    await writeFile(fileOf(meta.id), serialize(record), { encoding: 'utf8', flag: 'wx' });
    return view(record);
  }

  // patch: { text?, detail?, answers?: [{ index, answer }], enrich? }
  // 사람이 고칠 수 있는 것은 제목, 상세, 질문의 답뿐이다. 보강과 질문 자체는 새벽 보강이 쓴다.
  async function update(id, patch) {
    const record = await read(id);
    let changed = false;

    if (patch.text !== undefined) {
      record.text = cleanTitle(patch.text);
      changed = true;
    }
    if (patch.detail !== undefined) {
      record.detail = cleanDetail(patch.detail);
      changed = true;
    }
    if (patch.answers !== undefined) {
      if (!Array.isArray(patch.answers)) throw new InvalidError('답 형식이 올바르지 않습니다.');
      for (const entry of patch.answers) {
        const question = record.questions[entry?.index];
        if (!question) throw new InvalidError('없는 질문입니다.');
        question.answer = cleanAnswer(entry.answer);
      }
      changed = true;
    }
    // 이 업무는 더 보강하지 않아도 된다는 표시. 꺼 두면 새벽 보강이 건너뛴다.
    if (patch.enrich !== undefined) {
      if (typeof patch.enrich !== 'boolean') throw new InvalidError('보강 설정 형식이 올바르지 않습니다.');
      if (patch.enrich) delete record.meta.enrich;
      else record.meta.enrich = 'off';
      changed = true;
    }
    // 작업 디렉토리. 빈 문자열이면 지운다. 목록에 있는 이름인지는 서버(index.js)가 확인한다.
    if (patch.dir !== undefined) {
      if (typeof patch.dir !== 'string' || patch.dir.length > 100 || /[\r\n]/.test(patch.dir)) throw new InvalidError('작업 디렉토리 형식이 올바르지 않습니다.');
      if (patch.dir) record.meta.dir = patch.dir;
      else delete record.meta.dir;
      changed = true;
    }
    if (!changed) throw new InvalidError('바꿀 내용이 없습니다.');

    record.meta.updated = new Date().toISOString();
    await writeFile(fileOf(id), serialize(record), 'utf8');
    return view(record);
  }

  // 새벽 보강의 결과를 적는다. AI가 쓰는 구역(보강, 질문)과 머리말만 건드리고,
  // 사람이 쓴 제목·상세·답은 그대로 둔다. 보강이 도는 동안 사람이 고친 내용을 덮어쓰지 않도록
  // 이 시점의 파일을 다시 읽어서 그 위에 적는다.
  //   result: { enrichment, resolved: [질문 번호], newQuestions: [글], fit, size, inputHash }
  async function applyEnrichment(id, result) {
    const record = await read(id);
    record.enrichment = result.enrichment;
    for (const index of result.resolved) {
      // 답이 달린 질문만 해결로 표시할 수 있다.
      if (record.questions[index]?.answer) record.questions[index].resolved = true;
    }
    for (const text of result.newQuestions) {
      if (!record.questions.some((q) => q.text === text)) {
        record.questions.push({ text, answer: '', resolved: false });
      }
    }
    record.meta.enriched = new Date().toISOString();
    record.meta.fit = result.fit;
    record.meta.size = result.size;
    if (result.checks) record.meta.checks = result.checks;
    record.meta['enrich-input'] = result.inputHash;
    // updated는 사람이 마지막으로 고친 시각이므로 바꾸지 않는다.
    await writeFile(fileOf(id), serialize(record), 'utf8');
    return view(record);
  }

  // 휴지통으로 옮긴다. 하위 업무가 있으면 함께 옮긴다.
  const remove = (id) => moveOut(id, trashDir);

  // 주말 실행이 끝낸 업무를 쌓인 목록에서 뺀다. 하위 업무도 함께 옮긴다.
  const complete = (id) => moveOut(id, doneDir);

  async function moveOut(id, dir) {
    await read(id); // 없으면 여기서 NotFoundError
    const children = (await list()).filter((it) => it.parent === id);
    for (const target of [...children.map((c) => c.id), id]) {
      await rename(fileOf(target), path.join(dir, `${target}.md`));
    }
    return { removed: 1 + children.length };
  }

  return { init, list, add, update, remove, complete, applyEnrichment };
}

// 화면과 API에 내보내는 모양
function view(record) {
  return {
    id: record.meta.id,
    parent: record.meta.parent || undefined,
    created: record.meta.created,
    updated: record.meta.updated,
    enriched: record.meta.enriched || undefined,
    enrich: record.meta.enrich !== 'off',
    enrichInput: record.meta['enrich-input'] || undefined, // 마지막 보강 때의 입력 지문
    dir: record.meta.dir || undefined, // 작업 디렉토리 이름
    fit: record.meta.fit || undefined,
    size: record.meta.size || undefined,
    checks: unpackChecks(record.meta.checks), // 관점별 점검 결과 { code, policy, effects, security }
    text: record.text,
    detail: record.detail,
    enrichment: record.enrichment,
    questions: record.questions,
  };
}

// ── 입력 정리 ──────────────────────────────────────────────

function cleanTitle(text) {
  if (typeof text !== 'string') throw new InvalidError('내용이 필요합니다.');
  const cleaned = text.replace(/\r\n/g, '\n').trim();
  if (!cleaned) throw new InvalidError('내용이 비어 있습니다.');
  if (cleaned.length > 10000) throw new InvalidError('내용이 너무 깁니다 (최대 10,000자).');
  return cleaned;
}

function cleanDetail(text) {
  if (typeof text !== 'string') throw new InvalidError('상세 내용 형식이 올바르지 않습니다.');
  const cleaned = text.replace(/\r\n/g, '\n').trim();
  if (cleaned.length > 50000) throw new InvalidError('상세 내용이 너무 깁니다 (최대 50,000자).');
  return cleaned;
}

// 답은 파일에서 한 줄을 차지하므로 줄바꿈을 공백으로 바꾼다.
function cleanAnswer(text) {
  if (typeof text !== 'string') throw new InvalidError('답 형식이 올바르지 않습니다.');
  const cleaned = text.replace(/\s*\r?\n\s*/g, ' ').trim();
  if (cleaned.length > 2000) throw new InvalidError('답이 너무 깁니다 (최대 2,000자).');
  return cleaned;
}

// 서버 현지 시각 기준 id. 파일 이름만 봐도 언제 쓴 메모인지 알 수 있다.
function newId(date) {
  const p = (n) => String(n).padStart(2, '0');
  const day = `${date.getFullYear()}${p(date.getMonth() + 1)}${p(date.getDate())}`;
  const time = `${p(date.getHours())}${p(date.getMinutes())}${p(date.getSeconds())}`;
  return `${day}-${time}-${randomBytes(2).toString('hex')}`;
}

// ── 파일 형식 ──────────────────────────────────────────────

// 사람이 쓴 글에 구역 제목과 똑같은 줄이 있으면 구역이 갈라지므로, 저장할 때 앞에 \를 붙인다.
const escapeSections = (text) => text.replace(/^(\\*)(## (?:상세|보강|질문)\s*)$/gm, '\\$1$2');
const unescapeSections = (text) => text.replace(/^\\(\\*## (?:상세|보강|질문)\s*)$/gm, '$1');

function serialize(record) {
  const head = Object.entries(record.meta)
    .filter(([, value]) => value !== undefined && value !== '')
    .map(([key, value]) => `${key}: ${value}`)
    .join('\n');

  const parts = [`---\n${head}\n---`, escapeSections(record.text)];
  if (record.detail) parts.push(`## 상세\n\n${escapeSections(record.detail)}`);
  if (record.enrichment) parts.push(`## 보강\n\n${escapeSections(record.enrichment)}`);
  if (record.questions.length) {
    const lines = record.questions.flatMap((q) => [
      `- [${q.resolved ? 'x' : ' '}] ${q.text}`,
      ...(q.answer ? [`  - 답: ${q.answer}`] : []),
    ]);
    parts.push(`## 질문\n\n${lines.join('\n')}`);
  }
  return `${parts.join('\n\n')}\n`;
}

function parse(raw) {
  const match = /^---\n([\s\S]*?)\n---\n?([\s\S]*)$/.exec(raw.replace(/\r\n/g, '\n'));
  if (!match) throw new Error('항목 파일 형식이 올바르지 않습니다.');

  // 모르는 머리말 항목도 버리지 않고 그대로 보존한다 (새벽 보강이 적는 enriched 등).
  const meta = {};
  for (const line of match[1].split('\n')) {
    const i = line.indexOf(':');
    if (i > 0) meta[line.slice(0, i).trim()] = line.slice(i + 1).trim();
  }

  const blocks = { text: [], detail: [], enrichment: [], questions: [] };
  let current = 'text';
  for (const line of match[2].split('\n')) {
    const section = SECTION_LINE.exec(line);
    if (section) current = SECTION_KEYS[section[1]];
    else blocks[current].push(line);
  }
  const join = (key) => unescapeSections(blocks[key].join('\n').trim());

  return {
    meta,
    text: join('text'),
    detail: join('detail'),
    enrichment: join('enrichment'),
    questions: parseQuestions(blocks.questions),
  };
}

function parseQuestions(lines) {
  const questions = [];
  for (const line of lines) {
    const question = /^- \[([ xX])\] (.+)$/.exec(line);
    const answer = /^\s+- 답:\s*(.*)$/.exec(line);
    if (question) {
      questions.push({ text: question[2].trim(), answer: '', resolved: question[1] !== ' ' });
    } else if (answer && questions.length) {
      questions[questions.length - 1].answer = answer[1].trim();
    }
  }
  return questions;
}
