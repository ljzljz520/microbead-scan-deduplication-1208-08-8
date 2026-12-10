// 换瓶检验台 · 大批量亮点回读模拟。
// 规模契约：80 个视场 × 每视场 50,000 个点 = 4,000,000 点。
// 每个分块在 worker 内用 TypedArray 生成/落盘式回读并按强度阈值扫描候选亮点，
// 命中的候选以“视场局部坐标”形状返回，直接喂给 geometry.clusterSpots。
import { mulberry32 } from '../domain.mjs';
import { rectContainsPoint } from './geometry.mjs';

export const READBACK_CONTRACT = Object.freeze({
  planId: 'BOTTLE-READBACK-80X50K',
  fovCount: 80,
  pointsPerFov: 50_000,
  totalPoints: 80 * 50_000,
  columns: 10,
  rows: 8,
  fovWidth: 320,
  fovHeight: 240,
  stepX: 160,
  stepY: 120,
  intensityThreshold: 18_000,
  workerCount: 4,
  protocolFovCount: 12
});

// 80 个视场按 10×8 半重叠栅格排布（相邻视场 50% 重叠），
// 覆盖瓶体坐标帧 [-160,1600] × [-120,960] 的外缘溢出带。
export function createPerfPlan(options = {}) {
  const c = { ...READBACK_CONTRACT, ...options };
  const fovs = [];
  for (let row = 0; row < c.rows; row += 1) {
    for (let col = 0; col < c.columns; col += 1) {
      const fovIndex = row * c.columns + col;
      fovs.push({
        fovId: `RB-FOV-${String(fovIndex + 1).padStart(3, '0')}`,
        fovIndex,
        x: -c.fovWidth / 2 + col * c.stepX,
        y: -c.fovHeight / 2 + row * c.stepY,
        width: c.fovWidth,
        height: c.fovHeight,
        role: 'readback-grid',
        passId: 'readback-pass-1'
      });
    }
  }

  // 12 个真实残留颗粒，排在每个方向都被 ≥2 个视场覆盖的内部 lattice 上；
  // 每个颗粒恰好落入 2×2 = 4 个半重叠视场，去重后应为 12 簇、密度 1.0。
  const xs = [240, 600, 960, 1320];
  const ys = [180, 420, 660];
  const particles = [];
  let pIndex = 0;
  for (const y of ys) {
    for (const x of xs) {
      pIndex += 1;
      particles.push({
        particleId: `RB-P-${String(pIndex).padStart(2, '0')}`,
        x,
        y,
        intensity: 42_000 + ((pIndex * 137) % 9_000),
        truth: 'residual-particle'
      });
    }
  }

  return {
    planId: c.planId,
    seed: 20261210,
    pointsPerFov: c.pointsPerFov,
    threshold: c.intensityThreshold,
    protocolFovCount: c.protocolFovCount,
    fovCount: c.fovCount,
    fovSize: { width: c.fovWidth, height: c.fovHeight },
    step: { x: c.stepX, y: c.stepY },
    frame: { x: -160, y: -120, width: 1760, height: 1080 },
    fovs,
    particles
  };
}

export function chunkFovIndexes(workerCount = READBACK_CONTRACT.workerCount, fovCount = READBACK_CONTRACT.fovCount) {
  const chunks = Array.from({ length: workerCount }, () => []);
  for (let i = 0; i < fovCount; i += 1) chunks[i % workerCount].push(i);
  return chunks;
}

// 确定性地枚举每个颗粒在各视场中的一次露面（含亚像素抖动），与 worker 分块无关。
export function particleAppearances(plan) {
  const appearances = [];
  for (const particle of plan.particles) {
    const particleNumber = Number(particle.particleId.split('-').pop());
    for (const fov of plan.fovs) {
      if (!rectContainsPoint(fov, particle.x, particle.y)) continue;
      const rng = mulberry32((plan.seed ^ (fov.fovIndex * 7919 + particleNumber * 104729)) >>> 0);
      const jitterX = (rng() - 0.5) * 6;
      const jitterY = (rng() - 0.5) * 6;
      const localX = Math.round((particle.x - fov.x + jitterX) * 100) / 100;
      const localY = Math.round((particle.y - fov.y + jitterY) * 100) / 100;
      appearances.push({
        spotId: `RB-SP-${particle.particleId}-${fov.fovId}`,
        particleId: particle.particleId,
        fovId: fov.fovId,
        fovIndex: fov.fovIndex,
        x: localX,
        y: localY,
        intensity: particle.intensity + Math.floor(rng() * 1200) - 600,
        quality: 0.92 + rng() * 0.07
      });
    }
  }
  return appearances;
}

// 在单个 worker 内执行一个分块：逐视场分配 TypedArray、生成 50k 回读点、
// 注入真实亮点行、全量强度扫描阈值，返回候选亮点与读取校验和。
export function processReadbackChunk(input) {
  const { plan, chunkIndex, fovIndexes } = input;
  const started = performance.now();
  const candidates = [];
  const perFov = [];
  let scannedPoints = 0;
  let checksum = 0;

  for (const fovIndex of fovIndexes) {
    const fov = plan.fovs[fovIndex];
    const fovStarted = performance.now();
    const rng = mulberry32((plan.seed + fovIndex * 2654435761) >>> 0);
    const n = plan.pointsPerFov;

    const intensities = new Uint16Array(n);
    const localX = new Uint16Array(n);
    const localY = new Uint16Array(n);
    for (let row = 0; row < n; row += 1) {
      intensities[row] = 300 + Math.floor(rng() * 5200);
      localX[row] = Math.floor(rng() * fov.width);
      localY[row] = Math.floor(rng() * fov.height);
    }

    const visible = particleAppearances(plan).filter((a) => a.fovIndex === fovIndex);
    const injectedAtRow = new Map();
    visible.forEach((appearance, order) => {
      const row = (fovIndex * 1009 + order * 7919 + 17) % n;
      intensities[row] = Math.min(65_535, Math.max(plan.threshold + 1000, appearance.intensity));
      localX[row] = Math.max(0, Math.min(fov.width - 1, Math.round(appearance.x)));
      localY[row] = Math.max(0, Math.min(fov.height - 1, Math.round(appearance.y)));
      injectedAtRow.set(row, appearance);
    });

    let brightCount = 0;
    for (let row = 0; row < n; row += 1) {
      const value = intensities[row];
      checksum += value;
      if (value >= plan.threshold) {
        brightCount += 1;
        const injected = injectedAtRow.get(row) ?? null;
        candidates.push({
          id: injected ? injected.spotId : `RB-SP-${fov.fovId}-ROW-${String(row).padStart(5, '0')}`,
          sourceSpotId: injected?.spotId ?? null,
          fovId: fov.fovId,
          fovIndex,
          x: localX[row],
          y: localY[row],
          intensity: value,
          quality: injected?.quality ?? 0.5,
          pointRow: row
        });
      }
    }
    scannedPoints += n;
    perFov.push({
      fovId: fov.fovId,
      fovIndex,
      rows: n,
      brightCount,
      injectedParticles: visible.length,
      elapsedMs: Math.round((performance.now() - fovStarted) * 1000) / 1000
    });
  }

  return {
    type: 'chunk-result',
    chunkIndex,
    fovCount: fovIndexes.length,
    scannedPoints,
    checksum: checksum % 1_000_000_007,
    candidateCount: candidates.length,
    candidates,
    perFov,
    elapsedMs: Math.round((performance.now() - started) * 1000) / 1000
  };
}
