export interface SubtitleCue {
  start: number;
  end: number;
  text: string;
}

function parseTimestamp(raw: string): number {
  const normalized = raw.trim().replace(',', '.');
  const parts = normalized.split(':');
  if (parts.length === 3) {
    const h = Number(parts[0]) || 0;
    const m = Number(parts[1]) || 0;
    const s = Number(parts[2]) || 0;
    return h * 3600 + m * 60 + s;
  }
  if (parts.length === 2) {
    const m = Number(parts[0]) || 0;
    const s = Number(parts[1]) || 0;
    return m * 60 + s;
  }
  return 0;
}

function sanitizeCueText(text: string): string {
  return text
    .replace(/\{\\[^}]*\}/g, '') // Strip ASS override tags
    .replace(/<\/?(?:font|b|i|u|s|c|v)[^>]*>/gi, '') // Strip inline formatting tags for crisp cinema overlay
    .replace(/<[^>]+>/g, '')
    .trim();
}

export function parseSubtitles(content: string): SubtitleCue[] {
  const cleaned = content
    .replace(/^\uFEFF/, '')
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    .replace(/^WEBVTT[^\n]*\n+/i, '');

  const blocks = cleaned.split(/\n{2,}/);
  const cues: SubtitleCue[] = [];

  for (const block of blocks) {
    const lines = block.split('\n').map((l) => l.trimEnd());
    const timingIndex = lines.findIndex((line) => line.includes('-->'));
    if (timingIndex === -1) continue;

    const timingLine = lines[timingIndex];
    const [startRaw, endAndSettings] = timingLine.split('-->');
    if (!startRaw || !endAndSettings) continue;

    const endRaw = endAndSettings.trim().split(/\s+/)[0];
    const start = parseTimestamp(startRaw);
    const end = parseTimestamp(endRaw);
    if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) continue;

    const text = lines
      .slice(timingIndex + 1)
      .map(sanitizeCueText)
      .filter(Boolean)
      .join('\n');

    if (text) {
      cues.push({ start, end, text });
    }
  }

  return cues.sort((a, b) => a.start - b.start);
}

export function getActiveCueText(cues: SubtitleCue[], timeSec: number): string {
  if (cues.length === 0) return '';
  const active: string[] = [];
  for (let i = 0; i < cues.length; i++) {
    const cue = cues[i];
    if (cue.start > timeSec) break;
    if (timeSec >= cue.start && timeSec <= cue.end) {
      active.push(cue.text);
    }
  }
  return active.join('\n');
}
