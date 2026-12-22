import { parentPort, isMainThread } from 'node:worker_threads';

/**
 * Pure Node/TypedArray real-time visual perception engine.
 * Domain-agnostic sensors: template (with optional rotation bank), motion,
 * region (fill/change/settled), static occupancy mask, and scroll estimation.
 */

function clamp(v, lo, hi) { return v < lo ? lo : v > hi ? hi : v; }

function parseColor(c) {
  if (!c) return null;
  if (typeof c === 'object' && Number.isFinite(c.r) && Number.isFinite(c.g) && Number.isFinite(c.b)) {
    return { r: clamp(c.r, 0, 255), g: clamp(c.g, 0, 255), b: clamp(c.b, 0, 255) };
  }
  if (typeof c !== 'string') return null;
  const s = c.trim();
  const hex6 = /^#([0-9a-f]{6})$/i.exec(s);
  if (hex6) {
    const n = parseInt(hex6[1], 16);
    return { r: (n >> 16) & 255, g: (n >> 8) & 255, b: n & 255 };
  }
  const hex3 = /^#([0-9a-f]{3})$/i.exec(s);
  if (hex3) {
    const h = hex3[1];
    return { r: parseInt(h[0] + h[0], 16), g: parseInt(h[1] + h[1], 16), b: parseInt(h[2] + h[2], 16) };
  }
  const rgb = /^rgba?\(\s*(\d+(?:\.\d+)?)\s*,\s*(\d+(?:\.\d+)?)\s*,\s*(\d+(?:\.\d+)?)/i.exec(s);
  if (rgb) {
    return { r: clamp(Number(rgb[1]), 0, 255), g: clamp(Number(rgb[2]), 0, 255), b: clamp(Number(rgb[3]), 0, 255) };
  }
  return null;
}

function downscaleGray2x(gray, fw, fh) {
  const hw = Math.max(1, fw >> 1);
  const hh = Math.max(1, fh >> 1);
  const out = new Uint8Array(hw * hh);
  for (let y = 0; y < hh; y++) {
    const r0 = (y * 2) * fw;
    const r1 = (y * 2 + 1) * fw;
    const dst = y * hw;
    for (let x = 0; x < hw; x++) {
      const sx = x * 2;
      out[dst + x] = (gray[r0 + sx] + gray[r0 + sx + 1] + gray[r1 + sx] + gray[r1 + sx + 1]) >> 2;
    }
  }
  return { gray: out, w: hw, h: hh };
}

export function bgraToGrayAndDownscale(bgra, srcW, srcH, targetW, roi) {
  const rx = roi ? clamp(Math.floor(roi.x), 0, srcW - 1) : 0;
  const ry = roi ? clamp(Math.floor(roi.y), 0, srcH - 1) : 0;
  const rw = roi ? clamp(Math.floor(roi.width), 1, srcW - rx) : srcW;
  const rh = roi ? clamp(Math.floor(roi.height), 1, srcH - ry) : srcH;
  const scale = rw > targetW ? targetW / rw : 1;
  const w = Math.max(1, Math.round(rw * scale));
  const h = Math.max(1, Math.round(rh * scale));
  const gray = new Uint8Array(w * h);
  const invScale = 1 / scale;
  for (let y = 0; y < h; y++) {
    const sy = Math.min(srcH - 1, ry + Math.floor(y * invScale));
    const rowOff = sy * srcW * 4;
    const dstOff = y * w;
    for (let x = 0; x < w; x++) {
      const sx = Math.min(srcW - 1, rx + Math.floor(x * invScale));
      const p = rowOff + sx * 4;
      // BGRA -> luminance (Rec.601)
      gray[dstOff + x] = (bgra[p + 2] * 77 + bgra[p + 1] * 150 + bgra[p] * 29) >> 8;
    }
  }
  return { gray, w, h, scale, roi: { x: rx, y: ry, width: rw, height: rh } };
}

function rotatePatch(src, w, h, angleRad) {
  const out = new Uint8Array(w * h);
  const cx = (w - 1) / 2, cy = (h - 1) / 2;
  const cos = Math.cos(-angleRad), sin = Math.sin(-angleRad);
  for (let y = 0; y < h; y++) {
    const dy = y - cy;
    for (let x = 0; x < w; x++) {
      const dx = x - cx;
      const sx = Math.round(dx * cos - dy * sin + cx);
      const sy = Math.round(dx * sin + dy * cos + cy);
      out[y * w + x] = (sx >= 0 && sx < w && sy >= 0 && sy < h) ? src[sy * w + sx] : 0;
    }
  }
  return out;
}

function normalizeTemplate(patch, w, h, circularMask = false) {
  const n = w * h;
  const cx = (w - 1) / 2, cy = (h - 1) / 2;
  const rSq = Math.pow(Math.min(w, h) * 0.5, 2);
  let mask = null;
  let count = n;
  let sum = 0;
  if (circularMask) {
    mask = new Uint8Array(n);
    count = 0;
    for (let y = 0; y < h; y++) {
      const dy = y - cy;
      for (let x = 0; x < w; x++) {
        const dx = x - cx;
        const i = y * w + x;
        if (dx * dx + dy * dy <= rSq) {
          mask[i] = 1;
          sum += patch[i];
          count++;
        }
      }
    }
  } else {
    for (let i = 0; i < n; i++) sum += patch[i];
  }
  const mean = sum / (count || 1);
  const norm = new Float32Array(n);
  let sq = 0;
  for (let i = 0; i < n; i++) {
    if (mask && !mask[i]) { norm[i] = 0; continue; }
    const v = patch[i] - mean;
    norm[i] = v;
    sq += v * v;
  }
  const denom = Math.sqrt(sq) || 1;
  for (let i = 0; i < n; i++) norm[i] /= denom;
  return { norm, mask, count: count || 1, w, h, variance: sq / (count || 1) };
}

function buildTemplateSpec(gray, frameW, frameH, spec) {
  const rx = clamp(Math.round(spec.rect.x), 0, frameW - 1);
  const ry = clamp(Math.round(spec.rect.y), 0, frameH - 1);
  const rw = clamp(Math.round(spec.rect.width), 4, frameW - rx);
  const rh = clamp(Math.round(spec.rect.height), 4, frameH - ry);
  // Cap template patch size for <2ms matching
  const maxDim = spec.rotatable ? 24 : 28;
  const tScale = Math.max(rw, rh) > maxDim ? maxDim / Math.max(rw, rh) : 1;
  const tw = Math.max(4, Math.round(rw * tScale));
  const th = Math.max(4, Math.round(rh * tScale));
  const patch = new Uint8Array(tw * th);
  for (let y = 0; y < th; y++) {
    const sy = ry + Math.min(rh - 1, Math.floor(y / tScale));
    for (let x = 0; x < tw; x++) {
      const sx = rx + Math.min(rw - 1, Math.floor(x / tScale));
      patch[y * tw + x] = gray[sy * frameW + sx];
    }
  }
  const bank = [];
  if (spec.rotatable) {
    const steps = 24;
    for (let i = 0; i < steps; i++) {
      const angleDeg = (i * 360) / steps;
      const rot = rotatePatch(patch, tw, th, (angleDeg * Math.PI) / 180);
      bank.push({ angleDeg, ...normalizeTemplate(rot, tw, th, true) });
    }
  } else {
    bank.push({ angleDeg: 0, ...normalizeTemplate(patch, tw, th, false) });
  }
  // Build 2x downscaled coarse bank for fast full-frame scanning
  let halfSpec = null;
  if (rw >= 12 && rh >= 12) {
    const halfSrcW = Math.max(4, rw >> 1);
    const halfSrcH = Math.max(4, rh >> 1);
    const hMax = spec.rotatable ? 12 : 14;
    const hScale = Math.max(halfSrcW, halfSrcH) > hMax ? hMax / Math.max(halfSrcW, halfSrcH) : 1;
    const htw = Math.max(4, Math.round(halfSrcW * hScale));
    const hth = Math.max(4, Math.round(halfSrcH * hScale));
    const hPatch = new Uint8Array(htw * hth);
    for (let y = 0; y < hth; y++) {
      const sy = Math.min(th - 1, Math.floor((y * th) / hth));
      for (let x = 0; x < htw; x++) {
        const sx = Math.min(tw - 1, Math.floor((x * tw) / htw));
        hPatch[y * htw + x] = patch[sy * tw + sx];
      }
    }
    const halfBank = [];
    if (spec.rotatable) {
      for (const idx of [0, 6, 12, 18]) {
        const angleDeg = (idx * 360) / 24;
        const rot = rotatePatch(hPatch, htw, hth, (angleDeg * Math.PI) / 180);
        halfBank.push({ idx, angleDeg, ...normalizeTemplate(rot, htw, hth, true) });
      }
    } else {
      halfBank.push({ idx: 0, angleDeg: 0, ...normalizeTemplate(hPatch, htw, hth, false) });
    }
    halfSpec = { srcW: halfSrcW, srcH: halfSrcH, tScale: hScale, bank: halfBank };
  }
  return {
    name: spec.name,
    rotatable: Boolean(spec.rotatable),
    threshold: typeof spec.threshold === 'number' ? spec.threshold : 0.62,
    maxInstances: Math.min(20, Math.max(1, spec.maxInstances || 6)),
    srcW: rw,
    srcH: rh,
    tScale,
    tw,
    th,
    bank,
    halfSpec,
    prevTracks: [],
    nextTrackId: 1,
  };
}

function nccScore(gray, fw, x0, y0, tmpl, tScale) {
  const { norm, mask, count, w, h } = tmpl;
  const n = count || (w * h);
  let sum = 0, sumSq = 0, dot = 0;
  const inv = 1 / tScale;
  if (mask) {
    for (let y = 0; y < h; y++) {
      const row = (y0 + Math.floor(y * inv)) * fw;
      const tRow = y * w;
      for (let x = 0; x < w; x++) {
        const ti = tRow + x;
        if (!mask[ti]) continue;
        const v = gray[row + x0 + Math.floor(x * inv)];
        sum += v;
        sumSq += v * v;
        dot += v * norm[ti];
      }
    }
  } else {
    for (let y = 0; y < h; y++) {
      const row = (y0 + Math.floor(y * inv)) * fw;
      const tRow = y * w;
      for (let x = 0; x < w; x++) {
        const v = gray[row + x0 + Math.floor(x * inv)];
        sum += v;
        sumSq += v * v;
        dot += v * norm[tRow + x];
      }
    }
  }
  const mean = sum / n;
  const variance = sumSq - n * mean * mean;
  if (variance < 16) return 0;
  return dot / Math.sqrt(variance);
}

function matchTemplate(gray, fw, fh, tpl, dtSec, getHalfFrame) {
  const maxX = fw - tpl.srcW;
  const maxY = fh - tpl.srcH;
  if (maxX <= 0 || maxY <= 0) return [];
  const step = Math.max(2, Math.min(4, Math.floor(Math.min(tpl.srcW, tpl.srcH) / 6)));
  const minDistSq = Math.pow(Math.min(tpl.srcW, tpl.srcH) * 0.6, 2);
  const selected = [];

  const refineCandidate = (cx0, cy0, initIdx, radius) => {
    let bestX = clamp(cx0, 0, maxX), bestY = clamp(cy0, 0, maxY);
    let bestScore = -1, bestIdx = initIdx;
    const xLo = Math.max(0, bestX - radius), xHi = Math.min(maxX, bestX + radius);
    const yLo = Math.max(0, bestY - radius), yHi = Math.min(maxY, bestY + radius);
    for (let y = yLo; y <= yHi; y += 1) {
      for (let x = xLo; x <= xHi; x += 1) {
        const s = nccScore(gray, fw, x, y, tpl.bank[initIdx], tpl.tScale);
        if (s > bestScore) { bestScore = s; bestX = x; bestY = y; }
      }
    }
    let bestAngle = tpl.bank[bestIdx].angleDeg;
    if (tpl.rotatable) {
      for (let i = 0; i < tpl.bank.length; i++) {
        const s = nccScore(gray, fw, bestX, bestY, tpl.bank[i], tpl.tScale);
        if (s > bestScore) { bestScore = s; bestIdx = i; bestAngle = tpl.bank[i].angleDeg; }
      }
    }
    return { x: bestX, y: bestY, score: bestScore, angleDeg: bestAngle, idx: bestIdx };
  };

  // Phase 1: Fast track-local search around previous tracks (<2ms)
  if (tpl.prevTracks.length > 0) {
    const searchRad = 24;
    const localStep = 2;
    for (const prev of tpl.prevTracks) {
      if (selected.length >= tpl.maxInstances) break;
      const predX = clamp(Math.round(prev.x + prev.vx * dtSec), 0, maxX);
      const predY = clamp(Math.round(prev.y + prev.vy * dtSec), 0, maxY);
      const prevIdx = tpl.rotatable ? Math.round(((prev.angleDeg || 0) / 360) * tpl.bank.length) % tpl.bank.length : 0;
      const probeIndices = tpl.rotatable
        ? [prevIdx, (prevIdx + 1) % tpl.bank.length, (prevIdx + tpl.bank.length - 1) % tpl.bank.length, (prevIdx + 6) % tpl.bank.length]
        : [0];
      let best = -1, bx = predX, by = predY, bIdx = prevIdx;
      const xLo = Math.max(0, predX - searchRad), xHi = Math.min(maxX, predX + searchRad);
      const yLo = Math.max(0, predY - searchRad), yHi = Math.min(maxY, predY + searchRad);
      for (let y = yLo; y <= yHi; y += localStep) {
        for (let x = xLo; x <= xHi; x += localStep) {
          for (const idx of probeIndices) {
            const s = nccScore(gray, fw, x, y, tpl.bank[idx], tpl.tScale);
            if (s > best) { best = s; bx = x; by = y; bIdx = idx; }
          }
        }
      }
      if (best >= tpl.threshold * 0.8) {
        const ref = refineCandidate(bx, by, bIdx, localStep);
        if (ref.score >= tpl.threshold && !selected.some(s => (s.x - ref.x) ** 2 + (s.y - ref.y) ** 2 < minDistSq)) {
          selected.push({
            x: ref.x, y: ref.y, w: tpl.srcW, h: tpl.srcH,
            cx: ref.x + tpl.srcW / 2, cy: ref.y + tpl.srcH / 2,
            angleDeg: ref.angleDeg, score: Number(ref.score.toFixed(3)),
          });
        }
      }
    }
  }

  // Phase 2: 2x downscaled coarse full-frame scan when no track found (or seeking more instances)
  if (selected.length === 0) {
    const rawHits = [];
    if (tpl.halfSpec && fw >= 32 && fh >= 32) {
      const hf = getHalfFrame();
      const hs = tpl.halfSpec;
      const hMaxX = hf.w - hs.srcW;
      const hMaxY = hf.h - hs.srcH;
      const hStep = Math.max(2, Math.min(3, Math.floor(Math.min(hs.srcW, hs.srcH) / 4)));
      if (hMaxX > 0 && hMaxY > 0) {
        for (let y = 0; y <= hMaxY; y += hStep) {
          for (let x = 0; x <= hMaxX; x += hStep) {
            let best = -1, bestIdx = 0;
            for (const b of hs.bank) {
              const s = nccScore(hf.gray, hf.w, x, y, b, hs.tScale);
              if (s > best) { best = s; bestIdx = b.idx; }
            }
            if (best >= tpl.threshold * 0.72) {
              rawHits.push({ x: x * 2, y: y * 2, score: best, idx: bestIdx });
            }
          }
        }
      }
    } else {
      const coarseIndices = tpl.rotatable ? [0, 6, 12, 18] : [0];
      for (let y = 0; y <= maxY; y += step) {
        for (let x = 0; x <= maxX; x += step) {
          let best = -1, bestIdx = 0;
          for (const idx of coarseIndices) {
            const s = nccScore(gray, fw, x, y, tpl.bank[idx], tpl.tScale);
            if (s > best) { best = s; bestIdx = idx; }
          }
          if (best >= tpl.threshold * 0.85) {
            rawHits.push({ x, y, score: best, idx: bestIdx });
          }
        }
      }
    }
    rawHits.sort((a, b) => b.score - a.score);
    const maxCandidates = Math.max(12, tpl.maxInstances * 5);
    const tested = [];
    const suppressDistSq = minDistSq * 0.5;
    let refinedCount = 0;
    for (let c = 0; c < rawHits.length && refinedCount < maxCandidates; c++) {
      const hit = rawHits[c];
      if (selected.length >= tpl.maxInstances) break;
      if (selected.some(s => (s.x - hit.x) ** 2 + (s.y - hit.y) ** 2 < minDistSq)) continue;
      if (tested.some(t => (t.x - hit.x) ** 2 + (t.y - hit.y) ** 2 < suppressDistSq)) continue;
      tested.push(hit);
      refinedCount++;
      const ref = refineCandidate(hit.x, hit.y, hit.idx, Math.max(4, step + 1));
      if (ref.score >= tpl.threshold && !selected.some(s => (s.x - ref.x) ** 2 + (s.y - ref.y) ** 2 < minDistSq)) {
        selected.push({
          x: ref.x, y: ref.y, w: tpl.srcW, h: tpl.srcH,
          cx: ref.x + tpl.srcW / 2, cy: ref.y + tpl.srcH / 2,
          angleDeg: ref.angleDeg, score: Number(ref.score.toFixed(3)),
        });
      }
    }
  }

  // Associate with previous frame tracks for velocity (1-to-1 greedy so IDs stay unique)
  const usedPrev = new Set();
  const tracked = selected.map((det) => {
    let bestPrev = null, bestD = 80 * 80;
    for (const p of tpl.prevTracks) {
      if (usedPrev.has(p.id)) continue;
      const d = (p.cx - det.cx) ** 2 + (p.cy - det.cy) ** 2;
      if (d < bestD) { bestD = d; bestPrev = p; }
    }
    if (bestPrev) usedPrev.add(bestPrev.id);
    const vx = bestPrev && dtSec > 0 ? (det.cx - bestPrev.cx) / dtSec : 0;
    const vy = bestPrev && dtSec > 0 ? (det.cy - bestPrev.cy) / dtSec : 0;
    return {
      id: bestPrev ? bestPrev.id : `${tpl.name}_${tpl.nextTrackId++}`,
      ...det,
      vx: Math.round(vx * 10) / 10,
      vy: Math.round(vy * 10) / 10,
      speed: Math.round(Math.hypot(vx, vy) * 10) / 10,
    };
  });
  tpl.prevTracks = tracked;
  return tracked;
}

function detectMotion(prevGray, gray, fw, fh, opts, prevBlobs, dtSec, allocId, shiftX = 0, shiftY = 0) {
  if (!prevGray || prevGray.length !== gray.length) return [];
  const threshold = opts.threshold ?? 24;
  const cell = opts.cellSize ?? 8;
  const gw = Math.ceil(fw / cell), gh = Math.ceil(fh / cell);
  const grid = new Uint8Array(gw * gh);
  const sx = Math.round(shiftX) || 0;
  const sy = Math.round(shiftY) || 0;
  const yStart = Math.max(0, sy);
  const yEnd = Math.min(fh, fh + sy);
  const xStart = Math.max(0, sx);
  const xEnd = Math.min(fw, fw + sx);
  for (let y = yStart; y < yEnd; y++) {
    const gy = (y / cell) | 0;
    const row = y * fw;
    const prevRow = (y - sy) * fw;
    for (let x = xStart; x < xEnd; x++) {
      if (Math.abs(gray[row + x] - prevGray[prevRow + (x - sx)]) >= threshold) {
        grid[gy * gw + ((x / cell) | 0)] = 1;
      }
    }
  }
  const visited = new Uint8Array(gw * gh);
  const blobs = [];
  const minCells = opts.minCells ?? 2;
  for (let gy = 0; gy < gh; gy++) {
    for (let gx = 0; gx < gw; gx++) {
      const idx = gy * gw + gx;
      if (!grid[idx] || visited[idx]) continue;
      const stack = [idx];
      visited[idx] = 1;
      let minX = gx, maxX = gx, minY = gy, maxY = gy, count = 0;
      while (stack.length) {
        const cur = stack.pop();
        const cx = cur % gw, cy = (cur / gw) | 0;
        count++;
        if (cx < minX) minX = cx; if (cx > maxX) maxX = cx;
        if (cy < minY) minY = cy; if (cy > maxY) maxY = cy;
        for (const [nx, ny] of [[cx - 1, cy], [cx + 1, cy], [cx, cy - 1], [cx, cy + 1]]) {
          if (nx >= 0 && nx < gw && ny >= 0 && ny < gh) {
            const ni = ny * gw + nx;
            if (grid[ni] && !visited[ni]) { visited[ni] = 1; stack.push(ni); }
          }
        }
      }
      if (count >= minCells) {
        const x = minX * cell, y = minY * cell;
        const w = Math.min(fw - x, (maxX - minX + 1) * cell);
        const h = Math.min(fh - y, (maxY - minY + 1) * cell);
        blobs.push({ x, y, w, h, cx: x + w / 2, cy: y + h / 2, area: count * cell * cell });
      }
    }
  }
  blobs.sort((a, b) => b.area - a.area);
  const usedPrev = new Set();
  return blobs.slice(0, opts.maxBlobs ?? 16).map((b) => {
    let bestPrev = null, bestD = 64 * 64;
    for (const p of prevBlobs) {
      if (usedPrev.has(p.id)) continue;
      const d = (p.cx - b.cx) ** 2 + (p.cy - b.cy) ** 2;
      if (d < bestD) { bestD = d; bestPrev = p; }
    }
    if (bestPrev) usedPrev.add(bestPrev.id);
    const vx = bestPrev && dtSec > 0 ? (b.cx - bestPrev.cx) / dtSec : 0;
    const vy = bestPrev && dtSec > 0 ? (b.cy - bestPrev.cy) / dtSec : 0;
    return {
      id: bestPrev ? bestPrev.id : allocId(),
      ...b,
      vx: Math.round(vx * 10) / 10,
      vy: Math.round(vy * 10) / 10,
      speed: Math.round(Math.hypot(vx, vy) * 10) / 10,
    };
  });
}

function detectColorBlobs(bgra, srcW, srcH, effRoi, scale, fw, fh, spec, dtSec) {
  const target = spec.rgb;
  if (!target) return [];
  const tolSq = (spec.tolerance ?? 65) ** 2;
  const cell = spec.cellSize ?? 6;
  const gw = Math.ceil(fw / cell), gh = Math.ceil(fh / cell);
  const grid = new Uint8Array(gw * gh);
  const invScale = 1 / scale;
  const sampleStep = 2;
  for (let y = 0; y < fh; y += sampleStep) {
    const sy = Math.min(srcH - 1, effRoi.y + Math.floor(y * invScale));
    const row = sy * srcW * 4;
    const gy = (y / cell) | 0;
    for (let x = 0; x < fw; x += sampleStep) {
      const sx = Math.min(srcW - 1, effRoi.x + Math.floor(x * invScale));
      const p = row + sx * 4;
      const dr = bgra[p + 2] - target.r;
      const dg = bgra[p + 1] - target.g;
      const db = bgra[p] - target.b;
      if (dr * dr + dg * dg + db * db <= tolSq) {
        grid[gy * gw + ((x / cell) | 0)] = 1;
      }
    }
  }
  const visited = new Uint8Array(gw * gh);
  const blobs = [];
  const minCells = spec.minCells ?? 1;
  const maxCells = spec.maxCells ?? 4000;
  for (let gy = 0; gy < gh; gy++) {
    for (let gx = 0; gx < gw; gx++) {
      const idx = gy * gw + gx;
      if (!grid[idx] || visited[idx]) continue;
      const stack = [idx];
      visited[idx] = 1;
      let minX = gx, maxX = gx, minY = gy, maxY = gy, count = 0;
      while (stack.length) {
        const cur = stack.pop();
        const cx = cur % gw, cy = (cur / gw) | 0;
        count++;
        if (cx < minX) minX = cx; if (cx > maxX) maxX = cx;
        if (cy < minY) minY = cy; if (cy > maxY) maxY = cy;
        for (const [nx, ny] of [[cx - 1, cy], [cx + 1, cy], [cx, cy - 1], [cx, cy + 1]]) {
          if (nx >= 0 && nx < gw && ny >= 0 && ny < gh) {
            const ni = ny * gw + nx;
            if (grid[ni] && !visited[ni]) { visited[ni] = 1; stack.push(ni); }
          }
        }
      }
      if (count >= minCells && count <= maxCells) {
        const x = minX * cell, y = minY * cell;
        const w = Math.min(fw - x, (maxX - minX + 1) * cell);
        const h = Math.min(fh - y, (maxY - minY + 1) * cell);
        blobs.push({ x, y, w, h, cx: x + w / 2, cy: y + h / 2, area: count * cell * cell });
      }
    }
  }
  blobs.sort((a, b) => b.area - a.area);
  const usedPrev = new Set();
  const tracked = blobs.slice(0, spec.maxBlobs ?? 8).map((b) => {
    let bestPrev = null, bestD = 64 * 64;
    for (const p of spec.prevBlobs) {
      if (usedPrev.has(p.id)) continue;
      const d = (p.cx - b.cx) ** 2 + (p.cy - b.cy) ** 2;
      if (d < bestD) { bestD = d; bestPrev = p; }
    }
    if (bestPrev) usedPrev.add(bestPrev.id);
    const vx = bestPrev && dtSec > 0 ? (b.cx - bestPrev.cx) / dtSec : 0;
    const vy = bestPrev && dtSec > 0 ? (b.cy - bestPrev.cy) / dtSec : 0;
    return {
      id: bestPrev ? bestPrev.id : `${spec.name}_${spec.nextId++}`,
      ...b,
      vx: Math.round(vx * 10) / 10,
      vy: Math.round(vy * 10) / 10,
      speed: Math.round(Math.hypot(vx, vy) * 10) / 10,
    };
  });
  spec.prevBlobs = tracked;
  return tracked;
}

function measureRegion(bgra, srcW, srcH, reg, tsMs) {
  const rx = clamp(Math.floor(reg.rect.x), 0, srcW - 1);
  const ry = clamp(Math.floor(reg.rect.y), 0, srcH - 1);
  const rw = clamp(Math.floor(reg.rect.width), 1, srcW - rx);
  const rh = clamp(Math.floor(reg.rect.height), 1, srcH - ry);
  let sumR = 0, sumG = 0, sumB = 0, count = 0;
  const sampleStep = Math.max(1, Math.floor(Math.min(rw, rh) / 16));
  const sig = [];
  for (let y = ry; y < ry + rh; y += sampleStep) {
    const row = y * srcW * 4;
    for (let x = rx; x < rx + rw; x += sampleStep) {
      const p = row + x * 4;
      const b = bgra[p], g = bgra[p + 1], r = bgra[p + 2];
      sumR += r; sumG += g; sumB += b; count++;
      sig.push((r * 77 + g * 150 + b * 29) >> 8);
    }
  }
  const meanR = Math.round(sumR / (count || 1));
  const meanG = Math.round(sumG / (count || 1));
  const meanB = Math.round(sumB / (count || 1));
  const lum = Math.round((meanR * 77 + meanG * 150 + meanB * 29) / 256);

  let delta = 0;
  if (reg.prevSig && reg.prevSig.length === sig.length) {
    let diff = 0;
    for (let i = 0; i < sig.length; i++) diff += Math.abs(sig[i] - reg.prevSig[i]);
    delta = Number((diff / (sig.length || 1)).toFixed(2));
  }
  reg.prevSig = sig;
  const changeThreshold = reg.changeThreshold ?? 2.0;
  if (delta >= changeThreshold || !reg.lastChangedTs) reg.lastChangedTs = tsMs;
  const settledMs = Math.max(0, tsMs - reg.lastChangedTs);

  // Optional directional bar fillRatio (0..1)
  let fillRatio = null;
  if (reg.kind === 'bar') {
    const dir = reg.direction || 'ltr';
    const horiz = dir === 'ltr' || dir === 'rtl';
    const bins = horiz ? rw : rh;
    const minLum = reg.minActiveLuminance ?? 60;
    const hint = parseColor(reg.activeColor);
    let activeBins = 0;
    for (let i = 0; i < bins; i++) {
      const sx = horiz ? rx + i : rx + ((rw / 2) | 0);
      const sy = horiz ? ry + ((rh / 2) | 0) : ry + i;
      const p = (sy * srcW + sx) * 4;
      const b = bgra[p], g = bgra[p + 1], r = bgra[p + 2];
      const pxLum = (r * 77 + g * 150 + b * 29) >> 8;
      let active = pxLum >= minLum;
      if (hint) {
        const dist = Math.hypot(r - hint.r, g - hint.g, b - hint.b);
        active = dist <= (reg.colorTolerance ?? 90);
      }
      if (active) activeBins++;
    }
    fillRatio = Number((activeBins / (bins || 1)).toFixed(3));
  }
  return {
    name: reg.name,
    meanColor: { r: meanR, g: meanG, b: meanB },
    luminance: lum,
    delta,
    changed: delta >= changeThreshold,
    settledMs,
    ...(fillRatio !== null ? { fillRatio } : {}),
  };
}

function updateOccupancyMask(gray, fw, fh, maskState) {
  const gw = maskState.gridW || 48;
  const gh = maskState.gridH || 36;
  const cw = fw / gw, ch = fh / gh;
  const blocked = new Uint8Array(gw * gh);
  const edgeThreshold = maskState.edgeThreshold ?? 28;
  for (let gy = 0; gy < gh; gy++) {
    const y0 = Math.floor(gy * ch), y1 = Math.min(fh - 3, Math.floor((gy + 1) * ch));
    for (let gx = 0; gx < gw; gx++) {
      const x0 = Math.floor(gx * cw), x1 = Math.min(fw - 3, Math.floor((gx + 1) * cw));
      let edgeSum = 0, samples = 0;
      for (let y = y0; y <= y1; y += 2) {
        const row = y * fw;
        const row2 = (y + 2) * fw;
        for (let x = x0; x <= x1; x += 2) {
          const g = gray[row + x];
          edgeSum += Math.abs(g - gray[row + x + 2]) + Math.abs(g - gray[row2 + x]);
          samples++;
        }
      }
      if (samples > 0 && (edgeSum / samples) >= edgeThreshold) blocked[gy * gw + gx] = 1;
    }
  }
  maskState.gridW = gw;
  maskState.gridH = gh;
  maskState.blocked = blocked;
  let blockedCount = 0;
  for (let i = 0; i < blocked.length; i++) if (blocked[i]) blockedCount++;
  return { gridW: gw, gridH: gh, blockedCount, totalCells: blocked.length, blockedRatio: Number((blockedCount / blocked.length).toFixed(3)), blocked };
}

function estimateScroll(prevGray, gray, fw, fh, scrollState) {
  if (!prevGray || prevGray.length !== gray.length) return { dx: 0, dy: 0, panX: scrollState.panX, panY: scrollState.panY };
  const maxShift = 10;
  const margin = maxShift + 8;
  if (fw <= margin * 2 || fh <= margin * 2) return { dx: 0, dy: 0, panX: scrollState.panX, panY: scrollState.panY };
  let bestDx = 0, bestDy = 0, bestErr = Infinity;
  for (let dy = -maxShift; dy <= maxShift; dy += 2) {
    for (let dx = -maxShift; dx <= maxShift; dx += 2) {
      let err = 0, n = 0;
      for (let y = margin; y < fh - margin; y += 8) {
        const rowA = y * fw;
        const rowB = (y + dy) * fw;
        for (let x = margin; x < fw - margin; x += 8) {
          err += Math.abs(prevGray[rowA + x] - gray[rowB + x + dx]);
          n++;
        }
      }
      const avg = err / (n || 1);
      if (avg < bestErr) { bestErr = avg; bestDx = dx; bestDy = dy; }
    }
  }
  scrollState.panX += bestDx;
  scrollState.panY += bestDy;
  return { dx: bestDx, dy: bestDy, panX: scrollState.panX, panY: scrollState.panY };
}

export class VisionPipeline {
  constructor({ targetWidth = 480 } = {}) {
    this.targetWidth = targetWidth;
    this.roi = null;
    this.templates = new Map();
    this.regions = new Map();
    this.colors = new Map();
    this.motionOpts = null;
    this.maskOpts = null;
    this.scrollOpts = null;
    this.prevGray = null;
    this.prevMotion = [];
    this.nextMotionId = 1;
    this.scrollState = { panX: 0, panY: 0 };
    this.lastFrame = null;
    this.lastState = null;
    this.frameCount = 0;
    this.lastTsMs = 0;
  }

  configure({ roi, templates, regions, colors, motion, mask, scroll } = {}) {
    if (roi !== undefined) this.roi = roi;
    if (motion !== undefined) this.motionOpts = motion ? (typeof motion === 'object' ? motion : {}) : null;
    if (mask !== undefined) this.maskOpts = mask ? (typeof mask === 'object' ? { ...mask } : {}) : null;
    if (scroll !== undefined) {
      this.scrollOpts = scroll ? (typeof scroll === 'object' ? scroll : {}) : null;
      this.scrollState = { panX: 0, panY: 0 };
    }
    if (Array.isArray(regions)) {
      this.regions.clear();
      for (const r of regions) if (r?.name && r?.rect) this.regions.set(r.name, { ...r });
    }
    if (Array.isArray(colors)) {
      this.colors.clear();
      for (const c of colors) {
        const rgb = parseColor(c?.color);
        if (c?.name && rgb) {
          this.colors.set(c.name, { ...c, rgb, prevBlobs: [], nextId: 1 });
        }
      }
    }
    if (Array.isArray(templates) && this.lastFrame) {
      this.templates.clear();
      const dpr = this.lastFrame.dpr || 1;
      const { gray, w, h, scale, roi: effRoi } = this.lastFrame.downscaled;
      for (const t of templates) {
        if (!t?.name || !t?.rect) continue;
        // Convert template rect from CSS pixel coords into downscaled ROI coords
        const localRect = {
          x: (t.rect.x * dpr - effRoi.x) * scale,
          y: (t.rect.y * dpr - effRoi.y) * scale,
          width: t.rect.width * dpr * scale,
          height: t.rect.height * dpr * scale,
        };
        this.templates.set(t.name, buildTemplateSpec(gray, w, h, { ...t, rect: localRect }));
      }
    }
  }

  processFrame({ bgra, width, height, tsMs, dpr = 1 }) {
    const t0 = performance.now();
    const srcRoi = this.roi ? {
      x: this.roi.x * dpr, y: this.roi.y * dpr,
      width: this.roi.width * dpr, height: this.roi.height * dpr,
    } : null;
    const downscaled = bgraToGrayAndDownscale(bgra, width, height, this.targetWidth, srcRoi);
    const { gray, w, h, scale, roi: effRoi } = downscaled;
    const dtSec = this.lastTsMs > 0 ? Math.max(0.001, (tsMs - this.lastTsMs) / 1000) : 0;
    const toCssX = px => Math.round(((px / scale) + effRoi.x) / dpr * 10) / 10;
    const toCssY = py => Math.round(((py / scale) + effRoi.y) / dpr * 10) / 10;
    const toCssS = v => Math.round((v / scale) / dpr * 10) / 10;

    let halfFrame = null;
    const getHalfFrame = () => {
      if (!halfFrame) halfFrame = downscaleGray2x(gray, w, h);
      return halfFrame;
    };

    const templatesOut = {};
    for (const [name, tpl] of this.templates) {
      const hits = matchTemplate(gray, w, h, tpl, dtSec, getHalfFrame);
      templatesOut[name] = hits.map(hit => ({
        id: hit.id,
        x: toCssX(hit.x), y: toCssY(hit.y),
        w: toCssS(hit.w), h: toCssS(hit.h),
        cx: toCssX(hit.cx), cy: toCssY(hit.cy),
        vx: toCssS(hit.vx), vy: toCssS(hit.vy),
        speed: toCssS(hit.speed),
        angleDeg: hit.angleDeg,
        score: hit.score,
      }));
    }

    // Compute camera scroll BEFORE motion so ego-motion can be subtracted from frame diffs
    const scrollOut = this.scrollOpts ? estimateScroll(this.prevGray, gray, w, h, this.scrollState) : null;
    let motionShiftX = 0, motionShiftY = 0;
    if (this.motionOpts && this.motionOpts.compensateScroll !== false) {
      const sc = scrollOut || estimateScroll(this.prevGray, gray, w, h, { panX: 0, panY: 0 });
      motionShiftX = sc.dx || 0;
      motionShiftY = sc.dy || 0;
    }

    let motionOut = [];
    if (this.motionOpts) {
      const blobs = detectMotion(this.prevGray, gray, w, h, this.motionOpts, this.prevMotion, dtSec, () => `motion_${this.nextMotionId++}`, motionShiftX, motionShiftY);
      this.prevMotion = blobs;
      motionOut = blobs.map(b => ({
        id: b.id,
        x: toCssX(b.x), y: toCssY(b.y), w: toCssS(b.w), h: toCssS(b.h),
        cx: toCssX(b.cx), cy: toCssY(b.cy),
        vx: toCssS(b.vx), vy: toCssS(b.vy), speed: toCssS(b.speed),
        area: Math.round(b.area / (scale * scale * dpr * dpr)),
      }));
    }

    const colorsOut = {};
    for (const [name, spec] of this.colors) {
      const blobs = detectColorBlobs(bgra, width, height, effRoi, scale, w, h, spec, dtSec);
      colorsOut[name] = blobs.map(b => ({
        id: b.id,
        x: toCssX(b.x), y: toCssY(b.y), w: toCssS(b.w), h: toCssS(b.h),
        cx: toCssX(b.cx), cy: toCssY(b.cy),
        vx: toCssS(b.vx), vy: toCssS(b.vy), speed: toCssS(b.speed),
        area: Math.round(b.area / (scale * scale * dpr * dpr)),
      }));
    }

    const regionsOut = {};
    for (const [name, reg] of this.regions) {
      const scaledReg = {
        ...reg,
        rect: { x: reg.rect.x * dpr, y: reg.rect.y * dpr, width: reg.rect.width * dpr, height: reg.rect.height * dpr },
      };
      regionsOut[name] = measureRegion(bgra, width, height, scaledReg, tsMs);
      reg.prevSig = scaledReg.prevSig;
      reg.lastChangedTs = scaledReg.lastChangedTs;
    }

    const maskOut = this.maskOpts ? updateOccupancyMask(gray, w, h, this.maskOpts) : null;

    this.prevGray = gray;
    this.lastTsMs = tsMs;
    this.frameCount++;
    this.lastFrame = { width, height, dpr, downscaled };
    const latencyMs = Number((performance.now() - t0).toFixed(2));
    const cssRoi = {
      x: Math.round((effRoi.x / dpr) * 10) / 10,
      y: Math.round((effRoi.y / dpr) * 10) / 10,
      width: Math.round((effRoi.width / dpr) * 10) / 10,
      height: Math.round((effRoi.height / dpr) * 10) / 10,
    };
    this.lastState = {
      frame: this.frameCount,
      tsMs,
      latencyMs,
      roi: cssRoi,
      templates: templatesOut,
      motion: motionOut,
      ...(this.colors.size ? { colors: colorsOut } : {}),
      regions: regionsOut,
      ...(maskOut ? { mask: maskOut } : {}),
      ...(scrollOut ? { scroll: scrollOut } : {}),
    };
    return this.lastState;
  }

  lineClear(x1, y1, x2, y2) {
    if (!this.maskOpts?.blocked || !this.lastFrame) return true;
    const { dpr, downscaled: { w, h, scale, roi: effRoi } } = this.lastFrame;
    const { gridW, gridH, blocked } = this.maskOpts;
    const toGx = cx => clamp(Math.floor((((cx * dpr - effRoi.x) * scale) / w) * gridW), 0, gridW - 1);
    const toGy = cy => clamp(Math.floor((((cy * dpr - effRoi.y) * scale) / h) * gridH), 0, gridH - 1);
    const gx1 = toGx(x1), gy1 = toGy(y1), gx2 = toGx(x2), gy2 = toGy(y2);
    const steps = Math.max(Math.abs(gx2 - gx1), Math.abs(gy2 - gy1), 1);
    for (let i = 1; i < steps; i++) {
      const gx = Math.round(gx1 + ((gx2 - gx1) * i) / steps);
      const gy = Math.round(gy1 + ((gy2 - gy1) * i) / steps);
      if (blocked[gy * gridW + gx]) return false;
    }
    return true;
  }
}

if (!isMainThread && parentPort) {
  const pipeline = new VisionPipeline();
  parentPort.on('message', (msg) => {
    try {
      if (msg.type === 'configure') {
        pipeline.configure(msg.config);
        parentPort.postMessage({ type: 'configured', reqId: msg.reqId });
      } else if (msg.type === 'frame') {
        const bgra = new Uint8Array(msg.buffer);
        const state = pipeline.processFrame({ bgra, width: msg.width, height: msg.height, tsMs: msg.tsMs, dpr: msg.dpr });
        parentPort.postMessage({ type: 'state', state });
      } else if (msg.type === 'lineClear') {
        const clear = pipeline.lineClear(msg.x1, msg.y1, msg.x2, msg.y2);
        parentPort.postMessage({ type: 'lineClear', reqId: msg.reqId, clear });
      }
    } catch (error) {
      parentPort.postMessage({ type: 'error', reqId: msg.reqId, message: String(error?.message || error) });
    }
  });
}
