// 설정 파일(config/local.env)의 값을 환경 변수로 읽어 들인다. 다른 모듈보다 먼저 불러야 한다.
// 이미 정해진 환경 변수는 덮어쓰지 않는다. 파일이 없으면 아무 일도 하지 않는다.
// 형식: 한 줄에 KEY=VALUE. #으로 시작하는 줄은 주석. 값은 따옴표로 감싸도 된다.

import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
// local.env(각자의 값)를 먼저 읽고, 그다음 app.env(함께 배포하는 기본값)로 빈 곳을 채운다.
const files = process.env.WEEKENDER_ENV ? [process.env.WEEKENDER_ENV] : [path.join(root, 'config', 'local.env'), path.join(root, 'config', 'app.env')];

for (const file of files) try {
  for (const raw of readFileSync(file, 'utf8').replace(/^\uFEFF/, '').split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const at = line.indexOf('=');
    if (at < 1) continue;
    const key = line.slice(0, at).trim();
    let value = line.slice(at + 1).trim();
    const quoted = value.match(/^(['"])(.*)\1$/);
    if (quoted) value = quoted[2];
    if (/^[A-Za-z_][A-Za-z0-9_]*$/.test(key) && process.env[key] === undefined) process.env[key] = value;
  }
} catch { /* 파일이 없으면 환경 변수만 쓴다 */ }
