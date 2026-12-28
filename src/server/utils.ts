import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

const VIDEO_EXTENSIONS = new Set([
  '.mp4',
  '.mkv',
  '.webm',
  '.avi',
  '.mov',
  '.m4v',
  '.ts',
  '.m2ts',
  '.flv',
  '.wmv',
  '.ogv',
]);

const SUBTITLE_EXTENSIONS = new Set(['.srt', '.vtt', '.ass', '.ssa']);

export function getExtension(filename: string): string {
  return path.extname(filename).toLowerCase();
}

export function isVideoFile(filename: string): boolean {
  return VIDEO_EXTENSIONS.has(getExtension(filename));
}

export function isSubtitleFile(filename: string): boolean {
  return SUBTITLE_EXTENSIONS.has(getExtension(filename));
}

export function isSampleFile(filePath: string, sizeBytes: number): boolean {
  return /\bsample\b/i.test(filePath) && sizeBytes < 80 * 1024 * 1024;
}

export function naturalCompare(a: string, b: string): number {
  return a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' });
}

export function extractInfoHashFromInput(input: string): string | null {
  const trimmed = input.trim();
  const bareMatch = trimmed.match(/^[a-fA-F0-9]{40}$/);
  if (bareMatch) return bareMatch[0].toLowerCase();

  const btihHex = trimmed.match(/urn:btih:([a-fA-F0-9]{40})/i);
  if (btihHex) return btihHex[1].toLowerCase();

  return null;
}

export function normalizeTorrentInput(input: string): string {
  const trimmed = input.trim();
  if (/^[a-fA-F0-9]{40}$/.test(trimmed)) {
    return `magnet:?xt=urn:btih:${trimmed.toLowerCase()}`;
  }
  return trimmed;
}

export function inferSubtitleLanguage(filename: string): string {
  const base = path.basename(filename, path.extname(filename));
  const parts = base.split(/[._\-\s()[\]]+/).filter(Boolean);
  const last = parts[parts.length - 1]?.toLowerCase() || '';
  const langMap: Record<string, string> = {
    en: 'English',
    eng: 'English',
    english: 'English',
    es: 'Spanish',
    spa: 'Spanish',
    spanish: 'Spanish',
    fr: 'French',
    fra: 'French',
    fre: 'French',
    de: 'German',
    deu: 'German',
    ger: 'German',
    it: 'Italian',
    ita: 'Italian',
    pt: 'Portuguese',
    por: 'Portuguese',
    ja: 'Japanese',
    jpn: 'Japanese',
    ko: 'Korean',
    kor: 'Korean',
    zh: 'Chinese',
    zho: 'Chinese',
    chi: 'Chinese',
    hi: 'Hindi',
    hin: 'Hindi',
    ar: 'Arabic',
    ara: 'Arabic',
    ru: 'Russian',
    rus: 'Russian',
    nl: 'Dutch',
    nld: 'Dutch',
    sdh: 'English (SDH)',
    cc: 'English (CC)',
    forced: 'Forced',
  };
  return langMap[last] || 'Subtitle';
}

export function getLanUrls(port: number): string[] {
  const urls: string[] = [];
  const interfaces = os.networkInterfaces();
  for (const name of Object.keys(interfaces)) {
    for (const iface of interfaces[name] || []) {
      if (iface.family === 'IPv4' && !iface.internal) {
        urls.push(`http://${iface.address}:${port}`);
      }
    }
  }
  return urls;
}

export function getFolderSizeBytes(dirPath: string): number {
  let total = 0;
  try {
    const entries = fs.readdirSync(dirPath, { withFileTypes: true });
    for (const entry of entries) {
      const fullPath = path.join(dirPath, entry.name);
      try {
        if (entry.isDirectory()) {
          total += getFolderSizeBytes(fullPath);
        } else if (entry.isFile()) {
          total += fs.statSync(fullPath).size;
        }
      } catch {
        // Ignore files disappearing during concurrent cleanup
      }
    }
  } catch {
    return 0;
  }
  return total;
}

export function sanitizeFilename(name: string): string {
  return name.replace(/[/\\?%*:|"<>]/g, '_');
}
