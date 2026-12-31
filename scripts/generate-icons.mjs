/**
 * 零外部依赖生成高清 PNG 扩展图标（16x16 / 48x48 / 128x128）。
 * 设计：B 站蓝粉双色圆角卡片 + 分组播放图标。
 */
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const iconsDir = path.resolve(__dirname, '..', 'icons');
fs.mkdirSync(iconsDir, { recursive: true });

function crc32(buf) {
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) {
    crc ^= buf[i];
    for (let j = 0; j < 8; j += 1) {
      crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
    }
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function makeChunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, 'ascii');
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([len, typeBuf, data, crcBuf]);
}

function encodePng(width, height, rgba) {
  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const stride = width * 4;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y += 1) {
    raw[y * (stride + 1)] = 0;
    rgba.copy(raw, y * (stride + 1) + 1, y * stride, (y + 1) * stride);
  }
  const idat = zlib.deflateSync(raw, { level: 9 });
  return Buffer.concat([
    sig,
    makeChunk('IHDR', ihdr),
    makeChunk('IDAT', idat),
    makeChunk('IEND', Buffer.alloc(0)),
  ]);
}

function clamp(v, min, max) {
  return Math.max(min, Math.min(max, v));
}

function blendPixel(buf, idx, r, g, b, a) {
  const alpha = clamp(a, 0, 1);
  if (alpha <= 0) return;
  const inv = 1 - alpha;
  const oldA = buf[idx + 3] / 255;
  const outA = alpha + oldA * inv;
  if (outA <= 0) return;
  buf[idx] = Math.round((r * alpha + buf[idx] * oldA * inv) / outA);
  buf[idx + 1] = Math.round((g * alpha + buf[idx + 1] * oldA * inv) / outA);
  buf[idx + 2] = Math.round((b * alpha + buf[idx + 2] * oldA * inv) / outA);
  buf[idx + 3] = Math.round(outA * 255);
}

function sdRoundedBox(px, py, cx, cy, hw, hh, r) {
  const qx = Math.abs(px - cx) - hw + r;
  const qy = Math.abs(py - cy) - hh + r;
  const out = Math.hypot(Math.max(qx, 0), Math.max(qy, 0));
  const inside = Math.min(Math.max(qx, qy), 0);
  return out + inside - r;
}

function pointInTriangle(px, py, ax, ay, bx, by, cx, cy) {
  const d1 = (px - bx) * (ay - by) - (ax - bx) * (py - by);
  const d2 = (px - cx) * (by - cy) - (bx - cx) * (py - cy);
  const d3 = (px - ax) * (cy - ay) - (cx - ax) * (py - ay);
  const hasNeg = d1 < 0 || d2 < 0 || d3 < 0;
  const hasPos = d1 > 0 || d2 > 0 || d3 > 0;
  return !(hasNeg && hasPos);
}

function renderIcon(size) {
  const buf = Buffer.alloc(size * size * 4);
  const s = size;

  for (let y = 0; y < s; y += 1) {
    for (let x = 0; x < s; x += 1) {
      const idx = (y * s + x) * 4;
      const u = (x + 0.5) / s;
      const v = (y + 0.5) / s;

      // 背景圆角矩形（B 站科技蓝 -> 活力青蓝渐变）
      const dBg = sdRoundedBox(u, v, 0.5, 0.5, 0.45, 0.45, 0.22);
      const aa = 1.2 / s;
      if (dBg < aa) {
        const alpha = clamp((aa - dBg) / (2 * aa), 0, 1);
        const t = clamp(u * 0.65 + v * 0.55, 0, 1);
        // #00AEEC -> #FB7299 柔和角落高光
        const r = Math.round(0 + t * 235 * (v > 0.45 ? 0.55 : 0.15));
        const g = Math.round(174 - t * 48);
        const b = Math.round(236 - t * 42);
        blendPixel(buf, idx, r, g, b, alpha);
      }

      // 左侧分组列表三条圆角横条
      const bars = [
        { cy: 0.34, hw: 0.12 },
        { cy: 0.50, hw: 0.12 },
        { cy: 0.66, hw: 0.09 },
      ];
      for (const bar of bars) {
        const dBar = sdRoundedBox(u, v, 0.28, bar.cy, bar.hw, 0.042, 0.04);
        if (dBar < aa) {
          const alpha = clamp((aa - dBar) / (2 * aa), 0, 1);
          blendPixel(buf, idx, 255, 255, 255, alpha * 0.95);
        }
      }

      // 右侧播放三角卡片
      const dCard = sdRoundedBox(u, v, 0.67, 0.50, 0.17, 0.20, 0.07);
      if (dCard < aa) {
        const alpha = clamp((aa - dCard) / (2 * aa), 0, 1);
        blendPixel(buf, idx, 255, 255, 255, alpha * 0.96);
      }

      // 卡片内的 B 站粉播放三角形
      const inTri = pointInTriangle(u, v, 0.61, 0.41, 0.61, 0.59, 0.76, 0.50);
      if (inTri) {
        blendPixel(buf, idx, 251, 114, 153, 1);
      }
    }
  }

  const outPath = path.join(iconsDir, `icon${size}.png`);
  fs.writeFileSync(outPath, encodePng(size, size, buf));
  console.log(`Generated ${outPath}`);
}

renderIcon(16);
renderIcon(48);
renderIcon(128);
