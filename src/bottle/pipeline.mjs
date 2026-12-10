import { clusterSpots, evaluateRegions, matchClustersAcross } from './geometry.mjs';
import {
  RELEASE_POLICY,
  buildCertificate,
  decideVerdict,
  densityInterval
} from './certificate.mjs';

const FIXED_ISSUED_AT = '2026-12-10T09:30:00Z';

function coverageForRegions(regions, fovs) {
  const evaluated = evaluateRegions(regions, fovs);
  const pending = evaluated
    .filter((region) => region.required !== false && !region.hasIndependentOverlap)
    .map((region) => ({
      ...region,
      reason: 'no-independent-overlap：该区域只有单个视场覆盖，缺少可互相印证的独立观测'
    }));
  return { evaluated, pending };
}

// 盲测瓶次：单扫参照 vs 多视场去重，输出密度差与放行签。
export function evaluateBlindRun(run, options = {}) {
  const policy = options.policy ?? RELEASE_POLICY;
  const matchRadius = options.matchRadius ?? policy.matchRadius;
  const singleDedup = clusterSpots(run.singleScan.spots, run.singleScan.fovs, { matchRadius });
  const multiDedup = clusterSpots(run.multiScan.spots, run.multiScan.fovs, { matchRadius });

  const singleInterval = densityInterval(singleDedup, run.protocolFovCount);
  const multiInterval = densityInterval(multiDedup, run.protocolFovCount);
  const absDeltaPerFov = Math.abs(multiInterval.point - singleInterval.point);

  const { evaluated: regionCoverage, pending } = coverageForRegions(run.regions, run.multiScan.fovs);
  const verdict = decideVerdict({ interval: multiInterval, pendingRegions: pending, policy });

  const certificate = buildCertificate({
    batchId: run.batchId,
    orderId: run.orderId,
    bottleCode: run.bottleCode,
    title: run.title,
    kind: run.kind,
    issuedAt: FIXED_ISSUED_AT,
    protocolFovCount: run.protocolFovCount,
    shotFovCount: run.multiScan.fovs.length,
    dedup: multiDedup,
    interval: multiInterval,
    verdict,
    coverage: {
      coverageRatio: 1,
      overlapRatio: regionCoverage.filter((r) => r.hasIndependentOverlap).length / Math.max(1, regionCoverage.length),
      unionAreaFovEquivalents: null,
      cellSize: null,
      singleCoverageComponents: []
    },
    pendingRegions: pending,
    cleaningComparison: run.cleaningComparison,
    policy
  });

  const stressCluster = run.truth?.stress
    ? multiDedup.clusters.find((cluster) => cluster.repeatStackAppearance === 10) ?? null
    : null;

  return {
    batchId: run.batchId,
    orderId: run.orderId,
    bottleCode: run.bottleCode,
    kind: run.kind,
    title: run.title,
    protocolFovCount: run.protocolFovCount,
    shotFovCount: run.multiScan.fovs.length,
    single: {
      clusterCount: singleDedup.clusterCount,
      rawSpotCount: singleDedup.rawSpotCount,
      density: singleInterval.point,
      interval: singleInterval
    },
    multi: {
      clusterCount: multiDedup.clusterCount,
      rawSpotCount: multiDedup.rawSpotCount,
      maxAppearance: multiDedup.maxAppearance,
      confirmedClusterCount: multiDedup.confirmedClusterCount,
      density: multiInterval.point,
      interval: multiInterval
    },
    densityDeltaPerFov: Math.round((multiInterval.point - singleInterval.point) * 10000) / 10000,
    absDeltaPerFov: Math.round(absDeltaPerFov * 10000) / 10000,
    regionCoverage,
    pendingRegions: pending,
    verdict,
    stress: run.truth?.stress ? {
      stackFovCount: run.truth.stress.stackFovCount,
      stressClusterId: stressCluster?.clusterId ?? null,
      stressAppearance: stressCluster?.appearanceCount ?? 0,
      stressStackAppearance: stressCluster?.repeatStackAppearance ?? 0
    } : null,
    truthParticleCount: run.truth?.particleCount ?? null,
    cleaningComparison: run.cleaningComparison,
    certificate
  };
}

// 旧记录按同一条放行线重演：旧规则结论保留，新去重结论给出误拦判定。
export function replayLegacyRecord(record, options = {}) {
  const policy = options.policy ?? RELEASE_POLICY;
  const matchRadius = options.matchRadius ?? policy.matchRadius;
  const dedup = clusterSpots(record.spots, record.fovs, { matchRadius });
  const interval = densityInterval(dedup, record.protocolFovCount);
  const verdict = decideVerdict({ interval, pendingRegions: [], policy });
  const naiveProtocolDensity = Math.round((record.spots.length / record.protocolFovCount) * 1000) / 1000;
  const falseBlocked = record.legacyDecision === 'blocked' && verdict.status === 'release';
  const certificate = buildCertificate({
    batchId: record.legacyBatchId,
    orderId: null,
    bottleCode: record.bottleCode,
    title: `旧记录重演 · ${record.legacyBatchId}`,
    kind: 'legacy-replay',
    issuedAt: FIXED_ISSUED_AT,
    protocolFovCount: record.protocolFovCount,
    shotFovCount: record.fovs.length,
    dedup,
    interval,
    verdict,
    pendingRegions: [],
    cleaningComparison: null,
    policy
  });
  return {
    legacyBatchId: record.legacyBatchId,
    bottleCode: record.bottleCode,
    recordedAt: record.recordedAt,
    group: record.group,
    hasTenfold: record.hasTenfold,
    expectedTruthCount: record.expectedTruthCount,
    legacy: {
      rawSpotCount: record.legacyRawSpotCount,
      protocolFovCount: record.protocolFovCount,
      rawDensity: record.legacyRawDensity,
      threshold: record.legacyBlockThreshold,
      decision: record.legacyDecision,
      reason: record.legacyReason,
      naiveProtocolDensity
    },
    replay: {
      clusterCount: dedup.clusterCount,
      confirmedClusterCount: dedup.confirmedClusterCount,
      maxAppearance: dedup.maxAppearance,
      rawSpotCount: dedup.rawSpotCount,
      inflationFactor: dedup.clusterCount ? Math.round((dedup.rawSpotCount / dedup.clusterCount) * 100) / 100 : 0,
      density: interval.point,
      interval,
      status: verdict.status,
      label: verdict.label,
      reasons: verdict.reasons
    },
    falseBlocked,
    certificate
  };
}

// 校准瓶：基线簇与加粒后簇跨扫描匹配，增量必须还原标定量。
export function evaluateCalibration(cal, options = {}) {
  const policy = options.policy ?? RELEASE_POLICY;
  const matchRadius = options.matchRadius ?? policy.matchRadius;
  const baseline = clusterSpots(cal.baselineScan.spots, cal.baselineScan.fovs, { matchRadius });
  const spike = clusterSpots(cal.spikeScan.spots, cal.spikeScan.fovs, { matchRadius });
  const match = matchClustersAcross(baseline.clusters, spike.clusters, { matchRadius: matchRadius * 1.25 });
  const incrementCount = match.newCount;
  const calibrated = cal.calibratedAdded;
  const errorPct = Math.abs(incrementCount - calibrated) / calibrated * 100;
  const k = cal.protocolFovCount;
  const calibratedDensity = calibrated / k;
  const incrementDensity = incrementCount / k;
  const densityErrorPct = Math.abs(incrementDensity - calibratedDensity) / calibratedDensity * 100;
  const withinTolerance = errorPct <= 5 && densityErrorPct <= 5;
  return {
    calibrationId: cal.calibrationId,
    bottleCode: cal.bottleCode,
    protocolFovCount: k,
    calibratedAdded: calibrated,
    baselineClusterCount: baseline.clusterCount,
    spikeClusterCount: spike.clusterCount,
    matchedBaselineClusters: match.matchedCount,
    incrementCount,
    incrementDensity: Math.round(incrementDensity * 4) / 4,
    calibratedDensity: Math.round(calibratedDensity * 4) / 4,
    countErrorPct: Math.round(errorPct * 1000) / 1000,
    densityErrorPct: Math.round(densityErrorPct * 1000) / 1000,
    tolerancePct: 5,
    withinTolerance,
    matchPairs: match.pairs,
    newClusterIds: match.newClusters.map((cluster) => cluster.clusterId),
    baselineDedup: baseline,
    spikeDedup: spike
  };
}

// 共用瓶码双单：A 先签封作为跨单账本；B 与 A 的封存簇匹配，识别早先已计残粒与唯一新增。
export function evaluateSharedCodePair(pair, options = {}) {
  const policy = options.policy ?? RELEASE_POLICY;
  const matchRadius = options.matchRadius ?? policy.matchRadius;

  const resultA = evaluateBlindRun({
    batchId: pair.orderA.batchId,
    orderId: pair.orderA.orderId,
    bottleCode: pair.orderA.bottleCode,
    title: pair.orderA.title,
    kind: pair.orderA.kind,
    protocolFovCount: pair.orderA.protocolFovCount,
    regions: pair.orderA.regions,
    singleScan: pair.orderA.scan,
    multiScan: pair.orderA.scan,
    cleaningComparison: pair.orderA.cleaningComparison,
    truth: { particleCount: pair.overlapParticles.length, stress: null }
  }, { policy, matchRadius });
  // A 的扫描本身就是多视场重叠扫描；单扫参照不存在，密度直接取去重结果。
  const dedupA = clusterSpots(pair.orderA.scan.spots, pair.orderA.scan.fovs, { matchRadius });

  const dedupB = clusterSpots(pair.orderB.scan.spots, pair.orderB.scan.fovs, { matchRadius });
  const crossMatch = matchClustersAcross(dedupA.clusters, dedupB.clusters, { matchRadius: matchRadius * 1.25 });

  const { pending } = coverageForRegions(pair.orderB.regions, pair.orderB.scan.fovs);
  const intervalB = densityInterval(dedupB, pair.orderB.protocolFovCount);
  const verdictB = decideVerdict({ interval: intervalB, pendingRegions: pending, policy });

  const matchedIncomingIds = new Set(crossMatch.pairs.map((p) => p.incomingClusterId));
  const alreadyCounted = crossMatch.pairs.map((pairItem) => {
    const incoming = dedupB.clusters.find((c) => c.clusterId === pairItem.incomingClusterId);
    return {
      baseClusterId: pairItem.baseClusterId,
      incomingClusterId: pairItem.incomingClusterId,
      centroid: incoming?.centroid ?? null,
      appearanceCount: incoming?.appearanceCount ?? 0,
      priorBatchId: pair.orderA.batchId,
      priorOrderId: pair.orderA.orderId
    };
  });
  const newClusters = dedupB.clusters.filter((c) => !matchedIncomingIds.has(c.clusterId));

  const ledger = {
    sharedBottleCode: pair.sharedBottleCode,
    priorBatchId: pair.orderA.batchId,
    priorOrderId: pair.orderA.orderId,
    overlapWindow: pair.overlapWindow,
    alreadyCountedParticleCount: crossMatch.matchedCount,
    newParticleCount: crossMatch.newCount,
    alreadyCounted: alreadyCounted,
    newClusters: newClusters.map((cluster) => ({
      clusterId: cluster.clusterId,
      centroid: cluster.centroid,
      appearanceCount: cluster.appearanceCount,
      fovIds: cluster.fovIds,
      medianIntensity: cluster.medianIntensity
    })),
    rule: '共用瓶码同帧注册：与早先签封批次匹配上的残粒只作跨单证据，不重复计入新单增量。'
  };

  const certificateB = buildCertificate({
    batchId: pair.orderB.batchId,
    orderId: pair.orderB.orderId,
    bottleCode: pair.orderB.bottleCode,
    title: pair.orderB.title,
    kind: pair.orderB.kind,
    issuedAt: FIXED_ISSUED_AT,
    protocolFovCount: pair.orderB.protocolFovCount,
    shotFovCount: pair.orderB.scan.fovs.length,
    dedup: dedupB,
    interval: intervalB,
    verdict: verdictB,
    coverage: {
      coverageRatio: 1,
      overlapRatio: 1 - pending.length / Math.max(1, pair.orderB.regions.length),
      unionAreaFovEquivalents: null,
      cellSize: null,
      singleCoverageComponents: []
    },
    pendingRegions: pending,
    cleaningComparison: pair.orderB.cleaningComparison,
    crossBatchLedger: ledger,
    policy
  });

  return {
    sharedBottleCode: pair.sharedBottleCode,
    orderA: {
      batchId: pair.orderA.batchId,
      orderId: pair.orderA.orderId,
      status: resultA.verdict.status,
      label: resultA.verdict.label,
      density: resultA.multi.density,
      clusterCount: dedupA.clusterCount,
      certificate: resultA.certificate
    },
    orderB: {
      batchId: pair.orderB.batchId,
      orderId: pair.orderB.orderId,
      status: verdictB.status,
      label: verdictB.label,
      density: intervalB.point,
      interval: intervalB,
      clusterCount: dedupB.clusterCount,
      pendingRegions: pending,
      certificate: certificateB
    },
    ledger
  };
}
