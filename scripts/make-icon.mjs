// 生成一张 512x512 的源图标（纯手写 PNG，不依赖任何图形库）
import { deflateSync } from "node:zlib";
import { writeFileSync, mkdirSync } from "node:fs";

const W = 512, H = 512;
const px = Buffer.alloc(W * H * 3);

function set(x, y, r, g, b) {
  const i = (y * W + x) * 3;
  px[i] = r; px[i + 1] = g; px[i + 2] = b;
}
function rect(x0, y0, x1, y1, r, g, b) {
  for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) if (x >= 0 && x < W && y >= 0 && y < H) set(x, y, r, g, b);
}

// 背景：深色圆角块
for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
  const m = 40, rr = 96;
  const cx = Math.min(Math.max(x, m + rr), W - m - rr);
  const cy = Math.min(Math.max(y, m + rr), H - m - rr);
  const d = Math.hypot(x - cx, y - cy);
  if (d <= rr) set(x, y, 14, 17, 22);
  else set(x, y, 0, 0, 0);
}
// 四个已归位的小方块
const cells = [[130, 130], [290, 130], [130, 290], [290, 290]];
for (const [x, y] of cells) rect(x, y, x + 92, y + 92, 59, 130, 246);
// 第一个方块改成亮色，像「正在整理」
rect(130, 130, 222, 222, 230, 237, 243);

const raw = Buffer.alloc((W * 3 + 1) * H);
for (let y = 0; y < H; y++) {
  raw[y * (W * 3 + 1)] = 0;
  px.copy(raw, y * (W * 3 + 1) + 1, y * W * 3, (y + 1) * W * 3);
}

const crcTable = (() => {
  const t = new Int32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c;
  }
  return t;
})();
function crc32(buf) {
  let c = -1;
  for (let i = 0; i < buf.length; i++) c = crcTable[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ -1) >>> 0;
}
function chunk(type, data) {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, "ascii"), data]);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(body));
  return Buffer.concat([len, body, crc]);
}
const ihdr = Buffer.alloc(13);
ihdr.writeUInt32BE(W, 0); ihdr.writeUInt32BE(H, 4);
ihdr[8] = 8; ihdr[9] = 2; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;

const png = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  chunk("IHDR", ihdr),
  chunk("IDAT", deflateSync(raw, { level: 9 })),
  chunk("IEND", Buffer.alloc(0)),
]);

mkdirSync("assets", { recursive: true });
writeFileSync("assets/icon-source.png", png);
console.log("wrote assets/icon-source.png", png.length, "bytes");
