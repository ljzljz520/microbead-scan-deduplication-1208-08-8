import { parentPort } from 'node:worker_threads';
import { processReadbackChunk } from './readback.mjs';

parentPort.postMessage({ type: 'ready', workerId: 0 });

parentPort.on('message', (message) => {
  if (message?.type === 'process-chunk') {
    try {
      const result = processReadbackChunk(message.input);
      parentPort.postMessage({ type: 'chunk-result', requestId: message.requestId, result });
    } catch (error) {
      parentPort.postMessage({
        type: 'chunk-error',
        requestId: message.requestId,
        error: { name: error?.name ?? 'Error', message: String(error?.message ?? error), stack: error?.stack ?? null }
      });
    }
    return;
  }
  if (message?.type === 'ping') {
    parentPort.postMessage({ type: 'pong', requestId: message.requestId });
  }
});
