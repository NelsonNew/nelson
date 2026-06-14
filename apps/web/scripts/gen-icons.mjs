// Generates the PWA raster icons (public/icon-{192,512}.png) — dependency-free,
// so the repo stays text-only and the icons are reproducible. The vector source
// of truth is public/icon.svg; this draws the same motif (a green gauge ring on
// the dark theme background) per-pixel and encodes a minimal RGBA PNG.
//
// Placeholder branding (M3 open question: "source for PWA icon assets"). Re-run
// with `pnpm --filter @open-coach/web gen-icons` after editing the geometry.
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

// Solid dark background with a centered green ring (track + ~70% arc).
const BG = [15, 23, 42];
const TRACK = [30, 41, 59];
const RING = [34, 197, 94];

function png(size) {
  const cx = size / 2;
  const cy = size / 2;
  const r = size * 0.42;
  const w = size * 0.16; // half stroke width applied below

  const raw = Buffer.alloc(size * (size * 4 + 1));
  let o = 0;
  for (let y = 0; y < size; y++) {
    raw[o++] = 0; // filter byte: none
    for (let x = 0; x < size; x++) {
      const d = Math.hypot(x - cx, y - cy);
      let rgb = BG;
      if (Math.abs(d - r) <= w / 2) {
        // angle from top, clockwise; show the front ~70% as the bright arc.
        const angle = (Math.atan2(x - cx, cy - y) + Math.PI) / (2 * Math.PI);
        rgb = angle <= 0.7 ? RING : TRACK;
      }
      raw[o++] = rgb[0];
      raw[o++] = rgb[1];
      raw[o++] = rgb[2];
      raw[o++] = 255;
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
