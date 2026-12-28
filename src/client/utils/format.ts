export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  const exp = Math.min(units.length - 1, Math.floor(Math.log(bytes) / Math.log(1024)));
  const val = bytes / Math.pow(1024, exp);
  return `${val >= 100 || exp === 0 ? val.toFixed(0) : val.toFixed(1)} ${units[exp]}`;
}

export function formatSpeed(bytesPerSec: number): string {
  if (!Number.isFinite(bytesPerSec) || bytesPerSec < 1) return '0 B/s';
  return `${formatBytes(bytesPerSec)}/s`;
}

export function formatDuration(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return '0:00';
  const total = Math.floor(seconds);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  if (h > 0) {
    return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  }
  return `${m}:${String(s).padStart(2, '0')}`;
}

export function formatEta(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0 || ms > 1000 * 60 * 60 * 24 * 30) return '—';
  const totalSec = Math.round(ms / 1000);
  if (totalSec < 60) return `${totalSec}s`;
  const m = Math.floor(totalSec / 60);
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  return `${h}h ${m % 60}m`;
}

export function formatPercent(ratio: number): string {
  if (!Number.isFinite(ratio) || ratio <= 0) return '0%';
  if (ratio >= 1) return '100%';
  const pct = ratio * 100;
  return `${pct < 10 ? pct.toFixed(1) : pct.toFixed(0)}%`;
}

export function formatLanguage(code: string): string {
  const c = (code || '').toLowerCase();
  const map: Record<string, string> = {
    eng: 'English',
    en: 'English',
    spa: 'Spanish',
    es: 'Spanish',
    fra: 'French',
    fre: 'French',
    fr: 'French',
    deu: 'German',
    ger: 'German',
    de: 'German',
    ita: 'Italian',
    it: 'Italian',
    por: 'Portuguese',
    pt: 'Portuguese',
    jpn: 'Japanese',
    ja: 'Japanese',
    kor: 'Korean',
    ko: 'Korean',
    zho: 'Chinese',
    chi: 'Chinese',
    zh: 'Chinese',
    hin: 'Hindi',
    hi: 'Hindi',
    rus: 'Russian',
    ru: 'Russian',
    ara: 'Arabic',
    ar: 'Arabic',
    nld: 'Dutch',
    nl: 'Dutch',
    und: 'Unknown',
  };
  return map[c] || code.toUpperCase() || 'Unknown';
}

export function cleanMediaTitle(name: string): string {
  return name
    .replace(/\.[a-zA-Z0-9]{2,4}$/, '')
    .replace(/[._]+/g, ' ')
    .trim();
}
