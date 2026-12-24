import assert from 'node:assert/strict';
import { readable, readableList, criteriaBlock, decisionQuestions, reportText } from '../server/readability.js';
import { normalizeChecks } from '../server/checks.js';

const examples = [
  ['금번  변경 사항을  검토하였습니다 .', '이번 변경 사항을 검토했습니다.'],
  ['테스트를 진행하였습니다.다만 배포하지 않았습니다.', '테스트했습니다. 다만 배포하지 않았습니다.'],
  ['확인을 진행하지 못했습니다.', '확인하지 못했습니다.'],
  ['검토를 진행 중입니다.', '검토를 진행 중입니다.'],
  ['필요 시\n익일 09:00에 확인할까요 ?', '필요할 때 다음 날 09:00에 확인할까요?'],
];
for (const [input, expected] of examples) {
  assert.equal(readable(input), expected);
  assert.equal(readable(expected), expected);
}
for (const original of [
  '“금번  변경”과 `확인을 진행하였습니다`는 그대로 둡니다.',
  'https://example.org/금번?x=1.23 /src/익일.md C:\\src\\금번.js',
  'v1.2.3 기준 3.5% 미만, -5°C 이상일 때만 적용합니다.',
  '제12조의2 제3항에 따른 예외 여부는 확인하지 못했습니다.',
]) assert.equal(readable(original), original);

assert.deepEqual(readableList(['- 확인하였습니다.', '• 확인했습니다.', '', '추가 확인', '후속 조치'], 2),
  ['확인했습니다.', '추가 확인']);
const note = '대상 업무를 확인했습니다. '.repeat(30) + '단, 운영 환경은 확인하지 못했습니다.';
const security = normalizeChecks([{ aspect: 'security', status: 'applies', note }]).find(c => c.aspect === 'security');
assert.equal(security.status, 'applies');
assert.equal(security.note, note);
assert.equal(criteriaBlock(['검색 결과 0건', '검색 결과 0건', '버전 1.2.3 유지']),
  '**완료 기준**\n- 검색 결과 0건\n- 버전 1.2.3 유지');
assert.equal(criteriaBlock('저장합니다. 삭제하지 않습니다.'), '**완료 기준**\n- 저장합니다.\n- 삭제하지 않습니다.');
assert.deepEqual(decisionQuestions(['어느 쪽인가요? (A/B)', '삭제할까요? 백업할까요?'], 5),
  ['어느 쪽인가요? (A/B)', '삭제할까요?', '백업할까요?']);
assert.deepEqual(decisionQuestions(['“삭제할까요? 백업할까요?”를 표시할까요?'], 5),
  ['“삭제할까요? 백업할까요?”를 표시할까요?']);
assert.deepEqual(reportText({ summary: '조회 실패', symptom: '조회 실패', condition: '100건 초과',
  possibleCause: '잠금일 수 있습니다.', carryOver: '로그 확인', verified: ['완료'] }),
  { summary: '조회 실패', condition: '100건 초과', possibleCause: '잠금일 수 있습니다.', carryOver: '로그 확인' });
console.log('가독성 보정과 원문 보존 검사 통과');
