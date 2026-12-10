import { binForIntensity, clamp, mulberry32 } from './domain.mjs';

function observation(input) {
  return {
    id: input.id,
    passId: input.passId,
    beadNo: input.beadNo ?? null,
    engraving: input.engraving ?? null,
    bandId: input.bandId,
    x: Math.round(input.x ?? 0),
    y: Math.round(input.y ?? 0),
    intensity: Math.round(input.intensity),
    spotIndex: input.spotIndex ?? 0,
    detectedOrder: input.detectedOrder ?? null,
    quality: input.quality ?? 0.96,
    evidenceWeak: input.evidenceWeak ?? false,
    flags: input.flags ?? []
  };
}

function profileAround(base, rng, count = 4, spread = 22) {
  const bin = binForIntensity(base);
  const safeSpread = Math.max(2, Math.min(spread, base - bin.min - 1, bin.max - base - 1));
  return Array.from({ length: count }, (_, index) => {
    const offset = (rng() - 0.5) * 2 * safeSpread;
    return clamp(Math.round(base + offset), bin.min + 1, bin.max - 1);
  });
}

function timestamp(minute) {
  return `2026-12-10T08:${String(minute).padStart(2, '0')}:00Z`;
}

export function createSamplePlate() {
  const rng = mulberry32(6005);
  const beadCount = 60;
  const pointsPerBead = 6;
  const passCount = 5;
  const band = {
    bandId: 'SAMPLE-BAND-01',
    name: '同一条示例扫描带 A-01',
    regionId: 'SAMPLE-REGION-01',
    bounds: { x: 50, y: 80, width: 900, height: 390 }
  };
  const sealedBeads = [];
  const profiles = new Map();

  for (let index = 0; index < beadCount; index += 1) {
    const number = index + 1;
    const beadNo = `M${String(number).padStart(3, '0')}`;
    const column = index % 10;
    const row = Math.floor(index / 10);
    const x = 112 + column * 78;
    const y = 132 + row * 62;
    const base = Math.round(28 + rng() * 940);
    const profile = profileAround(base, rng, pointsPerBead, 46);
    profiles.set(beadNo, profile);
    const calibrationIntensity = Math.round(profile.sort((a, b) => a - b)[Math.floor(pointsPerBead / 2)]);
    sealedBeads.push({
      sealId: `SEAL-SAMPLE-${String(number).padStart(3, '0')}`,
      engraving: `刻印-S${String(number).padStart(3, '0')}`,
      beadNo,
      displayName: `示例珠 ${beadNo}`,
      bandId: band.bandId,
      regionId: band.regionId,
      x,
      y,
      calibrationIntensity,
      calibrationBinId: binForIntensity(calibrationIntensity).id
    });
  }

  const passes = Array.from({ length: passCount }, (_, index) => ({
    passId: `SAMPLE-P${index + 1}`,
    label: `同带回放第 ${index + 1} 遍`,
    ordinal: index + 1,
    kind: 'replay',
    bandIds: [band.bandId],
    startedAt: timestamp(index + 1)
  }));

  const observations = [];
  for (let passIndex = 0; passIndex < passCount; passIndex += 1) {
    const passId = passes[passIndex].passId;
    for (const bead of sealedBeads) {
      const profile = profiles.get(bead.beadNo);
      profile.forEach((intensity, spotIndex) => {
        observations.push(observation({
          id: `O-SAMPLE-${passIndex + 1}-${bead.beadNo}-${spotIndex}`,
          passId,
          beadNo: bead.beadNo,
          bandId: band.bandId,
          x: bead.x + (spotIndex - 2.5) * 3,
          y: bead.y + (spotIndex % 2 === 0 ? -5 : 5),
          intensity,
          spotIndex,
          detectedOrder: Number(bead.beadNo.slice(1)),
          quality: 0.97
        }));
      });
    }
  }

  return {
    id: 'sample-replay',
    title: '示例试盘 · 60颗编号珠同带回放5遍',
    subtitle: '五遍回放必须归一到同一组封存珠份额',
    kind: 'sample',
    layout: { width: 1000, height: 520 },
    bands: [band],
    sealedBeads,
    passes,
    observations
  };
}

const BLIND_BANDS = [
  {
    bandId: 'BAND-W',
    name: '西侧暗珠扫描带',
    regionId: 'REGION-W',
    bounds: { x: 60, y: 80, width: 190, height: 390 },
    columns: 3,
    rows: 4
  },
  {
    bandId: 'BAND-SW',
    name: '西南弱光扫描带',
    regionId: 'REGION-SW',
    bounds: { x: 280, y: 310, width: 230, height: 160 },
    columns: 4,
    rows: 3
  },
  {
    bandId: 'BAND-C',
    name: '中央中光扫描带',
    regionId: 'REGION-C',
    bounds: { x: 280, y: 80, width: 250, height: 200 },
    columns: 4,
    rows: 3
  },
  {
    bandId: 'BAND-NW',
    name: '西北高亮扫描带',
    regionId: 'REGION-NW',
    bounds: { x: 560, y: 80, width: 170, height: 200 },
    columns: 3,
    rows: 4
  },
  {
    bandId: 'BAND-NE',
    name: '东北极亮扫描带',
    regionId: 'REGION-NE',
    bounds: { x: 760, y: 80, width: 180, height: 420 },
    columns: 3,
    rows: 4
  }
];

const BLIND_SPEC = [
  { bandId: 'BAND-W', intensities: [28, 45, 63, 78, 91, 55, 118, 132, 151, 168, 188, 205] },
  { bandId: 'BAND-SW', intensities: [112, 126, 143, 159, 176, 194, 232, 248, 266, 281, 305, 342] },
  { bandId: 'BAND-C', intensities: [226, 238, 255, 274, 292, 310, 326, 344, 352, 358, 372, 398] },
  { bandId: 'BAND-NW', intensities: [366, 381, 397, 414, 432, 451, 468, 486, 501, 516, 536, 612] },
  { bandId: 'BAND-NE', intensities: [738, 762, 789, 812, 846, 871, 894, 918, 943, 968, 548, 684] }
];

function gridPosition(band, localIndex) {
  const column = localIndex % band.columns;
  const row = Math.floor(localIndex / band.columns);
  const x = band.bounds.x + 34 + column * ((band.bounds.width - 68) / Math.max(1, band.columns - 1));
  const y = band.bounds.y + 34 + row * ((band.bounds.height - 68) / Math.max(1, band.rows - 1));
  return { x: Math.round(x), y: Math.round(y) };
}

export function createCalibrationAndBlindPlates() {
  const rng = mulberry32(881027);
  const sealedBeads = [];
  const profiles = new Map();
  let globalIndex = 0;

  for (const spec of BLIND_SPEC) {
    const band = BLIND_BANDS.find((item) => item.bandId === spec.bandId);
    spec.intensities.forEach((intensity, localIndex) => {
      globalIndex += 1;
      const number = String(globalIndex).padStart(3, '0');
      const position = gridPosition(band, localIndex);
      const beadNo = `BD-${number}`;
      const profile = profileAround(intensity, rng, 4, 18);
      profiles.set(beadNo, profile);
      sealedBeads.push({
        sealId: `SEAL-BLIND-${number}`,
        engraving: `刻印-BD-${number}`,
        beadNo,
        displayName: `盲盘珠 ${beadNo}`,
        bandId: band.bandId,
        regionId: band.regionId,
        x: position.x,
        y: position.y,
        calibrationIntensity: intensity,
        calibrationBinId: binForIntensity(intensity).id
      });
    });
  }

  const calibration = {
    id: 'calibration-reference',
    title: '标定盘 · 每颗实物各测一次',
    subtitle: '封存珠单是亮度档占比的基准分母',
    kind: 'calibration',
    layout: { width: 1000, height: 560 },
    bands: BLIND_BANDS.map((band) => ({ ...band })),
    sealedBeads: sealedBeads.map((bead) => ({ ...bead })),
    passes: [{
      passId: 'CAL-PASS-01',
      label: '标定单遍',
      ordinal: 1,
      kind: 'calibration',
      bandIds: BLIND_BANDS.map((band) => band.bandId),
      startedAt: timestamp(1)
    }],
    observations: sealedBeads.map((bead, index) => observation({
      id: `O-CAL-${bead.beadNo}`,
      passId: 'CAL-PASS-01',
      beadNo: bead.beadNo,
      engraving: bead.engraving,
      bandId: bead.bandId,
      x: bead.x,
      y: bead.y,
      intensity: bead.calibrationIntensity,
      spotIndex: 0,
      detectedOrder: index + 1,
      quality: 0.99
    }))
  };

  const basePass = {
    passId: 'BLIND-BASE',
    label: '盲盘基础全带扫描',
    ordinal: 1,
    kind: 'routine',
    bandIds: BLIND_BANDS.map((band) => band.bandId),
    startedAt: timestamp(2)
  };
  const extraPasses = Array.from({ length: 4 }, (_, index) => ({
    passId: `BLIND-NE-EXTRA-${index + 1}`,
    label: `东北极亮带额外多拍第 ${index + 1} 遍`,
    ordinal: index + 2,
    kind: 'repeat-band',
    bandIds: ['BAND-NE'],
    duplicateBandId: 'BAND-NE',
    repeatedFromPassId: 'BLIND-BASE',
    startedAt: timestamp(10 + index)
  }));

  const observations = [];
  for (const bead of sealedBeads) {
    profiles.get(bead.beadNo).forEach((intensity, spotIndex) => {
      observations.push(observation({
        id: `O-BLIND-BASE-${bead.beadNo}-${spotIndex}`,
        passId: basePass.passId,
        beadNo: bead.beadNo,
        bandId: bead.bandId,
        x: bead.x + (spotIndex - 1.5) * 4,
        y: bead.y + (spotIndex % 2 === 0 ? -4 : 4),
        intensity,
        spotIndex,
        detectedOrder: Number(bead.beadNo.slice(3)),
        quality: 0.96
      }));
    });
  }

  const neBeads = sealedBeads.filter((bead) => bead.bandId === 'BAND-NE');
  for (const pass of extraPasses) {
    for (const bead of neBeads) {
      const profile = profiles.get(bead.beadNo).map((value) => {
        const bin = binForIntensity(value);
        return clamp(Math.round(value + (rng() - 0.5) * 7), bin.min + 1, bin.max - 1);
      });
      profile.forEach((intensity, spotIndex) => {
        observations.push(observation({
          id: `O-${pass.passId}-${bead.beadNo}-${spotIndex}`,
          passId: pass.passId,
          beadNo: bead.beadNo,
          bandId: 'BAND-NE',
          x: bead.x + (spotIndex - 1.5) * 4,
          y: bead.y + (spotIndex % 2 === 0 ? -4 : 4),
          intensity,
          spotIndex,
          detectedOrder: Number(bead.beadNo.slice(3)),
          quality: 0.95
        }));
      });
    }
  }

  const blind = {
    id: 'blind-bias',
    title: '盲盘 · 最亮10珠所在区域多拍4遍',
    subtitle: '用标定盘校验各亮度档占比，并定位偏置扫描带',
    kind: 'blind',
    referencePlateId: calibration.id,
    layout: { width: 1000, height: 560 },
    bands: BLIND_BANDS.map((band) => ({ ...band })),
    sealedBeads,
    passes: [basePass, ...extraPasses],
    observations,
    biasSetup: {
      repeatedBandId: 'BAND-NE',
      extraPassCount: 4,
      boostedSealIds: sealedBeads
        .filter((bead) => bead.bandId === 'BAND-NE' && bead.calibrationBinId === 'ultra')
        .map((bead) => bead.sealId)
    }
  };

  return { calibration, blind };
}

export function addBrightBeads(plate, count = 2) {
  if (plate.id !== 'blind-bias') throw new Error('新增亮珠场景仅用于盲盘');
  const already = plate.sealedBeads.filter((bead) => bead.beadNo.startsWith('NEW-BRIGHT-')).length;
  const rng = mulberry32(99000 + already);
  const added = [];
  const newPassId = `BLIND-NEW-BRIGHT-${already + 1}`;
  const maxOrdinal = Math.max(...plate.passes.map((passItem) => passItem.ordinal ?? 0));
  const pass = {
    passId: newPassId,
    label: `真新增亮珠导入（${count}颗）`,
    ordinal: maxOrdinal + 1,
    kind: 'new-import',
    bandIds: ['BAND-NE'],
    startedAt: timestamp(30)
  };

  for (let index = 0; index < count; index += 1) {
    const sequence = already + index + 1;
    const beadNo = `NEW-BRIGHT-${String(sequence).padStart(2, '0')}`;
    const sealId = `SEAL-NEW-BRIGHT-${String(sequence).padStart(3, '0')}`;
    const intensity = [884, 936][index % 2];
    const bead = {
      sealId,
      engraving: `刻印-新亮-${String(sequence).padStart(2, '0')}`,
      beadNo,
      displayName: `新添亮珠 ${beadNo}`,
      bandId: 'BAND-NE',
      regionId: 'REGION-NE',
      x: 800 + index * 88,
      y: 486,
      calibrationIntensity: intensity,
      calibrationBinId: 'ultra',
      isNew: true,
      addedInPassId: newPassId
    };
    const profile = profileAround(intensity, rng, 6, 12);
    plate.sealedBeads.push(bead);
    plate.observations.push(...profile.map((value, spotIndex) => observation({
      id: `O-${newPassId}-${beadNo}-${spotIndex}`,
      passId: newPassId,
      beadNo,
      bandId: 'BAND-NE',
      x: bead.x + (spotIndex - 2.5) * 3,
      y: bead.y + (spotIndex % 2 === 0 ? -4 : 4),
      intensity: value,
      spotIndex,
      detectedOrder: 90 + sequence,
      quality: 0.98
    })));
    added.push(bead);
  }

  plate.passes.push(pass);
  plate.addedBeadIds = [...(plate.addedBeadIds ?? []), ...added.map((bead) => bead.sealId)];
  return added;
}

const CROSS_BAND = {
  bandId: 'CROSS-BAND',
  name: '跨边界检测顺序带',
  regionId: 'REGION-CROSS',
  bounds: { x: 70, y: 100, width: 860, height: 360 }
};

function crossGridPosition(number) {
  const index = number - 1;
  const column = index % 6;
  const row = Math.floor(index / 6);
  return { x: 120 + column * 150, y: 140 + row * 90 };
}

export function createCrossingPlate() {
  const rng = mulberry32(424242);
  const sealedBeads = [];

  for (let number = 1; number <= 24; number += 1) {
    if (number === 17 || number === 18 || number === 23) continue;
    const position = crossGridPosition(number);
    const intensity = Math.round(35 + rng() * 940);
    sealedBeads.push({
      sealId: `SEAL-CROSS-${String(number).padStart(3, '0')}`,
      engraving: `ENG-CROSS-${String(number).padStart(3, '0')}`,
      beadNo: `B${String(number).padStart(2, '0')}`,
      displayName: `跨边界盘常规珠 B${String(number).padStart(2, '0')}`,
      bandId: CROSS_BAND.bandId,
      regionId: CROSS_BAND.regionId,
      x: position.x,
      y: position.y,
      calibrationIntensity: intensity,
      calibrationBinId: binForIntensity(intensity).id
    });
  }

  sealedBeads.push({
    sealId: 'SEAL-CROSS-017',
    engraving: 'ENG-CROSS-017',
    beadNo: 'B17',
    displayName: '跨边界珠 A · 标定中光，第二遍真实变亮',
    bandId: CROSS_BAND.bandId,
    regionId: CROSS_BAND.regionId,
    x: 470,
    y: 250,
    calibrationIntensity: 352,
    calibrationBinId: 'mid',
    engravedIntensity: 448
  });
  sealedBeads.push({
    sealId: 'SEAL-CROSS-018',
    engraving: 'ENG-CROSS-018',
    beadNo: 'B18',
    displayName: '跨边界珠 B · 被错挂 B17 旧号',
    bandId: CROSS_BAND.bandId,
    regionId: CROSS_BAND.regionId,
    x: 530,
    y: 250,
    calibrationIntensity: 180,
    calibrationBinId: 'low',
    engravedIntensity: 182
  });
  sealedBeads.push({
    sealId: 'SEAL-CROSS-023',
    engraving: 'ENG-CROSS-023',
    beadNo: 'B23',
    displayName: '弱来源证据珠 C · 待认',
    bandId: CROSS_BAND.bandId,
    regionId: CROSS_BAND.regionId,
    x: 650,
    y: 360,
    calibrationIntensity: 205,
    calibrationBinId: 'low',
    engravedIntensity: 209
  });

  const pass1 = {
    passId: 'CROSS-P1',
    label: '过边界前 · 第一遍',
    ordinal: 1,
    kind: 'routine',
    bandIds: [CROSS_BAND.bandId],
    startedAt: timestamp(40)
  };
  const pass2 = {
    passId: 'CROSS-P2',
    label: '过边界后 · 第二遍（顺序互换）',
    ordinal: 2,
    kind: 'routine',
    bandIds: [CROSS_BAND.bandId],
    orderBoundaryCrossed: true,
    startedAt: timestamp(42)
  };

  const observations = [];
  for (const bead of sealedBeads) {
    if (bead.beadNo === 'B17' || bead.beadNo === 'B18' || bead.beadNo === 'B23') continue;
    const values = profileAround(bead.calibrationIntensity, rng, 3, 16);
    values.forEach((intensity, spotIndex) => {
      for (const pass of [pass1, pass2]) {
        const bin = binForIntensity(intensity);
        const varied = pass.ordinal === 2
          ? clamp(Math.round(intensity + (rng() - 0.5) * 5), bin.min + 1, bin.max - 1)
          : intensity;
        observations.push(observation({
          id: `O-CROSS-${pass.passId}-${bead.beadNo}-${spotIndex}`,
          passId: pass.passId,
          beadNo: bead.beadNo,
          bandId: CROSS_BAND.bandId,
          x: bead.x + (spotIndex - 1) * 5,
          y: bead.y + (spotIndex % 2 ? 4 : -4),
          intensity: varied,
          spotIndex,
          detectedOrder: Number(bead.beadNo.slice(1)),
          quality: 0.95
        }));
      }
    });
  }

  const addKeySeries = (prefix, passId, beadNo, x, y, values, quality, flags = []) => {
    values.forEach((intensity, spotIndex) => {
      observations.push(observation({
        id: `O-${prefix}-${beadNo}-${spotIndex}`,
        passId,
        beadNo,
        bandId: CROSS_BAND.bandId,
        x: x + (spotIndex - 1.5) * 4,
        y: y + (spotIndex % 2 === 0 ? -4 : 4),
        intensity,
        spotIndex,
        detectedOrder: Number(beadNo.slice(1)),
        quality,
        flags
      }));
    });
  };

  addKeySeries('CROSS-P1-A', pass1.passId, 'B17', 470, 250, [346, 352, 358, 350], 0.98);
  addKeySeries('CROSS-P1-B', pass1.passId, 'B18', 530, 250, [172, 180, 188, 184], 0.98);
  addKeySeries('CROSS-P2-WRONG-B17', pass2.passId, 'B17', 470, 250, [176, 184, 190, 181], 0.97, ['old-number-misattached']);
  addKeySeries('CROSS-P2-SWAP-B18', pass2.passId, 'B18', 530, 250, [438, 446, 452, 441], 0.98, ['order-swap', 'genuine-brightening']);

  [
    ['CROSS-P1-C', pass1.passId, [198, 205, 212], [0.42, 0.39, 0.44]],
    ['CROSS-P2-C', pass2.passId, [203, 211, 218], [0.34, 0.31, 0.38]]
  ].forEach(([prefix, passId, values, qualities]) => {
    values.forEach((intensity, spotIndex) => {
      observations.push(observation({
        id: `O-${prefix}-B23-${spotIndex}`,
        passId,
        beadNo: 'B23',
        bandId: CROSS_BAND.bandId,
        x: 650 + (spotIndex - 1) * 6,
        y: 360 + (spotIndex % 2 ? 5 : -5),
        intensity,
        spotIndex,
        detectedOrder: 23,
        quality: qualities[spotIndex],
        evidenceWeak: true,
        flags: ['insufficient-source-evidence']
      }));
    });
  });

  return {
    id: 'crossing-identity',
    title: '跨边界身份盘 · 互换顺序、错挂旧号与真实变亮',
    subtitle: '证据不足珠进入待认区，补导带刻印单遍后回档',
    kind: 'crossing',
    layout: { width: 1000, height: 560 },
    orderBoundary: { x: 500, y: 100, height: 360, label: '检测顺序边界' },
    bands: [CROSS_BAND],
    sealedBeads,
    passes: [pass1, pass2],
    observations,
    keyCases: {
      brightenedSealId: 'SEAL-CROSS-017',
      misrecordedSealId: 'SEAL-CROSS-018',
      pendingWeakSealId: 'SEAL-CROSS-023'
    }
  };
}

export function addEngravedPass(plate) {
  if (plate.passes.some((passItem) => passItem.kind === 'engraved-single')) {
    return plate.passes.find((passItem) => passItem.kind === 'engraved-single');
  }
  const pass = {
    passId: 'CROSS-ENGRAVED-1',
    label: '补齐 · 带刻印单遍',
    ordinal: 3,
    kind: 'engraved-single',
    bandIds: [CROSS_BAND.bandId],
    startedAt: timestamp(50),
    engravedMarks: true
  };

  for (const bead of plate.sealedBeads) {
    const position = bead.sealId === 'SEAL-CROSS-017'
      ? { x: 530, y: 250 }
      : bead.sealId === 'SEAL-CROSS-018'
        ? { x: 470, y: 250 }
        : { x: bead.x, y: bead.y };
    plate.observations.push(observation({
      id: `O-CROSS-ENG-${bead.beadNo}`,
      passId: pass.passId,
      beadNo: bead.beadNo,
      engraving: bead.engraving,
      bandId: CROSS_BAND.bandId,
      x: position.x,
      y: position.y,
      intensity: bead.engravedIntensity ?? bead.calibrationIntensity,
      spotIndex: 0,
      detectedOrder: Number(bead.beadNo.slice(1)),
      quality: 0.99,
      flags: ['engraving-verified']
    }));
  }

  plate.passes.push(pass);
  plate.engravedSupplemented = true;
  plate.supplementEvent = { passId: pass.passId, addedObservationCount: plate.sealedBeads.length };
  return pass;
}

export function createDemoPlates() {
  const sample = createSamplePlate();
  const { calibration, blind } = createCalibrationAndBlindPlates();
  const crossing = createCrossingPlate();
  return {
    sample,
    calibration,
    blind,
    crossing,
    plates: [sample, calibration, blind, crossing]
  };
}
