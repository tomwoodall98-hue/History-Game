/**
 * The score card, drawn on a 1080×1350 <canvas> like a certificate from a
 * Victorian atlas: aged paper, a graduated map border, the masthead's
 * scrolled cartouche, the total in large engraved figures and the seven
 * rounds as an inked table with a watercolour mark for each, in the share
 * squares' colours, and a little oil lamp for each hint taken.
 *
 * Everything it writes comes from game/scoreCard.ts `cardText`, which only
 * sees scores and hints, so a card can't give a question away. The paper is
 * painted on the canvas itself (no images are drawn in), so the canvas is
 * never tainted and can always be saved.
 */
import { CARD_HEIGHT as H, CARD_WIDTH as W, cardFileName, cardText, type CardData, type CardText } from '../game/scoreCard';
import type { Grade } from '../game/scoring';
import { FLEUR_DE_LIS_PATHS, cartoucheGeometry } from '../map/ornaments';

const INK = '#33220f';
const INK_SOFT = '#5c4329';
const INK_FAINT = '#8a7253';
const RED = '#8a2a1b';

/** The share squares' colours, as on the map of past guesses. */
export const GRADE_COLOURS: Record<Grade, string> = { great: '#4e7a3a', good: '#c39a2e', fair: '#c06a2a', poor: '#8a2a1b' };

const BODY = '"IM Fell English", "Iowan Old Style", "Palatino Linotype", Palatino, Georgia, serif';
const CAPS = `"IM Fell English SC", ${BODY}`;
const font = (size: number, family = BODY, style = '') => `${style ? `${style} ` : ''}${Math.round(size)}px ${family}`;

/** A card ready to show and share: drawn once, reused for the preview, the share and the download. */
export interface RenderedCard {
  data: CardData;
  blob: Blob;
  file: File;
  /** An object URL for the image. */
  url: string;
}

/** Draws a card; null where the browser can't (no canvas), and the game shares text alone. */
export type CardRenderer = (data: CardData) => Promise<RenderedCard | null>;

/** Small seeded generator (mulberry32), so a day's card always looks the same. */
function seeded(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** The largest size, up to `size`, at which `text` fits in `maxWidth`; sets the font. */
function fitFont(ctx: CanvasRenderingContext2D, text: string, size: number, maxWidth: number, family = BODY, style = ''): number {
  let s = size;
  ctx.font = font(s, family, style);
  while (s > 14 && ctx.measureText(text).width > maxWidth) {
    s -= 2;
    ctx.font = font(s, family, style);
  }
  return s;
}

/** Letters spread with hair spaces, for small capitals (canvas letterSpacing isn't everywhere yet). */
const spaced = (text: string) => Array.from(text).join(' ');

export interface DrawOptions {
  /** Seeds the paper's blemishes and the ink's wobble. */
  seed: number;
  /** The game's address, printed at the foot ("example.github.io/History-Game"). */
  site: string;
  /** Paints the paper's grain and mottling (needs extra canvases); left out in tests. */
  texture?: (ctx: CanvasRenderingContext2D, rand: () => number) => void;
}

/** Draws the whole card onto a 1080×1350 context. */
export function drawCard(ctx: CanvasRenderingContext2D, t: CardText, o: DrawOptions): void {
  const rand = seeded(o.seed * 7919 + 17);
  paper(ctx, rand, o.texture);
  frame(ctx);
  if (!t.stamp) corner(ctx, W - 92, 92, Math.PI / 4);
  corner(ctx, 92, 92, -Math.PI / 4);
  corner(ctx, 92, H - 92, (-3 * Math.PI) / 4);
  corner(ctx, W - 92, H - 92, (3 * Math.PI) / 4);
  cartouche(ctx, t);
  const at = layout(t);
  total(ctx, t, at);
  rows(ctx, t, at, rand);
  footer(ctx, t, at, o.site);
  if (t.stamp) stamp(ctx, t.stamp, W - 176, 104, -0.16);
}

// ------------------------------------------------------------- paper ---

function paper(ctx: CanvasRenderingContext2D, rand: () => number, texture?: DrawOptions['texture']): void {
  const base = ctx.createLinearGradient(0, 0, W * 0.3, H);
  base.addColorStop(0, '#f6ecd3');
  base.addColorStop(0.55, '#efe1bf');
  base.addColorStop(1, '#e6d3a8');
  ctx.fillStyle = base;
  ctx.fillRect(0, 0, W, H);
  texture?.(ctx, rand);
  // Foxing: a scatter of small rust-brown spots.
  for (let i = 0; i < 16; i++) {
    const x = rand() * W;
    const y = rand() * H;
    const r = 4 + rand() * 16;
    const g = ctx.createRadialGradient(x, y, 0, x, y, r);
    g.addColorStop(0, `rgba(140, 88, 36, ${0.1 + rand() * 0.12})`);
    g.addColorStop(1, 'rgba(140, 88, 36, 0)');
    ctx.fillStyle = g;
    ctx.fillRect(x - r, y - r, r * 2, r * 2);
  }
  // A tide mark or two, where a cup once stood.
  ctx.save();
  ctx.lineWidth = 5;
  for (const [x, y, rx, ry, a] of [
    [W * 0.84, H * 0.2, 88, 74, 0.1],
    [W * 0.12, H * 0.86, 120, 92, 0.08],
  ] as const) {
    ctx.strokeStyle = `rgba(138, 90, 38, ${a})`;
    ctx.beginPath();
    ctx.ellipse(x, y, rx, ry, 0.3, 0.2, Math.PI * 1.85);
    ctx.stroke();
  }
  ctx.restore();
  // Darkened, burnt-looking edges.
  const edge = ctx.createRadialGradient(W / 2, H / 2, Math.min(W, H) * 0.42, W / 2, H / 2, Math.hypot(W, H) * 0.56);
  edge.addColorStop(0, 'rgba(122, 79, 31, 0)');
  edge.addColorStop(0.7, 'rgba(122, 79, 31, 0.16)');
  edge.addColorStop(1, 'rgba(92, 56, 20, 0.5)');
  ctx.fillStyle = edge;
  ctx.fillRect(0, 0, W, H);
}

/**
 * The paper's grain, mottling and laid fibres, painted from small canvases
 * of seeded noise (never an image, so the card can still be saved).
 */
export function paperTexture(ctx: CanvasRenderingContext2D, rand: () => number): void {
  const make = (w: number, h: number) => {
    const c = document.createElement('canvas');
    c.width = w;
    c.height = h;
    return c;
  };
  // Mottling: a tiny field of noise, stretched smooth over the sheet.
  const m = make(44, 55);
  const mc = m.getContext('2d');
  if (mc) {
    const img = mc.createImageData(m.width, m.height);
    for (let i = 0; i < img.data.length; i += 4) {
      const v = rand();
      img.data[i] = 128;
      img.data[i + 1] = 84;
      img.data[i + 2] = 34;
      img.data[i + 3] = Math.round(v * v * 38);
    }
    mc.putImageData(img, 0, 0);
    ctx.save();
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(m, 0, 0, W, H);
    ctx.restore();
  }
  // Grain: sparse dark specks, tiled.
  const g = make(192, 192);
  const gc = g.getContext('2d');
  if (gc) {
    const img = gc.createImageData(g.width, g.height);
    for (let i = 0; i < img.data.length; i += 4) {
      const v = rand();
      if (v < 0.9) continue;
      img.data[i] = 82;
      img.data[i + 1] = 56;
      img.data[i + 2] = 28;
      img.data[i + 3] = Math.round((v - 0.9) * 300);
    }
    gc.putImageData(img, 0, 0);
    const pattern = ctx.createPattern(g, 'repeat');
    if (pattern) {
      ctx.fillStyle = pattern;
      ctx.fillRect(0, 0, W, H);
    }
  }
  // Long fibres, mostly running across the sheet.
  ctx.save();
  ctx.lineWidth = 1;
  for (let i = 0; i < 420; i++) {
    const x = rand() * W;
    const y = rand() * H;
    const len = 20 + rand() * 70;
    const a = (rand() - 0.5) * 0.5;
    ctx.strokeStyle = `rgba(110, 76, 34, ${0.03 + rand() * 0.05})`;
    ctx.beginPath();
    ctx.moveTo(x, y);
    ctx.quadraticCurveTo(x + (len / 2) * Math.cos(a), y + (len / 2) * Math.sin(a) + (rand() - 0.5) * 6, x + len * Math.cos(a), y + len * Math.sin(a));
    ctx.stroke();
  }
  ctx.restore();
}

// ------------------------------------------------------------- frame ---

/** A map's neat line: a heavy rule, a graduated band of alternate black and white, and fine rules inside. */
function frame(ctx: CanvasRenderingContext2D): void {
  const outer = 30;
  const band = 40;
  const inner = 50;
  ctx.save();
  ctx.strokeStyle = INK;
  ctx.lineWidth = 5;
  ctx.strokeRect(outer, outer, W - 2 * outer, H - 2 * outer);
  ctx.lineWidth = 1.4;
  ctx.strokeRect(band - 3, band - 3, W - 2 * (band - 3), H - 2 * (band - 3));
  ctx.strokeRect(inner, inner, W - 2 * inner, H - 2 * inner);
  // The graduated band, between the two rules.
  ctx.fillStyle = INK;
  const step = 38;
  const along = (len: number, draw: (from: number, to: number) => void) => {
    for (let s = inner, k = 0; s < len - inner; s += step, k++) if (k % 2 === 0) draw(s, Math.min(s + step, len - inner));
  };
  along(W, (a, b) => {
    ctx.fillRect(a, band - 3, b - a, inner - band + 3);
    ctx.fillRect(a, H - inner, b - a, inner - band + 3);
  });
  along(H, (a, b) => {
    ctx.fillRect(band - 3, a, inner - band + 3, b - a);
    ctx.fillRect(W - inner, a, inner - band + 3, b - a);
  });
  // Solid corner blocks.
  for (const [x, y] of [
    [band - 3, band - 3],
    [W - inner, band - 3],
    [band - 3, H - inner],
    [W - inner, H - inner],
  ]) {
    ctx.fillRect(x, y, inner - band + 3, inner - band + 3);
  }
  ctx.lineWidth = 0.9;
  ctx.strokeRect(inner + 8, inner + 8, W - 2 * (inner + 8), H - 2 * (inner + 8));
  ctx.restore();
}

/** A fleur-de-lis in a corner, pointing into it. */
function corner(ctx: CanvasRenderingContext2D, x: number, y: number, angle: number): void {
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(angle);
  ctx.scale(1.15, 1.15);
  ctx.translate(0, 14);
  ctx.fillStyle = INK;
  for (const d of FLEUR_DE_LIS_PATHS) ctx.fill(new Path2D(d));
  ctx.restore();
}

// --------------------------------------------------------- cartouche ---

const CART_SCALE = 2.1;
const CART_TOP = 66;

function cartouche(ctx: CanvasRenderingContext2D, t: CardText): void {
  const g = cartoucheGeometry();
  const s = CART_SCALE;
  const ox = (W - g.W * s) / 2;
  ctx.save();
  ctx.translate(ox, CART_TOP);
  ctx.scale(s, s);
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';
  ctx.strokeStyle = INK;
  const roll = (from: number, to: number) => {
    const grad = ctx.createLinearGradient(from, 0, to, 0);
    grad.addColorStop(0, '#cdb487');
    grad.addColorStop(0.45, '#f2e5c6');
    grad.addColorStop(1, '#b99a66');
    return grad;
  };
  const shape = (d: string, fill: string | CanvasGradient | null, width: number) => {
    const p = new Path2D(d);
    if (fill) {
      ctx.fillStyle = fill;
      ctx.fill(p);
    }
    ctx.lineWidth = width;
    ctx.stroke(p);
  };
  shape(g.rollL, roll(g.x0 - 40, g.x0), 1.4);
  shape(g.rollR, roll(g.x1, g.x1 + 40), 1.4);
  shape(g.curls, null, 1.5);
  const panel = ctx.createRadialGradient(g.W / 2, g.y0 + (g.y1 - g.y0) * 0.45, 0, g.W / 2, g.y0 + (g.y1 - g.y0) * 0.45, (g.x1 - g.x0) * 0.62);
  panel.addColorStop(0, '#f8f0da');
  panel.addColorStop(1, '#eadbb5');
  shape(g.panel, panel, 1.8);
  shape(g.inner, null, 0.7);
  shape(g.flourishTop, null, 1.1);
  shape(g.flourishBottom, null, 1.1);
  ctx.fillStyle = INK;
  for (const y of [g.y0 - 6, g.y1 + 6]) {
    ctx.beginPath();
    ctx.arc(g.W / 2, y, 2.2, 0, Math.PI * 2);
    ctx.fill();
  }
  // The rule and lozenge between title and subtitle.
  ctx.lineWidth = 0.8;
  ctx.stroke(new Path2D(`M${g.W / 2 - 112},92 H${g.W / 2 - 18} M${g.W / 2 + 18},92 H${g.W / 2 + 112}`));
  ctx.fill(new Path2D(`M${g.W / 2},88 l4,4 l-4,4 l-4,-4 Z`));
  ctx.restore();

  ctx.save();
  ctx.fillStyle = INK;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'alphabetic';
  ctx.font = font(50 * s, CAPS);
  ctx.fillText(t.title, W / 2, CART_TOP + 80 * s);
  fitFont(ctx, t.subtitle, 17.5 * s, (g.x1 - g.x0 - 30) * s, BODY, 'italic');
  ctx.fillText(t.subtitle, W / 2, CART_TOP + 112 * s);
  ctx.restore();
}

/** A red rubber stamp, slapped on at an angle: "ARCHIVE", "PRACTICE". */
function stamp(ctx: CanvasRenderingContext2D, label: string, cx: number, cy: number, angle: number): void {
  const text = spaced(label.toUpperCase());
  ctx.save();
  ctx.translate(cx, cy);
  ctx.rotate(angle);
  ctx.font = font(46, CAPS);
  const w = ctx.measureText(text).width + 52;
  const h = 76;
  ctx.globalAlpha = 0.9;
  ctx.fillStyle = 'rgba(247, 240, 221, 0.82)';
  ctx.fillRect(-w / 2, -h / 2, w, h);
  ctx.strokeStyle = RED;
  ctx.lineWidth = 5;
  ctx.strokeRect(-w / 2, -h / 2, w, h);
  ctx.lineWidth = 1.8;
  ctx.strokeRect(-w / 2 + 8, -h / 2 + 8, w - 16, h - 16);
  ctx.fillStyle = RED;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(text, 0, 3);
  ctx.restore();
}

// ------------------------------------------------------------- total ---

/** Where the middle of the card goes: a signature under the total moves everything up a little. */
interface Layout {
  total: number;
  signature: number;
  rowsTop: number;
  rowH: number;
  /** The rule under the table. */
  tableEnd: number;
  /** The middle of the space between the table and the invitation. */
  honours: number;
}

const INVITE_BASELINE = 1232;

function layout(t: CardText): Layout {
  const signed = t.signature != null;
  const total = signed ? 500 : 516;
  const rowsTop = signed ? total + 124 : total + 82;
  const rowH = signed ? 62 : 64;
  const tableEnd = rowsTop + t.rows.length * rowH + 18;
  return { total, signature: total + 74, rowsTop, rowH, tableEnd, honours: (tableEnd + INVITE_BASELINE - 42) / 2 };
}

function total(ctx: CanvasRenderingContext2D, t: CardText, at: Layout): void {
  const TOTAL_BASELINE = at.total;
  ctx.save();
  ctx.textBaseline = 'alphabetic';
  ctx.textAlign = 'left';
  ctx.font = font(196);
  const bigW = ctx.measureText(t.total).width;
  ctx.font = font(64);
  const smallW = ctx.measureText(t.outOf).width;
  const gap = 22;
  const x = (W - bigW - gap - smallW) / 2;
  // Engraved: a pale cut on the lower right, then the ink.
  ctx.font = font(196);
  ctx.fillStyle = 'rgba(255, 250, 236, 0.75)';
  ctx.fillText(t.total, x + 3, TOTAL_BASELINE + 3);
  ctx.fillStyle = INK;
  ctx.fillText(t.total, x, TOTAL_BASELINE);
  ctx.font = font(64);
  ctx.fillStyle = INK_SOFT;
  ctx.fillText(t.outOf, x + bigW + gap, TOTAL_BASELINE);
  if (t.signature) {
    ctx.textAlign = 'center';
    fitFont(ctx, t.signature, 40, 760, BODY, 'italic');
    ctx.fillStyle = INK_SOFT;
    ctx.fillText(t.signature, W / 2, at.signature);
  }
  ctx.restore();
  rule(ctx, at.rowsTop - 20);
}

/** A double rule with a lozenge in the middle. */
function rule(ctx: CanvasRenderingContext2D, y: number): void {
  ctx.save();
  ctx.strokeStyle = INK;
  ctx.fillStyle = INK;
  ctx.lineWidth = 1.2;
  ctx.beginPath();
  for (const [a, b] of [
    [250, W / 2 - 22],
    [W / 2 + 22, W - 250],
  ]) {
    ctx.moveTo(a, y - 3);
    ctx.lineTo(b, y - 3);
    ctx.moveTo(a, y + 3);
    ctx.lineTo(b, y + 3);
  }
  ctx.stroke();
  ctx.beginPath();
  ctx.moveTo(W / 2, y - 9);
  ctx.lineTo(W / 2 + 9, y);
  ctx.lineTo(W / 2, y + 9);
  ctx.lineTo(W / 2 - 9, y);
  ctx.closePath();
  ctx.fill();
  ctx.restore();
}

// -------------------------------------------------------------- rows ---

function rows(ctx: CanvasRenderingContext2D, t: CardText, at: Layout, rand: () => number): void {
  const top = at.rowsTop;
  const ROW_H = at.rowH;
  ctx.save();
  t.rows.forEach((r, i) => {
    const mid = top + i * ROW_H + ROW_H / 2;
    // A dotted rule between rows.
    if (i > 0) {
      ctx.save();
      ctx.strokeStyle = 'rgba(51, 34, 15, 0.28)';
      ctx.lineWidth = 1.2;
      ctx.setLineDash([2, 7]);
      ctx.beginPath();
      ctx.moveTo(120, mid - ROW_H / 2);
      ctx.lineTo(W - 120, mid - ROW_H / 2);
      ctx.stroke();
      ctx.restore();
    }
    ctx.textBaseline = 'alphabetic';
    // Round numeral.
    ctx.fillStyle = RED;
    ctx.textAlign = 'center';
    ctx.font = font(40, CAPS);
    ctx.fillText(r.numeral, 168, mid + 13);
    // Difficulty, as the pips beside each round in the game.
    for (let p = 0; p < 7; p++) {
      ctx.beginPath();
      ctx.arc(236 + p * 28, mid, 8, 0, Math.PI * 2);
      if (p < r.tier) {
        ctx.fillStyle = INK;
        ctx.fill();
      } else {
        ctx.strokeStyle = INK;
        ctx.lineWidth = 1.6;
        ctx.stroke();
      }
    }
    // Score, right-aligned, with a dotted leader up to it.
    ctx.font = font(50);
    ctx.textAlign = 'right';
    ctx.fillStyle = INK;
    const scoreRight = 730;
    const scoreW = ctx.measureText(r.score).width;
    ctx.fillStyle = INK_FAINT;
    for (let x = 436; x < scoreRight - scoreW - 18; x += 14) {
      ctx.beginPath();
      ctx.arc(x, mid + 8, 1.8, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.fillStyle = INK;
    ctx.fillText(r.score, scoreRight, mid + 16);
    // A lamp for each hint taken.
    for (let k = 0; k < r.hints; k++) lamp(ctx, 772 + k * 46, mid + 15, 1.15);
    // The rating: an inked box washed in the share square's colour.
    ratingMark(ctx, 912, mid, 44, r.grade, rand);
  });
  ctx.restore();
  rule(ctx, at.tableEnd);
}

/** An inked box, a little out of true, washed with watercolour in the grade's colour. */
function ratingMark(ctx: CanvasRenderingContext2D, cx: number, cy: number, size: number, grade: Grade, rand: () => number): void {
  const h = size / 2;
  const j = (n = 3) => (rand() - 0.5) * n;
  const box = (grow: number, wobble: number) => {
    ctx.beginPath();
    ctx.moveTo(cx - h - grow + j(wobble), cy - h - grow + j(wobble));
    ctx.lineTo(cx + h + grow + j(wobble), cy - h - grow + j(wobble));
    ctx.lineTo(cx + h + grow + j(wobble), cy + h + grow + j(wobble));
    ctx.lineTo(cx - h - grow + j(wobble), cy + h + grow + j(wobble));
    ctx.closePath();
  };
  ctx.save();
  // The wash: a pale bloom, then the colour, a touch off the lines.
  ctx.fillStyle = GRADE_COLOURS[grade];
  ctx.globalAlpha = 0.35;
  box(2, 5);
  ctx.fill();
  ctx.globalAlpha = 0.85;
  ctx.translate(j(2), j(2));
  box(-2, 4);
  ctx.fill();
  ctx.restore();
  ctx.save();
  ctx.strokeStyle = INK;
  ctx.lineJoin = 'round';
  ctx.lineWidth = 2.6;
  box(0, 2.5);
  ctx.stroke();
  ctx.globalAlpha = 0.5;
  ctx.lineWidth = 1;
  box(0.5, 2.5);
  ctx.stroke();
  ctx.restore();
}

/** A small oil lamp, lit: a hint taken. (0,0) is the middle of its foot. */
function lamp(ctx: CanvasRenderingContext2D, x: number, y: number, s: number): void {
  ctx.save();
  ctx.translate(x, y);
  ctx.scale(s, s);
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';
  ctx.strokeStyle = INK;
  // Flame at the spout.
  const flame = new Path2D('M15.5,-19 C12.5,-23 14.5,-28 16.5,-33 C18.5,-28 20.5,-23 17.5,-19 Z');
  ctx.fillStyle = '#d9822b';
  ctx.fill(flame);
  ctx.fillStyle = '#f2c24f';
  ctx.fill(new Path2D('M16.3,-20.5 C15.2,-23 16,-26 16.6,-28 C17.4,-26 18,-23 16.9,-20.5 Z'));
  ctx.lineWidth = 1.2;
  ctx.stroke(flame);
  ctx.fillStyle = INK;
  // Foot, bowl, spout, lid and knob.
  ctx.fill(new Path2D('M-7,0 C-7,-2.5 -3,-4 0,-4 C3,-4 7,-2.5 7,0 Z'));
  ctx.fill(new Path2D('M-15,-11 C-15,-17 -6,-19 0,-19 C8,-19 12,-17 18,-19 L16,-16 C14,-9 8,-5 0,-5 C-8,-5 -15,-7 -15,-11 Z'));
  ctx.fill(new Path2D('M-5,-19 C-5,-22 5,-22 5,-19 Z'));
  ctx.beginPath();
  ctx.arc(0, -23.5, 2.2, 0, Math.PI * 2);
  ctx.fill();
  // The handle.
  ctx.lineWidth = 2.4;
  ctx.stroke(new Path2D('M-14,-14 C-22,-17 -22,-7 -13,-8'));
  ctx.restore();
}

// ------------------------------------------------------------ footer ---

function footer(ctx: CanvasRenderingContext2D, t: CardText, at: Layout, site: string): void {
  ctx.save();
  ctx.textAlign = 'center';
  ctx.textBaseline = 'alphabetic';
  ctx.fillStyle = INK;
  const joined = t.honours.join('  ·  ');
  // Between the table's closing rule and the invitation.
  const mid = at.honours;
  if (joined) {
    ctx.font = font(42);
    if (ctx.measureText(joined).width <= 860) {
      ctx.fillText(joined, W / 2, mid + 15);
    } else {
      t.honours.slice(0, 2).forEach((line, i) => {
        fitFont(ctx, line, 40, 860);
        ctx.fillText(line, W / 2, mid - 8 + i * 46);
      });
    }
  } else {
    star(ctx, W / 2, mid - 2, 26);
  }
  ctx.fillStyle = RED;
  fitFont(ctx, t.invite, 50, 880, BODY, 'italic');
  ctx.fillText(t.invite, W / 2, INVITE_BASELINE);
  if (site) {
    ctx.fillStyle = INK_SOFT;
    fitFont(ctx, site, 30, 820, CAPS);
    ctx.fillText(site, W / 2, 1272);
  }
  ctx.restore();
}

/** A small eight-pointed compass star, for the space a card without honours leaves. */
function star(ctx: CanvasRenderingContext2D, cx: number, cy: number, r: number): void {
  ctx.save();
  ctx.translate(cx, cy);
  ctx.strokeStyle = INK;
  ctx.lineJoin = 'round';
  ctx.lineWidth = 1.2;
  for (const [len, base, offset] of [
    [0.62, 0.14, Math.PI / 4],
    [1, 0.2, 0],
  ]) {
    for (let k = 0; k < 4; k++) {
      const a = offset + (k * Math.PI) / 2 - Math.PI / 2;
      const tip: [number, number] = [Math.cos(a) * r * len, Math.sin(a) * r * len];
      for (const side of [-1, 1]) {
        const b = a + side * (Math.PI / 4);
        ctx.beginPath();
        ctx.moveTo(0, 0);
        ctx.lineTo(...tip);
        ctx.lineTo(Math.cos(b) * r * base, Math.sin(b) * r * base);
        ctx.closePath();
        ctx.fillStyle = side < 0 ? '#f7f0dd' : INK;
        ctx.fill();
        ctx.stroke();
      }
    }
  }
  ctx.beginPath();
  ctx.arc(0, 0, r * 0.08, 0, Math.PI * 2);
  ctx.fillStyle = INK;
  ctx.fill();
  ctx.restore();
}

// ------------------------------------------------------------ render ---

/** The game's address for the card's foot, without "https://" or a trailing slash. */
export function siteLabel(href: string): string {
  try {
    const u = new URL(href);
    return `${u.host}${u.pathname}`.replace(/\/(index\.html)?$/, '');
  } catch {
    return '';
  }
}

/** Waits (within reason) for the period faces the card is set in. */
async function fontsReady(): Promise<void> {
  const fonts = (document as Document & { fonts?: FontFaceSet }).fonts;
  if (!fonts) return;
  const loaded = Promise.all([fonts.load(font(64)), fonts.load(font(64, BODY, 'italic')), fonts.load(font(64, CAPS))])
    .then(() => fonts.ready)
    .catch(() => undefined);
  await Promise.race([loaded, new Promise((r) => setTimeout(r, 3000))]);
}

/** Draws a card to a PNG, once, for the preview, the share and the download. */
export const renderCard: CardRenderer = async (data) => {
  try {
    const canvas = document.createElement('canvas');
    canvas.width = W;
    canvas.height = H;
    const ctx = canvas.getContext('2d');
    if (!ctx || typeof Path2D === 'undefined' || typeof canvas.toBlob !== 'function') return null;
    await fontsReady();
    drawCard(ctx, cardText(data), { seed: data.puzzle, site: siteLabel(location.href), texture: paperTexture });
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'));
    if (!blob) return null;
    const file = new File([blob], cardFileName(data), { type: 'image/png', lastModified: Date.now() });
    return { data, blob, file, url: URL.createObjectURL(blob) };
  } catch (err) {
    console.warn('The score card could not be drawn', err);
    return null;
  }
};
