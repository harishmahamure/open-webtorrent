import { spawn } from 'node:child_process';
import { FFPROBE_PATH } from './config.js';
import { torrentManager } from './torrent-manager.js';
import { getExtension } from './utils.js';
import type {
  AudioTrackInfo,
  EmbeddedSubtitleInfo,
  ProbeResult,
  StreamMode,
  VideoStreamInfo,
} from '../shared/types.js';

const TEXT_SUB_CODECS = new Set([
  'subrip',
  'srt',
  'ass',
  'ssa',
  'webvtt',
  'mov_text',
  'text',
  'utf8',
]);

const BROWSER_AUDIO_CODECS = new Set(['aac', 'mp3', 'opus', 'vorbis', 'flac']);

const probeCache = new Map<string, ProbeResult>();
const inflightProbes = new Map<string, Promise<ProbeResult>>();

export function getCachedProbe(infoHash: string, fileIndex: number): ProbeResult | undefined {
  return probeCache.get(`${infoHash.toLowerCase()}:${fileIndex}`);
}

export function clearProbeCacheForTorrent(infoHash: string): void {
  const prefix = `${infoHash.toLowerCase()}:`;
  for (const key of probeCache.keys()) {
    if (key.startsWith(prefix)) probeCache.delete(key);
  }
  for (const key of inflightProbes.keys()) {
    if (key.startsWith(prefix)) inflightProbes.delete(key);
  }
}

function parseFps(rateStr: string | undefined): number {
  if (!rateStr) return 0;
  const [num, den] = rateStr.split('/').map(Number);
  if (!num || !den) return Number(rateStr) || 0;
  return Math.round((num / den) * 100) / 100;
}

function decideMode(
  ext: string,
  video: VideoStreamInfo | null,
  audioTracks: AudioTrackInfo[],
): { recommendedMode: StreamMode; reason: string } {
  const primaryAudio = audioTracks.find((a) => a.isDefault) || audioTracks[0] || null;
  const audioCodec = (primaryAudio?.codec || '').toLowerCase();
  const audioChannels = primaryAudio?.channels || 0;
  const audioDirectOk = !primaryAudio || (BROWSER_AUDIO_CODECS.has(audioCodec) && audioChannels <= 2);

  const videoCodec = (video?.codec || '').toLowerCase();
  const pixFmt = (video?.pixFmt || '').toLowerCase();
  const isH264_8bit = (videoCodec === 'h264' || videoCodec === 'avc1') && (pixFmt === '' || pixFmt === 'yuv420p' || pixFmt === 'yuvj420p');
  const isWebmVideo = videoCodec === 'vp8' || videoCodec === 'vp9';

  const isDirectContainer = ext === '.mp4' || ext === '.m4v' || ext === '.webm';

  if (isDirectContainer && (isH264_8bit || (ext === '.webm' && isWebmVideo)) && audioDirectOk) {
    return {
      recommendedMode: 'direct',
      reason: `Direct play (${videoCodec.toUpperCase()}${primaryAudio ? ` / ${audioCodec.toUpperCase()}` : ''} in ${ext})`,
    };
  }

  if (isH264_8bit) {
    const why = !isDirectContainer
      ? `${ext.toUpperCase()} container`
      : `${audioCodec.toUpperCase() || 'audio'} ${audioChannels > 2 ? `${audioChannels}ch` : ''}`.trim();
    return {
      recommendedMode: 'remux',
      reason: `Fast remux (copy H.264, convert audio to stereo AAC — ${why})`,
    };
  }

  return {
    recommendedMode: 'transcode',
    reason: `Transcode to H.264/AAC (${videoCodec.toUpperCase() || 'unknown'}${pixFmt ? ` ${pixFmt}` : ''} not universally supported in browsers)`,
  };
}

interface RawFfprobeStream {
  index: number;
  codec_type?: string;
  codec_name?: string;
  width?: number;
  height?: number;
  pix_fmt?: string;
  r_frame_rate?: string;
  avg_frame_rate?: string;
  duration?: string;
  channels?: number;
  disposition?: { default?: number };
  tags?: Record<string, string | undefined>;
}

interface RawFfprobeOutput {
  format?: {
    duration?: string;
    format_name?: string;
    tags?: Record<string, string | undefined>;
  };
  streams?: RawFfprobeStream[];
}

function parseDurationValue(raw: unknown): number {
  if (typeof raw === 'number') {
    return Number.isFinite(raw) && raw > 0 ? raw : 0;
  }
  if (typeof raw !== 'string') return 0;
  const trimmed = raw.trim();
  if (!trimmed) return 0;

  const numeric = Number(trimmed);
  if (Number.isFinite(numeric) && numeric > 0) {
    return numeric;
  }

  // Support HH:MM:SS(.fractional) timestamps (e.g., MKV DURATION tags)
  const hmsMatch = trimmed.match(/^(\d+):(\d{1,2}):(\d{1,2}(?:\.\d+)?)$/);
  if (hmsMatch) {
    const hours = Number(hmsMatch[1]);
    const minutes = Number(hmsMatch[2]);
    const seconds = Number(hmsMatch[3]);
    const total = hours * 3600 + minutes * 60 + seconds;
    return Number.isFinite(total) && total > 0 ? total : 0;
  }

  return 0;
}

function getMaxDurationFromTags(tags: Record<string, string | undefined> | undefined): number {
  if (!tags) return 0;
  let maxDur = 0;
  for (const [key, value] of Object.entries(tags)) {
    const upper = key.toUpperCase();
    if (upper === 'DURATION' || upper.startsWith('DURATION-')) {
      const parsed = parseDurationValue(value);
      if (parsed > maxDur) maxDur = parsed;
    }
  }
  return maxDur;
}

function extractDuration(parsed: RawFfprobeOutput): number {
  // 1. Format-level duration
  const formatDur = parseDurationValue(parsed.format?.duration);
  if (formatDur > 0) return formatDur;

  const streams = parsed.streams || [];

  // 2. Video stream duration, then max positive duration across all streams
  const videoStream = streams.find((s) => s.codec_type === 'video');
  const videoDur = parseDurationValue(videoStream?.duration);
  if (videoDur > 0) return videoDur;

  let maxStreamDur = 0;
  for (const s of streams) {
    const d = parseDurationValue(s.duration);
    if (d > maxStreamDur) maxStreamDur = d;
  }
  if (maxStreamDur > 0) return maxStreamDur;

  // 3. Case-insensitive DURATION / DURATION-* tags on format and streams
  let maxTagDur = getMaxDurationFromTags(parsed.format?.tags);
  for (const s of streams) {
    const tagDur = getMaxDurationFromTags(s.tags);
    if (tagDur > maxTagDur) maxTagDur = tagDur;
  }
  return maxTagDur;
}

export async function probeMedia(
  infoHash: string,
  fileIndex: number,
  internalBaseUrl: string,
): Promise<ProbeResult> {
  const hash = infoHash.toLowerCase();
  const key = `${hash}:${fileIndex}`;

  const cached = probeCache.get(key);
  if (cached) {
    return {
      ...cached,
      bundledSubtitles: torrentManager.getBundledSubtitles(hash, fileIndex),
    };
  }

  const existing = inflightProbes.get(key);
  if (existing) return existing;

  const entry = torrentManager.getFile(hash, fileIndex);
  if (!entry) {
    throw new Error('File not found in torrent');
  }

  // Ensure header & footer pieces are prioritized before spawning ffprobe
  torrentManager.prioritizeFileForStreaming(hash, fileIndex, 0);

  const streamUrl = `${internalBaseUrl}/api/stream/${hash}/${fileIndex}`;
  const ext = getExtension(entry.file.name);

  const promise = new Promise<ProbeResult>((resolve, reject) => {
    const args = [
      '-v',
      'error',
      '-print_format',
      'json',
      '-show_format',
      '-show_streams',
      '-analyzeduration',
      '5000000',
      '-probesize',
      '5000000',
      streamUrl,
    ];

    const proc = spawn(FFPROBE_PATH, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    let timedOut = false;

    const timer = setTimeout(() => {
      timedOut = true;
      proc.kill('SIGKILL');
    }, 40000);

    proc.stdout.on('data', (chunk: Buffer) => {
      stdout += chunk.toString('utf8');
    });
    proc.stderr.on('data', (chunk: Buffer) => {
      stderr += chunk.toString('utf8');
    });

    proc.on('error', (err) => {
      clearTimeout(timer);
      reject(err);
    });

    proc.on('close', (code) => {
      clearTimeout(timer);
      if (timedOut) {
        return reject(new Error('Media probe timed out waiting for torrent peers'));
      }
      if (code !== 0 || !stdout.trim()) {
        return reject(new Error(`ffprobe failed (exit ${code}): ${stderr.trim() || 'no output'}`));
      }

      try {
        const parsed = JSON.parse(stdout) as RawFfprobeOutput;
        const streams = parsed.streams || [];
        const duration = extractDuration(parsed);
        const formatName = parsed.format?.format_name || '';

        const rawVideo = streams.find((s) => s.codec_type === 'video');
        const video: VideoStreamInfo | null = rawVideo
          ? {
              index: rawVideo.index,
              codec: rawVideo.codec_name || 'unknown',
              width: rawVideo.width || 0,
              height: rawVideo.height || 0,
              pixFmt: rawVideo.pix_fmt || '',
              fps: parseFps(rawVideo.avg_frame_rate || rawVideo.r_frame_rate),
            }
          : null;

        let audioOrder = 0;
        const audioTracks: AudioTrackInfo[] = streams
          .filter((s) => s.codec_type === 'audio')
          .map((s) => ({
            index: s.index,
            streamOrder: audioOrder++,
            codec: s.codec_name || 'unknown',
            channels: s.channels || 0,
            language: s.tags?.language || 'und',
            title: s.tags?.title || '',
            isDefault: s.disposition?.default === 1,
          }));

        const subtitleTracks: EmbeddedSubtitleInfo[] = streams
          .filter((s) => s.codec_type === 'subtitle')
          .map((s) => {
            const codec = (s.codec_name || 'unknown').toLowerCase();
            return {
              index: s.index,
              codec,
              language: s.tags?.language || 'und',
              title: s.tags?.title || '',
              isDefault: s.disposition?.default === 1,
              isTextBased: TEXT_SUB_CODECS.has(codec),
            };
          });

        const { recommendedMode, reason } = decideMode(ext, video, audioTracks);

        const result: ProbeResult = {
          infoHash: hash,
          fileIndex,
          duration,
          formatName,
          video,
          audioTracks,
          subtitleTracks,
          bundledSubtitles: torrentManager.getBundledSubtitles(hash, fileIndex),
          recommendedMode,
          reason,
        };

        if (result.duration > 0) {
          probeCache.set(key, result);
        }
        resolve(result);
      } catch (err) {
        reject(new Error(`Failed to parse ffprobe output: ${err instanceof Error ? err.message : String(err)}`));
      }
    });
  }).finally(() => {
    inflightProbes.delete(key);
  });

  inflightProbes.set(key, promise);
  return promise;
}
