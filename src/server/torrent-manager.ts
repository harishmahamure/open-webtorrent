import fs from 'node:fs';
import path from 'node:path';
import type { Readable } from 'node:stream';
import parseTorrent, { toMagnetURI, type ParsedTorrent } from 'parse-torrent';
import WebTorrent, { type Torrent, type TorrentFile } from 'webtorrent';
import { CACHE_DIR, TORRENTS_DIR, ensureDirectories } from './config.js';
import { stateStore } from './state.js';
import {
  extractInfoHashFromInput,
  getExtension,
  getFolderSizeBytes,
  inferSubtitleLanguage,
  isSampleFile,
  isSubtitleFile,
  isVideoFile,
  naturalCompare,
  normalizeTorrentInput,
} from './utils.js';
import type {
  AppSettings,
  BundledSubtitleInfo,
  TorrentFileInfo,
  TorrentStatus,
  TorrentSummary,
} from '../shared/types.js';

interface RawFileMeta {
  name: string;
  path: string;
  length: number;
  offset: number;
  downloaded?: number;
  progress?: number;
}

interface StandbyTorrentEntry {
  infoHash: string;
  name: string;
  magnetURI: string;
  length: number;
  files: RawFileMeta[];
  addedAt: number;
  torrentFilePath: string;
}

interface TorrentMeta {
  addedAt: number;
  error?: string;
  activeVideoFileIndex: number | null;
}

function buildSortedFiles(rawFiles: RawFileMeta[]): {
  files: TorrentFileInfo[];
  videoCount: number;
  subtitleCount: number;
} {
  const mapped: TorrentFileInfo[] = rawFiles.map((f, idx) => {
    const video = isVideoFile(f.name);
    const sub = isSubtitleFile(f.name);
    const sample = video && isSampleFile(f.path, f.length);
    return {
      fileIndex: idx,
      displayOrder: idx,
      name: f.name,
      path: f.path,
      length: f.length,
      downloaded: f.downloaded ?? 0,
      progress: f.progress !== undefined && Number.isFinite(f.progress) ? f.progress : 0,
      isVideo: video,
      isSubtitle: sub,
      isSample: sample,
      extension: getExtension(f.name),
    };
  });

  const sorted = [...mapped].sort((a, b) => {
    const rank = (f: TorrentFileInfo) => {
      if (f.isVideo && !f.isSample) return 0;
      if (f.isVideo && f.isSample) return 1;
      if (f.isSubtitle) return 2;
      return 3;
    };
    const ra = rank(a);
    const rb = rank(b);
    if (ra !== rb) return ra - rb;
    return naturalCompare(a.path, b.path);
  });

  sorted.forEach((f, order) => {
    f.displayOrder = order;
  });

  return {
    files: sorted,
    videoCount: mapped.filter((f) => f.isVideo && !f.isSample).length,
    subtitleCount: mapped.filter((f) => f.isSubtitle).length,
  };
}

class TorrentManager {
  private client: WebTorrent;
  private meta = new Map<string, TorrentMeta>();
  private standby = new Map<string, StandbyTorrentEntry>();
  private activating = new Map<string, Promise<Torrent>>();
  private cleanupHook: ((infoHash: string) => void) | null = null;

  constructor() {
    ensureDirectories();
    this.client = new WebTorrent({
      dht: true,
      lsd: true,
      webSeeds: true,
      tracker: true,
    });

    this.client.on('error', (err) => {
      console.error('[webtorrent] client error:', err);
    });

    this.applySettings(stateStore.getSettings());
  }

  public async init(): Promise<void> {
    ensureDirectories();
    let entries: string[] = [];
    try {
      entries = fs.readdirSync(TORRENTS_DIR).filter((f) => f.toLowerCase().endsWith('.torrent'));
    } catch {
      return;
    }

    let loaded = 0;
    for (const filename of entries) {
      const fullPath = path.join(TORRENTS_DIR, filename);
      try {
        const stat = fs.statSync(fullPath);
        const buf = fs.readFileSync(fullPath);
        const parsed = await parseTorrent(buf);
        if (!parsed.infoHash || !parsed.files || parsed.files.length === 0) continue;
        const hash = parsed.infoHash.toLowerCase();
        this.standby.set(hash, this.buildStandbyEntry(parsed, fullPath, stat.mtimeMs));
        loaded++;
      } catch (err) {
        console.warn(`[torrent-manager] Skipping unreadable saved torrent ${filename}:`, err);
      }
    }

    if (loaded > 0) {
      console.log(`[torrent-manager] Loaded ${loaded} saved torrent(s) in On-Demand Standby`);
    }
  }

  private buildStandbyEntry(
    parsed: ParsedTorrent,
    torrentFilePath: string,
    addedAt: number,
  ): StandbyTorrentEntry {
    const hash = parsed.infoHash.toLowerCase();
    const files: RawFileMeta[] = (parsed.files || []).map((f) => ({
      name: f.name,
      path: f.path,
      length: f.length,
      offset: f.offset,
    }));
    const length =
      typeof parsed.length === 'number'
        ? parsed.length
        : files.reduce((acc, f) => acc + (f.length || 0), 0);
    let magnetURI = `magnet:?xt=urn:btih:${hash}`;
    try {
      magnetURI = toMagnetURI(parsed) || magnetURI;
    } catch {
      // Fallback to bare btih magnet
    }
    return {
      infoHash: hash,
      name: parsed.name || hash,
      magnetURI,
      length,
      files,
      addedAt,
      torrentFilePath,
    };
  }

  private getSavedTorrentPath(infoHash: string): string {
    return path.join(TORRENTS_DIR, `${infoHash.toLowerCase()}.torrent`);
  }

  private hasSavedTorrent(infoHash: string): boolean {
    const hash = infoHash.toLowerCase();
    if (this.standby.has(hash)) return true;
    return fs.existsSync(this.getSavedTorrentPath(hash));
  }

  private saveTorrentFile(infoHash: string, buf: Buffer | Uint8Array): string {
    ensureDirectories();
    const filePath = this.getSavedTorrentPath(infoHash);
    fs.writeFileSync(filePath, buf);
    return filePath;
  }

  public setCleanupHook(fn: (infoHash: string) => void): void {
    this.cleanupHook = fn;
  }

  public applySettings(settings: AppSettings): void {
    const downBps = settings.maxDownloadKbps > 0 ? settings.maxDownloadKbps * 1024 : -1;
    const upBps = settings.maxUploadKbps > 0 ? settings.maxUploadKbps * 1024 : -1;
    try {
      this.client.throttleDownload(downBps);
      this.client.throttleUpload(upBps);
    } catch (err) {
      console.warn('[webtorrent] Failed to apply throttle:', err);
    }
  }

  private findTorrentSync(infoHash: string): Torrent | undefined {
    const target = infoHash.toLowerCase();
    return this.client.torrents.find((t) => t.infoHash && t.infoHash.toLowerCase() === target);
  }

  public getTorrent(infoHash: string): Torrent | undefined {
    return this.findTorrentSync(infoHash);
  }

  public hasTorrent(infoHash: string): boolean {
    const hash = infoHash.toLowerCase();
    return Boolean(this.findTorrentSync(hash) || this.standby.has(hash));
  }

  public getFile(infoHash: string, fileIndex: number): { torrent: Torrent; file: TorrentFile } | null {
    const torrent = this.findTorrentSync(infoHash);
    if (!torrent || !torrent.files || fileIndex < 0 || fileIndex >= torrent.files.length) {
      return null;
    }
    return { torrent, file: torrent.files[fileIndex] };
  }

  public getFileInfo(infoHash: string, fileIndex: number): { name: string; path: string; length: number } | null {
    const live = this.getFile(infoHash, fileIndex);
    if (live) {
      return { name: live.file.name, path: live.file.path, length: live.file.length };
    }
    const sb = this.standby.get(infoHash.toLowerCase());
    if (!sb || fileIndex < 0 || fileIndex >= sb.files.length) return null;
    const f = sb.files[fileIndex];
    return { name: f.name, path: f.path, length: f.length };
  }

  private deselectAllPieces(torrent: Torrent): void {
    if (!torrent.pieces || torrent.pieces.length === 0) return;
    try {
      torrent.deselect(0, torrent.pieces.length - 1);
      for (const f of torrent.files || []) {
        f.deselect();
      }
    } catch {
      // Ignore if torrent destroyed mid-selection
    }
  }

  public async addTorrentFileOnDemand(buffer: Buffer, filename?: string): Promise<TorrentSummary> {
    ensureDirectories();
    const parsed = await parseTorrent(buffer);
    if (!parsed.infoHash) {
      throw new Error(`Invalid .torrent file${filename ? `: ${filename}` : ''}`);
    }
    if (!parsed.files || parsed.files.length === 0) {
      throw new Error(`Torrent contains no files${filename ? `: ${filename}` : ''}`);
    }

    const hash = parsed.infoHash.toLowerCase();
    const torrentFilePath = this.saveTorrentFile(hash, buffer);

    const existingLive = this.findTorrentSync(hash);
    if (existingLive) {
      return this.serializeTorrent(existingLive);
    }

    const existingStandby = this.standby.get(hash);
    const addedAt = existingStandby?.addedAt || Date.now();
    const entry = this.buildStandbyEntry(parsed, torrentFilePath, addedAt);
    this.standby.set(hash, entry);

    stateStore.addRecentTorrent({
      infoHash: hash,
      name: entry.name,
      magnetURI: entry.magnetURI,
    });

    return this.serializeStandby(entry);
  }

  public async addTorrent(
    input: string | Buffer,
    opts?: { onDemand?: boolean },
  ): Promise<TorrentSummary> {
    ensureDirectories();
    const onDemand = opts?.onDemand !== false;

    if (Buffer.isBuffer(input) && onDemand) {
      return this.addTorrentFileOnDemand(input);
    }

    const normalizedInput = typeof input === 'string' ? normalizeTorrentInput(input) : input;

    // Duplicate check for string magnets / infoHashes
    let knownHash: string | null = null;
    if (typeof normalizedInput === 'string') {
      knownHash = extractInfoHashFromInput(normalizedInput);
      if (knownHash) {
        const existingLive = this.findTorrentSync(knownHash);
        if (existingLive) {
          return this.serializeTorrent(existingLive);
        }
        const existingStandby = this.standby.get(knownHash);
        if (existingStandby) {
          if (onDemand) {
            return this.serializeStandby(existingStandby);
          }
          const live = await this.ensureActive(knownHash);
          return this.serializeTorrent(live);
        }
      }
    }

    const targetDir = knownHash ? path.join(CACHE_DIR, knownHash) : CACHE_DIR;
    fs.mkdirSync(targetDir, { recursive: true });

    return new Promise<TorrentSummary>((resolve, reject) => {
      let settled = false;
      let torrent: Torrent;

      const finish = (summary: TorrentSummary) => {
        if (settled) return;
        settled = true;
        resolve(summary);
      };

      const finishFromLive = (t: Torrent) => {
        if (settled) return;
        if (t.infoHash) {
          stateStore.addRecentTorrent({
            infoHash: t.infoHash,
            name: t.name || t.infoHash,
            magnetURI:
              t.magnetURI ||
              (typeof normalizedInput === 'string'
                ? normalizedInput
                : `magnet:?xt=urn:btih:${t.infoHash}`),
          });
        }
        finish(this.serializeTorrent(t));
      };

      const handleError = (err: Error) => {
        if (settled) return;
        settled = true;
        reject(err);
      };

      try {
        torrent = this.client.add(normalizedInput, { path: targetDir });
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        if (/duplicate torrent/i.test(message) && knownHash) {
          const existing = this.findTorrentSync(knownHash);
          if (existing) return finishFromLive(existing);
        }
        return handleError(err instanceof Error ? err : new Error(message));
      }

      const initMeta = (hash: string) => {
        if (!this.meta.has(hash)) {
          this.meta.set(hash, { addedAt: Date.now(), activeVideoFileIndex: null });
        }
      };

      if (torrent.infoHash) {
        initMeta(torrent.infoHash.toLowerCase());
      }

      const onInfoHash = () => {
        initMeta(torrent.infoHash.toLowerCase());
      };

      const onMetadata = () => {
        const hash = torrent.infoHash.toLowerCase();
        initMeta(hash);
        this.deselectAllPieces(torrent);

        // Persist .torrent file so magnets can hibernate and survive restarts
        let savedPath: string | null = null;
        if (torrent.torrentFile && torrent.torrentFile.length > 0) {
          try {
            savedPath = this.saveTorrentFile(hash, torrent.torrentFile);
          } catch (err) {
            console.warn('[torrent-manager] Failed to persist torrentFile:', err);
          }
        }

        stateStore.addRecentTorrent({
          infoHash: hash,
          name: torrent.name || hash,
          magnetURI: torrent.magnetURI,
        });

        if (opts?.onDemand === true && savedPath) {
          void this.hibernateTorrent(hash).then((sb) => {
            if (sb) finish(sb);
            else finishFromLive(torrent);
          });
          return;
        }

        finishFromLive(torrent);
      };

      const onError = (err: Error | string) => {
        const errorObj = typeof err === 'string' ? new Error(err) : err;
        const message = errorObj.message || String(err);
        if (/duplicate torrent/i.test(message)) {
          const match = message.match(/([a-fA-F0-9]{40})/);
          const dupHash = match?.[1]?.toLowerCase() || knownHash;
          if (dupHash) {
            const existing = this.findTorrentSync(dupHash);
            if (existing) return finishFromLive(existing);
          }
        }
        if (torrent.infoHash) {
          const m = this.meta.get(torrent.infoHash.toLowerCase());
          if (m) m.error = message;
        }
        console.error('[webtorrent] torrent error:', message);
        handleError(errorObj);
      };

      torrent.once('infoHash', onInfoHash);
      torrent.once('metadata', onMetadata);
      torrent.once('ready', onMetadata);
      torrent.on('error', onError);

      const timeout = setTimeout(() => {
        if (!settled && torrent.infoHash) {
          initMeta(torrent.infoHash.toLowerCase());
          finishFromLive(torrent);
        } else if (!settled) {
          setTimeout(() => {
            if (!settled) finishFromLive(torrent);
          }, 2000);
        }
      }, 4000);
      timeout.unref?.();

      torrent.once('metadata', () => clearTimeout(timeout));
      torrent.once('ready', () => clearTimeout(timeout));
      torrent.once('error', () => clearTimeout(timeout));
    });
  }

  public async ensureActive(infoHash: string): Promise<Torrent> {
    const hash = infoHash.toLowerCase();

    const inflight = this.activating.get(hash);
    if (inflight) return inflight;

    const promise = this._ensureActiveInternal(hash).finally(() => {
      this.activating.delete(hash);
    });
    this.activating.set(hash, promise);
    return promise;
  }

  private async _ensureActiveInternal(hash: string): Promise<Torrent> {
    const settings = stateStore.getSettings();
    if (settings.singleActiveStream) {
      await this.standbyOtherTorrents(hash);
    }

    const existing = this.findTorrentSync(hash);
    if (existing) {
      if (existing.paused) {
        try {
          existing.resume();
        } catch {
          // Ignore
        }
      }
      if (existing.files && existing.files.length > 0) {
        return existing;
      }
      await new Promise<void>((resolve) => {
        const done = () => resolve();
        existing.once('metadata', done);
        existing.once('ready', done);
        const t = setTimeout(done, 8000);
        t.unref?.();
        existing.once('metadata', () => clearTimeout(t));
        existing.once('ready', () => clearTimeout(t));
      });
      return existing;
    }

    const standbyEntry = this.standby.get(hash);
    if (!standbyEntry) {
      throw new Error('Torrent not found');
    }

    if (!fs.existsSync(standbyEntry.torrentFilePath)) {
      throw new Error('Saved .torrent file missing from library');
    }

    const buf = fs.readFileSync(standbyEntry.torrentFilePath);
    const targetDir = path.join(CACHE_DIR, hash);
    fs.mkdirSync(targetDir, { recursive: true });

    const torrent = await new Promise<Torrent>((resolve, reject) => {
      let settled = false;
      let t: Torrent;
      try {
        t = this.client.add(buf, { path: targetDir });
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        if (/duplicate torrent/i.test(msg)) {
          const dup = this.findTorrentSync(hash);
          if (dup) return resolve(dup);
        }
        return reject(err instanceof Error ? err : new Error(msg));
      }

      this.meta.set(hash, {
        addedAt: standbyEntry.addedAt,
        activeVideoFileIndex: null,
      });

      const finish = () => {
        if (settled) return;
        settled = true;
        this.deselectAllPieces(t);
        resolve(t);
      };

      const fail = (err: Error | string) => {
        if (settled) return;
        settled = true;
        reject(typeof err === 'string' ? new Error(err) : err);
      };

      if (t.ready || (t.files && t.files.length > 0)) {
        finish();
        return;
      }

      t.once('metadata', finish);
      t.once('ready', finish);
      t.once('error', fail);

      const timer = setTimeout(() => {
        if (!settled) {
          if (t.files && t.files.length > 0) finish();
          else fail(new Error('Timed out activating torrent from standby'));
        }
      }, 10000);
      timer.unref?.();
      t.once('metadata', () => clearTimeout(timer));
      t.once('ready', () => clearTimeout(timer));
      t.once('error', () => clearTimeout(timer));
    });

    return torrent;
  }

  public async hibernateTorrent(infoHash: string): Promise<TorrentSummary | null> {
    const hash = infoHash.toLowerCase();
    if (this.cleanupHook) {
      this.cleanupHook(hash);
    }

    const torrent = this.findTorrentSync(hash);
    if (!torrent) {
      const sb = this.standby.get(hash);
      return sb ? this.serializeStandby(sb) : null;
    }

    const hasMetadata = Boolean(torrent.files && torrent.files.length > 0);
    if (!hasMetadata) {
      return this.serializeTorrent(torrent);
    }

    const savedPath = this.getSavedTorrentPath(hash);
    if (!fs.existsSync(savedPath)) {
      if (torrent.torrentFile && torrent.torrentFile.length > 0) {
        try {
          this.saveTorrentFile(hash, torrent.torrentFile);
        } catch (err) {
          console.warn('[torrent-manager] Failed to persist torrent before hibernate:', err);
          return this.serializeTorrent(torrent);
        }
      } else {
        // Cannot hibernate without a saved .torrent file
        return this.serializeTorrent(torrent);
      }
    }

    const m = this.meta.get(hash);
    const existingSb = this.standby.get(hash);
    const addedAt = m?.addedAt || existingSb?.addedAt || Date.now();

    const files: RawFileMeta[] = torrent.files.map((f) => ({
      name: f.name,
      path: f.path,
      length: f.length,
      offset: f.offset,
    }));

    const entry: StandbyTorrentEntry = {
      infoHash: hash,
      name: torrent.name || existingSb?.name || hash,
      magnetURI: torrent.magnetURI || existingSb?.magnetURI || `magnet:?xt=urn:btih:${hash}`,
      length: torrent.length || files.reduce((acc, f) => acc + f.length, 0),
      files,
      addedAt,
      torrentFilePath: savedPath,
    };
    this.standby.set(hash, entry);

    // Stop all peer connections while keeping buffered cache on disk
    await new Promise<void>((resolve) => {
      try {
        this.client.remove(torrent, { destroyStore: false }, () => resolve());
      } catch {
        resolve();
      }
    });

    this.meta.delete(hash);
    return this.serializeStandby(entry);
  }

  public async standbyOtherTorrents(exceptInfoHash: string): Promise<void> {
    const target = exceptInfoHash.toLowerCase();
    const others = this.client.torrents
      .filter((t) => t.infoHash && t.infoHash.toLowerCase() !== target)
      .filter((t) => t.files && t.files.length > 0)
      .map((t) => t.infoHash.toLowerCase());

    for (const otherHash of others) {
      await this.hibernateTorrent(otherHash);
    }
  }

  public prioritizeFileForStreaming(infoHash: string, fileIndex: number, byteOffset = 0): void {
    const entry = this.getFile(infoHash, fileIndex);
    if (!entry) return;
    const { torrent, file } = entry;
    if (!torrent.pieces || torrent.pieces.length === 0 || !torrent.pieceLength) return;

    const hash = torrent.infoHash.toLowerCase();
    const m = this.meta.get(hash);
    const maxPiece = torrent.pieces.length - 1;
    const clamp = (p: number) => Math.max(0, Math.min(maxPiece, p));

    const fileStartPiece = clamp(Math.floor(file.offset / torrent.pieceLength));
    const fileEndPiece = clamp(
      Math.floor((file.offset + Math.max(0, file.length - 1)) / torrent.pieceLength),
    );

    try {
      if (m && m.activeVideoFileIndex !== fileIndex && isVideoFile(file.name)) {
        torrent.deselect(0, maxPiece);
        for (const f of torrent.files) {
          if (isVideoFile(f.name)) f.deselect();
        }
        m.activeVideoFileIndex = fileIndex;
      }

      if (file.length <= 0) return;

      // 1. Header: first min(5MB, file.length)
      const headerBytes = Math.min(5 * 1024 * 1024, file.length);
      const headerEndPiece = clamp(
        Math.floor((file.offset + Math.max(0, headerBytes - 1)) / torrent.pieceLength),
      );
      torrent.select(fileStartPiece, headerEndPiece, 10);

      // 2. Footer: last min(6MB, file.length) (critical for MP4 moov atom & MKV Cues)
      const footerBytes = Math.min(6 * 1024 * 1024, file.length);
      const footerStartOffset = Math.max(file.offset, file.offset + file.length - footerBytes);
      const footerStartPiece = clamp(Math.floor(footerStartOffset / torrent.pieceLength));
      torrent.select(footerStartPiece, fileEndPiece, 10);

      // 3. Sequential lookahead window: ~32MB from byteOffset
      const clampedOffset = Math.max(0, Math.min(byteOffset, Math.max(0, file.length - 1)));
      const windowStartPiece = clamp(Math.floor((file.offset + clampedOffset) / torrent.pieceLength));
      const windowEndByte = Math.min(
        file.offset + file.length - 1,
        file.offset + clampedOffset + 32 * 1024 * 1024,
      );
      const windowEndPiece = clamp(Math.floor(windowEndByte / torrent.pieceLength));
      torrent.select(windowStartPiece, windowEndPiece, 8);

      // 4. Mark immediate next few pieces critical for fast playback start / seek
      const criticalEnd = Math.min(windowEndPiece, windowStartPiece + 4);
      torrent.critical(windowStartPiece, criticalEnd);

      // When starting from the beginning, also mark tail pieces critical so moov/Cues arrive promptly
      if (clampedOffset === 0) {
        torrent.critical(Math.max(footerStartPiece, fileEndPiece - 3), fileEndPiece);
      }
    } catch {
      // Ignore if torrent destroyed concurrently
    }
  }

  public createFileStream(
    infoHash: string,
    fileIndex: number,
    range?: { start: number; end: number },
  ): Readable | null {
    const entry = this.getFile(infoHash, fileIndex);
    if (!entry) return null;
    this.prioritizeFileForStreaming(infoHash, fileIndex, range?.start ?? 0);
    return entry.file.createReadStream(range);
  }

  public async readFileBuffer(
    infoHash: string,
    fileIndex: number,
    timeoutMs = 15000,
  ): Promise<Buffer> {
    const entry = this.getFile(infoHash, fileIndex);
    if (!entry) throw new Error('File not found');
    const { torrent, file } = entry;

    if (torrent.pieces && torrent.pieces.length > 0 && torrent.pieceLength) {
      const startPiece = Math.max(0, Math.floor(file.offset / torrent.pieceLength));
      const endPiece = Math.min(
        torrent.pieces.length - 1,
        Math.floor((file.offset + Math.max(0, file.length - 1)) / torrent.pieceLength),
      );
      torrent.select(startPiece, endPiece, 10);
      torrent.critical(startPiece, endPiece);
    }

    let timer: NodeJS.Timeout | undefined;
    try {
      const ab = await Promise.race([
        file.arrayBuffer(),
        new Promise<ArrayBuffer>((_, reject) => {
          timer = setTimeout(() => reject(new Error('Timed out reading file from torrent')), timeoutMs);
        }),
      ]);
      return Buffer.from(ab);
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  public getBundledSubtitles(infoHash: string, videoFileIndex: number): BundledSubtitleInfo[] {
    const hash = infoHash.toLowerCase();
    const live = this.getFile(hash, videoFileIndex);
    let files: Array<{ name: string; path: string }> | null = null;
    let videoFile: { name: string; path: string } | null = null;

    if (live) {
      files = live.torrent.files;
      videoFile = live.file;
    } else {
      const sb = this.standby.get(hash);
      if (sb && videoFileIndex >= 0 && videoFileIndex < sb.files.length) {
        files = sb.files;
        videoFile = sb.files[videoFileIndex];
      }
    }

    if (!files || !videoFile) return [];

    const videoBase = path.basename(videoFile.name, path.extname(videoFile.name)).toLowerCase();
    const videoDir = path.dirname(videoFile.path).toLowerCase();

    const subs: Array<BundledSubtitleInfo & { score: number }> = [];
    files.forEach((f, idx) => {
      if (!isSubtitleFile(f.name)) return;
      const subDir = path.dirname(f.path).toLowerCase();
      const subBase = path.basename(f.name, path.extname(f.name)).toLowerCase();

      let score = 0;
      if (
        subBase === videoBase ||
        subBase.startsWith(`${videoBase}.`) ||
        subBase.startsWith(`${videoBase}_`) ||
        subBase.startsWith(`${videoBase}-`)
      ) {
        score += 100;
      }
      if (subDir === videoDir) {
        score += 30;
      } else if (subDir.includes('sub') && subDir.startsWith(videoDir)) {
        score += 20;
      }

      subs.push({
        fileIndex: idx,
        name: f.name,
        path: f.path,
        language: inferSubtitleLanguage(f.name),
        extension: getExtension(f.name),
        score,
      });
    });

    subs.sort((a, b) => {
      if (b.score !== a.score) return b.score - a.score;
      return naturalCompare(a.path, b.path);
    });

    return subs.map(({ score: _score, ...rest }) => rest);
  }

  public pauseTorrent(infoHash: string): TorrentSummary | null {
    const torrent = this.findTorrentSync(infoHash);
    if (!torrent) {
      const sb = this.standby.get(infoHash.toLowerCase());
      return sb ? this.serializeStandby(sb) : null;
    }
    try {
      torrent.pause();
    } catch (err) {
      console.warn('[webtorrent] pause error:', err);
    }
    return this.serializeTorrent(torrent);
  }

  public resumeTorrent(infoHash: string): TorrentSummary | null {
    const torrent = this.findTorrentSync(infoHash);
    if (!torrent) return null;
    try {
      torrent.resume();
    } catch (err) {
      console.warn('[webtorrent] resume error:', err);
    }
    return this.serializeTorrent(torrent);
  }

  public async removeTorrent(infoHash: string, deleteFiles = true): Promise<boolean> {
    const hash = infoHash.toLowerCase();
    const torrent = this.findTorrentSync(hash);
    const hadStandby = this.standby.delete(hash);

    if (this.cleanupHook) {
      this.cleanupHook(hash);
    }

    const storedPath = torrent?.path;
    if (torrent) {
      await new Promise<void>((resolve) => {
        try {
          this.client.remove(torrent, { destroyStore: deleteFiles }, () => resolve());
        } catch {
          resolve();
        }
      });
    }

    this.meta.delete(hash);

    // Always delete saved .torrent metadata file when user explicitly removes from library
    try {
      fs.rmSync(this.getSavedTorrentPath(hash), { force: true });
    } catch {
      // Ignore
    }

    if (deleteFiles) {
      const candidateDirs = new Set<string>([path.join(CACHE_DIR, hash)]);
      if (storedPath && storedPath.startsWith(CACHE_DIR) && storedPath !== CACHE_DIR) {
        candidateDirs.add(storedPath);
      }
      for (const dir of candidateDirs) {
        try {
          fs.rmSync(dir, { recursive: true, force: true });
        } catch {
          // Ignore cleanup errors
        }
      }
    }

    return Boolean(torrent || hadStandby);
  }

  public async clearAllCache(keepLibrary = false): Promise<void> {
    if (keepLibrary) {
      // Hibernate all active torrents first so handles release cleanly
      const activeHashes = this.client.torrents.map((t) => t.infoHash).filter(Boolean);
      for (const hash of activeHashes) {
        const res = await this.hibernateTorrent(hash);
        // If a cold magnet couldn't hibernate (no metadata yet), remove it cleanly
        if (res && res.status !== 'standby') {
          await this.removeTorrent(hash, true);
        }
      }
      try {
        const entries = fs.readdirSync(CACHE_DIR);
        for (const entry of entries) {
          fs.rmSync(path.join(CACHE_DIR, entry), { recursive: true, force: true });
        }
      } catch {
        // Ignore
      }
      ensureDirectories();
      return;
    }

    // Full wipe: remove all live & standby torrents and clear both cache + torrents folders
    const liveHashes = this.client.torrents.map((t) => t.infoHash).filter(Boolean);
    for (const hash of liveHashes) {
      await this.removeTorrent(hash, true);
    }
    this.standby.clear();
    this.meta.clear();

    for (const dir of [CACHE_DIR, TORRENTS_DIR]) {
      try {
        const entries = fs.readdirSync(dir);
        for (const entry of entries) {
          fs.rmSync(path.join(dir, entry), { recursive: true, force: true });
        }
      } catch {
        // Ignore
      }
    }
    ensureDirectories();
  }

  public getCacheSizeBytes(): number {
    return getFolderSizeBytes(CACHE_DIR);
  }

  private serializeStandby(entry: StandbyTorrentEntry): TorrentSummary {
    const { files, videoCount, subtitleCount } = buildSortedFiles(entry.files);
    return {
      infoHash: entry.infoHash,
      name: entry.name,
      magnetURI: entry.magnetURI,
      status: 'standby',
      hasSavedTorrent: true,
      metadataReady: true,
      paused: false,
      progress: 0,
      downloaded: 0,
      uploaded: 0,
      length: entry.length,
      downloadSpeed: 0,
      uploadSpeed: 0,
      numPeers: 0,
      ratio: 0,
      timeRemaining: 0,
      videoCount,
      subtitleCount,
      files,
      addedAt: entry.addedAt,
    };
  }

  public serializeTorrent(torrent: Torrent): TorrentSummary {
    const hash = (torrent.infoHash || '').toLowerCase();
    const m = this.meta.get(hash);
    const rawFiles: RawFileMeta[] = (torrent.files || []).map((f) => ({
      name: f.name,
      path: f.path,
      length: f.length,
      offset: f.offset,
      downloaded: f.downloaded || 0,
      progress: Number.isFinite(f.progress) ? f.progress : 0,
    }));

    const { files, videoCount, subtitleCount } = buildSortedFiles(rawFiles);
    const metadataReady = rawFiles.length > 0;
    const status: TorrentStatus = !metadataReady
      ? 'loading'
      : torrent.paused
        ? 'paused'
        : 'active';

    return {
      infoHash: hash,
      name: torrent.name || hash || 'Loading metadata…',
      magnetURI: torrent.magnetURI || '',
      status,
      hasSavedTorrent: this.hasSavedTorrent(hash),
      metadataReady,
      paused: Boolean(torrent.paused),
      progress: Number.isFinite(torrent.progress) ? torrent.progress : 0,
      downloaded: torrent.downloaded || 0,
      uploaded: torrent.uploaded || 0,
      length: torrent.length || 0,
      downloadSpeed: torrent.downloadSpeed || 0,
      uploadSpeed: torrent.uploadSpeed || 0,
      numPeers: torrent.numPeers || 0,
      ratio: Number.isFinite(torrent.ratio) ? torrent.ratio : 0,
      timeRemaining: Number.isFinite(torrent.timeRemaining) ? torrent.timeRemaining : 0,
      videoCount,
      subtitleCount,
      files,
      addedAt: m?.addedAt || this.standby.get(hash)?.addedAt || Date.now(),
      error: m?.error,
    };
  }

  public getAllSummaries(): TorrentSummary[] {
    const liveMap = new Map<string, TorrentSummary>();
    for (const t of this.client.torrents) {
      if (!t.infoHash) continue;
      const hash = t.infoHash.toLowerCase();
      liveMap.set(hash, this.serializeTorrent(t));
    }

    const combined: TorrentSummary[] = [...liveMap.values()];
    for (const [hash, sb] of this.standby.entries()) {
      if (!liveMap.has(hash)) {
        combined.push(this.serializeStandby(sb));
      }
    }

    const statusRank = (s: TorrentStatus) => {
      if (s === 'active') return 0;
      if (s === 'loading') return 1;
      if (s === 'paused') return 2;
      return 3;
    };

    return combined.sort((a, b) => {
      const ra = statusRank(a.status);
      const rb = statusRank(b.status);
      if (ra !== rb) return ra - rb;
      return b.addedAt - a.addedAt;
    });
  }

  public getCounts(): { activeTorrents: number; standbyTorrents: number } {
    const liveHashes = new Set<string>();
    for (const t of this.client.torrents) {
      if (t.infoHash) liveHashes.add(t.infoHash.toLowerCase());
    }
    let standbyTorrents = 0;
    for (const hash of this.standby.keys()) {
      if (!liveHashes.has(hash)) standbyTorrents++;
    }
    return {
      activeTorrents: liveHashes.size,
      standbyTorrents,
    };
  }

  public getStats() {
    const torrents = this.getAllSummaries();
    const totalDownloadSpeed = torrents.reduce((acc, t) => acc + t.downloadSpeed, 0);
    const totalUploadSpeed = torrents.reduce((acc, t) => acc + t.uploadSpeed, 0);
    const totalPeers = torrents.reduce((acc, t) => acc + t.numPeers, 0);
    return {
      torrents,
      cacheSizeBytes: this.getCacheSizeBytes(),
      totalDownloadSpeed,
      totalUploadSpeed,
      totalPeers,
    };
  }

  public async destroy(): Promise<void> {
    await new Promise<void>((resolve) => {
      try {
        this.client.destroy(() => resolve());
      } catch {
        resolve();
      }
    });
  }
}

export const torrentManager = new TorrentManager();
