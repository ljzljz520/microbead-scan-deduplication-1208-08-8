import { createHash } from 'node:crypto';
import { round } from '../domain.mjs';

export const RELEASE_POLICY = Object.freeze({
  id: 'bottle-release-line-v1',
  name: '换瓶检验放行线 v1（多视场去重密度）',
  densityUnit: 'particles-per-fov',
  // 密度 ≤ 1.0 颗/标准视场：放行；≥ 2.0：退回重洗；之间进入人工复核带。
  releaseDensityMax: 1.0,
  rewashDensityMin: 2.0,
  matchRadius: 16,
  slaMs: 2000,
  workerCount: 4
});

export const VERDICT = Object.freeze({
  RELEASE: 'release',
  REWASH: 'rewash',
  REINSPECT: 'reinspect'
});

export const VERDICT_TEXT = Object.freeze({
  release: '放行',
  rewash: '退回重洗',
  reinspect: '待复检'
});

// 密度区间取“去重证据括号”：
// 下界 = 至少被两个独立视场互证的簇数 / 协议视场数；
// 上界 = 全部去重簇数 / 协议视场数（含仅单视场露面、尚待复核的簇）。
export function densityInterval(dedup, protocolFovCount) {
  const k = Math.max(1, protocolFovCount);
  const low = dedup.confirmedClusterCount / k;
  const high = dedup.clusterCount / k;
  return {
    low: round(low, 4),
    high: round(high, 4),
    point: round(dedup.clusterCount / k, 4),
    unit: '颗/标准视场',
    method: 'cross-fov-evidence-bracket',
    confirmedClusters: dedup.confirmedClusterCount,
    totalClusters: dedup.clusterCount,
    protocolFovCount: k
  };
}

export function decideVerdict({ interval, pendingRegions = [], policy = RELEASE_POLICY }) {
  const reasons = [];
  if (pendingRegions.length > 0) {
    reasons.push('coverage-gap:存在无独立观测重叠的区域，必须补扫复检');
    return { status: VERDICT.REINSPECT, reasons, gate: 'coverage' };
  }
  const density = interval.point;
  if (density <= policy.releaseDensityMax) {
    if (interval.high > policy.releaseDensityMax) {
      reasons.push(`density-interval-crosses-release-limit:区间上界 ${interval.high} 超过放行上限 ${policy.releaseDensityMax}`);
      return { status: VERDICT.REINSPECT, reasons, gate: 'density-band' };
    }
    reasons.push(`density-${density}<=release-max-${policy.releaseDensityMax}`);
    return { status: VERDICT.RELEASE, reasons, gate: 'density' };
  }
  if (density >= policy.rewashDensityMin) {
    reasons.push(`density-${density}>=rewash-min-${policy.rewashDensityMin}`);
    return { status: VERDICT.REWASH, reasons, gate: 'density' };
  }
  reasons.push(`density-band:${policy.releaseDensityMax}<${density}<${policy.rewashDensityMin}，落入人工复核带`);
  return { status: VERDICT.REINSPECT, reasons, gate: 'density-band' };
}

export function canonicalStringify(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonicalStringify).join(',')}]`;
  const keys = Object.keys(value).sort();
  return `{${keys.map((key) => `${JSON.stringify(key)}:${canonicalStringify(value[key])}`).join(',')}}`;
}

export function sha256Hex(text) {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

export function sealPayload(payload) {
  return {
    algorithm: 'SHA-256',
    payloadHash: sha256Hex(canonicalStringify(payload)),
    sealedAt: payload.issuedAt ?? new Date().toISOString()
  };
}

export function verifySeal(document_) {
  if (!document_?.seal?.payloadHash) return { ok: false, reason: 'missing-seal' };
  const { seal, ...payload } = document_;
  const recomputed = sha256Hex(canonicalStringify(payload));
  return {
    ok: recomputed === seal.payloadHash,
    expectedHash: seal.payloadHash,
    recomputedHash: recomputed,
    algorithm: seal.algorithm ?? 'SHA-256'
  };
}

let certificateSequence = 0;
export function buildCertificate(input) {
  certificateSequence += 1;
  const {
    batchId,
    orderId,
    bottleCode,
    title,
    kind,
    issuedAt = '2026-12-10T09:30:00Z',
    protocolFovCount,
    shotFovCount,
    dedup,
    interval,
    verdict,
    coverage = null,
    pendingRegions = [],
    cleaningComparison = null,
    crossBatchLedger = null,
    calibration = null,
    evidenceLimit = 200,
    timing = null,
    policy = RELEASE_POLICY
  } = input;

  const evidenceClusters = dedup.clusters.slice(0, evidenceLimit).map((cluster) => ({
    clusterId: cluster.clusterId,
    centroid: cluster.centroid,
    appearanceCount: cluster.appearanceCount,
    memberCount: cluster.memberCount ?? cluster.members?.length ?? 0,
    fovIds: cluster.fovIds,
    passIds: cluster.passIds,
    repeatStackAppearance: cluster.repeatStackAppearance,
    medianIntensity: cluster.medianIntensity,
    maxIntensity: cluster.maxIntensity,
    confirmedByOverlap: cluster.confirmedByOverlap,
    members: cluster.members
  }));

  const rawObservationDensity = shotFovCount
    ? round(dedup.rawSpotCount / shotFovCount, 4)
    : null;

  const payload = {
    schema: 'bottle-release-cert/v1',
    certificateId: `REL-${batchId}-${String(certificateSequence).padStart(4, '0')}`,
    batchId,
    orderId: orderId ?? null,
    bottleCode: bottleCode ?? null,
    title: title ?? '换瓶检验放行签',
    kind: kind ?? 'bottle-release',
    issuedAt,
    linePolicy: {
      id: policy.id,
      releaseDensityMax: policy.releaseDensityMax,
      rewashDensityMin: policy.rewashDensityMin,
      matchRadius: policy.matchRadius
    },
    density: {
      value: interval.point,
      unit: interval.unit,
      intervalLow: interval.low,
      intervalHigh: interval.high,
      method: interval.method,
      protocolFovCount: interval.protocolFovCount,
      shotFovCount: shotFovCount ?? null,
      rawObservationDensity
    },
    verdict: {
      status: verdict.status,
      label: VERDICT_TEXT[verdict.status] ?? verdict.status,
      gate: verdict.gate ?? null,
      reasons: verdict.reasons ?? []
    },
    dedupSummary: {
      rawSpotCount: dedup.rawSpotCount,
      clusterCount: dedup.clusterCount,
      confirmedClusterCount: dedup.confirmedClusterCount,
      duplicateObservationCount: dedup.duplicateObservationCount,
      maxAppearance: dedup.maxAppearance,
      repeatInflationFactor: dedup.clusterCount ? round(dedup.rawSpotCount / dedup.clusterCount, 3) : 0
    },
    coverage: coverage
      ? {
        coverageRatio: coverage.coverageRatio ?? null,
        overlapRatio: coverage.overlapRatio ?? null,
        unionAreaFovEquivalents: coverage.unionAreaFovEquivalents ?? null,
        gridCellSize: coverage.cellSize ?? null,
        singleCoverageComponentCount: (coverage.singleCoverageComponents ?? []).length
      }
      : null,
    pendingRegions: pendingRegions.map((region) => ({
      regionId: region.regionId,
      name: region.name ?? region.regionId,
      bounds: region.bounds,
      coveringFovIds: region.coveringFovIds ?? [],
      coveringFovCount: region.coveringFovCount ?? (region.coveringFovIds?.length ?? 0),
      reason: region.reason ?? 'no-independent-overlap'
    })),
    cleaningComparison,
    crossBatchLedger,
    calibration,
    timing,
    review: {
      reviewerCanOpenRawSpots: true,
      evidenceClusterCount: evidenceClusters.length,
      evidenceTruncated: dedup.clusters.length > evidenceClusters.length,
      note: '复核员可按 clusterId / spotId / fovId 翻回全部原始亮点与所在视场。'
    },
    evidenceClusters
  };

  const seal = sealPayload(payload);
  return { ...payload, seal };
}

// 供 API 返回精简签件摘要（证据簇单独走详情接口）。
export function certificateSummary(cert) {
  return {
    certificateId: cert.certificateId,
    batchId: cert.batchId,
    orderId: cert.orderId,
    bottleCode: cert.bottleCode,
    title: cert.title,
    kind: cert.kind,
    issuedAt: cert.issuedAt,
    verdict: cert.verdict,
    density: cert.density,
    dedupSummary: cert.dedupSummary,
    pendingRegions: cert.pendingRegions,
    cleaningComparison: cert.cleaningComparison
      ? {
        washId: cert.cleaningComparison.washId,
        controlType: cert.cleaningComparison.controlType,
        beforeDensity: cert.cleaningComparison.beforeDensity ?? null,
        afterDensity: cert.cleaningComparison.afterDensity ?? null,
        reductionPct: cert.cleaningComparison.reductionPct ?? null
      }
      : null,
    seal: cert.seal
  };
}
