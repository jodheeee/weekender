import { readable } from './readability.js';
// 관점별 점검. 보강, 구현 보고, 리뷰가 같은 관점을 같은 순서로 본다.
//
//   code      기존 소스코드   고칠 위치, 다시 쓸 수 있는 기존 코드, 관련 테스트, 코드 관례
//   policy    정책            사내 규칙에 걸리는가. 근거 문서가 있어야 판단한다
//   effects   사이드이펙트    바꾸는 코드를 쓰는 다른 곳, 공용 모듈, DB 구조, API 약속, 다른 화면
//   security  보안·취약점     인증·권한, 입력 검증, 개인정보, 비밀값, 파일 올리기, 의존성
//
// 결과는 관점마다 셋 중 하나다. "확인 못 함"은 "문제없음"이 아니다.
//   applies 해당함 | none 해당 없음 | unknown 확인 못 함
//
// 정책은 근거 문서가 등록되기 전까지 "확인 못 함"으로 표시한다.

export const ASPECTS = [
  { key: 'code', name: '기존 소스코드', look: '고칠 위치, 다시 쓸 수 있는 기존 함수·패턴, 관련 테스트가 있는지, 그 코드의 관례' },
  { key: 'policy', name: '정책', look: '사내 규칙(코딩, 배포·권한, 개인정보)에 걸리는지' },
  { key: 'effects', name: '영향 범위', look: '바꾸는 코드를 부르는 다른 곳, 공용 모듈, DB 구조, API 약속, 다른 화면에 미치는 영향' },
  { key: 'security', name: '보안·취약점', look: '인증·권한, 입력 검증, 개인정보, 비밀값, 파일 올리기, 의존성' },
];
export const CHECK_STATUS = { applies: '해당', none: '해당 없음', unknown: '확인 못 함' };
const NO_SOURCE = '근거 문서가 아직 등록되지 않았습니다.';

export const CHECKS_SCHEMA = {
  type: 'array',
  description: '관점별 점검. 모든 관점을 적는다',
  items: {
    type: 'object',
    additionalProperties: false,
    required: ['aspect', 'status', 'note', 'rule'],
    properties: {
      aspect: { type: 'string', enum: ASPECTS.map((a) => a.key) },
      status: { type: 'string', enum: Object.keys(CHECK_STATUS) },
      note: { type: 'string', description: '확인한 것 한 문장. 근거(파일 경로)가 있는 것만' },
      rule: { type: 'string', description: '작업할 때 지켜야 할 것 한 문장. 없으면 빈 문자열' },
    },
  },
};


// 무엇이 오든 모든 관점을 정해진 순서로 돌려준다. 빠진 관점은 "확인 못 함"이다.
export function normalizeChecks(list) {
  const given = Array.isArray(list) ? list : [];
  return ASPECTS.map(({ key }) => {
    const found = given.find((c) => c && c.aspect === key);
    let status = found && found.status in CHECK_STATUS ? found.status : 'unknown';
    let note = readable(found?.note);
    const rule = readable(found?.rule);
    if (key === 'policy') {
      // 근거 없이 정책을 판단하지 않는다.
      status = 'unknown';
      note = NO_SOURCE;
    }
    return { aspect: key, status, note, rule };
  });
}

// 업무 파일 머리말에 적는 한 줄. 예: code=applies,policy=unknown,…
export const packChecks = (checks) => checks.map((c) => `${c.aspect}=${c.status}`).join(',');
export function unpackChecks(text) {
  if (!text) return undefined;
  const out = {};
  for (const part of String(text).split(',')) {
    const [key, status] = part.split('=');
    if (ASPECTS.some((a) => a.key === key) && status in CHECK_STATUS) out[key] = status;
  }
  return Object.keys(out).length ? out : undefined;
}

// 보강 글에 넣는 문단.
export function formatChecks(checks) {
  const name = Object.fromEntries(ASPECTS.map((a) => [a.key, a.name]));
  const lines = checks.map((c) => `- ${name[c.aspect]}: ${CHECK_STATUS[c.status]}${c.note ? ` — ${c.note}` : ''}`);
  const rules = checks.filter((c) => c.rule).map((c) => `- ${c.rule}`);
  const parts = [`**점검**\n${lines.join('\n')}`];
  if (rules.length) parts.push(`**지켜야 할 것**\n${rules.join('\n')}`);
  return parts.join('\n\n');
}

// 지시문에 넣는 설명.
export function aspectGuide() {
  return [
    ...ASPECTS.map((a) => `- ${a.key} (${a.name}): ${a.look}`),
    '관점마다 status를 고릅니다: applies(해당함), none(해당 없음이 분명함), unknown(확인하지 못함). 확인하지 못한 것을 none으로 적지 않습니다.',
    '- policy: 사내 정책 문서가 아직 주어지지 않았습니다. unknown으로 둡니다.',
    '- note에는 근거(파일 경로)를 찾은 것만 한 문장으로 적습니다. 추정은 적지 않습니다.',
  ];
}
