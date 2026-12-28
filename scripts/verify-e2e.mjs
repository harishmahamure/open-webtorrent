import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
// Resolve create-torrent through webtorrent's dependency tree (pnpm strict layout safe)
const webtorrentPkgPath = require.resolve('webtorrent/package.json');
const wtNodeModules = path.dirname(path.dirname(webtorrentPkgPath));
const createTorrentPath = path.join(wtNodeModules, 'create-torrent', 'index.js');
const createTorrentMod = await import(createTorrentPath);
const createTorrent = createTorrentMod.default || createTorrentMod;

const FFMPEG = fs.existsSync('/opt/homebrew/bin/ffmpeg') ? '/opt/homebrew/bin/ffmpeg' : 'ffmpeg';
const FFPROBE = fs.existsSync('/opt/homebrew/bin/ffprobe') ? '/opt/homebrew/bin/ffprobe' : 'ffprobe';

const TEST_PORT = 3456;
const SEED_PORT = 3457;
const BASE_URL = `http://127.0.0.1:${TEST_PORT}`;
const TMP_DIR = '/tmp/ts-e2e-test';
const DATA_DIR = path.join(TMP_DIR, 'server-data');
const MEDIA_DIR = path.join(TMP_DIR, 'media');
const OUT_DIR = path.join(TMP_DIR, 'out');

function run(cmd, args, label) {
  const res = spawnSync(cmd, args, { stdio: 'pipe', encoding: 'utf8' });
  if (res.status !== 0) {
    throw new Error(`${label} failed (${res.status}):\n${res.stderr || res.stdout}`);
  }
  return res.stdout;
}

function makeTorrentBuffer(targetPath, opts) {
  return new Promise((resolve, reject) => {
    createTorrent(targetPath, opts, (err, torrent) => {
      if (err) reject(err);
      else resolve(Buffer.from(torrent));
    });
  });
}

function startStaticSeedServer(rootDir) {
  const server = http.createServer((req, res) => {
    const reqPath = decodeURIComponent((req.url || '/').split('?')[0]);
    const filePath = path.join(rootDir, reqPath);
    if (!filePath.startsWith(rootDir) || !fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
      res.writeHead(404);
      res.end('Not found');
      return;
    }
    const stat = fs.statSync(filePath);
    const range = req.headers.range;
    if (range) {
      const m = range.match(/bytes=(\d+)-(\d*)/);
      const start = m ? Number(m[1]) : 0;
      const end = m && m[2] ? Math.min(stat.size - 1, Number(m[2])) : stat.size - 1;
      res.writeHead(206, {
        'Content-Type': 'application/octet-stream',
        'Content-Range': `bytes ${start}-${end}/${stat.size}`,
        'Content-Length': end - start + 1,
        'Accept-Ranges': 'bytes',
      });
      if (req.method === 'HEAD') return res.end();
      fs.createReadStream(filePath, { start, end }).pipe(res);
    } else {
      res.writeHead(200, {
        'Content-Type': 'application/octet-stream',
        'Content-Length': stat.size,
        'Accept-Ranges': 'bytes',
      });
      if (req.method === 'HEAD') return res.end();
      fs.createReadStream(filePath).pipe(res);
    }
  });
  return new Promise((resolve) => server.listen(SEED_PORT, '127.0.0.1', () => resolve(server)));
}

async function waitForHealth(timeoutMs = 15000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const res = await fetch(`${BASE_URL}/api/health`);
      if (res.ok) return await res.json();
    } catch {
      // Wait for server startup
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error('Server did not become healthy in time');
}

async function uploadTorrent(torrentBuf, filename) {
  const form = new FormData();
  form.append('torrent', new Blob([torrentBuf], { type: 'application/x-bittorrent' }), filename);
  const res = await fetch(`${BASE_URL}/api/torrents`, { method: 'POST', body: form });
  assert.equal(res.status, 201, `POST /api/torrents failed: ${await res.clone().text()}`);
  return res.json();
}

function probeLocalFile(filePath) {
  const out = run(
    FFPROBE,
    ['-v', 'quiet', '-print_format', 'json', '-show_format', '-show_streams', filePath],
    `ffprobe ${filePath}`,
  );
  return JSON.parse(out);
}

let seedServer = null;
let appServer = null;

try {
  console.log('1) Preparing temp test media with FFmpeg…');
  fs.rmSync(TMP_DIR, { recursive: true, force: true });
  fs.mkdirSync(MEDIA_DIR, { recursive: true });
  fs.mkdirSync(OUT_DIR, { recursive: true });
  fs.mkdirSync(DATA_DIR, { recursive: true });

  // 1. Direct-play MP4 (6s H.264 yuv420p + stereo AAC)
  const mp4Path = path.join(MEDIA_DIR, 'movie-direct.mp4');
  run(
    FFMPEG,
    [
      '-y', '-hide_banner', '-loglevel', 'error',
      '-f', 'lavfi', '-i', 'testsrc=duration=6:size=640x360:rate=24',
      '-f', 'lavfi', '-i', 'sine=frequency=440:duration=6',
      '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p',
      '-c:a', 'aac', '-ac', '2', '-b:a', '128k',
      '-movflags', '+faststart',
      mp4Path,
    ],
    'generate movie-direct.mp4',
  );

  // 2. HEVC MKV with AC3 audio + embedded SRT subtitle inside a folder with a bundled SRT
  const showDir = path.join(MEDIA_DIR, 'show-pack');
  fs.mkdirSync(showDir, { recursive: true });
  const srtSrc = path.join(TMP_DIR, 'sample.srt');
  fs.writeFileSync(
    srtSrc,
    `1\n00:00:00,500 --> 00:00:03,000\nHello from embedded subtitle!\n\n2\n00:00:03,500 --> 00:00:05,500\nSecond test cue line.\n`,
    'utf8',
  );
  const bundledSrtPath = path.join(showDir, 'show-hevc.en.srt');
  fs.writeFileSync(
    bundledSrtPath,
    `1\n00:00:00,200 --> 00:00:02,800\nHello from bundled SRT!\n`,
    'utf8',
  );
  const mkvPath = path.join(showDir, 'show-hevc.mkv');

  // Check if libx265 or hevc_videotoolbox is available
  const encoders = run(FFMPEG, ['-hide_banner', '-encoders'], 'list encoders');
  const hevcEncoder = encoders.includes('libx265')
    ? ['-c:v', 'libx265', '-preset', 'ultrafast', '-x265-params', 'log-level=error']
    : ['-c:v', 'hevc_videotoolbox', '-b:v', '800k'];

  run(
    FFMPEG,
    [
      '-y', '-hide_banner', '-loglevel', 'error',
      '-f', 'lavfi', '-i', 'testsrc=duration=6:size=640x360:rate=24',
      '-f', 'lavfi', '-i', 'sine=frequency=520:duration=6',
      '-i', srtSrc,
      '-map', '0:v:0', '-map', '1:a:0', '-map', '2:s:0',
      ...hevcEncoder, '-pix_fmt', 'yuv420p',
      '-c:a', 'ac3', '-ac', '2', '-b:a', '192k',
      '-c:s', 'srt',
      '-metadata:s:a:0', 'language=eng',
      '-metadata:s:s:0', 'language=eng',
      '-metadata:s:s:0', 'title=English Test',
      mkvPath,
    ],
    'generate show-hevc.mkv',
  );

  console.log('2) Starting local WebSeed HTTP server & creating .torrent files…');
  seedServer = await startStaticSeedServer(MEDIA_DIR);

  const mp4Torrent = await makeTorrentBuffer(mp4Path, {
    name: 'movie-direct.mp4',
    urlList: [`http://127.0.0.1:${SEED_PORT}/movie-direct.mp4`],
    announceList: [],
  });
  const mkvTorrent = await makeTorrentBuffer(showDir, {
    name: 'show-pack',
    urlList: [`http://127.0.0.1:${SEED_PORT}/`],
    announceList: [],
  });

  console.log('3) Starting TorrentStream server on port', TEST_PORT, '…');
  const tsxBin = path.resolve(process.cwd(), 'node_modules', '.bin', 'tsx');
  appServer = spawn(tsxBin, ['src/server/index.ts'], {
    env: { ...process.env, PORT: String(TEST_PORT), DATA_DIR },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let serverLogs = '';
  appServer.stdout.on('data', (c) => (serverLogs += c.toString()));
  appServer.stderr.on('data', (c) => (serverLogs += c.toString()));

  const health = await waitForHealth();
  console.log('   Health:', JSON.stringify(health));
  assert.equal(health.ok, true);
  assert.equal(health.ffmpeg, true);
  assert.equal(health.ffprobe, true);

  console.log('4) Testing single .torrent uploads enter On-Demand Standby…');
  const mp4Summary = await uploadTorrent(mp4Torrent, 'movie-direct.torrent');
  assert.equal(mp4Summary.metadataReady, true);
  assert.equal(mp4Summary.status, 'standby');
  assert.equal(mp4Summary.numPeers, 0);
  assert.equal(mp4Summary.files.length, 1);

  const mkvSummary = await uploadTorrent(mkvTorrent, 'show-pack.torrent');
  assert.equal(mkvSummary.metadataReady, true);
  assert.equal(mkvSummary.status, 'standby');
  const mkvFile = mkvSummary.files.find((f) => f.name === 'show-hevc.mkv');
  const subFile = mkvSummary.files.find((f) => f.name === 'show-hevc.en.srt');
  assert.ok(mkvFile, 'MKV file not found in torrent');
  assert.ok(subFile, 'Bundled SRT not found in torrent');

  console.log('5) Testing HEAD & Range GET auto-activate from Standby…');
  const headRes = await fetch(`${BASE_URL}/api/stream/${mp4Summary.infoHash}/0`, { method: 'HEAD' });
  assert.equal(headRes.status, 200);
  assert.equal(headRes.headers.get('accept-ranges'), 'bytes');
  assert.ok(Number(headRes.headers.get('content-length')) > 0);

  const rangeRes = await fetch(`${BASE_URL}/api/stream/${mp4Summary.infoHash}/0`, {
    headers: { Range: 'bytes=0-1023' },
  });
  assert.equal(rangeRes.status, 206);
  assert.match(rangeRes.headers.get('content-range') || '', /^bytes 0-1023\/\d+$/);
  const rangeBuf = Buffer.from(await rangeRes.arrayBuffer());
  assert.equal(rangeBuf.length, 1024);

  console.log('6) Testing ffprobe media inspection…');
  const mp4ProbeRes = await fetch(`${BASE_URL}/api/torrents/${mp4Summary.infoHash}/files/0/probe`);
  assert.equal(mp4ProbeRes.status, 200);
  const mp4Probe = await mp4ProbeRes.json();
  console.log('   MP4 probe:', mp4Probe.recommendedMode, `dur=${mp4Probe.duration}s`, mp4Probe.reason);
  assert.equal(mp4Probe.recommendedMode, 'direct');
  assert.ok(mp4Probe.duration >= 5.5 && mp4Probe.duration <= 6.5);

  const mkvProbeRes = await fetch(`${BASE_URL}/api/torrents/${mkvSummary.infoHash}/files/${mkvFile.fileIndex}/probe`);
  assert.equal(mkvProbeRes.status, 200);
  const mkvProbe = await mkvProbeRes.json();
  console.log('   MKV probe:', mkvProbe.recommendedMode, `dur=${mkvProbe.duration}s`, mkvProbe.reason);
  assert.equal(mkvProbe.recommendedMode, 'transcode');
  assert.ok(mkvProbe.duration >= 5.5 && mkvProbe.duration <= 6.5);
  assert.ok(mkvProbe.audioTracks.some((a) => a.codec === 'ac3'), 'Expected AC3 audio track');
  assert.ok(mkvProbe.subtitleTracks.some((s) => s.isTextBased), 'Expected embedded text subtitle');
  assert.ok(mkvProbe.bundledSubtitles.length >= 1, 'Expected bundled SRT detected');

  console.log('7) Testing FFmpeg transcode (start=0 and start=2)…');
  for (const startSec of [0, 2]) {
    const tRes = await fetch(
      `${BASE_URL}/api/transcode/${mkvSummary.infoHash}/${mkvFile.fileIndex}?start=${startSec}&mode=transcode`,
    );
    assert.equal(tRes.status, 200);
    const encoderHeader = tRes.headers.get('x-video-encoder');
    const outBuf = Buffer.from(await tRes.arrayBuffer());
    assert.ok(outBuf.length > 5000, `Transcoded output too small at start=${startSec}: ${outBuf.length}`);
    const outPath = path.join(OUT_DIR, `transcoded-s${startSec}.mp4`);
    fs.writeFileSync(outPath, outBuf);
    const probedOut = probeLocalFile(outPath);
    const vStream = probedOut.streams.find((s) => s.codec_type === 'video');
    const aStream = probedOut.streams.find((s) => s.codec_type === 'audio');
    const dur = Number(probedOut.format.duration || 0);
    console.log(`   Transcode start=${startSec}s: encoder=${encoderHeader}, v=${vStream?.codec_name}, a=${aStream?.codec_name}, dur=${dur.toFixed(2)}s, bytes=${outBuf.length}`);
    assert.equal(vStream?.codec_name, 'h264');
    assert.equal(aStream?.codec_name, 'aac');
    assert.ok(dur > 1.0, `Expected positive duration, got ${dur}`);
  }

  console.log('8) Testing embedded & bundled WebVTT subtitles…');
  const embeddedTrack = mkvProbe.subtitleTracks.find((s) => s.isTextBased);
  const embSubRes = await fetch(
    `${BASE_URL}/api/subtitles/${mkvSummary.infoHash}/${mkvFile.fileIndex}/embedded/${embeddedTrack.index}`,
  );
  assert.equal(embSubRes.status, 200);
  const embVtt = await embSubRes.text();
  assert.ok(embVtt.startsWith('WEBVTT'), 'Embedded sub must start with WEBVTT');
  assert.ok(embVtt.includes('Hello from embedded subtitle!'), 'Embedded cue text missing');

  const bunSubRes = await fetch(`${BASE_URL}/api/subtitles/${mkvSummary.infoHash}/file/${subFile.fileIndex}`);
  assert.equal(bunSubRes.status, 200);
  const bunVtt = await bunSubRes.text();
  assert.ok(bunVtt.startsWith('WEBVTT'), 'Bundled sub must start with WEBVTT');
  assert.ok(bunVtt.includes('Hello from bundled SRT!'), 'Bundled cue text missing');

  console.log('9) Testing .m3u playlist export…');
  const m3uRes = await fetch(`${BASE_URL}/api/stream/${mp4Summary.infoHash}/0/playlist.m3u`);
  assert.equal(m3uRes.status, 200);
  const m3u = await m3uRes.text();
  assert.ok(m3u.includes('#EXTM3U') && m3u.includes(`/api/stream/${mp4Summary.infoHash}/0`));

  console.log('10) Testing transcode abort kills FFmpeg process…');
  const abortController = new AbortController();
  const abortReq = fetch(
    `${BASE_URL}/api/transcode/${mkvSummary.infoHash}/${mkvFile.fileIndex}?start=0&mode=transcode&quality=720p`,
    { signal: abortController.signal },
  );
  setTimeout(() => abortController.abort(), 150);
  try {
    const r = await abortReq;
    await r.arrayBuffer();
  } catch {
    // Expected AbortError
  }
  await new Promise((r) => setTimeout(r, 400));
  const healthAfterAbort = await (await fetch(`${BASE_URL}/api/health`)).json();
  assert.equal(healthAfterAbort.activeTranscodes, 0, 'Expected 0 lingering transcode processes');

  console.log('11) Testing DELETE torrent removes cached files from disk…');
  const cacheDirForMp4 = path.join(DATA_DIR, 'cache', mp4Summary.infoHash);
  const delMp4 = await fetch(`${BASE_URL}/api/torrents/${mp4Summary.infoHash}?deleteFiles=true`, { method: 'DELETE' });
  assert.equal(delMp4.status, 200);
  assert.equal(fs.existsSync(cacheDirForMp4), false, 'MP4 cache directory should be deleted');

  const delMkv = await fetch(`${BASE_URL}/api/torrents/${mkvSummary.infoHash}?deleteFiles=true`, { method: 'DELETE' });
  assert.equal(delMkv.status, 200);

  console.log('12) Testing batch upload of 12 .torrent files (On-Demand Standby)…');
  const batchDir = path.join(MEDIA_DIR, 'batch');
  fs.mkdirSync(batchDir, { recursive: true });
  const batchForm = new FormData();
  for (let i = 1; i <= 12; i++) {
    const fname = `clip-${String(i).padStart(2, '0')}.mp4`;
    const fpath = path.join(batchDir, fname);
    // Tiny distinct MP4 per torrent so every infoHash is unique
    fs.copyFileSync(mp4Path, fpath);
    const tBuf = await makeTorrentBuffer(fpath, {
      name: `Batch Title ${String(i).padStart(2, '0')}.mp4`,
      urlList: [`http://127.0.0.1:${SEED_PORT}/batch/${fname}`],
      announceList: [],
    });
    batchForm.append('torrents', new Blob([tBuf], { type: 'application/x-bittorrent' }), `title-${i}.torrent`);
  }
  const batchRes = await fetch(`${BASE_URL}/api/torrents/batch`, { method: 'POST', body: batchForm });
  assert.equal(batchRes.status, 201, `Batch upload failed: ${batchRes.status}`);
  const batchJson = await batchRes.json();
  assert.equal(batchJson.errors.length, 0, `Unexpected batch errors: ${JSON.stringify(batchJson.errors)}`);
  assert.equal(batchJson.added.length, 12, 'Expected 12 torrents added');
  for (const t of batchJson.added) {
    assert.equal(t.status, 'standby', `Expected standby status for ${t.name}`);
    assert.equal(t.metadataReady, true);
    assert.equal(t.numPeers, 0);
    assert.equal(t.downloadSpeed, 0);
  }

  const hStandby = await (await fetch(`${BASE_URL}/api/health`)).json();
  assert.equal(hStandby.activeTorrents, 0, 'Expected 0 active torrents after batch add');
  assert.equal(hStandby.standbyTorrents, 12, 'Expected 12 standby torrents');

  console.log('13) Testing on-demand activation & single-active-stream hibernation…');
  const t5 = batchJson.added[4];
  const t9 = batchJson.added[8];

  const probe5Res = await fetch(`${BASE_URL}/api/torrents/${t5.infoHash}/files/0/probe`);
  assert.equal(probe5Res.status, 200);
  const probe5 = await probe5Res.json();
  assert.equal(probe5.recommendedMode, 'direct');

  const r5 = await fetch(`${BASE_URL}/api/stream/${t5.infoHash}/0`, {
    headers: { Range: 'bytes=0-511' },
  });
  assert.equal(r5.status, 206);
  assert.equal((await r5.arrayBuffer()).byteLength, 512);

  let hAfter5 = await (await fetch(`${BASE_URL}/api/health`)).json();
  assert.equal(hAfter5.activeTorrents, 1, 'Expected exactly 1 active torrent after playing #5');

  // Switch on demand to #9 -> #5 should hibernate automatically
  const probe9Res = await fetch(`${BASE_URL}/api/torrents/${t9.infoHash}/files/0/probe`);
  assert.equal(probe9Res.status, 200);
  const r9 = await fetch(`${BASE_URL}/api/stream/${t9.infoHash}/0`, {
    headers: { Range: 'bytes=0-511' },
  });
  assert.equal(r9.status, 206);

  const listAfterSwitch = await (await fetch(`${BASE_URL}/api/torrents`)).json();
  const s5 = listAfterSwitch.torrents.find((t) => t.infoHash === t5.infoHash);
  const s9 = listAfterSwitch.torrents.find((t) => t.infoHash === t9.infoHash);
  assert.equal(s9.status, 'active', 'Expected #9 to be active');
  assert.equal(s5.status, 'standby', 'Expected #5 to auto-hibernate to standby');
  hAfter5 = await (await fetch(`${BASE_URL}/api/health`)).json();
  assert.equal(hAfter5.activeTorrents, 1, 'Expected still 1 active torrent after switching to #9');

  // Manual standby
  const sb9Res = await fetch(`${BASE_URL}/api/torrents/${t9.infoHash}/standby`, { method: 'POST' });
  assert.equal(sb9Res.status, 200);
  const sb9 = await sb9Res.json();
  assert.equal(sb9.status, 'standby');
  const hAfterSb = await (await fetch(`${BASE_URL}/api/health`)).json();
  assert.equal(hAfterSb.activeTorrents, 0);

  console.log('14) Testing library persistence across server restart…');
  appServer.kill('SIGTERM');
  await new Promise((r) => setTimeout(r, 900));
  if (appServer.exitCode === null) appServer.kill('SIGKILL');
  appServer = spawn(tsxBin, ['src/server/index.ts'], {
    env: { ...process.env, PORT: String(TEST_PORT), DATA_DIR },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const healthRestarted = await waitForHealth();
  assert.equal(healthRestarted.activeTorrents, 0);
  assert.equal(healthRestarted.standbyTorrents, 12);
  const listAfterRestart = await (await fetch(`${BASE_URL}/api/torrents`)).json();
  assert.equal(listAfterRestart.torrents.length, 12);

  console.log('15) Testing Clear Video Cache (keepLibrary=true) & Full Wipe…');
  const keepRes = await (await fetch(`${BASE_URL}/api/cache?keepLibrary=true`, { method: 'DELETE' })).json();
  assert.equal(keepRes.ok, true);
  assert.equal(keepRes.cacheSizeBytes, 0);
  assert.equal(keepRes.torrents.length, 12, 'All 12 torrents should remain in library');

  const wipeRes = await (await fetch(`${BASE_URL}/api/cache`, { method: 'DELETE' })).json();
  assert.equal(wipeRes.ok, true);
  assert.equal(wipeRes.cacheSizeBytes, 0);
  assert.equal(wipeRes.torrents.length, 0, 'Full wipe should clear library');
  assert.equal(fs.readdirSync(path.join(DATA_DIR, 'torrents')).length, 0, 'torrents dir should be empty');

  console.log('\n✅ All E2E verification checks passed!\n');
} catch (err) {
  console.error('\n❌ E2E verification failed:\n', err);
  process.exitCode = 1;
} finally {
  if (appServer && appServer.exitCode === null) {
    appServer.kill('SIGTERM');
    await new Promise((r) => setTimeout(r, 800));
    if (appServer.exitCode === null) appServer.kill('SIGKILL');
  }
  if (seedServer) {
    seedServer.closeAllConnections?.();
    await new Promise((r) => seedServer.close(() => r()));
  }
  fs.rmSync(TMP_DIR, { recursive: true, force: true });
  process.exit(process.exitCode || 0);
}
