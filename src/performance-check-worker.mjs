import { parentPort } from 'node:worker_threads';
import { PerformanceIndex } from './performance-store.mjs';

const index = new PerformanceIndex();

parentPort.postMessage({ type: 'ready', totalPoints: index.totalPoints });

parentPort.on('message', (message) => {
  if (message?.type !== 'check-range') return;
  const result = index.checkBeadRange(message.startBead, message.endBead);
  parentPort.postMessage({ type: 'result', requestId: message.requestId, result });
});
