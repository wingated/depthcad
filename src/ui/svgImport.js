// SVG import: the drawing is rasterized by the browser at a chosen pixel size and baked into an ordinary
// image asset (height = luminance, coverage = alpha), so the project no longer depends on the SVG or on
// how a particular browser renders it.
import { state } from '../app/state.js';
import { add } from '../app/commands.js';
import { registerBakedRaster, importImageFile } from '../app/io.js';
import { openModal, closeModal } from './dialogs.js';
import { el, btn, readAsText, decodeImageEl, setMsg } from './dom.js';

const MAX_SIDE = 8192;
const UNIT_PX = { px: 1, pt: 96 / 72, pc: 16, mm: 96 / 25.4, cm: 96 / 2.54, in: 96 };
function lengthPx(v) { const m = /^\s*([-+]?\d*\.?\d+(?:e[-+]?\d+)?)\s*(px|pt|pc|mm|cm|in)?\s*$/i.exec(v || ''); if (!m) return null; const n = parseFloat(m[1]) * UNIT_PX[(m[2] || 'px').toLowerCase()]; return n > 0 ? n : null; }

// Parse an SVG document and work out its intrinsic size in px. Guarantees a viewBox on the root so the
// drawing scales when width/height are overridden.
export function parseSvg(text) {
  const doc = new DOMParser().parseFromString(text, 'image/svg+xml'); const root = doc.documentElement;
  if (!root || root.localName !== 'svg' || doc.getElementsByTagName('parsererror').length) throw new Error('Not a valid SVG file');
  const vb = (root.getAttribute('viewBox') || '').trim().split(/[\s,]+/).map(Number);
  const hasVB = vb.length === 4 && vb.every(isFinite) && vb[2] > 0 && vb[3] > 0;
  let w = lengthPx(root.getAttribute('width')), h = lengthPx(root.getAttribute('height'));
  if (hasVB) { if (!w && !h) { w = vb[2]; h = vb[3]; } else if (!w) w = h * vb[2] / vb[3]; else if (!h) h = w * vb[3] / vb[2]; }
  w = w || 300; h = h || 150; // the CSS default size of a replaced element
  if (!hasVB) root.setAttribute('viewBox', `0 0 ${w} ${h}`);
  return { root, w, h };
}

// Render SVG text to a raster of W x H pixels: height is the luminance (inverted on request), coverage the alpha.
export async function rasterizeSvg(text, W, H, { invert = false } = {}) {
  const { root } = parseSvg(text);
  W = Math.max(1, Math.min(MAX_SIDE, Math.round(W))); H = Math.max(1, Math.min(MAX_SIDE, Math.round(H)));
  root.setAttribute('width', W); root.setAttribute('height', H);
  const im = await decodeImageEl('data:image/svg+xml;charset=utf-8,' + encodeURIComponent(new XMLSerializer().serializeToString(root)));
  const c = document.createElement('canvas'); c.width = W; c.height = H; const x = c.getContext('2d');
  x.drawImage(im, 0, 0, W, H);
  let d; try { d = x.getImageData(0, 0, W, H).data; } catch (e) { throw new Error('The browser will not read this SVG back (it probably embeds external content)'); }
  const height = new Float32Array(W * H), coverage = new Float32Array(W * H);
  for (let i = 0, k = 0; i < height.length; i++, k += 4) {
    const a = d[k + 3] / 255; if (a <= 0) continue;
    const lum = (0.2126 * d[k] + 0.7152 * d[k + 1] + 0.0722 * d[k + 2]) / 255;
    height[i] = invert ? 1 - lum : lum; coverage[i] = a;
  }
  return { w: W, h: H, height, coverage };
}

// Default raster size: fit inside the document, or about 2048 px on the long side for an empty document.
function defaultSize(w, h) {
  const s = state.root.children.length ? Math.min(state.doc.w / w, state.doc.h / h) : Math.max(1, 2048 / Math.max(w, h));
  const k = Math.min(s, MAX_SIDE / Math.max(w, h));
  return { w: Math.max(1, Math.round(w * k)), h: Math.max(1, Math.round(h * k)) };
}

// Rasterize and add as an image layer. opts: {name, w, h, invert}; one of w/h may be omitted (aspect is kept).
export async function importSvgText(text, opts = {}) {
  const nat = parseSvg(text); const def = defaultSize(nat.w, nat.h);
  const W = opts.w || (opts.h ? opts.h * nat.w / nat.h : def.w), H = opts.h || (opts.w ? opts.w * nat.h / nat.w : def.h);
  const r = await rasterizeSvg(text, W, H, opts);
  const id = await registerBakedRaster(r);
  if (!state.root.children.length) { state.doc.w = r.w; state.doc.h = r.h; }
  const n = add('image', { imageId: id, zeroAlpha: false }, { name: opts.name || 'SVG', node: { x: state.doc.w / 2, y: state.doc.h / 2 } });
  setMsg(`Imported ${opts.name || 'SVG'} as a ${r.w}×${r.h} grayscale image`);
  return n;
}

// Dialog: choose the raster size and whether to invert. Resolves to the new node, or null when cancelled.
export function svgImportDialog(text, name) {
  return new Promise((resolve, reject) => {
    let nat; try { nat = parseSvg(text); } catch (e) { reject(e); return; }
    const def = defaultSize(nat.w, nat.h); const aspect = nat.w / nat.h;
    const num = v => { const i = document.createElement('input'); i.type = 'number'; i.min = 1; i.max = MAX_SIDE; i.step = 1; i.value = v; i.style.width = '110px'; return i; };
    const field = (label, input) => { const r = el('div', 'row'); const l = el('label', null, label); l.style.width = '120px'; r.append(l, input); return r; };
    const w = num(def.w), h = num(def.h); const inv = document.createElement('input'); inv.type = 'checkbox';
    w.addEventListener('input', () => { if (+w.value > 0) h.value = Math.max(1, Math.round(+w.value / aspect)); });
    h.addEventListener('input', () => { if (+h.value > 0) w.value = Math.max(1, Math.round(+h.value * aspect)); });
    const pv = document.createElement('canvas'); const pk = 260 / Math.max(nat.w, nat.h); pv.width = Math.max(1, Math.round(nat.w * pk)); pv.height = Math.max(1, Math.round(nat.h * pk));
    pv.style.cssText = 'display:block;margin:8px auto;background:repeating-conic-gradient(#2a2c31 0% 25%,#1c1d21 0% 50%) 0 0/16px 16px;border:1px solid var(--border)';
    const status = el('div', 'hint');
    const preview = async () => {
      try {
        const r = await rasterizeSvg(text, pv.width, pv.height, { invert: inv.checked }); const x = pv.getContext('2d'); const id = x.createImageData(r.w, r.h);
        for (let i = 0, k = 0; i < r.height.length; i++, k += 4) { const v = Math.round(r.height[i] * 255); id.data[k] = id.data[k + 1] = id.data[k + 2] = v; id.data[k + 3] = Math.round(r.coverage[i] * 255); }
        x.putImageData(id, 0, 0);
      } catch (e) { status.textContent = e.message; }
    };
    inv.addEventListener('change', preview);
    const body = el('div');
    body.append(pv, field('Width (px)', w), field('Height (px)', h), field('Invert', inv));
    body.appendChild(el('div', 'hint', `The drawing (${+nat.w.toFixed(1)} × ${+nat.h.toFixed(1)} px as authored) is rendered once at this size and becomes an image layer: brightness becomes height (white is highest, black deepest; Invert swaps them) and transparent areas stay transparent. Pick the size it will have in the document, since scaling the layer up later only enlarges the pixels. ${state.root.children.length ? `The document is ${state.doc.w}×${state.doc.h}.` : 'The document is empty, so it will take this size.'}`));
    body.appendChild(status);
    let result = null, busy = false;
    openModal('Import SVG: ' + name, body, [
      btn('Cancel', closeModal, ''),
      btn('Import', async () => {
        if (busy) return; busy = true; status.textContent = 'Rendering…';
        try { result = await importSvgText(text, { name, w: +w.value || def.w, h: +h.value || def.h, invert: inv.checked }); closeModal(); }
        catch (e) { busy = false; status.textContent = 'Import failed: ' + e.message; }
      }, 'primary'),
    ], () => resolve(result));
    preview();
  });
}

const isSvg = f => f.type === 'image/svg+xml' || /\.svg$/i.test(f.name);
// Import any image file: SVGs go through the size dialog, everything else straight in.
export async function importImageOrSvg(file) {
  if (!isSvg(file)) return importImageFile(file);
  return svgImportDialog(await readAsText(file), file.name.replace(/\.[^.]+$/, ''));
}
