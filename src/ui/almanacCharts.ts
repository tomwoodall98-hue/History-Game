/**
 * The Almanac's two engraved plates, in the same hand as the day's stats
 * plate (statsPlate.ts): the spread of the player's totals, and their form
 * over time. Hand-rolled SVG; the geometry lives in game/almanac.ts.
 */
import { BAND, BANDS, type Rect } from '../game/stats';
import { MAX_SCORE, formatNumber } from '../game/scoring';
import { ROLLING_GAMES, linePath, trendGeometry, type AlmanacSummary, type TrendPoint } from '../game/almanac';
import { shortDay } from '../game/leaderboard';
import { FAINT, INK, RED, W, esc, histogramPlateSVG, plateBorder } from './statsPlate';

/** The player's totals in bands of 500, with the red needle at their average. */
export function spreadPlateSVG(s: AlmanacSummary, id = 'almanac-spread'): string {
  const n = s.played;
  const peak = s.histogram.indexOf(Math.max(...s.histogram));
  const avg = s.average == null ? null : Math.round(s.average);
  const label = [
    `Histogram of your ${formatNumber(n)} ${n === 1 ? 'game' : 'games'} in bands of ${BAND} points.`,
    n ? `Most often you scored ${formatNumber(peak * BAND)} to ${formatNumber(peak === BANDS - 1 ? MAX_SCORE : (peak + 1) * BAND - 1)}.` : '',
    avg != null ? `Your average is ${formatNumber(avg)}.` : '',
  ]
    .filter(Boolean)
    .join(' ');
  return histogramPlateSVG({
    histogram: s.histogram,
    mark: avg == null ? null : { score: avg, text: `Average: ${formatNumber(avg)}` },
    label,
    caption: `Your totals, in bands of ${BAND}`,
    id,
  });
}

const TH = 196;
/** The plotting area of the trend plate: room for figures on the left and dates below. */
const TPLOT: Rect = { x: 44, y: 22, w: W - 64, h: 120 };

/** "6 Nov": the year only when the run spans more than one. */
function axisDay(dateKey: string, withYear: boolean): string {
  const [d, m, y] = shortDay(dateKey).split(' ');
  return withYear ? `${d} ${m} ${y}` : `${d} ${m}`;
}

export function trendLabel(trend: TrendPoint[]): string {
  if (!trend.length) return 'No games yet.';
  const first = trend[0];
  const last = trend[trend.length - 1];
  const n = trend.length;
  return (
    `Line chart of your ${formatNumber(n)} ${n === 1 ? 'game' : 'games'} from ${shortDay(first.dateKey)} to ${shortDay(last.dateKey)}, ` +
    `with the average of each ${ROLLING_GAMES} games in a row. ` +
    `It runs from ${formatNumber(Math.round(first.rolling))} to ${formatNumber(Math.round(last.rolling))}.`
  );
}

/**
 * Each game as a small open ring, and the rolling average over the last
 * seven as an inked line, on a ruled ground graduated in thousands.
 */
export function trendPlateSVG(trend: TrendPoint[]): string {
  const out: string[] = [plateBorder(W, TH)];
  const base = TPLOT.y + TPLOT.h;
  const yOf = (v: number) => base - (v / MAX_SCORE) * TPLOT.h;

  // Ruled ground: a dotted line every 1,000, a figure every 2,000.
  for (let v = 0; v <= MAX_SCORE; v += 1000) {
    const y = yOf(v).toFixed(1);
    if (v > 0) out.push(`<line x1="${TPLOT.x}" y1="${y}" x2="${TPLOT.x + TPLOT.w}" y2="${y}" stroke="${FAINT}" stroke-width="0.5" stroke-dasharray="1 2.5"/>`);
    out.push(`<line x1="${TPLOT.x - 4}" y1="${y}" x2="${TPLOT.x}" y2="${y}" stroke="${INK}" stroke-width="${v % 2000 === 0 ? 1.1 : 0.7}"/>`);
    if (v % 2000 === 0) out.push(`<text x="${TPLOT.x - 7}" y="${(yOf(v) + 4).toFixed(1)}" text-anchor="end" class="plate-figure">${formatNumber(v)}</text>`);
  }
  // The axes: a heavy base line and a fine upright.
  out.push(
    `<line x1="${TPLOT.x}" y1="${TPLOT.y - 4}" x2="${TPLOT.x}" y2="${base}" stroke="${INK}" stroke-width="0.9"/>`,
    `<line x1="${TPLOT.x - 2}" y1="${base}" x2="${TPLOT.x + TPLOT.w + 2}" y2="${base}" stroke="${INK}" stroke-width="1.5"/>`,
  );

  if (trend.length) {
    const g = trendGeometry(trend, TPLOT);
    const ring = trend.length > 60 ? 1.4 : trend.length > 25 ? 1.8 : 2.3;
    for (const [x, y] of g.games) out.push(`<circle cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="${ring}" fill="none" stroke="${FAINT}" stroke-width="0.8"/>`);
    if (trend.length > 1) {
      const d = linePath(g.rolling);
      // A pale under-stroke and the line itself, like a line engraved and inked.
      out.push(
        `<path d="${d}" fill="none" stroke="rgba(247,240,221,0.9)" stroke-width="4" stroke-linejoin="round" stroke-linecap="round"/>`,
        `<path d="${d}" fill="none" stroke="${INK}" stroke-width="1.7" stroke-linejoin="round" stroke-linecap="round"/>`,
      );
    }
    // The latest average, in red.
    const [lx, ly] = g.rolling[g.rolling.length - 1];
    out.push(`<circle cx="${lx.toFixed(1)}" cy="${ly.toFixed(1)}" r="3" fill="${RED}"/>`);

    const first = trend[0].dateKey;
    const last = trend[trend.length - 1].dateKey;
    const years = first.slice(0, 4) !== last.slice(0, 4);
    out.push(`<text x="${TPLOT.x}" y="${base + 15}" text-anchor="start" class="plate-figure">${axisDay(first, years)}</text>`);
    if (trend.length > 1) out.push(`<text x="${TPLOT.x + TPLOT.w}" y="${base + 15}" text-anchor="end" class="plate-figure">${axisDay(last, years)}</text>`);
  }
  out.push(
    `<text x="${W / 2}" y="${TH - 14}" text-anchor="middle" class="plate-caption">` +
      `Each game ◦ and the average of the last ${ROLLING_GAMES} —</text>`,
  );

  return `<svg viewBox="0 0 ${W} ${TH}" role="img" aria-label="${esc(trendLabel(trend))}" xmlns="http://www.w3.org/2000/svg">${out.join('')}</svg>`;
}
