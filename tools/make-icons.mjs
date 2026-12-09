// Dev tool (not part of the site): renders the PNG icons with no dependencies.
// Run: npm run icons
import { deflateSync, crc32 } from 'node:zlib';
import { writeFileSync, mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const outDir = join(dirname(fileURLToPath(import.meta.url)), '..', 'site', 'icons');
mkdirSync(outDir, { recursive: true });

const BG = [0x0b, 0x0d, 0x12];
const ACCENT = [0xff, 0xd5, 0x4a];

function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body) >>> 0);
  return Buffer.concat([len, body, crc]);
}

function png(size, contentScale) {
  const raw = Buffer.alloc((size * 3 + 1) * size);
  const half = size / 2;
  // Concentric rings: radius (0..1 of content), width, strength.
  const rings = [[0.6, 0.05, 0.28], [0.41, 0.05, 0.55], [0.24, 0.055, 0.85]];
  for (let y = 0; y < size; y++) {
    raw[y * (size * 3 + 1)] = 0; // filter: none
    for (let x = 0; x < size; x++) {
      const d = Math.hypot(x + 0.5 - half, y + 0.5 - half) / (half * contentScale);
      let a = d < 0.1 ? 1 : 0;
      for (const [r, w, s] of rings) a = Math.max(a, s * Math.exp(-(((d - r) / w) ** 2)));
      const o = y * (size * 3 + 1) + 1 + x * 3;
      for (let c = 0; c < 3; c++) raw[o + c] = Math.round(BG[c] + (ACCENT[c] - BG[c]) * a);
    }
  }
  const head = Buffer.alloc(13);
  head.writeUInt32BE(size, 0);
  head.writeUInt32BE(size, 4);
  head.set([8, 2, 0, 0, 0], 8); // 8-bit RGB
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', head),
    chunk('IDAT', deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

const files = [
  ['icon-192.png', 192, 0.95],
  ['icon-512.png', 512, 0.95],
  ['icon-maskable-512.png', 512, 0.7], // content inside the maskable safe zone
  ['apple-touch-icon.png', 180, 0.95],
];
for (const [name, size, scale] of files) writeFileSync(join(outDir, name), png(size, scale));
console.log('wrote', files.map((f) => f[0]).join(', '));
