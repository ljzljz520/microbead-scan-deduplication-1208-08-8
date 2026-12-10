import http from 'node:http';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createDemoPlates, addBrightBeads, addEngravedPass } from './scenarios.mjs';
import {
  getBeadDetail,
  getPendingTrace,
  reconcilePlate,
  recomputeVoucherDenominator,
  stripMapForJson
} from './reconcile.mjs';
import { PerformanceIndex } from './performance-store.mjs';
import { getBottleService } from './bottle/service.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const publicDir = path.resolve(__dirname, '..', 'public');
const reportPath = path.resolve(__dirname, '..', '.tmp', 'verification-report.json');

const mimeTypes = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon'
};

function sendJson(res, statusCode, payload) {
  const body = JSON.stringify(stripMapForJson(payload));
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store'
  });
  res.end(body);
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    let raw = '';
    req.on('data', (chunk) => {
      raw += chunk;
      if (raw.length > 1_000_000) {
        reject(new Error('请求体过大'));
        req.destroy();
      }
    });
    req.on('end', () => {
      if (!raw.trim()) return resolve({});
      try {
        resolve(JSON.parse(raw));
      } catch (error) {
        reject(error);
      }
    });
    req.on('error', reject);
  });
}

async function serveStatic(req, res, pathname) {
  const relativePath = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '');
  const filePath = path.resolve(publicDir, relativePath);
  if (!filePath.startsWith(publicDir + path.sep) && filePath !== publicDir) {
    sendJson(res, 403, { error: 'forbidden' });
    return;
  }
  try {
    const content = await readFile(filePath);
    const ext = path.extname(filePath).toLowerCase();
    res.writeHead(200, {
      'Content-Type': mimeTypes[ext] ?? 'application/octet-stream',
      'Cache-Control': ext === '.html' ? 'no-store' : 'public, max-age=300'
    });
    res.end(content);
  } catch {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Not found');
  }
}

export function createServer() {
  const world = createDemoPlates();
  let performanceIndex = null;

  function getPerformanceIndex() {
    if (!performanceIndex) performanceIndex = new PerformanceIndex();
    return performanceIndex;
  }

  function plateSummary(plate) {
    const reconciliation = reconcilePlate(plate);
    return {
      id: plate.id,
      title: plate.title,
      subtitle: plate.subtitle,
      kind: plate.kind,
      layout: plate.layout,
      sealedCount: plate.sealedBeads.length,
      passCount: plate.passes.length,
      observationCount: plate.observations.length,
      verifiedCount: reconciliation.verifiedCount,
      pendingCount: reconciliation.pendingCount,
      ledgerShares: reconciliation.ledgerShares,
      calibrationShares: reconciliation.calibrationShares,
      rawObservationShares: reconciliation.rawObservationShares,
      maxCalibrationErrorPp: Math.max(...Object.values(reconciliation.ledgerShares).map((share, index) =>
        Math.abs(share - Object.values(reconciliation.calibrationShares)[index]) * 100)),
      primaryBiasBand: reconciliation.bandAudit.primaryBiasBand
        ? {
            bandId: reconciliation.bandAudit.primaryBiasBand.bandId,
            name: reconciliation.bandAudit.primaryBiasBand.name,
            maxImpactPp: reconciliation.bandAudit.primaryBiasBand.maxImpactPp,
            extraPassCount: reconciliation.bandAudit.primaryBiasBand.extraPassCount
          }
        : null
    };
  }

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, `http://${req.headers.host ?? 'localhost'}`);
    const pathname = url.pathname;
    const query = url.searchParams;

    try {
      if (req.method === 'GET' && pathname === '/api/health') {
        sendJson(res, 200, { ok: true, service: 'microbead-reconciliation-disk', time: new Date().toISOString() });
        return;
      }

      if (req.method === 'GET' && pathname === '/api/verification/report') {
        try {
          const report = JSON.parse(await readFile(reportPath, 'utf8'));
          sendJson(res, 200, report);
        } catch {
          sendJson(res, 404, { error: 'verification-report-missing', hint: '运行 npm run verify 生成验收报告' });
        }
        return;
      }

      if (req.method === 'POST' && pathname === '/api/verification/run') {
        const { runVerification } = await import('./verify.mjs');
        const report = await runVerification();
        sendJson(res, 200, report);
        return;
      }

      if (req.method === 'GET' && pathname === '/api/plates') {
        sendJson(res, 200, { plates: world.plates.map(plateSummary) });
        return;
      }

      const plateMatch = pathname.match(/^\/api\/plates\/([^/]+)(?:\/(.*))?$/);
      if (plateMatch) {
        const plateId = decodeURIComponent(plateMatch[1]);
        const subPath = plateMatch[2] ?? '';
        const plate = world.plates.find((item) => item.id === plateId);
        if (!plate) {
          sendJson(res, 404, { error: 'plate-not-found', plateId });
          return;
        }

        if (req.method === 'GET' && subPath === '') {
          const reconciliation = reconcilePlate(plate);
          sendJson(res, 200, { plate, reconciliation: stripMapForJson(reconciliation) });
          return;
        }

        if (req.method === 'GET' && subPath === 'beads') {
          const reconciliation = reconcilePlate(plate);
          sendJson(res, 200, { rows: reconciliation.rows, total: reconciliation.rows.length });
          return;
        }

        const beadMatch = subPath.match(/^beads\/([^/]+)$/);
        if (req.method === 'GET' && beadMatch) {
          const key = decodeURIComponent(beadMatch[1]);
          const detail = getBeadDetail(plate, reconcilePlate(plate), key);
          if (!detail) sendJson(res, 404, { error: 'bead-not-found', key });
          else sendJson(res, 200, detail);
          return;
        }

        if (req.method === 'GET' && subPath === 'pending') {
          const reconciliation = reconcilePlate(plate);
          sendJson(res, 200, {
            pending: reconciliation.rows.filter((row) => row.status === 'pending'),
            traces: reconciliation.rows
              .filter((row) => row.status === 'pending')
              .map((row) => getPendingTrace(plate, reconciliation, row.beadNo))
          });
          return;
        }

        const traceMatch = subPath.match(/^trace\/([^/]+)$/);
        if (req.method === 'GET' && traceMatch) {
          const trace = getPendingTrace(plate, reconcilePlate(plate), decodeURIComponent(traceMatch[1]));
          if (!trace) sendJson(res, 404, { error: 'trace-not-found' });
          else sendJson(res, 200, trace);
          return;
        }

        if (req.method === 'GET' && subPath === 'vouchers') {
          const reconciliation = reconcilePlate(plate);
          sendJson(res, 200, {
            denominator: plate.sealedBeads.length,
            current: reconciliation.currentVouchers,
            provisional: reconciliation.provisionalVouchers
          });
          return;
        }

        const voucherMatch = subPath.match(/^vouchers\/([^/]+)\/recompute$/);
        if (req.method === 'GET' && voucherMatch) {
          const voucherId = decodeURIComponent(voucherMatch[1]);
          const reconciliation = reconcilePlate(plate);
          const voucher = [...reconciliation.currentVouchers, ...reconciliation.provisionalVouchers]
            .find((item) => item.id === voucherId);
          if (!voucher) sendJson(res, 404, { error: 'voucher-not-found', voucherId });
          else sendJson(res, 200, recomputeVoucherDenominator(voucher, plate.sealedBeads));
          return;
        }

        if (req.method === 'POST' && plateId === 'blind-bias' && subPath === 'add-bright-beads') {
          const body = await readJsonBody(req);
          const count = Math.min(10, Math.max(1, Number(body.count ?? 2)));
          const added = addBrightBeads(plate, count);
          const reconciliation = reconcilePlate(plate);
          sendJson(res, 200, { added, reconciliation: stripMapForJson(reconciliation) });
          return;
        }

        if (req.method === 'POST' && plateId === 'crossing-identity' && subPath === 'engraved') {
          const pass = addEngravedPass(plate);
          const reconciliation = reconcilePlate(plate);
          sendJson(res, 200, { pass, reconciliation: stripMapForJson(reconciliation) });
          return;
        }

        sendJson(res, 404, { error: 'route-not-found', plateId, subPath });
        return;
      }

      if (req.method === 'GET' && pathname === '/api/performance/status') {
        sendJson(res, 200, { ready: Boolean(performanceIndex), totalPoints: performanceIndex?.totalPoints ?? 3_000_000 });
        return;
      }

      if (req.method === 'GET' && pathname === '/api/performance/beads') {
        const index = getPerformanceIndex();
        sendJson(res, 200, {
          totalPoints: index.totalPoints,
          beadCount: index.beadCount,
          passes: index.passCount,
          beads: Array.from({ length: index.beadCount }, (_, beadIndex) => ({
            beadIndex,
            beadNo: index.beadId(beadIndex)
          }))
        });
        return;
      }

      const perfBeadMatch = pathname.match(/^\/api\/performance\/beads\/(\d+)\/view$/);
      if (req.method === 'GET' && perfBeadMatch) {
        const index = getPerformanceIndex();
        const beadIndex = Number(perfBeadMatch[1]);
        const passValue = query.get('pass');
        const page = Number(query.get('page') ?? 1);
        const pageSize = Number(query.get('pageSize') ?? 50);
        sendJson(res, 200, {
          distribution: index.distribution(beadIndex),
          page: index.pageObservations(beadIndex, passValue ? Number(passValue) : null, page, pageSize)
        });
        return;
      }

      if (req.method === 'POST' && pathname === '/api/performance/benchmark') {
        const body = await readJsonBody(req);
        const index = getPerformanceIndex();
        const iterations = Math.min(1000, Math.max(20, Number(body.iterations ?? 240)));
        sendJson(res, 200, {
          switches: index.benchmarkSwitches(iterations),
          check: index.checkAll()
        });
        return;
      }

      // ===== 换瓶检验台 · 放行签 =====
      if (pathname === '/api/bottles/overview' && req.method === 'GET') {
        sendJson(res, 200, getBottleService().overview());
        return;
      }

      const bottleBlindMatch = pathname.match(/^\/api\/bottles\/blind\/([^/]+)$/);
      if (bottleBlindMatch && req.method === 'GET') {
        const detail = getBottleService().blindDetail(decodeURIComponent(bottleBlindMatch[1]));
        if (!detail) sendJson(res, 404, { error: 'bottle-run-not-found', batchId: bottleBlindMatch[1] });
        else sendJson(res, 200, detail);
        return;
      }

      const bottleLegacyMatch = pathname.match(/^\/api\/bottles\/legacy\/([^/]+)$/);
      if (bottleLegacyMatch && req.method === 'GET') {
        const detail = getBottleService().legacyDetail(decodeURIComponent(bottleLegacyMatch[1]));
        if (!detail) sendJson(res, 404, { error: 'legacy-record-not-found', batchId: bottleLegacyMatch[1] });
        else sendJson(res, 200, detail);
        return;
      }

      if (pathname === '/api/bottles/pair' && req.method === 'GET') {
        sendJson(res, 200, getBottleService().pairDetail());
        return;
      }

      const bottleCertMatch = pathname.match(/^\/api\/bottles\/certificates\/([^/]+)$/);
      if (bottleCertMatch && req.method === 'GET') {
        const found = getBottleService().certificate(decodeURIComponent(bottleCertMatch[1]));
        if (!found) sendJson(res, 404, { error: 'certificate-not-found', batchId: bottleCertMatch[1] });
        else sendJson(res, 200, found);
        return;
      }

      if (pathname === '/api/bottles/archive' && req.method === 'GET') {
        sendJson(res, 200, { entries: await getBottleService().archive.list() });
        return;
      }

      const bottleArchiveVerifyMatch = pathname.match(/^\/api\/bottles\/archive\/([^/]+)\/verify$/);
      if (bottleArchiveVerifyMatch && req.method === 'GET') {
        sendJson(res, 200, await getBottleService().archive.verify(decodeURIComponent(bottleArchiveVerifyMatch[1])));
        return;
      }

      const bottleArchiveDocMatch = pathname.match(/^\/api\/bottles\/archive\/([^/]+)$/);
      if (bottleArchiveDocMatch && req.method === 'GET') {
        try {
          const document_ = await getBottleService().archive.read(decodeURIComponent(bottleArchiveDocMatch[1]));
          sendJson(res, 200, { certificate: document_ });
        } catch {
          sendJson(res, 404, { error: 'archived-certificate-not-found', batchId: bottleArchiveDocMatch[1] });
        }
        return;
      }

      if (pathname === '/api/bottles/archive/verify-all' && req.method === 'POST') {
        sendJson(res, 200, await getBottleService().archive.verifyAll());
        return;
      }

      if (pathname === '/api/bottles/archive/seal-canonical' && req.method === 'POST') {
        sendJson(res, 200, await getBottleService().sealCanonicalCertificates());
        return;
      }

      if (pathname === '/api/bottles/performance-sign' && req.method === 'POST') {
        let body = {};
        try { body = await readJsonBody(req); } catch { body = {}; }
        const result = await getBottleService().runPerformanceSign({ seal: body.seal !== false });
        sendJson(res, 200, result);
        return;
      }

      if (req.method === 'GET' && pathname.startsWith('/api/')) {
        sendJson(res, 404, { error: 'api-route-not-found', pathname });
        return;
      }

      if (req.method === 'GET') {
        await serveStatic(req, res, pathname);
        return;
      }

      sendJson(res, 405, { error: 'method-not-allowed' });
    } catch (error) {
      sendJson(res, 500, { error: 'server-error', message: error.message });
    }
  });

  return server;
}

const invokedPath = process.argv[1] ? path.resolve(process.argv[1]) : '';
if (invokedPath === fileURLToPath(import.meta.url)) {
  const port = Number(process.env.PORT ?? 4173);
  const server = createServer();
  server.listen(port, '0.0.0.0', () => {
    console.log(`微珠扫描对照盘已启动: http://127.0.0.1:${port}`);
  });
}
