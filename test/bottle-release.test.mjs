import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { createBottleWorld } from '../src/bottle/scenarios.mjs';
import {
  evaluateBlindRun,
  evaluateCalibration,
  evaluateSharedCodePair,
  replayLegacyRecord
} from '../src/bottle/pipeline.mjs';
import { verifySeal } from '../src/bottle/certificate.mjs';
import { BottleArchiveStore } from '../src/bottle/archive-store.mjs';
import { BottlePerfSigner } from '../src/bottle/sign-service.mjs';
import {
  chunkFovIndexes,
  createPerfPlan,
  processReadbackChunk
} from '../src/bottle/readback.mjs';
import { clusterSpots } from '../src/bottle/geometry.mjs';
import { runBottleAcceptance } from '../src/bottle/acceptance.mjs';

const world = createBottleWorld();

test('盲测语料为12真换瓶 + 4原瓶冲洗，共16瓶次', () => {
  assert.equal(world.blindRuns.length, 16);
  assert.equal(world.blindRuns.filter((r) => r.kind === 'exchange').length, 12);
  assert.equal(world.blindRuns.filter((r) => r.kind === 'wash-control').length, 4);
});

test('多视场去重密度与单扫参照每瓶差小于0.1颗/视场', () => {
  const results = world.blindRuns.map((run) => evaluateBlindRun(run));
  const worst = Math.max(...results.map((r) => r.absDeltaPerFov));
  assert.ok(worst < 0.1, `worst delta=${worst}`);
  for (const result of results) {
    assert.equal(result.multi.clusterCount, result.single.clusterCount);
    assert.equal(result.multi.clusterCount, result.truthParticleCount);
  }
});

test('B003 十倍堆叠颗粒保留10个堆叠视场证据并正确放行', () => {
  const result = evaluateBlindRun(world.blindRuns.find((r) => r.batchId === 'BATCH-20261210-B003'));
  assert.equal(result.stress.stressStackAppearance, 10);
  assert.ok(result.stress.stressAppearance >= 10);
  assert.equal(result.verdict.status, 'release');
  assert.equal(result.multi.maxAppearance, 14);
});

test('放行分布为14放行 / 2退回重洗，且重洗恰为B011/B012', () => {
  const results = world.blindRuns.map((run) => evaluateBlindRun(run));
  const counts = {};
  for (const r of results) counts[r.verdict.status] = (counts[r.verdict.status] ?? 0) + 1;
  assert.deepEqual(counts, { release: 14, rewash: 2 });
  assert.deepEqual(
    results.filter((r) => r.verdict.status === 'rewash').map((r) => r.batchId),
    ['BATCH-20261210-B011', 'BATCH-20261210-B012']
  );
});

test('校准瓶新增40颗独立颗粒，增量误差0%且在±5%内', () => {
  const cal = evaluateCalibration(world.calibration);
  assert.equal(cal.calibratedAdded, 40);
  assert.equal(cal.baselineClusterCount, 5);
  assert.equal(cal.matchedBaselineClusters, 5);
  assert.equal(cal.incrementCount, 40);
  assert.equal(cal.countErrorPct, 0);
  assert.equal(cal.densityErrorPct, 0);
  assert.ok(cal.withinTolerance);
});

test('历史重演精确翻案6个naive误拦批次，脏记录与干净记录结论不变', () => {
  const replays = world.legacyRecords.map((record) => replayLegacyRecord(record));
  const falseBlocked = replays.filter((r) => r.falseBlocked).map((r) => r.legacyBatchId).sort();
  assert.deepEqual(falseBlocked, [
    'OLD-20260918-01', 'OLD-20260918-02', 'OLD-20260918-03',
    'OLD-20260918-04', 'OLD-20260918-05', 'OLD-20260918-06'
  ]);
  const byId = new Map(replays.map((r) => [r.legacyBatchId, r]));
  assert.equal(byId.get('OLD-20260918-07').replay.status, 'rewash');
  assert.equal(byId.get('OLD-20260918-08').replay.status, 'rewash');
  assert.equal(byId.get('OLD-20260918-09').replay.status, 'release');
  assert.equal(byId.get('OLD-20260918-10').replay.status, 'release');
  assert.ok(byId.get('OLD-20260918-03').replay.maxAppearance >= 10);
});

test('共用瓶码双单：6颗早先残粒匹配、恰1颗新增、西南缺口待复检', () => {
  const pair = evaluateSharedCodePair(world.pair);
  assert.equal(pair.sharedBottleCode, 'BC-SHARED-0917');
  assert.equal(pair.orderA.status, 'release');
  assert.equal(pair.orderB.status, 'reinspect');
  assert.equal(pair.ledger.alreadyCountedParticleCount, 6);
  assert.equal(pair.ledger.newParticleCount, 1);
  assert.equal(pair.ledger.newClusters.length, 1);
  assert.equal(pair.ledger.newClusters[0].medianIntensity, 895);
  assert.deepEqual(pair.orderB.pendingRegions.map((r) => r.regionId), ['REGION-SW-GAP']);
  assert.equal(pair.orderB.pendingRegions[0].coveringFovCount, 1);
  assert.equal(pair.orderB.certificate.crossBatchLedger.newParticleCount, 1);
});

test('放行签带SHA-256密签，篡改任一载荷字段即验签失败', () => {
  const result = evaluateBlindRun(world.blindRuns[0]);
  assert.equal(verifySeal(result.certificate).ok, true);
  const tampered = structuredClone(result.certificate);
  tampered.density.value = 9.99;
  assert.equal(verifySeal(tampered).ok, false);
  const stripped = { ...result.certificate };
  delete stripped.seal;
  assert.equal(verifySeal(stripped).ok, false);
});

test('档案存储按瓶批封存/清单/验封，落盘后篡改可被发现', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'bottle-archive-test-'));
  after(async () => { await rm(dir, { recursive: true, force: true }); });
  const store = new BottleArchiveStore(dir);
  const result = evaluateBlindRun(world.blindRuns[0]);
  const entry = await store.seal(result.certificate);
  assert.equal(entry.batchId, result.batchId);

  const listed = await store.list();
  assert.equal(listed.length, 1);
  assert.equal(listed[0].washId, result.cleaningComparison.washId);

  const verified = await store.verify(result.batchId);
  assert.equal(verified.ok, true);
  const all = await store.verifyAll();
  assert.equal(all.allOk, true);

  const file = store.fileFor(result.batchId);
  const doc = JSON.parse(await readFile(file, 'utf8'));
  doc.verdict.status = 'rewash';
  await writeFile(file, JSON.stringify(doc), 'utf8');
  const tamperedVerify = await store.verify(result.batchId);
  assert.equal(tamperedVerify.ok, false);
});

test('回读分块（进程内串行）扫描400万点并去重出12个物理颗粒', () => {
  const plan = createPerfPlan();
  assert.equal(plan.fovCount, 80);
  assert.equal(plan.pointsPerFov, 50_000);
  const chunks = chunkFovIndexes(4, 80);
  assert.equal(chunks.length, 4);
  assert.equal(chunks.flat().length, 80);
  const results = chunks.map((fovIndexes, chunkIndex) => processReadbackChunk({ plan, chunkIndex, fovIndexes }));
  const scanned = results.reduce((sum, r) => sum + r.scannedPoints, 0);
  assert.equal(scanned, 4_000_000);
  const candidates = results.flatMap((r) => r.candidates);
  const dedup = clusterSpots(candidates, plan.fovs);
  assert.equal(dedup.clusterCount, 12);
  assert.equal(dedup.confirmedClusterCount, 12);
  assert.ok(dedup.maxAppearance >= 4);
});

test('4-worker签名服务在2秒SLA内产出可验签的复核签件', async () => {
  const signer = new BottlePerfSigner({ workerCount: 4 });
  try {
    await signer.warmup();
    const result = await signer.sign();
    assert.equal(result.timing.scannedPoints, 4_000_000);
    assert.ok(result.timing.totalMs < 2000, `totalMs=${result.timing.totalMs}`);
    assert.equal(result.timing.meetsSla, true);
    assert.equal(result.certificate.dedupSummary.clusterCount, 12);
    assert.equal(result.certificate.review.reviewerCanOpenRawSpots, true);
    assert.ok(result.certificate.evidenceClusters.every((c) => c.members.length >= 1));
    assert.equal(verifySeal(result.certificate).ok, true);
  } finally {
    await signer.close();
  }
});

test('runBottleAcceptance 在临时档案目录下端到端通过9项检查并封存19签', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'bottle-acceptance-test-'));
  after(async () => { await rm(dir, { recursive: true, force: true }); });
  const report = await runBottleAcceptance({ archiveDir: dir });
  const failed = report.checks.filter((c) => !c.passed);
  assert.deepEqual(failed.map((c) => c.name), []);
  assert.equal(report.checks.length, 9);
  assert.equal(report.ok, true);
  assert.equal(report.metrics.archive.sealedCount, 19);
  assert.equal(report.metrics.archive.verify.allOk, true);
  assert.ok(report.metrics.performance.totalMs < 2000);
  const store = new BottleArchiveStore(dir);
  const list = await store.list();
  assert.equal(list.length, 19);
});
