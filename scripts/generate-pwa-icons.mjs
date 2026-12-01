import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c ^= buf[i];
    for (let k = 0; k < 8; k++) {
      c = (c >>> 1) ^ (c & 1 ? 0xedb88320 : 0);
    }
  }
  return (c ^ 0xffffffff) >>> 0;
}

function makeChunk(type, data) {
  const typeBuf = Buffer.from(type, 'ascii');
  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32BE(data.length, 0);
  const crcInput = Buffer.concat([typeBuf, data]);
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(crcInput), 0);
  return Buffer.concat([lenBuf, typeBuf, data, crcBuf]);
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
  for (let y = 0; y < height; y++) {
    raw[y * (stride + 1)] = 0; // filter type 0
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

function distToSegment(px, py, x1, y1, x2, y2) {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const lenSq = dx * dx + dy * dy;
  if (lenSq === 0) return Math.hypot(px - x1, py - y1);
  let t = ((px - x1) * dx + (py - y1) * dy) / lenSq;
  t = Math.max(0, Math.min(1, t));
  return Math.hypot(px - (x1 + t * dx), py - (y1 + t * dy));
}

function renderIcon(size, maskable = false) {
  const buf = Buffer.alloc(size * size * 4);
  const scale = maskable ? 0.72 : 0.88;
  const offset = (1 - scale) * 0.5;

  const segments = [
    // OBD-II trapezoid
    [0.2, 0.3, 0.8, 0.3],
    [0.8, 0.3, 0.75, 0.7],
    [0.75, 0.7, 0.25, 0.7],
    [0.25, 0.7, 0.2, 0.3],
  ];

  const waveSegments = [
    [0.31, 0.5, 0.39, 0.5],
    [0.39, 0.5, 0.44, 0.38],
    [0.44, 0.38, 0.51, 0.62],
    [0.51, 0.62, 0.57, 0.44],
    [0.57, 0.44, 0.62, 0.5],
    [0.62, 0.5, 0.69, 0.5],
  ];

  const strokeRadius = size * 0.022 * (maskable ? 0.85 : 1);

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const idx = (y * size + x) * 4;
      // Background #0F172A
      let r = 15;
      let g = 23;
      let b = 42;
      const a = 255;

      const nx = (x / size - offset) / scale;
      const ny = (y / size - offset) / scale;

      let minTrap = 999;
      for (const [x1, y1, x2, y2] of segments) {
        minTrap = Math.min(minTrap, distToSegment(nx, ny, x1, y1, x2, y2) * size * scale);
      }

      let minWave = 999;
      for (const [x1, y1, x2, y2] of waveSegments) {
        minWave = Math.min(minWave, distToSegment(nx, ny, x1, y1, x2, y2) * size * scale);
      }

      if (minWave <= strokeRadius) {
        // Crisp white #F8FAFC
        r = 248;
        g = 250;
        b = 252;
      } else if (minTrap <= strokeRadius) {
        // Calibrated cobalt #2563EB
        r = 37;
        g = 99;
        b = 235;
      }

      buf[idx] = r;
      buf[idx + 1] = g;
      buf[idx + 2] = b;
      buf[idx + 3] = a;
    }
  }
  return encodePng(size, size, buf);
}

const publicDir = path.resolve(process.cwd(), 'public');
fs.mkdirSync(publicDir, { recursive: true });

fs.writeFileSync(path.join(publicDir, 'pwa-192x192.png'), renderIcon(192, false));
fs.writeFileSync(path.join(publicDir, 'pwa-512x512.png'), renderIcon(512, false));
fs.writeFileSync(path.join(publicDir, 'pwa-maskable-512x512.png'), renderIcon(512, true));
fs.writeFileSync(path.join(publicDir, 'apple-touch-icon.png'), renderIcon(180, false));
console.log('Generated PNG PWA icons in public/');
