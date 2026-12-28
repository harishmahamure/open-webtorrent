import { useRef, useState, type FormEvent } from 'react';
import { CheckCircle2, Clock, FileUp, Link2, Loader2, Play, Sparkles, X } from 'lucide-react';
import type { RecentTorrent } from '../../shared/types';

export interface BatchNotice {
  message: string;
  errors: Array<{ name: string; error: string }>;
}

interface AddTorrentBarProps {
  onAddMagnet: (magnet: string) => Promise<void>;
  onAddMagnets: (magnets: string[]) => Promise<void>;
  onAddFiles: (files: File[]) => Promise<void>;
  recentTorrents: RecentTorrent[];
  busy: boolean;
  error: string | null;
  notice: BatchNotice | null;
  onClearError: () => void;
  onClearNotice: () => void;
}

export function AddTorrentBar({
  onAddMagnet,
  onAddMagnets,
  onAddFiles,
  recentTorrents,
  busy,
  error,
  notice,
  onClearError,
  onClearNotice,
}: AddTorrentBarProps) {
  const [magnet, setMagnet] = useState('');
  const fileInputRef = useRef<HTMLInputElement>(null);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    const raw = magnet.trim();
    if (!raw || busy) return;
    const tokens = raw.split(/[\s\n]+/).map((s) => s.trim()).filter(Boolean);
    setMagnet('');
    if (tokens.length > 1) {
      await onAddMagnets(tokens);
    } else if (tokens.length === 1) {
      await onAddMagnet(tokens[0]);
    }
  };

  return (
    <section className="rounded-2xl border border-white/[0.08] bg-gradient-to-b from-[#131722] to-[#0f121b] p-5 shadow-xl shadow-black/30 sm:p-6">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Sparkles className="h-4 w-4 text-emerald-400" />
          <h1 className="text-sm font-semibold text-white">Add Torrents to Your Library</h1>
        </div>
        <span className="text-xs text-zinc-500">
          Paste magnet link(s) or drop 10–15+ <span className="text-zinc-300">.torrent</span> files — added in Standby and streamed on demand
        </span>
      </div>

      <form onSubmit={(e) => void handleSubmit(e)} className="flex flex-col gap-2.5 sm:flex-row">
        <div className="relative flex-1">
          <Link2 className="pointer-events-none absolute top-1/2 left-3.5 h-4 w-4 -translate-y-1/2 text-zinc-500" />
          <input
            type="text"
            value={magnet}
            onChange={(e) => {
              setMagnet(e.target.value);
              if (error) onClearError();
            }}
            placeholder="magnet:?xt=urn:btih:... (paste one or several separated by spaces)"
            className="h-11 w-full rounded-xl border border-white/[0.09] bg-[#090b12] pr-4 pl-10 text-sm text-zinc-100 placeholder-zinc-500 transition focus:border-emerald-500/60 focus:ring-2 focus:ring-emerald-500/20 focus:outline-none"
            disabled={busy}
          />
        </div>

        <div className="flex gap-2">
          <input
            ref={fileInputRef}
            type="file"
            multiple
            accept=".torrent,application/x-bittorrent"
            className="hidden"
            onChange={(e) => {
              const files = Array.from(e.target.files || []);
              if (files.length > 0) {
                void onAddFiles(files);
                e.target.value = '';
              }
            }}
          />
          <button
            type="button"
            disabled={busy}
            onClick={() => fileInputRef.current?.click()}
            className="flex h-11 items-center justify-center gap-2 rounded-xl border border-white/[0.09] bg-[#181c29] px-4 text-sm font-medium text-zinc-200 transition hover:border-white/20 hover:bg-[#1f2435] disabled:opacity-50"
            title="Select one or multiple .torrent files"
          >
            <FileUp className="h-4 w-4 text-indigo-300" />
            <span>.torrent(s)</span>
          </button>

          <button
            type="submit"
            disabled={busy || !magnet.trim()}
            className="flex h-11 min-w-[116px] items-center justify-center gap-2 rounded-xl bg-emerald-500 px-5 text-sm font-semibold text-zinc-950 shadow-lg shadow-emerald-500/20 transition hover:bg-emerald-400 disabled:cursor-not-allowed disabled:opacity-45"
          >
            {busy ? (
              <>
                <Loader2 className="h-4 w-4 animate-spin" />
                <span>Adding…</span>
              </>
            ) : (
              <>
                <Play className="h-4 w-4 fill-zinc-950" />
                <span>Stream</span>
              </>
            )}
          </button>
        </div>
      </form>

      {notice && (
        <div className="mt-3 flex items-start justify-between gap-3 rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-3 py-2 text-xs text-emerald-100">
          <div className="space-y-1">
            <div className="flex items-center gap-1.5 font-medium">
              <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-emerald-400" />
              <span>{notice.message}</span>
            </div>
            {notice.errors.length > 0 && (
              <ul className="list-inside list-disc text-[11px] text-amber-200/90">
                {notice.errors.slice(0, 5).map((err, i) => (
                  <li key={`${err.name}-${i}`}>
                    <span className="font-medium">{err.name}:</span> {err.error}
                  </li>
                ))}
                {notice.errors.length > 5 && (
                  <li>…and {notice.errors.length - 5} more failed.</li>
                )}
              </ul>
            )}
          </div>
          <button
            type="button"
            onClick={onClearNotice}
            className="rounded p-0.5 text-emerald-300/80 transition hover:bg-emerald-500/20 hover:text-white"
            aria-label="Dismiss notice"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

      {error && (
        <div className="mt-3 rounded-lg border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs text-rose-200">
          {error}
        </div>
      )}

      {recentTorrents.length > 0 && (
        <div className="mt-4 flex flex-wrap items-center gap-2 border-t border-white/[0.06] pt-3.5">
          <span className="flex items-center gap-1.5 text-[11px] font-medium text-zinc-500">
            <Clock className="h-3 w-3" />
            Recent:
          </span>
          {recentTorrents.slice(0, 6).map((item) => (
            <button
              key={item.infoHash}
              type="button"
              disabled={busy}
              onClick={() => void onAddMagnet(item.magnetURI || item.infoHash)}
              className="max-w-[220px] truncate rounded-full border border-white/[0.07] bg-white/[0.03] px-2.5 py-1 text-[11px] text-zinc-300 transition hover:border-emerald-500/40 hover:bg-emerald-500/10 hover:text-emerald-200 disabled:opacity-50"
              title={`Re-open ${item.name}`}
            >
              {item.name}
            </button>
          ))}
        </div>
      )}
    </section>
  );
}
