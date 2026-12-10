import { mkdir, writeFile } from 'node:fs/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import path from 'node:path';
import { addBrightBeads, addEngravedPass, createDemoPlates } from './scenarios.mjs';
import {
  getBeadDetail,
  getPendingTrace,
  recomputeVoucherDenominator,
  reconcilePlate
} from './reconcile.mjs';
import { PerformanceIndex } from './performance-store.mjs';
import { maxSharePpError, round } from './domain.mjs';
import { runBottleAcceptance } from './bottle/acceptance.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function percent(value) {
  return `${round(value * 100, 4)}%`;
}

export async function runVerification() {
  const checks = [];
  const metrics = {};

  function check(name, condition, details = {}) {
    const passed = Boolean(condition);
    checks.push({ name, passed, details });
    if (!passed) console.error(`FAIL ${name}`, details);
    return passed;
  }

  const world = createDemoPlates();

  const sample = world.sample;
  const sampleReconciled = reconcilePlate(sample);
  const sampleFirstPassObservations = sample.observations.filter((observation) => observation.passId === 'SAMPLE-P1');
  const sampleSingleReconciled = reconcilePlate(sample, { observations: sampleFirstPassObservations });
  const sampleShareByBeadAll = new Map(sampleReconciled.rows.map((row) => [row.beadNo, row.physicalShare]));
  const sampleShareByBeadSingle = new Map(sampleSingleReconciled.rows.map((row) => [row.beadNo, row.physicalShare]));
  const sampleSharesIdentical = sampleReconciled.rows.length === 60 &&
    sampleSingleReconciled.rows.length === 60 &&
    sampleReconciled.rows.every((row) => {
      const allShare = sampleShareByBeadAll.get(row.beadNo);
      const singleShare = sampleShareByBeadSingle.get(row.beadNo);
      return Math.abs(allShare - 1 / 60) < 1e-12 && Math.abs(allShare - singleShare) < 1e-12;
    });
  const sampleTierErrorPp = maxSharePpError(sampleReconciled.ledgerShares, sampleSingleReconciled.ledgerShares);
  const sampleDetail = getBeadDetail(sample, sampleReconciled, 'M001');
  check('示例试盘：60颗珠五遍回放后每珠实物份额与单遍完全相同', sampleSharesIdentical, {
    beadCount: sampleReconciled.totalSealed,
    expectedSharePerBead: percent(1 / 60),
    maxTierShareErrorPp: round(sampleTierErrorPp, 6)
  });
  check('示例试盘：五遍与单遍亮度档占比零误差', sampleTierErrorPp === 0, { maxErrorPp: sampleTierErrorPp });
  check('示例试盘：M001可翻回5遍且每遍保留6个观测点', sampleDetail &&
    sampleDetail.passes.length === 5 &&
    sampleDetail.observations.length === 30 &&
    sampleDetail.passes.every((passGroup) => passGroup.observations.length === 6), {
      passCount: sampleDetail?.passes.length,
      observationCount: sampleDetail?.observations.length
    });

  const calibration = world.calibration;
  const blind = world.blind;
  const calibrationReconciled = reconcilePlate(calibration);
  const blindReconciled = reconcilePlate(blind);
  const blindErrorPp = maxSharePpError(blindReconciled.ledgerShares, calibrationReconciled.ledgerShares);
  const rawBlindErrorPp = maxSharePpError(blindReconciled.rawObservationShares, calibrationReconciled.ledgerShares);
  const biasLocator = blindReconciled.bandAudit.primaryBiasBand;
  const boostedSealIds = blind.biasSetup.boostedSealIds;
  check('盲盘：归一后各亮度档珠子占比相对标定盘误差不超过0.5个百分点', blindErrorPp <= 0.5, {
    maxErrorPp: round(blindErrorPp, 4),
    thresholdPp: 0.5,
    reconciledShares: Object.fromEntries(Object.entries(blindReconciled.ledgerShares).map(([id, value]) => [id, percent(value)])),
    calibrationShares: Object.fromEntries(Object.entries(calibrationReconciled.ledgerShares).map(([id, value]) => [id, percent(value)]))
  });
  check('盲盘：未归一的观测点加权确实被重复带偏', rawBlindErrorPp > 5, {
    rawMaxErrorPp: round(rawBlindErrorPp, 2)
  });
  check('盲盘：定位到东北极亮扫描带 BAND-NE 及其4次额外重复', Boolean(biasLocator) &&
    biasLocator.bandId === 'BAND-NE' &&
    biasLocator.extraPassCount === 4 &&
    biasLocator.sealIds.length === 12 &&
    boostedSealIds.length === 10 &&
    boostedSealIds.every((sealId) => biasLocator.sealIds.includes(sealId)), {
      locator: biasLocator ? {
        bandId: biasLocator.bandId,
        name: biasLocator.name,
        regionId: biasLocator.regionId,
        bounds: biasLocator.bounds,
        extraPassCount: biasLocator.extraPassCount,
        maxImpactPp: biasLocator.maxImpactPp,
        repeatedPassIds: biasLocator.repeatedPassIds
      } : null
    });
  const blindVoucherRecalculations = blindReconciled.currentVouchers.map((voucher) => ({
    voucherId: voucher.id,
    ...recomputeVoucherDenominator(voucher, blind.sealedBeads)
  }));
  check('盲盘：全部亮度凭证分母均可由60颗封存珠单复算', blindVoucherRecalculations.every((item) =>
    item.denominatorMatches && item.numeratorMatches && item.denominatorFromManifest === 60), {
      vouchers: blindVoucherRecalculations
    });

  const ultraCountBeforeAdd = blindReconciled.currentBinCounts.ultra;
  const ultraShareBeforeAdd = blindReconciled.ledgerShares.ultra;
  const addedBeads = addBrightBeads(blind, 2);
  const blindAfterAdd = reconcilePlate(blind);
  const ultraCountAfterAdd = blindAfterAdd.currentBinCounts.ultra;
  const ultraShareAfterAdd = blindAfterAdd.ledgerShares.ultra;
  const expectedUltraDeltaPp = (12 / 62 - 10 / 60) * 100;
  const actualUltraDeltaPp = (ultraShareAfterAdd - ultraShareBeforeAdd) * 100;
  const newBeadChecks = addedBeads.map((bead) => {
    const detail = getBeadDetail(blind, blindAfterAdd, bead.beadNo);
    return {
      beadNo: bead.beadNo,
      sealId: bead.sealId,
      exists: Boolean(detail),
      observationCount: detail?.observations.length ?? 0,
      ultraPoints: detail?.distribution.binCounts.ultra ?? 0,
      passIds: detail?.passes.map((passGroup) => passGroup.passId) ?? []
    };
  });
  const ultraVoucherAfterAdd = blindAfterAdd.currentVouchers.find((voucher) => voucher.binId === 'ultra');
  const ultraVoucherRecalc = recomputeVoucherDenominator(ultraVoucherAfterAdd, blind.sealedBeads);
  check('新增2颗亮珠：极亮档计数与占比按封存珠分母同步变化', addedBeads.length === 2 &&
    ultraCountBeforeAdd === 10 &&
    ultraCountAfterAdd === 12 &&
    blindAfterAdd.totalSealed === 62 &&
    Math.abs(actualUltraDeltaPp - expectedUltraDeltaPp) < 1e-9, {
      before: { ultraCount: 10, total: 60, share: percent(ultraShareBeforeAdd) },
      after: { ultraCount: 12, total: 62, share: percent(ultraShareAfterAdd) },
      deltaPp: round(actualUltraDeltaPp, 4),
      expectedDeltaPp: round(expectedUltraDeltaPp, 4)
    });
  check('新增2颗亮珠：两颗均可按珠号单独查出且观测全部落在极亮档', newBeadChecks.length === 2 &&
    newBeadChecks.every((item) => item.exists && item.observationCount === 6 && item.ultraPoints === 6), {
      newBeads: newBeadChecks,
      voucherRecalculation: ultraVoucherRecalc
    });

  const crossing = world.crossing;
  const crossingBefore = reconcilePlate(crossing);
  const pendingBefore = crossingBefore.rows.filter((row) => row.status === 'pending').map((row) => row.beadNo).sort();
  check('跨边界盘：证据冲突/不足的 B17、B18、B23 进入待认区', JSON.stringify(pendingBefore) === JSON.stringify(['B17', 'B18', 'B23']), {
    pendingBeadNumbers: pendingBefore,
    verifiedCount: crossingBefore.verifiedCount
  });

  const traceWeak = getPendingTrace(crossing, crossingBefore, 'B23');
  const traceA = getPendingTrace(crossing, crossingBefore, 'B17');
  const traceB = getPendingTrace(crossing, crossingBefore, 'B18');
  check('待认珠 B23 可查回其临时计入的低光亮度凭证', Boolean(traceWeak?.provisionalVoucher) &&
    traceWeak.provisionalVoucher.binId === 'low' &&
    traceWeak.provisionalVoucher.numerator.some((item) => item.sealId === 'SEAL-CROSS-023'), {
      trace: traceWeak ? {
        beadNo: traceWeak.bead.beadNo,
        provisionalVoucherId: traceWeak.provisionalVoucher.id,
        binName: traceWeak.provisionalVoucher.binName,
        countedObservationIds: traceWeak.countedObservationIds,
        reasons: traceWeak.reasons
      } : null
    });
  check('跨边界盘：互换标签的临时凭证可追溯（B17最新错挂到弱光凭证，B18最新收到变亮证据）',
    traceA?.provisionalVoucher.binId === 'low' && traceB?.provisionalVoucher.binId === 'high', {
      b17ProvisionalVoucher: traceA?.provisionalVoucher.id,
      b18ProvisionalVoucher: traceB?.provisionalVoucher.id
    });

  addEngravedPass(crossing);
  const crossingAfter = reconcilePlate(crossing);
  const rowA = crossingAfter.rowBySeal.get('SEAL-CROSS-017');
  const rowB = crossingAfter.rowBySeal.get('SEAL-CROSS-018');
  const highVoucher = crossingAfter.currentVouchers.find((voucher) => voucher.binId === 'high');
  const lowVoucher = crossingAfter.currentVouchers.find((voucher) => voucher.binId === 'low');
  const highRecalc = recomputeVoucherDenominator(highVoucher, crossing.sealedBeads);
  const lowRecalc = recomputeVoucherDenominator(lowVoucher, crossing.sealedBeads);
  const detailA = getBeadDetail(crossing, crossingAfter, 'SEAL-CROSS-017');
  const detailB = getBeadDetail(crossing, crossingAfter, 'SEAL-CROSS-018');
  const wrongTagObservations = crossing.observations.filter((observation) => observation.flags.includes('old-number-misattached'));
  const swappedBrightObservations = crossing.observations.filter((observation) => observation.flags.includes('order-swap'));
  const wrongResolutionOk = wrongTagObservations.length === 4 && wrongTagObservations.every((o) =>
    crossingAfter.observationResolution.get(o.id)?.sealId === 'SEAL-CROSS-018');
  const brightResolutionOk = swappedBrightObservations.length === 4 && swappedBrightObservations.every((o) =>
    crossingAfter.observationResolution.get(o.id)?.sealId === 'SEAL-CROSS-017');

  check('刻印单遍补齐后：真实变亮珠 A 从标定中光档进入亮档凭证', rowA?.status === 'verified' &&
    rowA.calibrationBinId === 'mid' && rowA.resolvedBinId === 'high' &&
    highVoucher.numerator.some((item) => item.sealId === 'SEAL-CROSS-017') &&
    detailA.distribution.binCounts.mid === 4 && detailA.distribution.binCounts.high === 5, {
      row: { beadNo: rowA?.beadNo, calibrationBin: rowA?.calibrationBinId, resolvedBin: rowA?.resolvedBinId },
      distribution: detailA?.distribution.binCounts,
      highVoucherId: highVoucher?.id
    });
  check('刻印单遍补齐后：被错挂旧号的 B 回到原弱光档凭证', rowB?.status === 'verified' &&
    rowB.calibrationBinId === 'low' && rowB.resolvedBinId === 'low' &&
    lowVoucher.numerator.some((item) => item.sealId === 'SEAL-CROSS-018') &&
    detailB.distribution.binCounts.low === 9, {
      row: { beadNo: rowB?.beadNo, calibrationBin: rowB?.calibrationBinId, resolvedBin: rowB?.resolvedBinId },
      distribution: detailB?.distribution.binCounts,
      lowVoucherId: lowVoucher?.id
    });
  check('跨边界盘：待认区清空，错挂/互换观测可按刻印与时空证据改挂回实物', crossingAfter.pendingCount === 0 &&
    wrongResolutionOk && brightResolutionOk, {
      pendingCount: crossingAfter.pendingCount,
      wrongTagResolvedToB: wrongResolutionOk,
      swappedBrightResolvedToA: brightResolutionOk
    });
  check('跨边界盘：亮档与弱光两份凭证分母均可由24颗封存珠单复算', highRecalc.denominatorMatches &&
    lowRecalc.denominatorMatches && highRecalc.denominatorFromManifest === 24 &&
    lowRecalc.denominatorFromManifest === 24 && highRecalc.numeratorMatches && lowRecalc.numeratorMatches, {
      high: highRecalc,
      low: lowRecalc
    });

  const performanceIndex = new PerformanceIndex();
  const switchMetrics = performanceIndex.benchmarkSwitches(240);
  const checkMetrics = performanceIndex.checkAll();
  metrics.performance = {
    totalPoints: performanceIndex.totalPoints,
    generationMs: performanceIndex.generationMs,
    heapUsedMb: round(process.memoryUsage().heapUsed / 1024 / 1024, 1),
    switch: switchMetrics,
    check: checkMetrics
  };
  check('性能：300万点累计下切换珠号的分布查询 P95 小于65毫秒', switchMetrics.correct && switchMetrics.p95Ms < 65, {
    p95Ms: switchMetrics.p95Ms,
    p50Ms: switchMetrics.p50Ms,
    p99Ms: switchMetrics.p99Ms,
    maxMs: switchMetrics.maxMs,
    thresholdP95Ms: 65
  });
  check('性能：双核核对吞吐不低于每秒8万个观测点', checkMetrics.meetsTarget && checkMetrics.throughputPerSecond >= 80000, {
    checked: checkMetrics.checked,
    elapsedMs: checkMetrics.elapsedMs,
    throughputPerSecond: checkMetrics.throughputPerSecond,
    errors: checkMetrics.errors,
    thresholdPerSecond: 80000
  });

  const bottleReport = await runBottleAcceptance();
  for (const bottleCheck of bottleReport.checks) checks.push(bottleCheck);
  metrics.bottle = bottleReport.metrics;

  const report = {
    generatedAt: new Date().toISOString(),
    ok: checks.every((checkItem) => checkItem.passed),
    checkCount: checks.length,
    passedCount: checks.filter((checkItem) => checkItem.passed).length,
    checks,
    metrics
  };

  await mkdir(path.join(root, '.tmp'), { recursive: true });
  await writeFile(path.join(root, '.tmp', 'verification-report.json'), JSON.stringify(report, null, 2));

  console.log('\n微珠扫描对照盘验收结果');
  console.log('='.repeat(72));
  for (const item of checks) {
    console.log(`${item.passed ? 'PASS' : 'FAIL'}  ${item.name}`);
  }
  console.log('-'.repeat(72));
  console.log(`切换珠号 P95=${switchMetrics.p95Ms}ms (P50=${switchMetrics.p50Ms}, P99=${switchMetrics.p99Ms}, max=${switchMetrics.maxMs})`);
  console.log(`观测点核对吞吐=${checkMetrics.throughputPerSecond} points/s，耗时=${checkMetrics.elapsedMs}ms，错误=${checkMetrics.errors}`);
  console.log(`换瓶放行线：${bottleReport.checks.length} 项检查${bottleReport.ok ? '全部通过' : '存在失败'}；` +
    `盲测最坏密度差=${bottleReport.metrics.blind.worstAbsDeltaPerFov} 颗/视场；` +
    `误拦翻案=${bottleReport.metrics.legacy.falseBlockedIds.length} 批；` +
    `档案验封=${bottleReport.metrics.archive.verify.okCount}/${bottleReport.metrics.archive.verify.total}；` +
    `80×5万点签件=${bottleReport.metrics.performance.totalMs}ms（SLA 2000ms）`);
  console.log(`报告已写入 ${path.join(root, '.tmp', 'verification-report.json')}`);
  console.log(report.ok ? 'ALL ACCEPTANCE CHECKS PASSED' : 'ACCEPTANCE CHECKS FAILED');
  return report;
}

const invokedPath = process.argv[1] ? path.resolve(process.argv[1]) : '';
if (invokedPath === fileURLToPath(import.meta.url) || invokedPath === pathToFileURL(fileURLToPath(import.meta.url)).pathname) {
  runVerification()
    .then((report) => process.exit(report.ok ? 0 : 1))
    .catch((error) => {
      console.error(error);
      process.exit(1);
    });
}
