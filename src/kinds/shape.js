import { registerKind } from '../engine/kinds.js';
import { renderShape, PROFILES, shapeHalfBand, ringFromInnerRatio } from '../engine/sdf.js';
import { resolveProfile, profileLUT, profileKey } from '../engine/profile.js';

registerKind({
  kind: 'shape', label: 'Shape', icon: '▭', sizeInParams: true,
  schema: {
    shape: { type: 'enum', label: 'Shape', default: 'rect', options: { rect: 'Rectangle', ellipse: 'Ellipse' } },
    w: { type: 'number', label: 'Width', default: 400, min: 1, hidden: true },
    h: { type: 'number', label: 'Height', default: 400, min: 1, hidden: true },
    ring: { type: 'number', label: 'Ring / frame thickness (px)', default: 0, min: 0, max: 2000, step: 1, slider: true },
    corner: { type: 'number', label: 'Corner radius', default: 0, min: 0, max: 2000, step: 1, slider: true, showIf: p => p.shape === 'rect' },
    outerProfile: { type: 'profile', label: 'Edge profile', default: 'flat' },
    outerWidth: { type: 'number', label: 'Edge width (px)', default: 200, min: 1, max: 4000, step: 1, slider: true },
    innerProfile: { type: 'profile', label: 'Inner edge profile', default: 'flat', showIf: p => p.ring > 0 },
    innerWidth: { type: 'number', label: 'Inner edge width (px)', default: 200, min: 1, max: 4000, step: 1, slider: true, showIf: p => p.ring > 0 },
    low: { type: 'depth', label: 'Low value', default: 0 },
    high: { type: 'depth', label: 'High value', default: 1 },
  },
  hint: 'The edge profile shapes the height from the edge (Low) inward over the edge width; beyond it the shape is flat at High. A ring / frame thickness above 0 cuts a hole that follows the outline at that distance, so the band is the same width all round; the inner edge then gets its own profile, and where both bands overlap the lower one wins. Edit a profile to build your own from lines, domes, coves and curves.',
  init(n, doc) { const s = Math.round(Math.min(doc.w, doc.h) * 0.5); n.params.w = s; n.params.h = s; n.params.outerWidth = Math.round(s / 2); n.params.innerWidth = Math.round(s / 2); },
  // Older documents: the hole was an inner ratio (fraction of the outer size), which made frames thicker on
  // the short sides than the long ones; it becomes a ring thickness in px. Older still: a single named profile
  // (and bevel width) over the whole half band.
  migrate(p) {
    migrateInnerRatio(p);
    if (p.profile === undefined && p.bevel === undefined) return;
    const half = shapeHalfBand(p.w || 400, p.h || 400, p.ring || 0);
    const prof = p.profile || 'flat';
    const id = prof === 'bevel' ? 'linear' : prof; const width = prof === 'bevel' ? (p.bevel || half) : half;
    if (p.outerProfile === undefined) { p.outerProfile = id; p.outerWidth = Math.round(width * 100) / 100; }
    if (p.innerProfile === undefined) { p.innerProfile = id; p.innerWidth = Math.round(width * 100) / 100; }
    delete p.profile; delete p.bevel;
  },
  measure(n) { return { w: n.params.w, h: n.params.h }; },
  cacheKey(n, ctx) { const p = n.params; return JSON.stringify(p) + '|' + profileKey(resolveProfile(p.outerProfile, ctx.assets)) + (p.ring > 0 ? '|' + profileKey(resolveProfile(p.innerProfile, ctx.assets)) : ''); },
  render(n, { cw, ch, ctx }) {
    const p = n.params; const store = ctx.assets;
    const outer = { lut: profileLUT(resolveProfile(p.outerProfile, store)), width: p.outerWidth };
    const innerEdge = p.ring > 0 ? { lut: profileLUT(resolveProfile(p.innerProfile, store)), width: p.innerWidth } : null;
    return renderShape({ shape: p.shape, w: p.w, h: p.h, ring: p.ring, corner: p.corner, low: p.low, high: p.high, outer, innerEdge }, cw, ch);
  },
});

// Shared by shapes and masks: params.inner (ratio) -> params.ring (px).
export function migrateInnerRatio(p) {
  if (p.inner === undefined) return;
  if (p.ring === undefined) p.ring = ringFromInnerRatio(p.w || 400, p.h || 400, p.inner);
  delete p.inner;
}

// Convenience presets used by the toolbar: a torus ring and a rectangular frame, each a band one tenth of the
// shorter side thick with a dome on both edges.
function framePreset(n, shape, name) {
  const ring = Math.max(1, Math.round(Math.min(n.params.w, n.params.h) * 0.1)); const band = Math.max(1, Math.round(ring / 2));
  n.name = name; Object.assign(n.params, { shape, ring, outerProfile: 'dome', innerProfile: 'dome', outerWidth: band, innerWidth: band }); return n;
}
export function ringPreset(n) { return framePreset(n, 'ellipse', 'Ring'); }
export function rectPreset(n) { return framePreset(n, 'rect', 'Rect'); }
