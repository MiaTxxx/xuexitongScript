import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { deflateSync } from 'node:zlib';

const appRoot = resolve(fileURLToPath(import.meta.url), '..', '..');
const resDir = join(appRoot, 'resources');
mkdirSync(resDir, { recursive: true });

const crcTable = new Uint32Array(256);
for (let n = 0; n < 256; n++) {
  let c = n;
  for (let k = 0; k < 8; k++) {
    c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
  }
  crcTable[n] = c >>> 0;
}

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c = crcTable[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const t = Buffer.from(type, 'ascii');
  const body = Buffer.concat([t, data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body), 0);
  return Buffer.concat([len, body, crc]);
}

function encodePng(size, rgba) {
  const stride = size * 4 + 1;
  const raw = Buffer.alloc(stride * size);
  for (let y = 0; y < size; y++) {
    raw[y * stride] = 0;
    rgba.copy(raw, y * stride + 1, y * size * 4, (y + 1) * size * 4);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;
  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  return Buffer.concat([
    sig,
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', deflateSync(raw, { level: 9 })),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

function distToSegment(px, py, ax, ay, bx, by) {
  const dx = bx - ax;
  const dy = by - ay;
  const l2 = dx * dx + dy * dy || 1;
  const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / l2));
  return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
}

function renderIconRgba(size, variant = 'normal') {
  const buf = Buffer.alloc(size * size * 4);
  const pad = size * 0.06;
  const half = size * 0.5 - pad;
  const radius = size * 0.22;
  const cx = size * 0.5;
  const cy = size * 0.5;

  const p1 = [size * 0.28, size * 0.53];
  const p2 = [size * 0.44, size * 0.69];
  const p3 = [size * 0.73, size * 0.35];
  const stroke = Math.max(1.6, size * 0.075);

  const barY = size * 0.26;
  const b1 = [size * 0.28, barY];
  const b2 = [size * 0.50, barY];
  const barStroke = Math.max(1.1, size * 0.038);

  const topColor = variant === 'active' ? [16, 137, 62] : [0, 120, 212];
  const botColor = variant === 'active' ? [11, 106, 11] : [0, 78, 152];

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const px = x + 0.5;
      const py = y + 0.5;
      const qx = Math.abs(px - cx) - (half - radius);
      const qy = Math.abs(py - cy) - (half - radius);
      const sdf = Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) - radius;
      const alphaBg = Math.max(0, Math.min(1, 0.5 - sdf));
      if (alphaBg <= 0) continue;

      const t = Math.max(0, Math.min(1, (py + px * 0.35) / (size * 1.35)));
      let r = topColor[0] + (botColor[0] - topColor[0]) * t;
      let g = topColor[1] + (botColor[1] - topColor[1]) * t;
      let b = topColor[2] + (botColor[2] - topColor[2]) * t;

      // 轻微 Fluent 顶部光泽边
      if (sdf > -size * 0.045 && py < cy) {
        const hi = (1 - (py / cy)) * 0.22;
        r = r + (255 - r) * hi;
        g = g + (255 - g) * hi;
        b = b + (255 - b) * hi;
      }

      const dCheck = Math.min(
        distToSegment(px, py, p1[0], p1[1], p2[0], p2[1]),
        distToSegment(px, py, p2[0], p2[1], p3[0], p3[1]),
      );
      const dBar = distToSegment(px, py, b1[0], b1[1], b2[0], b2[1]);
      const fgCheck = Math.max(0, Math.min(1, stroke - dCheck + 0.6));
      const fgBar = Math.max(0, Math.min(1, barStroke - dBar + 0.5)) * 0.72;
      const fg = Math.max(fgCheck, fgBar);

      r = r + (255 - r) * fg;
      g = g + (255 - g) * fg;
      b = b + (255 - b) * fg;

      const idx = (y * size + x) * 4;
      buf[idx] = Math.round(r);
      buf[idx + 1] = Math.round(g);
      buf[idx + 2] = Math.round(b);
      buf[idx + 3] = Math.round(alphaBg * 255);
    }
  }
  return buf;
}

function encodeIco(pngEntries) {
  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(pngEntries.length, 4);

  const dir = Buffer.alloc(16 * pngEntries.length);
  let offset = 6 + dir.length;
  for (let i = 0; i < pngEntries.length; i++) {
    const { size, data } = pngEntries[i];
    const base = i * 16;
    dir[base] = size >= 256 ? 0 : size;
    dir[base + 1] = size >= 256 ? 0 : size;
    dir[base + 2] = 0;
    dir[base + 3] = 0;
    dir.writeUInt16LE(1, base + 4);
    dir.writeUInt16LE(32, base + 6);
    dir.writeUInt32LE(data.length, base + 8);
    dir.writeUInt32LE(offset, base + 12);
    offset += data.length;
  }
  return Buffer.concat([header, dir, ...pngEntries.map((e) => e.data)]);
}

const iconSizes = [16, 32, 48, 256];
const icoPath = join(resDir, 'icon.ico');
const appPngPath = join(resDir, 'icon.png');
const trayPath = join(resDir, 'tray.png');
const trayActivePath = join(resDir, 'tray-active.png');

if (!existsSync(icoPath) || !existsSync(trayPath) || !existsSync(trayActivePath) || !existsSync(appPngPath)) {
  const entries = iconSizes.map((size) => ({ size, data: encodePng(size, renderIconRgba(size, 'normal')) }));
  writeFileSync(icoPath, encodeIco(entries));
  writeFileSync(appPngPath, entries[entries.length - 1].data);
  writeFileSync(trayPath, encodePng(32, renderIconRgba(32, 'normal')));
  writeFileSync(trayActivePath, encodePng(32, renderIconRgba(32, 'active')));
  console.log('[gen-icons] 已生成 Fluent 应用图标与托盘图标 -> resources/');
} else {
  console.log('[gen-icons] 图标已存在，跳过生成');
}
