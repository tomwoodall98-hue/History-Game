/**
 * Draws the mountain ranges (peaks placed by mountains.ts) on the globe's
 * canvas, above the other decorations so that nothing sits on top of a chain.
 *
 *   - Peaks are copies from the shared glyph atlas (decorLayer.ts), printed on
 *     the sphere the same way; filler peaks use the atlas's faint mountains.
 *   - They are drawn back to front (the file's order: north to south), so
 *     each peak's foot overlaps the peak behind it, like a row of molehills.
 *   - Level of detail: a level is drawn once its peaks are PEAK_OVERLAP glyph
 *     widths apart on screen, fading in as it opens up; while the globe
 *     moves, fading levels are left out.
 *   - Peaks on the far side are culled, and fade out just before the rim.
 */
import { GLYPHS, faintId, glyphId, type AtlasCell, type GlyphSpec } from './glyphs';
import { FADE_SPAN, INK_ALPHA, anchorAt, atlasFor, depthFade, levelOfDetail, placeOnGlobe, smooth, stampCell, type Anchor } from './decorLayer';
import { MOUNTAIN_LEVEL_DEG, PEAK_OVERLAP, PEAK_WIDTH_PX, type Peak } from './mountains';
import type { FastView } from './fastOrtho';

const RAD = Math.PI / 180;

/** How strongly each level of peaks is drawn on a globe of radius `R` px, and the glyph size. */
export function mountainDetail(R: number): { size: number; alpha: number[] } {
  const { size } = levelOfDetail(R);
  const alpha = MOUNTAIN_LEVEL_DEG.map((deg, level) => {
    if (level === 0) return 1;
    const ratio = (deg * RAD * R) / (PEAK_OVERLAP * PEAK_WIDTH_PX * size);
    return smooth((ratio - 1) / (FADE_SPAN - 1));
  });
  return { size, alpha };
}

interface Item extends Anchor {
  glyph: GlyphSpec;
  id: string;
  level: number;
  scale: number;
}

export class MountainLayer {
  private readonly items: Item[];

  /** `list` in drawing order, back to front, as the data file has it. */
  constructor(list: Peak[]) {
    const byVariant = GLYPHS.filter((g) => g.kind === 'mountain');
    this.items = list.flatMap((p) => {
      const glyph = byVariant[p.variant];
      if (!glyph) return [];
      return [{ glyph, id: p.filler ? faintId(glyph) : glyphId(glyph), level: p.level, scale: p.scale, ...anchorAt(p.lat, p.lng) }];
    });
  }

  /**
   * Draws the peaks in view. The context's transform is device pixels scaled
   * by `dpr`; it is restored afterwards.
   */
  draw(ctx: CanvasRenderingContext2D, v: FastView, dpr: number, width: number, height: number, moving: boolean): void {
    const lod = mountainDetail(v.R);
    const atlas = atlasFor(dpr);
    const k = lod.size / v.R;
    const margin = 48 * lod.size;
    ctx.save();
    for (const it of this.items) {
      const levelAlpha = lod.alpha[it.level];
      if (levelAlpha <= 0 || (moving && levelAlpha < 1)) continue;
      const depth = placeOnGlobe(ctx, it, k * it.scale * dpr, v, dpr, width, height, margin);
      if (!depth) continue;
      ctx.globalAlpha = INK_ALPHA * (moving ? 1 : levelAlpha * depthFade(depth));
      stampCell(ctx, atlas, atlas.cells.get(it.id) as AtlasCell, it.glyph);
    }
    ctx.restore();
  }
}
