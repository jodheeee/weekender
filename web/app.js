import { renderReport, CHECK_ICON } from './report.js';

const $ = (id) => document.getElementById(id);
const itemsEl = $('items');
const captureText = $('capture-text');

let items = []; // 상위 업무와 하위 업무가 한 목록에 들어 있다. 하위 업무는 parent를 가진다.
let editingId = null;
let addingTo = null; // 하위 업무 입력칸이 열려 있는 상위 업무 id
let freshId = null; // 방금 추가한 항목. 한 번만 내려앉는 움직임을 준다.

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const reducedMotion = () => matchMedia('(prefers-reduced-motion: reduce)').matches;

async function welcome() {
  if (reducedMotion()) return;
  const logo = document.querySelector('.masthead .logo');
  if (!logo) return;
  const clone = logo.cloneNode(true);
  const cover = document.createElement('div');
  cover.className = 'welcome';
  cover.append(clone);
  document.body.append(cover);
  logo.style.visibility = 'hidden';
  try {
    const paths = [...clone.querySelectorAll('path')];
    for (const path of paths) {
      const length = path.getTotalLength();
      path.style.strokeDasharray = String(length);
      path.style.strokeDashoffset = String(length);
    }
    await Promise.all(paths.map((path, index) => path.animate(
      [{ strokeDashoffset: path.style.strokeDashoffset }, { strokeDashoffset: 0 }],
      { duration: index ? 1150 : 500, delay: index ? 400 : 0, fill: 'forwards', easing: 'ease-in-out' },
    ).finished));
    const from = clone.getBoundingClientRect();
    const to = logo.getBoundingClientRect();
    const scale = to.width / from.width;
    const dx = to.left - from.left - (1 - scale) * from.width / 2;
    const dy = to.top - from.top - (1 - scale) * from.height / 2;
    await clone.animate([
      { transform: 'translate(0, 0) scale(1)' },
      { transform: `translate(${dx}px, ${dy}px) scale(${scale})` },
    ], { duration: 650, fill: 'forwards', easing: 'cubic-bezier(.2,.8,.2,1)' }).finished;
  } finally {
    logo.style.visibility = '';
    cover.remove();
  }
  document.querySelectorAll('#app > .panel').forEach((panel, i) => {
    panel.animate([{ opacity: .4, transform: 'translateY(12px) scale(.98)' }, { opacity: 1, transform: 'none' }],
      { duration: 420, delay: i * 90, easing: 'cubic-bezier(.2,1.4,.4,1)' });
  });
}

// 모달 바깥(어두운 배경)을 눌렀는가. 모달 안의 빈 곳을 누른 것은 바깥이 아니다.
// 모달의 여백을 눌러도 e.target이 모달 자신으로 잡히므로, 누른 좌표가 모달 상자 밖인지로 가린다.
function clickedBackdrop(e, dialog) {
  if (e.target !== dialog) return false;
  const box = dialog.getBoundingClientRect();
  return e.clientX < box.left || e.clientX > box.right || e.clientY < box.top || e.clientY > box.bottom;
}

// ── 서버 통신 ──────────────────────────────────────────────

async function api(method, url, body) {
  const headers = body ? { 'Content-Type': 'application/json' } : {};
  const res = await fetch(url, { method, headers, body: body && JSON.stringify(body) });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    // 쓰는 도중에 로그인이 풀렸으면 로그인 화면으로 돌아간다.
    if (res.status === 401 && !url.startsWith('/api/auth/')) showAuth();
    const err = new Error(data.error || '요청에 실패했습니다.');
    err.status = res.status;
    throw err;
  }
  return data;
}

async function run(action) {
  try {
    showNotice('');
    await action();
  } catch (err) {
    showNotice(err.message);
  }
}

function showNotice(message) {
  $('notice').textContent = message;
  $('notice').hidden = !message;
}

// ── 화면 ──────────────────────────────────────────────────

function render() {
  if (location.hash === '#briefing' && briefing) loadBriefing().catch(() => {});
  const ids = new Set(items.map((it) => it.id));
  // 상위 업무가 사라진 하위 업무는 잃어버리지 않도록 상위 업무처럼 보여 준다.
  const tops = items.filter((it) => !it.parent || !ids.has(it.parent));
  itemsEl.replaceChildren(...tops.map(topRow));
  $('empty').hidden = items.length > 0;
}

// 상위 업무 한 건: 본문, 하위 업무 목록, 하위 업무 입력칸
function topRow(item) {
  const li = document.createElement('li');
  markRow(li, item);
  if (item.id === editingId) li.classList.add('editing');

  const isTop = !item.parent;
  li.append(...(item.id === editingId ? editParts(item) : viewParts(item, isTop)));

  // 하위 업무는 적은 순서대로 (오래된 것이 위)
  const children = items.filter((it) => it.parent === item.id).sort((a, b) => a.id.localeCompare(b.id));
  if (children.length || addingTo === item.id) {
    const list = document.createElement('ul');
    list.className = 'children';
    list.append(...children.map(childRow));
    if (addingTo === item.id) list.append(childForm(item));
    li.append(list);
  }
  return li;
}

function childRow(item) {
  const li = document.createElement('li');
  li.className = item.id === editingId ? 'child editing' : 'child';
  markRow(li, item);
  li.append(...(item.id === editingId ? editParts(item) : viewParts(item, false)));
  return li;
}

function markRow(li, item) {
  li.dataset.id = item.id;
  if (item.id === freshId) {
    li.classList.add('enter');
    freshId = null;
  }
}

function viewParts(item, canHaveChildren) {
  // 제목을 누르면 상세 화면이 열린다.
  const text = document.createElement('button');
  text.type = 'button';
  text.className = 'item-text';
  text.textContent = item.text;
  text.addEventListener('click', () => openDetail(item));

  // 날짜는 짧게만 보여 주고, 정확한 시각은 마우스를 올리면 나온다.
  // 하위 업무에서는 날짜를 숨기므로 제목에 올렸을 때 볼 수 있게 한다.
  text.title = formatFull(item.created);

  const foot = document.createElement('div');
  foot.className = 'item-foot';
  const meta = document.createElement('span');
  meta.className = 'item-meta';
  const time = document.createElement('time');
  time.dateTime = item.created;
  time.textContent = formatShort(item.created);
  time.title = formatFull(item.created);
  meta.append(time);
  const mark = markOf(item);
  if (mark) meta.append(mark);
  foot.append(meta);

  if (canHaveChildren) {
    foot.append(
      button('하위 업무', () => {
        addingTo = addingTo === item.id ? null : item.id;
        editingId = null;
        render();
        itemsEl.querySelector('.child-form input')?.focus();
      }),
    );
  }
  foot.append(
    button('수정', () => {
      editingId = item.id;
      addingTo = null;
      render();
      itemsEl.querySelector('textarea')?.focus();
    }),
    button('삭제', () => run(() => remove(item)), 'danger'),
  );

  return [text, foot];
}

// 제목 옆의 작은 표시: 답을 기다리는 질문이 있으면 그 수, 없으면 상세 내용이 있다는 표시.
function markOf(item) {
  const waiting = item.questions.filter((q) => !q.resolved && !q.answer).length;
  const mark = document.createElement('span');
  if (waiting) {
    mark.className = 'mark mark-question';
    mark.textContent = `질문 ${waiting}`;
  } else if (item.detail || item.enrichment) {
    mark.className = 'mark';
    mark.textContent = '상세';
  } else {
    return null;
  }
  return mark;
}

function editParts(item) {
  const area = document.createElement('textarea');
  area.value = item.text;
  area.rows = Math.min(10, item.text.split('\n').length + 1);
  area.setAttribute('aria-label', '업무 내용 수정');

  const save = () => run(() => update(item, area.value));
  const cancel = () => {
    editingId = null;
    render();
  };
  area.addEventListener('keydown', (e) => {
    if (e.isComposing) return;
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      save();
    } else if (e.key === 'Escape') {
      cancel();
    }
  });

  const foot = document.createElement('div');
  foot.className = 'item-foot';
  const spacer = document.createElement('span');
  spacer.className = 'item-meta';
  foot.append(spacer, button('취소', cancel), button('저장', save, 'primary'));

  return [area, foot];
}

// 하위 업무 입력칸. Enter로 추가하고 계속 이어서 적을 수 있다. Esc로 닫는다.
function childForm(parent) {
  const li = document.createElement('li');
  li.className = 'child child-form';

  const input = document.createElement('input');
  input.type = 'text';
  input.placeholder = '하위 업무를 적고 Enter';
  input.setAttribute('aria-label', '하위 업무');
  input.maxLength = 10000;

  input.addEventListener('keydown', (e) => {
    if (e.isComposing) return;
    if (e.key === 'Enter') {
      e.preventDefault();
      // Enter를 연달아 눌러도 두 번 등록되지 않게 입력칸을 먼저 비운다.
      const text = input.value;
      input.value = '';
      run(async () => {
        try {
          await addChild(parent, text);
        } catch (err) {
          input.value = text;
          throw err;
        }
      });
    } else if (e.key === 'Escape') {
      addingTo = null;
      render();
    }
  });

  // 아무것도 적지 않은 채 다른 곳을 누르면 닫는다. 적던 글이 있으면 잃지 않게 그대로 둔다.
  input.addEventListener('blur', () => {
    setTimeout(() => {
      if (!input.isConnected || addingTo !== parent.id || input.value.trim() || document.activeElement === input) return;
      addingTo = null;
      render();
    }, 120);
  });

  li.append(input);
  return li;
}

function button(label, onClick, className) {
  const el = document.createElement('button');
  el.type = 'button';
  el.textContent = label;
  if (className) el.className = className;
  el.addEventListener('click', onClick);
  return el;
}

// 오늘이면 시각만, 어제면 "어제", 그 밖에는 날짜만. 해가 다르면 연도를 붙인다.
function formatShort(iso) {
  const date = new Date(iso);
  const now = new Date();
  const startOfDay = (d) => new Date(d.getFullYear(), d.getMonth(), d.getDate());
  const daysAgo = Math.round((startOfDay(now) - startOfDay(date)) / 86_400_000);

  if (daysAgo === 0) return date.toLocaleTimeString('ko-KR', { hour: 'numeric', minute: '2-digit' });
  if (daysAgo === 1) return '어제';
  if (date.getFullYear() === now.getFullYear()) {
    return date.toLocaleDateString('ko-KR', { month: 'long', day: 'numeric' });
  }
  return date.toLocaleDateString('ko-KR', { year: 'numeric', month: 'long', day: 'numeric' });
}

function formatFull(iso) {
  return new Date(iso).toLocaleString('ko-KR', {
    year: 'numeric',
    month: 'long',
    day: 'numeric',
    weekday: 'short',
    hour: 'numeric',
    minute: '2-digit',
  });
}

// ── 동작 ──────────────────────────────────────────────────

async function load() {
  // 최근에 쓴 것이 위로 오도록 서버가 정렬해서 준다.
  items = (await api('GET', '/api/inbox')).items;
  render();
}

async function add() {
  const text = captureText.value.trim();
  if (!text) return;
  // 저장을 기다리는 동안 다음 메모를 바로 칠 수 있도록 입력창을 먼저 비운다.
  // 저장이 끝난 뒤에 비우면 그 사이에 친 글자가 사라진다.
  captureText.value = '';
  // 버튼으로 추가했어도 바로 다음 메모를 칠 수 있게 포커스를 입력창에 둔다.
  captureText.focus();
  syncSendButton();
  try {
    const { item } = await api('POST', '/api/inbox', { text });
    items.unshift(item);
    freshId = item.id;
    render();
  } catch (err) {
    // 실패하면 적은 내용을 되돌려 놓는다. 그 사이 새로 친 내용이 있으면 뒤에 붙인다.
    captureText.value = [text, captureText.value].filter(Boolean).join('\n');
    syncSendButton();
    throw err;
  }
}

async function addChild(parent, rawText) {
  const text = rawText.trim();
  if (!text) return;
  const { item } = await api('POST', '/api/inbox', { text, parent: parent.id });
  items.push(item);
  freshId = item.id;
  render(); // 입력칸은 열어 둔 채로 다시 그린다.
  itemsEl.querySelector('.child-form input')?.focus();
}

async function update(item, text) {
  if (!text.trim()) throw new Error('내용이 비어 있습니다.');
  const { item: saved } = await api('PUT', `/api/inbox/${item.id}`, { text });
  items = items.map((it) => (it.id === saved.id ? saved : it));
  editingId = null;
  render();
}

// ── 업무 상세 ──────────────────────────────────────────────
// 제목, 상세 내용, 질문의 답, 보강 여부를 고친다. 닫을 때 바뀐 것만 저장한다.

const detailDialog = $('detail-dialog');
let detailItem = null;
let workspaces = []; // 서버에 등록된 작업 디렉토리 [{ name, path, fixed }]
let defaultDir = null; // 기본 작업 디렉토리의 이름
const NO_DIR = '-'; // 기본값이 있어도 저장소 없이 처리한다는 표시

function openDetail(item) {
  detailItem = item;
  $('detail-title').value = item.text;
  $('detail-body').value = item.detail;
  $('detail-meta').textContent = item.enriched
    ? `${formatFull(item.created)}에 적음 · ${formatShort(item.enriched)} 보강됨`
    : `${formatFull(item.created)}에 적음`;

  // 작업 디렉토리는 상위 업무에서 고른다. 하위 업무는 상위 업무의 것을 따른다.
  $('detail-dir-field').hidden = Boolean(item.parent) || workspaces.length === 0;
  // 비워 두면 기본값을 따른다. 기본값이 있을 때는 '없음'을 따로 고를 수 있다.
  $('detail-dir').replaceChildren(
    new Option(defaultDir ? `기본값 (${defaultDir})` : '없음 (문서·조사 업무)', ''),
    ...(defaultDir || item.dir === NO_DIR ? [new Option('없음 (문서·조사 업무)', NO_DIR)] : []),
    ...workspaces.map((w) => new Option(w.name, w.name)),
    // 서버 목록에서 빠진 디렉토리가 적혀 있으면 그대로 보여 준다.
    ...(item.dir && item.dir !== NO_DIR && !workspaces.some((w) => w.name === item.dir) ? [new Option(`${item.dir} (등록되지 않음)`, item.dir)] : []),
  );
  $('detail-dir').value = item.dir || '';

  $('detail-enrich').checked = item.enrich;
  $('detail-enrich-off').classList.toggle('shown', !item.enrich);

  const enrichment = $('detail-enrichment');
  if (item.enrichment) enrichment.replaceChildren(...renderEnrichment(item.enrichment));
  else enrichment.textContent = '아직 보강된 내용이 없습니다. 새벽 1시에 여기에 채워집니다.';
  enrichment.classList.toggle('hint', !item.enrichment);

  const list = $('detail-questions');
  list.replaceChildren(...item.questions.map(questionRow));
  if (!item.questions.length) {
    const none = document.createElement('li');
    none.className = 'hint';
    none.textContent = '남겨진 질문이 없습니다.';
    list.append(none);
  }

  detailDialog.showModal();
  // 제목보다 상세 내용을 적으러 들어오는 경우가 많으므로 상세 입력칸에 포커스를 둔다.
  $('detail-body').focus();
}

// 보강 글의 **굵게** 표시만 살려서 보여 준다. 나머지는 글자 그대로 둔다.
// 보강 글을 항목별로 나눠 보여 준다. 글은 "**항목** 내용" 문단들로 되어 있다 (server/enrich.js).
//   목표·완료 기준: 문장 / 관련 위치: 한 줄에 하나씩 / 주말 적합도·예상 규모: 값과 이유
//   점검: 관점마다 결과와 확인한 것 / 지켜야 할 것: 목록
// 이 모양이 아닌 글(예전에 보강된 것)은 그대로 보여 준다.
function renderEnrichment(text) {
  const make = (tag, className, content) => {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (content !== undefined) node.textContent = content;
    return node;
  };
  const sections = text.split(/\n\n+/).map((block) => /^\*\*(.+?)\*\*\s*([\s\S]*)$/.exec(block.trim()));
  if (!sections.length || sections.some((m) => !m)) return withBold(text);

  const list = make('dl', 'enrich');
  for (const [, label, body] of sections) {
    // 관련 위치는 화면에 보여 주지 않는다. 저장된 글에는 남아 있어 작업 지시서에는 그대로 실린다.
    if (label === '관련 위치') continue;
    const value = make('dd');
    const bullets = body.split('\n').map((l) => l.trim()).filter(Boolean).map((l) => l.replace(/^- /, ''));

    if (label === '점검') {
      const table = make('div', 'enrich-checks');
      for (const line of bullets) {
        const m = /^(.+?): (해당 없음|해당|확인 못 함)(?: — (.*))?$/.exec(line);
        if (!m) {
          table.append(make('span', 'enrich-check-note', line));
          continue;
        }
        const state = m[2] === '해당' ? 'applies' : m[2] === '해당 없음' ? 'none' : 'unknown';
        table.append(make('span', 'enrich-check-name', m[1]), make('span', `enrich-check-state is-${state}`, m[2]), make('span', 'enrich-check-note', m[3] || ''));
      }
      value.append(table);
    } else if (label === '지켜야 할 것' || label === '완료 기준') {
      const ul = make('ul', 'enrich-list');
      for (const line of bullets) ul.append(make('li', '', line));
      value.append(ul);
    } else if (label === '관련 위치') {
      const ul = make('ul', 'enrich-paths');
      for (const part of body.split(/,\s+/).filter(Boolean)) ul.append(make('li', '', part));
      value.append(ul);
    } else if (label === '주말 적합도' || label === '예상 규모') {
      const [head, ...rest] = body.split(' — ');
      value.append(make('span', 'enrich-value', head));
      if (rest.length) value.append(make('span', 'enrich-reason', rest.join(' — ')));
    } else {
      value.textContent = body;
    }
    list.append(make('dt', '', label), value);
  }
  return [list];
}

function withBold(text) {
  return text.split(/\*\*(.+?)\*\*/g).map((part, i) => {
    if (i % 2 === 0) return document.createTextNode(part);
    const strong = document.createElement('strong');
    strong.textContent = part;
    return strong;
  });
}

function questionRow(question, index) {
  const li = document.createElement('li');
  li.className = question.resolved ? 'question resolved' : 'question';

  const text = document.createElement('p');
  text.textContent = question.text;
  if (question.resolved) {
    const done = document.createElement('span');
    done.className = 'mark';
    done.textContent = '해결';
    text.append(' ', done);
  }

  const input = document.createElement('input');
  input.type = 'text';
  input.value = question.answer;
  input.placeholder = '답을 적어 주세요';
  input.maxLength = 2000;
  input.dataset.index = index;
  input.setAttribute('aria-label', `답: ${question.text}`);

  li.append(text, input);
  return li;
}

$('detail-enrich').addEventListener('change', (e) => {
  $('detail-enrich-off').classList.toggle('shown', !e.target.checked);
});

$('detail-done').addEventListener('click', () => detailDialog.close());

// 바깥(어두운 배경)을 누르면 닫는다.
detailDialog.addEventListener('click', (e) => {
  if (clickedBackdrop(e, detailDialog)) detailDialog.close();
});

detailDialog.addEventListener('close', () => {
  const item = detailItem;
  detailItem = null;
  if (!item) return;

  const patch = {};
  const title = $('detail-title').value.trim();
  if (title && title !== item.text) patch.text = title; // 제목을 비우면 원래 제목을 유지한다.
  const detail = $('detail-body').value.trim();
  if (detail !== item.detail) patch.detail = detail;
  if ($('detail-enrich').checked !== item.enrich) patch.enrich = $('detail-enrich').checked;
  if (!$('detail-dir-field').hidden && $('detail-dir').value !== (item.dir || '')) patch.dir = $('detail-dir').value;

  const answers = [...$('detail-questions').querySelectorAll('input')]
    .map((input) => ({ index: Number(input.dataset.index), answer: input.value.trim() }))
    .filter((entry) => entry.answer !== item.questions[entry.index].answer);
  if (answers.length) patch.answers = answers;

  if (!Object.keys(patch).length) return;
  run(async () => {
    const { item: saved } = await api('PUT', `/api/inbox/${item.id}`, patch);
    items = items.map((it) => (it.id === saved.id ? saved : it));
    render();
  });
});

// ── AI 연동 (Claude, GPT) ──────────────────────────────────
// 서버가 내 계정으로 AI를 부를 수 있는 상태인지 보여 주고, 토큰이나 키로 연결한다.
// 두 연동은 화면과 동작이 같아서 한 틀로 만든다. 화면 요소의 id는 `claude-…`, `gpt-…`로 짝을 이룬다.

// 상태 표시. 글자 대신 선으로 그린 아이콘을 쓴다.
const ICON = (paths) => `<svg viewBox="0 0 16 16" width="12" height="12" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${paths}</svg>`;
const CHECK_MARK = {
  ok: CHECK_ICON,
  warn: ICON('<path d="M8 4v5"/><path d="M8 11.9v.1"/>'),
  bad: ICON('<path d="M4.5 4.5l7 7M11.5 4.5l-7 7"/>'),
  idle: ICON('<path d="M8 8v.01"/>'),
};

function createLink({ key, name, cli, testSeconds, secretFails }) {
  const part = (suffix) => $(`${key}-${suffix}`);
  const dialog = part('dialog');
  let status = null;
  let testing = false;

  async function load() {
    status = (await api('GET', `/api/${key}`))[key];
    render();
  }

  // 세 가지 확인 항목: CLI 설치, 계정 연결, 실제 호출
  function checks(s) {
    const cliCheck = s.installed
      ? { state: 'ok', detail: `설치됨 · ${s.version || '버전 알 수 없음'}` }
      : { state: 'bad', detail: `${cli}를 찾을 수 없습니다. 먼저 설치해야 합니다.` };

    // 토큰이나 키가 저장돼 있으면 CLI는 그것이 틀렸어도 "로그인됨"이라고 답한다.
    // 그래서 저장해서 연결한 경우에는 실제 호출 시험을 통과해야만 확인된 것으로 본다.
    let account;
    if (s.tokenStored) {
      if (s.lastTest?.ok) account = { state: 'ok', detail: `${s.tokenKind} 확인됨` };
      else if (s.lastTest) account = { state: 'bad', detail: secretFails };
      else account = { state: 'warn', detail: `${s.tokenKind} 저장됨 · 맞는 값인지는 아래 호출 시험으로 확인됩니다.` };
    } else if (s.loggedIn) {
      const parts = [s.subscription ? `${s.subscription} 구독` : s.authMethod, s.account].filter(Boolean);
      account = { state: 'ok', detail: ['로그인됨', ...parts].join(' · ') };
    } else {
      account = { state: 'bad', detail: '연결된 계정이 없습니다. 아래에서 연결하세요.' };
    }

    let call;
    if (testing) call = { state: 'idle', detail: `${name}를 불러 보는 중입니다. 최대 ${testSeconds}초 걸립니다.` };
    else if (!s.lastTest) call = { state: 'idle', detail: '아직 시험하지 않았습니다.' };
    else {
      const when = new Date(s.lastTest.at).toLocaleTimeString('ko-KR', { hour: 'numeric', minute: '2-digit' });
      call = { state: s.lastTest.ok ? 'ok' : 'bad', detail: `${s.lastTest.message} (${when}, ${s.lastTest.seconds}초)` };
    }

    return [
      { title: cli, ...cliCheck },
      { title: '계정 연결', ...account },
      { title: '실제 호출', ...call, action: true },
    ];
  }

  function render() {
    const s = status;

    // 연동 버튼의 점: 실제 호출까지 통과하면 초록, 연결은 됐지만 시험 전이면 노랑, 그 밖에는 빨강
    const connected = s.installed && (s.loggedIn || s.tokenStored);
    const state = !connected || s.lastTest?.ok === false ? 'bad' : s.lastTest?.ok ? 'ok' : 'warn';
    const stateText = { ok: '연동됨', warn: '연결됨, 호출 시험 전', bad: '연동되지 않음' }[state];
    part('chip').dataset.state = state;
    part('chip').title = `${name} ${stateText}`;
    part('chip-state').textContent = stateText;

    part('checks').replaceChildren(
      ...checks(s).map((check) => {
        const li = document.createElement('li');
        li.className = 'check';
        li.dataset.state = check.state;

        const mark = document.createElement('span');
        mark.className = 'check-mark';
        mark.setAttribute('aria-hidden', 'true');
        mark.innerHTML = CHECK_MARK[check.state] || CHECK_MARK.idle; // 코드에 적어 둔 그림뿐이다

        const body = document.createElement('div');
        body.className = 'check-body';
        const title = document.createElement('p');
        title.className = 'check-title';
        title.textContent = check.title;
        const detail = document.createElement('p');
        detail.className = 'check-detail';
        detail.textContent = check.detail;
        body.append(title, detail);

        li.append(mark, body);
        if (check.action) {
          const testButton = button(testing ? '시험 중…' : '시험하기', () => run(test));
          testButton.disabled = testing || !s.installed;
          li.append(testButton);
        }
        return li;
      }),
    );

    part('connect-title').textContent = s.tokenStored ? '바꿔 연결하기' : '연결하기';
    part('unlink').hidden = !s.tokenStored;
  }

  // 연동 화면 안에서 일어난 오류는 그 화면 안에 보여 준다.
  async function run(action) {
    const notice = part('notice');
    notice.hidden = true;
    try {
      await action();
    } catch (err) {
      notice.textContent = err.message;
      notice.hidden = false;
    }
  }

  async function test() {
    testing = true;
    render();
    try {
      status = (await api('POST', `/api/${key}/test`))[key];
    } finally {
      testing = false;
      render();
    }
  }

  part('chip').addEventListener('click', () => {
    dialog.showModal();
    run(load); // 열 때마다 최신 상태로
  });

  part('token-form').addEventListener('submit', (e) => {
    e.preventDefault();
    const input = part('token');
    const token = input.value;
    input.value = ''; // 토큰이나 키를 화면에 남겨 두지 않는다.
    run(async () => {
      status = (await api('POST', `/api/${key}/token`, { token }))[key];
      render();
    });
  });

  part('unlink').addEventListener('click', () =>
    run(async () => {
      status = (await api('DELETE', `/api/${key}/token`))[key];
      render();
    }),
  );

  part('close').addEventListener('click', () => dialog.close());
  dialog.addEventListener('click', (e) => {
    if (clickedBackdrop(e, dialog)) dialog.close();
  });

  return { load, run };
}

const claudeLink = createLink({
  key: 'claude',
  name: 'Claude',
  cli: 'Claude CLI',
  testSeconds: 90,
  secretFails: '저장한 토큰이 통하지 않습니다. 토큰을 다시 만들어 바꿔 주세요.',
});

const gptLink = createLink({
  key: 'gpt',
  name: 'GPT',
  cli: 'Codex CLI',
  testSeconds: 120,
  secretFails: '저장한 API 키가 통하지 않습니다. 키를 확인해 바꿔 주세요.',
});


// ── 새벽 보강: 마지막 실행 결과와 "지금 실행" ───────────────

let enrichStatus = null;
let enrichTimer = null;

async function loadEnrich() {
  const wasRunning = enrichStatus?.running;
  enrichStatus = (await api('GET', '/api/enrich')).enrich;
  renderEnrich();
  clearTimeout(enrichTimer);
  if (enrichStatus.running) {
    // 도는 동안에는 2초마다 진행 상황을 다시 읽는다.
    enrichTimer = setTimeout(() => loadEnrich().catch(() => {}), 2000);
  } else if (wasRunning) {
    await load(); // 끝났으면 보강된 내용을 목록에 반영한다.
  }
}

function renderEnrich() {
  const s = enrichStatus;
  const runButton = $('enrich-run');
  runButton.disabled = s.running;
  runButton.textContent = s.running ? '실행 중…' : '지금 실행';

  const by = `${MODEL_NAME[s.model]}가 보강합니다.`;
  const schedule = s.hour === null ? '자동 실행은 꺼져 있습니다.' : `매일 ${String(s.hour).padStart(2, '0')}:00에 실행됩니다.`;
  const list = $('enrich-items');

  if (s.running) {
    $('enrich-summary').textContent = s.total
      ? `${s.total}건 중 ${s.done + 1}번째를 보강하는 중입니다: ${s.current || ''}`
      : '보강할 업무를 확인하는 중입니다.';
    list.replaceChildren();
    return;
  }

  const last = s.lastRun;
  if (!last) {
    $('enrich-summary').textContent = `아직 실행한 적이 없습니다. ${schedule} ${by}`;
    list.replaceChildren();
    return;
  }

  const ok = last.items.filter((it) => it.ok).length;
  const failed = last.items.length - ok;
  let outcome;
  if (last.error) outcome = last.error;
  else if (last.skipped) outcome = `실행하지 않았습니다. ${last.skipped}`;
  else if (!last.items.length) outcome = '바뀐 업무가 없어 보강할 것이 없었습니다.';
  else outcome = `${ok}건 보강${failed ? `, ${failed}건 실패` : ''}.`;
  if (last.stopped) outcome += ` ${last.stopped}`;
  if (last.leftOver > 0) outcome += ` ${last.leftOver}건은 다음 실행으로 넘어갔습니다.`;
  $('enrich-summary').textContent = `마지막 실행 ${formatFull(last.finishedAt)} · ${outcome} ${schedule} ${by}`;

  list.replaceChildren(
    ...last.items.map((it) => {
      const li = document.createElement('li');
      li.dataset.state = it.ok ? 'ok' : 'bad';
      const dot = document.createElement('span');
      dot.className = 'state-dot';
      dot.setAttribute('aria-hidden', 'true');
      const title = document.createElement('span');
      title.className = 'enrich-title';
      title.textContent = it.title;
      const note = document.createElement('span');
      note.className = 'enrich-note';
      note.textContent = `${it.ok ? '' : '실패: '}${it.message}`;
      li.append(dot, title, note);
      return li;
    }),
  );
}

$('enrich-run').addEventListener('click', () =>
  modelsRun(async () => {
    await api('POST', '/api/enrich/run');
    await loadEnrich();
  }),
);

// ── 모델 설정: 주 모델(필수)과 보조 모델(선택) ──────────────

const MODEL_NAME = { claude: 'Claude', gpt: 'GPT' };
const modelsDialog = $('models-dialog');
let models = null;

async function loadModels() {
  models = (await api('GET', '/api/models')).models;
  renderModels();
}

// 일마다 맡을 AI(제공자)와 세부 모델을 고른다. 리뷰만 비워 둘 수 있다.
const ROLES = [
  ['enrich', '보강', '새벽에 코드를 읽고 근거와 질문을 찾습니다.'],
  ['briefing', '브리핑', '금요일에 주말 후보와 순서를 제안합니다.'],
  ['work', '구현', '주말에 실제 작업을 합니다.'],
  ['review', '리뷰', '구현 결과를 검토합니다. 구현과 다른 모델이어야 합니다.'],
];
const roleNotes = {}; // 역할별 호출 시험 결과 문구

function renderModels() {
  const rows = ROLES.map(([key, name, hint]) => {
    const role = models.roles[key];
    const row = document.createElement('div');
    row.className = 'model-role';

    const label = document.createElement('label');
    label.htmlFor = `role-${key}-provider`;
    label.textContent = name;

    const provider = document.createElement('select');
    provider.id = `role-${key}-provider`;
    if (key === 'review') provider.append(new Option('없음', ''));
    for (const [value, text] of Object.entries(MODEL_NAME)) provider.append(new Option(text, value));
    provider.value = role.provider || '';

    const model = document.createElement('input');
    model.type = 'text';
    model.id = `role-${key}-model`;
    model.placeholder = '기본 모델';
    model.setAttribute('aria-label', `${name} 모델 이름`);
    model.autocomplete = 'off';
    model.spellcheck = false;
    model.maxLength = 80;
    model.value = role.model;
    model.disabled = !role.provider;
    // 자주 쓰는 이름을 드롭다운으로 제안한다. 목록에 없는 이름도 직접 적을 수 있다.
    const combo = suggestBox(model, `--role-${key}`, MODEL_SUGGESTIONS[role.provider] || [],
      (value) => changeRole(key, { provider: role.provider, model: value }));

    const test = document.createElement('button');
    test.type = 'button';
    test.className = 'role-test';
    test.textContent = '시험';
    test.disabled = !role.provider;

    const note = document.createElement('p');
    note.className = 'hint';
    note.textContent = roleNotes[key] || hint;

    provider.addEventListener('change', () => changeRole(key, { provider: provider.value || null, model: '' }));
    model.addEventListener('change', () => { if (!combo.picked()) changeRole(key, { provider: role.provider, model: model.value.trim() }); });
    model.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && !e.defaultPrevented) model.blur();
    });
    test.addEventListener('click', () => testRole(key, name, { provider: role.provider, model: model.value.trim() }, [provider, model, test], note));

    row.append(label, provider, combo.element, test, note);
    return row;
  });
  $('model-roles').replaceChildren(...rows);
}

// 세부 모델 칸에서 제안할 이름. 비워 두면 각 CLI의 기본 모델을 쓴다.
const MODEL_SUGGESTIONS = {
  claude: ['opus', 'sonnet', 'haiku'],
  gpt: ['gpt-6-sol', 'gpt-6-luna', 'gpt-6-astra'],
};

// 입력 칸 아래에 제안 목록을 띄운다. 다른 드롭다운과 같은 모양이고, 목록에 없는 값도 그대로 적을 수 있다.
// 목록은 모달에 잘리지 않도록 맨 위 층(popover)에 띄우고, 입력 칸에 붙여 놓는다.
function suggestBox(input, anchor, options, onPick) {
  const element = document.createElement('div');
  element.className = 'combo';
  const list = document.createElement('div');
  list.className = 'combo-list';
  list.setAttribute('popover', 'manual');
  list.setAttribute('role', 'listbox');
  input.style.anchorName = anchor;
  list.style.positionAnchor = anchor;
  input.setAttribute('role', 'combobox');
  input.setAttribute('aria-autocomplete', 'list');
  element.append(input, list);

  let active = -1;
  let picked = false;
  const shown = () => list.matches(':popover-open');
  const close = () => { if (shown()) list.hidePopover(); active = -1; };
  const pick = (value) => {
    picked = true;
    input.value = value;
    close();
    input.blur();
    onPick(value);
  };
  const render = () => {
    const typed = input.value.trim().toLowerCase();
    // 적은 글자가 들어 있는 이름만 남긴다. 이미 목록의 이름을 그대로 적었으면 전부 보여 준다.
    const exact = options.some((o) => o.toLowerCase() === typed);
    const items = !typed || exact ? options : options.filter((o) => o.toLowerCase().includes(typed));
    if (!items.length || input.disabled) return close();
    active = Math.min(active, items.length - 1);
    list.replaceChildren(...items.map((value, i) => {
      const option = document.createElement('div');
      option.className = 'combo-option';
      option.setAttribute('role', 'option');
      option.textContent = value;
      if (value.toLowerCase() === typed) option.setAttribute('aria-selected', 'true');
      if (i === active) option.classList.add('active');
      // mousedown에서 고른다. click까지 기다리면 입력 칸이 먼저 포커스를 잃어 목록이 닫힌다.
      option.addEventListener('mousedown', (e) => { e.preventDefault(); pick(value); });
      return option;
    }));
    if (!shown()) list.showPopover();
  };

  input.addEventListener('focus', () => { picked = false; active = -1; render(); });
  input.addEventListener('input', () => { active = -1; render(); });
  input.addEventListener('blur', close);
  input.addEventListener('keydown', (e) => {
    if (!shown()) {
      if (e.key === 'ArrowDown') { e.preventDefault(); render(); }
      return;
    }
    const count = list.children.length;
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      active = e.key === 'ArrowDown' ? (active + 1) % count : (active - 1 + count) % count;
      render();
    } else if (e.key === 'Enter' && active >= 0) {
      e.preventDefault();
      pick(list.children[active].textContent);
    } else if (e.key === 'Escape') {
      // 목록만 닫는다. 모달까지 닫히지 않게 한다.
      e.preventDefault();
      e.stopPropagation();
      close();
    }
  });

  return { element, picked: () => picked };
}

// 모델 화면 안에서 일어난 오류는 그 화면 안에 보여 준다.
async function modelsRun(action) {
  const notice = $('models-notice');
  notice.hidden = true;
  try {
    await action();
  } catch (err) {
    notice.textContent = err.message;
    notice.hidden = false;
  }
}

async function callTest(role) {
  const { test } = await api('POST', '/api/models/test', role);
  return test;
}

// 시험 버튼: 지금 적힌 값으로 실제 호출이 되는지 본다.
function testRole(key, name, role, controls, note) {
  return modelsRun(async () => {
    for (const c of controls) c.disabled = true;
    note.textContent = '호출해 보는 중입니다…';
    try {
      const test = await callTest(role);
      roleNotes[key] = test.ok ? `호출 확인 · ${test.seconds}초` : `호출 실패 · ${test.message || ''}`;
    } finally {
      renderModels();
    }
  });
}

// 바꾸면 바로 저장한다. 세부 모델 이름을 적었으면 먼저 호출해 보고, 되는 것만 저장한다.
function changeRole(key, role) {
  const name = ROLES.find((r) => r[0] === key)[1];
  return modelsRun(async () => {
    delete roleNotes[key];
    try {
      if (role.provider && role.model) {
        for (const c of $('model-roles').querySelectorAll('select, input, button')) c.disabled = true;
        const test = await callTest(role);
        if (!test.ok) throw new Error(`${name}: "${role.model}" 모델을 부르지 못해 저장하지 않았습니다. ${test.message || ''}`);
        roleNotes[key] = `호출 확인 · ${test.seconds}초`;
      }
      models = (await api('PUT', '/api/models', { roles: { ...models.roles, [key]: role } })).models;
    } finally {
      renderModels(); // 저장에 실패하면 고르기 전 값으로 되돌린다.
    }
    await loadEnrich(); // 보강을 맡는 모델이 바뀌었을 수 있다.
  });
}

$('models-chip').addEventListener('click', () => {
  modelsDialog.showModal();
  modelsRun(async () => {
    await loadModels();
    await loadEnrich();
  });
});

$('models-close').addEventListener('click', () => modelsDialog.close());
modelsDialog.addEventListener('click', (e) => {
  if (clickedBackdrop(e, modelsDialog)) modelsDialog.close();
});

// ── 알림 메일: 켜고 끄기, 시험 메일 ──

// ── 절전 방지 ──
const powerDialog = $('power-dialog');

function renderPower(awake) {
  $('power-on').checked = awake.on;
  $('power-on').disabled = !awake.supported;
  // 잘 되고 있을 때는 아무것도 적지 않는다.
  const text = !awake.supported ? '이 컴퓨터에서는 절전 방지를 쓸 수 없습니다.' : '';
  $('power-state').textContent = text;
  $('power-state').hidden = !text;
}

$('power-chip').addEventListener('click', async () => {
  powerDialog.showModal();
  try { renderPower((await api('GET', '/api/awake')).awake); } catch (err) { toast(err.message); }
});
$('power-on').addEventListener('change', async (e) => {
  try { renderPower((await api('PUT', '/api/awake', { on: e.target.checked })).awake); } catch (err) { toast(err.message); }
});
$('power-close').addEventListener('click', () => powerDialog.close());
powerDialog.addEventListener('click', (e) => {
  if (clickedBackdrop(e, powerDialog)) powerDialog.close();
});

const mailDialog = $('mail-dialog');

function renderMail(mail) {
  $('mail-enrich').checked = mail.on.enrich;
  $('mail-briefing').checked = mail.on.briefing;
  $('mail-report').checked = mail.on.report;
  $('mail-test').disabled = !mail.configured || (mail.single && !mail.to);
  // 설치형: 로그인이 없으므로 받을 주소를 여기에 적는다.
  $('mail-to-field').hidden = !mail.single;
  if (mail.single) {
    $('mail-lead').textContent = '보강과 주말 작업 결과를 예약 시각에 아래 주소로 알립니다.';
    if (document.activeElement !== $('mail-to')) $('mail-to').value = mail.to || '';
  }
  const parts = [];
  // 메일 서버와 계정은 서버의 환경 변수로 정한다. 화면에는 어디로 보내는지만 보여 준다.
  if (!mail.configured) parts.push(`${mail.problem} 서버의 환경 변수로 설정합니다.`);

  if (mail.last) {
    const when = new Date(mail.last.at).toLocaleString('ko-KR', { month: 'numeric', day: 'numeric', hour: 'numeric', minute: '2-digit' });
    // 잘 보내지고 있을 때는 아무것도 적지 않는다. 설정이 없거나 실패했을 때만 알린다.
    if (!mail.last.ok) parts.push(`마지막 발송 실패 ${when} · ${mail.last.message}`);
  }
  $('mail-state').textContent = parts.join(' ');
  $('mail-state').hidden = !parts.length;
}

async function mailRun(action) {
  const notice = $('mail-notice');
  notice.hidden = true;
  try {
    renderMail((await action()).mail);
  } catch (err) {
    notice.textContent = err.message;
    notice.hidden = false;
  }
}

$('mail-chip').addEventListener('click', () => {
  mailDialog.showModal();
  mailRun(() => api('GET', '/api/mail'));
});
for (const key of ['briefing', 'report', 'enrich']) {
  $(`mail-${key}`).addEventListener('change', (e) => mailRun(() => api('PUT', '/api/mail', { [key]: e.target.checked })));
}
$('mail-test').addEventListener('click', async () => {
  $('mail-test').disabled = true;
  $('mail-test').textContent = '보내는 중…';
  await mailRun(() => api('POST', '/api/mail/test'));
  $('mail-test').textContent = '시험 메일 보내기';
  if ($('mail-notice').hidden) toast('시험 메일을 보냈습니다.');
  if (!$('mail-notice').hidden) $('mail-test').disabled = false;
});
$('mail-to').addEventListener('change', async (e) => {
  await mailRun(() => api('PUT', '/api/mail', { to: e.target.value }));
  if ($('mail-notice').hidden && e.target.value.trim()) toast('알림 받을 주소를 저장했습니다.');
});
$('mail-to').addEventListener('keydown', (e) => {
  if (e.key === 'Enter') { e.preventDefault(); e.target.blur(); }
});
$('mail-close').addEventListener('click', () => mailDialog.close());
mailDialog.addEventListener('click', (e) => {
  if (clickedBackdrop(e, mailDialog)) mailDialog.close();
});

// ── 작업 디렉토리 설정: 등록, 삭제, 기본값 ──

const dirsDialog = $('dirs-dialog');

function applyWorkspaces(result) {
  workspaces = result.workspaces;
  if ('canPick' in result) {
    $('dirs-pick').hidden = true;
    $('dirs-pick-gap').hidden = true;
    $('dirs-add').hidden = !result.canPick;
  }
  defaultDir = result.defaultDir;
  renderDirs();
}

function renderDirs() {
  $('dirs-default').replaceChildren(
    new Option('없음 (문서·조사 업무로 처리)', ''),
    ...workspaces.map((w) => new Option(w.name, w.name)),
  );
  $('dirs-default').value = defaultDir || '';
  $('dirs-default').disabled = workspaces.length === 0;

  $('dirs-list').replaceChildren(
    ...workspaces.map((w) => {
      const li = document.createElement('li');
      const text = document.createElement('div');
      const name = document.createElement('strong');
      name.textContent = w.name;
      const where = document.createElement('span');
      where.className = 'dirs-path';
      where.textContent = w.path;
      where.title = w.path;
      text.append(name, where);
      li.append(text);
      if (w.fixed) {
        const mark = document.createElement('span');
        mark.className = 'mark';
        mark.textContent = '서버 설정';
        mark.title = '서버의 WEEKENDER_REPOS로 등록되어 화면에서 지울 수 없습니다';
        li.append(mark);
      } else {
        // 삭제: 평소에는 옅은 ×, 올렸을 때만 붉게.
        const del = button('', () => dirsRun(() => api('DELETE', `/api/workspaces/${encodeURIComponent(w.name)}`)), 'dirs-remove');
        del.setAttribute('aria-label', `${w.name} 삭제`);
        del.title = '삭제';
        del.innerHTML = '<svg viewBox="0 0 16 16" width="12" height="12" aria-hidden="true"><path d="M4 4l8 8M12 4l-8 8" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/></svg>';
        li.append(del);
      }
      return li;
    }),
  );
}

// 바꾼 결과를 화면에 반영한다. 실패하면 토스트로 알린다.
async function dirsRun(action) {
  try {
    applyWorkspaces(await action());
    return true;
  } catch (err) {
    toast(err.message);
    return false;
  }
}

$('dirs-chip').addEventListener('click', () => {
  dirsDialog.showModal();
  dirsRun(() => api('GET', '/api/workspaces'));
});
$('dirs-default').addEventListener('change', (e) => {
  dirsRun(() => api('PUT', '/api/workspaces/default', { name: e.target.value || null }));
});
async function addDir() {
  const input = $('dirs-path');
  if (!input.value.trim()) return input.focus();
  if (await dirsRun(() => api('POST', '/api/workspaces', { path: input.value }))) input.value = '';
  $('dirs-add').disabled = false;
}
$('dirs-add').addEventListener('click', async () => {
  $('dirs-add').disabled = true;
  await dirsRun(() => api('POST', '/api/workspaces/pick'));
  $('dirs-add').disabled = false;
});
$('dirs-form').addEventListener('submit', (e) => {
  e.preventDefault();
  addDir();
});
// 폴더 선택 창을 이 PC에 띄워 고른다. 창이 떠 있는 동안 기다린다.
$('dirs-pick').addEventListener('click', async () => {
  $('dirs-pick').disabled = true;
  await dirsRun(() => api('POST', '/api/workspaces/pick'));
  $('dirs-pick').disabled = false;
});
$('dirs-close').addEventListener('click', () => dirsDialog.close());
dirsDialog.addEventListener('click', (e) => {
  if (clickedBackdrop(e, dirsDialog)) dirsDialog.close();
});
// 기본값이 바뀌면 브리핑에 보이는 디렉토리도 달라진다.
dirsDialog.addEventListener('close', () => {
  if (location.hash === '#briefing') loadBriefing().catch(() => {});
});

// ── 설정 톱니바퀴: 누르면 아래로 모델·Claude·GPT가 펼쳐진다 ──

const linksToggle = $('links-toggle');
const linksMenu = $('links-menu');

function setLinksOpen(open) {
  linksToggle.setAttribute('aria-expanded', String(open));
  linksMenu.classList.toggle('open', open);
  linksMenu.inert = !open; // 접혀 있을 때는 누르거나 Tab으로 들어갈 수 없다.
}

linksToggle.addEventListener('click', () => setLinksOpen(!linksMenu.classList.contains('open')));

// 항목을 골라 화면이 열리면 접는다.
linksMenu.addEventListener('click', (e) => {
  if (e.target.closest('button')) setLinksOpen(false);
});

// 바깥을 누르거나 Esc를 누르면 접는다.
document.addEventListener('click', (e) => {
  if (!e.target.closest('.links-anchor')) setLinksOpen(false);
});
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && linksMenu.classList.contains('open')) {
    setLinksOpen(false);
    linksToggle.focus();
  }
});

// ── 금요 브리핑 ────────────────────────────────────────────
// 이번 주말에 처리할 업무를 고르고 확정한다. 토요일 09:00까지 고칠 수 있다.

let briefing = null;
let picked = new Set(); // 화면에서 고른 업무 id
let pickedDirty = false; // 고른 것을 아직 확정하지 않았는지
let briefingTimer = null;

const BRIEFING_STATUS = {
  ready: ['준비됨', 'mark mark-ready'],
  'needs-answer': ['질문 남음', 'mark mark-question'],
  unenriched: ['보강 전', 'mark'],
  unfit: ['부적합', 'mark mark-unfit'],
};
const SIZE_NAME = { small: '작음', medium: '보통', large: '큼' };

async function loadBriefing() {
  const [b, r] = await Promise.all([api('GET', '/api/briefing'), api('GET', '/api/run')]);
  briefing = b.briefing;
  const wasRunning = weekendRun?.running;
  weekendRun = r.run;
  // 실행을 시작한 계획은 마감된 것으로 다룬다. (토요일 전에 손으로 시작한 경우)
  if (weekendRun.state !== 'none' && weekendRun.saturday === briefing.saturday) briefing.locked = true;
  // 실행이 막 끝났으면 끝난 업무가 빠진 목록을 다시 읽는다.
  if (wasRunning && !weekendRun.running) load().catch(() => {});
  // 고르던 중이 아니면 서버에 저장된 선택을 따른다. 그사이 지워진 업무는 뺀다.
  const known = new Set(briefing.items.map((it) => it.id));
  if (!pickedDirty) picked = new Set(briefing.selected);
  else picked = new Set([...picked].filter((id) => known.has(id)));
  renderBriefing();
  clearTimeout(briefingTimer);
  // 만드는 동안에는 2초마다 다시 읽는다.
  if (briefing.generating || weekendRun.running) briefingTimer = setTimeout(() => loadBriefing().catch(() => {}), 2000);
}

// ── 주말 실행 ──

let weekendRun = null;
const RUN_STATUS = {
  pending: ['대기', 'mark'],
  running: ['실행 중', 'mark mark-sample'],
  done: ['완료', 'mark mark-ready'],
  partial: ['부분 완료', 'mark mark-sample'],
  failed: ['실패', 'mark mark-unfit'],
};

function renderRun() {
  const r = weekendRun;
  const sameWeek = r.saturday === briefing.saturday;
  const box = $('run-box');
  box.hidden = !(r.running || (sameWeek && (r.confirmed || r.state !== 'none')));
  if (box.hidden) return;

  const finished = r.items.filter((it) => ['done', 'partial', 'failed'].includes(it.status)).length;
  let message;
  let action = null;
  if (r.state === 'running') {
    message = `${MODEL_NAME[r.model] || ''}가 ${r.items.length}건 중 ${Math.min(finished + 1, r.items.length)}번째 업무를 하고 있습니다.${r.reviewer ? ` ${MODEL_NAME[r.reviewer]}가 리뷰합니다.` : ''}`;
    action = ['중단', '/api/run/stop'];
  } else if (r.state === 'finished') {
    message = `끝났습니다.${r.note ? ` ${r.note}` : ''} 결과는 Report에서 봅니다.`;
  } else if (r.state === 'stopped' || r.state === 'interrupted') {
    message = r.note || '서버가 꺼져 실행이 끊겼습니다.';
    action = ['이어서 실행', '/api/run/start'];
  } else {
    message = r.hour === null ? '자동 실행이 꺼져 있습니다.' : `토요일 ${String(r.hour).padStart(2, '0')}:00에 시작합니다. 한 번에 한 건씩 처리합니다.`;
    action = ['지금 실행', '/api/run/start'];
  }
  $('run-state').textContent = message;

  const act = $('run-action');
  act.hidden = !action;
  if (action) {
    act.textContent = action[0];
    act.onclick = () => run(async () => {
      await api('POST', action[1]);
      await loadBriefing();
    });
  }

  $('run-items').replaceChildren(
    ...r.items.map((it) => {
      const li = document.createElement('li');
      const [label, className] = RUN_STATUS[it.status] || RUN_STATUS.pending;
      const mark = document.createElement('span');
      mark.className = className;
      mark.textContent = label;
      const name = document.createElement('span');
      name.className = 'run-title';
      name.textContent = it.title;
      li.append(mark, name);
      if (it.summary && it.status !== 'pending') {
        const note = document.createElement('span');
        note.className = 'run-note';
        note.textContent = it.summary;
        li.append(note);
      }
      return li;
    }),
  );
}

function weekendTitle(b) {
  const [, month, day] = b.saturday.split('-').map(Number);
  return `${month}월 ${day}일 (토) 주말 계획`;
}

function renderBriefing() {
  const b = briefing;
  const el = (tag, className, text) => {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text) node.textContent = text;
    return node;
  };

  // 머리말: 어느 주말인지, 지금 상태, 요약
  const title = el('p', 'report-period', weekendTitle(b));
  const state = b.locked ? ['마감', 'mark'] : b.confirmedAt ? ['확정됨', 'mark mark-ready'] : null;
  if (state) title.append(' ', el('span', state[1], state[0]));

  const head = [title];
  if (b.summary) head.push(el('p', 'report-summary', b.summary));

  let origin;
  if (b.generating) origin = '브리핑을 만드는 중입니다…';
  else if (!b.generatedAt) {
    origin = b.hour === null ? '아직 만들지 않았습니다.' : `금요일 ${String(b.hour).padStart(2, '0')}:00에 자동으로 만들어집니다.`;
  } else {
    const who = b.by === 'rules' ? '규칙으로' : `${MODEL_NAME[b.by]}가`;
    origin = `${formatFull(b.generatedAt)}에 ${who} 만들었습니다.${b.aiNote ? ` ${b.aiNote}` : ''}`;
  }
  const originLine = el('p', 'hint briefing-origin', origin);
  if (!b.locked) {
    const make = button(b.generating ? '만드는 중…' : b.generatedAt ? '다시 만들기' : '브리핑 만들기', () =>
      run(async () => {
        await api('POST', '/api/briefing/generate');
        pickedDirty = false; // 새 제안의 선택을 따른다.
        await loadBriefing();
      }),
    );
    make.disabled = b.generating;
    originLine.append(' ', make);
  }
  head.push(originLine);
  $('briefing-head').replaceChildren(...head);

  // 목록
  $('briefing-items').replaceChildren(
    ...b.items.map((it) => {
      const li = el('li', 'pick');
      const box = document.createElement('input');
      box.type = 'checkbox';
      box.id = `pick-${it.id}`;
      box.checked = picked.has(it.id);
      box.disabled = b.locked;
      box.setAttribute('aria-label', `${it.title} 주말에 처리`);
      box.addEventListener('change', () => {
        if (box.checked) picked.add(it.id);
        else picked.delete(it.id);
        pickedDirty = true;
        renderBriefingFoot();
      });

      const body = el('div', 'pick-body');
      const line = el('div', 'pick-line');
      // 제목을 누르면 상세가 열려 그 자리에서 질문에 답할 수 있다.
      const name = el('button', 'item-text', it.title);
      name.type = 'button';
      name.addEventListener('click', () => {
        const item = items.find((x) => x.id === it.id);
        if (item) openDetail(item);
      });
      const [label, className] = BRIEFING_STATUS[it.status];
      line.append(name, el('span', className, it.status === 'needs-answer' && it.waiting ? `질문 ${it.waiting}` : label));
      if (it.size) line.append(el('span', 'pick-size', SIZE_NAME[it.size]));

      const extras = [it.reason || it.note];
      if (it.steps) extras.push(`하위 ${it.steps}개`);
      if (it.dir) extras.push(it.dir);
      body.append(line, el('p', 'pick-note', extras.join(' · ')));

      li.append(box, body);
      return li;
    }),
  );
  $('briefing-empty').hidden = b.items.length > 0;
  renderBriefingFoot();
  renderRun();

  // 브리핑이 만들어졌는데 아직 확정하지 않았으면 탭에 점을 찍는다.
  $('nav-briefing').classList.toggle('has-dot', Boolean(b.generatedAt) && !b.confirmedAt && !b.locked);
}

function renderBriefingFoot() {
  const b = briefing;
  const foot = $('briefing-foot');
  foot.hidden = b.items.length === 0;
  const same = picked.size === b.selected.length && b.selected.every((id) => picked.has(id));
  const deadline = new Date(b.deadline);
  const until = `${deadline.getMonth() + 1}월 ${deadline.getDate()}일 (토) 09:00`;

  let message;
  const started = weekendRun && weekendRun.state !== 'none' && weekendRun.saturday === b.saturday;
  if (started) message = '실행을 시작해 이번 주말 계획은 더 바꿀 수 없습니다.';
  else if (b.locked) message = b.confirmedAt ? `${b.selected.length}건으로 마감됐습니다.` : '확정하지 않아 이번 주말 작업은 돌지 않습니다.';
  else if (b.confirmedAt && same) message = `${picked.size}건 확정됨 · ${until}까지 고칠 수 있습니다.`;
  else if (b.confirmedAt) message = `${picked.size}건 선택 · 변경 미확정`;
  else message = `${picked.size}건 선택 · 확정해야 실행됩니다.`;
  $('briefing-count').textContent = message;

  const confirm = $('briefing-confirm');
  const cancel = $('briefing-cancel');
  confirm.hidden = b.locked || (b.confirmedAt && same);
  confirm.textContent = b.confirmedAt ? '변경 확정' : `${picked.size}건 확정`;
  confirm.disabled = picked.size === 0;
  cancel.hidden = b.locked || !b.confirmedAt;
}

$('briefing-confirm').addEventListener('click', () =>
  run(async () => {
    // 화면에 보이는 순서가 주말에 처리하는 순서다.
    const selected = briefing.items.filter((it) => picked.has(it.id)).map((it) => it.id);
    briefing = (await api('POST', '/api/briefing/confirm', { selected })).briefing;
    pickedDirty = false;
    picked = new Set(briefing.selected);
    renderBriefing();
  }),
);

$('briefing-cancel').addEventListener('click', () =>
  run(async () => {
    briefing = (await api('POST', '/api/briefing/unconfirm')).briefing;
    pickedDirty = false;
    picked = new Set(briefing.selected);
    renderBriefing();
  }),
);

// ── 화면 전환: Inbox / 보고서 ──────────────────────────────

let reports = null; // 최근 5주치, 최신이 먼저
let reportsAreSample = false;
let reportIndex = 0;

function showView() {
  const isReport = location.hash === '#report';
  const isBriefing = location.hash === '#briefing';
  $('capture').hidden = isReport; // 브리핑에서도 업무를 추가할 수 있다.
  $('inbox-panel').hidden = isReport || isBriefing;
  $('briefing-head').hidden = !isBriefing;
  $('briefing-panel').hidden = !isBriefing;
  $('nav-briefing').toggleAttribute('aria-current', isBriefing);
  if (isBriefing) run(loadBriefing);
  $('report-head').hidden = !isReport;
  $('report-view').hidden = !isReport;
  $('report-rail').hidden = !isReport || !reports || reports.length < 2;
  $('nav-inbox').toggleAttribute('aria-current', !isReport && !isBriefing);
  $('nav-report').toggleAttribute('aria-current', isReport);
  if (isReport && !reports) run(loadReports);
}

async function loadReports() {
  const answer = await api('GET', '/api/reports');
  reports = answer.reports;
  reportsAreSample = false;
  if (!reports.length) {
    // 아직 주말 작업을 돌린 적이 없으면 양식을 볼 수 있게 예시 보고서를 보여 준다.
    reports = await (await fetch('/sample-reports.json')).json();
    reportsAreSample = true;
  }
  // 이번 주말의 보고서가 아직 없으면 그 자리를 맨 앞에 미리 둔다. 기간과 만들어질 때만 보여 준다.
  const next = answer.upcoming;
  if (next && !answer.reports.some((r) => r.id === next.due)) {
    reports = [{ pending: true, period: { start: next.start, end: next.end }, due: next.due, hour: next.hour }, ...reports];
  }
  reportIndex = 0;
  renderRail();
  showReport();
  showView();
}

// 확인이 필요한 내용에 답한다. 고른 답은 Work에 업무로 등록된다.
async function answerReview(index, option) {
  const at = reportIndex;
  try {
    const { report } = await api('POST', `/api/reports/${reports[at].id}/answers`, { index, option });
    reports[at] = report;
    toast('Work에 등록했습니다.');
    await load(); // Work 목록에 새 업무가 보이게 한다.
  } catch (err) {
    toast(err.message);
  }
  if (reportIndex === at) showReport();
}

function showReport() {
  const { head, body } = renderReport(reports[reportIndex], reportsAreSample && !reports[reportIndex].pending, { onAnswer: answerReview });
  $('report-head').replaceChildren(...head);
  $('report-view').replaceChildren(...body);
  for (const bead of $('report-rail').querySelectorAll('button')) {
    bead.toggleAttribute('aria-current', Number(bead.dataset.index) === reportIndex);
  }
}

// 오른쪽의 세로 구슬 줄. 구슬 하나가 한 주의 보고서이고, 맨 위가 가장 최근이다.
// 다른 주의 보고서로 넘어간다. 바뀐 내용이 살짝 떠오르며 나타난다.
function goToReport(index) {
  if (index === reportIndex || index < 0 || index >= reports.length) return;
  reportIndex = index;
  showReport();
  for (const target of [$('report-head'), $('report-view')]) {
    target.classList.remove('swap');
    void target.offsetWidth; // 움직임을 처음부터 다시 시작
    target.classList.add('swap');
  }
  scrollTo({ top: 0, behavior: reducedMotion() ? 'auto' : 'smooth' });
}

// 끝에서 더 스크롤하면 넘어간다: 맨 아래에서 더 내리면 지난 보고서, 맨 위에서 더 올리면 최근 보고서.
// 끝에 닿자마자 넘어가지 않게, 끝에 멈춘 뒤 한동안 더 민 만큼만 센다. 미는 동안 내용이 살짝 따라 움직인다.
const PULL_LIMIT = 200; // 이만큼 더 밀면 넘어간다 (휠 두 칸)
let pull = 0;
let pullTimer = null;
let pullLockedUntil = 0;
let lastScrollAt = 0;
addEventListener('scroll', () => { lastScrollAt = Date.now(); }, { passive: true });

function resetPull() {
  pull = 0;
  clearTimeout(pullTimer);
  const view = $('report-view');
  view.style.transform = '';
  view.style.opacity = '';
}

function pullBy(delta) {
  if (!delta || location.hash !== '#report' || !reports || reports.length < 2) return;
  if (Date.now() < pullLockedUntil || Date.now() - lastScrollAt < 180 || document.querySelector('dialog[open]')) return;
  const direction = delta > 0 ? 1 : -1; // 1: 아래로(지난 보고서), -1: 위로(최근 보고서)
  const atEdge = direction > 0
    ? innerHeight + scrollY >= document.documentElement.scrollHeight - 2
    : scrollY <= 0;
  const target = reportIndex + direction;
  if (!atEdge || target < 0 || target >= reports.length) return resetPull();
  if (pull && Math.sign(pull) !== direction) pull = 0;
  pull += delta;
  const progress = Math.min(1, Math.abs(pull) / PULL_LIMIT);
  if (!reducedMotion()) {
    const view = $('report-view');
    view.style.transform = `translateY(${-direction * progress * 22}px)`;
    view.style.opacity = String(1 - progress * 0.45);
  }
  clearTimeout(pullTimer);
  pullTimer = setTimeout(resetPull, 320); // 밀다 말면 제자리로
  if (progress >= 1) {
    resetPull();
    pullLockedUntil = Date.now() + 900; // 남은 관성으로 한 번 더 넘어가지 않게
    goToReport(target);
  }
}

addEventListener('wheel', (e) => pullBy(e.deltaY), { passive: true });
let touchY = null;
addEventListener('touchstart', (e) => { touchY = e.touches[0].clientY; }, { passive: true });
addEventListener('touchmove', (e) => {
  const y = e.touches[0].clientY;
  if (touchY !== null) pullBy((touchY - y) * 1.5);
  touchY = y;
}, { passive: true });

function renderRail() {
  const beads = reports.map((report, index) => {
    const li = document.createElement('li');
    const bead = document.createElement('button');
    bead.type = 'button';
    bead.className = 'bead';
    bead.dataset.index = index;
    bead.style.setProperty('--i', index);

    const label = weekLabel(report);
    bead.setAttribute('aria-label', `${label} 보고서`);
    const tip = document.createElement('span');
    tip.className = 'bead-tip';
    tip.textContent = label;
    bead.append(tip);

    bead.addEventListener('click', () => goToReport(index));

    li.append(bead);
    return li;
  });
  $('report-rail-list').replaceChildren(...beads);
}

// 주말 작업을 건너뛴 주가 있을 수 있으므로 "몇 주 전"이 아니라 날짜로 적는다.
function weekLabel(report) {
  const [, month, day] = report.period.start.split('-').map(Number);
  return `${month}월 ${day}일 주말`;
}

addEventListener('hashchange', showView);

async function remove(item) {
  await api('DELETE', `/api/inbox/${item.id}`);
  // 옅어지며 빠지는 움직임이 끝난 뒤 목록에서 뺀다.
  const li = itemsEl.querySelector(`[data-id="${item.id}"]`);
  if (li && !reducedMotion()) {
    li.classList.add('leave');
    await sleep(200);
  }
  // 상위 업무를 지우면 서버가 하위 업무도 함께 휴지통으로 옮긴다.
  items = items.filter((it) => it.id !== item.id && it.parent !== item.id);
  if (addingTo === item.id) addingTo = null;
  render();
}

// 전송 버튼은 적은 내용이 있을 때만 켜진다.
function syncSendButton() {
  $('capture-send').disabled = !captureText.value.trim();
}

captureText.addEventListener('input', syncSendButton);

$('capture').addEventListener('submit', (e) => {
  e.preventDefault();
  run(add);
});

captureText.addEventListener('keydown', (e) => {
  // 한글 조합 중의 Enter는 글자 확정이므로 무시한다.
  if (e.isComposing) return;
  if (e.key === 'Enter' && !e.shiftKey) {
    e.preventDefault();
    run(add);
  }
});

// ── 토스트: 잠깐 떴다 사라지는 안내 ────────────────────────

let toastTimer = null;

function toast(message) {
  const el = $('toast');
  el.textContent = message;
  el.classList.add('shown');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('shown'), 3200);
}

// ── 로그인 · 회원가입 ──────────────────────────────────────
// 로그인하기 전에는 로그인 화면만 보인다. 회사 이메일이 임직원 목록에 있는지는 서버가 확인한다.

let authMode = 'login'; // 'login' | 'signup'

function setAuthMode(mode) {
  authMode = mode;
  const signup = mode === 'signup';
  $('auth-tab-login').setAttribute('aria-selected', String(!signup));
  $('auth-tab-signup').setAttribute('aria-selected', String(signup));
  $('auth-confirm-field').hidden = !signup;
  $('auth-hint').hidden = !signup;
  $('auth-remember').closest('label').hidden = signup; // 자동 로그인은 로그인할 때만 고른다
  $('auth-password').autocomplete = signup ? 'new-password' : 'current-password';
  $('auth-submit').textContent = signup ? '가입하기' : '로그인';
}

function showAuth() {
  for (const dialog of document.querySelectorAll('dialog[open]')) dialog.close();
  $('app').hidden = true;
  $('links').hidden = true;
  $('report-rail').hidden = true;
  $('auth-view').hidden = false;
  setAuthMode('login');
  $('auth-email').focus();
}

$('auth-remember').checked = localStorage.getItem('weekender-remember') === '1';
$('auth-tab-login').addEventListener('click', () => setAuthMode('login'));
$('auth-tab-signup').addEventListener('click', () => setAuthMode('signup'));

$('auth-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const fail = toast;
  const email = $('auth-email').value.trim();
  const password = $('auth-password').value;
  if (!email || !password) return fail('이메일과 비밀번호를 입력해 주세요.');
  if (authMode === 'signup' && password !== $('auth-confirm').value) return fail('비밀번호 확인이 일치하지 않습니다.');

  $('auth-submit').disabled = true;
  try {
    const remember = authMode === 'login' && $('auth-remember').checked;
    if (authMode === 'login') localStorage.setItem('weekender-remember', remember ? '1' : '0'); // 다음에도 같은 선택으로 시작한다
    await api('POST', `/api/auth/${authMode}`, { email, password, remember });
    location.reload(); // 로그인된 상태로 처음부터 다시 그린다.
  } catch (err) {
    fail(err.message);
    $('auth-submit').disabled = false;
  }
});

$('logout-chip').addEventListener('click', async () => {
  await api('POST', '/api/auth/logout').catch(() => {});
  location.reload();
});

// ── 시작 ──────────────────────────────────────────────────

async function boot() {
  let user;
  try {
    user = (await api('GET', '/api/auth/me')).user;
  } catch (err) {
    showAuth();
    if (err.status !== 401) toast('서버에 연결하지 못했습니다. 잠시 뒤 새로고침해 주세요.');
    return;
  }

  if (user.local) {
    // 설치형: 로그인이 없다. Logout을 숨기고, "서버"라는 말을 이 PC에 맞게 바꾼다.
    $('logout-chip').hidden = true;
    for (const el of document.querySelectorAll('#claude-dialog .sheet-lead, #claude-dialog .hint, #gpt-dialog .sheet-lead, #gpt-dialog .hint')) {
      el.innerHTML = el.innerHTML.replace('이 서버에서', '이 PC에서').replace('이 서버에만', '이 PC에만').replace('서버에 직접 접속해', '터미널에서');
    }
  } else {
    $('logout-chip').title = user.email;
  }
  $('app').hidden = false;
  $('links').hidden = false;
  welcome().catch(() => {});
  showView();
  run(load);
  // 연동 버튼의 상태 점을 채운다. 실패해도 업무 목록에는 영향을 주지 않는다.
  claudeLink.load().catch(() => {});
  gptLink.load().catch(() => {});
  api('GET', '/api/workspaces').then(applyWorkspaces).catch(() => {});
  // 브리핑 탭의 점(확정을 기다리는 브리핑이 있는지)을 채운다.
  if (location.hash !== '#briefing') loadBriefing().catch(() => {});
}

boot();
