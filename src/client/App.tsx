import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { FileUp } from 'lucide-react';
import { api } from './api';
import type {
  AppSettings,
  RecentTorrent,
  TorrentSummary,
  WatchProgress,
} from '../shared/types';
import { Header } from './components/Header';
import { AddTorrentBar, type BatchNotice } from './components/AddTorrentBar';
import { TorrentList } from './components/TorrentList';
import { FileDrawer } from './components/FileDrawer';
import { VideoPlayer } from './components/VideoPlayer';
import { SettingsModal } from './components/SettingsModal';

type ViewState =
  | { kind: 'library' }
  | { kind: 'torrent'; infoHash: string }
  | { kind: 'player'; infoHash: string; fileIndex: number };

const DEFAULT_SETTINGS: AppSettings = {
  autoCleanupOnRemove: true,
  singleActiveStream: true,
  maxUploadKbps: 0,
  maxDownloadKbps: 0,
  defaultQuality: 'original',
  autoPlayNext: true,
  preferHardwareTranscode: true,
};

export function App() {
  const [torrents, setTorrents] = useState<TorrentSummary[]>([]);
  const [cacheSizeBytes, setCacheSizeBytes] = useState(0);
  const [totalDownloadSpeed, setTotalDownloadSpeed] = useState(0);
  const [totalUploadSpeed, setTotalUploadSpeed] = useState(0);
  const [totalPeers, setTotalPeers] = useState(0);
  const [connected, setConnected] = useState(false);

  const [settings, setSettings] = useState<AppSettings>(DEFAULT_SETTINGS);
  const [watchProgress, setWatchProgress] = useState<Record<string, WatchProgress>>({});
  const [recentTorrents, setRecentTorrents] = useState<RecentTorrent[]>([]);
  const [lanUrls, setLanUrls] = useState<string[]>([]);
  const [hardwareEncoder, setHardwareEncoder] = useState<'h264_videotoolbox' | 'libx264'>('libx264');

  const [view, setView] = useState<ViewState>({ kind: 'library' });
  const [adding, setAdding] = useState(false);
  const [addError, setAddError] = useState<string | null>(null);
  const [batchNotice, setBatchNotice] = useState<BatchNotice | null>(null);
  const [showSettings, setShowSettings] = useState(false);
  const [isDraggingFile, setIsDraggingFile] = useState(false);

  const pendingAutoOpenRef = useRef<string | null>(null);
  const dragDepthRef = useRef(0);

  // Initial state & health fetch
  useEffect(() => {
    void api
      .getHealth()
      .then((h) => {
        setLanUrls(h.lanUrls || []);
        setHardwareEncoder(h.hardwareEncoder);
      })
      .catch(() => {});

    void api
      .getState()
      .then((s) => {
        setSettings(s.settings);
        setWatchProgress(s.watchProgress || {});
        setRecentTorrents(s.recentTorrents || []);
        setCacheSizeBytes(s.cacheSizeBytes || 0);
      })
      .catch(() => {});
  }, []);

  // SSE subscription for live updates
  useEffect(() => {
    return api.subscribeEvents(
      (payload) => {
        setTorrents(payload.torrents);
        setCacheSizeBytes(payload.cacheSizeBytes);
        setTotalDownloadSpeed(payload.totalDownloadSpeed);
        setTotalUploadSpeed(payload.totalUploadSpeed);
        setTotalPeers(payload.totalPeers);

        // Auto-open torrent when metadata arrives for a freshly added magnet/.torrent
        const pendingHash = pendingAutoOpenRef.current;
        if (pendingHash) {
          const match = payload.torrents.find((t) => t.infoHash === pendingHash);
          if (match && match.metadataReady) {
            pendingAutoOpenRef.current = null;
            const videos = match.files.filter((f) => f.isVideo && !f.isSample);
            if (videos.length === 1) {
              setView({ kind: 'player', infoHash: match.infoHash, fileIndex: videos[0].fileIndex });
            } else if (videos.length > 1) {
              setView({ kind: 'torrent', infoHash: match.infoHash });
            }
          }
        }
      },
      (isConnected) => setConnected(isConnected),
    );
  }, []);

  const refreshRecent = useCallback(() => {
    void api
      .getState()
      .then((s) => {
        setRecentTorrents(s.recentTorrents || []);
        setCacheSizeBytes(s.cacheSizeBytes || 0);
      })
      .catch(() => {});
  }, []);

  const handleAddedTorrent = useCallback(
    (summary: TorrentSummary) => {
      setTorrents((prev) => {
        const exists = prev.some((t) => t.infoHash === summary.infoHash);
        return exists ? prev.map((t) => (t.infoHash === summary.infoHash ? summary : t)) : [summary, ...prev];
      });
      refreshRecent();

      if (summary.metadataReady) {
        pendingAutoOpenRef.current = null;
        const videos = summary.files.filter((f) => f.isVideo && !f.isSample);
        if (videos.length === 1) {
          setView({ kind: 'player', infoHash: summary.infoHash, fileIndex: videos[0].fileIndex });
        } else if (videos.length > 1) {
          setView({ kind: 'torrent', infoHash: summary.infoHash });
        }
      } else {
        pendingAutoOpenRef.current = summary.infoHash;
      }
    },
    [refreshRecent],
  );

  const handleAddMagnet = useCallback(
    async (magnet: string) => {
      setAdding(true);
      setAddError(null);
      setBatchNotice(null);
      try {
        const summary = await api.addMagnet(magnet);
        handleAddedTorrent(summary);
      } catch (err) {
        setAddError(err instanceof Error ? err.message : 'Failed to add magnet link');
      } finally {
        setAdding(false);
      }
    },
    [handleAddedTorrent],
  );

  const handleAddMagnets = useCallback(
    async (magnets: string[]) => {
      setAdding(true);
      setAddError(null);
      setBatchNotice(null);
      try {
        const res = await api.addMagnets(magnets);
        if (res.added.length > 0) {
          setTorrents((prev) => {
            const byHash = new Map(prev.map((t) => [t.infoHash, t]));
            for (const s of res.added) byHash.set(s.infoHash, s);
            return Array.from(byHash.values());
          });
          refreshRecent();
        }
        setBatchNotice({
          message: `Added ${res.added.length} torrent${res.added.length === 1 ? '' : 's'} — ready to stream on demand`,
          errors: res.errors,
        });
      } catch (err) {
        setAddError(err instanceof Error ? err.message : 'Failed to add magnet links');
      } finally {
        setAdding(false);
      }
    },
    [refreshRecent],
  );

  const handleAddFiles = useCallback(
    async (files: File[]) => {
      if (files.length === 0) return;
      setAdding(true);
      setAddError(null);
      setBatchNotice(null);
      try {
        if (files.length === 1) {
          const summary = await api.addTorrentFile(files[0]);
          handleAddedTorrent(summary);
          return;
        }
        const res = await api.addTorrentFiles(files);
        if (res.added.length > 0) {
          setTorrents((prev) => {
            const byHash = new Map(prev.map((t) => [t.infoHash, t]));
            for (const s of res.added) byHash.set(s.infoHash, s);
            return Array.from(byHash.values());
          });
          refreshRecent();
        }
        setBatchNotice({
          message: `Added ${res.added.length} torrent${res.added.length === 1 ? '' : 's'} in Standby — ready to stream on demand`,
          errors: res.errors,
        });
      } catch (err) {
        setAddError(err instanceof Error ? err.message : 'Failed to add .torrent files');
      } finally {
        setAdding(false);
      }
    },
    [handleAddedTorrent, refreshRecent],
  );

  // Global drag-and-drop for one or multiple .torrent files
  useEffect(() => {
    const onDragEnter = (e: DragEvent) => {
      if (!e.dataTransfer?.types.includes('Files')) return;
      e.preventDefault();
      dragDepthRef.current += 1;
      setIsDraggingFile(true);
    };
    const onDragOver = (e: DragEvent) => {
      if (!e.dataTransfer?.types.includes('Files')) return;
      e.preventDefault();
    };
    const onDragLeave = (e: DragEvent) => {
      if (!e.dataTransfer?.types.includes('Files')) return;
      e.preventDefault();
      dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
      if (dragDepthRef.current === 0) setIsDraggingFile(false);
    };
    const onDrop = (e: DragEvent) => {
      e.preventDefault();
      dragDepthRef.current = 0;
      setIsDraggingFile(false);
      const torrentFiles = Array.from(e.dataTransfer?.files || []).filter((f) =>
        f.name.toLowerCase().endsWith('.torrent'),
      );
      if (torrentFiles.length > 0) {
        void handleAddFiles(torrentFiles);
      } else if (e.dataTransfer?.files?.length) {
        setAddError('Please drop valid .torrent file(s).');
      }
    };

    window.addEventListener('dragenter', onDragEnter);
    window.addEventListener('dragover', onDragOver);
    window.addEventListener('dragleave', onDragLeave);
    window.addEventListener('drop', onDrop);
    return () => {
      window.removeEventListener('dragenter', onDragEnter);
      window.removeEventListener('dragover', onDragOver);
      window.removeEventListener('dragleave', onDragLeave);
      window.removeEventListener('drop', onDrop);
    };
  }, [handleAddFiles]);

  const handleStandbyTorrent = useCallback(async (infoHash: string) => {
    try {
      const updated = await api.standbyTorrent(infoHash);
      setTorrents((prev) => prev.map((t) => (t.infoHash === updated.infoHash ? updated : t)));
    } catch {
      // Ignore transient error
    }
  }, []);

  const handleTogglePause = useCallback(async (torrent: TorrentSummary) => {
    try {
      const updated = torrent.paused
        ? await api.resumeTorrent(torrent.infoHash)
        : await api.pauseTorrent(torrent.infoHash);
      setTorrents((prev) => prev.map((t) => (t.infoHash === updated.infoHash ? updated : t)));
    } catch {
      // Ignore transient error
    }
  }, []);

  const handleRemoveTorrent = useCallback(
    async (infoHash: string) => {
      try {
        const res = await api.removeTorrent(infoHash);
        setTorrents((prev) => prev.filter((t) => t.infoHash !== infoHash));
        setCacheSizeBytes(res.cacheSizeBytes);
        if (view.kind !== 'library' && view.infoHash === infoHash) {
          setView({ kind: 'library' });
        }
      } catch {
        // Ignore
      }
    },
    [view],
  );

  const handleSaveProgress = useCallback((entry: Omit<WatchProgress, 'updatedAt'>) => {
    const key = `${entry.infoHash.toLowerCase()}:${entry.fileIndex}`;
    const record: WatchProgress = { ...entry, updatedAt: Date.now() };
    setWatchProgress((prev) => ({ ...prev, [key]: record }));
    void api.saveHistory(entry).catch(() => {});
  }, []);

  const handleSaveSettings = useCallback(async (patch: Partial<AppSettings>) => {
    const updated = await api.updateSettings(patch);
    setSettings(updated);
  }, []);

  const handleClearCache = useCallback(async (keepLibrary: boolean) => {
    const res = await api.clearCache(keepLibrary);
    if (res.torrents) {
      setTorrents(res.torrents);
    } else if (!keepLibrary) {
      setTorrents([]);
    }
    setCacheSizeBytes(res.cacheSizeBytes);
    setView({ kind: 'library' });
  }, []);

  const activeTorrent = useMemo(() => {
    if (view.kind === 'library') return null;
    return torrents.find((t) => t.infoHash === view.infoHash) || null;
  }, [torrents, view]);

  const activeFile = useMemo(() => {
    if (view.kind !== 'player' || !activeTorrent) return null;
    return activeTorrent.files.find((f) => f.fileIndex === view.fileIndex) || null;
  }, [activeTorrent, view]);

  const nextFile = useMemo(() => {
    if (!activeTorrent || !activeFile) return null;
    const videos = activeTorrent.files.filter((f) => f.isVideo && !f.isSample);
    const pos = videos.findIndex((f) => f.fileIndex === activeFile.fileIndex);
    if (pos === -1 || pos + 1 >= videos.length) return null;
    return videos[pos + 1];
  }, [activeTorrent, activeFile]);

  return (
    <div className="min-h-screen bg-[#090a0f] text-zinc-100">
      <Header
        totalDownloadSpeed={totalDownloadSpeed}
        totalUploadSpeed={totalUploadSpeed}
        totalPeers={totalPeers}
        cacheSizeBytes={cacheSizeBytes}
        lanUrls={lanUrls}
        connected={connected}
        onOpenSettings={() => setShowSettings(true)}
        onGoHome={() => setView({ kind: 'library' })}
      />

      <main className="mx-auto max-w-7xl space-y-6 px-4 py-6 sm:px-6">
        {view.kind === 'player' && activeTorrent && activeFile ? (
          <VideoPlayer
            torrent={activeTorrent}
            file={activeFile}
            nextFile={nextFile}
            settings={settings}
            lanUrls={lanUrls}
            watchProgress={watchProgress}
            onSelectFile={(fileIndex) =>
              setView({ kind: 'player', infoHash: activeTorrent.infoHash, fileIndex })
            }
            onBack={() => {
              const videos = activeTorrent.files.filter((f) => f.isVideo && !f.isSample);
              setView(
                videos.length > 1
                  ? { kind: 'torrent', infoHash: activeTorrent.infoHash }
                  : { kind: 'library' },
              );
            }}
            onSaveProgress={handleSaveProgress}
          />
        ) : view.kind === 'torrent' && activeTorrent ? (
          <FileDrawer
            torrent={activeTorrent}
            watchProgress={watchProgress}
            onSelectFile={(fileIndex) =>
              setView({ kind: 'player', infoHash: activeTorrent.infoHash, fileIndex })
            }
            onBack={() => setView({ kind: 'library' })}
          />
        ) : (
          <>
            <AddTorrentBar
              onAddMagnet={handleAddMagnet}
              onAddMagnets={handleAddMagnets}
              onAddFiles={handleAddFiles}
              recentTorrents={recentTorrents}
              busy={adding}
              error={addError}
              notice={batchNotice}
              onClearError={() => setAddError(null)}
              onClearNotice={() => setBatchNotice(null)}
            />
            <TorrentList
              torrents={torrents}
              watchProgress={watchProgress}
              onPlayFile={(infoHash, fileIndex) => setView({ kind: 'player', infoHash, fileIndex })}
              onOpenTorrent={(infoHash) => setView({ kind: 'torrent', infoHash })}
              onTogglePause={(t) => void handleTogglePause(t)}
              onStandbyTorrent={(hash) => void handleStandbyTorrent(hash)}
              onRemoveTorrent={(hash) => void handleRemoveTorrent(hash)}
            />
          </>
        )}
      </main>

      {/* Global Drag & Drop Overlay */}
      {isDraggingFile && (
        <div className="pointer-events-none fixed inset-0 z-50 flex flex-col items-center justify-center bg-[#090a0f]/85 backdrop-blur-md">
          <div className="flex flex-col items-center rounded-3xl border-2 border-dashed border-emerald-400/70 bg-emerald-500/10 px-12 py-10 text-center">
            <FileUp className="mb-3 h-12 w-12 text-emerald-400" />
            <p className="text-lg font-semibold text-white">Drop .torrent files to add to your library</p>
            <p className="mt-1 text-xs text-zinc-300">Supports 15+ files — added in Standby mode, streamed on demand</p>
          </div>
        </div>
      )}

      {showSettings && (
        <SettingsModal
          settings={settings}
          cacheSizeBytes={cacheSizeBytes}
          hardwareEncoder={hardwareEncoder}
          lanUrls={lanUrls}
          onSave={handleSaveSettings}
          onClearCache={handleClearCache}
          onClose={() => setShowSettings(false)}
        />
      )}
    </div>
  );
}
