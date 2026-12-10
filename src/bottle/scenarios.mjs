import { clamp, mulberry32, round } from '../domain.mjs';
import { rectContainsPoint } from './geometry.mjs';

export const BOTTLE_FRAME = { width: 1200, height: 720 };
export const FOV_SIZE = { width: 300, height: 240 };
export const BLIND_PROTOCOL_FOV_COUNT = 12; // 4 列 × 3 行标准视场，恰好平铺瓶体

export function protocolTileFovs(prefix) {
  const fovs = [];
  for (let row = 0; row < 3; row += 1) {
    for (let col = 0; col < 4; col += 1) {
      fovs.push({
        fovId: `${prefix}-TILE-R${row + 1}C${col + 1}`,
        role: 'protocol-tile',
        passId: 'SINGLE-REFERENCE',
        index: row * 4 + col,
        x: col * FOV_SIZE.width,
        y: row * FOV_SIZE.height,
        width: FOV_SIZE.width,
        height: FOV_SIZE.height
      });
    }
  }
  return fovs;
}

// 半步长重叠网格：任意瓶体点至少被两个视场覆盖（边缘用半幅外撇对齐）。
export function halfOverlapGrid(prefix, options = {}) {
  const {
    frame = BOTTLE_FRAME,
    fw = FOV_SIZE.width,
    fh = FOV_SIZE.height,
    stepX = fw / 2,
    stepY = fh / 2,
    role = 'overlap-grid',
    passId = 'MULTI-OVERLAP'
  } = options;
  const cols = Math.round(frame.width / stepX) + 1;
  const rows = Math.round(frame.height / stepY) + 1;
  const fovs = [];
  for (let row = 0; row < rows; row += 1) {
    for (let col = 0; col < cols; col += 1) {
      fovs.push({
        fovId: `${prefix}-G${row + 1}${col + 1}`,
        role,
        passId,
        index: row * cols + col,
        x: Math.round(-fw / 2 + col * stepX),
        y: Math.round(-fh / 2 + row * stepY),
        width: fw,
        height: fh
      });
    }
  }
  return fovs;
}

function placeParticles(rng, count, zone, minGap) {
  const points = [];
  let guard = 0;
  while (points.length < count && guard < 50000) {
    guard += 1;
    const candidate = {
      x: Math.round(zone.x + rng() * zone.width),
      y: Math.round(zone.y + rng() * zone.height)
    };
    if (points.every((p) => Math.hypot(p.x - candidate.x, p.y - candidate.y) >= minGap)) {
      points.push(candidate);
    }
  }
  if (points.length < count) {
    // 确定性网格兜底，保证数量。
    const columns = Math.ceil(Math.sqrt(count * (zone.width / zone.height)));
    const rows = Math.ceil(count / columns);
    for (let i = 0; i < count; i += 1) {
      const col = i % columns;
      const row = Math.floor(i / columns);
      points.push({
        x: Math.round(zone.x + ((col + 0.5) / columns) * zone.width),
        y: Math.round(zone.y + ((row + 0.5) / rows) * zone.height)
      });
    }
  }
  return points.slice(0, count);
}

function emitSpots({ particles, fovs, rng, idPrefix, jitter = 4, intensitySpread = 26, qualityBase = 0.94 }) {
  const spots = [];
  const groups = [];
  let sequence = 0;
  particles.forEach((particle, particleIndex) => {
    const spotIds = [];
    for (const fov of fovs) {
      if (!rectContainsPoint(fov, particle.x, particle.y)) continue;
      const globalX = clamp(particle.x + (rng() - 0.5) * 2 * jitter, fov.x + 2, fov.x + fov.width - 2);
      const globalY = clamp(particle.y + (rng() - 0.5) * 2 * jitter, fov.y + 2, fov.y + fov.height - 2);
      sequence += 1;
      const spot = {
        id: `${idPrefix}-S${String(sequence).padStart(5, '0')}`,
        fovId: fov.fovId,
        passId: fov.passId ?? null,
        x: Math.round(globalX - fov.x),
        y: Math.round(globalY - fov.y),
        intensity: clamp(Math.round((particle.intensity ?? 520) + (rng() - 0.5) * 2 * intensitySpread), 120, 998),
        quality: round(qualityBase + rng() * (1 - qualityBase - 0.01), 3)
      };
      spots.push(spot);
      spotIds.push(spot.id);
    }
    groups.push({ particleIndex, particleId: particle.particleId ?? `P${particleIndex + 1}`, spotIds });
  });
  return { spots, groups };
}

function thinParticleToSingleFov(spots, groups, particleIndex) {
  const group = groups.find((item) => item.particleIndex === particleIndex);
  if (!group || group.spotIds.length <= 1) return spots;
  const keepId = group.spotIds[0];
  const drop = new Set(group.spotIds.slice(1));
  group.spotIds = [keepId];
  return spots.filter((spot) => !drop.has(spot.id));
}

const BLIND_SPECS = [
  { seq: 1, kind: 'exchange', orderId: 'EXCH-20261210-01', bottleCode: 'BOT-X-1101', particles: 4, seed: 1101 },
  { seq: 2, kind: 'exchange', orderId: 'EXCH-20261210-02', bottleCode: 'BOT-X-1102', particles: 7, seed: 1102 },
  { seq: 3, kind: 'exchange', orderId: 'EXCH-20261210-03', bottleCode: 'BOT-X-1103', particles: 10, seed: 1103, stress: true, unconfirmed: 1 },
  { seq: 4, kind: 'exchange', orderId: 'EXCH-20261210-04', bottleCode: 'BOT-X-1104', particles: 12, seed: 1104 },
  { seq: 5, kind: 'exchange', orderId: 'EXCH-20261210-05', bottleCode: 'BOT-X-1105', particles: 6, seed: 1105 },
  { seq: 6, kind: 'exchange', orderId: 'EXCH-20261210-06', bottleCode: 'BOT-X-1106', particles: 9, seed: 1106 },
  { seq: 7, kind: 'exchange', orderId: 'EXCH-20261210-07', bottleCode: 'BOT-X-1107', particles: 3, seed: 1107 },
  { seq: 8, kind: 'exchange', orderId: 'EXCH-20261210-08', bottleCode: 'BOT-X-1108', particles: 8, seed: 1108 },
  { seq: 9, kind: 'exchange', orderId: 'EXCH-20261210-09', bottleCode: 'BOT-X-1109', particles: 11, seed: 1109 },
  { seq: 10, kind: 'exchange', orderId: 'EXCH-20261210-10', bottleCode: 'BOT-X-1110', particles: 5, seed: 1110 },
  { seq: 11, kind: 'exchange', orderId: 'EXCH-20261210-11', bottleCode: 'BOT-X-1111', particles: 26, seed: 1111, heavy: true },
  { seq: 12, kind: 'exchange', orderId: 'EXCH-20261210-12', bottleCode: 'BOT-X-1112', particles: 33, seed: 1112, heavy: true },
  { seq: 13, kind: 'wash-control', orderId: 'WASH-CTRL-01', bottleCode: 'BOT-W-2201', particles: 2, seed: 2201, preWashParticles: 44 },
  { seq: 14, kind: 'wash-control', orderId: 'WASH-CTRL-02', bottleCode: 'BOT-W-2202', particles: 3, seed: 2202, preWashParticles: 52 },
  { seq: 15, kind: 'wash-control', orderId: 'WASH-CTRL-03', bottleCode: 'BOT-W-2203', particles: 5, seed: 2203, preWashParticles: 39 },
  { seq: 16, kind: 'wash-control', orderId: 'WASH-CTRL-04', bottleCode: 'BOT-W-2204', particles: 4, seed: 2204, preWashParticles: 58 }
];

function buildBlindRun(spec) {
  const batchId = `BATCH-20261210-B${String(spec.seq).padStart(3, '0')}`;
  const rng = mulberry32(spec.seed * 7919 + 17);
  const zone = { x: 70, y: 60, width: 1060, height: 600 };
  let particles = placeParticles(rng, spec.particles, zone, spec.heavy ? 40 : 46).map((point, index) => ({
    ...point,
    particleId: `${batchId}-P${String(index + 1).padStart(3, '0')}`,
    intensity: Math.round(220 + rng() * 720)
  }));

  let stressInfo = null;
  let stackFovs = [];
  if (spec.stress) {
    // 在瓶体中央构造 6 颗紧密但可分的热点颗粒，并叠加恰好 10 个重叠视场。
    const center = { x: 600, y: 360 };
    const ring = Array.from({ length: 6 }, (_, index) => {
      const angle = (Math.PI * 2 * index) / 6 + 0.2;
      return {
        x: Math.round(center.x + Math.cos(angle) * 36),
        y: Math.round(center.y + Math.sin(angle) * 36),
        particleId: `${batchId}-STRESS-${index + 1}`,
        intensity: 880 + index * 12
      };
    });
    particles = [...ring, ...particles.filter((p) => Math.hypot(p.x - center.x, p.y - center.y) > 120)]
      .slice(0, spec.particles);
    stackFovs = Array.from({ length: 10 }, (_, index) => {
      const offsetX = Math.round((rng() - 0.5) * 36);
      const offsetY = Math.round((rng() - 0.5) * 28);
      return {
        fovId: `${batchId}-STACK-${String(index + 1).padStart(2, '0')}`,
        role: 'repeat-stack',
        passId: 'TENFOLD-OVERLAP',
        index: 100 + index,
        x: center.x - FOV_SIZE.width / 2 + offsetX,
        y: center.y - FOV_SIZE.height / 2 + offsetY,
        width: FOV_SIZE.width,
        height: FOV_SIZE.height
      };
    });
    stressInfo = { center, stackFovCount: 10, stressParticleIds: ring.map((p) => p.particleId) };
  }

  const tileFovs = protocolTileFovs(batchId);
  const single = emitSpots({ particles, fovs: tileFovs, rng: mulberry32(spec.seed + 1), idPrefix: `${batchId}-SINGLE`, jitter: 3 });
  const gridFovs = halfOverlapGrid(batchId);
  const multiFovs = [...gridFovs, ...stackFovs];
  const multi = emitSpots({ particles, fovs: multiFovs, rng: mulberry32(spec.seed + 2), idPrefix: `${batchId}-MULTI`, jitter: 4 });
  let multiSpots = multi.spots;
  if (spec.unconfirmed) {
    const thinIndex = spec.stress ? particles.length - 1 : 0;
    multiSpots = thinParticleToSingleFov(multiSpots, multi.groups, thinIndex);
  }

  const regions = tileFovs.map((fov) => ({
    regionId: `${batchId}-REG-${fov.fovId.replace(`${batchId}-TILE-`, '')}`,
    name: `标准视场 ${fov.fovId.replace(`${batchId}-TILE-`, '')}`,
    bounds: { x: fov.x, y: fov.y, width: fov.width, height: fov.height }
  }));

  const afterDensity = round(spec.particles / BLIND_PROTOCOL_FOV_COUNT, 4);
  const cleaningComparison = spec.kind === 'wash-control'
    ? {
      controlType: 'original-bottle-wash',
      washId: `WASH-CTRL-${String(spec.seq - 12).padStart(2, '0')}`,
      bottleCode: spec.bottleCode,
      cycle: '原瓶复洗 · 清洗线 2 号机',
      beforeParticleCount: spec.preWashParticles,
      afterParticleCount: spec.particles,
      beforeDensity: round(spec.preWashParticles / BLIND_PROTOCOL_FOV_COUNT, 4),
      afterDensity,
      reductionPct: round((1 - spec.particles / spec.preWashParticles) * 100, 2)
    }
    : {
      controlType: 'exchange-batch-cleaning',
      washId: `WASH-EX-${String(spec.seq).padStart(3, '0')}`,
      bottleCode: spec.bottleCode,
      cycle: '换瓶上线前清洗 · 清洗线 3 号机',
      beforeDensity: round((spec.heavy ? 4.2 + rng() * 1.2 : 1.4 + rng() * 2.2), 4),
      afterDensity,
      reductionPct: null
    };

  return {
    batchId,
    orderId: spec.orderId,
    bottleCode: spec.bottleCode,
    kind: spec.kind,
    title: spec.kind === 'wash-control'
      ? `原瓶冲洗盲测 ${spec.seq - 12}/4 · ${spec.bottleCode}`
      : `真换瓶盲测 ${String(spec.seq).padStart(2, '0')}/12 · ${spec.bottleCode}`,
    protocolFovCount: BLIND_PROTOCOL_FOV_COUNT,
    frame: BOTTLE_FRAME,
    regions,
    truth: { particleCount: particles.length, particles, stress: stressInfo },
    singleScan: {
      scanId: `${batchId}-SINGLE-SCAN`,
      label: '单扫参照（12 标准视场平铺，每颗粒一次）',
      fovs: tileFovs,
      spots: single.spots
    },
    multiScan: {
      scanId: `${batchId}-MULTI-SCAN`,
      label: '多视场重叠扫描（半步长网格 + 重叠加拍）',
      fovs: multiFovs,
      spots: multiSpots
    },
    cleaningComparison
  };
}

export function createBlindRuns() {
  return BLIND_SPECS.map(buildBlindRun);
}

// 校准瓶：基线 5 颗标定痕，换入校准瓶后真正独立加入 40 颗颗粒。
export function createCalibrationBottle() {
  const rng = mulberry32(77001);
  const protocolFovCount = BLIND_PROTOCOL_FOV_COUNT;
  const baselineParticles = Array.from({ length: 5 }, (_, index) => ({
    particleId: `CAL-BASE-${index + 1}`,
    x: 180 + index * 220,
    y: 120 + (index % 2) * 420,
    intensity: 640 + index * 20
  }));
  const addedZone = { x: 60, y: 50, width: 1080, height: 620 };
  const added = placeParticles(rng, 40, addedZone, 64).map((point, index) => ({
    ...point,
    particleId: `CAL-ADDED-${String(index + 1).padStart(2, '0')}`,
    intensity: 500 + Math.round(rng() * 460)
  }));
  const fovs = halfOverlapGrid('CAL', { passId: 'CAL-OVERLAP' });
  const baseline = emitSpots({ particles: baselineParticles, fovs, rng: mulberry32(77002), idPrefix: 'CAL-BASE', jitter: 3 });
  const spike = emitSpots({
    particles: [...baselineParticles, ...added],
    fovs,
    rng: mulberry32(77003),
    idPrefix: 'CAL-SPIKE',
    jitter: 4
  });
  return {
    calibrationId: 'CALIBRATION-SPIKE-40',
    title: '校准瓶加粒验证 · 真加 40 颗独立颗粒',
    bottleCode: 'BOT-CAL-0001',
    protocolFovCount,
    calibratedAdded: 40,
    baselineParticleIds: baselineParticles.map((p) => p.particleId),
    addedParticleIds: added.map((p) => p.particleId),
    baselineScan: { scanId: 'CAL-BASELINE', label: '校准瓶基线扫描', fovs, spots: baseline.spots },
    spikeScan: { scanId: 'CAL-SPIKE', label: '加入 40 颗独立颗粒后的扫描', fovs: fovs.map((fov) => ({ ...fov })), spots: spike.spots }
  };
}

const LEGACY_SPECS = [
  { id: 'OLD-20260918-01', bottleCode: 'OLD-BC-0101', group: 'false-blocked', particles: 7, seed: 901, tenfold: false, dense: true },
  { id: 'OLD-20260918-02', bottleCode: 'OLD-BC-0102', group: 'false-blocked', particles: 6, seed: 902, tenfold: false, dense: true },
  { id: 'OLD-20260918-03', bottleCode: 'OLD-BC-0103', group: 'false-blocked', particles: 8, seed: 903, tenfold: true, dense: true },
  { id: 'OLD-20260918-04', bottleCode: 'OLD-BC-0104', group: 'false-blocked', particles: 9, seed: 904, tenfold: false, dense: true },
  { id: 'OLD-20260918-05', bottleCode: 'OLD-BC-0105', group: 'false-blocked', particles: 7, seed: 905, tenfold: false, dense: true },
  { id: 'OLD-20260918-06', bottleCode: 'OLD-BC-0106', group: 'false-blocked', particles: 8, seed: 906, tenfold: false, dense: true },
  { id: 'OLD-20260918-07', bottleCode: 'OLD-BC-0107', group: 'correct-block', particles: 26, seed: 907, tenfold: true },
  { id: 'OLD-20260918-08', bottleCode: 'OLD-BC-0108', group: 'correct-block', particles: 30, seed: 908, tenfold: false },
  { id: 'OLD-20260918-09', bottleCode: 'OLD-BC-0109', group: 'clean-released', particles: 3, seed: 909, tenfold: false, lightRepeat: true },
  { id: 'OLD-20260918-10', bottleCode: 'OLD-BC-0110', group: 'clean-released', particles: 4, seed: 910, tenfold: false, lightRepeat: true }
];

const LEGACY_PROTOCOL_FOV_COUNT = 10;
const LEGACY_BLOCK_THRESHOLD = 3.0;

export function createLegacyRecords() {
  return LEGACY_SPECS.map((spec) => {
    const rng = mulberry32(spec.seed * 131 + 5);
    const particles = placeParticles(rng, spec.particles, { x: 80, y: 70, width: 1040, height: 580 }, 48)
      .map((point, index) => ({ ...point, particleId: `${spec.id}-P${index + 1}`, intensity: 300 + rng() * 650 }));
    let fovs = spec.dense
      ? halfOverlapGrid(spec.id, { stepX: 100, stepY: 80, passId: 'LEGACY-DENSE-OVERLAP' })
      : halfOverlapGrid(spec.id, { passId: 'LEGACY-OVERLAP' });
    if (spec.lightRepeat) {
      // 旧记录里的干净瓶：只用 12 个标准平铺视场，每颗粒基本露面一次。
      fovs = protocolTileFovs(spec.id);
    }
    let spots = emitSpots({ particles, fovs, rng: mulberry32(spec.seed + 99), idPrefix: spec.id, jitter: 4 }).spots;
    if (spec.tenfold) {
      // 给第一颗颗粒额外叠加 10 个专门重叠视场，制造“同一颗粒露面 10 次”的旧记录。
      const target = particles[0];
      const stackFovs = Array.from({ length: 10 }, (_, index) => ({
        fovId: `${spec.id}-TEN-${String(index + 1).padStart(2, '0')}`,
        role: 'repeat-stack',
        passId: 'LEGACY-TENFOLD',
        x: Math.round(target.x - FOV_SIZE.width / 2 + (rng() - 0.5) * 30),
        y: Math.round(target.y - FOV_SIZE.height / 2 + (rng() - 0.5) * 24),
        width: FOV_SIZE.width,
        height: FOV_SIZE.height
      }));
      fovs = [...fovs, ...stackFovs];
      spots = [
        ...spots,
        ...emitSpots({ particles: [target], fovs: stackFovs, rng: mulberry32(spec.seed + 777), idPrefix: `${spec.id}-TEN`, jitter: 3 }).spots
      ];
    }
    const legacyRawDensity = round(spots.length / LEGACY_PROTOCOL_FOV_COUNT, 3);
    const legacyDecision = legacyRawDensity > LEGACY_BLOCK_THRESHOLD ? 'blocked' : 'released';
    return {
      legacyBatchId: spec.id,
      bottleCode: spec.bottleCode,
      recordedAt: `2026-09-18T${String(8 + (spec.seed % 9)).padStart(2, '0')}:1${spec.seed % 9}:00Z`,
      sourceSystem: '旧版换瓶检验台 v2（按亮点观测点直接计数）',
      protocolFovCount: LEGACY_PROTOCOL_FOV_COUNT,
      legacyBlockThreshold: LEGACY_BLOCK_THRESHOLD,
      group: spec.group,
      expectedTruthCount: spec.particles,
      hasTenfold: Boolean(spec.tenfold),
      fovs,
      spots,
      legacyRawSpotCount: spots.length,
      legacyRawDensity,
      legacyDecision,
      legacyReason: legacyDecision === 'blocked'
        ? `旧规则：亮点 ${spots.length} / 标准视场 ${LEGACY_PROTOCOL_FOV_COUNT} = ${legacyRawDensity} > ${LEGACY_BLOCK_THRESHOLD}，打回重洗`
        : `旧规则：亮点 ${spots.length} / 标准视场 ${LEGACY_PROTOCOL_FOV_COUNT} = ${legacyRawDensity} ≤ ${LEGACY_BLOCK_THRESHOLD}，放行`
    };
  });
}

const SHARED_CODE = 'BC-SHARED-0917';
const OVERLAP_WINDOW = { x: 240, y: 220, width: 720, height: 360 };
const GAP_REGION = {
  regionId: 'REGION-SW-GAP',
  name: '西南角 · 无独立观测重叠区',
  bounds: { x: 0, y: 600, width: 300, height: 240 }
};

function windowGridFovs(prefix) {
  const xs = [240, 450, 660];
  const ys = [220, 400];
  const fovs = [];
  ys.forEach((y, row) => xs.forEach((x, col) => {
    fovs.push({
      fovId: `${prefix}-WIN-R${row + 1}C${col + 1}`,
      role: 'overlap-window',
      passId: `${prefix}-WINDOW`,
      index: row * 3 + col,
      x, y, width: FOV_SIZE.width, height: FOV_SIZE.height
    });
  }));
  return fovs;
}

export function createSharedCodePair() {
  const rng = mulberry32(31337);
  const oldParticles = [
    { particleId: 'PAIR-OLD-1', x: 330, y: 300, intensity: 486 },
    { particleId: 'PAIR-OLD-2', x: 470, y: 330, intensity: 612 },
    { particleId: 'PAIR-OLD-3', x: 560, y: 470, intensity: 742 },
    { particleId: 'PAIR-OLD-4', x: 700, y: 300, intensity: 528 },
    { particleId: 'PAIR-OLD-5', x: 820, y: 450, intensity: 815 },
    { particleId: 'PAIR-OLD-6', x: 880, y: 330, intensity: 668 }
  ];
  const newParticle = { particleId: 'PAIR-NEW-ONE', x: 620, y: 380, intensity: 902 };
  // 与旧颗粒保持足够间距，避免跨单误并。
  if (oldParticles.some((p) => Math.hypot(p.x - newParticle.x, p.y - newParticle.y) < 70)) {
    newParticle.x = 610; newParticle.y = 520;
  }

  const aFovs = windowGridFovs('PAIR-A');
  const aExtra = {
    fovId: 'PAIR-A-RESHOOT-1', role: 'overlap-window', passId: 'PAIR-A-WINDOW', index: 6,
    x: 420, y: 300, width: FOV_SIZE.width, height: FOV_SIZE.height
  };
  const aScan = {
    scanId: 'PAIR-A-SCAN',
    label: '早先换瓶单 A 的观察窗重叠扫描（已封存）',
    fovs: [...aFovs, aExtra],
    spots: emitSpots({ particles: oldParticles, fovs: [...aFovs, aExtra], rng: mulberry32(31338), idPrefix: 'PAIR-A', jitter: 4 }).spots
  };

  const bWindowFovs = windowGridFovs('PAIR-B');
  const bReshoot = {
    fovId: 'PAIR-B-RESHOOT-1', role: 'overlap-window', passId: 'PAIR-B-WINDOW', index: 6,
    x: 500, y: 360, width: FOV_SIZE.width, height: FOV_SIZE.height
  };
  const gapFov = {
    fovId: 'PAIR-B-GAP-SW', role: 'single-coverage-gap', passId: 'PAIR-B-GAP', index: 7,
    x: GAP_REGION.bounds.x, y: GAP_REGION.bounds.y, width: GAP_REGION.bounds.width, height: GAP_REGION.bounds.height
  };
  const bFovs = [...bWindowFovs, bReshoot, gapFov];
  const bScan = {
    scanId: 'PAIR-B-SCAN',
    label: '当前换瓶单 B：共用瓶码同帧注册，观察窗含早先残粒与新增 1 颗',
    fovs: bFovs,
    spots: emitSpots({
      particles: [...oldParticles, newParticle],
      fovs: bFovs,
      rng: mulberry32(31339),
      idPrefix: 'PAIR-B',
      jitter: 4
    }).spots
  };

  const windowRegions = [
    { regionId: 'REGION-WIN-NW', name: '观察窗西北重叠区', bounds: { x: 430, y: 300, width: 130, height: 120 } },
    { regionId: 'REGION-WIN-NE', name: '观察窗东北重叠区', bounds: { x: 640, y: 290, width: 130, height: 120 } },
    { regionId: 'REGION-WIN-SW', name: '观察窗西南重叠区', bounds: { x: 430, y: 390, width: 130, height: 120 } },
    { regionId: 'REGION-WIN-SE', name: '观察窗东南重叠区', bounds: { x: 640, y: 390, width: 130, height: 120 } },
    GAP_REGION
  ];

  return {
    sharedBottleCode: SHARED_CODE,
    overlapWindow: OVERLAP_WINDOW,
    overlapParticles: oldParticles,
    newParticle,
    orderA: {
      batchId: 'BATCH-20261210-PAIR-A01',
      orderId: 'EXCH-ORDER-PAIR-A',
      bottleCode: SHARED_CODE,
      title: '共用瓶码双单 · 早先单 A（已签封）',
      kind: 'shared-code-pair-a',
      protocolFovCount: 8,
      regions: windowRegions.slice(0, 4),
      scan: aScan,
      cleaningComparison: {
        controlType: 'shared-code-wash-control',
        washId: 'WASH-SHARED-0917',
        bottleCode: SHARED_CODE,
        cycle: '共用瓶码追溯 · 清洗对照单',
        beforeDensity: 2.4,
        afterDensity: round(oldParticles.length / 8, 4),
        reductionPct: round((1 - oldParticles.length / 8 / 2.4) * 100, 2)
      }
    },
    orderB: {
      batchId: 'BATCH-20261210-PAIR-B02',
      orderId: 'EXCH-ORDER-PAIR-B',
      bottleCode: SHARED_CODE,
      title: '共用瓶码双单 · 当前单 B（含新增 1 颗 + 待复检区）',
      kind: 'shared-code-pair-b',
      protocolFovCount: 8,
      regions: windowRegions,
      scan: bScan,
      cleaningComparison: {
        controlType: 'shared-code-wash-control',
        washId: 'WASH-SHARED-0917',
        bottleCode: SHARED_CODE,
        cycle: '共用瓶码追溯 · 清洗对照单',
        beforeDensity: 2.4,
        afterDensity: round(7 / 8, 4),
        reductionPct: round((1 - 7 / 8 / 2.4) * 100, 2)
      }
    }
  };
}

export function createCleaningLedger(blindRuns) {
  return blindRuns.map((run) => ({
    batchId: run.batchId,
    orderId: run.orderId,
    bottleCode: run.bottleCode,
    washId: run.cleaningComparison.washId,
    controlType: run.cleaningComparison.controlType,
    cycle: run.cleaningComparison.cycle,
    recordedAt: '2026-12-10T08:40:00Z'
  }));
}

export function createBottleWorld() {
  const blindRuns = createBlindRuns();
  return {
    generatedAt: '2026-12-10T09:30:00Z',
    blindRuns,
    cleaningLedger: createCleaningLedger(blindRuns),
    calibration: createCalibrationBottle(),
    legacyRecords: createLegacyRecords(),
    pair: createSharedCodePair()
  };
}
