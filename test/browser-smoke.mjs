import { mkdir } from 'node:fs/promises';
import { chromium } from '/workspace/.tmp/playwright-pkg/node_modules/playwright/index.mjs';
import { createServer } from '../src/server.mjs';

const shotDir = '/workspace/.tmp/screenshots';
const executablePath = '/workspace/.tmp/playwright-browsers/chromium_headless_shell-1255/chrome-headless-shell-linux-arm64/chrome-headless-shell';
await mkdir(shotDir, { recursive: true });

const externalBaseUrl = process.env.BASE_URL;
let appServer = null;
let baseUrl = externalBaseUrl;
if (!baseUrl) {
  appServer = createServer();
  await new Promise((resolve, reject) => {
    appServer.once('error', reject);
    appServer.listen(0, '127.0.0.1', resolve);
  });
  baseUrl = `http://127.0.0.1:${appServer.address().port}`;
}

const browser = await chromium.launch({
  executablePath,
  headless: true,
  args: ['--no-sandbox', '--disable-setuid-sandbox', '--disable-dev-shm-usage']
});
const page = await browser.newPage({ viewport: { width: 1440, height: 1100 } });
const pageErrors = [];
const consoleErrors = [];
page.on('pageerror', (error) => pageErrors.push(error.message));
page.on('console', (message) => {
  if (message.type() === 'error') consoleErrors.push(message.text());
});

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function clickTab(name) {
  await page.click(`.tabs button[data-tab="${name}"]`);
  await page.waitForSelector(`#view-${name}.active`, { timeout: 10000 });
}

const results = [];
function record(name, ok, detail = '') {
  results.push({ name, ok, detail });
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name} ${detail}`);
}

try {
  await page.goto(baseUrl, { waitUntil: 'networkidle', timeout: 30000 });
  await page.waitForSelector('#dashboardChecks .check-item', { timeout: 15000 });
  const dashboardText = await page.locator('#view-dashboard').innerText();
  record('dashboard renders acceptance report', dashboardText.includes('ALL') === false && dashboardText.includes('全部通过'));
  await page.screenshot({ path: `${shotDir}/01-dashboard.png`, fullPage: true });

  await clickTab('sample');
  await page.waitForSelector('#sampleInspector .hist-bar', { timeout: 20000 });
  await page.waitForSelector('#sampleInspector .pass-chip', { count: 5, timeout: 10000 });
  await page.selectOption('#sampleBeadSelect', 'M031');
  await page.waitForFunction(() => document.querySelector('#sampleInspector h2')?.textContent?.includes('M031'), null, { timeout: 10000 });
  await page.click('[data-action="sample-pass-next"]');
  await sleep(150);
  const samplePassTitle = await page.locator('.nav-row .pass-title').first().innerText();
  const sampleRows = await page.locator('#sampleInspector table tbody tr').count();
  record('sample bead switching and pass replay', samplePassTitle.includes('第 2 遍') && sampleRows === 6, `${samplePassTitle}, rows=${sampleRows}`);
  await page.screenshot({ path: `${shotDir}/02-sample.png`, fullPage: true });

  await clickTab('blind');
  await page.waitForSelector('.band-rect.bias', { timeout: 20000 });
  await page.waitForFunction(() => document.body.innerText.includes('BAND-NE') && document.body.innerText.includes('29.63'), null, { timeout: 10000 });
  const beforeUltra = await page.locator('.metric-mini').filter({ hasText: '极亮档珠子' }).innerText();
  record('blind bias region rendered', /10 \/ 60/.test(beforeUltra), beforeUltra.replace(/\s+/g, ' '));
  await page.screenshot({ path: `${shotDir}/03-blind-before-add.png`, fullPage: true });

  await page.click('#addBrightBtn');
  await page.waitForFunction(() => document.body.innerText.includes('NEW-BRIGHT-01') && document.body.innerText.includes('12 / 62'), null, { timeout: 30000 });
  await page.waitForFunction(() => {
    const text = document.querySelector('#view-blind')?.innerText ?? '';
    return text.includes('初始偏置重复') && text.includes('新珠导入遍') && text.includes('分母为 62');
  }, null, { timeout: 10000 });
  await page.waitForSelector('#blindInspector .hist-bar', { timeout: 10000 });
  const newSelectValue = await page.inputValue('#blindBeadSelect');
  record('two new bright beads added and individually selectable', newSelectValue === 'NEW-BRIGHT-01', newSelectValue);
  const blindBiasCardText = await page.locator('#view-blind .pending-card').first().innerText();
  record(
    'original four bias repeats stay separate from new import pass',
    blindBiasCardText.includes('初始偏置重复') && blindBiasCardText.includes('4 遍') && blindBiasCardText.includes('新珠导入遍') && blindBiasCardText.includes('1 遍'),
    blindBiasCardText.replace(/\s+/g, ' ').slice(0, 220)
  );
  await page.screenshot({ path: `${shotDir}/04-blind-after-add.png`, fullPage: true });

  await page.locator('#blindVouchers .bead-pill', { hasText: 'NEW-BRIGHT-02' }).first().click();
  await page.waitForFunction(
    () => document.querySelector('#blindInspector h2')?.textContent?.includes('NEW-BRIGHT-02'),
    null,
    { timeout: 10000 }
  );
  const voucherPillInspector = await page.locator('#blindInspector h2').innerText();
  record('blind voucher bead pill opens the second new bead', voucherPillInspector.includes('NEW-BRIGHT-02'), voucherPillInspector.replace(/\s+/g, ' '));

  await clickTab('crossing');
  await page.waitForSelector('#view-crossing .pending-card', { state: 'visible', timeout: 20000 });
  await page.waitForFunction(
    () => document.querySelector('#view-crossing')?.innerText.includes('当前待认 3 颗'),
    null,
    { timeout: 10000 }
  );
  const pendingCountText = await page.locator('#view-crossing .flow-step.wait').first().innerText();
  record('crossing pending zone shows three beads', pendingCountText.includes('当前待认 3 颗'), pendingCountText.replace(/\s+/g, ' '));
  await page.click('[data-action="crossing-trace"][data-key="B23"]');
  await page.waitForFunction(() => {
    const text = document.querySelector('#trace-B23')?.innerText ?? '';
    return text.includes('追溯结果') && text.includes('crossing-identity:provisional:low');
  }, null, { timeout: 10000 });
  const traceText = await page.locator('#trace-B23').innerText();
  record('pending B23 traces low brightness voucher', traceText.includes('provisional:low'), traceText.replace(/\s+/g, ' ').slice(0, 220));
  await page.screenshot({ path: `${shotDir}/05-crossing-before.png`, fullPage: true });

  await page.click('#engravedBtn');
  await page.waitForSelector('#crossingOutcomes .voucher-card', { timeout: 30000 });
  await page.waitForFunction(() => document.body.innerText.includes('变亮珠 A') && document.body.innerText.includes('被错记珠 B'), null, { timeout: 10000 });
  const outcomeText = await page.locator('#crossingOutcomes').innerText();
  record('engraved correction outcomes rendered', outcomeText.includes('亮档') && outcomeText.includes('弱光档'), outcomeText.replace(/\s+/g, ' ').slice(0, 240));
  await page.screenshot({ path: `${shotDir}/06-crossing-after.png`, fullPage: true });

  await page.click('button[data-target="rec-crossing-identity-c3"]');
  await page.waitForFunction(() => {
    const text = document.querySelector('#rec-crossing-identity-c3')?.innerText ?? '';
    return text.includes('复算：分母 24') && text.includes('分母') && text.includes('一致');
  }, null, { timeout: 10000 });
  const recomputeText = await page.locator('#rec-crossing-identity-c3').innerText();
  record(
    'crossing voucher recompute from sealed manifest',
    /复算：分母\s*24/.test(recomputeText) && /凭证\s*3/.test(recomputeText) && recomputeText.includes('一致') && !recomputeText.includes('undefined'),
    recomputeText.replace(/\s+/g, ' ').slice(0, 220)
  );

  await clickTab('performance');
  await page.waitForSelector('#perfDistribution .hist-bar', { timeout: 30000 });
  await page.waitForFunction(() => {
    const text = document.querySelector('#perfBenchmark')?.innerText ?? '';
    return text.includes('P95') && text.includes('ms');
  }, null, { timeout: 30000 });
  await page.selectOption('#perfBeadSelect', '50');
  await page.waitForFunction(() => !document.querySelector('#perfSwitchMs')?.textContent.includes('—'), null, { timeout: 10000 });
  const switchText = await page.locator('#perfSwitchMs').innerText();
  const p95Text = await page.locator('#perfBenchmark').innerText();
  const p95Match = p95Text.match(/P95\s*切换\s*([0-9.]+)\s*ms/);
  const p95Ms = p95Match ? Number(p95Match[1]) : Number.NaN;
  record(
    'performance switch and benchmark rendered',
    /本次请求 [0-9.]+\s*ms/.test(switchText) && Number.isFinite(p95Ms) && p95Ms < 65,
    `${switchText}; p95=${p95Ms} ms; ${p95Text.replace(/\s+/g, ' ').slice(0, 160)}`
  );
  await page.screenshot({ path: `${shotDir}/07-performance.png`, fullPage: true });

  await sleep(500);
} catch (error) {
  record('browser smoke execution', false, error.stack ?? error.message);
  await page.screenshot({ path: `${shotDir}/error.png`, fullPage: true }).catch(() => {});
} finally {
  await browser.close();
  if (appServer) await new Promise((resolve) => appServer.close(resolve));
}

const realConsoleErrors = consoleErrors.filter((text) => !text.includes('favicon.ico') && !text.includes('Failed to load resource'));
record('no browser page errors', pageErrors.length === 0, pageErrors.join(' | '));
record('no unexpected console errors', realConsoleErrors.length === 0, realConsoleErrors.join(' | '));
console.log('\nScreenshots:', shotDir);
const failed = results.filter((result) => !result.ok);
process.exit(failed.length ? 1 : 0);
