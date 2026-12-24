// 새로 생성한 설명에만 적용한다. 상태, 선택지, 파일 위치, 사용자 입력은 호출부에서 제외한다.
const terms = [
  ['사이드이펙트', '영향 범위'],
  ['금번', '이번'],
  ['익일', '다음 날'],
  ['상기한', '앞서 설명한'],
  ['하기와 같이', '다음과 같이'],
  ['가능한 경우에 한하여', '가능한 경우에만'],
  ['필요 시', '필요할 때'],
  ['완료하였습니다', '완료했습니다'],
  ['확인하였습니다', '확인했습니다'],
  ['반영하였습니다', '반영했습니다'],
  ['수정하였습니다', '수정했습니다'],
  ['검토하였습니다', '검토했습니다'],
  ['테스트하였습니다', '테스트했습니다'],
];

export const writingGuide = [
  '긴 설명은 결과, 근거, 다음 행동으로 나눕니다. 같은 이유를 여러 항목에 반복하지 않습니다.',
  '선택지가 여럿인 결정 하나는 한 질문으로 유지하고, 서로 다른 결정은 별도 질문으로 나눕니다.',
  '읽는 사람이 바로 판단하도록 결과나 필요한 행동을 먼저 씁니다. 한 문장에는 한 가지 내용만 담습니다.',
  '확인한 사실, 추정, 확인하지 못한 범위를 구분합니다. 조건과 예외, 수치와 단위를 생략하지 않습니다.',
  '전문 용어는 처음에 짧게 풀어 씁니다. 코드와 명령은 백틱으로, 화면 문구는 따옴표로 감싸 원문을 보존합니다.',
  '목록 항목에는 번호나 글머리표를 붙이지 않습니다. 질문은 한 번에 하나의 결정만 묻습니다.',
].join('\n');

// 사전에 마침표나 괄호가 들어와도 문자 그대로 비교한다.
const rules = terms.map(([from, to]) => [
  new RegExp('(^|[\\s(])' + from.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '(?=$|[\\s.,!?):])', 'gu'),
  (_, space) => space + to,
]);

const literal = /```[\s\S]*?(?:```|$)|`[^`\n]*`|"[^"\n]*"|'[^'\n]*'|“[^”\n]*”|‘[^’\n]*’|「[^」\n]*」|\[[^\]\n]*\]|(?:https?:\/\/|[A-Za-z]:[\\/]|\/)[^\s]+/gu;

export function readable(text) {
  if (typeof text !== 'string') return '';
  // 업무 파일에서 한 줄은 질문 하나다. 코드와 인용문 내부의 공백은 보존한다.
  const line = text.trim();
  let result = '';
  let offset = 0;
  for (const token of line.matchAll(literal)) {
    result += prose(line.slice(offset, token.index)) + token[0];
    offset = token.index + token[0].length;
  }
  return (result + prose(line.slice(offset))).replace(/[\r\n]+/g, ' ');
}

function prose(text) {
  let value = text.replace(/\s+/g, ' ')
    .replace(/([가-힣]) +([,.?!])/gu, '$1$2')
    .replace(/(습니다|합니다|입니다|했습니다|까요)([.?!])(?=[가-힣])/gu, '$1$2 ')
    .replace(/(^|[\s(])(검토|테스트|확인|수정)[을를] 진행(?=하|했|합니|할 |해[ 요주])/gu, '$1$2');
  for (const [pattern, replacement] of rules) value = value.replace(pattern, replacement);
  return value;
}

export function readableList(items, max) {
  const lines = items.map((item) => readable(item).replace(/^[-*•] +/, ''));
  return [...new Set(lines.filter(Boolean))].slice(0, max);
}

// 문장 경계가 분명한 경우에만 나눈다. 인용문이나 명령 안의 구두점은 건드리지 않는다.
function units(value, boundary) {
  const lines = Array.isArray(value) ? value : [value];
  return lines.flatMap((line) => {
    if (typeof line !== 'string') return [];
    if (/[“‘「"'\x60]|https?:\/\//u.test(line)) return [line];
    return line.split(boundary);
  });
}

export function criteriaBlock(value) {
  const items = readableList(units(value, /\n+|(?<=[다요음함]\.)\s+/u));
  return items.length ? '**완료 기준**\n' + items.map(s => '- ' + s).join('\n') : '';
}

export function decisionQuestions(values, limit) {
  const questions = readableList(units(values, /(?<=[요죠까]\?)\s+(?=[가-힣A-Za-z0-9])/u));
  // 정한 개수보다 많아도 마지막 질문의 뒷부분을 잃지 않는다.
  return questions.length > limit ? readableList(values, limit) : questions;
}

// 구현 결과와 조사 내용은 구분한다. 원인은 확인 전에는 추정으로만 표시한다.
export function reportText(task) {
  const summary = readable(task.summary);
  const fields = { summary };
  const seen = new Set([summary]);
  for (const key of ['condition', 'symptom', 'possibleCause', 'reason', 'carryOver']) {
    const text = readable(task[key]);
    if (!text || seen.has(text)) continue;
    fields[key] = text;
    seen.add(text);
  }
  return fields;
}
