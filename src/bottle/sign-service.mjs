import { Worker } from 'node:worker_threads';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { round } from '../domain.mjs';
import { clusterSpots } from './geometry.mjs';
import { RELEASE_POLICY, buildCertificate, decideVerdict, densityInterval } from './certificate.mjs';
import { chunkFovIndexes, createPerfPlan } from './readback.mjs';

const workerFile = path.join(path.dirname(fileURLToPath(import.meta.url)), 'perf-worker.mjs');

let signSequence = 0;

function createWorker() {
  const worker = new Worker(workerFile);
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('瓶台回读 worker 启动超时')), 30_000);
    worker.once('message', (message) => {
      if (message.type === 'ready') {
        clearTimeout(timer);
        resolve(worker);
      }
    });
    worker.once('error', (error) => {
      clearTimeout(timer);
      reject(error);
    });
    worker.once('exit', (code) => {
      if (code !== 0) reject(new Error(`瓶台回读 worker 异常退出：${code}`));
    });
  });
}

//  quad-core 回读签名器：4 个 worker 各处理 20 个视场（100 万点），
//  主进程合并候选后做全局去重聚类与签封，保证跨视场实体不被分块割裂。
export class BottlePerfSigner {
  constructor(options = {}) {
    this.workerCount = options.workerCount ?? RELEASE_POLICY.workerCount;
    this.workers = [];
    this.started = false;
  }

  async start() {
    if (this.started) return;
    this.workers = await Promise.all(Array.from({ length: this.workerCount }, () => createWorker()));
    this.started = true;
  }

  #callChunk(worker, requestId, input) {
    return new Promise((resolve, reject) => {
      const onMessage = (message) => {
        if (message.requestId !== requestId) return;
        worker.off('message', onMessage);
        if (message.type === 'chunk-error') {
          reject(new Error(`分块 ${input.chunkIndex} 失败：${message.error?.message ?? 'unknown'}`));
          return;
        }
        resolve(message.result);
      };
      worker.on('message', onMessage);
      worker.once('error', reject);
      worker.postMessage({ type: 'process-chunk', requestId, input });
    });
  }

  async warmup() {
    await this.start();
    const plan = createPerfPlan();
    const chunks = chunkFovIndexes(this.workerCount, plan.fovCount);
    await Promise.all(this.workers.map((worker, index) =>
      this.#callChunk(worker, `warmup-${Date.now()}-${index}`, {
        plan, chunkIndex: index, fovIndexes: chunks[index]
      })));
  }

  async sign(options = {}) {
    await this.start();
    signSequence += 1;
    const plan = options.plan ?? createPerfPlan();
    const batchId = options.batchId ?? 'BOTTLE-PERF-READBACK-80X50K';
    const issuedAt = options.issuedAt ?? '2026-12-10T09:30:00Z';
    const policy = options.policy ?? RELEASE_POLICY;
    const chunks = chunkFovIndexes(this.workerCount, plan.fovCount);

    const totalStarted = performance.now();
    const workerStarted = performance.now();
    const chunkResults = await Promise.all(this.workers.map((worker, index) =>
      this.#callChunk(worker, `sign-${signSequence}-${index}-${Date.now()}`, {
        plan, chunkIndex: index, fovIndexes: chunks[index]
      })));
    const workerWallMs = round(performance.now() - workerStarted, 2);

    const mergeStarted = performance.now();
    const candidates = chunkResults.flatMap((result) => result.candidates);
    const scannedPoints = chunkResults.reduce((sum, result) => sum + result.scannedPoints, 0);
    const checksum = chunkResults.reduce((sum, result) => (sum + result.checksum) % 1_000_000_007, 0);
    const mergeMs = round(performance.now() - mergeStarted, 2);

    const clusterStarted = performance.now();
    const dedup = clusterSpots(candidates, plan.fovs, { matchRadius: policy.matchRadius });
    const clusterMs = round(performance.now() - clusterStarted, 2);

    const interval = densityInterval(dedup, plan.protocolFovCount);
    const verdict = decideVerdict({ interval, pendingRegions: [], policy });

    const stageTiming = {
      mode: 'worker-threads-typed-array-readback',
      workerCount: this.workerCount,
      fovCount: plan.fovCount,
      pointsPerFov: plan.pointsPerFov,
      totalPoints: scannedPoints,
      scannedPoints,
      checksum,
      workerWallMs,
      mergeMs,
      clusterMs,
      chunkTimings: chunkResults.map((result) => ({
        chunkIndex: result.chunkIndex,
        fovCount: result.fovCount,
        scannedPoints: result.scannedPoints,
        candidateCount: result.candidateCount,
        elapsedMs: result.elapsedMs
      }))
    };

    const certStarted = performance.now();
    const certificate = buildCertificate({
      batchId,
      orderId: options.orderId ?? 'PERF-READBACK-80X50K',
      bottleCode: options.bottleCode ?? 'BOT-PERF-80X50K',
      title: options.title ?? '性能签 · 80 视场 × 5 万点回读放行签',
      kind: 'performance-readback',
      issuedAt,
      protocolFovCount: plan.protocolFovCount,
      shotFovCount: plan.fovCount,
      dedup,
      interval,
      verdict,
      coverage: {
        coverageRatio: 1,
        overlapRatio: 1,
        unionAreaFovEquivalents: null,
        cellSize: null,
        singleCoverageComponents: []
      },
      pendingRegions: [],
      cleaningComparison: options.cleaningComparison ?? null,
      timing: stageTiming,
      policy
    });
    const certBuildSealMs = round(performance.now() - certStarted, 2);
    const totalMs = round(performance.now() - totalStarted, 2);

    return {
      certificate,
      plan: {
        planId: plan.planId,
        fovCount: plan.fovCount,
        pointsPerFov: plan.pointsPerFov,
        protocolFovCount: plan.protocolFovCount,
        fovs: plan.fovs
      },
      timing: {
        ...stageTiming,
        certBuildSealMs,
        totalMs,
        slaMs: policy.slaMs,
        meetsSla: totalMs < policy.slaMs,
        throughputPointsPerSecond: Math.round(scannedPoints / (totalMs / 1000))
      }
    };
  }

  async close() {
    await Promise.all(this.workers.map((worker) => worker.terminate().catch(() => {})));
    this.workers = [];
    this.started = false;
  }
}
