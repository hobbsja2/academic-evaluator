import { MAX_RATING_LABEL_LENGTH } from "../shared/grading-limits.js";

// A rating covers its own points up to, but not including, the next-higher
// rating's points. The top rating covers its own points through the criterion
// maximum. Canvas "use range" data is not captured, so every band is derived.

/** The parts of a rubric rating that bands depend on. */
export interface BandSourceRating {
  label: string | null;
  points: number | null;
}

/** The parts of a rubric criterion that bands depend on. */
export interface BandSourceCriterion {
  maximumPoints: number | null;
  ratings: BandSourceRating[];
}

/** One rating's band: [minimum, nextMinimum), or [minimum, maximum] for the top band. */
export interface RatingBand {
  label: string | null;
  minimum: number;
  nextMinimum: number | null;
}

/** What the model suggested for one criterion. */
export interface PointSuggestion {
  points: number;
  rating: string;
}

/** A suggestion after its points are bounded and its label is derived from the band. */
export interface BandedPoints {
  points: number;
  rating: string;
  relabelled: boolean;
  clamped: boolean;
}

interface PointedRating {
  label: string | null;
  points: number;
}

const LEADING_NAME = /^\([^)]{1,198}\)/;

function hasPoints(rating: BandSourceRating): rating is PointedRating {
  return rating.points !== null && Number.isFinite(rating.points);
}

/** True when the maximum and every non-null rating point are whole numbers. */
export function usesWholePoints(criterion: BandSourceCriterion): boolean {
  const values = criterion.ratings.filter(hasPoints).map((rating) => rating.points);
  if (criterion.maximumPoints !== null) values.push(criterion.maximumPoints);
  return values.every((value) => Number.isInteger(value));
}

/** True when every criterion uses whole points, so the output format can require integers. */
export function allWholePoints(criteria: BandSourceCriterion[]): boolean {
  return criteria.every(usesWholePoints);
}

/** Ascending bands. Ratings without points are dropped; of two equal point values the first in rubric order wins. */
export function buildRatingBands(criterion: BandSourceCriterion): RatingBand[] {
  const seen = new Set<number>();
  const unique: PointedRating[] = [];
  for (const rating of criterion.ratings.filter(hasPoints)) {
    if (seen.has(rating.points)) continue;
    seen.add(rating.points);
    unique.push(rating);
  }
  unique.sort((a, b) => a.points - b.points);
  return unique.map((rating, index) => ({
    label: rating.label,
    minimum: rating.points,
    nextMinimum: unique[index + 1]?.points ?? null
  }));
}

function bandText(band: RatingBand, whole: boolean, maximumPoints: number | null): string {
  if (band.nextMinimum === null) {
    const top = maximumPoints !== null && maximumPoints > band.minimum ? maximumPoints : null;
    if (top === null) return `${band.minimum}`;
    return whole ? `${band.minimum}-${top}` : `${band.minimum} to ${top}`;
  }
  if (!whole) return `${band.minimum} to under ${band.nextMinimum}`;
  const highest = band.nextMinimum - 1;
  return highest === band.minimum ? `${band.minimum}` : `${band.minimum}-${highest}`;
}

/** Band text per rating, in rubric order: "15-19", "20", "8 to under 12.5". Null for a rating without points. */
export function describeRatingBands(criterion: BandSourceCriterion): Array<string | null> {
  const whole = usesWholePoints(criterion);
  const bands = buildRatingBands(criterion);
  return criterion.ratings.map((rating) => {
    if (!hasPoints(rating)) return null;
    const band = bands.find((item) => item.minimum === rating.points);
    return band ? bandText(band, whole, criterion.maximumPoints) : null;
  });
}

/**
 * A rating label short enough to store. Long Canvas descriptors are cut to their
 * leading parenthesised name, for example "(Above-Average - B)", when they have one.
 */
export function displayRatingLabel(label: string | null, points: number): string {
  const trimmed = label?.trim() ?? "";
  if (!trimmed) return `${points} points`;
  if (trimmed.length <= MAX_RATING_LABEL_LENGTH) return trimmed;
  const leadingName = LEADING_NAME.exec(trimmed);
  if (leadingName) return leadingName[0];
  return `${trimmed.slice(0, MAX_RATING_LABEL_LENGTH - 1)}…`;
}

function comparable(value: string): string {
  return value.toLowerCase().replace(/\s+/g, " ").trim();
}

/** Models often shorten long labels, so a prefix in either direction counts as the same label. */
function sameLabel(modelLabel: string, band: RatingBand): boolean {
  const model = comparable(modelLabel);
  const candidates = [band.label ?? "", displayRatingLabel(band.label, band.minimum)].map(comparable);
  return Boolean(model) && candidates.some((candidate) => Boolean(candidate)
    && (candidate.startsWith(model) || model.startsWith(candidate)));
}

function boundPoints(criterion: BandSourceCriterion, points: number): { points: number; clamped: boolean } {
  const raw = Number.isFinite(points) ? points : 0;
  const maximum = criterion.maximumPoints;
  const bounded = Math.max(0, maximum === null ? raw : Math.min(raw, maximum));
  // Rounding down never carries a value across a band boundary into the next rating.
  const rounded = usesWholePoints(criterion)
    ? Math.floor(bounded)
    : Math.floor(bounded * 100 + 1e-9) / 100;
  return { points: rounded, clamped: bounded !== raw };
}

/** Bounds the points to 0..maximum, then derives the rating label from the band the points fall in. */
export function applyRatingBand(criterion: BandSourceCriterion, suggestion: PointSuggestion): BandedPoints {
  const { points, clamped } = boundPoints(criterion, suggestion.points);
  const bands = buildRatingBands(criterion);
  if (!bands.length) {
    return { points, rating: displayRatingLabel(suggestion.rating, points), relabelled: false, clamped };
  }
  // Points below the bottom rating keep their value and take the bottom label.
  const band = [...bands].reverse().find((item) => item.minimum <= points) ?? bands[0];
  return {
    points,
    rating: displayRatingLabel(band.label, band.minimum),
    relabelled: !sameLabel(suggestion.rating, band),
    clamped
  };
}
