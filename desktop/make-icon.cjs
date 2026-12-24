// 앱 아이콘(desktop/icon.png, 256×256)을 만든다. 외부 도구 없이 PNG를 직접 쓴다.
// 먹색 둥근 사각형 위에 흰 W 한 획.
const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');

const N = 256;
const W = [[62, 86], [94, 172], [128, 104], [162, 172], [194, 86]]; // W의 꺾이는 점
const THICK = 11;

const segDist = (px, py, [ax, ay], [bx, by]) => {
  const dx = bx - ax, dy = by - ay;
  const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / (dx * dx + dy * dy)));
  return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
};
const cover = (d) => Math.max(0, Math.min(1, 0.5 - d)); // 경계를 부드럽게
const roundRect = (x, y) => { // 둥근 사각형 바깥까지의 거리
  const r = 56, h = N / 2 - 8;
  const qx = Math.abs(x - N / 2) - (h - r), qy = Math.abs(y - N / 2) - (h - r);
  return Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) - r;
};

const raw = Buffer.alloc(N * (N * 4 + 1));
for (let y = 0; y < N; y++) {
  raw[y * (N * 4 + 1)] = 0;
  for (let x = 0; x < N; x++) {
    const px = x + 0.5, py = y + 0.5;
    const body = cover(roundRect(px, py));
    let d = Infinity;
    for (let i = 0; i < W.length - 1; i++) d = Math.min(d, segDist(px, py, W[i], W[i + 1]));
    const ink = cover(d - THICK);
    const shade = 46 + (y / N) * 10; // 위에서 아래로 아주 옅은 변화
    const at = y * (N * 4 + 1) + 1 + x * 4;
    raw[at] = Math.round(shade + (246 - shade) * ink);
    raw[at + 1] = Math.round(shade + 1 + (246 - shade - 1) * ink);
    raw[at + 2] = Math.round(shade + 6 + (248 - shade - 6) * ink);
    raw[at + 3] = Math.round(255 * body);
  }
}

const crcTable = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
const crc = (buf) => { let c = 0xffffffff; for (const b of buf) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
const chunk = (type, data) => {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type), data]);
  const sum = Buffer.alloc(4); sum.writeUInt32BE(crc(body));
  return Buffer.concat([len, body, sum]);
};
const head = Buffer.alloc(13);
head.writeUInt32BE(N, 0); head.writeUInt32BE(N, 4); head[8] = 8; head[9] = 6;
fs.writeFileSync(path.join(__dirname, 'icon.png'), Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  chunk('IHDR', head), chunk('IDAT', zlib.deflateSync(raw, { level: 9 })), chunk('IEND', Buffer.alloc(0)),
]));
console.log('desktop/icon.png');
