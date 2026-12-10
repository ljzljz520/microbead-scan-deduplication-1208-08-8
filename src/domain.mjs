export const INTENSITY_MAX = 1000;

export const BIN_DEFS = [
  { id: 'dark', name: '暗档', min: 0, max: 100, color: '#64748b' },
  { id: 'low', name: '弱光档', min: 100, max: 220, color: '#38bdf8' },
  { id: 'mid', name: '中光档', min: 220, max: 360, color: '#34d399' },
  { id: 'high', name: '亮档', min: 360, max: 520, color: '#fbbf24' },
  { id: 'bright', name: '强光档', min: 520, max: 720, color: '#fb923c' },
  { id: 'ultra', name: '极亮档', min: 720, max: 1001, color: '#f43f5e' }
];

export const HIST_BUCKET_COUNT = 20;

export function binForIntensity(value) {
  const v = Number(value);
  return BIN_DEFS.find((bin) => v >= bin.min && v < bin.max) ?? BIN_DEFS[BIN_DEFS.length - 1];
}

export function binById(id) {
  return BIN_DEFS.find((bin) => bin.id === id) ?? null;
}

export function mulberry32(seed) {
  let a = seed >>> 0;
  return function random() {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

export function median(values) {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

export function mean(values) {
  if (!values.length) return 0;
  return values.reduce((sum, value) => sum + Number(value), 0) / values.length;
}

export function quantile(sortedValues, p) {
  if (!sortedValues.length) return 0;
  if (sortedValues.length === 1) return sortedValues[0];
  const pos = (sortedValues.length - 1) * p;
  const base = Math.floor(pos);
  const rest = pos - base;
  return sortedValues[base] + (sortedValues[base + 1] - sortedValues[base]) * rest;
}

export function histogram(values, bucketCount = HIST_BUCKET_COUNT, max = INTENSITY_MAX) {
  const buckets = Array.from({ length: bucketCount }, (_, index) => ({
    index,
    min: Math.floor((max / bucketCount) * index),
    max: Math.floor((max / bucketCount) * (index + 1)),
    count: 0
  }));
  for (const raw of values) {
    const value = clamp(Math.round(Number(raw)), 0, max - 1);
    const index = Math.min(bucketCount - 1, Math.floor((value / max) * bucketCount));
    buckets[index].count += 1;
  }
  return buckets;
}

export function binCounts(values) {
  const counts = Object.fromEntries(BIN_DEFS.map((bin) => [bin.id, 0]));
  for (const value of values) counts[binForIntensity(value).id] += 1;
  return counts;
}

export function sharesFromCounts(counts, total = Object.values(counts).reduce((a, b) => a + b, 0)) {
  return Object.fromEntries(BIN_DEFS.map((bin) => [bin.id, total ? counts[bin.id] / total : 0]));
}

export function sharePp(fraction) {
  return fraction * 100;
}

export function ppError(actualShare, referenceShare) {
  return Math.abs(actualShare - referenceShare) * 100;
}

export function maxSharePpError(actual, reference) {
  return Math.max(...BIN_DEFS.map((bin) => ppError(actual[bin.id] ?? 0, reference[bin.id] ?? 0)));
}

export function shareDeltaPp(actual, reference) {
  return Object.fromEntries(BIN_DEFS.map((bin) => [
    bin.id,
    ((actual[bin.id] ?? 0) - (reference[bin.id] ?? 0)) * 100
  ]));
}

export function round(value, digits = 4) {
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

export function percentageText(fraction, digits = 2) {
  return `${round(fraction * 100, digits).toFixed(digits)}%`;
}

export function groupBy(items, keyFn) {
  const map = new Map();
  for (const item of items) {
    const key = keyFn(item);
    if (!map.has(key)) map.set(key, []);
    map.get(key).push(item);
  }
  return map;
}

export function unique(values) {
  return [...new Set(values)];
}

let localSequence = 0;
export function localId(prefix, seedKey = '') {
  localSequence += 1;
  return `${prefix}-${seedKey || 'X'}-${String(localSequence).padStart(6, '0')}`;
}

export function resetLocalIdSequence() {
  localSequence = 0;
}
