/* Lightweight standard ISO/IEC 18004 QR Code Generator (Byte mode, ECC Level M, Versions 1-10) */
(function (global) {
  const EXP_TABLE = new Array(256);
  const LOG_TABLE = new Array(256);
  for (let i = 0; i < 8; i++) EXP_TABLE[i] = 1 << i;
  for (let i = 8; i < 256; i++) {
    EXP_TABLE[i] = EXP_TABLE[i - 4] ^ EXP_TABLE[i - 5] ^ EXP_TABLE[i - 6] ^ EXP_TABLE[i - 8];
  }
  for (let i = 0; i < 255; i++) LOG_TABLE[EXP_TABLE[i]] = i;

  function gexp(n) {
    while (n < 0) n += 255;
    while (n >= 256) n -= 255;
    return EXP_TABLE[n];
  }
  function glog(n) {
    if (n < 1) throw new Error('glog(' + n + ')');
    return LOG_TABLE[n];
  }

  function polyMul(a, b) {
    const out = new Array(a.length + b.length - 1).fill(0);
    for (let i = 0; i < a.length; i++) {
      for (let j = 0; j < b.length; j++) {
        out[i + j] ^= gexp(glog(a[i]) + glog(b[j]));
      }
    }
    return out;
  }

  function polyMod(dividend, divisor) {
    let cur = dividend.slice();
    while (cur.length >= divisor.length) {
      if (cur[0] !== 0) {
        const ratio = glog(cur[0]);
        for (let i = 0; i < divisor.length; i++) {
          cur[i] ^= gexp(glog(divisor[i]) + ratio);
        }
      }
      cur.shift();
    }
    return cur;
  }

  function getErrorCorrectPoly(ecLen) {
    let p = [1];
    for (let i = 0; i < ecLen; i++) {
      p = polyMul(p, [1, gexp(i)]);
    }
    return p;
  }

  // RS Block table for ECC Level M (Versions 1..10): [count, totalCount, dataCount, ...]
  const RS_BLOCKS_M = {
    1: [[1, 26, 16]],
    2: [[1, 44, 28]],
    3: [[1, 70, 44]],
    4: [[2, 50, 32]],
    5: [[2, 67, 43]],
    6: [[4, 43, 27]],
    7: [[4, 49, 31]],
    8: [[2, 60, 38], [2, 61, 39]],
    9: [[3, 58, 36], [2, 59, 37]],
    10: [[4, 69, 43], [1, 70, 44]],
  };

  const ALIGN_POS = {
    1: [],
    2: [6, 18],
    3: [6, 22],
    4: [6, 26],
    5: [6, 30],
    6: [6, 34],
    7: [6, 22, 38],
    8: [6, 24, 42],
    9: [6, 26, 46],
    10: [6, 28, 50],
  };

  function getBCHDigit(data) {
    let d = 0;
    while (data !== 0) {
      d++;
      data >>>= 1;
    }
    return d;
  }

  function getBCHTypeInfo(data) {
    let d = data << 10;
    const G15 = (1 << 10) | (1 << 8) | (1 << 5) | (1 << 4) | (1 << 2) | (1 << 1) | 1;
    const G15_MASK = (1 << 14) | (1 << 12) | (1 << 10) | (1 << 4) | (1 << 1);
    while (getBCHDigit(d) - getBCHDigit(G15) >= 0) {
      d ^= G15 << (getBCHDigit(d) - getBCHDigit(G15));
    }
    return ((data << 10) | d) ^ G15_MASK;
  }

  function getBCHTypeNumber(data) {
    let d = data << 12;
    const G18 = (1 << 12) | (1 << 11) | (1 << 10) | (1 << 9) | (1 << 8) | (1 << 5) | (1 << 2) | 1;
    while (getBCHDigit(d) - getBCHDigit(G18) >= 0) {
      d ^= G18 << (getBCHDigit(d) - getBCHDigit(G18));
    }
    return (data << 12) | d;
  }

  function utf8Bytes(str) {
    return Array.from(new TextEncoder().encode(String(str || '')));
  }

  function pickVersion(byteLen) {
    for (let v = 1; v <= 10; v++) {
      const blocks = RS_BLOCKS_M[v];
      let totalData = 0;
      for (const [cnt, , dc] of blocks) totalData += cnt * dc;
      const headerBits = 4 + (v < 10 ? 8 : 16);
      if (Math.ceil((headerBits + byteLen * 8) / 8) <= totalData) return v;
    }
    throw new Error('URL too long for QR V1-10');
  }

  function createDataBytes(version, bytes) {
    const blocks = [];
    for (const [cnt, tc, dc] of RS_BLOCKS_M[version]) {
      for (let i = 0; i < cnt; i++) blocks.push({ totalCount: tc, dataCount: dc });
    }
    const totalDataCount = blocks.reduce((s, b) => s + b.dataCount, 0);

    const bits = [];
    const put = (num, len) => {
      for (let i = len - 1; i >= 0; i--) bits.push((num >>> i) & 1);
    };
    put(4, 4); // Byte mode
    put(bytes.length, version < 10 ? 8 : 16);
    for (const b of bytes) put(b, 8);
    // Terminator
    for (let i = 0; i < 4 && bits.length < totalDataCount * 8; i++) bits.push(0);
    while (bits.length % 8 !== 0) bits.push(0);

    const dataBytes = [];
    for (let i = 0; i < bits.length; i += 8) {
      let val = 0;
      for (let j = 0; j < 8; j++) val = (val << 1) | bits[i + j];
      dataBytes.push(val);
    }
    let padToggle = true;
    while (dataBytes.length < totalDataCount) {
      dataBytes.push(padToggle ? 0xec : 0x11);
      padToggle = !padToggle;
    }

    let offset = 0;
    const dcData = [];
    const ecData = [];
    let maxDc = 0;
    let maxEc = 0;

    for (const blk of blocks) {
      const dc = dataBytes.slice(offset, offset + blk.dataCount);
      offset += blk.dataCount;
      const ecLen = blk.totalCount - blk.dataCount;
      const rsPoly = getErrorCorrectPoly(ecLen);
      const raw = dc.concat(new Array(ecLen).fill(0));
      const mod = polyMod(raw, rsPoly);
      const ec = new Array(ecLen).fill(0);
      for (let i = 0; i < ecLen; i++) {
        const modIdx = i + mod.length - ecLen;
        ec[i] = modIdx >= 0 ? mod[modIdx] : 0;
      }
      dcData.push(dc);
      ecData.push(ec);
      maxDc = Math.max(maxDc, dc.length);
      maxEc = Math.max(maxEc, ec.length);
    }

    const finalBytes = [];
    for (let i = 0; i < maxDc; i++) {
      for (const dc of dcData) if (i < dc.length) finalBytes.push(dc[i]);
    }
    for (let i = 0; i < maxEc; i++) {
      for (const ec of ecData) if (i < ec.length) finalBytes.push(ec[i]);
    }
    return finalBytes;
  }

  function maskFn(pattern, r, c) {
    switch (pattern) {
      case 0: return (r + c) % 2 === 0;
      case 1: return r % 2 === 0;
      case 2: return c % 3 === 0;
      case 3: return (r + c) % 3 === 0;
      case 4: return (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0;
      case 5: return ((r * c) % 2) + ((r * c) % 3) === 0;
      case 6: return (((r * c) % 2) + ((r * c) % 3)) % 2 === 0;
      case 7: return (((r * c) % 3) + ((r + c) % 2)) % 2 === 0;
      default: return false;
    }
  }

  function buildMatrix(version, dataBytes, maskPattern) {
    const size = version * 4 + 17;
    const mod = Array.from({ length: size }, () => new Array(size).fill(null));

    const placeFinder = (row, col) => {
      for (let r = -1; r <= 7; r++) {
        if (row + r < 0 || row + r >= size) continue;
        for (let c = -1; c <= 7; c++) {
          if (col + c < 0 || col + c >= size) continue;
          const dark = (r >= 0 && r <= 6 && (c === 0 || c === 6)) ||
            (c >= 0 && c <= 6 && (r === 0 || r === 6)) ||
            (r >= 2 && r <= 4 && c >= 2 && c <= 4);
          mod[row + r][col + c] = dark;
        }
      }
    };

    placeFinder(0, 0);
    placeFinder(size - 7, 0);
    placeFinder(0, size - 7);

    // Alignment patterns
    const pos = ALIGN_POS[version];
    for (let i = 0; i < pos.length; i++) {
      for (let j = 0; j < pos.length; j++) {
        const row = pos[i];
        const col = pos[j];
        if (mod[row][col] !== null) continue;
        for (let r = -2; r <= 2; r++) {
          for (let c = -2; c <= 2; c++) {
            mod[row + r][col + c] = (Math.abs(r) === 2 || Math.abs(c) === 2 || (r === 0 && c === 0));
          }
        }
      }
    }

    // Timing patterns
    for (let i = 8; i < size - 8; i++) {
      if (mod[i][6] === null) mod[i][6] = i % 2 === 0;
      if (mod[6][i] === null) mod[6][i] = i % 2 === 0;
    }

    // Format info (ECC Level M = 00)
    const fmtBits = getBCHTypeInfo((0 << 3) | maskPattern);
    for (let i = 0; i < 15; i++) {
      const bit = ((fmtBits >>> i) & 1) === 1;
      if (i < 6) mod[i][8] = bit;
      else if (i < 8) mod[i + 1][8] = bit;
      else mod[size - 15 + i][8] = bit;

      if (i < 8) mod[8][size - i - 1] = bit;
      else if (i < 9) mod[8][15 - i] = bit;
      else mod[8][15 - i - 1] = bit;
    }
    mod[size - 8][8] = true;

    // Version info for >= 7
    if (version >= 7) {
      const vBits = getBCHTypeNumber(version);
      for (let i = 0; i < 18; i++) {
        const bit = ((vBits >>> i) & 1) === 1;
        mod[Math.floor(i / 3)][(i % 3) + size - 11] = bit;
        mod[(i % 3) + size - 11][Math.floor(i / 3)] = bit;
      }
    }

    // Map data bits
    let inc = -1;
    let row = size - 1;
    let bitIdx = 7;
    let byteIdx = 0;
    for (let col = size - 1; col > 0; col -= 2) {
      if (col === 6) col--;
      for (;;) {
        for (let c = 0; c < 2; c++) {
          if (mod[row][col - c] === null) {
            let dark = false;
            if (byteIdx < dataBytes.length) {
              dark = ((dataBytes[byteIdx] >>> bitIdx) & 1) === 1;
            }
            if (maskFn(maskPattern, row, col - c)) dark = !dark;
            mod[row][col - c] = dark;
            bitIdx--;
            if (bitIdx === -1) {
              byteIdx++;
              bitIdx = 7;
            }
          }
        }
        row += inc;
        if (row < 0 || row >= size) {
          row -= inc;
          inc = -inc;
          break;
        }
      }
    }
    return mod;
  }

  function penaltyScore(mod) {
    const n = mod.length;
    let score = 0;
    for (let r = 0; r < n; r++) {
      let run = 1;
      for (let c = 1; c < n; c++) {
        if (mod[r][c] === mod[r][c - 1]) run++;
        else { if (run >= 5) score += 3 + (run - 5); run = 1; }
      }
      if (run >= 5) score += 3 + (run - 5);
    }
    for (let c = 0; c < n; c++) {
      let run = 1;
      for (let r = 1; r < n; r++) {
        if (mod[r][c] === mod[r - 1][c]) run++;
        else { if (run >= 5) score += 3 + (run - 5); run = 1; }
      }
      if (run >= 5) score += 3 + (run - 5);
    }
    for (let r = 0; r < n - 1; r++) {
      for (let c = 0; c < n - 1; c++) {
        const v = mod[r][c];
        if (v === mod[r][c + 1] && v === mod[r + 1][c] && v === mod[r + 1][c + 1]) score += 3;
      }
    }
    let dark = 0;
    for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) if (mod[r][c]) dark++;
    const ratio = Math.abs((dark * 100) / (n * n) - 50) / 5;
    score += Math.floor(ratio) * 10;
    return score;
  }

  function generateQRMatrix(text) {
    const bytes = utf8Bytes(text);
    const version = pickVersion(bytes.length);
    const dataBytes = createDataBytes(version, bytes);
    let bestMat = null;
    let bestScore = Infinity;
    for (let m = 0; m < 8; m++) {
      const mat = buildMatrix(version, dataBytes, m);
      const sc = penaltyScore(mat);
      if (sc < bestScore) {
        bestScore = sc;
        bestMat = mat;
      }
    }
    return bestMat;
  }

  function drawQRToCanvas(canvas, text, opts = {}) {
    const matrix = generateQRMatrix(text);
    const size = opts.size || 240;
    const quiet = opts.quiet ?? 4;
    const fg = opts.fg || '#3B2316';
    const bg = opts.bg || '#FFFDF9';
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, size, size);
    const count = matrix.length + quiet * 2;
    const cell = size / count;
    ctx.fillStyle = fg;
    for (let r = 0; r < matrix.length; r++) {
      for (let c = 0; c < matrix.length; c++) {
        if (matrix[r][c]) {
          ctx.fillRect(Math.floor((c + quiet) * cell), Math.floor((r + quiet) * cell), Math.ceil(cell), Math.ceil(cell));
        }
      }
    }
    return matrix;
  }

  global.YunbianQR = { generateQRMatrix, drawQRToCanvas };
})(typeof window !== 'undefined' ? window : globalThis);
