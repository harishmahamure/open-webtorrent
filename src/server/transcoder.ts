import { spawn, type ChildProcess } from 'node:child_process';
import type { Request, Response } from 'express';
import { FFMPEG_PATH } from './config.js';
import type { StreamMode, VideoQuality } from '../shared/types.js';

interface ActiveTranscode {
  infoHash: string;
  proc: ChildProcess;
}

const activeProcesses = new Set<ActiveTranscode>();
let hasVideoToolbox = false;
let ffmpegAvailable = false;
let hardwareDetected = false;

export function isFfmpegAvailable(): boolean {
  return ffmpegAvailable;
}

export function getHardwareEncoder(): 'h264_videotoolbox' | 'libx264' {
  return hasVideoToolbox ? 'h264_videotoolbox' : 'libx264';
}

export function getActiveTranscodeCount(): number {
  return activeProcesses.size;
}

export async function detectHardwareEncoder(): Promise<void> {
  if (hardwareDetected) return;
  hardwareDetected = true;

  // First check ffmpeg binary works
  ffmpegAvailable = await new Promise<boolean>((resolve) => {
    const p = spawn(FFMPEG_PATH, ['-version'], { stdio: 'ignore' });
    const t = setTimeout(() => {
      p.kill('SIGKILL');
      resolve(false);
    }, 3000);
    p.on('error', () => {
      clearTimeout(t);
      resolve(false);
    });
    p.on('close', (code) => {
      clearTimeout(t);
      resolve(code === 0);
    });
  });

  if (!ffmpegAvailable) {
    console.warn(`[transcoder] ffmpeg not found at ${FFMPEG_PATH}`);
    return;
  }

  hasVideoToolbox = await new Promise<boolean>((resolve) => {
    const p = spawn(
      FFMPEG_PATH,
      [
        '-hide_banner',
        '-loglevel',
        'error',
        '-f',
        'lavfi',
        '-i',
        'testsrc=duration=0.1:size=320x240:rate=10',
        '-c:v',
        'h264_videotoolbox',
        '-pix_fmt',
        'yuv420p',
        '-f',
        'null',
        '-',
      ],
      { stdio: 'ignore' },
    );
    const t = setTimeout(() => {
      p.kill('SIGKILL');
      resolve(false);
    }, 4000);
    p.on('error', () => {
      clearTimeout(t);
      resolve(false);
    });
    p.on('close', (code) => {
      clearTimeout(t);
      resolve(code === 0);
    });
  });

  console.log(`[transcoder] FFmpeg ready (encoder: ${getHardwareEncoder()})`);
}

export function killProcessesForTorrent(infoHash: string): void {
  const target = infoHash.toLowerCase();
  for (const entry of [...activeProcesses]) {
    if (entry.infoHash === target) {
      try {
        entry.proc.kill('SIGKILL');
      } catch {
        // Already exited
      }
      activeProcesses.delete(entry);
    }
  }
}

export function killAllProcesses(): void {
  for (const entry of [...activeProcesses]) {
    try {
      entry.proc.kill('SIGKILL');
    } catch {
      // Already exited
    }
    activeProcesses.delete(entry);
  }
}

export interface TranscodeRequestOptions {
  infoHash: string;
  fileIndex: number;
  internalBaseUrl: string;
  start: number;
  audioTrack?: number;
  mode: StreamMode;
  quality: VideoQuality;
  preferHardware: boolean;
}

export function streamTranscoded(
  req: Request,
  res: Response,
  opts: TranscodeRequestOptions,
): void {
  const hash = opts.infoHash.toLowerCase();
  const inputUrl = `${opts.internalBaseUrl}/api/stream/${hash}/${opts.fileIndex}`;
  const startSec = Number.isFinite(opts.start) && opts.start > 0 ? opts.start : 0;

  const args: string[] = ['-hide_banner', '-loglevel', 'error'];

  if (startSec > 0) {
    args.push('-ss', startSec.toFixed(3));
  }

  args.push('-i', inputUrl);

  // Stream mapping
  args.push('-map', '0:v:0');
  if (typeof opts.audioTrack === 'number' && Number.isInteger(opts.audioTrack) && opts.audioTrack >= 0) {
    args.push('-map', `0:${opts.audioTrack}?`);
  } else {
    args.push('-map', '0:a:0?');
  }

  // Video encoding / copy
  const shouldCopyVideo = opts.mode === 'remux' && opts.quality === 'original';
  if (shouldCopyVideo) {
    args.push('-c:v', 'copy');
  } else {
    let scaleFilter = "scale=trunc(iw/2)*2:trunc(ih/2)*2,format=yuv420p";
    let vtBitrate = '6500k';
    if (opts.quality === '720p') {
      scaleFilter = "scale='min(1280,iw)':-2,format=yuv420p";
      vtBitrate = '3000k';
    } else if (opts.quality === '1080p') {
      scaleFilter = "scale='min(1920,iw)':-2,format=yuv420p";
      vtBitrate = '5500k';
    }

    args.push('-vf', scaleFilter);

    if (hasVideoToolbox && opts.preferHardware) {
      args.push('-c:v', 'h264_videotoolbox', '-b:v', vtBitrate, '-allow_sw', '1', '-pix_fmt', 'yuv420p');
    } else {
      args.push('-c:v', 'libx264', '-preset', 'veryfast', '-crf', '22', '-pix_fmt', 'yuv420p');
    }
  }

  // Audio: always stereo AAC for universal browser playback
  args.push('-c:a', 'aac', '-ac', '2', '-b:a', '192k');

  // Fragmented MP4 output suitable for immediate HTTP streaming
  args.push(
    '-f',
    'mp4',
    '-movflags',
    'frag_keyframe+empty_moov+default_base_moof',
    '-reset_timestamps',
    '1',
    '-max_muxing_queue_size',
    '1024',
    'pipe:1',
  );

  const proc = spawn(FFMPEG_PATH, args, { stdio: ['ignore', 'pipe', 'pipe'] });
  const record: ActiveTranscode = { infoHash: hash, proc };
  activeProcesses.add(record);

  let clientClosed = false;
  let stderr = '';

  const cleanup = () => {
    if (!activeProcesses.has(record)) return;
    activeProcesses.delete(record);
    try {
      proc.kill('SIGKILL');
    } catch {
      // Ignore
    }
  };

  req.on('close', () => {
    clientClosed = true;
    cleanup();
  });
  res.on('close', () => {
    clientClosed = true;
    cleanup();
  });
  res.on('error', () => {
    clientClosed = true;
    cleanup();
  });

  res.status(200);
  res.setHeader('Content-Type', 'video/mp4');
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Stream-Mode', shouldCopyVideo ? 'remux' : 'transcode');
  res.setHeader('X-Video-Encoder', shouldCopyVideo ? 'copy' : hasVideoToolbox && opts.preferHardware ? 'h264_videotoolbox' : 'libx264');

  proc.stdout.pipe(res);

  proc.stderr.on('data', (chunk: Buffer) => {
    if (stderr.length < 4096) stderr += chunk.toString('utf8');
  });

  proc.on('error', (err) => {
    activeProcesses.delete(record);
    console.error('[transcoder] spawn error:', err);
    if (!res.headersSent) {
      res.status(500).json({ error: 'Failed to start ffmpeg transcoder' });
    } else if (!res.writableEnded) {
      res.end();
    }
  });

  proc.on('close', (code) => {
    activeProcesses.delete(record);
    if (!clientClosed && code !== 0 && code !== null && stderr.trim()) {
      console.error(`[transcoder] ffmpeg exited ${code}: ${stderr.trim()}`);
    }
    if (!res.writableEnded) {
      res.end();
    }
  });
}
