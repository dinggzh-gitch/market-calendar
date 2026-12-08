import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

const ICONS_DIR = path.join(process.cwd(), 'icons');
fs.mkdirSync(ICONS_DIR, { recursive: true });

// Minimal zero-dependency valid PNG encoder (RGBA)
function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c ^= buf[i];
    for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, 'ascii');
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([len, typeBuf, data, crcBuf]);
}

function renderIconPng(size) {
  const raw = Buffer.alloc((size * 4 + 1) * size);
  const bg = [15, 118, 110, 255];      // Deep Forest Teal (#0f766e)
  const card = [246, 245, 240, 255];   // Warm Stone Paper (#f6f5f0)
  const ink = [24, 24, 27, 255];       // Deep Ink (#18181b)
  const accent = [185, 28, 28, 255];   // Vermilion Signal (#b91c1c)

  const inRoundedRect = (x, y, rx, ry, rw, rh, r) => {
    if (x < rx || x >= rx + rw || y < ry || y >= ry + rh) return false;
    const cx = x < rx + r ? rx + r : (x > rx + rw - r ? rx + rw - r : x);
    const cy = y < ry + r ? ry + r : (y > ry + rh - r ? ry + rh - r : y);
    return (x - cx) ** 2 + (y - cy) ** 2 <= r ** 2;
  };

  for (let y = 0; y < size; y++) {
    const rowOff = y * (size * 4 + 1);
    raw[rowOff] = 0; // filter type None
    for (let x = 0; x < size; x++) {
      const nx = x / size;
      const ny = y / size;
      let col = bg;

      // Calendar body (white rounded card)
      if (inRoundedRect(nx, ny, 0.16, 0.22, 0.68, 0.62, 0.08)) {
        col = card;
        // Top header strip of calendar
        if (ny < 0.37) col = ink;
        // 3x2 grid dots inside calendar body
        const cols = [0.29, 0.50, 0.71];
        const rows = [0.50, 0.68];
        for (let r = 0; r < rows.length; r++) {
          for (let c = 0; c < cols.length; c++) {
            const dx = nx - cols[c];
            const dy = ny - rows[r];
            if (dx * dx + dy * dy <= 0.045 * 0.045) {
              col = (r === 0 && c === 2) ? accent : ink;
            }
          }
        }
      }
      // Two calendar binding rings at top
      if (inRoundedRect(nx, ny, 0.30, 0.13, 0.07, 0.16, 0.03) ||
          inRoundedRect(nx, ny, 0.63, 0.13, 0.07, 0.16, 0.03)) {
        col = card;
      }

      const off = rowOff + 1 + x * 4;
      raw[off] = col[0];
      raw[off + 1] = col[1];
      raw[off + 2] = col[2];
      raw[off + 3] = col[3];
    }
  }

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const idat = zlib.deflateSync(raw, { level: 9 });
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', idat),
    pngChunk('IEND', Buffer.alloc(0))
  ]);
}

const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512">
  <rect width="512" height="512" rx="96" fill="#0f766e"/>
  <rect x="82" y="112" width="348" height="318" rx="40" fill="#f6f5f0"/>
  <path d="M122 112h268a40 40 0 0 1 40 40v38H82v-38a40 40 0 0 1 40-40z" fill="#18181b"/>
  <rect x="154" y="66" width="36" height="82" rx="16" fill="#f6f5f0"/>
  <rect x="322" y="66" width="36" height="82" rx="16" fill="#f6f5f0"/>
  <circle cx="148" cy="256" r="23" fill="#18181b"/>
  <circle cx="256" cy="256" r="23" fill="#18181b"/>
  <circle cx="364" cy="256" r="23" fill="#b91c1c"/>
  <circle cx="148" cy="348" r="23" fill="#18181b"/>
  <circle cx="256" cy="348" r="23" fill="#18181b"/>
  <circle cx="364" cy="348" r="23" fill="#18181b"/>
</svg>\n`;

fs.writeFileSync(path.join(ICONS_DIR, 'icon.svg'), svg, 'utf8');
fs.writeFileSync(path.join(ICONS_DIR, 'icon-192.png'), renderIconPng(192));
fs.writeFileSync(path.join(ICONS_DIR, 'icon-512.png'), renderIconPng(512));
fs.writeFileSync(path.join(ICONS_DIR, 'apple-touch-icon.png'), renderIconPng(180));
console.log('✅ 已生成 PWA 图标：icon.svg, icon-192.png, icon-512.png, apple-touch-icon.png');
