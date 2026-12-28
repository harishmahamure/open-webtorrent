import { useMemo, useState } from 'react';
import {
  ArrowDown,
  ArrowUp,
  Film,
  FolderOpen,
  Loader2,
  Pause,
  Play,
  Search,
  Square,
  Subtitles,
  Trash2,
  Users,
  X,
} from 'lucide-react';
import type { TorrentSummary, WatchProgress } from '../../shared/types';
import { cleanMediaTitle, formatBytes, formatEta, formatPercent, formatSpeed } from '../utils/format';

type StatusFilter = 'all' | 'active' | 'standby';

interface TorrentListProps {
  torrents: TorrentSummary[];
  watchProgress: Record<string, WatchProgress>;
  onPlayFile: (infoHash: string, fileIndex: number) => void;
  onOpenTorrent: (infoHash: string) => void;
  onTogglePause: (torrent: TorrentSummary) => void;
  onStandbyTorrent: (infoHash: string) => void;
  onRemoveTorrent: (infoHash: string) => void;
}

export function TorrentList({
  torrents,
  watchProgress,
  onPlayFile,
  onOpenTorrent,
  onTogglePause,
  onStandbyTorrent,
  onRemoveTorrent,
}: TorrentListProps) {
  const [search, setSearch] = useState('');
  const [filter, setFilter] = useState<StatusFilter>('all');

  const counts = useMemo(() => {
    let active = 0;
    let standby = 0;
    for (const t of torrents) {
      if (t.status === 'standby') standby++;
      else active++;
    }
    return { all: torrents.length, active, standby };
  }, [torrents]);

  const filteredTorrents = useMemo(() => {
    const q = search.trim().toLowerCase();
    return torrents.filter((t) => {
      if (filter === 'standby' && t.status !== 'standby') return false;
      if (filter === 'active' && t.status === 'standby') return false;
      if (q && !t.name.toLowerCase().includes(q) && !cleanMediaTitle(t.name).toLowerCase().includes(q)) {
        return false;
      }
      return true;
    });
  }, [torrents, search, filter]);

  if (torrents.length === 0) {
    return (
      <div className="flex flex-col items-center justify-center rounded-2xl border border-dashed border-white/[0.09] bg-[#0e1118]/60 px-6 py-20 text-center">
        <div className="mb-4 flex h-14 w-14 items-center justify-center rounded-2xl border border-white/[0.08] bg-[#141824]">
          <Film className="h-6 w-6 text-zinc-400" />
        </div>
        <h2 className="text-base font-medium text-zinc-200">Your on-demand library is empty</h2>
        <p className="mt-1.5 max-w-sm text-sm text-zinc-500">
          Paste magnet links above or drag and drop 10–15+ <span className="text-zinc-300">.torrent</span> files anywhere in this window. They stay in Standby at 0 B/s until you press Watch.
        </p>
      </div>
    );
  }

  return (
    <section className="space-y-3">
      <div className="flex flex-col gap-3 px-1 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex flex-wrap items-center gap-2">
          <h2 className="text-xs font-semibold tracking-wider text-zinc-400 uppercase">
            Library ({torrents.length})
          </h2>

          {torrents.length > 1 && (
            <div className="flex items-center gap-1 rounded-lg border border-white/[0.07] bg-[#12151f] p-0.5 text-[11px]">
              {(
                [
                  { id: 'all', label: `All ${counts.all}` },
                  { id: 'active', label: `Streaming ${counts.active}` },
                  { id: 'standby', label: `On Demand ${counts.standby}` },
                ] as const
              ).map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setFilter(tab.id)}
                  className={`rounded-md px-2.5 py-1 font-medium transition tabular-nums ${
                    filter === tab.id
                      ? 'bg-white/[0.12] text-white'
                      : 'text-zinc-400 hover:text-zinc-200'
                  }`}
                >
                  {tab.label}
                </button>
              ))}
            </div>
          )}
        </div>

        {torrents.length >= 4 ? (
          <div className="relative w-full sm:w-64">
            <Search className="pointer-events-none absolute top-1/2 left-3 h-3.5 w-3.5 -translate-y-1/2 text-zinc-500" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Filter library…"
              className="h-8 w-full rounded-lg border border-white/[0.08] bg-[#12151f] pr-7 pl-8 text-xs text-zinc-100 placeholder-zinc-500 transition focus:border-emerald-500/50 focus:outline-none"
            />
            {search && (
              <button
                type="button"
                onClick={() => setSearch('')}
                className="absolute top-1/2 right-2 -translate-y-1/2 text-zinc-500 hover:text-zinc-200"
                aria-label="Clear filter"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            )}
          </div>
        ) : (
          <span className="text-xs text-zinc-500">On-demand streaming enabled</span>
        )}
      </div>

      {filteredTorrents.length === 0 ? (
        <div className="rounded-2xl border border-white/[0.07] bg-[#0e1118]/60 px-6 py-10 text-center text-xs text-zinc-400">
          No torrents match your current filter.
        </div>
      ) : (
        <div className="grid gap-3">
          {filteredTorrents.map((torrent) => {
            const videos = torrent.files.filter((f) => f.isVideo && !f.isSample);
            const firstVideo = videos[0] || torrent.files.find((f) => f.isVideo);

            const resumeEntry = videos
              .map((v) => ({
                file: v,
                wp: watchProgress[`${torrent.infoHash}:${v.fileIndex}`],
              }))
              .filter(
                (item) =>
                  item.wp &&
                  item.wp.currentTime > 10 &&
                  item.wp.duration > 0 &&
                  item.wp.currentTime / item.wp.duration < 0.95,
              )
              .sort((a, b) => (b.wp?.updatedAt || 0) - (a.wp?.updatedAt || 0))[0];

            const targetPlayFile = resumeEntry?.file || firstVideo;
            const isSeries = videos.length > 1;
            const isStandby = torrent.status === 'standby';
            const isActive = torrent.status === 'active';
            const isPaused = torrent.status === 'paused';

            return (
              <div
                key={torrent.infoHash}
                className={`group rounded-2xl border p-4 transition sm:p-5 ${
                  isActive
                    ? 'border-emerald-500/35 bg-[#121820]'
                    : 'border-white/[0.08] bg-[#12151f] hover:border-white/[0.15]'
                }`}
              >
                <div className="flex flex-col gap-4 md:flex-row md:items-center md:justify-between">
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2.5">
                      {!torrent.metadataReady ? (
                        <Loader2 className="h-4 w-4 shrink-0 animate-spin text-emerald-400" />
                      ) : (
                        <Film
                          className={`h-4 w-4 shrink-0 ${
                            isActive ? 'text-emerald-400' : isStandby ? 'text-indigo-300/80' : 'text-zinc-400'
                          }`}
                        />
                      )}
                      <button
                        onClick={() =>
                          isSeries
                            ? onOpenTorrent(torrent.infoHash)
                            : targetPlayFile
                              ? onPlayFile(torrent.infoHash, targetPlayFile.fileIndex)
                              : onOpenTorrent(torrent.infoHash)
                        }
                        className="truncate text-left text-[15px] font-semibold text-white transition hover:text-emerald-300"
                        title={torrent.name}
                      >
                        {cleanMediaTitle(torrent.name)}
                      </button>

                      {isActive && (
                        <span className="shrink-0 rounded-full bg-emerald-500/15 px-2 py-0.5 text-[10px] font-medium text-emerald-300">
                          Streaming
                        </span>
                      )}
                      {isStandby && (
                        <span className="shrink-0 rounded-full bg-indigo-500/15 px-2 py-0.5 text-[10px] font-medium text-indigo-300">
                          On Demand
                        </span>
                      )}
                      {isPaused && (
                        <span className="shrink-0 rounded-full bg-amber-500/15 px-2 py-0.5 text-[10px] font-medium text-amber-300">
                          Paused
                        </span>
                      )}
                    </div>

                    {torrent.error && (
                      <p className="mt-1 text-xs text-rose-400">{torrent.error}</p>
                    )}

                    <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-zinc-400 tabular-nums">
                      {!torrent.metadataReady ? (
                        <span className="text-emerald-300/90">
                          Fetching metadata from peers…
                        </span>
                      ) : (
                        <>
                          <span>{formatBytes(torrent.length)}</span>
                          <span>
                            {videos.length} {videos.length === 1 ? 'video' : 'episodes'}
                          </span>
                          {torrent.subtitleCount > 0 && (
                            <span className="flex items-center gap-1 text-indigo-300">
                              <Subtitles className="h-3.5 w-3.5" />
                              {torrent.subtitleCount} sub{torrent.subtitleCount > 1 ? 's' : ''}
                            </span>
                          )}
                        </>
                      )}

                      {isStandby ? (
                        <span className="text-zinc-500">Ready — 0 B/s until played</span>
                      ) : (
                        <>
                          <span className="flex items-center gap-1 text-emerald-400">
                            <ArrowDown className="h-3 w-3" />
                            {formatSpeed(torrent.downloadSpeed)}
                          </span>
                          <span className="flex items-center gap-1 text-indigo-300">
                            <ArrowUp className="h-3 w-3" />
                            {formatSpeed(torrent.uploadSpeed)}
                          </span>
                          <span className="flex items-center gap-1">
                            <Users className="h-3 w-3 text-zinc-500" />
                            {torrent.numPeers} peer{torrent.numPeers === 1 ? '' : 's'}
                          </span>
                          {torrent.downloadSpeed > 0 && torrent.progress < 1 && (
                            <span className="text-zinc-500">
                              ETA {formatEta(torrent.timeRemaining)}
                            </span>
                          )}
                        </>
                      )}
                    </div>

                    {/* Progress Bar only when live (active / paused / loading) */}
                    {!isStandby && (
                      <div className="mt-3 flex items-center gap-3">
                        <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-white/[0.06]">
                          <div
                            className={`h-full rounded-full transition-all duration-500 ${
                              isPaused
                                ? 'bg-amber-400/70'
                                : 'bg-gradient-to-r from-emerald-500 to-indigo-400'
                            }`}
                            style={{
                              width: `${Math.max(torrent.metadataReady ? 1 : 0, torrent.progress * 100)}%`,
                            }}
                          />
                        </div>
                        <span className="w-11 text-right text-[11px] font-medium text-zinc-300 tabular-nums">
                          {formatPercent(torrent.progress)}
                        </span>
                      </div>
                    )}
                  </div>

                  {/* Actions */}
                  <div className="flex shrink-0 items-center gap-2">
                    {targetPlayFile && (
                      <button
                        onClick={() => onPlayFile(torrent.infoHash, targetPlayFile.fileIndex)}
                        className="flex h-9 items-center gap-1.5 rounded-xl bg-emerald-500 px-4 text-xs font-semibold text-zinc-950 shadow-md shadow-emerald-500/20 transition hover:bg-emerald-400"
                      >
                        <Play className="h-3.5 w-3.5 fill-zinc-950" />
                        <span>{resumeEntry ? 'Resume' : 'Watch'}</span>
                      </button>
                    )}

                    {torrent.metadataReady && (isSeries || torrent.files.length > 1) && (
                      <button
                        onClick={() => onOpenTorrent(torrent.infoHash)}
                        className="flex h-9 items-center gap-1.5 rounded-xl border border-white/[0.09] bg-[#181c29] px-3.5 text-xs font-medium text-zinc-200 transition hover:border-white/20 hover:bg-[#202638]"
                      >
                        <FolderOpen className="h-3.5 w-3.5 text-zinc-400" />
                        <span>{isSeries ? 'Episodes' : 'Files'}</span>
                      </button>
                    )}

                    {!isStandby && (
                      <>
                        <button
                          onClick={() => onTogglePause(torrent)}
                          className="flex h-9 w-9 items-center justify-center rounded-xl border border-white/[0.08] bg-[#181c29] text-zinc-300 transition hover:border-white/20 hover:text-white"
                          title={isPaused ? 'Resume torrent' : 'Pause torrent'}
                        >
                          {isPaused ? (
                            <Play className="h-3.5 w-3.5" />
                          ) : (
                            <Pause className="h-3.5 w-3.5" />
                          )}
                        </button>

                        {torrent.hasSavedTorrent && (
                          <button
                            onClick={() => onStandbyTorrent(torrent.infoHash)}
                            className="flex h-9 w-9 items-center justify-center rounded-xl border border-white/[0.08] bg-[#181c29] text-zinc-300 transition hover:border-indigo-500/40 hover:bg-indigo-500/10 hover:text-indigo-200"
                            title="Stop streaming (return to Standby, keep in library)"
                          >
                            <Square className="h-3 w-3 fill-current" />
                          </button>
                        )}
                      </>
                    )}

                    <button
                      onClick={() => onRemoveTorrent(torrent.infoHash)}
                      className="flex h-9 w-9 items-center justify-center rounded-xl border border-white/[0.08] bg-[#181c29] text-zinc-400 transition hover:border-rose-500/40 hover:bg-rose-500/10 hover:text-rose-300"
                      title="Remove from library"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
}
