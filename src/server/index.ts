import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import express, { type Request, type Response } from 'express';
import cors from 'cors';
import multer from 'multer';
import mime from 'mime';
import rangeParser from 'range-parser';
import { CLIENT_DIST_DIR, FFPROBE_PATH, HOST, PORT, ensureDirectories } from './config.js';
import { stateStore } from './state.js';
import { torrentManager } from './torrent-manager.js';
import { clearProbeCacheForTorrent, getCachedProbe, probeMedia } from './media-probe.js';
import {
  detectHardwareEncoder,
  getActiveTranscodeCount,
  getHardwareEncoder,
  isFfmpegAvailable,
  killAllProcesses,
  killProcessesForTorrent,
  streamTranscoded,
} from './transcoder.js';
import {
  clearSubtitleCacheForTorrent,
  getBundledSubtitleVtt,
  serveEmbeddedSubtitleVtt,
} from './subtitles.js';
import { getLanUrls, sanitizeFilename } from './utils.js';
import type { BatchAddResponse, StreamMode, TorrentSummary, VideoQuality } from '../shared/types.js';

ensureDirectories();

torrentManager.setCleanupHook((infoHash) => {
  killProcessesForTorrent(infoHash);
  clearProbeCacheForTorrent(infoHash);
  clearSubtitleCacheForTorrent(infoHash);
});

const app = express();
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 25 * 1024 * 1024 },
});

app.use(cors());
app.use(express.json({ limit: '2mb' }));

const internalBaseUrl = `http://127.0.0.1:${PORT}`;

function checkFfprobe(): boolean {
  try {
    const res = spawnSync(FFPROBE_PATH, ['-version'], { stdio: 'ignore', timeout: 3000 });
    return res.status === 0;
  } catch {
    return false;
  }
}

const ffprobeAvailable = checkFfprobe();

// Handle unexpected stream aborts safely without crashing
process.on('uncaughtException', (err) => {
  const code = (err as NodeJS.ErrnoException).code;
  if (code === 'EPIPE' || code === 'ECONNRESET' || code === 'ERR_STREAM_PREMATURE_CLOSE') {
    return;
  }
  console.error('[server] uncaughtException:', err);
});

process.on('unhandledRejection', (reason) => {
  console.error('[server] unhandledRejection:', reason);
});

// ---- Health ----
app.get('/api/health', (_req, res) => {
  const counts = torrentManager.getCounts();
  res.json({
    ok: true,
    ffmpeg: isFfmpegAvailable(),
    ffprobe: ffprobeAvailable,
    hardwareEncoder: getHardwareEncoder(),
    activeTranscodes: getActiveTranscodeCount(),
    activeTorrents: counts.activeTorrents,
    standbyTorrents: counts.standbyTorrents,
    lanUrls: getLanUrls(PORT),
    port: PORT,
  });
});

// ---- Torrents CRUD ----
app.get('/api/torrents', (_req, res) => {
  res.json({
    torrents: torrentManager.getAllSummaries(),
    cacheSizeBytes: torrentManager.getCacheSizeBytes(),
    recentTorrents: stateStore.getRecentTorrents(),
  });
});

app.post('/api/torrents', upload.single('torrent'), async (req: Request, res: Response) => {
  try {
    if (req.file?.buffer) {
      const summary = await torrentManager.addTorrent(req.file.buffer, { onDemand: true });
      res.status(201).json(summary);
      return;
    }

    const rawMagnet = typeof req.body?.magnet === 'string' ? req.body.magnet.trim() : '';
    if (!rawMagnet) {
      res.status(400).json({ error: 'Provide a magnet link, 40-char infoHash, or .torrent file.' });
      return;
    }
    if (!rawMagnet.startsWith('magnet:?') && !/^[a-fA-F0-9]{40}$/.test(rawMagnet)) {
      res.status(400).json({ error: 'Invalid magnet link or infoHash format.' });
      return;
    }

    const summary = await torrentManager.addTorrent(rawMagnet, { onDemand: false });
    res.status(201).json(summary);
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Failed to add torrent';
    res.status(500).json({ error: message });
  }
});

app.post('/api/torrents/batch', upload.array('torrents', 50), async (req: Request, res: Response) => {
  const added: TorrentSummary[] = [];
  const errors: Array<{ name: string; error: string }> = [];

  const uploadedFiles = Array.isArray(req.files) ? req.files : [];
  if (uploadedFiles.length > 0) {
    for (const file of uploadedFiles) {
      try {
        const summary = await torrentManager.addTorrentFileOnDemand(file.buffer, file.originalname);
        added.push(summary);
      } catch (err) {
        errors.push({
          name: file.originalname || 'unknown.torrent',
          error: err instanceof Error ? err.message : 'Failed to parse .torrent file',
        });
      }
    }
    const payload: BatchAddResponse = { added, errors };
    res.status(201).json(payload);
    return;
  }

  const rawMagnets = Array.isArray(req.body?.magnets) ? (req.body.magnets as unknown[]) : [];
  if (rawMagnets.length === 0) {
    res.status(400).json({ error: 'Provide .torrent files or a non-empty magnets array.' });
    return;
  }

  for (const item of rawMagnets.slice(0, 50)) {
    const magnet = typeof item === 'string' ? item.trim() : '';
    if (!magnet) continue;
    if (!magnet.startsWith('magnet:?') && !/^[a-fA-F0-9]{40}$/.test(magnet)) {
      errors.push({ name: magnet.slice(0, 48), error: 'Invalid magnet link or infoHash format.' });
      continue;
    }
    try {
      const summary = await torrentManager.addTorrent(magnet, { onDemand: true });
      added.push(summary);
    } catch (err) {
      errors.push({
        name: magnet.slice(0, 48),
        error: err instanceof Error ? err.message : 'Failed to add magnet',
      });
    }
  }

  const payload: BatchAddResponse = { added, errors };
  res.status(201).json(payload);
});

app.post('/api/torrents/:infoHash/activate', async (req, res) => {
  try {
    const torrent = await torrentManager.ensureActive(req.params.infoHash);
    res.json(torrentManager.serializeTorrent(torrent));
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Failed to activate torrent';
    res.status(404).json({ error: message });
  }
});

app.post('/api/torrents/:infoHash/standby', async (req, res) => {
  try {
    const summary = await torrentManager.hibernateTorrent(req.params.infoHash);
    if (!summary) {
      res.status(404).json({ error: 'Torrent not found' });
      return;
    }
    res.json(summary);
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Failed to put torrent on standby';
    res.status(500).json({ error: message });
  }
});

app.delete('/api/torrents/:infoHash', async (req, res) => {
  const { infoHash } = req.params;
  const queryDelete = req.query.deleteFiles;
  const deleteFiles =
    typeof queryDelete === 'string'
      ? queryDelete !== 'false' && queryDelete !== '0'
      : stateStore.getSettings().autoCleanupOnRemove;

  await torrentManager.removeTorrent(infoHash, deleteFiles);
  res.json({
    ok: true,
    deletedFiles: deleteFiles,
    cacheSizeBytes: torrentManager.getCacheSizeBytes(),
  });
});

app.post('/api/torrents/:infoHash/pause', (req, res) => {
  const summary = torrentManager.pauseTorrent(req.params.infoHash);
  if (!summary) {
    res.status(404).json({ error: 'Torrent not found' });
    return;
  }
  res.json(summary);
});

app.post('/api/torrents/:infoHash/resume', (req, res) => {
  const summary = torrentManager.resumeTorrent(req.params.infoHash);
  if (!summary) {
    res.status(404).json({ error: 'Torrent not found' });
    return;
  }
  res.json(summary);
});

// ---- Media Probe ----
app.get('/api/torrents/:infoHash/files/:fileIndex/probe', async (req, res) => {
  const infoHash = req.params.infoHash;
  const fileIndex = Number(req.params.fileIndex);
  if (!Number.isInteger(fileIndex) || fileIndex < 0) {
    res.status(400).json({ error: 'Invalid file index' });
    return;
  }
  try {
    await torrentManager.ensureActive(infoHash);
    const result = await probeMedia(infoHash, fileIndex, internalBaseUrl);
    res.json(result);
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Probe failed';
    res.status(502).json({ error: message });
  }
});

// ---- Direct HTTP Range Streaming ----
async function handleDirectStream(req: Request, res: Response, isHead: boolean): Promise<void> {
  const infoHash = String(req.params.infoHash || '');
  const fileIndex = Number(req.params.fileIndex);
  if (!Number.isInteger(fileIndex) || fileIndex < 0) {
    res.status(400).json({ error: 'Invalid file index' });
    return;
  }

  try {
    await torrentManager.ensureActive(infoHash);
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Torrent not found';
    res.status(404).json({ error: message });
    return;
  }

  const entry = torrentManager.getFile(infoHash, fileIndex);
  if (!entry) {
    res.status(404).json({ error: 'File not found' });
    return;
  }

  const { file } = entry;
  const fileSize = file.length;
  const contentType = mime.getType(file.name) || 'application/octet-stream';

  res.setHeader('Accept-Ranges', 'bytes');
  res.setHeader('Content-Type', contentType);
  res.setHeader('Cache-Control', 'no-cache');

  if (fileSize === 0) {
    res.status(200).setHeader('Content-Length', 0).end();
    return;
  }

  const rangeHeader = req.headers.range;
  let start = 0;
  let end = fileSize - 1;

  if (rangeHeader) {
    const parsed = rangeParser(fileSize, rangeHeader);
    if (parsed === -1 || parsed === -2) {
      res.status(416).setHeader('Content-Range', `bytes */${fileSize}`).end();
      return;
    }
    if (Array.isArray(parsed) && parsed.length > 0) {
      start = parsed[0].start;
      end = parsed[0].end;
      res.status(206);
      res.setHeader('Content-Range', `bytes ${start}-${end}/${fileSize}`);
      res.setHeader('Content-Length', end - start + 1);
    } else {
      res.status(200);
      res.setHeader('Content-Length', fileSize);
    }
  } else {
    res.status(200);
    res.setHeader('Content-Length', fileSize);
  }

  if (isHead) {
    res.end();
    return;
  }

  const stream = torrentManager.createFileStream(infoHash, fileIndex, { start, end });
  if (!stream) {
    res.status(404).end();
    return;
  }

  let destroyed = false;
  const destroyStream = () => {
    if (destroyed) return;
    destroyed = true;
    try {
      stream.destroy();
    } catch {
      // Ignore
    }
  };

  req.on('close', destroyStream);
  res.on('close', destroyStream);
  res.on('error', destroyStream);
  stream.on('error', () => {
    destroyStream();
    if (!res.writableEnded) res.end();
  });

  stream.pipe(res);
}

app.head('/api/stream/:infoHash/:fileIndex', (req, res) => void handleDirectStream(req, res, true));
app.get('/api/stream/:infoHash/:fileIndex', (req, res) => void handleDirectStream(req, res, false));

// ---- External Player .m3u Playlist ----
app.get('/api/stream/:infoHash/:fileIndex/playlist.m3u', (req, res) => {
  const { infoHash } = req.params;
  const fileIndex = Number(req.params.fileIndex);
  const fileInfo = torrentManager.getFileInfo(infoHash, fileIndex);
  if (!fileInfo) {
    res.status(404).json({ error: 'File not found' });
    return;
  }
  const host = req.get('host') || `127.0.0.1:${PORT}`;
  const protocol = req.protocol || 'http';
  const streamUrl = `${protocol}://${host}/api/stream/${infoHash.toLowerCase()}/${fileIndex}`;
  const title = fileInfo.name;
  const safeBase = sanitizeFilename(path.basename(title, path.extname(title)));

  res.setHeader('Content-Type', 'audio/x-mpegurl; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="${safeBase}.m3u"`);
  res.send(`#EXTM3U\n#EXTINF:-1,${title}\n${streamUrl}\n`);
});

// ---- FFmpeg Remux / Transcode Stream ----
app.get('/api/transcode/:infoHash/:fileIndex', async (req, res) => {
  const infoHash = req.params.infoHash;
  const fileIndex = Number(req.params.fileIndex);
  try {
    await torrentManager.ensureActive(infoHash);
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Torrent not found';
    res.status(404).json({ error: message });
    return;
  }
  const entry = torrentManager.getFile(infoHash, fileIndex);
  if (!entry) {
    res.status(404).json({ error: 'File not found' });
    return;
  }

  const start = Math.max(0, Number(req.query.start) || 0);
  const audioTrackRaw = req.query.audioTrack;
  const audioTrack =
    typeof audioTrackRaw === 'string' && audioTrackRaw !== '' && Number.isInteger(Number(audioTrackRaw))
      ? Number(audioTrackRaw)
      : undefined;

  const settings = stateStore.getSettings();
  const modeParam = String(req.query.mode || 'transcode');
  const mode: StreamMode = modeParam === 'remux' ? 'remux' : 'transcode';

  const qualityParam = String(req.query.quality || settings.defaultQuality);
  const quality: VideoQuality =
    qualityParam === '720p' || qualityParam === '1080p' ? qualityParam : 'original';

  // Estimate byte offset proportionally if duration is known to hint piece prioritization
  const cachedProbe = getCachedProbe(infoHash, fileIndex);
  let seekByteHint = 0;
  if (start > 0) {
    if (cachedProbe && cachedProbe.duration > 0) {
      const ratio = Math.max(0, Math.min(0.98, start / cachedProbe.duration));
      seekByteHint = Math.floor(entry.file.length * ratio);
    } else {
      seekByteHint = Math.floor(entry.file.length * 0.05);
    }
  }
  torrentManager.prioritizeFileForStreaming(infoHash, fileIndex, seekByteHint);

  streamTranscoded(req, res, {
    infoHash,
    fileIndex,
    internalBaseUrl,
    start,
    audioTrack,
    mode,
    quality,
    preferHardware: settings.preferHardwareTranscode,
  });
});

// ---- Subtitles ----
app.get('/api/subtitles/:infoHash/file/:subFileIndex', async (req, res) => {
  const infoHash = req.params.infoHash;
  const subFileIndex = Number(req.params.subFileIndex);
  if (!Number.isInteger(subFileIndex) || subFileIndex < 0) {
    res.status(400).json({ error: 'Invalid subtitle file index' });
    return;
  }
  try {
    await torrentManager.ensureActive(infoHash);
    const vtt = await getBundledSubtitleVtt(infoHash, subFileIndex);
    res.setHeader('Content-Type', 'text/vtt; charset=utf-8');
    res.setHeader('Cache-Control', 'private, max-age=3600');
    res.send(vtt);
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Failed to load subtitle';
    res.status(502).json({ error: message });
  }
});

app.get('/api/subtitles/:infoHash/:fileIndex/embedded/:streamIndex', async (req, res) => {
  const infoHash = req.params.infoHash;
  const fileIndex = Number(req.params.fileIndex);
  const streamIndex = Number(req.params.streamIndex);
  if (!Number.isInteger(fileIndex) || !Number.isInteger(streamIndex) || fileIndex < 0 || streamIndex < 0) {
    res.status(400).json({ error: 'Invalid track index' });
    return;
  }
  try {
    await torrentManager.ensureActive(infoHash);
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Torrent not found';
    res.status(404).json({ error: message });
    return;
  }
  if (!torrentManager.getFile(infoHash, fileIndex)) {
    res.status(404).json({ error: 'File not found' });
    return;
  }
  serveEmbeddedSubtitleVtt(req, res, {
    infoHash,
    fileIndex,
    streamIndex,
    internalBaseUrl,
  });
});

// ---- SSE Live Events ----
const sseClients = new Set<Response>();

app.get('/api/events', (req, res) => {
  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('X-Accel-Buffering', 'no');
  res.flushHeaders?.();

  sseClients.add(res);

  // Send immediate snapshot
  try {
    res.write(`data: ${JSON.stringify(torrentManager.getStats())}\n\n`);
  } catch {
    sseClients.delete(res);
  }

  req.on('close', () => {
    sseClients.delete(res);
  });
});

const sseInterval = setInterval(() => {
  if (sseClients.size === 0) return;
  const payload = `data: ${JSON.stringify(torrentManager.getStats())}\n\n`;
  for (const client of [...sseClients]) {
    try {
      client.write(payload);
    } catch {
      sseClients.delete(client);
    }
  }
}, 1000);
sseInterval.unref?.();

// ---- State, Settings, History, Cache ----
app.get('/api/state', (_req, res) => {
  res.json({
    settings: stateStore.getSettings(),
    watchProgress: stateStore.getWatchProgress(),
    recentTorrents: stateStore.getRecentTorrents(),
    cacheSizeBytes: torrentManager.getCacheSizeBytes(),
  });
});

app.patch('/api/settings', (req, res) => {
  const updated = stateStore.updateSettings(req.body || {});
  torrentManager.applySettings(updated);
  res.json(updated);
});

app.post('/api/history', (req, res) => {
  const { infoHash, fileIndex, fileName, torrentName, currentTime, duration } = req.body || {};
  if (!infoHash || !Number.isInteger(Number(fileIndex))) {
    res.status(400).json({ error: 'infoHash and fileIndex are required' });
    return;
  }
  const record = stateStore.upsertWatchProgress({
    infoHash: String(infoHash),
    fileIndex: Number(fileIndex),
    fileName: String(fileName || ''),
    torrentName: String(torrentName || ''),
    currentTime: Math.max(0, Number(currentTime) || 0),
    duration: Math.max(0, Number(duration) || 0),
  });
  res.json(record);
});

app.delete('/api/cache', async (req, res) => {
  const keepLibrary = req.query.keepLibrary === 'true' || req.query.keepLibrary === '1';
  killAllProcesses();
  await torrentManager.clearAllCache(keepLibrary);
  res.json({
    ok: true,
    keepLibrary,
    cacheSizeBytes: torrentManager.getCacheSizeBytes(),
    torrents: torrentManager.getAllSummaries(),
  });
});

// ---- Static Frontend & SPA Fallback (Express 5 safe) ----
if (fs.existsSync(CLIENT_DIST_DIR)) {
  app.use(express.static(CLIENT_DIST_DIR));
  app.use((req, res, next) => {
    if (req.method === 'GET' && !req.path.startsWith('/api')) {
      res.sendFile(path.join(CLIENT_DIST_DIR, 'index.html'));
      return;
    }
    next();
  });
}

let server: ReturnType<typeof app.listen>;

void (async () => {
  await torrentManager.init();
  await detectHardwareEncoder();
  server = app.listen(PORT, HOST, () => {
    const lanUrls = getLanUrls(PORT);
    console.log(`\n🎬 TorrentStream server listening on:`);
    console.log(`   Local: http://localhost:${PORT}`);
    for (const url of lanUrls) {
      console.log(`   LAN:   ${url}`);
    }
    console.log('');
  });
})();

let shuttingDown = false;
async function shutdown(signal: string): Promise<void> {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`\n[server] Received ${signal}, shutting down…`);
  clearInterval(sseInterval);
  for (const client of sseClients) {
    try {
      client.end();
    } catch {
      // Ignore
    }
  }
  sseClients.clear();
  killAllProcesses();
  stateStore.flushSync();
  server?.close();
  await torrentManager.destroy();
  process.exit(0);
}

process.on('SIGINT', () => void shutdown('SIGINT'));
process.on('SIGTERM', () => void shutdown('SIGTERM'));
