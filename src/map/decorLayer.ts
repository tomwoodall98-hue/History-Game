/**
 * Draws the map decorations (glyphs.ts, placed by decorations.ts) on the
 * globe's canvas.
 *
 *   - Every glyph is baked once into a sprite atlas; each one on the globe is
 *     then a single drawImage.
 *   - A glyph is drawn through the projection's local east and north axes at
 *     its point, so it is printed ON the sphere: its top points north and it
 *     is foreshortened towards the rim like the land around it.
 *   - Level of detail: a level is drawn only once its spacing on screen is
 *     wide enough for its glyphs (so they never overlap), fading in as it
 *     opens up. While the globe moves, fading levels are left out.
 *   - Glyphs on the far side are culled, and fade out just before the rim.
 */
import { ATLAS_PAD, GLYPHS, buildGlyphAtlas, glyphId, type AtlasCell, type GlyphAtlas, type GlyphSpec } from './glyphs';
import { LEVEL_DEG, type Decoration } from './decorations';
import type { FastView } from './fastOrtho';

/** A level of detail is drawn once glyphs one spacing apart are at least this many px apart (at natural size). */
export const DECOR_SPACING_PX = 24;
/**
 * Glyphs are drawn at their natural size on a globe of this radius (px),
 * smaller on a whole globe (about ¾ size on a desktop, so the second level of
 * detail fits in full) and a little larger when zoomed in.
 */
const NATURAL_RADIUS = 420;
const SIZE_EXPONENT = 0.6;
const MIN_SIZE = 0.6;
const MAX_SIZE = 1.15;
/** A level fades in as its spacing grows from 1× to this many times what it needs. */
export const FADE_SPAN = 1.3;
/** Depth below which a glyph is not drawn, and above which it is fully inked. */
const DEPTH_CULL = 0.06;
const DEPTH_FULL = 0.25;
/** Overall strength of the decoration ink, so it sits beneath the coastlines. */
export const INK_ALPHA = 0.92;

const RAD = Math.PI / 180;
export const smooth = (t: number) => (t <= 0 ? 0 : t >= 1 ? 1 : t * t * (3 - 2 * t));

export interface Lod {
  /** Size of the glyphs relative to their natural size. */
  size: number;
  /** Opacity of each level of detail (0 for levels not drawn). */
  alpha: number[];
}

/**
 * Which levels of detail to draw on a globe of radius `R` px, and how large.
 * Any level drawn has its spacing on screen at least DECOR_SPACING_PX × size.
 */
export function levelOfDetail(R: number): Lod {
  const spacing = (level: number) => LEVEL_DEG[level] * RAD * R;
  let size = Math.max(MIN_SIZE, Math.min(MAX_SIZE, Math.pow(R / NATURAL_RADIUS, SIZE_EXPONENT)));
  // On a very small globe even the sparsest level is tight: shrink the glyphs to fit.
  size = Math.min(size, spacing(0) / DECOR_SPACING_PX);
  const alpha = LEVEL_DEG.map((_, level) => {
    if (level === 0) return 1;
    const ratio = spacing(level) / (DECOR_SPACING_PX * size);
    return smooth((ratio - 1) / (FADE_SPAN - 1));
  });
  return { size, alpha };
}

/** A point on the sphere with its local east and north, as unit vectors. */
export interface Anchor {
  p: [number, number, number];
  e: [number, number, number];
  n: [number, number, number];
}

export function anchorAt(latDeg: number, lngDeg: number): Anchor {
  // Keep clear of the poles, where east is undefined.
  const lat = Math.max(-89.5, Math.min(89.5, latDeg)) * RAD;
  const lng = lngDeg * RAD;
  const cl = Math.cos(lng);
  const sl = Math.sin(lng);
  const cp = Math.cos(lat);
  const sp = Math.sin(lat);
  return { p: [cp * cl, cp * sl, sp], e: [-sl, cl, 0], n: [-sp * cl, -sp * sl, cp] };
}

/**
 * Sets the context's transform so that a glyph drawn about the origin, `s`
 * device px per nominal px, is printed on the sphere at `it`: its top to the
 * north, foreshortened towards the rim like the land around it. Returns the
 * point's depth (1 facing the viewer), or 0 if it is culled: on the far side,
 * too near the rim, or off screen by more than `margin` px.
 */
export function placeOnGlobe(ctx: CanvasRenderingContext2D, it: Anchor, s: number, v: FastView, dpr: number, width: number, height: number, margin: number): number {
  const { cl, sl, cp, sp, R, cx, cy } = v;
  // Rotate into view (as fastOrtho.projectInto) and test the depth first.
  const [px, py, pz] = it.p;
  const x = px * cl - py * sl;
  const y = px * sl + py * cl;
  const depth = x * cp - pz * sp;
  if (depth <= DEPTH_CULL) return 0;
  const X = cx + R * y;
  const Y = cy - R * (pz * cp + x * sp);
  if (X < -margin || X > width + margin || Y < -margin || Y > height + margin) return 0;
  // Screen vectors of one unit east and one unit south at this point.
  const [ex, ey, ez] = it.e;
  const [nx, ny, nz] = it.n;
  const exr = ex * cl - ey * sl;
  const eyr = ex * sl + ey * cl;
  const nxr = nx * cl - ny * sl;
  const nyr = nx * sl + ny * cl;
  ctx.setTransform(R * eyr * s, -R * (ez * cp + exr * sp) * s, -R * nyr * s, R * (nz * cp + nxr * sp) * s, X * dpr, Y * dpr);
  return depth;
}

/** How strongly a glyph at `depth` is inked: fading out just before the rim. */
export const depthFade = (depth: number) => smooth((depth - DEPTH_CULL) / (DEPTH_FULL - DEPTH_CULL));

/** Draws an atlas cell with the glyph's anchor at the origin of the current transform. */
export function stampCell(ctx: CanvasRenderingContext2D, atlas: GlyphAtlas, cell: AtlasCell, g: GlyphSpec): void {
  ctx.drawImage(atlas.canvas, cell.sx, cell.sy, cell.sw, cell.sh, -(g.ax + ATLAS_PAD), -(g.ay + ATLAS_PAD), cell.sw / atlas.scale, cell.sh / atlas.scale);
}

let atlas: GlyphAtlas | null = null;
/** The glyph atlas, baked on first use at the resolution the canvas needs; shared by every layer. */
export function atlasFor(dpr: number): GlyphAtlas {
  const scale = Math.min(4, Math.ceil(dpr * MAX_SIZE * 1.3 * 4) / 4);
  if (!atlas || atlas.scale !== scale) atlas = buildGlyphAtlas(scale);
  return atlas;
}

interface Item extends Anchor {
  glyph: GlyphSpec;
  id: string;
  level: number;
  scale: number;
}

export class DecorLayer {
  private readonly items: Item[];

  constructor(list: Decoration[]) {
    const byId = new Map(GLYPHS.map((g) => [glyphId(g), g]));
    this.items = list.flatMap((d) => {
      const glyph = byId.get(glyphId(d));
      if (!glyph) return [];
      return [{ glyph, id: glyphId(d), level: d.level, scale: d.scale, ...anchorAt(d.lat, d.lng) }];
    });
    // Coarse levels first, so each level of detail is a prefix.
    this.items.sort((a, b) => a.level - b.level);
  }

  /**
   * Draws the decorations in view. The context's transform is device pixels
   * scaled by `dpr`; it is restored afterwards.
   */
  draw(ctx: CanvasRenderingContext2D, v: FastView, dpr: number, width: number, height: number, moving: boolean): void {
    const lod = levelOfDetail(v.R);
    const atlas = atlasFor(dpr);
    const k = lod.size / v.R;
    const margin = 48 * lod.size;
    ctx.save();
    for (const it of this.items) {
      const levelAlpha = lod.alpha[it.level];
      if (levelAlpha <= 0) break; // sorted by level: nothing further is drawn either
      if (moving && levelAlpha < 1) break;
      const depth = placeOnGlobe(ctx, it, k * it.scale * dpr, v, dpr, width, height, margin);
      if (!depth) continue;
      ctx.globalAlpha = INK_ALPHA * (moving ? 1 : levelAlpha * depthFade(depth));
      stampCell(ctx, atlas, atlas.cells.get(it.id) as AtlasCell, it.glyph);
    }
    ctx.restore();
  }
}
