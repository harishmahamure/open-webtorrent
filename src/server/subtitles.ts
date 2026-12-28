import { spawn } from 'node:child_process';
import type { Request, Response } from 'express';
import { FFMPEG_PATH } from './config.js';
import { torrentManager } from './torrent-manager.js';
import { getExtension } from './utils.js';

const embeddedCache = new Map<string, string>();
const bundledCache = new Map<string, string>();

export function clearSubtitleCacheForTorrent(infoHash: string): void {
  const prefix = `${infoHash.toLowerCase()}:`;
  for (const key of embeddedCache.keys()) {
    if (key.startsWith(prefix)) embeddedCache.delete(key);
  }
  for (const key of bundledCache.keys()) {
    if (key.startsWith(prefix)) bundledCache.delete(key);
  }
}

export function srtToVtt(raw: string): string {
  const cleaned = raw.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  if (cleaned.trimStart().startsWith('WEBVTT')) {
    return cleaned;
  }
  // Convert SRT timestamp commas (00:00:01,500) to VTT dots (00:00:01.500)
  const converted = cleaned.replace(
    /(\d{2}:\d{2}:\d{2}),(\d{3})\s*-->\s*(\d{2}:\d{2}:\d{2}),(\d{3})/g,
    '$1.$2 --> $3.$4',
  );
  return `WEBVTT\n\n${converted.trim()}\n`;
}

async function convertBufferViaFfmpeg(buffer: Buffer, formatHint?: string): Promise<string> {
  return new Promise<string>((resolve, reject) => {
    const args = ['-hide_banner', '-loglevel', 'error'];
    if (formatHint) args.push('-f', formatHint);
    args.push('-i', 'pipe:0', '-f', 'webvtt', 'pipe:1');

    const proc = spawn(FFMPEG_PATH, args, { stdio: ['pipe', 'pipe', 'pipe'] });
    let out = '';
    let err = '';

    const timer = setTimeout(() => {
      proc.kill('SIGKILL');
      reject(new Error('Subtitle conversion timed out'));
    }, 10000);

    proc.stdout.on('data', (chunk: Buffer) => {
      out += chunk.toString('utf8');
    });
    proc.stderr.on('data', (chunk: Buffer) => {
      err += chunk.toString('utf8');
    });
    proc.on('error', (e) => {
      clearTimeout(timer);
      reject(e);
    });
    proc.on('close', (code) => {
      clearTimeout(timer);
      if (code === 0 && out.trim()) {
        resolve(out);
      } else {
        reject(new Error(`Subtitle conversion failed: ${err.trim() || `exit ${code}`}`));
      }
    });

    proc.stdin.on('error', () => {
      // Ignore broken pipe
    });
    proc.stdin.end(buffer);
  });
}

export async function getBundledSubtitleVtt(infoHash: string, subFileIndex: number): Promise<string> {
  const hash = infoHash.toLowerCase();
  const key = `${hash}:${subFileIndex}`;
  const cached = bundledCache.get(key);
  if (cached) return cached;

  const entry = torrentManager.getFile(hash, subFileIndex);
  if (!entry) throw new Error('Subtitle file not found');

  const buf = await torrentManager.readFileBuffer(hash, subFileIndex);
  const ext = getExtension(entry.file.name);

  let vtt: string;
  if (ext === '.ass' || ext === '.ssa') {
    vtt = await convertBufferViaFfmpeg(buf, 'ass');
  } else {
    const text = buf.toString('utf8');
    vtt = srtToVtt(text);
  }

  bundledCache.set(key, vtt);
  return vtt;
}

export function serveEmbeddedSubtitleVtt(
  req: Request,
  res: Response,
  opts: { infoHash: string; fileIndex: number; streamIndex: number; internalBaseUrl: string },
): void {
  const hash = opts.infoHash.toLowerCase();
  const key = `${hash}:${opts.fileIndex}:${opts.streamIndex}`;
  const cached = embeddedCache.get(key);
  if (cached) {
    res.setHeader('Content-Type', 'text/vtt; charset=utf-8');
    res.setHeader('Cache-Control', 'private, max-age=3600');
    res.send(cached);
    return;
  }

  const inputUrl = `${opts.internalBaseUrl}/api/stream/${hash}/${opts.fileIndex}`;
  const proc = spawn(
    FFMPEG_PATH,
    [
      '-hide_banner',
      '-loglevel',
      'error',
      '-i',
      inputUrl,
      '-map',
      `0:${opts.streamIndex}`,
      '-f',
      'webvtt',
      'pipe:1',
    ],
    { stdio: ['ignore', 'pipe', 'pipe'] },
  );

  let out = '';
  let err = '';
  let closedByClient = false;

  const timer = setTimeout(() => {
    proc.kill('SIGKILL');
  }, 60000);

  const onClose = () => {
    closedByClient = true;
    clearTimeout(timer);
    try {
      proc.kill('SIGKILL');
    } catch {
      // Already exited
    }
  };

  req.on('close', onClose);

  proc.stdout.on('data', (chunk: Buffer) => {
    out += chunk.toString('utf8');
  });
  proc.stderr.on('data', (chunk: Buffer) => {
    if (err.length < 2048) err += chunk.toString('utf8');
  });

  proc.on('error', (e) => {
    clearTimeout(timer);
    req.off('close', onClose);
    if (!res.headersSent) {
      res.status(500).json({ error: e.message });
    }
  });

  proc.on('close', (code) => {
    clearTimeout(timer);
    req.off('close', onClose);
    if (closedByClient || res.writableEnded) return;
    if (code === 0 && out.trim()) {
      const normalized = out.trimStart().startsWith('WEBVTT') ? out : `WEBVTT\n\n${out}`;
      embeddedCache.set(key, normalized);
      res.setHeader('Content-Type', 'text/vtt; charset=utf-8');
      res.setHeader('Cache-Control', 'private, max-age=3600');
      res.send(normalized);
    } else {
      res.status(500).json({ error: `Failed to extract subtitle track: ${err.trim() || `exit ${code}`}` });
    }
  });
}
