export type * from './types';
export {
  camelotDistance,
  camelotFromPitchClass,
  isCamelotKey,
  keyTransitionCost,
  openKeyToCamelot,
  parseAnyKey,
  parseKeyName,
} from './camelot';
export {
  generateSyntheticCatalog,
  SYNTHETIC_STYLES,
  type SyntheticCatalogOptions,
  type SyntheticStyle,
} from './catalog/synthetic';
export { buildTargetCurve, DEFAULT_SESSION_SEC, type CurveOptions } from './curve';
export * from './planner/index';
export { createRng, shuffled, type Rng } from './random';
export * from './spec/index';
export {
  correctOctave,
  neighborStyles,
  normalizeStyle,
  parseStyleList,
  STYLE_SUGGESTIONS,
  STYLE_TEMPO_RANGES,
  genreFamily,
  styleFamily,
  type StyleGroup,
} from './styles';
export { OTHER_FAMILY, STYLE_ROWS, type StyleRow } from './style-catalog';
export { bandDeviationPct, idealDeviationPct, pickEffectiveBpm, TEMPO_FACTORS } from './tempo';
export { formatClock } from './time';
export { applyOverrides, type BpmOverride, type BpmOverrides } from './overrides';
export { MIN_KEY_CONFIDENCE, withAnalysis, type AudioAnalysisSummary } from './analysis';
export { PROVIDER_POLICIES, type ProviderPolicy } from './providers';
export {
  crossfadeGains,
  entrySlotEnd,
  playbackTimeline,
  toM3U,
  type TimelineItem,
} from './playback';
export { bpmWindowsFor, MAX_RELAXED_TOLERANCE_PCT, stylesOf, type BpmWindow } from './windows';
