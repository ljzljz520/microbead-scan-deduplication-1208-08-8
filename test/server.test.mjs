import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from '../src/server.mjs';

let base;
let server;

test.before(async () => {
  server = createServer();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${server.address().port}`;
});

test.after(async () => {
  await new Promise((resolve) => server.close(resolve));
});

async function getJson(path) {
  const response = await fetch(`${base}${path}`);
  assert.equal(response.status, 200, path);
  return response.json();
}

async function postJson(path, body = {}) {
  const response = await fetch(`${base}${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body)
  });
  assert.equal(response.status, 200, path);
  return response.json();
}

test('health and static frontend are served', async () => {
  const health = await getJson('/api/health');
  assert.equal(health.ok, true);
  const index = await fetch(`${base}/`);
  assert.equal(index.status, 200);
  const html = await index.text();
  assert.match(html, /微珠扫描对照盘/);
  const app = await fetch(`${base}/app.js`);
  assert.equal(app.status, 200);
  assert.match(app.headers.get('content-type'), /javascript/);
});

test('sample plate returns five pass groups for M001', async () => {
  const detail = await getJson('/api/plates/sample-replay/beads/M001');
  assert.equal(detail.passes.length, 5);
  assert.equal(detail.observations.length, 30);
  assert.ok(detail.distribution.histogram.length === 20);
});

test('blind reconciliation locates NE band and accepts two new bright beads', async () => {
  const plate = await getJson('/api/plates/blind-bias');
  const recon = plate.reconciliation;
  const maxError = Math.max(...Object.keys(recon.ledgerShares).map((id) =>
    Math.abs(recon.ledgerShares[id] - recon.calibrationShares[id]) * 100));
  assert.ok(maxError <= 0.5);
  assert.equal(recon.bandAudit.primaryBiasBand.bandId, 'BAND-NE');
  assert.equal(recon.bandAudit.primaryBiasBand.extraPassCount, 4);

  const action = await postJson('/api/plates/blind-bias/add-bright-beads', { count: 2 });
  assert.equal(action.added.length, 2);
  const updated = action.reconciliation;
  assert.equal(updated.totalSealed, 62);
  assert.equal(updated.currentBinCounts.ultra, 12);
  for (const beadNo of ['NEW-BRIGHT-01', 'NEW-BRIGHT-02']) {
    const detail = await getJson(`/api/plates/blind-bias/beads/${beadNo}`);
    assert.equal(detail.observations.length, 6);
    assert.equal(detail.distribution.binCounts.ultra, 6);
  }
  const voucher = updated.currentVouchers.find((item) => item.binId === 'ultra');
  const recalc = await getJson(`/api/plates/blind-bias/vouchers/${encodeURIComponent(voucher.id)}/recompute`);
  assert.equal(recalc.denominatorFromManifest, 62);
  assert.equal(recalc.numeratorRecounted, 12);
});

test('crossing workflow moves pending beads through engraved correction', async () => {
  const pendingBefore = await getJson('/api/plates/crossing-identity/pending');
  assert.deepEqual(
    pendingBefore.pending.map((row) => row.beadNo).sort(),
    ['B17', 'B18', 'B23']
  );
  const trace = await getJson('/api/plates/crossing-identity/trace/B23');
  assert.equal(trace.provisionalVoucher.binId, 'low');

  await postJson('/api/plates/crossing-identity/engraved');
  const plate = await getJson('/api/plates/crossing-identity');
  const recon = plate.reconciliation;
  assert.equal(recon.pendingCount, 0);
  const rowA = recon.rowBySeal['SEAL-CROSS-017'];
  const rowB = recon.rowBySeal['SEAL-CROSS-018'];
  assert.equal(rowA.calibrationBinId, 'mid');
  assert.equal(rowA.resolvedBinId, 'high');
  assert.equal(rowB.calibrationBinId, 'low');
  assert.equal(rowB.resolvedBinId, 'low');

  const vouchers = await getJson('/api/plates/crossing-identity/vouchers');
  const high = vouchers.current.find((item) => item.binId === 'high');
  const low = vouchers.current.find((item) => item.binId === 'low');
  assert.ok(high.numerator.some((item) => item.sealId === 'SEAL-CROSS-017'));
  assert.ok(low.numerator.some((item) => item.sealId === 'SEAL-CROSS-018'));
  for (const voucher of [high, low]) {
    const recalc = await getJson(`/api/plates/crossing-identity/vouchers/${encodeURIComponent(voucher.id)}/recompute`);
    assert.equal(recalc.denominatorFromManifest, 24);
    assert.equal(recalc.denominatorMatches, true);
    assert.equal(recalc.numeratorMatches, true);
  }

  const detailA = await getJson('/api/plates/crossing-identity/beads/SEAL-CROSS-017');
  assert.equal(detailA.distribution.binCounts.mid, 4);
  assert.equal(detailA.distribution.binCounts.high, 5);
});

test('performance index serves 3m-point bead view and benchmark thresholds', async () => {
  const beads = await getJson('/api/performance/beads');
  assert.equal(beads.totalPoints, 3_000_000);
  assert.equal(beads.beadCount, 120);
  const view = await getJson('/api/performance/beads/0/view?page=1&pageSize=50');
  assert.equal(view.distribution.count, 25_000);
  assert.equal(view.page.items.length, 50);
  const benchmark = await postJson('/api/performance/benchmark', { iterations: 120 });
  assert.ok(benchmark.switches.p95Ms < 65);
  assert.ok(benchmark.check.throughputPerSecond >= 80_000);
});
