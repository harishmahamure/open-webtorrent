import fs from 'node:fs';
import { DEFAULT_SETTINGS, STATE_FILE, ensureDirectories } from './config.js';
import type { AppSettings, RecentTorrent, WatchProgress } from '../shared/types.js';

interface PersistedState {
  settings: AppSettings;
  watchProgress: Record<string, WatchProgress>;
  recentTorrents: RecentTorrent[];
}

const MAX_RECENT = 30;
const MAX_HISTORY = 200;

class StateStore {
  private data: PersistedState;
  private saveTimer: NodeJS.Timeout | null = null;

  constructor() {
    ensureDirectories();
    this.data = this.load();
  }

  private load(): PersistedState {
    try {
      if (!fs.existsSync(STATE_FILE)) {
        return {
          settings: { ...DEFAULT_SETTINGS },
          watchProgress: {},
          recentTorrents: [],
        };
      }
      const raw = fs.readFileSync(STATE_FILE, 'utf8');
      const parsed = JSON.parse(raw) as Partial<PersistedState>;
      return {
        settings: { ...DEFAULT_SETTINGS, ...(parsed.settings || {}) },
        watchProgress: parsed.watchProgress || {},
        recentTorrents: Array.isArray(parsed.recentTorrents) ? parsed.recentTorrents.slice(0, MAX_RECENT) : [],
      };
    } catch {
      return {
        settings: { ...DEFAULT_SETTINGS },
        watchProgress: {},
        recentTorrents: [],
      };
    }
  }

  private scheduleSave(): void {
    if (this.saveTimer) return;
    this.saveTimer = setTimeout(() => {
      this.saveTimer = null;
      this.flushSync();
    }, 250);
  }

  public flushSync(): void {
    try {
      ensureDirectories();
      const tmpPath = `${STATE_FILE}.tmp`;
      fs.writeFileSync(tmpPath, JSON.stringify(this.data, null, 2), 'utf8');
      fs.renameSync(tmpPath, STATE_FILE);
    } catch (err) {
      console.error('[state] Failed to persist state:', err);
    }
  }

  public getSettings(): AppSettings {
    return { ...this.data.settings };
  }

  public updateSettings(patch: Partial<AppSettings>): AppSettings {
    const next: AppSettings = {
      ...this.data.settings,
      ...patch,
    };
    next.maxUploadKbps = Math.max(0, Math.round(Number(next.maxUploadKbps) || 0));
    next.maxDownloadKbps = Math.max(0, Math.round(Number(next.maxDownloadKbps) || 0));
    if (!['original', '1080p', '720p'].includes(next.defaultQuality)) {
      next.defaultQuality = 'original';
    }
    this.data.settings = next;
    this.scheduleSave();
    return this.getSettings();
  }

  public getWatchProgress(): Record<string, WatchProgress> {
    return { ...this.data.watchProgress };
  }

  public upsertWatchProgress(entry: Omit<WatchProgress, 'updatedAt'>): WatchProgress {
    const key = `${entry.infoHash.toLowerCase()}:${entry.fileIndex}`;
    const record: WatchProgress = {
      ...entry,
      infoHash: entry.infoHash.toLowerCase(),
      updatedAt: Date.now(),
    };
    this.data.watchProgress[key] = record;

    // Trim oldest entries if history grows too large
    const keys = Object.keys(this.data.watchProgress);
    if (keys.length > MAX_HISTORY) {
      keys
        .sort((a, b) => this.data.watchProgress[a].updatedAt - this.data.watchProgress[b].updatedAt)
        .slice(0, keys.length - MAX_HISTORY)
        .forEach((k) => delete this.data.watchProgress[k]);
    }

    this.scheduleSave();
    return record;
  }

  public getRecentTorrents(): RecentTorrent[] {
    return [...this.data.recentTorrents];
  }

  public addRecentTorrent(entry: Omit<RecentTorrent, 'addedAt'>): void {
    const hash = entry.infoHash.toLowerCase();
    const filtered = this.data.recentTorrents.filter((t) => t.infoHash.toLowerCase() !== hash);
    filtered.unshift({
      infoHash: hash,
      name: entry.name || hash,
      magnetURI: entry.magnetURI,
      addedAt: Date.now(),
    });
    this.data.recentTorrents = filtered.slice(0, MAX_RECENT);
    this.scheduleSave();
  }
}

export const stateStore = new StateStore();
