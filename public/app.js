const BINS = [
  { id: 'dark', name: '暗档', color: '#64748b' },
  { id: 'low', name: '弱光档', color: '#38bdf8' },
  { id: 'mid', name: '中光档', color: '#34d399' },
  { id: 'high', name: '亮档', color: '#fbbf24' },
  { id: 'bright', name: '强光档', color: '#fb923c' },
  { id: 'ultra', name: '极亮档', color: '#f43f5e' }
];

const state = {
  tab: 'dashboard',
  report: null,
  sample: { loaded: false, plate: null, recon: null, selected: 'M001', passIndex: 0, detail: null },
  blind: { loaded: false, plate: null, recon: null, selected: 'BD-001', passIndex: 0, detail: null, vouchers: null },
  crossing: { loaded: false, plate: null, recon: null, pending: null, vouchers: null, selected: 'SEAL-CROSS-023', passIndex: 0, detail: null },
  perf: { loaded: false, beads: [], selected: 0, page: 1, view: null, benchmark: null, lastMs: null }
};

const $ = (selector, root = document) => root.querySelector(selector);
const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];

function esc(value) {
  return String(value ?? '').replace(/[&<>"']/g, (char) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  })[char]);
}

function pct(fraction, digits = 2) {
  if (fraction == null || Number.isNaN(fraction)) return '—';
  return `${(fraction * 100).toFixed(digits)}%`;
}

function pp(delta, digits = 2) {
  const sign = delta > 0 ? '+' : '';
  return `${sign}${delta.toFixed(digits)} pp`;
}

function binDef(id) {
  return BINS.find((bin) => bin.id === id) ?? BINS[0];
}

function binBadge(id) {
  const bin = binDef(id);
  return `<span class="tag" style="background:${bin.color}1f;color:${bin.color === '#64748b' ? '#334155' : bin.color};border:1px solid ${bin.color}55">${esc(bin.name)}</span>`;
}

function toast(message, type = 'info') {
  const node = $('#toast');
  node.textContent = message;
  node.className = `toast show ${type === 'error' ? 'error' : type === 'success' ? 'success' : ''}`;
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => node.classList.remove('show'), 3600);
}

async function api(path, options = {}) {
  const response = await fetch(path, {
    headers: { 'Content-Type': 'application/json' },
    ...options
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.message || data.error || `HTTP ${response.status}`);
  return data;
}

function barsHtml(shares, options = {}) {
  const max = options.max ?? 1;
  return BINS.map((bin) => {
    const value = shares?.[bin.id] ?? 0;
    const width = Math.max(0, Math.min(100, (value / max) * 100));
    return `
      <div class="bar-row">
        <span>${bin.name}</span>
        <span class="bar-track"><span class="bar-fill" style="width:${width}%;background:${bin.color}"></span></span>
        <span class="bar-value">${pct(value, options.digits ?? 2)}</span>
      </div>`;
  }).join('');
}

function histogramHtml(histogram) {
  const max = Math.max(1, ...histogram.map((bucket) => bucket.count));
  return `
    <div class="histogram" aria-label="20级亮度直方图">
      ${histogram.map((bucket) => `
        <div class="hist-bar" style="height:${Math.max(2, (bucket.count / max) * 100)}%"
          title="${bucket.min}–${bucket.max}：${bucket.count} 点"></div>`).join('')}
    </div>
    <div class="hist-axis"><span>0</span><span>亮度 500</span><span>1000</span></div>`;
}

function distributionHtml(distribution) {
  if (!distribution) return '<div class="empty">暂无分布数据</div>';
  return `
    <div class="distribution-grid">
      <div>
        <h3>细粒度亮度分布</h3>
        ${histogramHtml(distribution.histogram ?? [])}
      </div>
      <div>
        <h3>标定亮度档分布</h3>
        ${barsHtml(distribution.binShares ?? Object.fromEntries(BINS.map((b) => [b.id, (distribution.binCounts?.[b.id] ?? 0) / Math.max(1, distribution.count)])), { max: 1 })}
        <div class="metric-strip" style="margin-top:12px">
          <div class="metric-mini"><div class="label">观测点</div><div class="value">${distribution.count ?? 0}</div></div>
          <div class="metric-mini"><div class="label">中位数</div><div class="value">${distribution.median ?? '—'}</div></div>
          <div class="metric-mini"><div class="label">均值</div><div class="value">${distribution.mean ?? '—'}</div></div>
          <div class="metric-mini"><div class="label">范围</div><div class="value small">${distribution.min ?? '—'}–${distribution.max ?? '—'}</div></div>
        </div>
      </div>
    </div>`;
}

function observationsTable(observations) {
  if (!observations?.length) return '<div class="empty">该遍没有观测点</div>';
  return `
    <div class="table-wrap">
      <table>
        <thead><tr>
          <th>观测点</th><th>珠号</th><th>扫描带</th><th class="num">X</th><th class="num">Y</th>
          <th class="num">亮度</th><th class="num">质量</th><th>标记</th>
        </tr></thead>
        <tbody>
          ${observations.map((o) => `
            <tr>
              <td class="mono small">${esc(o.id)}</td>
              <td>${esc(o.beadNo ?? '未挂号')}</td>
              <td class="small">${esc(o.bandId ?? '—')}</td>
              <td class="num">${o.x ?? '—'}</td>
              <td class="num">${o.y ?? '—'}</td>
              <td class="num"><strong>${o.intensity ?? '—'}</strong></td>
              <td class="num">${o.quality ?? '—'}</td>
              <td>${(o.flags ?? []).map((flag) => `<span class="tag gray">${esc(flag)}</span>`).join(' ')}</td>
            </tr>`).join('')}
        </tbody>
      </table>
    </div>`;
}

function mapHtml(plate, reconciliation, options = {}) {
  const width = plate.layout?.width ?? 1000;
  const height = plate.layout?.height ?? 560;
  const auditByBand = new Map((reconciliation?.bandAudit?.bands ?? []).map((band) => [band.bandId, band]));
  const selectedKey = options.selected ?? null;
  const action = options.action ?? 'select-map-bead';
  const dots = (reconciliation?.rows ?? plate.sealedBeads ?? []).map((row) => {
    const seal = plate.sealedBeads.find((bead) => bead.sealId === row.sealId) ?? row;
    const x = row.x ?? seal.x;
    const y = row.y ?? seal.y;
    const binId = row.status === 'pending' ? 'pending' : (row.resolvedBinId ?? row.provisionalBinId ?? seal.calibrationBinId);
    const color = row.status === 'pending' ? '#8b5cf6' : binDef(binId).color;
    const key = options.keyMode === 'seal' ? row.sealId : row.beadNo;
    const selected = key === selectedKey || row.beadNo === selectedKey || row.sealId === selectedKey;
    const radius = selected ? 9 : 7;
    return `
      <circle class="bead-dot ${selected ? 'selected' : ''} ${row.status === 'pending' ? 'pending' : ''}"
        cx="${x}" cy="${y}" r="${radius}" fill="${color}" data-action="${action}" data-key="${esc(key)}">
        <title>${esc(row.displayName ?? row.beadNo)}｜${esc(row.beadNo)}｜${esc(binDef(binId).name)}${row.status === 'pending' ? '｜待认' : ''}</title>
      </circle>`;
  }).join('');

  const bands = (plate.bands ?? []).map((band) => {
    const b = band.bounds ?? { x: 0, y: 0, width: width, height: height };
    const audit = auditByBand.get(band.bandId);
    const className = audit?.causesGlobalBias ? 'bias' : audit?.repeated ? 'repeat' : '';
    const sub = audit?.causesGlobalBias
      ? `重复 ${audit.extraPassCount} 遍 · 最大偏置 ${audit.maxImpactPp} pp`
      : audit?.repeated ? `重复 ${audit.extraPassCount} 遍` : '单遍覆盖';
    return `
      <rect class="band-rect ${className}" x="${b.x}" y="${b.y}" width="${b.width}" height="${b.height}" rx="14"></rect>
      <text class="band-label" x="${b.x + 12}" y="${b.y + 24}">${esc(band.name)}</text>
      <text class="band-sub" x="${b.x + 12}" y="${b.y + 42}">${esc(sub)}</text>`;
  }).join('');

  const boundary = plate.orderBoundary ? `
    <line class="boundary-line" x1="${plate.orderBoundary.x}" y1="${plate.orderBoundary.y}"
      x2="${plate.orderBoundary.x}" y2="${plate.orderBoundary.y + plate.orderBoundary.height}"></line>
    <text class="boundary-label" x="${plate.orderBoundary.x + 10}" y="${plate.orderBoundary.y + 20}">${esc(plate.orderBoundary.label)}</text>` : '';

  return `
    <svg class="map-svg" viewBox="0 0 ${width} ${height}" role="img" aria-label="微珠盘面与扫描带地图">
      <rect x="18" y="18" width="${width - 36}" height="${height - 36}" rx="26" fill="#ffffff" stroke="#cbd5e1" stroke-width="2"></rect>
      ${bands}
      ${boundary}
      ${dots}
    </svg>`;
}

function updateMapSelection(wrapId, key) {
  const wrap = document.getElementById(wrapId);
  if (!wrap) return;
  $$('.bead-dot', wrap).forEach((dot) => {
    dot.classList.toggle('selected', dot.dataset.key === key);
  });
}

function beadInspectorHtml(detail, passIndex, namespace) {
  if (!detail) return '<div class="empty"><span class="spinner"></span>正在读取珠号分布…</div>';
  const row = detail.row;
  const safeIndex = Math.min(passIndex ?? 0, Math.max(0, detail.passes.length - 1));
  const pass = detail.passes[safeIndex];
  return `
    <div class="section-title-row">
      <div>
        <h2>${esc(row.displayName ?? row.beadNo)}</h2>
        <div class="voucher-id">${esc(row.sealId)}｜刻印 ${esc(row.engraving ?? '—')}｜珠号 ${esc(row.beadNo)}</div>
      </div>
      <div class="inline-actions">
        ${row.status === 'pending' ? '<span class="tag purple">待认</span>' : binBadge(row.resolvedBinId)}
        <span class="tag blue">实物份额 ${pct(row.physicalShare, 4)}</span>
      </div>
    </div>
    ${distributionHtml(detail.distribution)}
    <h3 style="margin-top:18px">一遍遍翻回对应观测点</h3>
    <div class="pass-nav">
      ${detail.passes.map((group, index) => `
        <button type="button" class="pass-chip ${index === safeIndex ? 'active' : ''}"
          data-action="${namespace}-pass" data-index="${index}">
          ${esc(group.label)} · ${group.observations.length}点
        </button>`).join('')}
    </div>
    <div class="nav-row">
      <span class="pass-title">${esc(pass?.label ?? '观测点')}</span>
      <div class="inline-actions">
        <button type="button" class="btn small" data-action="${namespace}-pass-prev">上一遍</button>
        <button type="button" class="btn small" data-action="${namespace}-pass-next">下一遍</button>
      </div>
    </div>
    ${observationsTable(pass?.observations ?? [])}`;
}

function voucherCardHtml(voucher, index, plateId) {
  const recTarget = `rec-${plateId}-${index}`;
  const beadKeyMode = plateId === 'crossing-identity' ? 'sealId' : 'beadNo';
  const beads = voucher.numerator.slice(0, 24).map((item) =>
    `<span class="bead-pill" data-action="select-voucher-bead" data-plate="${esc(plateId)}" data-key="${esc(item[beadKeyMode])}">${esc(item.beadNo)}</span>`).join('');
  return `
    <div class="voucher-card" style="--bin-color:${voucher.color ?? '#2457d6'}">
      <div class="voucher-head">
        <div>
          <h3>${esc(voucher.binName)}
            <span class="tag ${voucher.kind === 'current' ? 'green' : 'purple'}">${voucher.kind === 'current' ? '当前亮度凭证' : '临时核算凭证'}</span>
          </h3>
          <div class="voucher-id">${esc(voucher.id)}</div>
        </div>
        <button type="button" class="btn small" data-action="recompute-voucher"
          data-plate="${esc(plateId)}" data-vid="${encodeURIComponent(voucher.id)}" data-target="${recTarget}">
          封存珠单复算
        </button>
      </div>
      <div class="voucher-stats">
        <div class="voucher-stat"><div class="label">凭证分子</div><div class="value">${voucher.numeratorCount}</div></div>
        <div class="voucher-stat"><div class="label">封存珠分母</div><div class="value">${voucher.denominator}</div></div>
        <div class="voucher-stat"><div class="label">占封存珠</div><div class="value">${pct(voucher.shareOfSealed, 2)}</div></div>
      </div>
      <div class="pill-list">${beads || '<span class="muted small">无</span>'}</div>
      <div id="${recTarget}"></div>
    </div>`;
}

function voucherListHtml(vouchersData, plateId) {
  if (!vouchersData) return '<div class="empty">凭证加载中…</div>';
  const current = vouchersData.current ?? [];
  const provisional = vouchersData.provisional ?? [];
  return `
    <h3>当前凭证（分母 ${vouchersData.denominator} 颗封存珠）</h3>
    <div class="grid cols-2" style="margin-bottom:14px">
      ${current.map((voucher, i) => voucherCardHtml(voucher, `c${i}`, plateId)).join('') || '<div class="empty">暂无当前凭证</div>'}
    </div>
    <details><summary class="btn small" style="margin-bottom:10px">查看标签冲突期间的临时凭证</summary>
      <div class="grid cols-2">
        ${provisional.map((voucher, i) => voucherCardHtml(voucher, `p${i}`, plateId)).join('')}
      </div>
    </details>`;
}

function checkReportHtml(report) {
  if (!report) {
    return `<div class="empty">尚未生成验收报告。点击右上角“运行全套验收”会执行18项断言和300万点性能测量。</div>`;
  }
  return `
    <div class="metric-strip">
      <div class="metric-mini"><div class="label">验收结论</div><div class="value" style="color:${report.ok ? 'var(--good)' : 'var(--bad)'}">${report.ok ? '全部通过' : '存在失败'}</div></div>
      <div class="metric-mini"><div class="label">通过项</div><div class="value">${report.passedCount}/${report.checkCount}</div></div>
      <div class="metric-mini"><div class="label">切换 P95</div><div class="value">${report.metrics?.performance?.switch?.p95Ms ?? '—'} ms</div></div>
      <div class="metric-mini"><div class="label">核对吞吐</div><div class="value small">${report.metrics?.performance?.check?.throughputPerSecond?.toLocaleString() ?? '—'} 点/s</div></div>
    </div>
    <div class="checklist">
      ${report.checks.map((check) => `
        <div class="check-item">
          <span class="check-icon ${check.passed ? 'pass' : 'fail'}">${check.passed ? '✓' : '×'}</span>
          <span>${esc(check.name)}</span>
        </div>`).join('')}
    </div>`;
}

async function loadDashboard() {
  const view = $('#view-dashboard');
  view.innerHTML = '<div class="empty"><span class="spinner"></span>正在加载盘面总览…</div>';
  const [platesResult, reportResult] = await Promise.allSettled([
    api('/api/plates'),
    api('/api/verification/report')
  ]);
  state.plates = platesResult.status === 'fulfilled' ? platesResult.value.plates : [];
  state.report = reportResult.status === 'fulfilled' ? reportResult.value : null;
  const plates = state.plates;
  const byId = Object.fromEntries(plates.map((plate) => [plate.id, plate]));
  const sample = byId['sample-replay'];
  const blind = byId['blind-bias'];
  const crossing = byId['crossing-identity'];
  const perfP95 = state.report?.metrics?.performance?.switch?.p95Ms;

  view.innerHTML = `
    <div class="grid cols-4">
      <div class="kpi good"><div class="label">示例试盘</div><div class="value">60珠 × 5遍</div><div class="sub">同一条扫描带回放；每珠实物份额固定 1/60</div></div>
      <div class="kpi warn"><div class="label">盲盘亮度档误差</div><div class="value">${blind ? `${blind.maxCalibrationErrorPp.toFixed(3)} pp` : '—'}</div><div class="sub">门槛 ≤ 0.5 pp；基准为60珠标定盘</div></div>
      <div class="kpi purple"><div class="label">跨边界待认珠</div><div class="value">${crossing?.pendingCount ?? '—'}</div><div class="sub">补导带刻印单遍后完成身份回档</div></div>
      <div class="kpi ${perfP95 != null && perfP95 < 65 ? 'good' : 'bad'}"><div class="label">300万点切换 P95</div><div class="value">${perfP95 ?? '—'} ms</div><div class="sub">门槛 &lt; 65 ms；核对目标 ≥ 80,000 点/s</div></div>
    </div>

    <div class="grid cols-2" style="margin-top:16px">
      <div class="panel">
        <h2>两套盘面与扩展场景</h2>
        <p class="desc">所有盘面均由确定性数据生成；核账引擎只按封存珠单、扫描带覆盖和刻印证据归并，不把重复观测点当成新实物。</p>
        <div class="grid" style="gap:12px">
          ${[
            { tab: 'sample', tag: '示例验证', tagClass: 'green', title: sample?.title ?? '示例试盘', desc: sample?.subtitle ?? '', meta: sample ? `${sample.sealedCount}颗封存珠 · ${sample.passCount}遍 · ${sample.observationCount}观测点` : '' },
            { tab: 'blind', tag: '偏置验证', tagClass: 'orange', title: blind?.title ?? '盲盘', desc: blind?.subtitle ?? '', meta: blind ? `${blind.sealedCount}颗 · ${blind.passCount}遍 · ${blind.observationCount}点；${blind.primaryBiasBand?.name ?? '未定位'}` : '' },
            { tab: 'crossing', tag: '身份纠错', tagClass: 'purple', title: crossing?.title ?? '跨边界盘', desc: crossing?.subtitle ?? '', meta: crossing ? `${crossing.sealedCount}颗 · ${crossing.passCount}遍 · 待认 ${crossing.pendingCount}` : '' },
            { tab: 'performance', tag: '性能压测', tagClass: 'blue', title: '300万点列式索引', desc: '120珠 × 25遍 × 1000点；按珠号连续索引，分布查询不扫描全表', meta: 'P95门槛65ms · 双核核对门槛80k点/s' }
          ].map((card) => `
            <div class="disk-card" style="border:1px solid var(--line);border-radius:14px;padding:14px">
              <div class="disk-head">
                <div><h3>${esc(card.title)}</h3><p>${esc(card.desc)}</p><p class="small mono">${esc(card.meta)}</p></div>
                <span class="tag ${card.tagClass}">${card.tag}</span>
              </div>
              <div><button type="button" class="btn primary small" data-action="goto-tab" data-tab="${card.tab}">打开盘面</button></div>
            </div>`).join('')}
        </div>
      </div>
      <div class="panel">
        <h2>自动核账验收清单</h2>
        <p class="desc">命令行执行 <span class="mono">npm run verify</span>；也可使用右上角按钮在服务端重跑。</p>
        <div id="dashboardChecks">${checkReportHtml(state.report)}</div>
      </div>
    </div>`;
}

async function selectSampleBead(key) {
  state.sample.selected = key;
  state.sample.passIndex = 0;
  state.sample.detail = null;
  renderSample();
  try {
    state.sample.detail = await api(`/api/plates/sample-replay/beads/${encodeURIComponent(key)}`);
    renderSampleInspector();
    updateMapSelection('sampleMapWrap', key);
  } catch (error) {
    toast(error.message, 'error');
  }
}

function renderSampleInspector() {
  const container = $('#sampleInspector');
  if (!container) return;
  container.innerHTML = beadInspectorHtml(state.sample.detail, state.sample.passIndex, 'sample');
}

function renderSample() {
  const { plate, recon, selected, detail } = state.sample;
  const view = $('#view-sample');
  view.innerHTML = `
    <div class="grid cols-2">
      <div class="panel">
        <h2>${esc(plate.title)}</h2>
        <p class="desc">${esc(plate.subtitle)}。五遍是同一条扫描带的连续回放；核账时每颗封存珠只计一个实物份额，观测点仍完整保留用于亮度分布和逐遍回看。</p>
        <div class="metric-strip">
          <div class="metric-mini"><div class="label">编号微珠</div><div class="value">${plate.sealedBeads.length}</div></div>
          <div class="metric-mini"><div class="label">回放遍数</div><div class="value">${plate.passes.length}</div></div>
          <div class="metric-mini"><div class="label">观测点</div><div class="value">${plate.observations.length.toLocaleString()}</div></div>
          <div class="metric-mini"><div class="label">每珠实物份额</div><div class="value">${pct(1 / plate.sealedBeads.length, 4)}</div></div>
        </div>
        <div class="controls">
          <label for="sampleBeadSelect">按珠号点选</label>
          <select id="sampleBeadSelect" style="min-width:190px">
            ${recon.rows.map((row) => `<option value="${esc(row.beadNo)}" ${row.beadNo === selected ? 'selected' : ''}>${esc(row.beadNo)} · ${esc(binDef(row.resolvedBinId).name)}</option>`).join('')}
          </select>
          <span class="tag green">五遍归一 = 单遍份额</span>
        </div>
        <div class="map-wrap" id="sampleMapWrap">${mapHtml(plate, recon, { action: 'select-sample-bead', selected })}</div>
        <div class="small muted" style="margin-top:8px">点击珠点也可选择；颜色表示归一后的标定亮度档。</div>
      </div>
      <div class="panel" id="sampleInspector">${beadInspectorHtml(detail, state.sample.passIndex, 'sample')}</div>
    </div>`;
  const select = $('#sampleBeadSelect');
  select.addEventListener('change', (event) => selectSampleBead(event.target.value));
}

async function loadSample() {
  if (state.sample.loaded) {
    renderSample();
    renderSampleInspector();
    return;
  }
  try {
    const data = await api('/api/plates/sample-replay');
    state.sample.plate = data.plate;
    state.sample.recon = data.reconciliation;
    state.sample.loaded = true;
    renderSample();
    await selectSampleBead(state.sample.selected);
  } catch (error) {
    $('#view-sample').innerHTML = `<div class="panel empty">加载失败：${esc(error.message)}</div>`;
  }
}

function shareCompareTable(recon, calibrationRecon = recon) {
  const ids = BINS.map((bin) => bin.id);
  const cal = calibrationRecon.calibrationShares ?? recon.calibrationShares;
  return `
    <div class="table-wrap">
      <table>
        <thead><tr><th>亮度档</th><th class="num">标定盘占比</th><th class="num">归一核账</th><th class="num">误差</th><th class="num">原始观测加权</th><th class="num">原始误差</th></tr></thead>
        <tbody>
          ${BINS.map((bin) => {
            const calShare = cal[bin.id] ?? 0;
            const fixed = recon.ledgerShares[bin.id] ?? 0;
            const raw = recon.rawObservationShares[bin.id] ?? 0;
            const fixedError = Math.abs(fixed - calShare) * 100;
            const rawError = Math.abs(raw - calShare) * 100;
            return `<tr>
              <td><span class="tag" style="background:${bin.color}1f;color:${bin.color};border:1px solid ${bin.color}55">${bin.name}</span></td>
              <td class="num">${pct(calShare)}</td>
              <td class="num"><strong>${pct(fixed)}</strong></td>
              <td class="num" style="color:${fixedError <= 0.5 ? 'var(--good)' : 'var(--bad)'}">${fixedError.toFixed(3)} pp</td>
              <td class="num">${pct(raw)}</td>
              <td class="num" style="color:${rawError > 0.5 ? 'var(--bad)' : 'var(--good)'}">${rawError.toFixed(2)} pp</td>
            </tr>`;
          }).join('')}
        </tbody>
      </table>
    </div>`;
}

function bandAuditHtml(recon) {
  const primary = recon.bandAudit.primaryBiasBand;
  return `
    ${primary ? `
      <div class="pending-card" style="border-color:#fecaca;background:linear-gradient(180deg,#fff7f7,#fff)">
        <h4 style="color:var(--bad)">定位到偏置区域：${esc(primary.name)}</h4>
        <div class="small">${esc(primary.bandId)}｜区域 ${esc(primary.regionId)}｜边界 ${JSON.stringify(primary.bounds)}</div>
        <p class="desc" style="margin:8px 0">${esc(primary.diagnosis)}</p>
        <div class="metric-strip">
          <div class="metric-mini"><div class="label">初始偏置重复</div><div class="value">${primary.repeatKindPassCount ?? primary.extraPassCount} 遍</div></div>
          ${primary.newImportPassCount ? `<div class="metric-mini"><div class="label">新珠导入遍</div><div class="value">${primary.newImportPassCount} 遍</div></div>` : ''}
          <div class="metric-mini"><div class="label">覆盖珠数</div><div class="value">${primary.beadCount}</div></div>
          <div class="metric-mini"><div class="label">最大份额偏移</div><div class="value" style="color:var(--bad)">${primary.maxImpactPp.toFixed(2)} pp</div></div>
          <div class="metric-mini"><div class="label">受影响最亮珠</div><div class="value small">${primary.sealIds.slice(-10).length}颗</div></div>
        </div>
        <h3>该带额外重复对各档的贡献</h3>
        ${BINS.map((bin) => {
          const delta = primary.impactByBinPp[bin.id] ?? 0;
          return `<div class="bar-row"><span>${bin.name}</span>
            <span class="bar-track" style="position:relative"><span class="bar-fill" style="width:${Math.min(100, Math.abs(delta) / 35 * 100)}%;background:${delta >= 0 ? 'var(--bad)' : 'var(--good)'}"></span></span>
            <span class="bar-value" style="color:${delta >= 0 ? 'var(--bad)' : 'var(--good)'}">${pp(delta, 2)}</span></div>`;
        }).join('')}
      </div>` : ''}
    <div class="table-wrap" style="margin-top:12px">
      <table>
        <thead><tr><th>扫描带/区域</th><th class="num">遍数</th><th class="num">额外</th><th class="num">珠数</th><th class="num">观测点</th><th class="num">最大影响</th><th>判定</th></tr></thead>
        <tbody>
          ${recon.bandAudit.bands.map((band) => `<tr>
            <td><strong>${esc(band.name)}</strong><div class="voucher-id">${esc(band.bandId)}</div></td>
            <td class="num">${band.passCount}</td>
            <td class="num">${band.extraPassCount}</td>
            <td class="num">${band.beadCount}</td>
            <td class="num">${band.observationCount}</td>
            <td class="num">${band.maxImpactPp.toFixed(2)} pp</td>
            <td>${band.causesGlobalBias ? '<span class="tag red">偏置带</span>' : band.repeated ? '<span class="tag orange">对称重复</span>' : '<span class="tag green">正常</span>'}</td>
          </tr>`).join('')}
        </tbody>
      </table>
    </div>`;
}

function renderBlindInspector() {
  const container = $('#blindInspector');
  if (!container) return;
  container.innerHTML = beadInspectorHtml(state.blind.detail, state.blind.passIndex, 'blind');
}

function renderBlind() {
  const { plate, recon, selected, detail, vouchers } = state.blind;
  const maxError = Math.max(...BINS.map((bin) => Math.abs((recon.ledgerShares[bin.id] ?? 0) - (recon.calibrationShares[bin.id] ?? 0)) * 100));
  const ultraCount = recon.currentBinCounts.ultra;
  const total = recon.totalSealed;
  const brightAdded = Boolean(plate.addedBeadIds?.length) || total > 60;
  const blindStory = brightAdded
    ? `初始偏置来自东北极亮带的 4 次额外重复：原始观测加权极亮占比 46.30%，相对标定 16.67% 偏置 29.63 pp。新添 2 颗亮珠后封存珠分母为 ${total}，极亮档为 ${ultraCount} / ${total}（${pct(recon.ledgerShares.ultra)}）；新珠导入遍也落在 BAND-NE，带审计将其单列为新珠导入遍。`
    : '最亮的10颗珠位于东北极亮扫描带，该带在基础扫描外被多拍4遍；直接按观测点汇总会把极亮档从标定的16.67%推高到46.30%。';
  const view = $('#view-blind');
  view.innerHTML = `
    <div class="metric-strip">
      <div class="metric-mini"><div class="label">归一后最大档位误差</div><div class="value" style="color:${maxError <= 0.5 ? 'var(--good)' : 'var(--bad)'}">${maxError.toFixed(3)} pp</div></div>
      <div class="metric-mini"><div class="label">封存珠分母</div><div class="value">${total}</div></div>
      <div class="metric-mini"><div class="label">极亮档珠子</div><div class="value">${ultraCount} / ${total}</div></div>
      <div class="metric-mini"><div class="label">极亮档占比</div><div class="value">${pct(recon.ledgerShares.ultra)}</div></div>
    </div>
    <div class="grid cols-2">
      <div class="panel">
        <h2>${esc(plate.title)}</h2>
        <p class="desc">${esc(plate.subtitle)}。${blindStory}</p>
        <div class="controls">
          <label for="blindBeadSelect">珠号查询</label>
          <select id="blindBeadSelect" style="min-width:210px">
            ${recon.rows.map((row) => `<option value="${esc(row.beadNo)}" ${row.beadNo === selected ? 'selected' : ''}>${esc(row.beadNo)} · ${esc(row.displayName.slice(0, 18))}</option>`).join('')}
          </select>
          <button type="button" id="addBrightBtn" class="btn primary">真新增 2 颗亮珠</button>
          <span class="tag ${maxError <= 0.5 ? 'green' : 'red'}">误差门槛 ≤ 0.5 pp</span>
        </div>
        <div class="map-wrap" id="blindMapWrap">${mapHtml(plate, recon, { action: 'select-blind-bead', selected })}</div>
        <div style="margin-top:14px">${bandAuditHtml(recon)}</div>
      </div>
      <div>
        <div class="panel">
          <h2>亮度档珠子占比：标定盘 vs 盲盘核账</h2>
          <p class="desc">标定盘每颗实物只测一次；盲盘归一后按封存珠计一次，重复带只贡献观测证据，不增加实物分母。</p>
          ${shareCompareTable(recon)}
        </div>
        <div class="panel" id="blindInspector" style="margin-top:16px">${beadInspectorHtml(detail, state.blind.passIndex, 'blind')}</div>
        <div class="panel" id="blindVouchers" style="margin-top:16px">${voucherListHtml(vouchers, 'blind-bias')}</div>
      </div>
    </div>`;
  $('#blindBeadSelect').addEventListener('change', (event) => selectBlindBead(event.target.value));
  $('#addBrightBtn').addEventListener('click', addBrightBeadsAction);
}

async function selectBlindBead(key) {
  state.blind.selected = key;
  state.blind.passIndex = 0;
  state.blind.detail = null;
  renderBlindInspector();
  try {
    state.blind.detail = await api(`/api/plates/blind-bias/beads/${encodeURIComponent(key)}`);
    renderBlindInspector();
    updateMapSelection('blindMapWrap', key);
  } catch (error) {
    toast(error.message, 'error');
  }
}

async function addBrightBeadsAction() {
  const button = $('#addBrightBtn');
  button.disabled = true;
  button.innerHTML = '<span class="spinner"></span>正在导入…';
  try {
    await api('/api/plates/blind-bias/add-bright-beads', {
      method: 'POST',
      body: JSON.stringify({ count: 2 })
    });
    toast('已新增 NEW-BRIGHT-01 / NEW-BRIGHT-02，极亮档分母更新为62', 'success');
    state.blind.loaded = false;
    state.blind.selected = 'NEW-BRIGHT-01';
    state.blind.detail = null;
    await loadBlind();
  } catch (error) {
    toast(error.message, 'error');
    button.disabled = false;
    button.textContent = '真新增 2 颗亮珠';
  }
}

async function loadBlind() {
  if (state.blind.loaded) {
    renderBlind();
    renderBlindInspector();
    return;
  }
  try {
    const [plateData, vouchers] = await Promise.all([
      api('/api/plates/blind-bias'),
      api('/api/plates/blind-bias/vouchers')
    ]);
    state.blind.plate = plateData.plate;
    state.blind.recon = plateData.reconciliation;
    state.blind.vouchers = vouchers;
    state.blind.loaded = true;
    renderBlind();
    await selectBlindBead(state.blind.selected);
  } catch (error) {
    $('#view-blind').innerHTML = `<div class="panel empty">加载失败：${esc(error.message)}</div>`;
  }
}

function traceHtml(trace) {
  if (!trace) return '';
  const voucher = trace.provisionalVoucher;
  return `
    <div class="trace-box">
      <strong>追溯结果：</strong>该珠在证据不足阶段被临时算入
      <span class="tag purple">${esc(voucher?.binName ?? '—')}</span>
      凭证 <span class="mono">${esc(voucher?.id ?? '—')}</span><br>
      凭证分母（封存珠单）：<strong>${voucher?.denominator ?? '—'}</strong>；
      临时分子：<strong>${voucher?.numeratorCount ?? '—'}</strong> 颗。<br>
      触发原因：${(trace.reasons ?? []).map((reason) => `<span class="tag orange">${esc(reason)}</span>`).join(' ')}<br>
      被计入该档的观测点：<span class="mono">${(trace.countedObservationIds ?? []).slice(0, 6).map(esc).join('，')}${(trace.countedObservationIds ?? []).length > 6 ? ' …' : ''}</span>
    </div>`;
}

function crossingOutcomeHtml(detail, expectedBin, title) {
  if (!detail) return '<div class="empty">结果加载中…</div>';
  const counts = detail.distribution.binCounts;
  return `
    <div class="voucher-card" style="--bin-color:${binDef(expectedBin).color}">
      <h4 style="margin:0 0 8px">${esc(title)}</h4>
      <div class="small">${esc(detail.row.displayName)}</div>
      <div class="metric-strip" style="margin-top:10px">
        <div class="metric-mini"><div class="label">标定原档</div><div class="value">${binDef(detail.row.calibrationBinId).name}</div></div>
        <div class="metric-mini"><div class="label">刻印后档位</div><div class="value" style="color:${binDef(detail.row.resolvedBinId).color}">${binDef(detail.row.resolvedBinId).name}</div></div>
        <div class="metric-mini"><div class="label">历史点分布</div><div class="value small">中${counts.mid ?? 0} / 亮${counts.high ?? 0} / 弱${counts.low ?? 0}</div></div>
      </div>
    </div>`;
}

async function loadCrossingDetail(key) {
  state.crossing.selected = key;
  state.crossing.passIndex = 0;
  state.crossing.detail = null;
  renderCrossingInspector();
  try {
    state.crossing.detail = await api(`/api/plates/crossing-identity/beads/${encodeURIComponent(key)}`);
    renderCrossingInspector();
    updateMapSelection('crossingMapWrap', key);
  } catch (error) {
    toast(error.message, 'error');
  }
}

function renderCrossingInspector() {
  const container = $('#crossingInspector');
  if (!container) return;
  container.innerHTML = beadInspectorHtml(state.crossing.detail, state.crossing.passIndex, 'crossing');
}

async function renderCrossing() {
  const { plate, recon, pending, vouchers, selected, detail } = state.crossing;
  const after = recon.hasEngraved;
  const pendingTraces = pending?.traces ?? [];
  const view = $('#view-crossing');
  view.innerHTML = `
    <div class="flow">
      <div class="flow-step done"><div class="step-no">1</div><h4>导入同一盘两遍扫描</h4><p>两颗珠越过检测顺序边界后互换顺序；第二遍出现旧号错挂，同时一颗真实变亮。</p></div>
      <div class="flow-step ${after ? 'done' : 'wait'}"><div class="step-no">2</div><h4>证据不足进入待认区</h4><p>冲突标签和低质量来源珠不进入可核定份额，但保留其临时亮度凭证追溯链。当前待认 ${recon.pendingCount} 颗。</p></div>
      <div class="flow-step ${after ? 'done' : 'wait'}"><div class="step-no">3</div><h4>补齐带刻印单遍</h4><p>用唯一刻印确认实物；变亮珠进入标定新档，错记珠回原档，两份凭证按封存珠单复算分母。</p></div>
    </div>

    ${after ? `
      <div class="panel" style="border-color:#a7f3d0;background:linear-gradient(180deg,#f0fdf4,#fff)">
        <h2 style="color:var(--good)">刻印单遍已补齐：身份回档完成</h2>
        <p class="desc">引擎已按刻印、时空位置和亮度连续性把第二遍错挂观测改挂回实物。</p>
        <div class="grid cols-2" id="crossingOutcomes"></div>
      </div>` : `
      <div class="panel">
        <div class="section-title-row">
          <div><h2>待认区与亮度凭证追溯</h2><p class="desc" style="margin:0">点击“查回亮度凭证”可看到该珠被临时算到哪张凭证。</p></div>
          <button type="button" id="engravedBtn" class="btn primary">补齐带刻印的单遍</button>
        </div>
        <div class="grid cols-3">
          ${pendingTraces.map((trace) => `
            <div class="pending-card">
              <h4>${esc(trace.bead.displayName)}</h4>
              <div class="small mono">${esc(trace.bead.sealId)} / ${esc(trace.bead.beadNo)} / ${esc(trace.bead.engraving)}</div>
              <ul class="reason-list">${(trace.reasons ?? []).map((reason) => `<li>${esc(reason)}</li>`).join('')}</ul>
              <button type="button" class="btn small" data-action="crossing-trace" data-key="${esc(trace.bead.beadNo)}">查回它被算到哪张亮度凭证</button>
              <div id="trace-${esc(trace.bead.beadNo)}"></div>
            </div>`).join('')}
        </div>
      </div>`}

    <div class="grid cols-2" style="margin-top:16px">
      <div class="panel">
        <h2>跨边界盘面地图</h2>
        <p class="desc">紫色虚线为检测顺序边界；A/B 在第二遍交换了边界两侧位置。点击珠点查看完整逐遍证据。</p>
        <div class="map-wrap" id="crossingMapWrap">${mapHtml(plate, recon, { action: 'select-crossing-bead', selected, keyMode: 'seal' })}</div>
        <div class="controls" style="margin-top:12px">
          <label for="crossingBeadSelect">选择实物</label>
          <select id="crossingBeadSelect" style="min-width:260px">
            ${recon.rows.map((row) => `<option value="${esc(row.sealId)}" ${row.sealId === selected ? 'selected' : ''}>${esc(row.beadNo)} · ${esc(row.displayName)}</option>`).join('')}
          </select>
        </div>
      </div>
      <div class="panel">
        <h2>亮度凭证与封存珠分母</h2>
        <p class="desc">每张凭证的分母都来自 <span class="mono">plate.sealedBeads</span>，可一键复算；新增或补证后重新生成。</p>
        <div id="crossingVouchers">${voucherListHtml(vouchers, 'crossing-identity')}</div>
      </div>
    </div>

    <div class="panel" id="crossingInspector" style="margin-top:16px">${beadInspectorHtml(detail, state.crossing.passIndex, 'crossing')}</div>`;

  $('#crossingBeadSelect').addEventListener('change', (event) => loadCrossingDetail(event.target.value));
  const engravedButton = $('#engravedBtn');
  if (engravedButton) engravedButton.addEventListener('click', applyEngravedPass);
  if (after) {
    const [detailA, detailB] = await Promise.all([
      api('/api/plates/crossing-identity/beads/SEAL-CROSS-017'),
      api('/api/plates/crossing-identity/beads/SEAL-CROSS-018')
    ]);
    $('#crossingOutcomes').innerHTML =
      crossingOutcomeHtml(detailA, 'high', '变亮珠 A（SEAL-CROSS-017）→ 标定新档：亮档') +
      crossingOutcomeHtml(detailB, 'low', '被错记珠 B（SEAL-CROSS-018）→ 回原档：弱光档');
  }
}

async function applyEngravedPass() {
  const button = $('#engravedBtn');
  button.disabled = true;
  button.innerHTML = '<span class="spinner"></span>正在导入刻印单遍…';
  try {
    await api('/api/plates/crossing-identity/engraved', { method: 'POST', body: '{}' });
    toast('带刻印单遍已补齐：A 进入亮档，B 回到弱光档，待认区清空', 'success');
    state.crossing.loaded = false;
    state.crossing.selected = 'SEAL-CROSS-017';
    state.crossing.detail = null;
    await loadCrossing();
    await loadCrossingDetail('SEAL-CROSS-017');
  } catch (error) {
    toast(error.message, 'error');
    button.disabled = false;
    button.textContent = '补齐带刻印的单遍';
  }
}

async function loadCrossing() {
  if (state.crossing.loaded) {
    await renderCrossing();
    renderCrossingInspector();
    return;
  }
  try {
    const [plateData, pendingData, vouchers] = await Promise.all([
      api('/api/plates/crossing-identity'),
      api('/api/plates/crossing-identity/pending'),
      api('/api/plates/crossing-identity/vouchers')
    ]);
    state.crossing.plate = plateData.plate;
    state.crossing.recon = plateData.reconciliation;
    state.crossing.pending = pendingData;
    state.crossing.vouchers = vouchers;
    state.crossing.loaded = true;
    await renderCrossing();
    await loadCrossingDetail(state.crossing.selected);
  } catch (error) {
    $('#view-crossing').innerHTML = `<div class="panel empty">加载失败：${esc(error.message)}</div>`;
  }
}

function renderPerformance() {
  const perf = state.perf;
  const view = $('#view-performance');
  view.innerHTML = `
    <div class="metric-strip">
      <div class="metric-mini"><div class="label">累计观测点</div><div class="value">3,000,000</div></div>
      <div class="metric-mini"><div class="label">珠数 / 遍数</div><div class="value">120 / 25</div></div>
      <div class="metric-mini"><div class="label">切换 P95 门槛</div><div class="value">&lt; 65 ms</div></div>
      <div class="metric-mini"><div class="label">核对吞吐门槛</div><div class="value">≥ 80,000/s</div></div>
    </div>
    <div class="panel">
      <div class="controls">
        <label for="perfBeadSelect">切换珠号</label>
        <select id="perfBeadSelect" style="min-width:170px">
          ${perf.beads.map((bead) => `<option value="${bead.beadIndex}" ${bead.beadIndex === perf.selected ? 'selected' : ''}>${esc(bead.beadNo)}</option>`).join('')}
        </select>
        <button type="button" class="btn small" data-action="perf-prev">上一颗</button>
        <button type="button" class="btn small" data-action="perf-next">下一颗</button>
        <span id="perfSwitchMs" class="tag blue">本次浏览器请求 —</span>
        <button type="button" id="perfBenchBtn" class="btn primary" style="margin-left:auto">运行 P95 / 吞吐压测</button>
      </div>
      <div id="perfBenchmark">${perf.benchmark ? benchmarkHtml(perf.benchmark) : '<div class="empty">正在准备300万点列式索引…</div>'}</div>
    </div>
    <div class="grid cols-2" style="margin-top:16px">
      <div class="panel" id="perfDistribution"><div class="empty">选择珠号后显示正确分布</div></div>
      <div class="panel">
        <h2>该珠各扫描遍统计</h2>
        <div class="table-wrap" id="perfPasses"><div class="empty">—</div></div>
      </div>
    </div>
    <div class="panel" style="margin-top:16px">
      <div class="section-title-row">
        <h2>当前珠观测点分页</h2>
        <div class="inline-actions" id="perfPager"></div>
      </div>
      <div id="perfObservations"><div class="empty">—</div></div>
    </div>`;
  $('#perfBeadSelect').addEventListener('change', (event) => selectPerfBead(Number(event.target.value), 1));
  $('#perfBenchBtn').addEventListener('click', runPerfBenchmark);
  renderPerfView();
}

function benchmarkHtml(benchmark) {
  const switches = benchmark.switches;
  const check = benchmark.check;
  return `
    <div class="metric-strip">
      <div class="metric-mini"><div class="label">P50 切换</div><div class="value">${switches.p50Ms} ms</div></div>
      <div class="metric-mini"><div class="label">P95 切换</div><div class="value" style="color:${switches.p95Ms < 65 ? 'var(--good)' : 'var(--bad)'}">${switches.p95Ms} ms</div></div>
      <div class="metric-mini"><div class="label">P99 / 最大</div><div class="value small">${switches.p99Ms} / ${switches.maxMs} ms</div></div>
      <div class="metric-mini"><div class="label">核对吞吐</div><div class="value" style="color:var(--good)">${check.throughputPerSecond.toLocaleString()} /s</div></div>
      <div class="metric-mini"><div class="label">核对错误</div><div class="value">${check.errors}</div></div>
    </div>`;
}

function renderPerfView() {
  const perf = state.perf;
  if (!perf.view) return;
  const distribution = perf.view.distribution;
  const page = perf.view.page;
  $('#perfDistribution').innerHTML = `<h2>${esc(distribution.beadNo)} 亮度分布</h2>${distributionHtml(distribution)}`;
  $('#perfPasses').innerHTML = `
    <table>
      <thead><tr><th>扫描遍</th><th class="num">点数</th><th class="num">平均亮度</th></tr></thead>
      <tbody>${distribution.passes.map((passItem) => `<tr><td class="mono">${esc(passItem.passId)}</td><td class="num">${passItem.count.toLocaleString()}</td><td class="num">${passItem.meanIntensity}</td></tr>`).join('')}</tbody>
    </table>`;
  $('#perfObservations').innerHTML = observationsTable(page.items);
  $('#perfPager').innerHTML = `
    <span class="small muted">第 ${page.page} / ${page.totalPages} 页，共 ${page.total.toLocaleString()} 点</span>
    <button type="button" class="btn small" data-action="perf-page" data-page="${page.page - 1}" ${page.page <= 1 ? 'disabled' : ''}>上一页</button>
    <button type="button" class="btn small" data-action="perf-page" data-page="${page.page + 1}" ${page.page >= page.totalPages ? 'disabled' : ''}>下一页</button>`;
  if (perf.lastMs != null) {
    const badge = $('#perfSwitchMs');
    if (badge) badge.textContent = `本次请求 ${perf.lastMs.toFixed(1)} ms`;
  }
}

async function selectPerfBead(index, page = 1) {
  const perf = state.perf;
  perf.selected = index;
  perf.page = page;
  const select = $('#perfBeadSelect');
  if (select) select.value = String(index);
  const started = performance.now();
  try {
    const data = await api(`/api/performance/beads/${index}/view?page=${page}&pageSize=50`);
    perf.view = data;
    perf.lastMs = performance.now() - started;
    renderPerfView();
  } catch (error) {
    toast(error.message, 'error');
  }
}

async function runPerfBenchmark() {
  const button = $('#perfBenchBtn');
  if (button) {
    button.disabled = true;
    button.innerHTML = '<span class="spinner"></span>压测中…';
  }
  try {
    state.perf.benchmark = await api('/api/performance/benchmark', {
      method: 'POST',
      body: JSON.stringify({ iterations: 240 })
    });
    const container = $('#perfBenchmark');
    if (container) container.innerHTML = benchmarkHtml(state.perf.benchmark);
    toast(`P95=${state.perf.benchmark.switches.p95Ms}ms，吞吐=${state.perf.benchmark.check.throughputPerSecond.toLocaleString()}/s`, 'success');
  } catch (error) {
    toast(error.message, 'error');
  } finally {
    if (button) {
      button.disabled = false;
      button.textContent = '运行 P95 / 吞吐压测';
    }
  }
}

async function loadPerformance() {
  if (!state.perf.loaded) {
    try {
      const data = await api('/api/performance/beads');
      state.perf.beads = data.beads;
      state.perf.loaded = true;
      renderPerformance();
      await selectPerfBead(0);
      runPerfBenchmark();
    } catch (error) {
      $('#view-performance').innerHTML = `<div class="panel empty">性能索引加载失败：${esc(error.message)}</div>`;
    }
  } else {
    renderPerformance();
    renderPerfView();
  }
}

async function showTab(tab) {
  state.tab = tab;
  $$('.tabs button').forEach((button) => button.classList.toggle('active', button.dataset.tab === tab));
  $$('.view').forEach((view) => view.classList.toggle('active', view.id === `view-${tab}`));
  if (tab === 'dashboard') await loadDashboard();
  if (tab === 'sample') await loadSample();
  if (tab === 'blind') await loadBlind();
  if (tab === 'crossing') await loadCrossing();
  if (tab === 'performance') await loadPerformance();
}

async function runServerVerification() {
  const button = $('#runVerifyBtn');
  button.disabled = true;
  button.innerHTML = '<span class="spinner"></span>验收中';
  try {
    const report = await api('/api/verification/run', { method: 'POST', body: '{}' });
    state.report = report;
    toast(`验收完成：${report.passedCount}/${report.checkCount} 通过`, report.ok ? 'success' : 'error');
    if (state.tab === 'dashboard') await loadDashboard();
  } catch (error) {
    toast(`验收运行失败：${error.message}`, 'error');
  } finally {
    button.disabled = false;
    button.textContent = '运行全套验收';
  }
}

document.addEventListener('click', async (event) => {
  const button = event.target.closest('[data-action]');
  if (!button) return;
  const action = button.dataset.action;
  try {
    if (action === 'goto-tab') await showTab(button.dataset.tab);
    if (action === 'select-sample-bead') await selectSampleBead(button.dataset.key);
    if (action === 'select-blind-bead') await selectBlindBead(button.dataset.key);
    if (action === 'select-crossing-bead') await loadCrossingDetail(button.dataset.key);
    if (action === 'select-voucher-bead') {
      if (button.dataset.plate === 'blind-bias') await selectBlindBead(button.dataset.key);
      else if (button.dataset.plate === 'crossing-identity') await loadCrossingDetail(button.dataset.key);
    }
    if (action === 'sample-pass') {
      state.sample.passIndex = Number(button.dataset.index);
      renderSampleInspector();
    }
    if (action === 'sample-pass-prev') {
      state.sample.passIndex = Math.max(0, state.sample.passIndex - 1);
      renderSampleInspector();
    }
    if (action === 'sample-pass-next') {
      state.sample.passIndex = Math.min(state.sample.detail.passes.length - 1, state.sample.passIndex + 1);
      renderSampleInspector();
    }
    if (action === 'blind-pass') {
      state.blind.passIndex = Number(button.dataset.index);
      renderBlindInspector();
    }
    if (action === 'blind-pass-prev') {
      state.blind.passIndex = Math.max(0, state.blind.passIndex - 1);
      renderBlindInspector();
    }
    if (action === 'blind-pass-next') {
      state.blind.passIndex = Math.min(state.blind.detail.passes.length - 1, state.blind.passIndex + 1);
      renderBlindInspector();
    }
    if (action === 'crossing-pass') {
      state.crossing.passIndex = Number(button.dataset.index);
      renderCrossingInspector();
    }
    if (action === 'crossing-pass-prev') {
      state.crossing.passIndex = Math.max(0, state.crossing.passIndex - 1);
      renderCrossingInspector();
    }
    if (action === 'crossing-pass-next') {
      state.crossing.passIndex = Math.min(state.crossing.detail.passes.length - 1, state.crossing.passIndex + 1);
      renderCrossingInspector();
    }
    if (action === 'crossing-trace') {
      const key = button.dataset.key;
      const box = $(`#trace-${CSS.escape(key)}`);
      if (box) box.innerHTML = '<div class="trace-box">正在追溯凭证…</div>';
      const trace = await api(`/api/plates/crossing-identity/trace/${encodeURIComponent(key)}`);
      if (box) box.innerHTML = traceHtml(trace);
    }
    if (action === 'recompute-voucher') {
      const plateId = button.dataset.plate;
      const voucherId = decodeURIComponent(button.dataset.vid);
      const target = document.getElementById(button.dataset.target);
      if (target) target.innerHTML = '<div class="trace-box">正在按封存珠单复算…</div>';
      const result = await api(`/api/plates/${encodeURIComponent(plateId)}/vouchers/${encodeURIComponent(voucherId)}/recompute`);
      if (target) {
        target.innerHTML = `<div class="trace-box" style="margin-top:8px">
          复算：分母 <strong>${result.denominatorFromManifest}</strong>（凭证记录 ${result.voucherDenominator}，${result.denominatorMatches ? '一致' : '不一致'}）；
          分子重数 <strong>${result.numeratorRecounted}</strong>（凭证 ${result.voucherNumeratorCount ?? result.numeratorCount ?? '—'}，${result.numeratorMatches ? '一致' : '不一致'}）；
          复算占比 <strong>${pct(result.shareRecalculated, 2)}</strong>。
        </div>`;
      }
    }
    if (action === 'perf-prev') await selectPerfBead((state.perf.selected + state.perf.beads.length - 1) % state.perf.beads.length, 1);
    if (action === 'perf-next') await selectPerfBead((state.perf.selected + 1) % state.perf.beads.length, 1);
    if (action === 'perf-page') await selectPerfBead(state.perf.selected, Number(button.dataset.page));
  } catch (error) {
    toast(error.message, 'error');
  }
});

$$('.tabs button').forEach((button) => {
  button.addEventListener('click', () => showTab(button.dataset.tab));
});

$('#runVerifyBtn').addEventListener('click', runServerVerification);

async function init() {
  try {
    const health = await api('/api/health');
    const badge = $('#healthBadge');
    badge.textContent = health.ok ? '服务已连接' : '服务异常';
    badge.className = 'badge ok';
  } catch {
    const badge = $('#healthBadge');
    badge.textContent = 'API 未连接';
    badge.className = 'badge bad';
  }
  await loadDashboard();
}

init();
