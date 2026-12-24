// 모델 설정. 어떤 AI의 어떤 모델이 어떤 일을 맡는지 역할별로 정한다. data/settings.json에 저장한다.
//
//   보강 (enrich)     새벽 보강. 코드를 읽고 근거를 찾는다. 읽기 전용.
//   브리핑 (briefing) 금요 브리핑. 주말 후보와 순서를 제안한다.
//   구현 (work)       주말 작업. 파일을 고친다.
//   리뷰 (review)     구현 결과를 검토한다. 없어도 된다. 구현과 같은 모델이면 안 된다.
//
// 역할마다 제공자(claude | gpt)와 세부 모델 이름을 둔다. 모델 이름을 비우면 그 CLI의 기본 모델을 쓴다.

import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';

export const MODELS = ['claude', 'gpt'];
export const ROLES = ['enrich', 'briefing', 'work', 'review'];
const ROLE_NAME = { enrich: '보강', briefing: '브리핑', work: '구현', review: '리뷰' };
const DEFAULTS = {
  enrich: { provider: 'claude', model: '' },
  briefing: { provider: 'claude', model: '' },
  work: { provider: 'claude', model: '' },
  review: { provider: null, model: '' },
};

export class SettingsError extends Error {}

export async function createSettings(dataDir) {
  const file = path.join(dataDir, 'settings.json');
  let roles = structuredClone(DEFAULTS);

  try {
    const saved = JSON.parse(await readFile(file, 'utf8'));
    roles = check(saved.roles ? saved : migrate(saved));
  } catch (err) {
    // 파일이 없거나 손으로 고치다 틀렸으면 기본값으로 시작한다.
    if (err.code !== 'ENOENT') console.error('settings.json을 읽지 못해 기본 모델 설정으로 시작합니다:', err.message);
  }

  // 예전 형식 { primary, secondary }: 주 모델이 브리핑과 구현, 보조 모델이 보강과 리뷰를 맡았다.
  function migrate(old) {
    const primary = MODELS.includes(old?.primary) ? old.primary : 'claude';
    const secondary = MODELS.includes(old?.secondary) && old.secondary !== primary ? old.secondary : null;
    return {
      roles: {
        enrich: { provider: secondary || primary, model: '' },
        briefing: { provider: primary, model: '' },
        work: { provider: primary, model: '' },
        review: { provider: secondary, model: '' },
      },
    };
  }

  function check(input) {
    const out = {};
    for (const role of ROLES) {
      const given = input?.roles?.[role] || {};
      const provider = given.provider ?? null;
      const model = typeof given.model === 'string' ? given.model.trim() : '';
      if (provider === null && role !== 'review') throw new SettingsError(`${ROLE_NAME[role]} 모델을 선택해야 합니다.`);
      if (provider !== null && !MODELS.includes(provider)) throw new SettingsError(`${ROLE_NAME[role]} 모델이 올바르지 않습니다.`);
      // 모델 이름은 CLI에 인자로 넘기므로 글자를 제한한다.
      if (model && !/^[A-Za-z0-9][A-Za-z0-9._:\-\[\]]{0,79}$/.test(model)) throw new SettingsError(`${ROLE_NAME[role]}의 모델 이름이 올바르지 않습니다.`);
      out[role] = { provider, model: provider ? model : '' };
    }
    if (out.review.provider && out.review.provider === out.work.provider && out.review.model === out.work.model) {
      throw new SettingsError('리뷰는 구현과 다른 모델이어야 합니다. 같은 모델은 같은 실수를 놓칩니다.');
    }
    return out;
  }

  const role = (name) => ({ ...roles[name] });

  // 화면에 보여 줄 설정. primary·secondary·enrichBy는 예전 이름으로, 각각 구현·리뷰·보강을 맡는 제공자다.
  function get() {
    return {
      roles: structuredClone(roles),
      primary: roles.work.provider,
      secondary: roles.review.provider,
      enrichBy: roles.enrich.provider,
    };
  }

  async function set(input) {
    roles = check(input);
    await mkdir(dataDir, { recursive: true });
    await writeFile(file, `${JSON.stringify({ roles }, null, 2)}\n`, 'utf8');
    return get();
  }

  return { get, set, role };
}
