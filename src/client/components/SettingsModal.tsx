import { useState } from 'react';
import { Check, Cpu, HardDrive, Loader2, Trash2, X } from 'lucide-react';
import type { AppSettings, VideoQuality } from '../../shared/types';
import { formatBytes } from '../utils/format';

interface SettingsModalProps {
  settings: AppSettings;
  cacheSizeBytes: number;
  hardwareEncoder: 'h264_videotoolbox' | 'libx264';
  lanUrls: string[];
  onSave: (patch: Partial<AppSettings>) => Promise<void>;
  onClearCache: (keepLibrary: boolean) => Promise<void>;
  onClose: () => void;
}

export function SettingsModal({
  settings,
  cacheSizeBytes,
  hardwareEncoder,
  lanUrls,
  onSave,
  onClearCache,
  onClose,
}: SettingsModalProps) {
  const [confirmMode, setConfirmMode] = useState<'none' | 'cacheOnly' | 'everything'>('none');
  const [clearing, setClearing] = useState(false);
  const [savedToast, setSavedToast] = useState(false);

  const update = async (patch: Partial<AppSettings>) => {
    await onSave(patch);
    setSavedToast(true);
    setTimeout(() => setSavedToast(false), 1200);
  };

  const handleClear = async (keepLibrary: boolean) => {
    setClearing(true);
    try {
      await onClearCache(keepLibrary);
      setConfirmMode('none');
    } finally {
      setClearing(false);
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
        <div className="mb-5 flex items-center justify-between">
          <div className="flex items-center gap-2.5">
            <h3 className="text-base font-semibold text-white">Settings</h3>
            {savedToast && (
              <span className="flex items-center gap-1 rounded-full bg-emerald-500/15 px-2 py-0.5 text-[11px] font-medium text-emerald-300">
                <Check className="h-3 w-3" /> Saved
              </span>
            )}
          </div>
          <button
            onClick={onClose}
            className="rounded-lg p-1.5 text-zinc-400 transition hover:bg-white/10 hover:text-white"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="space-y-5">
          {/* Cache */}
          <div className="space-y-3 rounded-xl border border-white/[0.07] bg-black/25 p-4">
            <div className="flex items-center gap-2.5">
              <HardDrive className="h-4 w-4 text-emerald-400" />
              <div>
                <p className="text-sm font-medium text-white">Stream Cache & Library</p>
                <p className="text-xs text-zinc-400 tabular-nums">
                  Using {formatBytes(cacheSizeBytes)} of video cache on disk
                </p>
              </div>
            </div>

            {confirmMode === 'none' ? (
              <div className="flex flex-wrap gap-2">
                <button
                  onClick={() => setConfirmMode('cacheOnly')}
                  className="flex h-8 flex-1 items-center justify-center gap-1.5 rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 text-xs font-medium text-amber-200 transition hover:bg-amber-500/20"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                  <span>Clear Video Cache</span>
                </button>
                <button
                  onClick={() => setConfirmMode('everything')}
                  className="flex h-8 items-center justify-center gap-1.5 rounded-lg border border-rose-500/30 bg-rose-500/10 px-3 text-xs font-medium text-rose-200 transition hover:bg-rose-500/20"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                  <span>Clear Everything</span>
                </button>
              </div>
            ) : (
              <div className="flex items-center justify-between gap-2 rounded-lg border border-white/[0.08] bg-black/30 px-3 py-2">
                <p className="text-[11px] text-zinc-300">
                  {confirmMode === 'cacheOnly'
                    ? 'Delete buffered video files? Your .torrent library stays intact in Standby.'
                    : 'Delete all cached videos AND remove all saved .torrent files?'}
                </p>
                <div className="flex shrink-0 items-center gap-1.5">
                  <button
                    onClick={() => setConfirmMode('none')}
                    className="h-7 rounded-lg px-2 text-xs text-zinc-400 hover:text-white"
                  >
                    Cancel
                  </button>
                  <button
                    disabled={clearing}
                    onClick={() => void handleClear(confirmMode === 'cacheOnly')}
                    className={`flex h-7 items-center gap-1 rounded-lg px-2.5 text-xs font-semibold text-white disabled:opacity-50 ${
                      confirmMode === 'cacheOnly'
                        ? 'bg-amber-500 hover:bg-amber-400 text-zinc-950'
                        : 'bg-rose-500 hover:bg-rose-400'
                    }`}
                  >
                    {clearing && <Loader2 className="h-3 w-3 animate-spin" />}
                    <span>Confirm</span>
                  </button>
                </div>
              </div>
            )}
          </div>

          {/* Toggles */}
          <div className="space-y-3">
            <ToggleRow
              label="Single active stream (On-Demand Mode)"
              description="Auto-standby other torrents when playing a new one to focus all bandwidth"
              checked={settings.singleActiveStream}
              onChange={(v) => void update({ singleActiveStream: v })}
            />
            <ToggleRow
              label="Auto-delete cache on remove"
              description="Delete downloaded pieces from disk when removing a torrent"
              checked={settings.autoCleanupOnRemove}
              onChange={(v) => void update({ autoCleanupOnRemove: v })}
            />
            <ToggleRow
              label="Auto-play next episode"
              description="Start a 5-second countdown when an episode finishes"
              checked={settings.autoPlayNext}
              onChange={(v) => void update({ autoPlayNext: v })}
            />
            <ToggleRow
              label="Hardware transcoding"
              description={`Use ${hardwareEncoder === 'h264_videotoolbox' ? 'Apple VideoToolbox (active)' : 'CPU libx264 fallback'} for HEVC / MKV`}
              checked={settings.preferHardwareTranscode}
              onChange={(v) => void update({ preferHardwareTranscode: v })}
              icon={<Cpu className="h-3.5 w-3.5 text-indigo-300" />}
            />
          </div>

          {/* Default Transcode Quality */}
          <div className="flex items-center justify-between gap-4 border-t border-white/[0.07] pt-4">
            <div>
              <p className="text-sm font-medium text-white">Default Transcode Quality</p>
              <p className="text-xs text-zinc-500">Used when remuxing or transcoding is required</p>
            </div>
            <select
              value={settings.defaultQuality}
              onChange={(e) => void update({ defaultQuality: e.target.value as VideoQuality })}
              className="h-9 rounded-lg border border-white/10 bg-[#090b12] px-3 text-xs font-medium text-white focus:border-emerald-500 focus:outline-none"
            >
              <option value="original">Original</option>
              <option value="1080p">1080p</option>
              <option value="720p">720p</option>
            </select>
          </div>

          {/* Bandwidth Limits */}
          <div className="grid grid-cols-2 gap-3 border-t border-white/[0.07] pt-4">
            <label className="block">
              <span className="mb-1 block text-xs font-medium text-zinc-300">
                Download Limit (KB/s)
              </span>
              <input
                type="number"
                min={0}
                step={250}
                value={settings.maxDownloadKbps}
                onChange={(e) => void update({ maxDownloadKbps: Math.max(0, Number(e.target.value) || 0) })}
                className="h-9 w-full rounded-lg border border-white/10 bg-[#090b12] px-3 text-xs text-white tabular-nums focus:border-emerald-500 focus:outline-none"
                placeholder="0 = unlimited"
              />
            </label>
            <label className="block">
              <span className="mb-1 block text-xs font-medium text-zinc-300">
                Upload Limit (KB/s)
              </span>
              <input
                type="number"
                min={0}
                step={100}
                value={settings.maxUploadKbps}
                onChange={(e) => void update({ maxUploadKbps: Math.max(0, Number(e.target.value) || 0) })}
                className="h-9 w-full rounded-lg border border-white/10 bg-[#090b12] px-3 text-xs text-white tabular-nums focus:border-emerald-500 focus:outline-none"
                placeholder="0 = unlimited"
              />
            </label>
          </div>

          {lanUrls.length > 0 && (
            <div className="border-t border-white/[0.07] pt-4">
              <p className="mb-1.5 text-xs font-medium text-zinc-300">LAN Access</p>
              <div className="flex flex-wrap gap-1.5">
                {lanUrls.map((u) => (
                  <span key={u} className="rounded-md bg-black/35 px-2 py-1 font-mono text-[11px] text-emerald-300">
                    {u}
                  </span>
                ))}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

function ToggleRow({
  label,
  description,
  checked,
  onChange,
  icon,
}: {
  label: string;
  description: string;
  checked: boolean;
  onChange: (next: boolean) => void;
  icon?: React.ReactNode;
}) {
  return (
    <div className="flex items-center justify-between gap-4">
      <div>
        <div className="flex items-center gap-1.5">
          {icon}
          <p className="text-sm font-medium text-zinc-100">{label}</p>
        </div>
        <p className="text-xs text-zinc-500">{description}</p>
      </div>
      <button
        type="button"
        role="switch"
        aria-checked={checked}
        onClick={() => onChange(!checked)}
        className={`relative h-6 w-11 shrink-0 rounded-full transition-colors ${
          checked ? 'bg-emerald-500' : 'bg-white/15'
        }`}
      >
        <span
          className={`absolute top-0.5 left-0.5 h-5 w-5 rounded-full bg-white shadow transition-transform ${
            checked ? 'translate-x-5' : 'translate-x-0'
          }`}
        />
      </button>
    </div>
  );
}
