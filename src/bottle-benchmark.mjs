import { BottlePerfSigner } from './bottle/sign-service.mjs';
import { RELEASE_POLICY } from './bottle/certificate.mjs';
import { round } from './domain.mjs';

const iterations = Number(process.env.BOTTLE_BENCH_ITERATIONS ?? 7);

function percentile(sorted, p) {
  const index = Math.min(sorted.length - 1, Math.floor((sorted.length - 1) * p));
  return sorted[index];
}

const signer = new BottlePerfSigner({ workerCount: RELEASE_POLICY.workerCount });
try {
  console.log('换瓶检验台 · 80 FOV × 50,000 点回读签发基准');
  console.log('='.repeat(72));

  const coldStarted = performance.now();
  await signer.start();
  await signer.warmup();
  const warmupMs = round(performance.now() - coldStarted, 2);
  console.log(`冷启动（4 worker 拉起 + 首轮分块回读）: ${warmupMs}ms`);

  const measured = [];
  let lastResult = null;
  for (let i = 0; i < iterations; i += 1) {
    const result = await signer.sign();
    measured.push(result.timing.totalMs);
    lastResult = result;
    console.log(`第 ${String(i + 1).padStart(2, '0')} 次: total=${String(result.timing.totalMs).padStart(8)}ms ` +
      `workerWall=${String(result.timing.workerWallMs).padStart(7)}ms cluster=${result.timing.clusterMs}ms ` +
      `certSeal=${result.timing.certBuildSealMs}ms verdict=${result.certificate.verdict.status} ` +
      `clusters=${result.certificate.dedupSummary.clusterCount}`);
  }

  const sorted = [...measured].sort((a, b) => a - b);
  const min = sorted[0];
  const p50 = percentile(sorted, 0.5);
  const max = sorted[sorted.length - 1];
  const sla = RELEASE_POLICY.slaMs;
  const passed = min < sla && p50 < sla && lastResult.timing.scannedPoints === 4_000_000;

  console.log('-'.repeat(72));
  console.log(`样本 ${iterations} 次：min=${min}ms p50=${p50}ms max=${max}ms；SLA 门槛=${sla}ms`);
  console.log(`回读点量=${lastResult.timing.scannedPoints.toLocaleString()}；` +
    `吞吐(末次)=${lastResult.timing.throughputPointsPerSecond.toLocaleString()} points/s；worker=${lastResult.timing.workerCount}`);
  console.log(`签件=${lastResult.certificate.certificateId}，密签=${lastResult.certificate.seal.algorithm}`);
  console.log(passed ? 'BOTTLE PERFORMANCE PASS' : 'BOTTLE PERFORMANCE FAIL');
  if (!passed) process.exitCode = 1;
} finally {
  await signer.close();
}
