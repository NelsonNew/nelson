// Generates the PWA raster icons (public/icon-{192,512}.png) — dependency-free,
// so the repo stays text-only and the icons are reproducible. The vector source
// of truth is public/icon.svg; this draws the same motif (the nelson monogram —
// a squared phosphor-cyan lowercase "n" + underscore cursor on the near-black
// instrument tile) per-pixel and encodes a minimal RGBA PNG.
//
// Re-run with `pnpm --filter @open-coach/web gen-icons` after editing geometry.
import { writeFileSync } from "node:fs";
import { deflateSync } from "node:zlib";

const CRC_TABLE = (() => {
  const table = new Int32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c;
  }
  return table;
})();

function crc32(buf) {
  let c = ~0;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return ~c >>> 0;
}

function chunk(type, data) {
  const typeBuf = Buffer.from(type, "ascii");
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([len, typeBuf, data, crc]);
}

// Near-black instrument tile + phosphor-cyan monogram.
const BG = [8, 11, 17]; // #080B11
const GLYPH = [45, 212, 230]; // #2DD4E6

// The squared lowercase "n" (left stem + top bar + right stem) and underscore
// cursor, as axis-aligned rectangles in fractions of the canvas — mirrors the
// rects in public/icon.svg so vector and raster stay in sync.
function glyphRects(size) {
  return [
    [0.22, 0.3, 0.12, 0.38], // left stem
    [0.22, 0.3, 0.36, 0.12], // top bar
    [0.46, 0.3, 0.12, 0.38], // right stem
    [0.63, 0.62, 0.15, 0.06], // underscore cursor
  ].map(([x, y, w, h]) => [x * size, y * size, w * size, h * size]);
}

// Point inside the rounded-square tile (corner radius 96/512 of the canvas)?
function inRoundedRect(x, y, size, r) {
  const nx = Math.min(Math.max(x, r), size - r);
  const ny = Math.min(Math.max(y, r), size - r);
  const dx = x - nx;
  const dy = y - ny;
  return dx * dx + dy * dy <= r * r;
}

function png(size) {
  const r = size * 0.1875; // 96/512 corner radius
  const glyph = glyphRects(size);

  const raw = Buffer.alloc(size * (size * 4 + 1));
  let o = 0;
  for (let y = 0; y < size; y++) {
    raw[o++] = 0; // filter byte: none
    for (let x = 0; x < size; x++) {
      let rgb = BG;
      let a = 255;
      if (!inRoundedRect(x + 0.5, y + 0.5, size, r)) {
        a = 0; // transparent outside the rounded tile
      } else if (
        glyph.some(
          ([gx, gy, gw, gh]) => x >= gx && x < gx + gw && y >= gy && y < gy + gh,
        )
      ) {
        rgb = GLYPH;
      }
      raw[o++] = rgb[0];
      raw[o++] = rgb[1];
      raw[o++] = rgb[2];
      raw[o++] = a;
    }
  }

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // color type: RGBA
  ihdr[10] = 0; // compression
  ihdr[11] = 0; // filter
  ihdr[12] = 0; // interlace

  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk("IHDR", ihdr),
    chunk("IDAT", deflateSync(raw)),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

for (const size of [192, 512]) {
  const out = new URL(`../public/icon-${size}.png`, import.meta.url);
  writeFileSync(out, png(size));
  console.log(`wrote ${out.pathname}`);
}
