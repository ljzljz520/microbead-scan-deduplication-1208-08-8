// 换瓶检验台：视场几何、覆盖关系与去重聚类内核。
// 坐标约定：视场 spots 的 x/y 为视场局部坐标（与 fov.width/height 同单位），
// 归并前统一换算到瓶码注册的瓶体坐标帧。

export const DEFAULT_MATCH_RADIUS = 16;

export function fovById(fovs) {
  return new Map((fovs ?? []).map((fov) => [fov.fovId, fov]));
}

export function spotGlobal(spot, fov) {
  return {
    x: (fov?.x ?? 0) + Number(spot.x ?? 0),
    y: (fov?.y ?? 0) + Number(spot.y ?? 0)
  };
}

export function rectContainsPoint(rect, x, y, eps = 0.5) {
  return x >= rect.x - eps && x <= rect.x + rect.width + eps &&
    y >= rect.y - eps && y <= rect.y + rect.height + eps;
}

// 轴对齐矩形并集面积（坐标压缩精确计算），单位为坐标平方。
export function unionArea(fovs) {
  const rects = (fovs ?? []).filter((fov) => fov.width > 0 && fov.height > 0);
  if (!rects.length) return 0;
  const xs = [...new Set(rects.flatMap((r) => [r.x, r.x + r.width]))].sort((a, b) => a - b);
  const ys = [...new Set(rects.flatMap((r) => [r.y, r.y + r.height]))].sort((a, b) => a - b);
  let area = 0;
  for (let i = 0; i < xs.length - 1; i += 1) {
    for (let j = 0; j < ys.length - 1; j += 1) {
      const cx = (xs[i] + xs[i + 1]) / 2;
      const cy = (ys[j] + ys[j + 1]) / 2;
      if (rects.some((r) => rectContainsPoint(r, cx, cy, 0))) {
        area += (xs[i + 1] - xs[i]) * (ys[j + 1] - ys[j]);
      }
    }
  }
  return area;
}

export function fovArea(fov) {
  return (fov.width ?? 0) * (fov.height ?? 0);
}

export function coverageFovEquivalents(fovs) {
  const areas = (fovs ?? []).map(fovArea).filter((area) => area > 0);
  if (!areas.length) return 0;
  const meanArea = areas.reduce((a, b) => a + b, 0) / areas.length;
  return unionArea(fovs) / meanArea;
}

// 按检验计划声明的区域评估独立观测重叠：
// 一个区域至少被两个不同视场的中心/范围覆盖，才算“有独立观测重叠”。
export function evaluateRegions(regions, fovs) {
  return (regions ?? []).map((region) => {
    const center = {
      x: region.bounds.x + region.bounds.width / 2,
      y: region.bounds.y + region.bounds.height / 2
    };
    const covering = (fovs ?? []).filter((fov) => rectContainsPoint(fov, center.x, center.y));
    const coveringFovIds = covering.map((fov) => fov.fovId);
    const independent = new Set(coveringFovIds).size >= 2;
    return {
      regionId: region.regionId,
      name: region.name ?? region.regionId,
      bounds: region.bounds,
      required: region.required !== false,
      coveringFovIds,
      coveringFovCount: coveringFovIds.length,
      hasIndependentOverlap: independent
    };
  });
}

// 细网格覆盖统计，并把“仅单视场覆盖”的连通块归并为待复检区域。
export function gridCoverage(fovs, survey, options = {}) {
  const cell = options.cellSize ?? 40;
  const minCells = options.minComponentCells ?? 3;
  const rects = fovs ?? [];
  const x0 = survey?.x ?? 0;
  const y0 = survey?.y ?? 0;
  const width = survey?.width ?? Math.max(...rects.map((r) => r.x + r.width), 0);
  const height = survey?.height ?? Math.max(...rects.map((r) => r.y + r.height), 0);
  const cols = Math.max(1, Math.ceil(width / cell));
  const rows = Math.max(1, Math.ceil(height / cell));
  const cover = new Uint16Array(cols * rows);
  const fovMask = Array.from({ length: cols * rows }, () => []);
  for (let row = 0; row < rows; row += 1) {
    for (let col = 0; col < cols; col += 1) {
      const cx = x0 + (col + 0.5) * cell;
      const cy = y0 + (row + 0.5) * cell;
      const idx = row * cols + col;
      for (const fov of rects) {
        if (rectContainsPoint(fov, cx, cy)) {
          cover[idx] += 1;
          fovMask[idx].push(fov.fovId);
        }
      }
    }
  }
  const bad = new Uint8Array(cols * rows);
  for (let i = 0; i < cover.length; i += 1) if (cover[i] < 2) bad[i] = 1;

  const visited = new Uint8Array(cols * rows);
  const components = [];
  for (let start = 0; start < bad.length; start += 1) {
    if (!bad[start] || visited[start]) continue;
    const stack = [start];
    const cells = [];
    const fovSet = new Set();
    let minCol = cols; let maxCol = -1; let minRow = rows; let maxRow = -1;
    while (stack.length) {
      const idx = stack.pop();
      if (visited[idx] || !bad[idx]) continue;
      visited[idx] = 1;
      cells.push(idx);
      const col = idx % cols;
      const row = Math.floor(idx / cols);
      minCol = Math.min(minCol, col); maxCol = Math.max(maxCol, col);
      minRow = Math.min(minRow, row); maxRow = Math.max(maxRow, row);
      fovMask[idx].forEach((id) => fovSet.add(id));
      const neighbors = [
        col > 0 ? idx - 1 : -1,
        col < cols - 1 ? idx + 1 : -1,
        row > 0 ? idx - cols : -1,
        row < rows - 1 ? idx + cols : -1
      ];
      for (const next of neighbors) {
        if (next >= 0 && bad[next] && !visited[next]) stack.push(next);
      }
    }
    if (cells.length >= minCells) {
      components.push({
        regionId: `HOLE-${String(components.length + 1).padStart(2, '0')}`,
        bounds: {
          x: Math.round(x0 + minCol * cell),
          y: Math.round(y0 + minRow * cell),
          width: Math.round((maxCol - minCol + 1) * cell),
          height: Math.round((maxRow - minRow + 1) * cell)
        },
        cellCount: cells.length,
        coveringFovIds: [...fovSet].sort()
      });
    }
  }
  const coveredCells = [...cover].filter((count) => count >= 1).length;
  const overlapCells = [...cover].filter((count) => count >= 2).length;
  return {
    cellSize: cell,
    cols, rows,
    survey: { x: x0, y: y0, width, height },
    sampledCells: cols * rows,
    coveredCells,
    independentOverlapCells: overlapCells,
    coverageRatio: coveredCells / (cols * rows),
    overlapRatio: overlapCells / (cols * rows),
    singleCoverageComponents: components
  };
}

// 网格 + 并查集的跨视场亮点聚类：同一实物颗粒在重叠视场中的多次露面归为一簇。
export function clusterSpots(spots, fovs, options = {}) {
  const radius = options.matchRadius ?? DEFAULT_MATCH_RADIUS;
  const byFov = fovById(fovs);
  const points = (spots ?? []).map((spot) => {
    const fov = byFov.get(spot.fovId) ?? { x: 0, y: 0 };
    const global = spotGlobal(spot, fov);
    return { spot, gx: global.x, gy: global.y };
  });

  const parent = new Int32Array(points.length);
  for (let i = 0; i < points.length; i += 1) parent[i] = i;
  const find = (index) => {
    let root = index;
    while (parent[root] !== root) root = parent[root];
    while (parent[index] !== index) {
      const next = parent[index];
      parent[index] = root;
      index = next;
    }
    return root;
  };
  const union = (a, b) => {
    const ra = find(a);
    const rb = find(b);
    if (ra !== rb) parent[rb] = ra;
  };

  const cellSize = radius;
  const grid = new Map();
  const cellKey = (cx, cy) => `${cx}:${cy}`;
  for (let i = 0; i < points.length; i += 1) {
    const { gx, gy } = points[i];
    const cx = Math.floor(gx / cellSize);
    const cy = Math.floor(gy / cellSize);
    for (let dx = -1; dx <= 1; dx += 1) {
      for (let dy = -1; dy <= 1; dy += 1) {
        const bucket = grid.get(cellKey(cx + dx, cy + dy));
        if (!bucket) continue;
        for (const j of bucket) {
          const other = points[j];
          const distance = Math.hypot(gx - other.gx, gy - other.gy);
          if (distance <= radius) union(i, j);
        }
      }
    }
    const key = cellKey(cx, cy);
    if (!grid.has(key)) grid.set(key, []);
    grid.get(key).push(i);
  }

  const groups = new Map();
  points.forEach((point, index) => {
    const root = find(index);
    if (!groups.has(root)) groups.set(root, []);
    groups.get(root).push(index);
  });

  const clusters = [...groups.values()].map((indices, order) => {
    const members = indices.map((index) => {
      const { spot, gx, gy } = points[index];
      return {
        spotId: spot.id,
        fovId: spot.fovId,
        passId: spot.passId ?? byFov.get(spot.fovId)?.passId ?? null,
        x: Number(spot.x ?? 0),
        y: Number(spot.y ?? 0),
        gx: Math.round(gx * 100) / 100,
        gy: Math.round(gy * 100) / 100,
        intensity: Number(spot.intensity ?? 0),
        quality: spot.quality ?? null,
        pointRow: spot.pointRow ?? null
      };
    });
    const gx = members.reduce((sum, m) => sum + m.gx, 0) / members.length;
    const gy = members.reduce((sum, m) => sum + m.gy, 0) / members.length;
    const intensities = members.map((m) => m.intensity).sort((a, b) => a - b);
    const fovIds = [...new Set(members.map((m) => m.fovId))].sort();
    const passIds = [...new Set(members.map((m) => m.passId).filter(Boolean))].sort();
    const stackAppearance = members.filter((m) => byFov.get(m.fovId)?.role === 'repeat-stack').length;
    return {
      clusterId: `CL-${String(order + 1).padStart(4, '0')}`,
      centroid: { x: Math.round(gx * 100) / 100, y: Math.round(gy * 100) / 100 },
      memberCount: members.length,
      appearanceCount: fovIds.length,
      fovIds,
      passIds,
      repeatStackAppearance: stackAppearance,
      medianIntensity: intensities.length ? intensities[Math.floor(intensities.length / 2)] : 0,
      maxIntensity: Math.max(...members.map((m) => m.intensity)),
      confirmedByOverlap: fovIds.length >= 2,
      members
    };
  });

  clusters.sort((a, b) =>
    a.centroid.y - b.centroid.y || a.centroid.x - b.centroid.x || a.clusterId.localeCompare(b.clusterId));
  clusters.forEach((cluster, index) => {
    cluster.clusterId = `CL-${String(index + 1).padStart(4, '0')}`;
  });

  const clusterBySpotId = new Map();
  clusters.forEach((cluster) => cluster.members.forEach((member) => clusterBySpotId.set(member.spotId, cluster.clusterId)));

  return {
    rawSpotCount: spots.length,
    clusterCount: clusters.length,
    confirmedClusterCount: clusters.filter((c) => c.confirmedByOverlap).length,
    maxAppearance: Math.max(0, ...clusters.map((c) => c.appearanceCount)),
    duplicateObservationCount: spots.length - clusters.length,
    clusters,
    clusterBySpotId
  };
}

// 两个扫描批次之间按质心做一对一最近匹配（用于校准增量、共用瓶码跨单核账）。
export function matchClustersAcross(baseClusters, incomingClusters, options = {}) {
  const radius = options.matchRadius ?? DEFAULT_MATCH_RADIUS;
  const pairs = [];
  const candidates = [];
  for (const base of baseClusters) {
    for (const incoming of incomingClusters) {
      const distance = Math.hypot(base.centroid.x - incoming.centroid.x, base.centroid.y - incoming.centroid.y);
      if (distance <= radius) candidates.push({ baseId: base.clusterId, incomingId: incoming.clusterId, distance });
    }
  }
  candidates.sort((a, b) => a.distance - b.distance);
  const usedBase = new Set();
  const usedIncoming = new Set();
  for (const candidate of candidates) {
    if (usedBase.has(candidate.baseId) || usedIncoming.has(candidate.incomingId)) continue;
    usedBase.add(candidate.baseId);
    usedIncoming.add(candidate.incomingId);
    pairs.push(candidate);
  }
  const matchedIncomingIds = new Set(pairs.map((pair) => pair.incomingId));
  const newClusters = incomingClusters.filter((cluster) => !matchedIncomingIds.has(cluster.clusterId));
  return {
    pairs: pairs.map((pair) => ({
      baseClusterId: pair.baseId,
      incomingClusterId: pair.incomingId,
      distance: Math.round(pair.distance * 100) / 100
    })),
    matchedCount: pairs.length,
    newClusters,
    newCount: newClusters.length
  };
}
