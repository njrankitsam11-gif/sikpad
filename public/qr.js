// Compact zero-dependency QR Code (Byte mode, ECC-L, Versions 1-4) -> SVG string
// Supports URLs up to 78 ASCII characters (plenty for http://192.168.x.x:8765)

const EC_BLOCKS = [
  null,
  { size: 21, data: 19, ec: 7 },  // V1
  { size: 25, data: 34, ec: 10 }, // V2
  { size: 29, data: 55, ec: 15 }, // V3
  { size: 33, data: 80, ec: 20 }, // V4
];

const ALIGN_POS = [null, [], [6, 18], [6, 22], [6, 26]];

const GF_EXP = new Uint8Array(512);
const GF_LOG = new Uint8Array(256);
(() => {
  let x = 1;
  for (let i = 0; i < 255; i++) {
    GF_EXP[i] = x;
    GF_LOG[x] = i;
    x <<= 1;
    if (x & 0x100) x ^= 0x11d;
  }
  for (let i = 255; i < 512; i++) GF_EXP[i] = GF_EXP[i - 255];
})();

function gfMul(a, b) {
  return a === 0 || b === 0 ? 0 : GF_EXP[GF_LOG[a] + GF_LOG[b]];
}

function rsGeneratorPoly(ecCount) {
  let poly = [1];
  for (let i = 0; i < ecCount; i++) {
    const next = new Array(poly.length + 1).fill(0);
    for (let j = 0; j < poly.length; j++) {
      next[j] ^= poly[j];
      next[j + 1] ^= gfMul(poly[j], GF_EXP[i]);
    }
    poly = next;
  }
  return poly;
}

function rsEncode(data, ecCount) {
  const gen = rsGeneratorPoly(ecCount);
  const res = new Uint8Array(data.length + ecCount);
  res.set(data);
  for (let i = 0; i < data.length; i++) {
    const factor = res[i];
    if (factor !== 0) {
      for (let j = 0; j < gen.length; j++) {
        res[i + j] ^= gfMul(gen[j], factor);
      }
    }
  }
  return res.slice(data.length);
}

function makeCodewords(text, version) {
  const { data: dataLen, ec: ecLen } = EC_BLOCKS[version];
  const bytes = new TextEncoder().encode(text);
  const bits = [];
  const pushBits = (val, len) => {
    for (let i = len - 1; i >= 0; i--) bits.push((val >> i) & 1);
  };
  pushBits(0b0100, 4); // Byte mode
  pushBits(bytes.length, 8);
  for (const b of bytes) pushBits(b, 8);
  const maxBits = dataLen * 8;
  pushBits(0, Math.min(4, maxBits - bits.length));
  while (bits.length % 8 !== 0) bits.push(0);
  const codewords = [];
  for (let i = 0; i < bits.length; i += 8) {
    let byte = 0;
    for (let j = 0; j < 8; j++) byte = (byte << 1) | bits[i + j];
    codewords.push(byte);
  }
  const pads = [0xec, 0x11];
  for (let i = 0; codewords.length < dataLen; i++) codewords.push(pads[i % 2]);
  const ec = rsEncode(codewords, ecLen);
  return [...codewords, ...ec];
}

function placeFinder(grid, fixed, r0, c0) {
  for (let dr = -1; dr <= 7; dr++) {
    for (let dc = -1; dc <= 7; dc++) {
      const r = r0 + dr, c = c0 + dc;
      if (r < 0 || c < 0 || r >= grid.length || c >= grid.length) continue;
      const inBox = dr >= 0 && dr <= 6 && dc >= 0 && dc <= 6;
      const val = inBox && (dr === 0 || dr === 6 || dc === 0 || dc === 6 || (dr >= 2 && dr <= 4 && dc >= 2 && dc <= 4));
      grid[r][c] = val ? 1 : 0;
      fixed[r][c] = true;
    }
  }
}

function placeAlignment(grid, fixed, r0, c0) {
  for (let dr = -2; dr <= 2; dr++) {
    for (let dc = -2; dc <= 2; dc++) {
      const val = Math.abs(dr) === 2 || Math.abs(dc) === 2 || (dr === 0 && dc === 0);
      grid[r0 + dr][c0 + dc] = val ? 1 : 0;
      fixed[r0 + dr][c0 + dc] = true;
    }
  }
}

function drawFormat(grid, maskId) {
  // ECC-L (01) + maskId (3 bits) -> 15-bit BCH + mask 0x5412
  const data = (0b01 << 3) | maskId;
  let rem = data << 10;
  const gen = 0x537;
  for (let i = 14; i >= 10; i--) {
    if ((rem >> i) & 1) rem ^= gen << (i - 10);
  }
  const bits = ((data << 10) | rem) ^ 0x5412;
  const n = grid.length;
  for (let i = 0; i < 15; i++) {
    const bit = (bits >> (14 - i)) & 1;
    // Around top-left
    if (i < 6) grid[8][i] = bit;
    else if (i < 8) grid[8][i + 1] = bit;
    else if (i === 8) grid[7][8] = bit;
    else grid[14 - i][8] = bit;
    // Split bottom-left / top-right
    if (i < 7) grid[n - 1 - i][8] = bit;
    else grid[8][n - 15 + i] = bit;
  }
}

export function renderQrSvg(text, sizePx = 220) {
  let version = 1;
  while (version <= 4 && text.length > EC_BLOCKS[version].data - 2) version++;
  if (version > 4) return '';

  const n = EC_BLOCKS[version].size;
  const grid = Array.from({ length: n }, () => new Uint8Array(n));
  const fixed = Array.from({ length: n }, () => new Array(n).fill(false));

  placeFinder(grid, fixed, 0, 0);
  placeFinder(grid, fixed, 0, n - 7);
  placeFinder(grid, fixed, n - 7, 0);

  for (let i = 8; i < n - 8; i++) {
    grid[6][i] = i % 2 === 0 ? 1 : 0;
    grid[i][6] = i % 2 === 0 ? 1 : 0;
    fixed[6][i] = fixed[i][6] = true;
  }

  const align = ALIGN_POS[version];
  for (const r of align) {
    for (const c of align) {
      if (!fixed[r][c]) placeAlignment(grid, fixed, r, c);
    }
  }

  grid[n - 8][8] = 1;
  fixed[n - 8][8] = true;

  // Reserve format info cells
  for (let i = 0; i < 9; i++) {
    fixed[8][i] = fixed[i][8] = true;
    if (i < 8) fixed[8][n - 1 - i] = fixed[n - 1 - i][8] = true;
  }

  const codewords = makeCodewords(text, version);
  const allBits = [];
  for (const cw of codewords) {
    for (let b = 7; b >= 0; b--) allBits.push((cw >> b) & 1);
  }

  let bitIdx = 0;
  let up = true;
  for (let col = n - 1; col >= 1; col -= 2) {
    if (col === 6) col--;
    for (let i = 0; i < n; i++) {
      const r = up ? n - 1 - i : i;
      for (let dc = 0; dc < 2; dc++) {
        const c = col - dc;
        if (!fixed[r][c]) {
          const bit = bitIdx < allBits.length ? allBits[bitIdx++] : 0;
          // Mask 0: (r + c) % 2 === 0
          grid[r][c] = bit ^ ((r + c) % 2 === 0 ? 1 : 0);
        }
      }
    }
    up = !up;
  }

  drawFormat(grid, 0);

  let rects = '';
  for (let r = 0; r < n; r++) {
    for (let c = 0; c < n; c++) {
      if (grid[r][c]) rects += `<rect x="${c + 2}" y="${r + 2}" width="1" height="1"/>`;
    }
  }
  const vb = n + 4;
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${vb} ${vb}" width="${sizePx}" height="${sizePx}" role="img" aria-label="QR code to open controller on iPhone or iPad"><rect width="${vb}" height="${vb}" fill="#fff"/><g fill="#000">${rects}</g></svg>`;
}
