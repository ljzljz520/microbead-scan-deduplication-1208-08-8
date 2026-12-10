import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createBottleWorld } from './scenarios.mjs';
import {
  evaluateBlindRun,
  evaluateCalibration,
  evaluateSharedCodePair,
  replayLegacyRecord
} from './pipeline.mjs';
import { BottleArchiveStore } from './archive-store.mjs';
import { BottlePerfSigner } from './sign-service.mjs';
import { verifySeal } from './certificate.mjs';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
export const DEFAULT_BOTTLE_ARCHIVE_DIR = path.join(repoRoot, '.tmp', 'bottle-archive');

const REQUIRED_DELTA = 0.1;
const REQUIRED_TOLERANCE_PCT = 5;
const REQUIRED_SLA_MS = 2000;
const FALSE_BLOCKED_IDS = [
  'OLD-20260918-01',
  'OLD-20260918-02',
  'OLD-20260918-03',
  'OLD-20260918-04',
  'OLD-20260918-05',
  'OLD-20260918-06'
];

function compactBlind(result) {
  return {
    batchId: result.batchId,
    orderId: result.orderId,
    bottleCode: result.bottleCode,
    kind: result.kind,
    title: result.title,
    truthParticleCount: result.truthParticleCount,
    singleClusters: result.single.clusterCount,
    multiClusters: result.multi.clusterCount,
    rawSpotCount: result.multi.rawSpotCount,
    maxAppearance: result.multi.maxAppearance,
    density: result.multi.density,
    densityLow: result.multi.interval.low,
    densityHigh: result.multi.interval.high,
    densityDeltaPerFov: result.densityDeltaPerFov,
    absDeltaPerFov: result.absDeltaPerFov,
    verdict: result.verdict.status,
    verdictLabel: result.verdict.label,
    pendingRegionIds: result.pendingRegions.map((region) => region.regionId),
    stress: result.stress,
    washId: result.cleaningComparison?.washId ?? null
  };
}

// 换瓶检验台六条验收线的总装：数据 → 判定 → 签封 → 档案 → 性能 SLA。
export async function runBottleAcceptance(options = {}) {
  const archiveDir = options.archiveDir ?? DEFAULT_BOTTLE_ARCHIVE_DIR;
  const checks = [];
  const check = (name, passed, details = {}) => checks.push({ name, passed: Boolean(passed), details });

  const world = createBottleWorld();

  // 1) 盲测语料：12 真换瓶 + 4 原瓶冲洗 = 16 瓶次。
  const blind = world.blindRuns.map((run) => evaluateBlindRun(run));
  const exchangeRuns = blind.filter((item) => item.kind === 'exchange');
  const washControlRuns = blind.filter((item) => item.kind === 'wash-control');
  check('换瓶盲测：12单真换瓶 + 4单原瓶冲洗共16瓶次',
    blind.length === 16 && exchangeRuns.length === 12 && washControlRuns.length === 4, {
      total: blind.length,
      exchange: exchangeRuns.length,
      washControl: washControlRuns.length,
      batchIds: blind.map((item) => item.batchId)
    });

  // 2) 多遍去重密度 vs 单扫参照：每视场差 < 0.1。
  const worstDelta = Math.max(...blind.map((item) => item.absDeltaPerFov));
  const deltaOk = blind.every((item) => item.absDeltaPerFov < REQUIRED_DELTA);
  check(`换瓶盲测：同颗粒最多重复10次时，去重密度与单扫参照差 < ${REQUIRED_DELTA} 颗/视场`,
    deltaOk && worstDelta < REQUIRED_DELTA, {
      thresholdPerFov: REQUIRED_DELTA,
      worstAbsDeltaPerFov: worstDelta,
      maxAppearanceObserved: Math.max(...blind.map((item) => item.multi.maxAppearance)),
      perRun: blind.map(compactBlind)
    });

  // 3) 十倍堆叠应力瓶次：指定簇保留恰好 10 个 repeat-stack 视场证据。
  const stressRun = blind.find((item) => item.batchId === 'BATCH-20261210-B003');
  const stressOk = Boolean(stressRun?.stress &&
    stressRun.stress.stressStackAppearance === 10 &&
    stressRun.stress.stressAppearance >= 10 &&
    stressRun.verdict.status === 'release');
  check('换瓶盲测：B003 十倍同点堆叠下原始亮点仍可聚回同一物理颗粒（10个堆叠视场）',
    stressOk, {
      batchId: 'BATCH-20261210-B003',
      stress: stressRun?.stress ?? null,
      verdict: stressRun?.verdict.status ?? null,
      clusterCount: stressRun?.multi.clusterCount ?? null,
      rawSpotCount: stressRun?.multi.rawSpotCount ?? null
    });

  // 4) 放行分布与逐瓶结论：14 放行 / 2 退回重洗（B011/B012 高密度真脏）。
  const verdictCounts = blind.reduce((acc, item) => {
    acc[item.verdict.status] = (acc[item.verdict.status] ?? 0) + 1;
    return acc;
  }, {});
  const rewashIds = blind.filter((item) => item.verdict.status === 'rewash').map((item) => item.batchId);
  const releaseIds = blind.filter((item) => item.verdict.status === 'release').map((item) => item.batchId);
  const verdictOk = verdictCounts.release === 14 && verdictCounts.rewash === 2 &&
    JSON.stringify(rewashIds) === JSON.stringify(['BATCH-20261210-B011', 'BATCH-20261210-B012']);
  check('换瓶判定：14瓶放行（含4原瓶冲洗）与2瓶高密度退回重洗，阈值线 v1',
    verdictOk, { verdictCounts, releaseIds, rewashIds, policy: 'release<=1.0；rewash>=2.0；之间/覆盖缺口→待复检' });

  // 5) 校准瓶：新增独立颗粒的还原增量在 ±5% 内。
  const calibration = evaluateCalibration(world.calibration);
  check(`换瓶校准：校准瓶新增 ${calibration.calibratedAdded} 颗独立颗粒，增量还原误差 ≤ ±${REQUIRED_TOLERANCE_PCT}%`,
    calibration.withinTolerance &&
    calibration.incrementCount === calibration.calibratedAdded &&
    calibration.countErrorPct <= REQUIRED_TOLERANCE_PCT &&
    calibration.densityErrorPct <= REQUIRED_TOLERANCE_PCT, {
      calibrationId: calibration.calibrationId,
      bottleCode: calibration.bottleCode,
      calibratedAdded: calibration.calibratedAdded,
      baselineClusterCount: calibration.baselineClusterCount,
      spikeClusterCount: calibration.spikeClusterCount,
      matchedBaselineClusters: calibration.matchedBaselineClusters,
      incrementCount: calibration.incrementCount,
      incrementDensity: calibration.incrementDensity,
      calibratedDensity: calibration.calibratedDensity,
      countErrorPct: calibration.countErrorPct,
      densityErrorPct: calibration.densityErrorPct,
      tolerancePct: REQUIRED_TOLERANCE_PCT
    });

  // 6) 历史重演：精确找回 6 个因 naive 重复计数被误拦的旧批次。
  const legacy = world.legacyRecords.map((record) => replayLegacyRecord(record));
  const falseBlockedIds = legacy.filter((item) => item.falseBlocked).map((item) => item.legacyBatchId).sort();
  const legacyOk = JSON.stringify(falseBlockedIds) === JSON.stringify([...FALSE_BLOCKED_IDS].sort()) &&
    legacy.filter((item) => item.group === 'correct-block').every((item) => item.replay.status === 'rewash') &&
    legacy.filter((item) => item.group === 'clean-released').every((item) => item.replay.status === 'release');
  check('历史重演：旧线 naive 计数造成的6个误拦批次被同一条放行线翻回放行',
    legacyOk, {
      falseBlockedIds,
      expectedFalseBlockedIds: FALSE_BLOCKED_IDS,
      replays: legacy.map((item) => ({
        legacyBatchId: item.legacyBatchId,
        group: item.group,
        hasTenfold: item.hasTenfold,
        legacyDecision: item.legacy.decision,
        legacyRawDensity: item.legacy.rawDensity,
        newClusterCount: item.replay.clusterCount,
        newDensity: item.replay.density,
        maxAppearance: item.replay.maxAppearance,
        inflationFactor: item.replay.inflationFactor,
        replayStatus: item.replay.status,
        falseBlocked: item.falseBlocked
      }))
    });

  // 7) 共用瓶码双单：6 个早先已计残粒跨单匹配，新瓶恰多 1 颗，缺口区域显式待复检。
  const pair = evaluateSharedCodePair(world.pair);
  const pendingIds = pair.orderB.pendingRegions.map((region) => region.regionId);
  const gapRegion = pair.orderB.pendingRegions.find((region) => region.regionId === 'REGION-SW-GAP');
  const pairOk = pair.sharedBottleCode === 'BC-SHARED-0917' &&
    pair.orderA.status === 'release' &&
    pair.orderB.status === 'reinspect' &&
    pair.ledger.alreadyCountedParticleCount === 6 &&
    pair.ledger.newParticleCount === 1 &&
    pair.ledger.newClusters.length === 1 &&
    JSON.stringify(pendingIds) === JSON.stringify(['REGION-SW-GAP']) &&
    gapRegion?.coveringFovCount === 1;
  check('共用瓶码双单：早先6颗残粒只作跨单证据，新瓶恰多1颗；无独立重叠的西南角显式列为待复检',
    pairOk, {
      sharedBottleCode: pair.sharedBottleCode,
      orderA: { batchId: pair.orderA.batchId, orderId: pair.orderA.orderId, status: pair.orderA.status, density: pair.orderA.density, clusterCount: pair.orderA.clusterCount },
      orderB: { batchId: pair.orderB.batchId, orderId: pair.orderB.orderId, status: pair.orderB.status, density: pair.orderB.density, clusterCount: pair.orderB.clusterCount },
      ledger: {
        alreadyCountedParticleCount: pair.ledger.alreadyCountedParticleCount,
        newParticleCount: pair.ledger.newParticleCount,
        alreadyCounted: pair.ledger.alreadyCounted,
        newClusters: pair.ledger.newClusters
      },
      pendingRegions: pair.orderB.pendingRegions
    });

  // 8) 签封档案：16 盲测签 + 双单 2 签 + 性能签全部按瓶批落盘并通过 SHA-256 校验，
  //    且每份签都挂接按瓶批对应的清洗对照。
  const store = new BottleArchiveStore(archiveDir);
  const sealed = [];
  for (const result of blind) {
    sealed.push(await store.seal(result.certificate));
  }
  sealed.push(await store.seal(pair.orderA.certificate));
  sealed.push(await store.seal(pair.orderB.certificate));

  const signer = new BottlePerfSigner({ workerCount: 4 });
  let performanceResult;
  let perfSealValid = false;
  try {
    await signer.warmup();
    performanceResult = await signer.sign();
    perfSealValid = verifySeal(performanceResult.certificate).ok;
    sealed.push(await store.seal(performanceResult.certificate));
  } finally {
    await signer.close();
  }

  const archiveVerify = await store.verifyAll();
  const inMemorySeals = [
    ...blind.map((item) => item.certificate),
    pair.orderA.certificate,
    pair.orderB.certificate,
    performanceResult?.certificate
  ].filter(Boolean);
  const allInMemorySealsValid = inMemorySeals.every((cert) => verifySeal(cert).ok);

  const cleaningLinks = [
    ...blind.map((item) => ({ batchId: item.batchId, washId: item.cleaningComparison?.washId ?? null, certWashId: item.certificate.cleaningComparison?.washId ?? null })),
    { batchId: pair.orderA.batchId, washId: world.pair.orderA.cleaningComparison.washId, certWashId: pair.orderA.certificate.cleaningComparison?.washId ?? null },
    { batchId: pair.orderB.batchId, washId: world.pair.orderB.cleaningComparison.washId, certWashId: pair.orderB.certificate.cleaningComparison?.washId ?? null }
  ];
  const cleaningLinked = cleaningLinks.every((link) => link.washId && link.washId === link.certWashId);

  const archiveOk = sealed.length === 19 &&
    archiveVerify.total === sealed.length &&
    archiveVerify.allOk &&
    allInMemorySealsValid &&
    perfSealValid &&
    cleaningLinked;
  check('封存归档：19份放行签按瓶批落盘 .tmp/bottle-archive，SHA-256 签封全部可验，清洗对照逐批对应',
    archiveOk, {
      archiveDir,
      sealedCount: sealed.length,
      manifestVerifiedTotal: archiveVerify.total,
      manifestVerifiedOk: archiveVerify.okCount,
      manifestAllOk: archiveVerify.allOk,
      inMemorySealCount: inMemorySeals.length,
      allInMemorySealsValid,
      perfSealValid,
      cleaningLinkCount: cleaningLinks.length,
      cleaningLinked,
      entries: sealed.map((entry) => ({ batchId: entry.batchId, verdict: entry.verdict, washId: entry.washId, payloadHash: entry.payloadHash }))
    });

  // 9) 性能 SLA：四核 worker 回读 80×50,000=4,000,000 点并生成可复核签件 < 2s。
  const timing = performanceResult.timing;
  const perfOk = timing.scannedPoints === 4_000_000 &&
    timing.totalPoints === 4_000_000 &&
    timing.meetsSla &&
    timing.totalMs < REQUIRED_SLA_MS &&
    performanceResult.certificate.evidenceClusters.length === 12 &&
    performanceResult.certificate.dedupSummary.clusterCount === 12;
  check(`性能SLA：四核回读400万点并生成带原始亮点证据的放行签 < ${REQUIRED_SLA_MS}ms`,
    perfOk, {
      slaMs: REQUIRED_SLA_MS,
      totalMs: timing.totalMs,
      workerWallMs: timing.workerWallMs,
      mergeMs: timing.mergeMs,
      clusterMs: timing.clusterMs,
      certBuildSealMs: timing.certBuildSealMs,
      workerCount: timing.workerCount,
      fovCount: timing.fovCount,
      pointsPerFov: timing.pointsPerFov,
      scannedPoints: timing.scannedPoints,
      candidateCount: performanceResult.certificate.dedupSummary.rawSpotCount,
      clusterCount: performanceResult.certificate.dedupSummary.clusterCount,
      maxAppearance: performanceResult.certificate.dedupSummary.maxAppearance,
      throughputPointsPerSecond: timing.throughputPointsPerSecond,
      certificateId: performanceResult.certificate.certificateId,
      verdict: performanceResult.certificate.verdict.status
    });

  const metrics = {
    blind: {
      total: blind.length,
      exchangeCount: exchangeRuns.length,
      washControlCount: washControlRuns.length,
      worstAbsDeltaPerFov: worstDelta,
      thresholdPerFov: REQUIRED_DELTA,
      verdictCounts,
      runs: blind.map(compactBlind)
    },
    calibration: {
      calibrationId: calibration.calibrationId,
      calibratedAdded: calibration.calibratedAdded,
      baselineClusterCount: calibration.baselineClusterCount,
      spikeClusterCount: calibration.spikeClusterCount,
      matchedBaselineClusters: calibration.matchedBaselineClusters,
      incrementCount: calibration.incrementCount,
      countErrorPct: calibration.countErrorPct,
      densityErrorPct: calibration.densityErrorPct,
      tolerancePct: REQUIRED_TOLERANCE_PCT,
      withinTolerance: calibration.withinTolerance
    },
    legacy: {
      total: legacy.length,
      falseBlockedIds,
      expectedFalseBlockedIds: FALSE_BLOCKED_IDS,
      replays: legacy.map((item) => ({
        legacyBatchId: item.legacyBatchId,
        bottleCode: item.bottleCode,
        group: item.group,
        hasTenfold: item.hasTenfold,
        legacyDecision: item.legacy.decision,
        legacyRawDensity: item.legacy.rawDensity,
        threshold: item.legacy.threshold,
        newClusterCount: item.replay.clusterCount,
        newDensity: item.replay.density,
        maxAppearance: item.replay.maxAppearance,
        inflationFactor: item.replay.inflationFactor,
        replayStatus: item.replay.status,
        replayLabel: item.replay.label,
        falseBlocked: item.falseBlocked
      }))
    },
    pair: {
      sharedBottleCode: pair.sharedBottleCode,
      orderA: {
        batchId: pair.orderA.batchId, orderId: pair.orderA.orderId, bottleCode: pair.orderA.bottleCode,
        status: pair.orderA.status, label: pair.orderA.label, density: pair.orderA.density, clusterCount: pair.orderA.clusterCount,
        washId: pair.orderA.certificate.cleaningComparison?.washId ?? null
      },
      orderB: {
        batchId: pair.orderB.batchId, orderId: pair.orderB.orderId, bottleCode: pair.orderB.bottleCode,
        status: pair.orderB.status, label: pair.orderB.label, density: pair.orderB.density, clusterCount: pair.orderB.clusterCount,
        interval: pair.orderB.interval,
        pendingRegions: pair.orderB.pendingRegions,
        washId: pair.orderB.certificate.cleaningComparison?.washId ?? null
      },
      ledger: pair.ledger
    },
    archive: {
      dir: archiveDir,
      sealedCount: sealed.length,
      verify: archiveVerify,
      cleaningLinkCount: cleaningLinks.length,
      cleaningLinked
    },
    performance: {
      ...timing,
      certificateId: performanceResult.certificate.certificateId,
      verdict: performanceResult.certificate.verdict.status,
      clusterCount: performanceResult.certificate.dedupSummary.clusterCount,
      meetsSla: timing.meetsSla
    }
  };

  return {
    ok: checks.every((item) => item.passed),
    checks,
    metrics
  };
}
