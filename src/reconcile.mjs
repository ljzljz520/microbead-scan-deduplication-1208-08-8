import {
  BIN_DEFS,
  binById,
  binForIntensity,
  binCounts,
  histogram,
  mean,
  median,
  sharesFromCounts,
  shareDeltaPp
} from './domain.mjs';

function passOrdinalMap(plate) {
  return new Map((plate.passes ?? []).map((passItem) => [passItem.passId, passItem.ordinal ?? 0]));
}

function latestObservation(observations, ordinalByPass) {
  return [...observations].sort((a, b) => {
    const pa = ordinalByPass.get(a.passId) ?? 0;
    const pb = ordinalByPass.get(b.passId) ?? 0;
    if (pa !== pb) return pb - pa;
    return (b.spotIndex ?? b.seq ?? 0) - (a.spotIndex ?? a.seq ?? 0);
  })[0] ?? null;
}

function resolveObservationSeals(plate, observations, sealedByNo, sealedByEngraving) {
  const anchors = new Map();
  for (const observation of observations) {
    if (!observation.engraving) continue;
    const seal = sealedByEngraving.get(observation.engraving);
    if (!seal) continue;
    if (!anchors.has(seal.sealId)) {
      anchors.set(seal.sealId, { values: [], xs: [], ys: [] });
    }
    const anchor = anchors.get(seal.sealId);
    anchor.values.push(observation.intensity);
    anchor.xs.push(observation.x ?? 0);
    anchor.ys.push(observation.y ?? 0);
  }
  const anchorStats = new Map();
  for (const [sealId, anchor] of anchors) {
    anchorStats.set(sealId, {
      intensity: median(anchor.values),
      x: median(anchor.xs),
      y: median(anchor.ys)
    });
  }

  const resolution = new Map();
  for (const observation of observations) {
    if (observation.engraving) {
      const seal = sealedByEngraving.get(observation.engraving);
      if (seal) {
        resolution.set(observation.id, { sealId: seal.sealId, method: 'engraving', score: 0 });
        continue;
      }
    }

    const claimed = sealedByNo.get(observation.beadNo);
    let resolvedSealId = claimed?.sealId ?? null;
    let method = claimed ? 'detector-bead-number' : 'unassigned';
    let score = null;

    if (anchorStats.size > 0) {
      let best = null;
      for (const seal of plate.sealedBeads) {
        const anchor = anchorStats.get(seal.sealId);
        if (!anchor) continue;
        if (observation.bandId && seal.bandId && observation.bandId !== seal.bandId) continue;
        const spatial = Math.hypot((observation.x ?? 0) - anchor.x, (observation.y ?? 0) - anchor.y);
        const intensityDistance = Math.abs(observation.intensity - anchor.intensity);
        const candidateScore = spatial / 90 + intensityDistance / 90;
        if (!best || candidateScore < best.score) {
          best = { sealId: seal.sealId, score: candidateScore };
        }
      }
      if (best && best.score < 0.55) {
        resolvedSealId = best.sealId;
        method = 'engraved-spatial-brightness';
        score = roundScore(best.score);
      }
    }

    resolution.set(observation.id, { sealId: resolvedSealId, method, score });
  }
  return resolution;
}

function roundScore(value) {
  return Math.round(value * 1000) / 1000;
}

function buildVoucherId(plateId, kind, binId) {
  return `${plateId}:${kind}:${binId}`;
}

function buildVoucher(plate, bin, rows, kind) {
  const selected = rows.filter((row) => {
    if (kind === 'current') return row.status === 'verified' && row.resolvedBinId === bin.id;
    return row.provisionalBinId === bin.id;
  });
  const numerator = selected.map((row) => ({
    sealId: row.sealId,
    beadNo: row.beadNo,
    engraving: row.engraving,
    status: row.status,
    resolvedBy: row.resolvedBy,
    observationCount: row.observationCount
  }));
  const denominator = plate.sealedBeads.length;
  return {
    id: buildVoucherId(plate.id, kind, bin.id),
    plateId: plate.id,
    kind,
    binId: bin.id,
    binName: bin.name,
    color: bin.color,
    denominator,
    denominatorSource: 'sealed-bead-manifest',
    numeratorCount: numerator.length,
    numerator,
    shareOfSealed: denominator ? numerator.length / denominator : 0,
    pendingSealIds: selected.filter((row) => row.status === 'pending').map((row) => row.sealId)
  };
}

function analyzeBands(plate, observations, rawShares, canonicalShares) {
  const ordinalByPass = passOrdinalMap(plate);
  const bands = plate.bands ?? [];
  const result = [];

  for (const band of bands) {
    const bandObservations = observations.filter((observation) => observation.bandId === band.bandId);
    const passIds = [...new Set(bandObservations.map((observation) => observation.passId))];
    const passById = new Map((plate.passes ?? []).map((passItem) => [passItem.passId, passItem]));
    const passItems = passIds
      .map((passId) => passById.get(passId))
      .filter(Boolean)
      .sort((a, b) => (a.ordinal ?? 0) - (b.ordinal ?? 0));
    const earliestPassId = passItems[0]?.passId ?? null;
    const extraPassIds = passIds.filter((passId) => passId !== earliestPassId);
    const repeatKindPassCount = extraPassIds.filter(
      (passId) => passById.get(passId)?.kind === 'repeat-band' || passById.get(passId)?.duplicateBandId === band.bandId
    ).length;
    const newImportPassCount = extraPassIds.filter((passId) => passById.get(passId)?.kind === 'new-import').length;
    const extraObservations = bandObservations.filter((observation) => observation.passId !== earliestPassId);
    const beadNumbers = [...new Set(bandObservations.map((observation) => observation.beadNo).filter(Boolean))];
    const beads = plate.sealedBeads.filter((bead) => bead.bandId === band.bandId);
    const extraRemovedObservations = observations.filter((observation) => !extraObservations.includes(observation));
    const extraRemovedShares = sharesFromCounts(binCounts(extraRemovedObservations.map((observation) => observation.intensity)));
    const impactByBinPp = shareDeltaPp(rawShares, extraRemovedShares);
    const maxImpactPp = Math.max(...BIN_DEFS.map((bin) => Math.abs(impactByBinPp[bin.id] ?? 0)));
    const repeated = extraPassIds.length > 0;
    const withinBandSymmetric = repeated && new Set(beadNumbers).size === beads.length &&
      passIds.every((passId) => {
        const count = bandObservations.filter((o) => o.passId === passId).length;
        return count === bandObservations.filter((o) => o.passId === earliestPassId).length;
      });
    const causesGlobalBias = repeated && maxImpactPp > 0.01;

    result.push({
      bandId: band.bandId,
      name: band.name,
      regionId: band.regionId,
      bounds: band.bounds ?? null,
      passIds,
      earliestPassId,
      repeatedPassIds: extraPassIds,
      extraPassCount: extraPassIds.length,
      repeatKindPassCount,
      newImportPassCount,
      passCount: passIds.length,
      beadCount: beads.length,
      beadNumbers,
      sealIds: beads.map((bead) => bead.sealId),
      intensityBinCounts: binCounts(bandObservations.map((o) => o.intensity)),
      observationCount: bandObservations.length,
      canonicalObservationCount: bandObservations.filter((o) => o.passId === earliestPassId).length,
      impactByBinPp: Object.fromEntries(Object.entries(impactByBinPp).map(([id, value]) => [id, Math.round(value * 100) / 100])),
      maxImpactPp: Math.round(maxImpactPp * 100) / 100,
      repeated,
      symmetricReplay: withinBandSymmetric,
      causesGlobalBias,
      diagnosis: !repeated
        ? '单遍覆盖，无重复扫描带'
        : causesGlobalBias
          ? '该区域被额外重复扫描；相对其他单遍带，按观测点加权会放大本带亮度档，应按封存珠归并'
          : withinBandSymmetric
            ? '同一带内各遍等份额回放；本带珠子被相同倍数重复，归一后实物份额不变'
            : '同一区域存在重复扫描，需按封存珠和扫描带覆盖关系归一'
    });
  }

  const duplicateBands = result.filter((band) => band.repeated);
  const biasLocators = duplicateBands
    .filter((band) => band.causesGlobalBias)
    .sort((a, b) => b.maxImpactPp - a.maxImpactPp);
  return { bands: result, duplicateBands, biasLocators, primaryBiasBand: biasLocators[0] ?? null };
}

export function reconcilePlate(plate, options = {}) {
  const observations = options.observations ?? plate.observations;
  const ordinalByPass = passOrdinalMap(plate);
  const sealedByNo = new Map(plate.sealedBeads.map((bead) => [bead.beadNo, bead]));
  const sealedBySeal = new Map(plate.sealedBeads.map((bead) => [bead.sealId, bead]));
  const sealedByEngraving = new Map(
    plate.sealedBeads.filter((bead) => bead.engraving).map((bead) => [bead.engraving, bead])
  );
  const resolution = resolveObservationSeals(plate, observations, sealedByNo, sealedByEngraving);
  const hasEngraved = observations.some((observation) => observation.engraving);

  const rows = plate.sealedBeads.map((bead) => {
    const labelObservations = observations.filter((observation) => observation.beadNo === bead.beadNo);
    const engravedObservations = bead.engraving
      ? observations.filter((observation) => observation.engraving === bead.engraving)
      : [];
    const resolvedObservations = observations.filter(
      (observation) => resolution.get(observation.id)?.sealId === bead.sealId
    );
    const authoritativeObservations = engravedObservations.length
      ? engravedObservations
      : hasEngraved
        ? resolvedObservations
        : labelObservations;
    const values = authoritativeObservations.map((observation) => observation.intensity);
    const medianIntensity = median(values);
    const latest = latestObservation(labelObservations, ordinalByPass);
    const provisionalValues = labelObservations.map((observation) => observation.intensity);
    const provisionalBinId = latest ? binForIntensity(latest.intensity).id : (bead.calibrationBinId ?? null);
    const valueBins = [...new Set(values.map((value) => binForIntensity(value).id))];
    const averageQuality = values.length
      ? mean(authoritativeObservations.map((observation) => observation.quality ?? 1))
      : 0;
    const conflictReasons = [];

    if (!engravedObservations.length && valueBins.length > 1) conflictReasons.push('brightness-tier-conflict');
    if (averageQuality > 0 && averageQuality < 0.55) conflictReasons.push('low-source-quality');
    if (authoritativeObservations.some((observation) => observation.evidenceWeak)) conflictReasons.push('marked-weak-evidence');
    if (!values.length) conflictReasons.push('missing-source-observation');

    const pending = conflictReasons.length > 0 && engravedObservations.length === 0;
    const resolvedBinId = medianIntensity == null
      ? bead.calibrationBinId ?? null
      : binForIntensity(medianIntensity).id;

    return {
      sealId: bead.sealId,
      beadNo: bead.beadNo,
      engraving: bead.engraving ?? null,
      displayName: bead.displayName ?? bead.beadNo,
      bandId: bead.bandId ?? null,
      regionId: bead.regionId ?? null,
      x: bead.x ?? null,
      y: bead.y ?? null,
      calibrationIntensity: bead.calibrationIntensity ?? null,
      calibrationBinId: bead.calibrationBinId ?? binForIntensity(bead.calibrationIntensity ?? 0).id,
      medianIntensity: medianIntensity == null ? null : Math.round(medianIntensity * 10) / 10,
      resolvedBinId,
      provisionalBinId,
      status: pending ? 'pending' : 'verified',
      resolvedBy: engravedObservations.length ? 'engraving-mark' : hasEngraved ? 'identity-resolution' : 'detector-number',
      confidence: engravedObservations.length ? 0.99 : Math.round(clampNumber(averageQuality * (valueBins.length > 1 ? 0.45 : 1), 0, 1) * 100) / 100,
      physicalShare: plate.sealedBeads.length ? 1 / plate.sealedBeads.length : 0,
      observationCount: authoritativeObservations.length,
      labelObservationCount: labelObservations.length,
      passIds: [...new Set(authoritativeObservations.map((observation) => observation.passId))],
      conflictReasons,
      provisionalVoucherId: buildVoucherId(plate.id, 'provisional', provisionalBinId),
      resolvedVoucherId: resolvedBinId ? buildVoucherId(plate.id, 'current', resolvedBinId) : null
    };
  });

  const currentVouchers = BIN_DEFS.map((bin) => buildVoucher(plate, bin, rows, 'current')).filter(
    (voucher) => voucher.numeratorCount > 0
  );
  const provisionalVouchers = BIN_DEFS.map((bin) => buildVoucher(plate, bin, rows, 'provisional')).filter(
    (voucher) => voucher.numeratorCount > 0
  );
  const currentBinCounts = Object.fromEntries(
    BIN_DEFS.map((bin) => [bin.id, rows.filter((row) => row.status === 'verified' && row.resolvedBinId === bin.id).length])
  );
  const calibrationCounts = Object.fromEntries(
    BIN_DEFS.map((bin) => [bin.id, plate.sealedBeads.filter((bead) => (bead.calibrationBinId ?? binForIntensity(bead.calibrationIntensity ?? 0).id) === bin.id).length])
  );
  const rawCounts = binCounts(observations.map((observation) => observation.intensity));
  const ledgerShares = sharesFromCounts(currentBinCounts, plate.sealedBeads.length);
  const calibrationShares = sharesFromCounts(calibrationCounts, plate.sealedBeads.length);
  const rawObservationShares = sharesFromCounts(rawCounts);
  const canonicalObservations = observations.filter((observation) => {
    const band = plate.bands?.find((item) => item.bandId === observation.bandId);
    if (!band) return true;
    const bandObservations = observations.filter((item) => item.bandId === band.bandId);
    const earliest = passOrdinalMap(plate);
    const earliestPassId = [...new Set(bandObservations.map((item) => item.passId))]
      .sort((a, b) => (earliest.get(a) ?? 0) - (earliest.get(b) ?? 0))[0];
    return observation.passId === earliestPassId;
  });
  const canonicalShares = sharesFromCounts(binCounts(canonicalObservations.map((o) => o.intensity)));
  const bandAudit = analyzeBands(plate, observations, rawObservationShares, canonicalShares);

  return {
    plateId: plate.id,
    totalSealed: plate.sealedBeads.length,
    verifiedCount: rows.filter((row) => row.status === 'verified').length,
    pendingCount: rows.filter((row) => row.status === 'pending').length,
    rows,
    rowBySeal: new Map(rows.map((row) => [row.sealId, row])),
    rowByBeadNo: new Map(rows.map((row) => [row.beadNo, row])),
    currentVouchers,
    provisionalVouchers,
    currentBinCounts,
    calibrationCounts,
    rawCounts,
    ledgerShares,
    calibrationShares,
    rawObservationShares,
    canonicalShares,
    bandAudit,
    observationResolution: resolution,
    hasEngraved,
    generatedAt: new Date().toISOString()
  };
}

function clampNumber(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

export function recomputeVoucherDenominator(voucher, sealedBeads) {
  const denominator = sealedBeads.length;
  const numeratorSealIds = new Set(voucher.numerator.map((item) => item.sealId));
  const matchedSeals = sealedBeads.filter((bead) => numeratorSealIds.has(bead.sealId));
  return {
    voucherId: voucher.id,
    denominatorFromManifest: denominator,
    voucherDenominator: voucher.denominator,
    denominatorMatches: voucher.denominator === denominator,
    voucherNumeratorCount: voucher.numeratorCount,
    numeratorRecounted: matchedSeals.length,
    numeratorMatches: matchedSeals.length === voucher.numeratorCount,
    shareRecalculated: denominator ? matchedSeals.length / denominator : 0,
    numeratorSealIds: matchedSeals.map((bead) => bead.sealId)
  };
}

export function findReconciledRow(reconciliation, key) {
  return reconciliation.rows.find((row) =>
    row.sealId === key ||
    row.beadNo === key ||
    row.engraving === key ||
    row.displayName === key
  ) ?? null;
}

export function getBeadDetail(plate, reconciliation, key) {
  const row = findReconciledRow(reconciliation, key);
  if (!row) return null;

  const observations = reconciliation.hasEngraved
    ? plate.observations.filter((observation) => reconciliation.observationResolution.get(observation.id)?.sealId === row.sealId)
    : plate.observations.filter((observation) => observation.beadNo === row.beadNo);

  const ordinalByPass = passOrdinalMap(plate);
  const sorted = [...observations].sort((a, b) => {
    const pa = ordinalByPass.get(a.passId) ?? 0;
    const pb = ordinalByPass.get(b.passId) ?? 0;
    if (pa !== pb) return pa - pb;
    return (a.spotIndex ?? a.seq ?? 0) - (b.spotIndex ?? b.seq ?? 0);
  });
  const values = sorted.map((observation) => observation.intensity);
  const passGroups = (plate.passes ?? [])
    .map((passItem) => ({
      ...passItem,
      observations: sorted.filter((observation) => observation.passId === passItem.passId)
    }))
    .filter((group) => group.observations.length > 0);

  return {
    row,
    distribution: {
      count: values.length,
      min: values.length ? Math.min(...values) : null,
      max: values.length ? Math.max(...values) : null,
      median: median(values),
      mean: Math.round(mean(values) * 10) / 10,
      histogram: histogram(values),
      binCounts: binCounts(values),
      binShares: sharesFromCounts(binCounts(values), values.length)
    },
    passes: passGroups,
    observations: sorted
  };
}

export function getPendingTrace(plate, reconciliation, key) {
  const row = findReconciledRow(reconciliation, key);
  if (!row) return null;
  const provisionalVoucher = reconciliation.provisionalVouchers.find((voucher) => voucher.id === row.provisionalVoucherId) ?? null;
  const currentVoucher = reconciliation.currentVouchers.find((voucher) => voucher.id === row.resolvedVoucherId) ?? null;
  const labelObservations = plate.observations.filter((observation) => observation.beadNo === row.beadNo);
  const ordinalByPass = passOrdinalMap(plate);
  const countedObservationIds = labelObservations
    .filter((observation) => binForIntensity(observation.intensity).id === row.provisionalBinId)
    .map((observation) => observation.id);
  return {
    bead: row,
    traceKey: key,
    status: row.status,
    reasons: row.conflictReasons,
    provisionalVoucher,
    currentVoucher,
    countedObservationIds,
    passOrder: [...new Set(labelObservations.map((o) => o.passId))]
      .sort((a, b) => (ordinalByPass.get(a) ?? 0) - (ordinalByPass.get(b) ?? 0))
  };
}

export function stripMapForJson(value) {
  if (value instanceof Map) return Object.fromEntries([...value.entries()].map(([key, item]) => [key, stripMapForJson(item)]));
  if (Array.isArray(value)) return value.map(stripMapForJson);
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, stripMapForJson(item)]));
  }
  return value;
}
