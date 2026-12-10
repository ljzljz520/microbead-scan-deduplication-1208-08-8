import { BIN_DEFS, binForIntensity, clamp, quantile, round } from './domain.mjs';

export class PerformanceIndex {
  constructor(options = {}) {
    this.beadCount = options.beadCount ?? 120;
    this.passCount = options.passCount ?? 25;
    this.pointsPerBeadPass = options.pointsPerBeadPass ?? 1000;
    this.seed = options.seed ?? 20261210;
    this.totalPoints = this.beadCount * this.passCount * this.pointsPerBeadPass;
    this.bead = new Uint16Array(this.totalPoints);
    this.pass = new Uint8Array(this.totalPoints);
    this.band = new Uint8Array(this.totalPoints);
    this.intensity = new Uint16Array(this.totalPoints);
    this.x = new Uint16Array(this.totalPoints);
    this.y = new Uint16Array(this.totalPoints);
    this.quality = new Uint8Array(this.totalPoints);
    this.beadStart = new Uint32Array(this.beadCount + 1);
    this.generatedAt = null;
    this.generate();
  }

  beadId(beadIndex) {
    return `PB-${String(beadIndex + 1).padStart(3, '0')}`;
  }

  passId(passOrdinal) {
    return `PERF-P${String(passOrdinal).padStart(2, '0')}`;
  }

  generate() {
    const started = performance.now();
    let row = 0;
    for (let beadIndex = 0; beadIndex < this.beadCount; beadIndex += 1) {
      this.beadStart[beadIndex] = row;
      const base = ((Math.imul(beadIndex + 1, 2246822519) >>> 0) % 900) + 40;
      for (let passOrdinal = 1; passOrdinal <= this.passCount; passOrdinal += 1) {
        for (let spot = 0; spot < this.pointsPerBeadPass; spot += 1) {
          const mix = (Math.imul(row + this.seed, 1664525) + 1013904223) >>> 0;
          const randomA = (mix >>> 8) / 16777216;
          const randomB = ((Math.imul(mix, 1103515245) + 12345) >>> 0) / 4294967296;
          this.bead[row] = beadIndex;
          this.pass[row] = passOrdinal;
          this.band[row] = (beadIndex % 12) + 1;
          this.intensity[row] = clamp(Math.round(base + (randomA - 0.5) * 140), 5, 995);
          this.x[row] = (spot % 100) * 10 + (passOrdinal % 10);
          this.y[row] = Math.floor(spot / 100) * 10 + passOrdinal;
          this.quality[row] = Math.round(72 + randomB * 27);
          row += 1;
        }
      }
      this.beadStart[beadIndex + 1] = row;
    }
    this.generatedAt = performance.now();
    this.generationMs = round(this.generatedAt - started, 2);
  }

  distribution(beadIndex) {
    const index = clamp(Math.round(beadIndex), 0, this.beadCount - 1);
    const start = this.beadStart[index];
    const end = this.beadStart[index + 1];
    const binCounts = Object.fromEntries(BIN_DEFS.map((bin) => [bin.id, 0]));
    const fineHistogram = new Uint32Array(20);
    const passSum = new Float64Array(this.passCount + 1);
    const passCounts = new Uint32Array(this.passCount + 1);
    let min = 1001;
    let max = -1;
    let sum = 0;

    for (let row = start; row < end; row += 1) {
      const value = this.intensity[row];
      binCounts[binForIntensity(value).id] += 1;
      fineHistogram[Math.min(19, Math.floor(value / 50))] += 1;
      const passOrdinal = this.pass[row];
      passSum[passOrdinal] += value;
      passCounts[passOrdinal] += 1;
      if (value < min) min = value;
      if (value > max) max = value;
      sum += value;
    }

    return {
      beadIndex: index,
      beadNo: this.beadId(index),
      count: end - start,
      min,
      max,
      mean: round(sum / (end - start), 2),
      medianApprox: null,
      binCounts,
      binShares: Object.fromEntries(BIN_DEFS.map((bin) => [bin.id, round(binCounts[bin.id] / (end - start), 6)])),
      histogram: Array.from(fineHistogram, (count, bucketIndex) => ({
        index: bucketIndex,
        min: bucketIndex * 50,
        max: (bucketIndex + 1) * 50,
        count
      })),
      passes: Array.from({ length: this.passCount }, (_, offset) => {
        const passOrdinal = offset + 1;
        return {
          passId: this.passId(passOrdinal),
          ordinal: passOrdinal,
          count: passCounts[passOrdinal],
          meanIntensity: passCounts[passOrdinal] ? round(passSum[passOrdinal] / passCounts[passOrdinal], 2) : 0
        };
      })
    };
  }

  rowToObservation(row) {
    return {
      id: `O-PERF-${row}`,
      beadIndex: this.bead[row],
      beadNo: this.beadId(this.bead[row]),
      passId: this.passId(this.pass[row]),
      bandId: `PERF-BAND-${String(this.band[row]).padStart(2, '0')}`,
      x: this.x[row],
      y: this.y[row],
      intensity: this.intensity[row],
      quality: this.quality[row]
    };
  }

  pageObservations(beadIndex, passOrdinal = null, page = 1, pageSize = 50) {
    const index = clamp(Math.round(beadIndex), 0, this.beadCount - 1);
    const beadStart = this.beadStart[index];
    let start;
    let end;
    let total;
    if (passOrdinal == null) {
      start = beadStart;
      end = this.beadStart[index + 1];
      total = end - start;
    } else {
      const p = clamp(Math.round(passOrdinal), 1, this.passCount);
      start = beadStart + (p - 1) * this.pointsPerBeadPass;
      end = start + this.pointsPerBeadPass;
      total = this.pointsPerBeadPass;
    }
    const safePage = Math.max(1, page);
    const safeSize = clamp(Math.round(pageSize), 1, 500);
    const pageStart = start + (safePage - 1) * safeSize;
    const pageEnd = Math.min(end, pageStart + safeSize);
    const items = [];
    for (let row = pageStart; row < pageEnd; row += 1) items.push(this.rowToObservation(row));
    return {
      beadNo: this.beadId(index),
      passId: passOrdinal == null ? null : this.passId(passOrdinal),
      page: safePage,
      pageSize: safeSize,
      total,
      totalPages: Math.ceil(total / safeSize),
      items
    };
  }

  switchView(beadIndex) {
    return {
      distribution: this.distribution(beadIndex),
      firstPage: this.pageObservations(beadIndex, null, 1, 50)
    };
  }

  benchmarkSwitches(iterations = 240) {
    for (let warmup = 0; warmup < 24; warmup += 1) this.switchView(warmup % this.beadCount);
    const latencies = [];
    let correct = true;
    const sequence = [];
    for (let iteration = 0; iteration < iterations; iteration += 1) {
      const beadIndex = (iteration * 37) % this.beadCount;
      sequence.push(this.beadId(beadIndex));
      const started = performance.now();
      const view = this.switchView(beadIndex);
      latencies.push(performance.now() - started);
      if (view.distribution.count !== this.passCount * this.pointsPerBeadPass) correct = false;
      if (view.firstPage.items.length !== 50) correct = false;
    }
    const sorted = [...latencies].sort((a, b) => a - b);
    const p95Index = Math.min(sorted.length - 1, Math.ceil(sorted.length * 0.95) - 1);
    return {
      iterations,
      sequence: sequence.slice(0, 12),
      correct,
      p50Ms: round(quantile(sorted, 0.5), 3),
      p95Ms: round(sorted[p95Index], 3),
      p99Ms: round(quantile(sorted, 0.99), 3),
      maxMs: round(sorted[sorted.length - 1], 3),
      meanMs: round(latencies.reduce((a, b) => a + b, 0) / latencies.length, 3)
    };
  }

  checkBeadRange(startBead = 0, endBead = this.beadCount) {
    const safeStart = clamp(Math.round(startBead), 0, this.beadCount);
    const safeEnd = clamp(Math.round(endBead), safeStart, this.beadCount);
    const rowStart = this.beadStart[safeStart];
    const rowEnd = this.beadStart[safeEnd];
    const started = performance.now();
    let checksum = 2166136261;
    let errors = 0;
    const counts = Object.fromEntries(BIN_DEFS.map((bin) => [bin.id, 0]));
    for (let row = rowStart; row < rowEnd; row += 1) {
      const bead = this.bead[row];
      const pass = this.pass[row];
      const band = this.band[row];
      const value = this.intensity[row];
      if (bead < safeStart || bead >= safeEnd || pass < 1 || pass > this.passCount || band < 1 || band > 12 || value > 999) {
        errors += 1;
      }
      counts[binForIntensity(value).id] += 1;
      checksum ^= value + (bead * 131) + (pass * 17) + row;
      checksum = Math.imul(checksum, 16777619) >>> 0;
    }
    const elapsedMs = performance.now() - started;
    const checked = rowEnd - rowStart;
    return {
      startBead: safeStart,
      endBead: safeEnd,
      checked,
      errors,
      checksum: checksum.toString(16).padStart(8, '0'),
      binCounts: counts,
      elapsedMs: round(elapsedMs, 2),
      throughputPerSecond: Math.round((checked / (elapsedMs / 1000))),
      meetsTarget: checked / (elapsedMs / 1000) >= 80000
    };
  }

  checkAll() {
    return this.checkBeadRange(0, this.beadCount);
  }
}

export function createPerformanceIndex(options) {
  return new PerformanceIndex(options);
}
