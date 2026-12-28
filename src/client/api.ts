import type {
  AppSettings,
  BatchAddResponse,
  HealthResponse,
  ProbeResult,
  RecentTorrent,
  ServerEventPayload,
  StateResponse,
  StreamMode,
  TorrentSummary,
  VideoQuality,
  WatchProgress,
} from '../shared/types';

async function readJson<T>(res: Response): Promise<T> {
  if (!res.ok) {
    let message = `Request failed (${res.status})`;
    try {
      const data = (await res.json()) as { error?: string };
      if (data?.error) message = data.error;
    } catch {
      // Ignore parse error
    }
    throw new Error(message);
  }
  return res.json() as Promise<T>;
}

export const api = {
  async getHealth(): Promise<HealthResponse> {
    return readJson<HealthResponse>(await fetch('/api/health'));
  },

  async getTorrents(): Promise<{
    torrents: TorrentSummary[];
    cacheSizeBytes: number;
    recentTorrents: RecentTorrent[];
  }> {
    return readJson(await fetch('/api/torrents'));
  },

  async addMagnet(magnet: string): Promise<TorrentSummary> {
    return readJson<TorrentSummary>(
      await fetch('/api/torrents', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ magnet }),
      }),
    );
  },

  async addTorrentFile(file: File): Promise<TorrentSummary> {
    const form = new FormData();
    form.append('torrent', file);
    return readJson<TorrentSummary>(
      await fetch('/api/torrents', {
        method: 'POST',
        body: form,
      }),
    );
  },

  async addTorrentFiles(files: File[]): Promise<BatchAddResponse> {
    const form = new FormData();
    for (const file of files) {
      form.append('torrents', file);
    }
    return readJson<BatchAddResponse>(
      await fetch('/api/torrents/batch', {
        method: 'POST',
        body: form,
      }),
    );
  },

  async addMagnets(magnets: string[]): Promise<BatchAddResponse> {
    return readJson<BatchAddResponse>(
      await fetch('/api/torrents/batch', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ magnets }),
      }),
    );
  },

  async activateTorrent(infoHash: string): Promise<TorrentSummary> {
    return readJson<TorrentSummary>(
      await fetch(`/api/torrents/${infoHash}/activate`, { method: 'POST' }),
    );
  },

  async standbyTorrent(infoHash: string): Promise<TorrentSummary> {
    return readJson<TorrentSummary>(
      await fetch(`/api/torrents/${infoHash}/standby`, { method: 'POST' }),
    );
  },

  async removeTorrent(infoHash: string, deleteFiles?: boolean): Promise<{ ok: boolean; cacheSizeBytes: number }> {
    const query = deleteFiles === undefined ? '' : `?deleteFiles=${deleteFiles}`;
    return readJson(await fetch(`/api/torrents/${infoHash}${query}`, { method: 'DELETE' }));
  },

  async pauseTorrent(infoHash: string): Promise<TorrentSummary> {
    return readJson<TorrentSummary>(await fetch(`/api/torrents/${infoHash}/pause`, { method: 'POST' }));
  },

  async resumeTorrent(infoHash: string): Promise<TorrentSummary> {
    return readJson<TorrentSummary>(await fetch(`/api/torrents/${infoHash}/resume`, { method: 'POST' }));
  },

  async probeFile(infoHash: string, fileIndex: number): Promise<ProbeResult> {
    return readJson<ProbeResult>(await fetch(`/api/torrents/${infoHash}/files/${fileIndex}/probe`));
  },

  async getState(): Promise<StateResponse> {
    return readJson<StateResponse>(await fetch('/api/state'));
  },

  async updateSettings(patch: Partial<AppSettings>): Promise<AppSettings> {
    return readJson<AppSettings>(
      await fetch('/api/settings', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(patch),
      }),
    );
  },

  async saveHistory(entry: Omit<WatchProgress, 'updatedAt'>): Promise<WatchProgress> {
    return readJson<WatchProgress>(
      await fetch('/api/history', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(entry),
      }),
    );
  },

  async clearCache(keepLibrary = false): Promise<{ ok: boolean; cacheSizeBytes: number; torrents?: TorrentSummary[] }> {
    const query = keepLibrary ? '?keepLibrary=true' : '';
    return readJson(await fetch(`/api/cache${query}`, { method: 'DELETE' }));
  },

  async fetchText(url: string): Promise<string> {
    const res = await fetch(url);
    if (!res.ok) {
      throw new Error(`Failed to fetch (${res.status})`);
    }
    return res.text();
  },

  getDirectStreamUrl(infoHash: string, fileIndex: number): string {
    return `/api/stream/${infoHash}/${fileIndex}`;
  },

  getPlaylistUrl(infoHash: string, fileIndex: number): string {
    return `/api/stream/${infoHash}/${fileIndex}/playlist.m3u`;
  },

  getTranscodeUrl(
    infoHash: string,
    fileIndex: number,
    opts: { start: number; mode: StreamMode; quality: VideoQuality; audioTrack?: number },
  ): string {
    const params = new URLSearchParams();
    params.set('start', opts.start.toFixed(2));
    params.set('mode', opts.mode === 'remux' ? 'remux' : 'transcode');
    params.set('quality', opts.quality);
    if (opts.audioTrack !== undefined) {
      params.set('audioTrack', String(opts.audioTrack));
    }
    return `/api/transcode/${infoHash}/${fileIndex}?${params.toString()}`;
  },

  getBundledSubtitleUrl(infoHash: string, subFileIndex: number): string {
    return `/api/subtitles/${infoHash}/file/${subFileIndex}`;
  },

  getEmbeddedSubtitleUrl(infoHash: string, fileIndex: number, streamIndex: number): string {
    return `/api/subtitles/${infoHash}/${fileIndex}/embedded/${streamIndex}`;
  },

  subscribeEvents(onPayload: (payload: ServerEventPayload) => void, onStatus?: (connected: boolean) => void): () => void {
    const source = new EventSource('/api/events');
    source.onopen = () => onStatus?.(true);
    source.onmessage = (event) => {
      try {
        const data = JSON.parse(event.data) as ServerEventPayload;
        onPayload(data);
        onStatus?.(true);
      } catch {
        // Ignore malformed tick
      }
    };
    source.onerror = () => {
      onStatus?.(false);
    };
    return () => {
      source.close();
    };
  },
};
