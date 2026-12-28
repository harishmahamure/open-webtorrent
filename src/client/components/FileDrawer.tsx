import { ArrowLeft, Film, Play, Subtitles } from 'lucide-react';
import type { TorrentSummary, WatchProgress } from '../../shared/types';
import { cleanMediaTitle, formatBytes, formatDuration, formatPercent } from '../utils/format';

interface FileDrawerProps {
  torrent: TorrentSummary;
  activeFileIndex?: number | null;
  watchProgress: Record<string, WatchProgress>;
  onSelectFile: (fileIndex: number) => void;
  onBack?: () => void;
  compact?: boolean;
}

export function FileDrawer({
  torrent,
  activeFileIndex = null,
  watchProgress,
  onSelectFile,
  onBack,
  compact = false,
}: FileDrawerProps) {
  const videos = torrent.files.filter((f) => f.isVideo && !f.isSample);
  const samples = torrent.files.filter((f) => f.isVideo && f.isSample);
  const subtitles = torrent.files.filter((f) => f.isSubtitle);
  const displayVideos = videos.length > 0 ? videos : samples;

  const content = (
    <div className="space-y-2">
      {displayVideos.map((file, idx) => {
        const isActive = activeFileIndex === file.fileIndex;
        const wp = watchProgress[`${torrent.infoHash}:${file.fileIndex}`];
        const watchRatio = wp && wp.duration > 0 ? Math.min(1, wp.currentTime / wp.duration) : 0;

        return (
          <button
            key={file.fileIndex}
            onClick={() => onSelectFile(file.fileIndex)}
            className={`group flex w-full items-center gap-3.5 rounded-xl border p-3 text-left transition ${
              isActive
                ? 'border-emerald-500/50 bg-emerald-500/10'
                : 'border-white/[0.06] bg-[#12151f] hover:border-white/15 hover:bg-[#171b28]'
            }`}
          >
            <div
              className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-lg text-xs font-semibold tabular-nums ${
                isActive
                  ? 'bg-emerald-500 text-zinc-950'
                  : 'bg-white/[0.05] text-zinc-400 group-hover:bg-emerald-500/20 group-hover:text-emerald-300'
              }`}
            >
              {isActive ? <Play className="h-3.5 w-3.5 fill-zinc-950 ml-0.5" /> : idx + 1}
            </div>

            <div className="min-w-0 flex-1">
              <div className="flex items-center justify-between gap-2">
                <p
                  className={`truncate text-sm font-medium ${
                    isActive ? 'text-emerald-200' : 'text-zinc-100 group-hover:text-white'
                  }`}
                  title={file.name}
                >
                  {cleanMediaTitle(file.name)}
                </p>
                <span className="shrink-0 text-[11px] uppercase text-zinc-500">
                  {file.extension.replace('.', '')}
                </span>
              </div>

              <div className="mt-1 flex items-center gap-3 text-[11px] text-zinc-400 tabular-nums">
                <span>{formatBytes(file.length)}</span>
                <span>Cached {formatPercent(file.progress)}</span>
                {wp && wp.currentTime > 5 && wp.duration > 0 && (
                  <span className="text-emerald-400">
                    {watchRatio >= 0.95
                      ? 'Watched'
                      : `Resume ${formatDuration(wp.currentTime)}`}
                  </span>
                )}
              </div>

              {watchRatio > 0 && (
                <div className="mt-1.5 h-1 w-full overflow-hidden rounded-full bg-white/[0.06]">
                  <div
                    className="h-full rounded-full bg-emerald-400"
                    style={{ width: `${watchRatio * 100}%` }}
                  />
                </div>
              )}
            </div>
          </button>
        );
      })}

      {subtitles.length > 0 && (
        <div className="mt-4 rounded-xl border border-white/[0.06] bg-white/[0.02] p-3">
          <div className="mb-1.5 flex items-center gap-1.5 text-[11px] font-medium text-indigo-300">
            <Subtitles className="h-3.5 w-3.5" />
            Bundled Subtitles ({subtitles.length})
          </div>
          <div className="flex flex-wrap gap-1.5">
            {subtitles.map((sub) => (
              <span
                key={sub.fileIndex}
                className="max-w-full truncate rounded-md bg-white/[0.05] px-2 py-0.5 text-[11px] text-zinc-400"
                title={sub.path}
              >
                {sub.name}
              </span>
            ))}
          </div>
        </div>
      )}
    </div>
  );

  if (compact) {
    return content;
  }

  return (
    <section className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          {onBack && (
            <button
              onClick={onBack}
              className="flex h-9 items-center gap-1.5 rounded-lg border border-white/[0.08] bg-[#12151f] px-3 text-xs font-medium text-zinc-300 transition hover:border-white/20 hover:text-white"
            >
              <ArrowLeft className="h-3.5 w-3.5" />
              <span>Library</span>
            </button>
          )}
          <div>
            <div className="flex items-center gap-2">
              <Film className="h-4 w-4 text-emerald-400" />
              <h2 className="text-base font-semibold text-white">
                {cleanMediaTitle(torrent.name)}
              </h2>
            </div>
            <p className="text-xs text-zinc-500 tabular-nums">
              {displayVideos.length} video{displayVideos.length === 1 ? '' : 's'} · {formatBytes(torrent.length)}
            </p>
          </div>
        </div>
      </div>

      {content}
    </section>
  );
}
