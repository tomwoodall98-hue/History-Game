/**
 * Mountain ranges: where the peaks of each range sit on the globe. They have
 * a layer of their own (mountainLayer.ts), apart from the other decorations,
 * because a range is drawn the Victorian way: a row of overlapping profile
 * peaks ("molehills") along the range's spine, with smaller, fainter peaks
 * filling out its width. Placement is worked out at build time by
 * scripts/build-mountains.ts and committed as src/data/mountains.json; this
 * module holds the rules both sides share and decodes the file.
 *
 * Level of detail: every peak belongs to a level. Level 0 is the sparsest
 * (the principal summits, a few to each range even on a whole globe), and
 * each further level adds peaks in the gaps along the spine, its spacing a
 * factor of √2 closer, down to MOUNTAIN_LEVEL_DEG at the finest. Filler peaks
 * off the spine join from FILLER_FROM_LEVEL. Unlike the other decorations,
 * peaks are meant to overlap: a level is drawn once peaks one spacing apart
 * are PEAK_OVERLAP glyph widths apart on screen.
 */

/** Spacing along the spine of each level, in degrees of arc: each is √2 closer than the last. */
export const MOUNTAIN_LEVEL_DEG: readonly number[] = [2.4, 1.7, 1.2, 0.85, 0.6, 0.42, 0.3];

/** Filler peaks (off the spine) are placed from this level on. */
export const FILLER_FROM_LEVEL = 2;

/**
 * A level of peaks is drawn once peaks one spacing apart are at least this
 * many glyph widths apart on screen: they overlap by the rest, like a row of
 * molehills.
 */
export const PEAK_OVERLAP = 0.55;

/** The width of a mountain glyph at natural size, px (all variants are 24–32 px). */
export const PEAK_WIDTH_PX = 24;

/** Ranges of this Natural Earth scale rank or greater (1 is the greatest) count as major. */
export const MAJOR_RANK = 3;

/**
 * The fewest level-0 peaks a range's spine gets, by its length in degrees
 * and its Natural Earth scale rank, so a range reads as a chain even on a
 * whole globe: four for a major range, two for a lesser one.
 */
export function minSpinePeaks(lengthDeg: number, rank: number): number {
  if (rank > MAJOR_RANK) return lengthDeg >= 1.5 ? 2 : 1;
  if (lengthDeg >= 3) return 4;
  if (lengthDeg >= 1.5) return 3;
  if (lengthDeg >= 0.6) return 2;
  return 1;
}

export interface Peak {
  lat: number;
  lng: number;
  /** Mountain glyph variant (glyphs.ts). */
  variant: number;
  level: number;
  /** Size relative to the glyph's natural size. */
  scale: number;
  /** A secondary peak filling out the range's width, drawn smaller and fainter. */
  filler: boolean;
}

/**
 * The committed file: parallel columns in drawing order, back to front
 * (north to south, as every peak stands upright with north up), so peaks
 * further south overlap the feet of those behind them.
 */
export interface MountainFile {
  about: string;
  levelDeg: number[];
  /** Latitude and longitude in hundredths of a degree. */
  lat: number[];
  lng: number[];
  /** variant + 10 for a filler peak. */
  glyph: number[];
  level: number[];
  /** Scale in hundredths. */
  scale: number[];
}

/** Back to front: north first, then west first. */
export function drawOrder(a: Pick<Peak, 'lat' | 'lng'>, b: Pick<Peak, 'lat' | 'lng'>): number {
  return b.lat - a.lat || a.lng - b.lng;
}

export function encodeMountains(list: Peak[], about: string): MountainFile {
  const rounded = list.map((p) => ({ ...p, lat: Math.round(p.lat * 100) / 100, lng: Math.round(p.lng * 100) / 100 }));
  const sorted = rounded.sort(drawOrder);
  return {
    about,
    levelDeg: [...MOUNTAIN_LEVEL_DEG],
    lat: sorted.map((p) => Math.round(p.lat * 100)),
    lng: sorted.map((p) => Math.round(p.lng * 100)),
    glyph: sorted.map((p) => p.variant + (p.filler ? 10 : 0)),
    level: sorted.map((p) => p.level),
    scale: sorted.map((p) => Math.round(p.scale * 100)),
  };
}

export function decodeMountains(file: MountainFile): Peak[] {
  return file.lat.map((lat, i) => ({
    lat: lat / 100,
    lng: file.lng[i] / 100,
    variant: file.glyph[i] % 10,
    filler: file.glyph[i] >= 10,
    level: file.level[i],
    scale: file.scale[i] / 100,
  }));
}
