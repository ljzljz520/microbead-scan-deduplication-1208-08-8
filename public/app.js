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
  perf: { loaded: false, beads: [], selected: 0, page: 1, view: null, benchmark: null, lastMs: null },
  bottles: {
    loaded: false,
    overview: null,
    archive: null,
    archiveVerify: null,
    pairDetail: null,
    certView: null,
    selectedCluster: null,
    perf: null,
    perfLoading: false,
    sealBusy: false
  }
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
            { tab: 'bottles', tag: '换瓶放行签', tagClass: 'green', title: '换瓶检验台 · 多视场去重放行签', desc: '16瓶盲测（12真换瓶+4原瓶冲洗）、校准±5%、旧记录误拦翻案、共用瓶码双单、按瓶批封存验签、400万点2秒签件', meta: '最坏密度差 0 · 误拦翻案 6 批 · 档案 19 签 SHA-256' },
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
  if (tab === 'bottles') await loadBottles();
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

// ================= 换瓶检验台 · 多视场去重放行签 =================

const BOTTLE_VERDICT_META = {
  release: { cls: 'b-v-release', text: '放行' },
  rewash: { cls: 'b-v-rewash', text: '退回重洗' },
  reinspect: { cls: 'b-v-reinspect', text: '待复检' }
};

function bVerdictBadge(status, label) {
  const meta = BOTTLE_VERDICT_META[status] ?? { cls: 'b-v-unknown', text: label ?? status };
  return `<span class="b-verdict ${meta.cls}">${esc(label ?? meta.text)}</span>`;
}

function bKindTag(kind) {
  if (kind === 'exchange') return '<span class="tag b-tag-ex">真换瓶</span>';
  if (kind === 'wash-control') return '<span class="tag b-tag-wash">原瓶冲洗</span>';
  if (kind === 'legacy-replay') return '<span class="tag gray">旧记录重演</span>';
  if (kind === 'performance-readback') return '<span class="tag blue">性能回读</span>';
  return `<span class="tag gray">${esc(kind ?? '—')}</span>`;
}

function bKpi(label, value, sub = '', tone = '') {
  return `<div class="b-kpi ${tone}"><div class="b-kpi-label">${esc(label)}</div>
    <div class="b-kpi-value">${value}</div>${sub ? `<div class="b-kpi-sub">${sub}</div>` : ''}</div>`;
}

// 与 src/bottle/certificate.mjs canonicalStringify 同算法，供浏览器侧重算 SHA-256。
function bottleCanonicalStringify(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(bottleCanonicalStringify).join(',')}]`;
  const keys = Object.keys(value).sort();
  return `{${keys.map((key) => `${JSON.stringify(key)}:${bottleCanonicalStringify(value[key])}`).join(',')}}`;
}

async function bottleVerifySeal(certificate) {
  if (!certificate?.seal?.payloadHash) return { ok: false, reason: 'missing-seal' };
  if (!globalThis.crypto?.subtle) return { ok: false, reason: 'webcrypto-unavailable' };
  const { seal, ...payload } = certificate;
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(bottleCanonicalStringify(payload)));
  const recomputed = [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, '0')).join('');
  return {
    ok: recomputed === seal.payloadHash,
    expectedPrefix: seal.payloadHash.slice(0, 16),
    recomputedPrefix: recomputed.slice(0, 16),
    reason: recomputed === seal.payloadHash ? null : 'hash-mismatch'
  };
}

function bottleDensityHtml(cert) {
  const density = cert.density;
  const domainMax = 3.2;
  const pos = (value) => Math.max(0, Math.min(100, (Number(value ?? 0) / domainMax) * 100));
  const low = pos(density.intervalLow);
  const high = pos(density.intervalHigh);
  return `
    <div class="b-density">
      <div class="b-density-track">
        <span class="b-zone b-zone-release" style="left:0;width:${pos(1)}%"></span>
        <span class="b-zone b-zone-band" style="left:${pos(1)}%;width:${pos(2) - pos(1)}%"></span>
        <span class="b-zone b-zone-rewash" style="left:${pos(2)}%;width:${100 - pos(2)}%"></span>
        <span class="b-threshold-line" style="left:${pos(1)}%"><em>放行 1.0</em></span>
        <span class="b-threshold-line" style="left:${pos(2)}%"><em>重洗 2.0</em></span>
        <span class="b-interval-bar" style="left:${low}%;width:${Math.max(1.4, high - low)}%"></span>
        <span class="b-point-mark" style="left:${pos(density.value)}%"></span>
      </div>
      <div class="b-density-values">
        <span>证据区间下界 <strong>${density.intervalLow}</strong></span>
        <span class="b-density-point">点估计 <strong>${density.value}</strong> ${esc(density.unit)}</span>
        <span>证据区间上界 <strong>${density.intervalHigh}</strong></span>
      </div>
    </div>`;
}

function bottleClusterMemberCount(cluster) {
  return cluster?.memberCount ?? cluster?.members?.length ?? 0;
}

function bottleMapSvg(view) {
  const certificate = view.certificate;
  const geometry = view.geometry ?? {};
  const fovs = geometry.fovs ?? geometry.multiScan?.fovs ?? geometry.scan?.fovs ?? [];
  const regions = geometry.regions ?? certificate.pendingRegions ?? [];
  const clusters = certificate.evidenceClusters ?? [];
  const selectedId = state.bottles.selectedCluster && clusters.some((c) => c.clusterId === state.bottles.selectedCluster)
    ? state.bottles.selectedCluster
    : clusters[0]?.clusterId;

  const W = 980;
  const H = 460;
  const PAD = 30;
  const rects = [];
  for (const fov of fovs) {
    if (fov.width && fov.height) rects.push({ x: fov.x ?? 0, y: fov.y ?? 0, w: fov.width, h: fov.height, kind: 'fov', id: fov.fovId });
  }
  for (const region of regions) {
    const bounds = region.bounds;
    if (bounds?.width && bounds?.height) {
      rects.push({ x: bounds.x, y: bounds.y, w: bounds.width, h: bounds.height, kind: 'region', id: region.regionId, name: region.name });
    }
  }
  const points = [];
  for (const cluster of clusters) {
    if (cluster.centroid) points.push(cluster.centroid);
    for (const member of cluster.members ?? []) points.push({ x: member.gx, y: member.gy });
  }
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const rect of rects) {
    minX = Math.min(minX, rect.x);
    minY = Math.min(minY, rect.y);
    maxX = Math.max(maxX, rect.x + rect.w);
    maxY = Math.max(maxY, rect.y + rect.h);
  }
  for (const point of points) {
    minX = Math.min(minX, point.x);
    minY = Math.min(minY, point.y);
    maxX = Math.max(maxX, point.x);
    maxY = Math.max(maxY, point.y);
  }
  if (!Number.isFinite(minX)) { minX = 0; minY = 0; maxX = 1200; maxY = 720; }
  if (maxX - minX < 1) maxX = minX + 200;
  if (maxY - minY < 1) maxY = minY + 200;
  const scale = Math.min((W - PAD * 2) / (maxX - minX), (H - PAD * 2) / (maxY - minY));
  const offsetX = PAD + ((W - PAD * 2) - (maxX - minX) * scale) / 2 - minX * scale;
  const offsetY = PAD + ((H - PAD * 2) - (maxY - minY) * scale) / 2 - minY * scale;
  const X = (x) => x * scale + offsetX;
  const Y = (y) => y * scale + offsetY;

  const rectSvg = rects.map((rect) => rect.kind === 'fov'
    ? `<rect x="${X(rect.x).toFixed(1)}" y="${Y(rect.y).toFixed(1)}" width="${(rect.w * scale).toFixed(1)}" height="${(rect.h * scale).toFixed(1)}" class="b-map-fov"><title>${esc(rect.id)}</title></rect>`
    : `<rect x="${X(rect.x).toFixed(1)}" y="${Y(rect.y).toFixed(1)}" width="${(rect.w * scale).toFixed(1)}" height="${(rect.h * scale).toFixed(1)}" class="b-map-region"/><text x="${(X(rect.x) + 6).toFixed(1)}" y="${(Y(rect.y) + 16).toFixed(1)}" class="b-map-region-label">${esc(rect.name ?? rect.id)}</text>`
  ).join('');

  const clusterSvg = clusters.map((cluster) => {
    const selected = cluster.clusterId === selectedId;
    const dotClass = cluster.confirmedByOverlap ? 'b-map-cluster-ok' : 'b-map-cluster-single';
    const memberDots = (cluster.members ?? []).map((member) =>
      `<circle cx="${X(member.gx).toFixed(1)}" cy="${Y(member.gy).toFixed(1)}" r="2.1" class="b-map-spot"/>`).join('');
    return `<g data-bottle-action="bottle-select-cluster" data-cluster="${esc(cluster.clusterId)}" class="b-map-cluster-g${selected ? ' selected' : ''}">
      ${memberDots}
      <circle cx="${X(cluster.centroid.x).toFixed(1)}" cy="${Y(cluster.centroid.y).toFixed(1)}" r="${selected ? 9 : 6.5}" class="${dotClass}${selected ? ' selected' : ''}"/>
      <title>${esc(`${cluster.clusterId} · ${cluster.appearanceCount}视场/${bottleClusterMemberCount(cluster)}条亮点 · 强度中位${cluster.medianIntensity}`)}</title>
    </g>`;
  }).join('');

  return `
    <svg viewBox="0 0 ${W} ${H}" class="b-map-svg" role="img" aria-label="视场覆盖与亮点聚类地图">
      <rect x="0" y="0" width="${W}" height="${H}" class="b-map-canvas"/>
      ${rectSvg}
      ${clusterSvg}
    </svg>
    <div class="b-map-legend">
      <span><i class="b-lg b-lg-fov"></i>扫描视场足迹</span>
      <span><i class="b-lg b-lg-region"></i>声明检验区域</span>
      <span><i class="b-lg b-lg-ok"></i>≥2视场互证簇</span>
      <span><i class="b-lg b-lg-single"></i>单视场簇</span>
      <span><i class="b-lg b-lg-spot"></i>原始亮点</span>
      <span class="muted">点击簇圆点可核对成员亮点</span>
    </div>`;
}

function bottleMembersHtml(cluster) {
  if (!cluster) return '<div class="empty">该签件没有证据簇</div>';
  const members = cluster.members ?? [];
  return `
    <div class="b-member-head">
      <strong>${esc(cluster.clusterId)}</strong>
      <span>质心 (${cluster.centroid.x}, ${cluster.centroid.y})</span>
      <span>${bottleClusterMemberCount(cluster)} 条原始亮点</span>
      <span>${cluster.appearanceCount} 个不同视场</span>
      <span>中位强度 ${cluster.medianIntensity} / 最大 ${cluster.maxIntensity}</span>
      <span class="tag ${cluster.confirmedByOverlap ? 'green' : 'orange'}">${cluster.confirmedByOverlap ? '多视场互证' : '仅单视场露面'}</span>
      ${cluster.repeatStackAppearance ? `<span class="tag orange">含 ${cluster.repeatStackAppearance} 个十倍堆叠视场</span>` : ''}
    </div>
    <div class="table-wrap b-member-table">
      <table>
        <thead><tr>
          <th>原始亮点 spotId</th><th>所在视场</th><th>扫描遍</th>
          <th class="num">局部 X</th><th class="num">局部 Y</th>
          <th class="num">瓶体全局 X</th><th class="num">瓶体全局 Y</th>
          <th class="num">强度</th><th class="num">质量</th><th class="num">回读行号</th>
        </tr></thead>
        <tbody>
          ${members.map((member) => `
            <tr>
              <td class="mono small">${esc(member.spotId)}</td>
              <td class="mono small">${esc(member.fovId)}</td>
              <td class="small">${esc(member.passId ?? '—')}</td>
              <td class="num">${member.x}</td>
              <td class="num">${member.y}</td>
              <td class="num">${member.gx}</td>
              <td class="num">${member.gy}</td>
              <td class="num"><strong>${member.intensity}</strong></td>
              <td class="num">${member.quality ?? '—'}</td>
              <td class="num">${member.pointRow ?? '—'}</td>
            </tr>`).join('')}
        </tbody>
      </table>
    </div>`;
}

function bottleCleaningHtml(cleaning) {
  if (!cleaning) return '';
  const metrics = [];
  if (cleaning.beforeDensity != null) metrics.push(`清洗前密度 ${cleaning.beforeDensity}`);
  if (cleaning.afterDensity != null) metrics.push(`清洗后密度 ${cleaning.afterDensity}`);
  if (cleaning.reductionPct != null) metrics.push(`下降 ${cleaning.reductionPct}%`);
  if (cleaning.beforeParticleCount != null) metrics.push(`清洗前颗粒 ${cleaning.beforeParticleCount}`);
  if (cleaning.afterParticleCount != null) metrics.push(`清洗后颗粒 ${cleaning.afterParticleCount}`);
  return `
    <div class="b-cleaning-card">
      <div class="b-cleaning-title">按瓶批对应封存清洗对照</div>
      <div class="mono small">${esc(cleaning.washId ?? '—')} · ${esc(cleaning.controlType ?? '')}</div>
      <div class="small muted">${esc(cleaning.cycle ?? '')} · 瓶码 ${esc(cleaning.bottleCode ?? '—')}</div>
      <div class="b-cleaning-metrics">${metrics.map((item) => `<span class="tag blue">${esc(item)}</span>`).join('')}</div>
    </div>`;
}

function bottleCertHtml(view) {
  const cert = view.certificate;
  if (!cert) return '<div class="empty">签件内容为空</div>';
  const clusters = cert.evidenceClusters ?? [];
  const selectedId = state.bottles.selectedCluster && clusters.some((c) => c.clusterId === state.bottles.selectedCluster)
    ? state.bottles.selectedCluster
    : clusters[0]?.clusterId;
  const selected = clusters.find((cluster) => cluster.clusterId === selectedId) ?? null;
  const ds = cert.dedupSummary ?? {};
  const pending = cert.pendingRegions ?? [];
  const ledger = cert.crossBatchLedger ?? null;

  return `
    <div class="b-cert">
      <div class="b-cert-head">
        <div>
          <div class="b-cert-id mono">${esc(cert.certificateId)}</div>
          <h3>${esc(cert.title ?? '换瓶检验放行签')}</h3>
          <div class="muted small">${esc(view.sourceLabel ?? '')} · 瓶批 <span class="mono">${esc(cert.batchId)}</span> · 瓶码 <span class="mono">${esc(cert.bottleCode ?? '—')}</span> · 签发 ${esc(cert.issuedAt)}</div>
        </div>
        <div class="b-cert-verdict-box">
          ${bVerdictBadge(cert.verdict?.status, cert.verdict?.label)}
          <div class="small muted">判定闸门：${esc(cert.verdict?.gate ?? '—')}</div>
        </div>
      </div>

      <div class="b-seal-row" id="bottle-seal-status"><span class="b-seal-pending">SHA-256 密签校验中…</span></div>

      <div class="b-cert-grid">
        <div class="b-map-card">${bottleMapSvg(view)}</div>
        <div class="b-cert-side">
          ${bottleDensityHtml(cert)}
          <div class="b-dedup-stats">
            <div class="b-stat"><div class="label">原始观测点</div><div class="value">${ds.rawSpotCount ?? 0}</div></div>
            <div class="b-stat"><div class="label">去重物理簇</div><div class="value">${ds.clusterCount ?? 0}</div></div>
            <div class="b-stat"><div class="label">互证簇</div><div class="value good">${ds.confirmedClusterCount ?? 0}</div></div>
            <div class="b-stat"><div class="label">最多露面</div><div class="value">${ds.maxAppearance ?? 0}</div></div>
            <div class="b-stat"><div class="label">重复观测</div><div class="value warn">${ds.duplicateObservationCount ?? 0}</div></div>
            <div class="b-stat"><div class="label">重复膨胀倍数</div><div class="value warn">${ds.repeatInflationFactor ?? '—'}×</div></div>
          </div>
          <div class="b-reasons">
            ${(cert.verdict?.reasons ?? []).map((reason) => `<div class="b-reason">· ${esc(reason)}</div>`).join('')}
            <div class="small muted">原始观测密度（不去重）= ${cert.density?.rawObservationDensity ?? '—'} ${esc(cert.density?.unit ?? '')}；协议标准视场 K=${cert.density?.protocolFovCount ?? '—'}，实际拍摄 ${cert.density?.shotFovCount ?? '—'} 视场。</div>
          </div>
          ${pending.length ? `
            <div class="b-pending-box">
              <div class="b-pending-title">待复检区域（无独立观测重叠）</div>
              ${pending.map((region) => `<div class="b-pending-item">
                <strong>${esc(region.name ?? region.regionId)}</strong> <span class="mono small">${esc(region.regionId)}</span>
                <div class="small">覆盖视场 ${region.coveringFovCount ?? (region.coveringFovIds ?? []).length} 个：${(region.coveringFovIds ?? []).map(esc).join('、') || '—'}</div>
                <div class="small muted">${esc(region.reason ?? '需补扫复检')}</div>
              </div>`).join('')}
            </div>` : '<div class="b-coverage-ok">✓ 声明区域均有 ≥2 个独立视场覆盖</div>'}
          ${bottleCleaningHtml(cert.cleaningComparison)}
          ${ledger ? `
            <div class="b-ledger-card">
              <div class="b-ledger-title">共用瓶码跨单账本 · ${esc(ledger.sharedBottleCode)}</div>
              <div class="small">早先签封批次 <span class="mono">${esc(ledger.priorBatchId)}</span> 已计残粒 <strong>${ledger.alreadyCountedParticleCount}</strong> 颗；本单真正新增 <strong class="b-ok-text">${ledger.newParticleCount}</strong> 颗。</div>
              <div class="small muted">${esc(ledger.rule ?? '')}</div>
            </div>` : ''}
          ${cert.timing ? `
            <div class="b-timing-card">
              <div class="b-ledger-title">签发耗时（随签封存）</div>
              <div class="small mono">worker墙钟 ${cert.timing.workerWallMs ?? '—'}ms · 聚类 ${cert.timing.clusterMs ?? '—'}ms · 分块 ${(cert.timing.chunkTimings ?? []).length}×20 FOV · 回读 ${(cert.timing.scannedPoints ?? 0).toLocaleString()} 点</div>
            </div>` : ''}
        </div>
      </div>

      <div class="b-evidence">
        <h4>原始亮点证据簇（${clusters.length} 簇${cert.review?.evidenceTruncated ? '，仅展示前 200 簇' : ''}）</h4>
        <div class="b-cluster-list">
          ${clusters.map((cluster) => `
            <button type="button" class="b-cluster-pill ${cluster.clusterId === selectedId ? 'active' : ''}"
              data-bottle-action="bottle-select-cluster" data-cluster="${esc(cluster.clusterId)}">
              <span class="mono">${esc(cluster.clusterId)}</span>
              <span class="small">${cluster.appearanceCount}视场 · ${bottleClusterMemberCount(cluster)}点</span>
              ${cluster.confirmedByOverlap ? '<i class="b-dot b-dot-ok"></i>' : '<i class="b-dot b-dot-single"></i>'}
            </button>`).join('')}
        </div>
        ${bottleMembersHtml(selected)}
      </div>
    </div>`;
}

async function refreshBottleSealStatus() {
  const node = $('#bottle-seal-status');
  const view = state.bottles.certView;
  if (!node || !view) return;
  node.innerHTML = '<span class="b-seal-pending">SHA-256 密签校验中…</span>';
  let result;
  try {
    result = await bottleVerifySeal(view.certificate);
  } catch (error) {
    result = { ok: false, reason: `verify-error: ${error.message}` };
  }
  const current = $('#bottle-seal-status');
  if (!current) return;
  if (result.ok) {
    current.innerHTML = `<span class="b-seal-ok">密签有效</span><span class="mono small">${esc(result.expectedPrefix)}…</span><span class="muted small">浏览器按 canonical JSON 重算 SHA-256 与封存哈希一致</span>`;
  } else {
    current.innerHTML = `<span class="b-seal-bad">密签校验失败（${esc(result.reason ?? 'unknown')}）</span><span class="mono small">期望 ${esc(result.expectedPrefix ?? '—')} / 实算 ${esc(result.recomputedPrefix ?? '—')}</span>`;
  }
}

function bottlePerfHtml() {
  const perf = state.bottles.perf;
  if (!perf) {
    return `<section class="panel b-perf-placeholder">
      <h3>四核回读签发台</h3>
      <p class="desc">点击右上角「四核回读 80×5万点并签发」：4 个 worker 各处理 20 个视场（每块 100 万点，TypedArray 全量强度扫描），主进程合并候选、跨视场聚类、密度判定并签发带 SHA-256 密签的复核件；SLA 为 2000ms。</p>
      <div class="b-contract-chips">
        <span class="tag blue">80 FOV</span><span class="tag blue">50,000 点/FOV</span><span class="tag blue">4,000,000 点</span>
        <span class="tag green">4 worker</span><span class="tag green">12 物理颗粒</span><span class="tag orange">SLA &lt; 2000ms</span>
      </div>
    </section>`;
  }
  const t = perf.timing;
  return `
    <section class="panel b-perf-panel">
      <div class="b-perf-head">
        <h3>四核回读签发结果</h3>
        ${bVerdictBadge(perf.certificate.verdict.status, perf.certificate.verdict.label)}
        <span class="b-sla ${t.meetsSla ? 'b-sla-ok' : 'b-sla-bad'}">总耗时 ${t.totalMs}ms / SLA ${t.slaMs}ms · ${t.meetsSla ? '达标' : '超时'}</span>
      </div>
      <div class="b-perf-stats">
        ${bKpi('总墙钟', `${t.totalMs}<small>ms</small>`, `worker 并行墙钟 ${t.workerWallMs}ms`, t.meetsSla ? 'good' : 'bad')}
        ${bKpi('回读点数', t.scannedPoints.toLocaleString(), `吞吐 ${t.throughputPointsPerSecond.toLocaleString()} 点/s`)}
        ${bKpi('聚类+签封', `${Math.round((t.clusterMs + t.certBuildSealMs) * 100) / 100}<small>ms</small>`, `聚类 ${t.clusterMs}ms · 签封 ${t.certBuildSealMs}ms`)}
        ${bKpi('去重结果', `${perf.certificate.dedupSummary.clusterCount} 簇`, `原始候选 ${perf.certificate.dedupSummary.rawSpotCount} 条 · 最多 ${perf.certificate.dedupSummary.maxAppearance} 遍`)}
      </div>
      <div class="table-wrap">
        <table class="b-chunk-table">
          <thead><tr><th>Worker 分块</th><th class="num">视场数</th><th class="num">扫描点数</th><th class="num">候选亮点</th><th class="num">块内耗时</th></tr></thead>
          <tbody>
            ${(t.chunkTimings ?? []).map((chunk) => `<tr>
              <td class="mono">chunk-${chunk.chunkIndex}</td><td class="num">${chunk.fovCount}</td>
              <td class="num">${chunk.scannedPoints.toLocaleString()}</td><td class="num">${chunk.candidateCount}</td>
              <td class="num">${chunk.elapsedMs}ms</td></tr>`).join('')}
          </tbody>
        </table>
      </div>
      <p class="small muted">签件 <span class="mono">${esc(perf.certificate.certificateId)}</span> 已按瓶批封存到档案（${esc(perf.archiveEntry?.batchId ?? perf.certificate.batchId)}）；下方签件复核台已载入该签，可查看 80 个视场足迹与 12 簇原始亮点。</p>
    </section>`;
}

function bottleBlindTableHtml(o) {
  return `
    <section class="panel">
      <div class="panel-head b-section-head">
        <h3>盲测语料 · 16 瓶次</h3>
        <div><span class="tag green">12 真换瓶</span> <span class="tag b-tag-wash">4 原瓶冲洗</span> <span class="tag orange">Δ门槛 &lt; 0.1 颗/视场</span></div>
      </div>
      <div class="table-wrap">
        <table class="b-table">
          <thead><tr>
            <th>瓶批 / 订单</th><th>瓶码</th><th>类型</th><th class="num">真实颗粒</th>
            <th class="num">单扫簇</th><th class="num">多扫去重</th><th class="num">密度区间<br>（颗/标准视场）</th>
            <th class="num">Δ/视场</th><th>判定</th><th>复核</th>
          </tr></thead>
          <tbody>
            ${o.blind.map((r) => `
              <tr class="${r.verdict === 'rewash' ? 'b-row-rewash' : ''}">
                <td class="mono small">${esc(r.batchId)}<div class="muted">${esc(r.orderId)}</div></td>
                <td class="mono small">${esc(r.bottleCode)}</td>
                <td>${bKindTag(r.kind)}</td>
                <td class="num">${r.truthParticleCount ?? '—'}</td>
                <td class="num">${r.singleClusters}</td>
                <td class="num"><strong>${r.multiClusters}</strong><div class="muted small">原始 ${r.rawSpotCount} 点 · 最多 ${r.maxAppearance} 遍${r.stress ? ` · 堆叠${r.stress.stressStackAppearance}` : ''}</div></td>
                <td class="num mono">${r.density.toFixed(3)}<div class="muted small">[${r.intervalLow} – ${r.intervalHigh}]</div></td>
                <td class="num ${r.absDeltaPerFov < 0.1 ? 'b-ok-text' : 'b-bad-text'}"><strong>${r.absDeltaPerFov.toFixed(4)}</strong></td>
                <td>${bVerdictBadge(r.verdict, r.verdictLabel)}</td>
                <td><button type="button" class="btn small" data-bottle-action="bottle-open-blind" data-batch="${esc(r.batchId)}">查看放行签</button></td>
              </tr>`).join('')}
          </tbody>
        </table>
      </div>
    </section>`;
}

function bottleCalibrationHtml(o) {
  const c = o.calibration;
  const ok = c.withinTolerance;
  return `
    <section class="panel b-cal-panel">
      <div class="panel-head b-section-head"><h3>校准瓶 · 独立加粒还原</h3>
        <span class="tag ${ok ? 'green' : 'red'}">${ok ? `误差 ${c.countErrorPct}% ≤ ±${c.tolerancePct}%` : '超差'}</span></div>
      <div class="b-cal-flow">
        <div class="b-cal-node"><div class="b-cal-num">${c.baselineClusterCount}</div><div class="label">基线簇</div></div>
        <div class="b-cal-arrow">→ 跨扫匹配 ${c.matchedBaselineClusters} 颗基线 →</div>
        <div class="b-cal-node"><div class="b-cal-num">${c.spikeClusterCount}</div><div class="label">加粒后簇</div></div>
        <div class="b-cal-arrow">=</div>
        <div class="b-cal-node b-cal-hot"><div class="b-cal-num">+${c.incrementCount}</div><div class="label">还原增量 / 标定 ${c.calibratedAdded}</div></div>
      </div>
      <div class="b-cal-meta small muted">${esc(c.calibrationId)} · 瓶码 ${esc(c.bottleCode)} · 增量密度 ${c.incrementDensity} vs 标定密度 ${c.calibratedDensity} 颗/标准视场（K=12）· 密度误差 ${c.densityErrorPct}%</div>
    </section>`;
}

function bottlePairHtml(o) {
  const p = o.pair;
  const ledger = p.ledger;
  return `
    <section class="panel b-pair-panel">
      <div class="panel-head b-section-head"><h3>共用瓶码双单 · ${esc(p.sharedBottleCode)}</h3>
        <span class="tag orange">观测窗口重叠 · 跨单核账</span></div>
      <div class="b-pair-orders">
        <div class="b-pair-order">
          <div class="b-pair-order-head"><span class="mono small">${esc(p.orderA.batchId)}</span>${bVerdictBadge(p.orderA.status, p.orderA.label)}</div>
          <div class="small">订单 ${esc(p.orderA.orderId)} · 密度 <strong>${p.orderA.density}</strong> · ${p.orderA.clusterCount} 簇 · 清洗对照 ${esc(p.orderA.cleaningComparison?.washId ?? '—')}</div>
          <button type="button" class="btn small" data-bottle-action="bottle-open-pair" data-order="orderA">打开 A 单签件与地图</button>
        </div>
        <div class="b-pair-order b-pair-order-b">
          <div class="b-pair-order-head"><span class="mono small">${esc(p.orderB.batchId)}</span>${bVerdictBadge(p.orderB.status, p.orderB.label)}</div>
          <div class="small">订单 ${esc(p.orderB.orderId)} · 密度 <strong>${p.orderB.density}</strong>（区间 ${p.orderB.interval.low}–${p.orderB.interval.high}）· ${p.orderB.clusterCount} 簇</div>
          <button type="button" class="btn small" data-bottle-action="bottle-open-pair" data-order="orderB">打开 B 单签件与地图</button>
        </div>
      </div>
      <div class="b-ledger-list">
        <div class="b-ledger-row"><strong>早先订单已计残粒：${ledger.alreadyCountedParticleCount} 颗</strong>
          <div class="b-chip-list">${ledger.alreadyCounted.map((item) => `<span class="b-chip" title="匹配 ${esc(item.baseClusterId)}↔${esc(item.incomingClusterId)}">${item.centroid ? `(${item.centroid.x},${item.centroid.y})` : ''} · ${item.appearanceCount}视场</span>`).join('')}</div>
        </div>
        <div class="b-ledger-row"><strong class="b-ok-text">新瓶真正新增：${ledger.newParticleCount} 颗</strong>
          <div class="b-chip-list">${ledger.newClusters.map((cluster) => `<span class="b-chip b-chip-new">${esc(cluster.clusterId)} (${cluster.centroid.x},${cluster.centroid.y}) · ${cluster.appearanceCount}视场 · 强度${cluster.medianIntensity}</span>`).join('')}</div>
        </div>
        <div class="b-ledger-row"><strong class="b-bad-text">无独立观测重叠、显式待复检：${p.orderB.pendingRegions.length} 区</strong>
          ${p.orderB.pendingRegions.map((region) => `<div class="b-pending-item">
            <strong>${esc(region.name)}</strong> <span class="mono small">${esc(region.regionId)}</span> · 仅 ${region.coveringFovCount} 个视场覆盖
            <div class="small muted">覆盖视场：${(region.coveringFovIds ?? []).map(esc).join('、')}</div></div>`).join('')}
        </div>
      </div>
    </section>`;
}

function bottleLegacyHtml(o) {
  return `
    <section class="panel">
      <div class="panel-head b-section-head"><h3>历史记录重演 · 找回 naive 重复计数造成的误拦</h3>
        <span class="tag orange">旧阈值 3.0 颗/视场 · 同一放行线 v1 重算</span></div>
      <div class="table-wrap">
        <table class="b-table">
          <thead><tr>
            <th>旧批次</th><th>瓶码</th><th>分组</th><th class="num">旧原始密度</th><th>旧结论</th>
            <th class="num">新去重簇</th><th class="num">新密度区间</th><th class="num">最多重复/膨胀</th><th>重演结论</th><th>误拦</th><th>签件</th>
          </tr></thead>
          <tbody>
            ${o.legacy.map((r) => `
              <tr class="${r.falseBlocked ? 'b-row-false-block' : ''}">
                <td class="mono small">${esc(r.legacyBatchId)}<div class="muted">${esc(r.recordedAt ?? '')}</div></td>
                <td class="mono small">${esc(r.bottleCode)}</td>
                <td>${r.group === 'false-blocked' ? '<span class="tag orange">误拦组</span>' : r.group === 'correct-block' ? '<span class="tag red">真脏拦截</span>' : '<span class="tag green">干净放行</span>'}</td>
                <td class="num">${r.legacyRawDensity}<div class="muted small">旧线阈值 ${r.threshold} 颗/视场</div></td>
                <td><span class="tag ${r.legacyDecision === 'blocked' ? 'red' : 'green'}">${r.legacyDecision === 'blocked' ? '拦截' : '放行'}</span></td>
                <td class="num"><strong>${r.newClusterCount}</strong></td>
                <td class="num mono">${r.newDensity.toFixed(3)}<div class="muted small">[${r.intervalLow}–${r.intervalHigh}]</div></td>
                <td class="num small">${r.maxAppearance} 遍 · ${r.inflationFactor}×${r.hasTenfold ? ' · 十倍堆叠' : ''}</td>
                <td>${bVerdictBadge(r.replayStatus, r.replayLabel)}</td>
                <td>${r.falseBlocked ? '<span class="b-false-block-badge">误拦翻案</span>' : '<span class="muted small">—</span>'}</td>
                <td><button type="button" class="btn small" data-bottle-action="bottle-open-legacy" data-batch="${esc(r.legacyBatchId)}">重演签</button></td>
              </tr>`).join('')}
          </tbody>
        </table>
      </div>
    </section>`;
}

function bottleArchiveHtml() {
  const entries = state.bottles.archive ?? [];
  const verifyMap = new Map((state.bottles.archiveVerify?.results ?? []).map((item) => [item.batchId, item]));
  const checks = state.bottles.archiveChecks ?? {};
  return `
    <section class="panel">
      <div class="panel-head b-section-head">
        <h3>瓶批封存档案 · 放行状态与密度区间（含清洗对照）</h3>
        <div>
          <button type="button" class="btn small" data-bottle-action="bottle-seal-canonical">重新封存18份规范签</button>
          <button type="button" class="btn small primary" data-bottle-action="bottle-verify-all">验封全部 (${entries.length})</button>
        </div>
      </div>
      ${state.bottles.archiveVerify ? `<div class="b-archive-summary ${state.bottles.archiveVerify.allOk ? 'b-ok-text' : 'b-bad-text'}">
        清单验封：${state.bottles.archiveVerify.okCount}/${state.bottles.archiveVerify.total} 份 SHA-256 全部${state.bottles.archiveVerify.allOk ? '有效' : '存在篡改/缺失'}
      </div>` : '<div class="muted small">档案目录：.tmp/bottle-archive/（按瓶批一个签件 JSON + archive-manifest.json）；可逐份验封。</div>'}
      <div class="table-wrap">
        <table class="b-table">
          <thead><tr>
            <th>瓶批</th><th>签件ID</th><th>判定</th><th class="num">密度区间</th><th>清洗对照</th><th>密签</th><th>封存时间</th><th>验封</th><th></th>
          </tr></thead>
          <tbody>
            ${entries.map((entry, index) => {
              const checked = checks[entry.batchId] ?? verifyMap.get(entry.batchId);
              const checkHtml = checked
                ? (checked.ok ? '<span class="b-seal-ok">有效</span>' : `<span class="b-seal-bad">${esc(checked.reason ?? '失败')}</span>`)
                : '<span class="muted small">未验</span>';
              return `
              <tr>
                <td class="mono small">${esc(entry.batchId)}</td>
                <td class="mono small">${esc(entry.certificateId ?? '—')}</td>
                <td>${bVerdictBadge(entry.verdict, entry.verdictLabel)}</td>
                <td class="num mono small">${entry.density ?? '—'}<div class="muted">[${entry.intervalLow ?? '—'}–${entry.intervalHigh ?? '—'}]</div></td>
                <td class="mono small">${esc(entry.washId ?? '—')}</td>
                <td class="mono small">${esc(String(entry.payloadHash ?? '').slice(0, 12))}…</td>
                <td class="small muted">${esc((entry.sealedAt ?? '').replace('T', ' ').slice(0, 19))}</td>
                <td id="b-arch-check-${index}">${checkHtml}</td>
                <td class="b-arch-actions">
                  <button type="button" class="btn small" data-bottle-action="bottle-open-archive" data-batch="${esc(entry.batchId)}">打开</button>
                  <button type="button" class="btn small ghost" data-bottle-action="bottle-verify-one" data-batch="${esc(entry.batchId)}" data-index="${index}">验封</button>
                </td>
              </tr>`;
            }).join('')}
          </tbody>
        </table>
      </div>
    </section>`;
}

function bottlePageHtml(o) {
  const k = o.kpis;
  const perf = state.bottles.perf?.timing;
  const archV = state.bottles.archiveVerify;
  const archCount = state.bottles.archive.length;
  return `
    <div class="bottle-page">
      <section class="panel b-hero">
        <div class="b-hero-text">
          <h2>换瓶检验台 · 多视场去重放行签</h2>
          <p class="desc">操作员扫描空瓶的多个重叠视场；系统把同一颗粒在重叠视场中的多次露面聚回一个物理实体，按「去重簇数 / 协议标准视场数」给出密度证据区间，自动判定 <strong>放行</strong> / <strong>退回重洗</strong> / <strong>待复检</strong>。复核员可随时点开任一签件，沿簇翻回全部原始亮点与所在视场。</p>
          <div class="b-policy-chips">
            <span class="tag green">放行 ≤ ${o.policy.releaseDensityMax} 颗/视场</span>
            <span class="tag red">重洗 ≥ ${o.policy.rewashDensityMin} 颗/视场</span>
            <span class="tag orange">匹配半径 ${o.policy.matchRadius} 坐标单位</span>
            <span class="tag blue">SLA ${o.policy.slaMs}ms · ${o.policy.workerCount} worker</span>
            <span class="tag gray">签封 SHA-256 · 按瓶批归档 · 挂清洗对照</span>
          </div>
        </div>
        <div class="b-hero-actions">
          <button type="button" class="btn primary" data-bottle-action="bottle-run-perf" id="bPerfBtn">四核回读 80×5万点 并签发</button>
          <button type="button" class="btn" data-bottle-action="bottle-seal-canonical">封存规范签件</button>
          <button type="button" class="btn ghost" data-bottle-action="bottle-verify-all">验封档案</button>
        </div>
      </section>

      <section class="b-kpi-grid">
        ${bKpi('盲测瓶次', `${k.blindRunCount}`, `真换瓶 ${k.exchangeCount} · 原瓶冲洗 ${k.washControlCount}`)}
        ${bKpi('最坏密度差', `<span class="b-ok-text">${k.worstAbsDeltaPerFov.toFixed(4)}</span>`, '门槛 < 0.1 颗/标准视场', 'good')}
        ${bKpi('自动判定分布', `${k.verdictCounts.release ?? 0} 放行 / ${k.verdictCounts.rewash ?? 0} 重洗`, '覆盖缺口与密度带 → 待复检')}
        ${bKpi('校准增量误差', `${k.calibrationIncrementErrorPct.toFixed(2)}%`, '标定 +40 颗 · 容差 ±5%', k.calibrationWithinTolerance ? 'good' : 'bad')}
        ${bKpi('历史误拦翻案', `${k.falseBlockedCount} 批`, 'OLD-20260918-01..06')}
        ${bKpi('共用瓶码双单', `${k.pairAlreadyCounted} + ${k.pairNewCount}`, `早先已计 ${k.pairAlreadyCounted} · 新增 ${k.pairNewCount} · 待复检区 ${k.pairPendingRegions}`, k.pairPendingRegions ? 'warn' : 'good')}
        ${bKpi('封存验封', archV ? `${archV.okCount}/${archV.total}` : `${archCount} 份`, archV ? (archV.allOk ? 'SHA-256 全部有效' : '存在失败') : '打开后可逐份验封', archV?.allOk || !archV ? 'good' : 'bad')}
        ${bKpi('四核签件耗时', perf ? `${perf.totalMs}ms` : '未运行', perf ? `400万点 · ${perf.meetsSla ? 'SLA 达标' : 'SLA 超时'}` : '80 FOV × 50,000 点 · 门槛 2000ms', perf && !perf.meetsSla ? 'bad' : 'good')}
      </section>

      ${bottlePerfHtml()}

      <section class="panel b-cert-panel" id="bottle-cert-panel">${bottleCertHtml(state.bottles.certView ?? { certificate: null })}</section>

      ${bottleBlindTableHtml(o)}

      <div class="b-two-col">
        ${bottleCalibrationHtml(o)}
        ${bottlePairHtml(o)}
      </div>

      ${bottleLegacyHtml(o)}

      ${bottleArchiveHtml()}
    </div>`;
}

function renderBottles() {
  const root = $('#view-bottles');
  const o = state.bottles.overview;
  if (!o) {
    root.innerHTML = '<div class="panel empty">瓶台数据加载中…</div>';
    return;
  }
  root.innerHTML = bottlePageHtml(o);
  refreshBottleSealStatus();
}

function renderBottleCertPanel() {
  const panel = $('#bottle-cert-panel');
  if (!panel) return;
  panel.innerHTML = bottleCertHtml(state.bottles.certView ?? { certificate: null });
  refreshBottleSealStatus();
}

async function loadBottles() {
  const root = $('#view-bottles');
  if (!state.bottles.loaded) {
    root.innerHTML = '<div class="panel empty"><span class="spinner"></span> 正在装配换瓶检验台、16 瓶盲测语料与封存档案…</div>';
    try {
      const [overview, archiveData, pairData] = await Promise.all([
        api('/api/bottles/overview'),
        api('/api/bottles/archive').catch(() => ({ entries: [] })),
        api('/api/bottles/pair').catch(() => null)
      ]);
      state.bottles.overview = overview;
      state.bottles.archive = archiveData.entries ?? [];
      state.bottles.pairDetail = pairData;
      state.bottles.loaded = true;
      renderBottles();
      openBottleCert('blind', 'BATCH-20261210-B003', { silent: true });
      try {
        state.bottles.archiveVerify = await api('/api/bottles/archive/verify-all', { method: 'POST', body: '{}' });
        if (state.bottles.loaded && state.tab === 'bottles') renderBottles();
      } catch {
        // 档案验封失败不阻塞页面。
      }
    } catch (error) {
      root.innerHTML = `<div class="panel empty">换瓶检验台加载失败：${esc(error.message)}</div>`;
    }
  } else {
    renderBottles();
  }
}

async function openBottleCert(kind, key, options = {}) {
  const panel = $('#bottle-cert-panel');
  if (panel) panel.innerHTML = '<div class="empty"><span class="spinner"></span> 正在调取放行签与原始亮点证据…</div>';
  try {
    let view;
    if (kind === 'blind') {
      const detail = await api(`/api/bottles/blind/${encodeURIComponent(key)}`);
      view = { certificate: detail.certificate, geometry: detail.geometry, sourceLabel: detail.title ?? `盲测瓶次 ${key}` };
    } else if (kind === 'legacy') {
      const detail = await api(`/api/bottles/legacy/${encodeURIComponent(key)}`);
      view = { certificate: detail.certificate, geometry: { fovs: detail.record.fovs }, sourceLabel: `历史重演 · ${key}` };
    } else if (kind === 'archive') {
      const detail = await api(`/api/bottles/archive/${encodeURIComponent(key)}`);
      view = { certificate: detail.certificate, geometry: null, sourceLabel: `封存档案签 · ${key}` };
    } else if (kind === 'pair') {
      const pairDetail = state.bottles.pairDetail;
      const order = key === 'orderB' ? 'orderB' : 'orderA';
      const certificate = pairDetail.certificates[order];
      const orderData = pairDetail.pair[order];
      view = {
        certificate,
        geometry: { fovs: orderData.scan.fovs, regions: orderData.regions ?? [] },
        sourceLabel: `共用瓶码双单 · ${pairDetail.result[order].batchId}`
      };
    } else if (kind === 'perf') {
      const perf = state.bottles.perf;
      view = { certificate: perf.certificate, geometry: { fovs: perf.plan.fovs }, sourceLabel: '四核回读性能签（80 FOV × 50,000 点）' };
    } else {
      throw new Error(`未知签件来源 ${kind}`);
    }
    state.bottles.certView = view;
    state.bottles.selectedCluster = null;
    renderBottleCertPanel();
    if (!options.silent && panel) panel.scrollIntoView({ behavior: 'smooth', block: 'start' });
  } catch (error) {
    if (panel) panel.innerHTML = `<div class="panel empty">签件调取失败：${esc(error.message)}</div>`;
    toast(error.message, 'error');
  }
}

async function runBottlePerfAction(button) {
  if (state.bottles.perfLoading) return;
  state.bottles.perfLoading = true;
  button.disabled = true;
  button.innerHTML = '<span class="spinner"></span> 4 worker 回读 400 万点…';
  try {
    const result = await api('/api/bottles/performance-sign', { method: 'POST', body: JSON.stringify({ seal: true }) });
    state.bottles.perf = result;
    toast(`四核签件生成：${result.timing.totalMs}ms（SLA 2000ms，${result.timing.meetsSla ? '达标' : '超时'}）`, result.timing.meetsSla ? 'success' : 'error');
    renderBottles();
    await openBottleCert('perf', null, { silent: true });
  } catch (error) {
    toast(`性能签发失败：${error.message}`, 'error');
    button.disabled = false;
    button.textContent = '四核回读 80×5万点 并签发';
  } finally {
    state.bottles.perfLoading = false;
  }
}

async function verifyBottleArchiveAllAction(button) {
  button.disabled = true;
  const original = button.innerHTML;
  button.innerHTML = '<span class="spinner"></span> 验封中';
  try {
    const result = await api('/api/bottles/archive/verify-all', { method: 'POST', body: '{}' });
    state.bottles.archiveVerify = result;
    toast(`档案验封 ${result.okCount}/${result.total}`, result.allOk ? 'success' : 'error');
    renderBottles();
  } catch (error) {
    toast(`验封失败：${error.message}`, 'error');
    button.disabled = false;
    button.innerHTML = original;
  }
}

async function sealBottleCanonicalAction(button) {
  button.disabled = true;
  const original = button.innerHTML;
  button.innerHTML = '<span class="spinner"></span> 封存中';
  try {
    const result = await api('/api/bottles/archive/seal-canonical', { method: 'POST', body: '{}' });
    const archiveData = await api('/api/bottles/archive');
    state.bottles.archive = archiveData.entries ?? [];
    state.bottles.archiveVerify = result.verification;
    toast(`已封存 ${result.sealedCount} 份规范签；档案验封 ${result.verification.okCount}/${result.verification.total}`, 'success');
    renderBottles();
  } catch (error) {
    toast(`封存失败：${error.message}`, 'error');
    button.disabled = false;
    button.innerHTML = original;
  }
}

async function verifyBottleOneAction(batchId, index, button) {
  const cell = document.getElementById(`b-arch-check-${index}`);
  if (cell) cell.innerHTML = '<span class="b-seal-pending">验封中…</span>';
  try {
    const result = await api(`/api/bottles/archive/${encodeURIComponent(batchId)}/verify`);
    state.bottles.archiveChecks = { ...(state.bottles.archiveChecks ?? {}), [batchId]: result };
    if (cell) {
      cell.innerHTML = result.ok
        ? '<span class="b-seal-ok">有效</span>'
        : `<span class="b-seal-bad">${esc(result.reason ?? '失败')}</span>`;
    }
    if (!result.ok) toast(`${batchId} 验封失败`, 'error');
  } catch (error) {
    if (cell) cell.innerHTML = `<span class="b-seal-bad">${esc(error.message)}</span>`;
    toast(error.message, 'error');
  } finally {
    if (button) button.disabled = false;
  }
}

document.addEventListener('click', async (event) => {
  const button = event.target.closest('[data-bottle-action]');
  if (!button) return;
  const action = button.dataset.bottleAction;
  try {
    if (action === 'bottle-open-blind') await openBottleCert('blind', button.dataset.batch);
    else if (action === 'bottle-open-legacy') await openBottleCert('legacy', button.dataset.batch);
    else if (action === 'bottle-open-archive') await openBottleCert('archive', button.dataset.batch);
    else if (action === 'bottle-open-pair') await openBottleCert('pair', button.dataset.order);
    else if (action === 'bottle-select-cluster') {
      state.bottles.selectedCluster = button.dataset.cluster;
      renderBottleCertPanel();
    } else if (action === 'bottle-run-perf') {
      await runBottlePerfAction(button);
    } else if (action === 'bottle-verify-all') {
      await verifyBottleArchiveAllAction(button);
    } else if (action === 'bottle-seal-canonical') {
      await sealBottleCanonicalAction(button);
    } else if (action === 'bottle-verify-one') {
      button.disabled = true;
      await verifyBottleOneAction(button.dataset.batch, Number(button.dataset.index), button);
    }
  } catch (error) {
    toast(error.message, 'error');
  }
});
