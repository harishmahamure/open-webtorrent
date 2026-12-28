import { useState } from 'react';
import { Check, Copy, Download, ExternalLink, X } from 'lucide-react';
import { api } from '../api';

interface ExternalPlayerModalProps {
  infoHash: string;
  fileIndex: number;
  fileName: string;
  lanUrls: string[];
  onClose: () => void;
}

export function ExternalPlayerModal({
  infoHash,
  fileIndex,
  fileName,
  lanUrls,
  onClose,
}: ExternalPlayerModalProps) {
  const [copied, setCopied] = useState<string | null>(null);
  const directPath = api.getDirectStreamUrl(infoHash, fileIndex);
  const localUrl = `${window.location.origin}${directPath}`;
  const lanStreamUrls = lanUrls.map((base) => `${base}${directPath}`);
  const urls = Array.from(new Set([localUrl, ...lanStreamUrls]));

  const copyText = async (val: string) => {
    try {
      await navigator.clipboard.writeText(val);
      setCopied(val);
      setTimeout(() => setCopied(null), 1800);
    } catch {
      // Ignore
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-sm"
      onClick={onClose}
    >
      <div
        className="w-full max-w-lg rounded-2xl border border-white/10 bg-[#12151f] p-6 shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="mb-4 flex items-start justify-between gap-4">
          <div>
            <h3 className="text-base font-semibold text-white">Open in External Player</h3>
            <p className="mt-0.5 truncate text-xs text-zinc-400" title={fileName}>
              {fileName}
            </p>
          </div>
          <button
            onClick={onClose}
            className="rounded-lg p-1.5 text-zinc-400 transition hover:bg-white/10 hover:text-white"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="mb-5 grid grid-cols-1 gap-2 sm:grid-cols-3">
          <a
            href={`iina://weblink?url=${encodeURIComponent(localUrl)}`}
            className="flex items-center justify-center gap-1.5 rounded-xl border border-white/10 bg-[#1a1f2e] px-3 py-2.5 text-xs font-medium text-white transition hover:border-emerald-500/50 hover:bg-emerald-500/10"
          >
            <ExternalLink className="h-3.5 w-3.5 text-emerald-400" />
            <span>Open in IINA</span>
          </a>
          <a
            href={`vlc://${localUrl}`}
            className="flex items-center justify-center gap-1.5 rounded-xl border border-white/10 bg-[#1a1f2e] px-3 py-2.5 text-xs font-medium text-white transition hover:border-amber-500/50 hover:bg-amber-500/10"
          >
            <ExternalLink className="h-3.5 w-3.5 text-amber-400" />
            <span>Open in VLC</span>
          </a>
          <a
            href={api.getPlaylistUrl(infoHash, fileIndex)}
            download
            className="flex items-center justify-center gap-1.5 rounded-xl border border-white/10 bg-[#1a1f2e] px-3 py-2.5 text-xs font-medium text-white transition hover:border-indigo-500/50 hover:bg-indigo-500/10"
          >
            <Download className="h-3.5 w-3.5 text-indigo-300" />
            <span>.m3u Playlist</span>
          </a>
        </div>

        <div className="space-y-2.5">
          <p className="text-[11px] font-medium tracking-wide text-zinc-400 uppercase">
            Direct HTTP Stream URLs
          </p>
          {urls.map((url, i) => (
            <div
              key={url}
              className="flex items-center gap-2 rounded-xl border border-white/[0.07] bg-black/35 p-2.5"
            >
              <div className="min-w-0 flex-1">
                <span className="mb-0.5 block text-[10px] font-medium text-zinc-500">
                  {i === 0 ? 'This Device' : 'LAN (Phone / TV / Apple TV)'}
                </span>
                <p className="truncate font-mono text-xs text-emerald-300">{url}</p>
              </div>
              <button
                onClick={() => void copyText(url)}
                className="flex h-8 shrink-0 items-center gap-1 rounded-lg bg-white/[0.08] px-2.5 text-xs font-medium text-white transition hover:bg-white/[0.15]"
              >
                {copied === url ? (
                  <>
                    <Check className="h-3.5 w-3.5 text-emerald-400" />
                    <span>Copied</span>
                  </>
                ) : (
                  <>
                    <Copy className="h-3.5 w-3.5" />
                    <span>Copy</span>
                  </>
                )}
              </button>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
