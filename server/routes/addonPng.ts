import zlib from 'node:zlib';

const CRC_TABLE = new Uint32Array(256);
for (let n = 0; n < 256; n += 1) {
  let c = n;
  for (let k = 0; k < 8; k += 1) {
    c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  }
  CRC_TABLE[n] = c >>> 0;
}

function crc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) {
    c = CRC_TABLE[(c ^ buf[i]!) & 0xff]! ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type: string, data: Buffer): Buffer {
  const typeBuf = Buffer.from(type, 'ascii');
  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32BE(data.length, 0);
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([lenBuf, typeBuf, data, crcBuf]);
}

function encodePng(width: number, height: number, rgba: Uint8Array): Buffer {
  const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0; // compression
  ihdr[11] = 0; // filter
  ihdr[12] = 0; // interlace

  const stride = width * 4;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y += 1) {
    const rowStart = y * (stride + 1);
    raw[rowStart] = 0; // filter none
    const srcStart = y * stride;
    raw.set(rgba.subarray(srcStart, srcStart + stride), rowStart + 1);
  }

  const compressed = zlib.deflateSync(raw, { level: 6 });

  return Buffer.concat([
    signature,
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', compressed),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

type Rgb = [number, number, number];

function clamp01(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

function blendPixel(
  rgba: Uint8Array,
  width: number,
  height: number,
  x: number,
  y: number,
  color: Rgb,
  alpha: number
) {
  if (x < 0 || y < 0 || x >= width || y >= height || alpha <= 0) return;
  const a = clamp01(alpha);
  const idx = (y * width + x) * 4;
  const inv = 1 - a;
  rgba[idx] = Math.round(rgba[idx]! * inv + color[0] * a);
  rgba[idx + 1] = Math.round(rgba[idx + 1]! * inv + color[1] * a);
  rgba[idx + 2] = Math.round(rgba[idx + 2]! * inv + color[2] * a);
  rgba[idx + 3] = 255;
}

function distToSegment(px: number, py: number, ax: number, ay: number, bx: number, by: number): number {
  const dx = bx - ax;
  const dy = by - ay;
  const lenSq = dx * dx + dy * dy;
  if (lenSq === 0) return Math.hypot(px - ax, py - ay);
  const t = clamp01(((px - ax) * dx + (py - ay) * dy) / lenSq);
  return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
}

function drawLine(
  rgba: Uint8Array,
  width: number,
  height: number,
  ax: number,
  ay: number,
  bx: number,
  by: number,
  thickness: number,
  color: Rgb,
  opacity = 1
) {
  const radius = thickness / 2;
  const pad = Math.ceil(radius + 2);
  const minX = Math.max(0, Math.floor(Math.min(ax, bx) - pad));
  const maxX = Math.min(width - 1, Math.ceil(Math.max(ax, bx) + pad));
  const minY = Math.max(0, Math.floor(Math.min(ay, by) - pad));
  const maxY = Math.min(height - 1, Math.ceil(Math.max(ay, by) + pad));

  for (let y = minY; y <= maxY; y += 1) {
    for (let x = minX; x <= maxX; x += 1) {
      const d = distToSegment(x + 0.5, y + 0.5, ax, ay, bx, by);
      if (d <= radius + 1) {
        const cov = clamp01(radius + 0.5 - d) * opacity;
        blendPixel(rgba, width, height, x, y, color, cov);
      }
    }
  }
}

function drawRoundedRectStroke(
  rgba: Uint8Array,
  width: number,
  height: number,
  left: number,
  top: number,
  right: number,
  bottom: number,
  radius: number,
  strokeWidth: number,
  color: Rgb,
  opacity = 1
) {
  const halfW = (right - left) / 2;
  const halfH = (bottom - top) / 2;
  const cx = left + halfW;
  const cy = top + halfH;
  const r = Math.min(radius, halfW, halfH);
  const hs = strokeWidth / 2;

  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const dx = Math.abs(x + 0.5 - cx) - (halfW - r);
      const dy = Math.abs(y + 0.5 - cy) - (halfH - r);
      const sdf = Math.hypot(Math.max(dx, 0), Math.max(dy, 0)) + Math.min(Math.max(dx, dy), 0) - r;
      const d = Math.abs(sdf);
      if (d <= hs + 1) {
        const cov = clamp01(hs + 0.5 - d) * opacity;
        blendPixel(rgba, width, height, x, y, color, cov);
      }
    }
  }
}

function drawBrandMark(
  rgba: Uint8Array,
  width: number,
  height: number,
  cx: number,
  cy: number,
  scale: number,
  primary: Rgb,
  secondary: Rgb
) {
  const t = 18 * scale;
  // Letter "N"
  const x1 = cx - 64 * scale;
  const x2 = cx - 2 * scale;
  const yTop = cy - 48 * scale;
  const yBot = cy + 48 * scale;
  drawLine(rgba, width, height, x1, yBot, x1, yTop, t, primary);
  drawLine(rgba, width, height, x1, yTop, x2, yBot, t, primary);
  drawLine(rgba, width, height, x2, yBot, x2, yTop, t, primary);

  // Play chevron ">"
  const px1 = cx + 28 * scale;
  const px2 = cx + 66 * scale;
  const py1 = cy - 36 * scale;
  const py2 = cy + 36 * scale;
  drawLine(rgba, width, height, px1, py1, px2, cy, t * 0.92, secondary);
  drawLine(rgba, width, height, px2, cy, px1, py2, t * 0.92, secondary);
}

function createSolidCanvas(width: number, height: number, top: Rgb, bottom: Rgb): Uint8Array {
  const rgba = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y += 1) {
    const ty = y / Math.max(1, height - 1);
    const r = Math.round(lerp(top[0], bottom[0], ty));
    const g = Math.round(lerp(top[1], bottom[1], ty));
    const b = Math.round(lerp(top[2], bottom[2], ty));
    for (let x = 0; x < width; x += 1) {
      const idx = (y * width + x) * 4;
      rgba[idx] = r;
      rgba[idx + 1] = g;
      rgba[idx + 2] = b;
      rgba[idx + 3] = 255;
    }
  }
  return rgba;
}

function drawCircleFilled(
  rgba: Uint8Array,
  width: number,
  height: number,
  cx: number,
  cy: number,
  radius: number,
  color: Rgb,
  opacity = 1
) {
  const minX = Math.max(0, Math.floor(cx - radius - 2));
  const maxX = Math.min(width - 1, Math.ceil(cx + radius + 2));
  const minY = Math.max(0, Math.floor(cy - radius - 2));
  const maxY = Math.min(height - 1, Math.ceil(cy + radius + 2));
  for (let y = minY; y <= maxY; y += 1) {
    for (let x = minX; x <= maxX; x += 1) {
      const d = Math.hypot(x + 0.5 - cx, y + 0.5 - cy);
      if (d <= radius + 1) {
        blendPixel(rgba, width, height, x, y, color, clamp01(radius + 0.5 - d) * opacity);
      }
    }
  }
}

function drawCircleGlow(
  rgba: Uint8Array,
  width: number,
  height: number,
  cx: number,
  cy: number,
  radius: number,
  color: Rgb,
  maxOpacity: number
) {
  const minX = Math.max(0, Math.floor(cx - radius));
  const maxX = Math.min(width - 1, Math.ceil(cx + radius));
  const minY = Math.max(0, Math.floor(cy - radius));
  const maxY = Math.min(height - 1, Math.ceil(cy + radius));
  for (let y = minY; y <= maxY; y += 1) {
    for (let x = minX; x <= maxX; x += 1) {
      const d = Math.hypot(x + 0.5 - cx, y + 0.5 - cy) / radius;
      if (d < 1) {
        const falloff = (1 - d) * (1 - d);
        blendPixel(rgba, width, height, x, y, color, falloff * maxOpacity);
      }
    }
  }
}

export type PosterVariant = 'active' | 'expiring' | 'expired' | 'blocked';

const cachedAssets: Partial<Record<string, Buffer>> = {};

export function getLogoPng(): Buffer {
  if (cachedAssets.logo) return cachedAssets.logo;
  const w = 256;
  const h = 256;
  const rgba = createSolidCanvas(w, h, [11, 20, 38], [6, 10, 18]);
  drawCircleGlow(rgba, w, h, 128, 118, 120, [37, 99, 235], 0.25);
  drawRoundedRectStroke(rgba, w, h, 10, 10, w - 10, h - 10, 42, 6, [37, 99, 235], 0.75);
  drawBrandMark(rgba, w, h, 128, 128, 1.0, [59, 130, 246], [96, 165, 250]);
  cachedAssets.logo = encodePng(w, h, rgba);
  return cachedAssets.logo;
}

export function getBannerPng(): Buffer {
  if (cachedAssets.banner) return cachedAssets.banner;
  const w = 640;
  const h = 360;
  const rgba = createSolidCanvas(w, h, [6, 10, 18], [15, 34, 74]);
  drawCircleGlow(rgba, w, h, 500, 110, 260, [37, 99, 235], 0.22);
  drawCircleGlow(rgba, w, h, 120, 300, 220, [29, 78, 216], 0.14);
  drawRoundedRectStroke(rgba, w, h, 24, 24, w - 24, h - 24, 20, 2, [59, 130, 246], 0.22);
  drawBrandMark(rgba, w, h, 320, 180, 1.15, [59, 130, 246], [147, 197, 253]);
  cachedAssets.banner = encodePng(w, h, rgba);
  return cachedAssets.banner;
}

export function getPosterPng(variant: PosterVariant): Buffer {
  const cacheKey = `poster_${variant}`;
  if (cachedAssets[cacheKey]) return cachedAssets[cacheKey]!;

  const w = 300;
  const h = 450;
  const rgba = createSolidCanvas(w, h, [11, 19, 35], [6, 10, 18]);

  const accentMap: Record<PosterVariant, Rgb> = {
    active: [52, 211, 153], // emerald-400
    expiring: [251, 191, 36], // amber-400
    expired: [248, 113, 113], // red-400
    blocked: [245, 158, 11], // amber-500
  };
  const accent = accentMap[variant];

  drawCircleGlow(rgba, w, h, 150, 210, 165, accent, 0.22);
  drawRoundedRectStroke(rgba, w, h, 16, 16, w - 16, h - 16, 20, 4, accent, 0.8);

  // Subtle top brand mark
  drawBrandMark(rgba, w, h, 150, 96, 0.56, [59, 130, 246], [147, 197, 253]);

  // Center status emblem circle
  drawCircleFilled(rgba, w, h, 150, 252, 58, accent, 0.16);
  drawRoundedRectStroke(rgba, w, h, 92, 194, 208, 310, 58, 4, accent, 0.9);

  if (variant === 'active') {
    drawLine(rgba, w, h, 126, 254, 144, 272, 10, accent);
    drawLine(rgba, w, h, 144, 272, 178, 234, 10, accent);
  } else if (variant === 'expiring') {
    drawLine(rgba, w, h, 150, 226, 150, 258, 10, accent);
    drawCircleFilled(rgba, w, h, 150, 276, 6, accent);
  } else if (variant === 'expired') {
    drawLine(rgba, w, h, 130, 232, 170, 272, 10, accent);
    drawLine(rgba, w, h, 170, 232, 130, 272, 10, accent);
  } else {
    drawLine(rgba, w, h, 124, 252, 176, 252, 12, accent);
  }

  // Bottom decorative status bar
  drawLine(rgba, w, h, 94, 376, 206, 376, 8, accent, 0.75);

  const buf = encodePng(w, h, rgba);
  cachedAssets[cacheKey] = buf;
  return buf;
}
