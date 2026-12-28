export type StreamMode = 'direct' | 'remux' | 'transcode';
export type VideoQuality = 'original' | '1080p' | '720p';
export type TorrentStatus = 'standby' | 'loading' | 'active' | 'paused';

export interface AppSettings {
  autoCleanupOnRemove: boolean;
  singleActiveStream: boolean;
  maxUploadKbps: number;
  maxDownloadKbps: number;
  defaultQuality: VideoQuality;
  autoPlayNext: boolean;
  preferHardwareTranscode: boolean;
}

export interface WatchProgress {
  infoHash: string;
  fileIndex: number;
  fileName: string;
  torrentName: string;
  currentTime: number;
  duration: number;
  updatedAt: number;
}

export interface RecentTorrent {
  infoHash: string;
  name: string;
  magnetURI: string;
  addedAt: number;
}

export interface TorrentFileInfo {
  fileIndex: number;
  displayOrder: number;
  name: string;
  path: string;
  length: number;
  downloaded: number;
  progress: number;
  isVideo: boolean;
  isSubtitle: boolean;
  isSample: boolean;
  extension: string;
}

export interface TorrentSummary {
  infoHash: string;
  name: string;
  magnetURI: string;
  status: TorrentStatus;
  hasSavedTorrent: boolean;
  metadataReady: boolean;
  paused: boolean;
  progress: number;
  downloaded: number;
  uploaded: number;
  length: number;
  downloadSpeed: number;
  uploadSpeed: number;
  numPeers: number;
  ratio: number;
  timeRemaining: number;
  videoCount: number;
  subtitleCount: number;
  files: TorrentFileInfo[];
  addedAt: number;
  error?: string;
}

export interface BatchAddResponse {
  added: TorrentSummary[];
  errors: Array<{ name: string; error: string }>;
}

export interface VideoStreamInfo {
  index: number;
  codec: string;
  width: number;
  height: number;
  pixFmt: string;
  fps: number;
}

export interface AudioTrackInfo {
  index: number;
  streamOrder: number;
  codec: string;
  channels: number;
  language: string;
  title: string;
  isDefault: boolean;
}

export interface EmbeddedSubtitleInfo {
  index: number;
  codec: string;
  language: string;
  title: string;
  isDefault: boolean;
  isTextBased: boolean;
}

export interface BundledSubtitleInfo {
  fileIndex: number;
  name: string;
  path: string;
  language: string;
  extension: string;
}

export interface ProbeResult {
  infoHash: string;
  fileIndex: number;
  duration: number;
  formatName: string;
  video: VideoStreamInfo | null;
  audioTracks: AudioTrackInfo[];
  subtitleTracks: EmbeddedSubtitleInfo[];
  bundledSubtitles: BundledSubtitleInfo[];
  recommendedMode: StreamMode;
  reason: string;
}

export interface HealthResponse {
  ok: boolean;
  ffmpeg: boolean;
  ffprobe: boolean;
  hardwareEncoder: 'h264_videotoolbox' | 'libx264';
  activeTranscodes: number;
  activeTorrents: number;
  standbyTorrents: number;
  lanUrls: string[];
  port: number;
}

export interface ServerEventPayload {
  torrents: TorrentSummary[];
  cacheSizeBytes: number;
  totalDownloadSpeed: number;
  totalUploadSpeed: number;
  totalPeers: number;
}

export interface StateResponse {
  settings: AppSettings;
  watchProgress: Record<string, WatchProgress>;
  recentTorrents: RecentTorrent[];
  cacheSizeBytes: number;
}
