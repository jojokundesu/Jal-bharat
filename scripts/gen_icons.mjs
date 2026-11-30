import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";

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
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, "ascii");
  const crcBuf = Buffer.alloc(4);
  const combined = Buffer.concat([typeBuf, data]);
  crcBuf.writeUInt32BE(crc32(combined), 0);
  return Buffer.concat([len, typeBuf, data, crcBuf]);
}

function encodePng(width, height, rgba) {
  const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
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
    raw[y * (stride + 1)] = 0; // filter None
    rgba.copy(raw, y * (stride + 1) + 1, y * stride, (y + 1) * stride);
  }
  const compressed = zlib.deflateSync(raw, { level: 9 });

  return Buffer.concat([
    signature,
    makeChunk("IHDR", ihdr),
    makeChunk("IDAT", compressed),
    makeChunk("IEND", Buffer.alloc(0)),
  ]);
}

function renderIconRgba(size) {
  const buf = Buffer.alloc(size * size * 4);
  const cx = size * 0.5;
  const cy = size * 0.5;
  const radius = size * 0.44;

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const idx = (y * size + x) * 4;
      const nx = x / size;
      const ny = y / size;

      // Rich deep teal-to-azure gradient background
      let r = Math.round(9 + ny * 18);
      let g = Math.round(88 + ny * 38);
      let b = Math.round(132 + ny * 32);
      const a = 255;

      // Subtle rounded inner badge disc
      const dist = Math.hypot(x - cx, y - cy);
      if (dist < radius && dist > radius - size * 0.03) {
        r = 251;
        g = 191;
        b = 36; // warm gold ring (#fbbf24)
      }

      // Stylized S-curve river + water droplet in center
      const riverCenterX = cx + Math.sin((ny - 0.15) * Math.PI * 1.7) * (size * 0.16);
      const riverWidth = size * (0.045 + ny * 0.055);
      if (ny > 0.22 && ny < 0.84 && Math.abs(x - riverCenterX) < riverWidth) {
        r = 232;
        g = 247;
        b = 255;
      }

      // Golden droplet highlight at top-center
      const dropDx = (nx - 0.5) / 0.095;
      const dropDy = (ny - 0.31) / 0.12;
      if (dropDx * dropDx + dropDy * dropDy < 1) {
        r = 252;
        g = 211;
        b = 77;
      }

      buf[idx] = r;
      buf[idx + 1] = g;
      buf[idx + 2] = b;
      buf[idx + 3] = a;
    }
  }
  return buf;
}

const outDir = path.resolve("public/icons");
fs.mkdirSync(outDir, { recursive: true });

for (const size of [192, 512]) {
  const rgba = renderIconRgba(size);
  const png = encodePng(size, size, rgba);
  fs.writeFileSync(path.join(outDir, `icon-${size}.png`), png);
  console.log(`Generated public/icons/icon-${size}.png (${png.length} bytes)`);
}

const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512">
  <defs>
    <linearGradient id="bg" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0%" stop-color="#0b6e8f"/>
      <stop offset="100%" stop-color="#0e7490"/>
    </linearGradient>
  </defs>
  <rect width="512" height="512" rx="112" fill="url(#bg)"/>
  <circle cx="256" cy="256" r="212" fill="none" stroke="#fbbf24" stroke-width="14"/>
  <path d="M256 96 C295 150 322 182 322 215 C322 251 292 280 256 280 C220 280 190 251 190 215 C190 182 217 150 256 96 Z" fill="#fcd34d"/>
  <path d="M258 210 C315 245 320 315 256 355 C195 392 200 432 272 452" fill="none" stroke="#f0f9ff" stroke-width="38" stroke-linecap="round"/>
</svg>
`;
fs.writeFileSync(path.join(outDir, "icon.svg"), svg, "utf8");
console.log("Generated public/icons/icon.svg");
