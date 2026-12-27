// 生成 512x512 的源图标（纯手写 RGBA PNG，不依赖图形库）
// 设计：蓝紫渐变的圆角方块（面板）里，四块白色圆角小方块整齐归位 —— 像桌面图标被「整理好」
// 4x 超采样后缩小，边缘平滑；圆角外部透明
import { deflateSync } from "node:zlib";
import { writeFileSync, mkdirSync } from "node:fs";

const S = 512; // 最终尺寸
const K = 4; // 超采样倍数
const W = S * K;
const H = S * K;

function clamp(v, a, b) { return v < a ? a : v > b ? b : v; }
function mix(a, b, t) { return a + (b - a) * t; }

// 圆角矩形的有符号距离（<0 在内部），返回覆盖度 0..1
function insideRoundRect(x, y, x0, y0, x1, y1, r) {
  const cx = clamp(x, x0 + r, x1 - r);
  const cy = clamp(y, y0 + r, y1 - r);
  return Math.hypot(x - cx, y - cy) <= r;
}

const buf = Buffer.alloc(W * H * 4, 0);

function paint(x0, y0, x1, y1, r, colorAt) {
  const pad = 2;
  const xs = Math.max(0, Math.floor(x0 - pad)), xe = Math.min(W, Math.ceil(x1 + pad));
  const ys = Math.max(0, Math.floor(y0 - pad)), ye = Math.min(H, Math.ceil(y1 + pad));
  for (let y = ys; y < ye; y++) {
    for (let x = xs; x < xe; x++) {
      const px = x + 0.5, py = y + 0.5;
      if (!insideRoundRect(px, py, x0, y0, x1, y1, r)) continue;
      const c = colorAt(px, py);
      const i = (y * W + x) * 4;
      // 简单 alpha 混合（src over）
      const a = c[3] / 255;
      const da = buf[i + 3] / 255;
      const oa = a + da * (1 - a);
      if (oa === 0) continue;
      for (let k = 0; k < 3; k++) {
        buf[i + k] = Math.round((c[k] * a + buf[i + k] * da * (1 - a)) / oa);
      }
      buf[i + 3] = Math.round(oa * 255);
    }
  }
}

// 1) 背景：圆角方块 + 垂直渐变（#4d8dff → #2a4fd6，带一点右下暗角）
const m = 26 * K, rad = 112 * K;
paint(m, m, W - m, H - m, rad, (x, y) => {
  const t = (y - m) / (H - 2 * m);
  const diag = (x + y - 2 * m) / (2 * (W - 2 * m));
  let r = mix(79, 34, clamp(t * 1.15, 0, 1));
  let g = mix(141, 79, clamp(t * 1.15, 0, 1));
  let b = mix(251, 214, clamp(t * 1.15, 0, 1));
  const shade = 1 - 0.10 * clamp(diag - 0.45, 0, 1) * 2;
  r *= shade; g *= shade; b *= shade;
  return [r, g, b, 255];
});

// 2) 顶部一道很淡的高光弧（玻璃感）
paint(m + 6 * K, m + 6 * K, W - m - 6 * K, H - m - 6 * K, (rad - 6 * K), (x, y) => {
  const t = (y - m) / (H - 2 * m);
  const a = t < 0.42 ? Math.round(46 * (1 - t / 0.42)) : 0;
  return [255, 255, 255, a];
});

// 3) 四块归位的小方块（2x2），白 + 微透明层次
const tile = 118 * K, gap = 26 * K;
const gx0 = (W - (tile * 2 + gap)) / 2;
const gy0 = (H - (tile * 2 + gap)) / 2;
const tiles = [
  [gx0, gy0, 255, 255, 255, 248],
  [gx0 + tile + gap, gy0, 255, 255, 255, 225],
  [gx0, gy0 + tile + gap, 255, 255, 255, 225],
  [gx0 + tile + gap, gy0 + tile + gap, 255, 255, 255, 190],
];
for (const [tx, ty, r, g, b, a] of tiles) {
  // 轻微投影
  paint(tx + 2 * K, ty + 6 * K, tx + tile + 2 * K, ty + tile + 6 * K, 26 * K, () => [10, 20, 70, 46]);
  paint(tx, ty, tx + tile, ty + tile, 26 * K, () => [r, g, b, a]);
}

// 4) 缩小：KxK 盒式平均
const out = Buffer.alloc(S * S * 4);
for (let y = 0; y < S; y++) {
  for (let x = 0; x < S; x++) {
    let r = 0, g = 0, b = 0, a = 0;
    for (let dy = 0; dy < K; dy++) {
      for (let dx = 0; dx < K; dx++) {
        const i = ((y * K + dy) * W + (x * K + dx)) * 4;
        const al = buf[i + 3];
        r += buf[i] * al; g += buf[i + 1] * al; b += buf[i + 2] * al; a += al;
      }
    }
    const o = (y * S + x) * 4;
    if (a === 0) continue;
    out[o] = Math.round(r / a);
    out[o + 1] = Math.round(g / a);
    out[o + 2] = Math.round(b / a);
    out[o + 3] = Math.round(a / (K * K));
  }
}

// 5) 写 PNG（RGBA）
const raw = Buffer.alloc((S * 4 + 1) * S);
for (let y = 0; y < S; y++) {
  raw[y * (S * 4 + 1)] = 0;
  out.copy(raw, y * (S * 4 + 1) + 1, y * S * 4, (y + 1) * S * 4);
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
function crc32(b) {
  let c = -1;
  for (let i = 0; i < b.length; i++) c = crcTable[(c ^ b[i]) & 0xff] ^ (c >>> 8);
  return (c ^ -1) >>> 0;
}
function chunk(type, data) {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, "ascii"), data]);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(body));
  return Buffer.concat([len, body, crc]);
}
const ihdr = Buffer.alloc(13);
ihdr.writeUInt32BE(S, 0); ihdr.writeUInt32BE(S, 4);
ihdr[8] = 8; ihdr[9] = 6; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0; // 8bit RGBA

const png = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  chunk("IHDR", ihdr),
  chunk("IDAT", deflateSync(raw, { level: 9 })),
  chunk("IEND", Buffer.alloc(0)),
]);

mkdirSync("assets", { recursive: true });
writeFileSync("assets/icon-source.png", png);
console.log("wrote assets/icon-source.png", png.length, "bytes");
