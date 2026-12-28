import { useState } from 'react';
import {
  ArrowDown,
  ArrowUp,
  Check,
  Copy,
  HardDrive,
  Play,
  Settings,
  Smartphone,
  Users,
  X,
} from 'lucide-react';
import { formatBytes, formatSpeed } from '../utils/format';

interface HeaderProps {
  totalDownloadSpeed: number;
  totalUploadSpeed: number;
  totalPeers: number;
  cacheSizeBytes: number;
  lanUrls: string[];
  connected: boolean;
  onOpenSettings: () => void;
  onGoHome: () => void;
}

export function Header({
  totalDownloadSpeed,
  totalUploadSpeed,
  totalPeers,
  cacheSizeBytes,
  lanUrls,
  connected,
  onOpenSettings,
  onGoHome,
}: HeaderProps) {
  const [showLan, setShowLan] = useState(false);
  const [copiedUrl, setCopiedUrl] = useState<string | null>(null);

  const copyUrl = async (url: string) => {
    try {
      await navigator.clipboard.writeText(url);
      setCopiedUrl(url);
      setTimeout(() => setCopiedUrl(null), 1800);
    } catch {
      // Fallback ignored
    }
  };

  return (
    <header className="sticky top-0 z-30 border-b border-white/[0.07] bg-[#090a0f]/85 backdrop-blur-xl">
      <div className="mx-auto flex h-16 max-w-7xl items-center justify-between gap-4 px-4 sm:px-6">
        {/* Brand */}
        <button
          onClick={onGoHome}
          className="group flex items-center gap-3 text-left transition-opacity hover:opacity-90"
        >
          <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-gradient-to-br from-emerald-400 to-indigo-500 shadow-lg shadow-emerald-500/20">
            <Play className="h-4 w-4 fill-white text-white ml-0.5" />
          </div>
          <div>
            <div className="flex items-center gap-2">
              <span className="text-[15px] font-semibold tracking-tight text-white">
                TorrentStream
              </span>
              <span
                className={`h-1.5 w-1.5 rounded-full ${
                  connected ? 'bg-emerald-400 shadow-[0_0_8px_rgba(52,211,153,0.8)]' : 'bg-amber-400'
                }`}
                title={connected ? 'Connected to local engine' : 'Reconnecting…'}
              />
            </div>
            <p className="hidden text-[11px] text-zinc-500 sm:block">Instant local video streaming</p>
          </div>
        </button>

        {/* Live Telemetry & Actions */}
        <div className="flex items-center gap-2 sm:gap-3">
          <div className="hidden items-center gap-3 rounded-full border border-white/[0.07] bg-[#12151f] px-3.5 py-1.5 text-xs tabular-nums md:flex">
            <span className="flex items-center gap-1 text-emerald-400">
              <ArrowDown className="h-3.5 w-3.5" />
              {formatSpeed(totalDownloadSpeed)}
            </span>
            <span className="h-3 w-px bg-white/10" />
            <span className="flex items-center gap-1 text-indigo-300">
              <ArrowUp className="h-3.5 w-3.5" />
              {formatSpeed(totalUploadSpeed)}
            </span>
            <span className="h-3 w-px bg-white/10" />
            <span className="flex items-center gap-1 text-zinc-300">
              <Users className="h-3.5 w-3.5 text-zinc-500" />
              {totalPeers}
            </span>
          </div>

          <button
            onClick={onOpenSettings}
            className="hidden items-center gap-1.5 rounded-full border border-white/[0.07] bg-[#12151f] px-3 py-1.5 text-xs text-zinc-300 tabular-nums transition hover:border-white/15 hover:text-white sm:flex"
            title="Cache usage — open Settings"
          >
            <HardDrive className="h-3.5 w-3.5 text-zinc-400" />
            <span>{formatBytes(cacheSizeBytes)}</span>
          </button>

          <div className="relative">
            <button
              onClick={() => setShowLan((v) => !v)}
              className="flex h-9 items-center gap-1.5 rounded-lg border border-white/[0.08] bg-[#12151f] px-3 text-xs font-medium text-zinc-200 transition hover:border-white/20 hover:bg-[#181c29]"
              title="Open on phone, tablet, or TV"
            >
              <Smartphone className="h-3.5 w-3.5 text-emerald-400" />
              <span className="hidden sm:inline">LAN</span>
            </button>

            {showLan && (
              <div className="absolute right-0 mt-2 w-72 rounded-xl border border-white/10 bg-[#12151f] p-3.5 shadow-2xl shadow-black/60">
                <div className="mb-2 flex items-center justify-between">
                  <span className="text-xs font-semibold text-white">Watch on Phone / TV</span>
                  <button
                    onClick={() => setShowLan(false)}
                    className="rounded p-0.5 text-zinc-400 hover:bg-white/10 hover:text-white"
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                </div>
                <p className="mb-2.5 text-[11px] leading-relaxed text-zinc-400">
                  Open this URL on any device connected to your Wi-Fi network:
                </p>
                {lanUrls.length === 0 ? (
                  <p className="rounded-lg bg-black/30 px-2.5 py-2 text-xs text-zinc-400">
                    http://localhost:3333
                  </p>
                ) : (
                  <div className="space-y-1.5">
                    {lanUrls.map((url) => (
                      <button
                        key={url}
                        onClick={() => void copyUrl(url)}
                        className="flex w-full items-center justify-between rounded-lg border border-white/[0.07] bg-black/30 px-2.5 py-2 text-left text-xs text-emerald-300 transition hover:border-emerald-500/40"
                      >
                        <span className="truncate font-mono">{url}</span>
                        {copiedUrl === url ? (
                          <Check className="ml-2 h-3.5 w-3.5 shrink-0 text-emerald-400" />
                        ) : (
                          <Copy className="ml-2 h-3.5 w-3.5 shrink-0 text-zinc-400" />
                        )}
                      </button>
                    ))}
                  </div>
                )}
              </div>
            )}
          </div>

          <button
            onClick={onOpenSettings}
            className="flex h-9 w-9 items-center justify-center rounded-lg border border-white/[0.08] bg-[#12151f] text-zinc-300 transition hover:border-white/20 hover:bg-[#181c29] hover:text-white"
            title="Settings"
          >
            <Settings className="h-4 w-4" />
          </button>
        </div>
      </div>
    </header>
  );
}
