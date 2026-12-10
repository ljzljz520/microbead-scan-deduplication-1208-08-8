import { Worker } from 'node:worker_threads';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { round } from './domain.mjs';

const workerFile = path.join(path.dirname(fileURLToPath(import.meta.url)), 'performance-check-worker.mjs');
const workerCount = 2;
const beadCount = 120;
const chunkSize = beadCount / workerCount;

function createWorker() {
  const worker = new Worker(workerFile);
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('双核核对 worker 启动超时')), 30000);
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
      if (code !== 0) reject(new Error(`核对 worker 异常退出：${code}`));
    });
  });
}

function checkChunk(worker, requestId, startBead, endBead) {
  return new Promise((resolve, reject) => {
    const onMessage = (message) => {
      if (message.type !== 'result' || message.requestId !== requestId) return;
      worker.off('message', onMessage);
      resolve(message.result);
    };
    worker.on('message', onMessage);
    worker.once('error', reject);
    worker.postMessage({ type: 'check-range', requestId, startBead, endBead });
  });
}

const workers = [];
try {
  for (let i = 0; i < workerCount; i += 1) workers.push(await createWorker());

  await Promise.all(workers.map((worker, i) =>
    checkChunk(worker, `warmup-${i}`, i * chunkSize, (i + 1) * chunkSize)
  ));

  const started = performance.now();
  const results = await Promise.all(workers.map((worker, i) =>
    checkChunk(worker, `measure-${i}`, i * chunkSize, (i + 1) * chunkSize)
  ));
  const wallMs = performance.now() - started;

  const checked = results.reduce((sum, result) => sum + result.checked, 0);
  const errors = results.reduce((sum, result) => sum + result.errors, 0);
  const throughputPerSecond = Math.round(checked / (wallMs / 1000));
  const passed = errors === 0 && throughputPerSecond >= 80_000;

  console.log('微珠扫描对照盘 · 双 worker 分块核对');
  console.log('='.repeat(64));
  console.log(`数据规模: ${checked.toLocaleString()} 观测点；${workerCount} 个 worker，每个负责 ${chunkSize} 颗珠`);
  results.forEach((result, index) => {
    console.log(`Worker ${index + 1}: 珠 ${result.startBead + 1}-${result.endBead}，${result.checked.toLocaleString()} 点，内部 ${result.elapsedMs}ms，${result.throughputPerSecond.toLocaleString()} points/s，checksum ${result.checksum}`);
  });
  console.log(`并行墙钟: ${round(wallMs, 2)}ms；合计吞吐: ${throughputPerSecond.toLocaleString()} points/s；错误: ${errors}`);
  console.log(`门槛: 双核核对 >= 80,000 points/s => ${passed ? 'PASS' : 'FAIL'}`);

  if (!passed) process.exitCode = 1;
} finally {
  await Promise.all(workers.map((worker) => worker.terminate().catch(() => {})));
}
