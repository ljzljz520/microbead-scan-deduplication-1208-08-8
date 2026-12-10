import { mkdir, readFile, readdir, writeFile, rename } from 'node:fs/promises';
import path from 'node:path';
import { verifySeal } from './certificate.mjs';

// 按瓶批封存放行签：每份证书一个 <batchId>.json，外加 manifest 索引。
// 档案目录默认在仓库 .tmp/bottle-archive（与 verification-report 同属本地产物，git 忽略）。
export class BottleArchiveStore {
  constructor(dir) {
    this.dir = dir;
  }

  async ensureDir() {
    await mkdir(this.dir, { recursive: true });
  }

  fileFor(batchId) {
    const safe = String(batchId).replace(/[^A-Za-z0-9._-]/g, '_');
    return path.join(this.dir, `${safe}.json`);
  }

  async seal(certificate) {
    await this.ensureDir();
    const file = this.fileFor(certificate.batchId);
    const body = JSON.stringify(certificate, null, 2);
    const tmp = `${file}.tmp-${process.pid}-${Date.now()}`;
    await writeFile(tmp, body, 'utf8');
    await rename(tmp, file);
    const entry = {
      batchId: certificate.batchId,
      certificateId: certificate.certificateId,
      orderId: certificate.orderId,
      bottleCode: certificate.bottleCode,
      verdict: certificate.verdict.status,
      verdictLabel: certificate.verdict.label,
      density: certificate.density.value,
      intervalLow: certificate.density.intervalLow,
      intervalHigh: certificate.density.intervalHigh,
      washId: certificate.cleaningComparison?.washId ?? null,
      payloadHash: certificate.seal.payloadHash,
      sealedAt: certificate.seal.sealedAt,
      file: path.basename(file)
    };
    await this.#updateManifest(entry);
    return entry;
  }

  async #updateManifest(entry) {
    const manifestPath = path.join(this.dir, 'archive-manifest.json');
    let manifest = { schema: 'bottle-archive-manifest/v1', updatedAt: new Date().toISOString(), entries: [] };
    try {
      const raw = await readFile(manifestPath, 'utf8');
      manifest = JSON.parse(raw);
      if (!Array.isArray(manifest.entries)) manifest.entries = [];
    } catch {
      // 首次封存时无清单。
    }
    const index = manifest.entries.findIndex((item) => item.batchId === entry.batchId);
    if (index >= 0) manifest.entries[index] = entry;
    else manifest.entries.push(entry);
    manifest.updatedAt = new Date().toISOString();
    const tmp = `${manifestPath}.tmp-${process.pid}-${Date.now()}`;
    await writeFile(tmp, JSON.stringify(manifest, null, 2), 'utf8');
    await rename(tmp, manifestPath);
  }

  async list() {
    await this.ensureDir();
    try {
      const raw = await readFile(path.join(this.dir, 'archive-manifest.json'), 'utf8');
      return JSON.parse(raw).entries ?? [];
    } catch {
      const files = (await readdir(this.dir)).filter((name) => name.endsWith('.json') && name !== 'archive-manifest.json');
      return files.map((file) => ({ batchId: file.replace(/\.json$/, ''), file }));
    }
  }

  async read(batchId) {
    const raw = await readFile(this.fileFor(batchId), 'utf8');
    return JSON.parse(raw);
  }

  async verify(batchId) {
    const document_ = await this.read(batchId);
    const sealCheck = verifySeal(document_);
    return {
      batchId,
      ok: sealCheck.ok,
      ...sealCheck,
      verdict: document_.verdict?.status ?? null,
      density: document_.density?.value ?? null,
      washId: document_.cleaningComparison?.washId ?? null
    };
  }

  async verifyAll() {
    const entries = await this.list();
    const results = [];
    for (const entry of entries) {
      try {
        results.push(await this.verify(entry.batchId));
      } catch (error) {
        results.push({ batchId: entry.batchId, ok: false, reason: error.message });
      }
    }
    return {
      total: results.length,
      okCount: results.filter((item) => item.ok).length,
      allOk: results.every((item) => item.ok),
      results
    };
  }
}
