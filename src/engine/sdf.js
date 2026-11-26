// Signed-distance primitives (positive inside, in local units) and shape rasterization.
import { createRaster, blurFloat } from './raster.js';
import { lutAt } from './profile.js';

export function ellipseDist(u, v, a, b) {
  if (a <= 0 || b <= 0) return -1e9;
  const r = Math.sqrt(u * u / (a * a) + v * v / (b * b));
  if (r < 1e-6) return Math.min(a, b);
  const g = Math.sqrt(u * u / (a * a * a * a) + v * v / (b * b * b * b)) / r;
  return (1 - r) / g;
}
export function rectDist(u, v, a, b, rc) {
  const qx = Math.abs(u) - (a - rc), qy = Math.abs(v) - (b - rc);
  const ox = Math.max(qx, 0), oy = Math.max(qy, 0);
  return -(Math.hypot(ox, oy) + Math.min(Math.max(qx, qy), 0) - rc);
}
// Distances for a rect/ellipse of size w x h with an optional ring/frame thickness (px, measured inward
// from the outer edge; 0 = solid) and corner radius:
// [distance inside the outer edge, distance inside the ring from the inner edge (Infinity when solid)].
// The hole is the outer outline offset inward by `ring`, so the band is the same thickness all round:
// a rect hole is a rect inset by `ring` with its corner radius reduced by `ring` (sharp once that hits 0);
// an ellipse hole is an ellipse with both semi-axes reduced by `ring`.
export function shapeDists(shape, w, h, ring, corner, u, v) {
  const a = w / 2, b = h / 2;
  const hole = ring > 0 && ring < Math.min(a, b);
  if (shape === 'ellipse') return [ellipseDist(u, v, a, b), hole ? -ellipseDist(u, v, a - ring, b - ring) : Infinity];
  const rc = Math.min(Math.max(corner, 0), a, b);
  return [rectDist(u, v, a, b, rc), hole ? -rectDist(u, v, a - ring, b - ring, Math.max(0, rc - ring)) : Infinity];
}
export function shapeDist(shape, w, h, ring, corner, u, v) { const [o, i] = shapeDists(shape, w, h, ring, corner, u, v); return Math.min(o, i); }
// Half of the band available to a profile: half the ring thickness, or the half-size of a solid shape.
export function shapeHalfBand(w, h, ring) { const m = Math.min(w, h) / 2; return Math.max(1e-6, ring > 0 && ring < m ? ring / 2 : m); }
// Convert the pre-2026-10 inner ratio (hole size as a fraction of the outer size) to a ring thickness in px.
export function ringFromInnerRatio(w, h, inner) { return inner > 0 ? Math.round(Math.min(w, h) / 2 * (1 - inner) * 100) / 100 : 0; }

export const PROFILES = { flat: 'Flat', linear: 'Linear (cone)', dome: 'Dome (round)', scallop: 'Scallop (cove)', cosine: 'Smooth (cosine)', bevel: 'Bevel (px)' };

export function profileT(profile, dist, dmax, bevel) {
  switch (profile) {
    case 'linear': return clamp01(dist / dmax);
    case 'dome': { const k = clamp01(dist / dmax); return Math.sqrt(1 - (1 - k) * (1 - k)); }
    case 'scallop': { const k = clamp01(dist / dmax); return 1 - Math.sqrt(1 - k * k); } // concave: the inverse of dome
    case 'cosine': { const k = clamp01(dist / dmax); return 0.5 - 0.5 * Math.cos(Math.PI * k); }
    case 'bevel': return clamp01(dist / Math.max(1e-6, bevel));
    default: return 1;
  }
}
const clamp01 = v => v < 0 ? 0 : v > 1 ? 1 : v;

// Rasterize a shape into a local raster of cw x ch pixels covering w x h local units.
// p: {shape, w, h, ring, corner, low, high, outer: {lut, width}, innerEdge: {lut, width}}
//   ring: ring/frame thickness in local px (0 = solid); the hole is the outline offset inward by it.
//   outer / innerEdge: profile lookup tables (see profile.js) and band widths in local px.
//   Legacy form: {profile, bevel} (named profile over the whole half band) is still accepted.
// When coverageOnly is true only coverage is written (masks).
export function renderShape(p, cw, ch, coverageOnly = false) {
  const r = createRaster(cw, ch);
  const ps = cw / p.w; // pixels per local unit (assumed isotropic enough for antialiasing)
  const a = p.w / 2, b = p.h / 2, ring = p.ring || 0;
  const low = p.low ?? 0, span = (p.high ?? 1) - low;
  const H = r.height, C = r.coverage;
  const legacy = !p.outer; const dmax = shapeHalfBand(p.w, p.h, ring);
  const oLut = p.outer && p.outer.lut, oW = p.outer ? Math.max(1e-6, p.outer.width) : 1;
  const iLut = ring > 0 && p.innerEdge && p.innerEdge.lut, iW = p.innerEdge ? Math.max(1e-6, p.innerEdge.width) : 1;
  for (let j = 0; j < ch; j++) {
    const v = (j + 0.5) / ch * p.h - b;
    for (let i = 0; i < cw; i++) {
      const u = (i + 0.5) / cw * p.w - a;
      const [dO, dI] = shapeDists(p.shape, p.w, p.h, ring, p.corner || 0, u, v);
      const dist = dO < dI ? dO : dI;
      const alpha = clamp01(dist * ps + 0.5);
      if (alpha <= 0) continue;
      const k = j * cw + i;
      C[k] = alpha;
      if (coverageOnly) continue;
      let t;
      if (legacy) t = profileT(p.profile, dist, dmax, p.bevel);
      else { t = lutAt(oLut, 1 - clamp01(dO / oW)); if (iLut) { const ti = lutAt(iLut, 1 - clamp01(dI / iW)); if (ti < t) t = ti; } }
      H[k] = low + t * span;
    }
  }
  return r;
}

// Distance in pixels from each covered pixel to the outline of an antialiased coverage mask (0 outside).
// Exact Euclidean distance transform (Felzenszwalb & Huttenlocher) to the nearest pixel that is not fully
// covered, then corrected by that pixel's own coverage: the outline passes (coverage - 0.5) px beyond its
// centre. Without the correction the field has pixel-sized stair steps that show as streaks on a slope.
export function insideDistance(alpha, w, h) {
  const INF = 1e20, n = w * h, g = new Float64Array(n);
  for (let i = 0; i < n; i++) g[i] = alpha[i] >= 1 ? INF : 0;
  const m = Math.max(w, h), f = new Float64Array(m), z = new Float64Array(m + 1), v = new Int32Array(m);
  const ny = new Int32Array(n), near = new Int32Array(n); // nearest seed: its row after the column pass, then its index
  for (let x = 0; x < w; x++) edt1d(g, x, w, h, f, v, z, INF, ny, null);
  for (let y = 0; y < h; y++) edt1d(g, y * w, 1, w, f, v, z, INF, near, ny);
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) { const a = alpha[i]; if (!(a > 0)) continue; const d = a >= 1 ? Math.sqrt(g[i]) + alpha[near[i]] - 0.5 : a - 0.5; out[i] = d > 0 ? d : 0; }
  return out;
}
// Signed distance to the outline (positive inside, negative outside), lightly smoothed. The smoothing removes
// the residual sub-pixel ripple of the transform, which a relief would otherwise show as fine lines on a slope.
export function signedOutlineDistance(alpha, w, h, smooth = 1.2) {
  const inv = new Float32Array(alpha.length); for (let i = 0; i < inv.length; i++) inv[i] = 1 - alpha[i];
  const d = insideDistance(alpha, w, h), o = insideDistance(inv, w, h);
  for (let i = 0; i < d.length; i++) d[i] -= o[i];
  return smooth > 0 ? blurFloat(d, w, h, smooth) : d;
}
// One pass along a line of the grid. Column pass (rows == null): idx[p] = row of the nearest seed in the column.
// Row pass: idx[p] = index of the nearest seed, found through the column result `rows` at the winning column.
function edt1d(grid, offset, stride, length, f, v, z, INF, idx, rows) {
  v[0] = 0; z[0] = -INF; z[1] = INF; f[0] = grid[offset];
  for (let q = 1, k = 0, s = 0; q < length; q++) {
    f[q] = grid[offset + q * stride];
    const q2 = q * q;
    do { const r = v[k]; s = (f[q] - f[r] + q2 - r * r) / (q - r) / 2; } while (s <= z[k] && --k > -1);
    k++; v[k] = q; z[k] = s; z[k + 1] = INF;
  }
  for (let q = 0, k = 0; q < length; q++) {
    while (z[k + 1] < q) k++;
    const r = v[k], qr = q - r; grid[offset + q * stride] = f[r] + qr * qr;
    idx[offset + q * stride] = rows ? rows[offset + r] * length + r : r;
  }
}
