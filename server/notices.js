// 알림 메일의 고정 양식. PC의 Weekender와 서버의 알림 중계기가 같은 양식을 쓴다.
// 메일에는 건수만 넣는다. 업무 제목이나 내용은 넣지 않는다.

export const KINDS = ['briefing', 'report', 'enrich', 'test'];

const count = (value) => {
  const n = Math.trunc(Number(value));
  return Number.isFinite(n) && n > 0 ? Math.min(n, 999) : 0;
};

export function buildNotice(kind, counts = {}) {
  if (kind === 'enrich') return {
    subject: '[Weekender] 새벽 업무 보강이 끝났습니다',
    lines: [`보강 ${count(counts.done)}건이 끝났습니다.`, 'Work 화면에서 결과를 확인해 주세요.'],
  };
  if (kind === 'briefing') {
    return {
      subject: '[Weekender] 이번 주말 브리핑이 준비되었습니다',
      lines: [
        '이번 주말에 맡길 업무의 브리핑이 만들어졌습니다.',
        `쌓인 업무 ${count(counts.total)}건 가운데 ${count(counts.picked)}건을 제안합니다.`,
        '토요일 09:00 전에 Briefing 화면에서 확인하고 확정해 주세요. 확정하지 않으면 실행되지 않습니다.',
      ],
    };
  }
  if (kind === 'report') {
    const lines = [
      '주말 작업이 끝나 보고서가 만들어졌습니다.',
      `확정한 ${count(counts.total)}건: 완료 ${count(counts.done)}건, 부분 완료 ${count(counts.partial)}건, 실패 ${count(counts.failed)}건`,
    ];
    if (count(counts.review)) lines.push(`확인이 필요한 내용 ${count(counts.review)}건`);
    lines.push('Report 화면에서 확인해 주세요.');
    return { subject: '[Weekender] 주말 작업 보고서가 준비되었습니다', lines };
  }
  if (kind === 'test') return { subject: 'Weekender 시험 메일', lines: ['알림 메일이 정상적으로 설정되었습니다.'] };
  return null;
}
