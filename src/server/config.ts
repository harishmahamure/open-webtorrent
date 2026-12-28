import fs from 'node:fs';
import path from 'node:path';
import type { AppSettings } from '../shared/types.js';

export const PORT = Number(process.env.PORT || 3333);
export const HOST = process.env.HOST || '0.0.0.0';

export const DATA_DIR = path.resolve(process.env.DATA_DIR || path.join(process.cwd(), 'data'));
export const CACHE_DIR = path.join(DATA_DIR, 'cache');
export const TORRENTS_DIR = path.join(DATA_DIR, 'torrents');
export const STATE_FILE = path.join(DATA_DIR, 'state.json');
export const CLIENT_DIST_DIR = path.resolve(process.cwd(), 'dist', 'client');

export function ensureDirectories(): void {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  fs.mkdirSync(CACHE_DIR, { recursive: true });
  fs.mkdirSync(TORRENTS_DIR, { recursive: true });
}

function resolveBinary(name: string, envVar: string): string {
  const override = process.env[envVar];
  if (override && fs.existsSync(override)) return override;
  const candidates = [`/opt/homebrew/bin/${name}`, `/usr/local/bin/${name}`, `/usr/bin/${name}`];
  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) return candidate;
  }
  return name;
}

export const FFMPEG_PATH = resolveBinary('ffmpeg', 'FFMPEG_PATH');
export const FFPROBE_PATH = resolveBinary('ffprobe', 'FFPROBE_PATH');

export const DEFAULT_SETTINGS: AppSettings = {
  autoCleanupOnRemove: true,
  singleActiveStream: true,
  maxUploadKbps: 0,
  maxDownloadKbps: 0,
  defaultQuality: 'original',
  autoPlayNext: true,
  preferHardwareTranscode: true,
};
