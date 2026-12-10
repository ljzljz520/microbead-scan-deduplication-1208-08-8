import { createBottleWorld } from './scenarios.mjs';
import {
  evaluateBlindRun,
  evaluateCalibration,
  evaluateSharedCodePair,
  replayLegacyRecord
} from './pipeline.mjs';
import { BottleArchiveStore } from './archive-store.mjs';
import { DEFAULT_BOTTLE_ARCHIVE_DIR } from './acceptance.mjs';
import { BottlePerfSigner } from './sign-service.mjs';
import { certificateSummary } from './certificate.mjs';

class BottleService {
  constructor(options = {}) {
    this.archive = new BottleArchiveStore(options.archiveDir ?? DEFAULT_BOTTLE_ARCHIVE_DIR);
    this._world = null;
    this._blind = null;
    this._legacy = null;
    this._calibration = null;
    this._pair = null;
    this._signer = null;
    this._lastPerf = null;
  }

  ensureEvaluated() {
    if (this._world) return;
    this._world = createBottleWorld();
    this._blind = this._world.blindRuns.map((run) => evaluateBlindRun(run));
    this._legacy = this._world.legacyRecords.map((record) => replayLegacyRecord(record));
    this._calibration = evaluateCalibration(this._world.calibration);
    this._pair = evaluateSharedCodePair(this._world.pair);
  }

  overview() {
    this.ensureEvaluated();
    const verdictCounts = this._blind.reduce((acc, item) => {
      acc[item.verdict.status] = (acc[item.verdict.status] ?? 0) + 1;
      return acc;
    }, {});
    const falseBlockedIds = this._legacy.filter((item) => item.falseBlocked).map((item) => item.legacyBatchId);
    return {
      generatedAt: this._world.generatedAt,
      policy: {
        id: 'bottle-release-line-v1',
        releaseDensityMax: 1.0,
        rewashDensityMin: 2.0,
        matchRadius: 16,
        slaMs: 2000,
        workerCount: 4
      },
      kpis: {
        blindRunCount: this._blind.length,
        exchangeCount: this._blind.filter((r) => r.kind === 'exchange').length,
        washControlCount: this._blind.filter((r) => r.kind === 'wash-control').length,
        worstAbsDeltaPerFov: Math.max(...this._blind.map((r) => r.absDeltaPerFov)),
        verdictCounts,
        calibrationIncrementErrorPct: this._calibration.countErrorPct,
        calibrationWithinTolerance: this._calibration.withinTolerance,
        falseBlockedCount: falseBlockedIds.length,
        pairAlreadyCounted: this._pair.ledger.alreadyCountedParticleCount,
        pairNewCount: this._pair.ledger.newParticleCount,
        pairPendingRegions: this._pair.orderB.pendingRegions.length
      },
      blind: this._blind.map((r) => ({
        batchId: r.batchId,
        orderId: r.orderId,
        bottleCode: r.bottleCode,
        kind: r.kind,
        title: r.title,
        truthParticleCount: r.truthParticleCount,
        singleClusters: r.single.clusterCount,
        multiClusters: r.multi.clusterCount,
        rawSpotCount: r.multi.rawSpotCount,
        maxAppearance: r.multi.maxAppearance,
        density: r.multi.density,
        intervalLow: r.multi.interval.low,
        intervalHigh: r.multi.interval.high,
        absDeltaPerFov: r.absDeltaPerFov,
        verdict: r.verdict.status,
        verdictLabel: r.verdict.label,
        gate: r.verdict.gate,
        pendingRegionIds: r.pendingRegions.map((p) => p.regionId),
        stress: r.stress,
        cleaningComparison: r.cleaningComparison
      })),
      calibration: {
        calibrationId: this._calibration.calibrationId,
        bottleCode: this._calibration.bottleCode,
        calibratedAdded: this._calibration.calibratedAdded,
        baselineClusterCount: this._calibration.baselineClusterCount,
        spikeClusterCount: this._calibration.spikeClusterCount,
        matchedBaselineClusters: this._calibration.matchedBaselineClusters,
        incrementCount: this._calibration.incrementCount,
        countErrorPct: this._calibration.countErrorPct,
        densityErrorPct: this._calibration.densityErrorPct,
        tolerancePct: this._calibration.tolerancePct,
        withinTolerance: this._calibration.withinTolerance
      },
      legacy: this._legacy.map((r) => ({
        legacyBatchId: r.legacyBatchId,
        bottleCode: r.bottleCode,
        recordedAt: r.recordedAt,
        group: r.group,
        hasTenfold: r.hasTenfold,
        expectedTruthCount: r.expectedTruthCount,
        legacyDecision: r.legacy.decision,
        legacyRawDensity: r.legacy.rawDensity,
        threshold: r.legacy.threshold,
        legacyReason: r.legacy.reason,
        naiveProtocolDensity: r.legacy.naiveProtocolDensity,
        newClusterCount: r.replay.clusterCount,
        newDensity: r.replay.density,
        intervalLow: r.replay.interval.low,
        intervalHigh: r.replay.interval.high,
        maxAppearance: r.replay.maxAppearance,
        inflationFactor: r.replay.inflationFactor,
        replayStatus: r.replay.status,
        replayLabel: r.replay.label,
        falseBlocked: r.falseBlocked
      })),
      pair: {
        sharedBottleCode: this._pair.sharedBottleCode,
        overlapWindow: this._pair.overlapWindow,
        orderA: {
          batchId: this._pair.orderA.batchId,
          orderId: this._pair.orderA.orderId,
          bottleCode: this._pair.orderA.bottleCode,
          status: this._pair.orderA.status,
          label: this._pair.orderA.label,
          density: this._pair.orderA.density,
          clusterCount: this._pair.orderA.clusterCount,
          cleaningComparison: this._pair.orderA.certificate.cleaningComparison
        },
        orderB: {
          batchId: this._pair.orderB.batchId,
          orderId: this._pair.orderB.orderId,
          bottleCode: this._pair.orderB.bottleCode,
          status: this._pair.orderB.status,
          label: this._pair.orderB.label,
          density: this._pair.orderB.density,
          interval: this._pair.orderB.interval,
          clusterCount: this._pair.orderB.clusterCount,
          pendingRegions: this._pair.orderB.pendingRegions,
          cleaningComparison: this._pair.orderB.certificate.cleaningComparison
        },
        ledger: this._pair.ledger
      }
    };
  }

  blindDetail(batchId) {
    this.ensureEvaluated();
    const index = this._blind.findIndex((r) => r.batchId === batchId);
    if (index < 0) return null;
    const evaluation = this._blind[index];
    const run = this._world.blindRuns[index];
    return {
      batchId,
      evaluation: {
        batchId: evaluation.batchId,
        orderId: evaluation.orderId,
        bottleCode: evaluation.bottleCode,
        kind: evaluation.kind,
        title: evaluation.title,
        protocolFovCount: evaluation.protocolFovCount,
        shotFovCount: evaluation.shotFovCount,
        single: evaluation.single,
        multi: evaluation.multi,
        densityDeltaPerFov: evaluation.densityDeltaPerFov,
        absDeltaPerFov: evaluation.absDeltaPerFov,
        regionCoverage: evaluation.regionCoverage,
        pendingRegions: evaluation.pendingRegions,
        verdict: evaluation.verdict,
        stress: evaluation.stress,
        cleaningComparison: evaluation.cleaningComparison
      },
      geometry: {
        frame: run.frame,
        regions: run.regions,
        singleScan: run.singleScan,
        multiScan: run.multiScan
      },
      certificate: evaluation.certificate
    };
  }

  legacyDetail(batchId) {
    this.ensureEvaluated();
    const index = this._legacy.findIndex((r) => r.legacyBatchId === batchId);
    if (index < 0) return null;
    const replay = this._legacy[index];
    const record = this._world.legacyRecords[index];
    return {
      legacyBatchId: batchId,
      record: {
        id: record.id,
        legacyBatchId: record.legacyBatchId,
        bottleCode: record.bottleCode,
        recordedAt: record.recordedAt,
        group: record.group,
        hasTenfold: record.hasTenfold,
        expectedTruthCount: record.expectedTruthCount,
        legacyDecision: record.legacyDecision,
        legacyReason: record.legacyReason,
        legacyRawDensity: record.legacyRawDensity,
        protocolFovCount: record.protocolFovCount,
        fovs: record.fovs,
        spots: record.spots
      },
      replay: {
        legacy: replay.legacy,
        replay: replay.replay,
        falseBlocked: replay.falseBlocked
      },
      certificate: replay.certificate
    };
  }

  pairDetail() {
    this.ensureEvaluated();
    const pair = this._pair;
    return {
      sharedBottleCode: pair.sharedBottleCode,
      pair: this._world.pair,
      result: {
        orderA: { ...pair.orderA, certificate: certificateSummary(pair.orderA.certificate) },
        orderB: { ...pair.orderB, certificate: certificateSummary(pair.orderB.certificate) },
        ledger: pair.ledger
      },
      certificates: {
        orderA: pair.orderA.certificate,
        orderB: pair.orderB.certificate
      }
    };
  }

  certificate(batchId) {
    this.ensureEvaluated();
    const blind = this._blind.find((r) => r.batchId === batchId);
    if (blind) return { source: 'blind', certificate: blind.certificate };
    const legacy = this._legacy.find((r) => r.legacyBatchId === batchId);
    if (legacy) return { source: 'legacy-replay', certificate: legacy.certificate };
    if (this._pair.orderA.batchId === batchId) return { source: 'shared-pair-A', certificate: this._pair.orderA.certificate };
    if (this._pair.orderB.batchId === batchId) return { source: 'shared-pair-B', certificate: this._pair.orderB.certificate };
    if (this._lastPerf?.certificate.batchId === batchId) {
      return { source: 'performance-readback', certificate: this._lastPerf.certificate, timing: this._lastPerf.timing };
    }
    return null;
  }

  async runPerformanceSign(options = {}) {
    if (!this._signer) this._signer = new BottlePerfSigner({ workerCount: 4 });
    const result = await this._signer.sign();
    this._lastPerf = result;
    if (options.seal !== false) {
      const entry = await this.archive.seal(result.certificate);
      result.archiveEntry = entry;
    }
    return result;
  }

  async sealCanonicalCertificates() {
    this.ensureEvaluated();
    const certs = [
      ...this._blind.map((item) => item.certificate),
      this._pair.orderA.certificate,
      this._pair.orderB.certificate
    ];
    const entries = [];
    for (const certificate of certs) entries.push(await this.archive.seal(certificate));
    const verification = await this.archive.verifyAll();
    return { sealedCount: entries.length, entries, verification };
  }

  async closePerformanceSigner() {
    if (this._signer) {
      await this._signer.close();
      this._signer = null;
    }
  }
}

let singleton = null;
export function getBottleService() {
  if (!singleton) singleton = new BottleService();
  return singleton;
}
