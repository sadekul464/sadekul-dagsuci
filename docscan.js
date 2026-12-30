/*
 * docscan.js - turns a phone photo of a paper into a clean "scanned" page.
 *
 * The table around the paper is cut away and the page straightened; the paper
 * colour, shadows and yellow light become white; text, stamps and signatures
 * stay. Everything runs in the browser, nothing is uploaded.
 *
 * Use on an existing upload button (photos are cleaned before the site's own
 * "change" handler sees them):
 *
 *   <script src="docscan.js"></script>
 *   <input type="file" accept="image/*" data-docscan>          colour
 *   <input type="file" accept="image/*" data-docscan="bw">     black & white
 *
 * Or call it directly:
 *
 *   const cleanFile = await DocScan.clean(file, { mode: 'color' });
 */
(function (global) {
  'use strict';

  const DEFAULTS = {
    crop: true,        // cut away the table when the edges of the paper are clear
    mode: 'color',     // 'color' keeps stamps and signatures coloured, 'bw' is grey text on white
    maxSide: 3000,     // longest side of the result, in pixels
    quality: 0.9,      // JPEG quality
  };

  // Curve applied to (pixel / paper): at or below `black` prints black, at or above `white` prints white.
  const CURVES = {
    color: { black: 0.12, white: 0.86, gamma: 1.15 },
    bw: { black: 0.25, white: 0.8, gamma: 1.3 },
  };

  const SAMPLE_SIDE = 1024; // the paper colour is measured on a copy this big
  const CELL = 16;          // in cells this big
  const EDGE_SIDE = 512;    // the edges of the paper are found on a copy this big

  const lum = (r, g, b) => 0.299 * r + 0.587 * g + 0.114 * b;

  async function loadImage(source) {
    if (!(source instanceof Blob)) return source;
    try {
      return await createImageBitmap(source, { imageOrientation: 'from-image' });
    } catch (_) {
      // Older browsers: an <img> also honours the phone's rotation tag.
      const url = URL.createObjectURL(source);
      try {
        const img = new Image();
        img.src = url;
        await img.decode();
        return img;
      } finally {
        URL.revokeObjectURL(url);
      }
    }
  }

  function draw(image, maxSide) {
    const w = image.naturalWidth || image.width;
    const h = image.naturalHeight || image.height;
    const scale = Math.min(1, maxSide / Math.max(w, h));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(w * scale));
    canvas.height = Math.max(1, Math.round(h * scale));
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    ctx.fillStyle = '#fff'; // transparent PNGs become white paper
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
    return { canvas, ctx };
  }

  // Colour of the paper in every cell of a coarse grid, ignoring ink, photos and coloured blocks.
  function measurePaper(canvas) {
    const small = draw(canvas, SAMPLE_SIDE);
    const w = small.canvas.width;
    const h = small.canvas.height;
    const px = small.ctx.getImageData(0, 0, w, h).data;
    const cols = Math.max(1, Math.round(w / CELL));
    const rows = Math.max(1, Math.round(h / CELL));
    const n = cols * rows;
    const paper = new Float32Array(n * 3);
    const light = new Float32Array(n);

    // Brightest fifth of each cell: the paper between the letters.
    for (let cy = 0; cy < rows; cy++) {
      const y0 = Math.floor((cy * h) / rows);
      const y1 = Math.max(y0 + 1, Math.floor(((cy + 1) * h) / rows));
      for (let cx = 0; cx < cols; cx++) {
        const x0 = Math.floor((cx * w) / cols);
        const x1 = Math.max(x0 + 1, Math.floor(((cx + 1) * w) / cols));
        const hist = new Uint32Array(256);
        for (let y = y0; y < y1; y++) {
          for (let x = x0; x < x1; x++) {
            const i = (y * w + x) * 4;
            hist[lum(px[i], px[i + 1], px[i + 2]) | 0]++;
          }
        }
        let need = Math.max(1, ((x1 - x0) * (y1 - y0)) / 5);
        let cut = 255;
        while (cut > 0 && (need -= hist[cut]) > 0) cut--;
        let r = 0, g = 0, b = 0, count = 0;
        for (let y = y0; y < y1; y++) {
          for (let x = x0; x < x1; x++) {
            const i = (y * w + x) * 4;
            if ((lum(px[i], px[i + 1], px[i + 2]) | 0) < cut) continue;
            r += px[i]; g += px[i + 1]; b += px[i + 2]; count++;
          }
        }
        const c = cy * cols + cx;
        paper[c * 3] = r / count;
        paper[c * 3 + 1] = g / count;
        paper[c * 3 + 2] = b / count;
        light[c] = lum(r / count, g / count, b / count);
      }
    }

    // The page is the big bright area whose colour only changes gradually (soft shadows included).
    const share = (c, k) => paper[c * 3 + k] / (light[c] || 1);
    const tintGap = (c, tint) => Math.max(...tint.map((t, k) => Math.abs(share(c, k) - t)));
    const isPaper = brightestArea(cols, rows, light, (a, b) =>
      Math.min(light[a], light[b]) >= 0.92 * Math.max(light[a], light[b]) &&
      tintGap(a, [0, 1, 2].map((k) => share(b, k))) < 0.07);

    // Hard shadows cut the page in pieces. Take back cells that are not much darker than the page
    // would be there and have its tint, if the dark area comes in from the rim, as shadows do.
    // One with paper all around it is a photo or a coloured box.
    const tint = [0, 1, 2].map((k) => {
      const values = [];
      for (let c = 0; c < n; c++) if (isPaper[c]) values.push(share(c, k));
      values.sort((x, y) => x - y);
      return values[values.length >> 1];
    });
    const expected = paper.slice();
    fillGaps(expected, isPaper.slice(), cols, rows);
    const rim = [];
    for (let c = 0; c < n; c++) {
      if (c < cols || c >= n - cols || c % cols === 0 || c % cols === cols - 1) rim.push(c);
    }
    const seen = isPaper.slice();
    flood(cols, rows, rim, (c) => {
      if (seen[c]) return false;
      const e = lum(expected[c * 3], expected[c * 3 + 1], expected[c * 3 + 2]);
      if (light[c] >= 0.6 * e && tintGap(c, tint) < 0.18) isPaper[c] = 1;
      return (seen[c] = 1) === 1;
    });

    fillGaps(paper, isPaper, cols, rows);
    smooth(paper, cols, rows, 2);
    return { paper, cols, rows };
  }

  // Splits the grid into areas of joined cells; returns the one with the most light in it.
  function brightestArea(cols, rows, light, joined) {
    const area = new Int32Array(cols * rows).fill(-1);
    let best = -1, bestScore = -1;
    for (let start = 0; start < area.length; start++) {
      if (area[start] >= 0) continue;
      let score = 0;
      flood(cols, rows, [start], (c, from) => {
        if (area[c] >= 0 || (from >= 0 && !joined(from, c))) return false;
        area[c] = start;
        score += light[c] * light[c];
        return true;
      });
      if (score > bestScore) { bestScore = score; best = start; }
    }
    return Uint8Array.from(area, (a) => (a === best ? 1 : 0));
  }

  // Visits cells from the starts outwards, left/right/up/down, for as long as enter(cell, from) says yes.
  function flood(cols, rows, starts, enter) {
    const stack = starts.filter((c) => enter(c, -1));
    while (stack.length) {
      const c = stack.pop();
      const x = c % cols;
      if (x > 0 && enter(c - 1, c)) stack.push(c - 1);
      if (x < cols - 1 && enter(c + 1, c)) stack.push(c + 1);
      if (c >= cols && enter(c - cols, c)) stack.push(c - cols);
      if (c < cols * (rows - 1) && enter(c + cols, c)) stack.push(c + cols);
    }
  }

  // Grow the known paper colour inwards over the cells that are not paper.
  function fillGaps(paper, known, cols, rows) {
    for (;;) {
      const found = [];
      for (let y = 0; y < rows; y++) {
        for (let x = 0; x < cols; x++) {
          const c = y * cols + x;
          if (known[c]) continue;
          let r = 0, g = 0, b = 0, count = 0;
          for (let dy = -1; dy <= 1; dy++) {
            for (let dx = -1; dx <= 1; dx++) {
              const nx = x + dx, ny = y + dy;
              if (nx < 0 || ny < 0 || nx >= cols || ny >= rows) continue;
              const m = ny * cols + nx;
              if (!known[m]) continue;
              r += paper[m * 3]; g += paper[m * 3 + 1]; b += paper[m * 3 + 2]; count++;
            }
          }
          if (count) found.push(c, r / count, g / count, b / count);
        }
      }
      if (!found.length) return;
      for (let i = 0; i < found.length; i += 4) {
        const c = found[i];
        paper[c * 3] = found[i + 1];
        paper[c * 3 + 1] = found[i + 2];
        paper[c * 3 + 2] = found[i + 3];
        known[c] = 1;
      }
    }
  }

  function smooth(paper, cols, rows, times) {
    while (times--) {
      const src = paper.slice();
      for (let y = 0; y < rows; y++) {
        for (let x = 0; x < cols; x++) {
          for (let k = 0; k < 3; k++) {
            let sum = 0, count = 0;
            for (let ny = Math.max(0, y - 1); ny <= Math.min(rows - 1, y + 1); ny++) {
              for (let nx = Math.max(0, x - 1); nx <= Math.min(cols - 1, x + 1); nx++) {
                sum += src[(ny * cols + nx) * 3 + k]; count++;
              }
            }
            paper[(y * cols + x) * 3 + k] = sum / count;
          }
        }
      }
    }
  }

  function curveTable({ black, white, gamma }) {
    const table = new Uint8ClampedArray(1025); // index = pixel / paper * 1024
    for (let i = 0; i < table.length; i++) {
      const t = Math.min(1, Math.max(0, (i / 1024 - black) / (white - black)));
      table[i] = 255 * Math.pow(t, gamma);
    }
    return table;
  }

  // Calls visit(byteIndex, r, g, b) for every pixel, with r, g, b as a fraction of the paper colour there.
  function eachPixel(px, w, h, { paper, cols, rows }, visit) {
    const line = new Float32Array(cols * 3);
    for (let y = 0; y < h; y++) {
      const gy = Math.min(rows - 1, Math.max(0, ((y + 0.5) * rows) / h - 0.5));
      const top = Math.floor(gy) * cols * 3;
      const bottom = Math.min(rows - 1, Math.floor(gy) + 1) * cols * 3;
      const fy = gy - Math.floor(gy);
      for (let i = 0; i < line.length; i++) line[i] = paper[top + i] * (1 - fy) + paper[bottom + i] * fy;
      for (let x = 0; x < w; x++) {
        const gx = Math.min(cols - 1, Math.max(0, ((x + 0.5) * cols) / w - 0.5));
        const a = Math.floor(gx) * 3;
        const b = Math.min(cols - 1, Math.floor(gx) + 1) * 3;
        const fx = gx - Math.floor(gx);
        const i = (y * w + x) * 4;
        visit(i,
          Math.min(1, px[i] / Math.max(1, line[a] * (1 - fx) + line[b] * fx)),
          Math.min(1, px[i + 1] / Math.max(1, line[a + 1] * (1 - fx) + line[b + 1] * fx)),
          Math.min(1, px[i + 2] / Math.max(1, line[a + 2] * (1 - fx) + line[b + 2] * fx)));
      }
    }
  }

  function whiten(canvas, mode) {
    const w = canvas.width, h = canvas.height;
    const ctx = canvas.getContext('2d');
    const table = curveTable(CURVES[mode]);
    const image = ctx.getImageData(0, 0, w, h);
    const px = image.data;
    eachPixel(px, w, h, measurePaper(canvas), mode === 'bw'
      ? (i, r, g, b) => { px[i] = px[i + 1] = px[i + 2] = table[(lum(r, g, b) * 1024) | 0]; }
      : (i, r, g, b) => {
        px[i] = table[(r * 1024) | 0];
        px[i + 1] = table[(g * 1024) | 0];
        px[i + 2] = table[(b * 1024) | 0];
      });
    ctx.putImageData(image, 0, 0);
  }

  /*
   * The four corners of the paper (top-left, top-right, bottom-right, bottom-left) as fractions of
   * the photo, or null. A wrong cut loses part of a document, so any doubt means null.
   */
  function findPage(canvas) {
    const { canvas: small, ctx } = draw(canvas, EDGE_SIDE);
    const w = small.width, h = small.height;
    const px = ctx.getImageData(0, 0, w, h).data;
    const rel = [new Float32Array(w * h), new Float32Array(w * h), new Float32Array(w * h)];
    eachPixel(px, w, h, measurePaper(canvas), (i, r, g, b) => {
      rel[0][i >> 2] = r; rel[1][i >> 2] = g; rel[2][i >> 2] = b;
    });
    for (let k = 0; k < 3; k++) rel[k] = closeInk(rel[k], w, h, 4);

    // Everything that is not paper and can be reached from the rim of the photo is table.
    const notPaper = (c) => {
      const r = rel[0][c], g = rel[1][c], b = rel[2][c];
      return lum(r, g, b) < 0.72 || Math.max(r, g, b) - Math.min(r, g, b) > 0.22;
    };
    const rim = [];
    for (let x = 0; x < w; x++) rim.push(x, (h - 1) * w + x);
    for (let y = 1; y < h - 1; y++) rim.push(y * w, y * w + w - 1);
    const table = new Uint8Array(w * h);
    flood(w, h, rim, (c) => !table[c] && notPaper(c) && (table[c] = 1) === 1);

    const inside = Float32Array.from(table, (t) => 1 - t);
    const page = brightestArea(w, h, inside, (a, b) => table[a] === table[b]);
    let area = 0;
    const corner = [null, null, null, null];
    const reach = [-Infinity, -Infinity, -Infinity, -Infinity];
    for (let c = 0; c < page.length; c++) {
      if (!page[c]) continue;
      area++;
      const x = c % w, y = (c / w) | 0;
      [-x - y, x - y, x + y, y - x].forEach((d, k) => {
        if (d > reach[k]) { reach[k] = d; corner[k] = [x, y]; }
      });
    }
    if (area < 0.1 * w * h || area > 0.98 * w * h) return null;

    // Straight line through each side, then corners where the lines meet.
    const isPage = (x, y) => x >= 0 && y >= 0 && x < w && y < h && page[y * w + x] === 1;
    const lines = corner.map((from, k) => fitSide(from, corner[(k + 1) % 4], isPage));
    if (lines.includes(null)) return null;
    const quad = lines.map((side, k) => meet(lines[(k + 3) % 4], side));
    if (quad.some((p) => !p || p[0] < -3 || p[1] < -3 || p[0] > w + 2 || p[1] > h + 2)) return null;

    // The shape must be the page: nothing of it outside, hardly any table inside.
    const within = (x, y) => quad.every((p, k) => {
      const q = quad[(k + 1) % 4];
      return (q[0] - p[0]) * (y - p[1]) - (q[1] - p[1]) * (x - p[0]) >= 0;
    });
    let lost = 0, extra = 0;
    for (let c = 0; c < page.length; c++) {
      const inQuad = within(c % w, (c / w) | 0);
      if (page[c] && !inQuad) lost++;
      if (!page[c] && inQuad) extra++;
    }
    if (lost > 0.012 * area || extra > 0.04 * area) return null;

    // A coloured band printed across the page also ends in a straight line. A real table shows on
    // sides that touch each other, and has the same colour on all of them.
    const beyond = quad.map((p, k) => stripBeyond(p, quad[(k + 1) % 4], rel, w, h));
    const seen = beyond.filter(Boolean);
    if (seen.length < 2 || (seen.length === 2 && !beyond.some((s, k) => s && beyond[(k + 1) % 4]))) return null;
    const lights = seen.map((s) => Math.max(0.02, lum(...s)));
    if (Math.max(...lights) > 1.9 * Math.min(...lights)) return null;
    for (let k = 0; k < 3; k++) {
      const tints = seen.map((s, i) => s[k] / lights[i]);
      if (Math.max(...tints) - Math.min(...tints) > 0.35) return null;
    }
    return quad.map(([x, y]) => [x / w, y / h]);
  }

  // Largest, then smallest value nearby: thin dark things (letters, lines) vanish, edges stay put.
  function closeInk(src, w, h, reach) {
    const pass = (from, pick, step, length, lineStep, lines) => {
      const to = new Float32Array(from.length);
      for (let l = 0; l < lines; l++) {
        for (let i = 0; i < length; i++) {
          let v = from[l * lineStep + i * step];
          for (let j = Math.max(0, i - reach); j <= Math.min(length - 1, i + reach); j++) {
            v = pick(v, from[l * lineStep + j * step]);
          }
          to[l * lineStep + i * step] = v;
        }
      }
      return to;
    };
    for (const pick of [Math.max, Math.min]) {
      src = pass(pass(src, pick, 1, w, w, h), pick, w, h, 1, w);
    }
    return src;
  }

  // Finds the border of the page between two rough corners. Returns [point, direction] or null.
  function fitSide(a, b, isPage) {
    const length = Math.hypot(b[0] - a[0], b[1] - a[1]);
    if (length < 40) return null;
    const dir = [(b[0] - a[0]) / length, (b[1] - a[1]) / length];
    const out = [dir[1], -dir[0]]; // the corners run clockwise, so this points away from the page
    let points = [];
    for (let t = 0.06; t <= 0.94; t += 0.01) {
      const x = a[0] + (b[0] - a[0]) * t, y = a[1] + (b[1] - a[1]) * t;
      for (let d = 14; d >= -14; d -= 0.5) {
        if (isPage(Math.round(x + out[0] * d), Math.round(y + out[1] * d))) {
          points.push([x + out[0] * d, y + out[1] * d]);
          break;
        }
      }
    }
    const total = points.length;
    if (total < 60) return null;
    let line;
    for (let round = 0; round < 4; round++) {
      const mx = points.reduce((s, p) => s + p[0], 0) / points.length;
      const my = points.reduce((s, p) => s + p[1], 0) / points.length;
      let xx = 0, xy = 0, yy = 0;
      for (const [x, y] of points) { xx += (x - mx) ** 2; xy += (x - mx) * (y - my); yy += (y - my) ** 2; }
      const angle = 0.5 * Math.atan2(2 * xy, xx - yy);
      line = [[mx, my], [Math.cos(angle), Math.sin(angle)]];
      const near = points.filter(([x, y]) => Math.abs((x - mx) * line[1][1] - (y - my) * line[1][0]) < 2);
      if (near.length < 0.7 * total) return null; // not a straight edge
      points = near;
    }
    return line;
  }

  function meet([p, d], [q, e]) {
    const cross = d[0] * e[1] - d[1] * e[0];
    if (Math.abs(cross) < 0.5) return null; // sides less than 30 degrees apart
    const t = ((q[0] - p[0]) * e[1] - (q[1] - p[1]) * e[0]) / cross;
    return [p[0] + d[0] * t, p[1] + d[1] * t];
  }

  // Average colour just outside one side of the page, or null where the photo ends there.
  function stripBeyond(a, b, rel, w, h) {
    const length = Math.hypot(b[0] - a[0], b[1] - a[1]);
    const out = [(b[1] - a[1]) / length, (a[0] - b[0]) / length];
    const sum = [0, 0, 0];
    let count = 0, tried = 0;
    for (let t = 0.05; t <= 0.95; t += 0.01) {
      for (const d of [6, 8, 10]) {
        tried++;
        const x = Math.round(a[0] + (b[0] - a[0]) * t + out[0] * d);
        const y = Math.round(a[1] + (b[1] - a[1]) * t + out[1] * d);
        if (x < 0 || y < 0 || x >= w || y >= h) continue;
        for (let k = 0; k < 3; k++) sum[k] += rel[k][y * w + x];
        count++;
      }
    }
    return count > tried / 3 ? sum.map((s) => s / count) : null;
  }

  // Pulls the four corners out to a straight rectangle.
  function straighten(canvas, corners) {
    const sw = canvas.width, sh = canvas.height;
    const [a, b, c, d] = corners.map(([x, y]) => [x * sw, y * sh]);
    const far = (p, q) => Math.hypot(p[0] - q[0], p[1] - q[1]);
    const w = Math.round(Math.max(far(a, b), far(d, c)));
    const h = Math.round(Math.max(far(a, d), far(b, c)));

    // Perspective map from the unit square to the four corners.
    const dx1 = b[0] - c[0], dx2 = d[0] - c[0], sx = a[0] - b[0] + c[0] - d[0];
    const dy1 = b[1] - c[1], dy2 = d[1] - c[1], sy = a[1] - b[1] + c[1] - d[1];
    const det = dx1 * dy2 - dx2 * dy1;
    const g = (sx * dy2 - dx2 * sy) / det;
    const e = (dx1 * sy - sx * dy1) / det;
    const ux = b[0] - a[0] + g * b[0], vx = d[0] - a[0] + e * d[0];
    const uy = b[1] - a[1] + g * b[1], vy = d[1] - a[1] + e * d[1];

    const src = canvas.getContext('2d').getImageData(0, 0, sw, sh).data;
    const result = document.createElement('canvas');
    result.width = w;
    result.height = h;
    const ctx = result.getContext('2d', { willReadFrequently: true });
    const image = ctx.createImageData(w, h);
    const px = image.data;
    for (let y = 0; y < h; y++) {
      const v = (y + 0.5) / h;
      for (let x = 0; x < w; x++) {
        const u = (x + 0.5) / w;
        const z = g * u + e * v + 1;
        const fx = Math.min(sw - 1, Math.max(0, (ux * u + vx * v + a[0]) / z - 0.5));
        const fy = Math.min(sh - 1, Math.max(0, (uy * u + vy * v + a[1]) / z - 0.5));
        const x0 = fx | 0, y0 = fy | 0;
        const tx = fx - x0, ty = fy - y0;
        const p = (y0 * sw + x0) * 4;
        const right = x0 < sw - 1 ? 4 : 0;
        const down = y0 < sh - 1 ? sw * 4 : 0;
        const i = (y * w + x) * 4;
        for (let k = 0; k < 3; k++) {
          px[i + k] = (src[p + k] * (1 - tx) + src[p + right + k] * tx) * (1 - ty) +
            (src[p + down + k] * (1 - tx) + src[p + down + right + k] * tx) * ty;
        }
        px[i + 3] = 255;
      }
    }
    ctx.putImageData(image, 0, 0);
    return result;
  }

  // The last sliver of table or shadow along the cut.
  function whiteRim(canvas) {
    const ctx = canvas.getContext('2d');
    const line = Math.max(4, Math.round(Math.max(canvas.width, canvas.height) * 0.004));
    ctx.strokeStyle = '#fff';
    ctx.lineWidth = line * 2; // half of it falls outside the canvas
    ctx.strokeRect(0, 0, canvas.width, canvas.height);
  }

  /** Photo (File, Blob, <img> or <canvas>) in, cleaned <canvas> out. */
  async function toCanvas(source, options) {
    const o = { ...DEFAULTS, ...options };
    if (!CURVES[o.mode]) throw new Error('DocScan: unknown mode "' + o.mode + '"');
    const image = await loadImage(source);
    let { canvas } = draw(image, o.maxSide);
    if (image.close) image.close();
    const corners = o.crop ? findPage(canvas) : null;
    if (corners) canvas = straighten(canvas, corners);
    whiten(canvas, o.mode);
    if (corners) whiteRim(canvas);
    return canvas;
  }

  /** Photo in, cleaned JPEG File out (same name, .jpg). */
  async function clean(source, options) {
    const o = { ...DEFAULTS, ...options };
    const canvas = await toCanvas(source, o);
    const blob = await new Promise((done) => canvas.toBlob(done, 'image/jpeg', o.quality));
    if (!blob) throw new Error('DocScan: could not save the image');
    const name = (source.name || 'scan').replace(/\.[^.]+$/, '') + '.jpg';
    return new File([blob], name, { type: 'image/jpeg' });
  }

  // <input type="file" data-docscan>: swap the chosen photos for clean ones, then let the site carry on.
  const passing = new WeakSet(); // inputs whose cleaned files are being announced right now

  async function onPick(event) {
    const input = event.target;
    if (!(input instanceof HTMLInputElement) || input.type !== 'file' || !input.hasAttribute('data-docscan')) return;
    if (passing.has(input)) return;
    const files = [...input.files];
    if (!files.some((f) => f.type.startsWith('image/'))) return; // a PDF, or nothing chosen
    event.stopImmediatePropagation();
    if (event.type !== 'change') return;

    const mode = input.getAttribute('data-docscan') || DEFAULTS.mode;
    const result = new DataTransfer();
    input.setAttribute('aria-busy', 'true');
    for (const file of files) {
      try {
        result.items.add(file.type.startsWith('image/') ? await clean(file, { mode }) : file);
      } catch (error) {
        console.error('DocScan: sending the original photo,', file.name, error);
        result.items.add(file);
      }
    }
    input.removeAttribute('aria-busy');
    input.files = result.files;
    passing.add(input);
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.dispatchEvent(new Event('change', { bubbles: true }));
    passing.delete(input);
  }

  // On window and in the capture phase, so it runs before any handler of the page.
  global.addEventListener('input', onPick, true);
  global.addEventListener('change', onPick, true);

  global.DocScan = { clean, toCanvas };
})(window);
