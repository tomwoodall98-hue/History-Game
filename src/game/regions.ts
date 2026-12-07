/**
 * Where and when a question happened, in the broad strokes the Almanac
 * breaks a player's scores down by.
 *
 * Each question's region is worked out once, at build time, from the same
 * country outlines that scoring uses (`npm run build:regions`, see
 * scripts/lib/regions.ts) and stored in questions.json as `region`. The era
 * comes straight from the question's year.
 */

/** A continent, or "At sea" for events that happened on the water. */
export type Region = 'africa' | 'asia' | 'europe' | 'north-america' | 'south-america' | 'oceania' | 'antarctica' | 'sea';

export const REGIONS: readonly Region[] = ['europe', 'asia', 'africa', 'north-america', 'south-america', 'oceania', 'antarctica', 'sea'];

export const REGION_LABELS: Record<Region, string> = {
  africa: 'Africa',
  asia: 'Asia',
  europe: 'Europe',
  'north-america': 'North America',
  'south-america': 'South America',
  oceania: 'Oceania',
  antarctica: 'Antarctica',
  sea: 'At sea',
};

export const isRegion = (v: unknown): v is Region => typeof v === 'string' && (REGIONS as readonly string[]).includes(v);

export type Era = 'ancient' | 'medieval' | 'early-modern' | 'c19' | 'c20';

export const ERAS: readonly Era[] = ['ancient', 'medieval', 'early-modern', 'c19', 'c20'];

export const ERA_LABELS: Record<Era, string> = {
  ancient: 'Ancient',
  medieval: 'Medieval',
  'early-modern': 'Early modern',
  c19: '19th century',
  c20: '20th century',
};

/** The span each era covers, for the Almanac's small print. */
export const ERA_SPANS: Record<Era, string> = {
  ancient: 'before 500',
  medieval: '500–1499',
  'early-modern': '1500–1799',
  c19: '1800–1899',
  c20: '1900 on',
};

/**
 * The era of a year (negative for BC): Ancient before 500, Medieval
 * 500–1499, Early modern 1500–1799, then the 19th and 20th centuries (the
 * bank stops at 2000, which counts with the 20th).
 */
export function eraOf(year: number): Era {
  if (year < 500) return 'ancient';
  if (year < 1500) return 'medieval';
  if (year < 1800) return 'early-modern';
  if (year < 1900) return 'c19';
  return 'c20';
}
