import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ChangeEvent,
} from 'react';
import {
  AlertTriangle,
  ArrowLeft,
  AudioLines,
  ExternalLink,
  ListVideo,
  Loader2,
  Maximize,
  Minimize,
  Pause,
  Play,
  RotateCcw,
  RotateCw,
  SlidersHorizontal,
  SkipForward,
  Subtitles,
  Upload,
  Users,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';
import { api } from '../api';
import type {
  AppSettings,
  ProbeResult,
  StreamMode,
  TorrentFileInfo,
  TorrentSummary,
  VideoQuality,
  WatchProgress,
} from '../../shared/types';
import {
  cleanMediaTitle,
  formatDuration,
  formatLanguage,
  formatPercent,
  formatSpeed,
} from '../utils/format';
import { getActiveCueText, parseSubtitles, type SubtitleCue } from '../utils/vtt';
import { FileDrawer } from './FileDrawer';
import { ExternalPlayerModal } from './ExternalPlayerModal';

interface VideoPlayerProps {
  torrent: TorrentSummary;
  file: TorrentFileInfo;
  nextFile: TorrentFileInfo | null;
  settings: AppSettings;
  lanUrls: string[];
  watchProgress: Record<string, WatchProgress>;
  onSelectFile: (fileIndex: number) => void;
  onBack: () => void;
  onSaveProgress: (entry: Omit<WatchProgress, 'updatedAt'>) => void;
}

type SubtitleSize = 'sm' | 'md' | 'lg';
type ModeChoice = 'auto' | StreamMode;

interface SelectedSubtitle {
  id: string;
  label: string;
  cues: SubtitleCue[];
}

export function VideoPlayer({
  torrent,
  file,
  nextFile,
  settings,
  lanUrls,
  watchProgress,
  onSelectFile,
  onBack,
  onSaveProgress,
}: VideoPlayerProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const hideTimerRef = useRef<number | null>(null);
  const localSubInputRef = useRef<HTMLInputElement>(null);

  const [probe, setProbe] = useState<ProbeResult | null>(null);
  const [probing, setProbing] = useState(true);
  const [probeError, setProbeError] = useState<string | null>(null);

  const [modeChoice, setModeChoice] = useState<ModeChoice>('auto');
  const [quality, setQuality] = useState<VideoQuality>(settings.defaultQuality);
  const [audioTrack, setAudioTrack] = useState<number | undefined>(undefined);

  const [streamOffset, setStreamOffset] = useState(0);
  const [streamNonce, setStreamNonce] = useState(0);
  const [isPlaying, setIsPlaying] = useState(false);
  const [isBuffering, setIsBuffering] = useState(true);
  const [playbackError, setPlaybackError] = useState<string | null>(null);
  const [rawCurrentTime, setRawCurrentTime] = useState(0);
  const [directDuration, setDirectDuration] = useState(0);
  const [volume, setVolume] = useState(1);
  const [muted, setMuted] = useState(false);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [controlsVisible, setControlsVisible] = useState(true);
  const [isSeekingDrag, setIsSeekingDrag] = useState(false);
  const [dragTime, setDragTime] = useState(0);

  // Resume toast
  const [resumeToast, setResumeToast] = useState<number | null>(null);

  // Auto-next countdown
  const [upNextCountdown, setUpNextCountdown] = useState<number | null>(null);

  // Menus & Drawers
  const [activeMenu, setActiveMenu] = useState<'none' | 'subs' | 'audio' | 'settings'>('none');
  const [showEpisodes, setShowEpisodes] = useState(false);
  const [showExternal, setShowExternal] = useState(false);

  // Subtitles state
  const [selectedSub, setSelectedSub] = useState<SelectedSubtitle | null>(null);
  const [lastActiveSubId, setLastActiveSubId] = useState<string | null>(null);
  const [subLoadingId, setSubLoadingId] = useState<string | null>(null);
  const [subError, setSubError] = useState<string | null>(null);
  const [subSize, setSubSize] = useState<SubtitleSize>('md');
  const [subDelay, setSubDelay] = useState(0);
  const [localSubs, setLocalSubs] = useState<SelectedSubtitle[]>([]);

  const progressKey = `${torrent.infoHash}:${file.fileIndex}`;
  const savedEntry = watchProgress[progressKey];
  const savedEntryRef = useRef<WatchProgress | undefined>(savedEntry);
  savedEntryRef.current = savedEntry;

  const currentFileKeyRef = useRef(progressKey);
  currentFileKeyRef.current = progressKey;
  const reprobingRef = useRef(false);
  const reprobeAttemptsRef = useRef(0);

  const hasMultipleVideos = useMemo(
    () => torrent.files.filter((f) => f.isVideo && !f.isSample).length > 1,
    [torrent.files],
  );

  const defaultAudioTrack = useMemo(
    () => probe?.audioTracks.find((a) => a.isDefault) || probe?.audioTracks[0],
    [probe],
  );

  // Effective playback mode
  const effectiveMode: StreamMode = useMemo(() => {
    if (modeChoice !== 'auto') return modeChoice;
    const rec = probe?.recommendedMode || 'transcode';
    // Non-default audio track or downscaling requires remux/transcode
    if (rec === 'direct') {
      if (audioTrack !== undefined && defaultAudioTrack && audioTrack !== defaultAudioTrack.index) {
        return 'remux';
      }
      if (quality !== 'original') {
        return 'transcode';
      }
    }
    return rec;
  }, [modeChoice, probe, audioTrack, defaultAudioTrack, quality]);

  const totalDuration = useMemo(() => {
    if (probe?.duration && probe.duration > 0) return probe.duration;
    if (directDuration > 0 && Number.isFinite(directDuration)) return directDuration;
    return 0;
  }, [probe, directDuration]);

  const effectiveTime = useMemo(() => {
    if (isSeekingDrag) return dragTime;
    return effectiveMode === 'direct' ? rawCurrentTime : streamOffset + rawCurrentTime;
  }, [effectiveMode, rawCurrentTime, streamOffset, isSeekingDrag, dragTime]);

  const streamUrl = useMemo(() => {
    if (probing && !probe && modeChoice === 'auto') return '';
    if (effectiveMode === 'direct') {
      return api.getDirectStreamUrl(torrent.infoHash, file.fileIndex);
    }
    return `${api.getTranscodeUrl(torrent.infoHash, file.fileIndex, {
      start: streamOffset,
      mode: effectiveMode,
      quality,
      audioTrack,
    })}&_n=${streamNonce}`;
  }, [
    probing,
    probe,
    modeChoice,
    effectiveMode,
    torrent.infoHash,
    file.fileIndex,
    streamOffset,
    quality,
    audioTrack,
    streamNonce,
  ]);

  // Reset per-file state and probe media
  useEffect(() => {
    let cancelled = false;
    setProbe(null);
    setProbing(true);
    setProbeError(null);
    setModeChoice('auto');
    setQuality(settings.defaultQuality);
    setAudioTrack(undefined);
    setStreamOffset(0);
    setRawCurrentTime(0);
    setDirectDuration(0);
    reprobingRef.current = false;
    reprobeAttemptsRef.current = 0;
    setPlaybackError(null);
    setIsBuffering(true);
    setUpNextCountdown(null);
    setActiveMenu('none');
    setSelectedSub(null);
    setSubError(null);
    setSubDelay(0);
    setResumeToast(null);

    api
      .probeFile(torrent.infoHash, file.fileIndex)
      .then((res) => {
        if (cancelled) return;
        setProbe(res);
        setProbing(false);

        const defaultAudio = res.audioTracks.find((a) => a.isDefault) || res.audioTracks[0];
        if (defaultAudio) setAudioTrack(defaultAudio.index);

        // Check resume position
        const saved = savedEntryRef.current;
        if (
          saved &&
          saved.currentTime > 10 &&
          (res.duration <= 0 || saved.currentTime / res.duration < 0.95)
        ) {
          setResumeToast(saved.currentTime);
          if (res.recommendedMode !== 'direct') {
            setStreamOffset(saved.currentTime);
            setStreamNonce((n) => n + 1);
          }
        }
      })
      .catch((err) => {
        if (cancelled) return;
        setProbeError(err instanceof Error ? err.message : 'Failed to inspect media');
        setProbing(false);
        // Fallback to transcode so user can still try playing
        setModeChoice('transcode');
      });

    return () => {
      cancelled = true;
    };
  }, [torrent.infoHash, file.fileIndex, settings.defaultQuality]);

  // Background re-probe to resolve duration/metadata without interrupting playback
  const runBackgroundProbe = useCallback(() => {
    const key = `${torrent.infoHash}:${file.fileIndex}`;
    if (probing || reprobingRef.current || reprobeAttemptsRef.current >= 12) return;
    if (probe && probe.duration > 0) return;

    reprobingRef.current = true;
    reprobeAttemptsRef.current += 1;

    api
      .probeFile(torrent.infoHash, file.fileIndex)
      .then((res) => {
        if (currentFileKeyRef.current !== key) return;
        setProbe(res);
        setProbeError(null);
      })
      .catch(() => {
        // Retry silently on next trigger/interval
      })
      .finally(() => {
        if (currentFileKeyRef.current === key) {
          reprobingRef.current = false;
        }
      });
  }, [torrent.infoHash, file.fileIndex, probing, probe]);

  useEffect(() => {
    if (probing || (probe && probe.duration > 0)) return;
    const interval = window.setInterval(() => {
      if (reprobeAttemptsRef.current >= 12) {
        window.clearInterval(interval);
        return;
      }
      runBackgroundProbe();
    }, 8000);
    return () => clearInterval(interval);
  }, [probing, probe, runBackgroundProbe]);

  // Auto-hide resume toast after 8s
  useEffect(() => {
    if (resumeToast === null) return;
    const t = window.setTimeout(() => setResumeToast(null), 8000);
    return () => clearTimeout(t);
  }, [resumeToast]);

  // Apply resume seek for direct mode once video metadata is ready
  const pendingDirectResumeRef = useRef<number | null>(null);
  useEffect(() => {
    if (resumeToast !== null && effectiveMode === 'direct') {
      pendingDirectResumeRef.current = resumeToast;
    }
  }, [resumeToast, effectiveMode]);

  // Load / reload video source safely
  useEffect(() => {
    const video = videoRef.current;
    if (!video || !streamUrl) return;
    setIsBuffering(true);
    setPlaybackError(null);
    video.src = streamUrl;
    video.load();
    const playPromise = video.play();
    if (playPromise && typeof playPromise.catch === 'function') {
      playPromise.catch(() => {
        // Autoplay might be blocked by browser policy
      });
    }
  }, [streamUrl]);

  // Save watch progress every 5s
  useEffect(() => {
    const interval = window.setInterval(() => {
      if (!isPlaying) return;
      const t = effectiveMode === 'direct' ? videoRef.current?.currentTime || 0 : streamOffset + (videoRef.current?.currentTime || 0);
      if (t > 2) {
        onSaveProgress({
          infoHash: torrent.infoHash,
          fileIndex: file.fileIndex,
          fileName: file.name,
          torrentName: torrent.name,
          currentTime: t,
          duration: totalDuration,
        });
      }
    }, 5000);
    return () => clearInterval(interval);
  }, [isPlaying, effectiveMode, streamOffset, totalDuration, torrent.infoHash, torrent.name, file.fileIndex, file.name, onSaveProgress]);

  // Auto-next countdown tick
  useEffect(() => {
    if (upNextCountdown === null) return;
    if (upNextCountdown <= 0) {
      setUpNextCountdown(null);
      if (nextFile) onSelectFile(nextFile.fileIndex);
      return;
    }
    const t = window.setTimeout(() => setUpNextCountdown((c) => (c !== null ? c - 1 : null)), 1000);
    return () => clearTimeout(t);
  }, [upNextCountdown, nextFile, onSelectFile]);

  // Fullscreen listener
  useEffect(() => {
    const onFsChange = () => {
      setIsFullscreen(Boolean(document.fullscreenElement));
    };
    document.addEventListener('fullscreenchange', onFsChange);
    return () => document.removeEventListener('fullscreenchange', onFsChange);
  }, []);

  // Auto-hide controls after 3s while playing
  const bumpControls = useCallback(() => {
    setControlsVisible(true);
    if (hideTimerRef.current) window.clearTimeout(hideTimerRef.current);
    if (isPlaying && activeMenu === 'none' && !showEpisodes) {
      hideTimerRef.current = window.setTimeout(() => {
        setControlsVisible(false);
      }, 3000);
    }
  }, [isPlaying, activeMenu, showEpisodes]);

  useEffect(() => {
    bumpControls();
    return () => {
      if (hideTimerRef.current) window.clearTimeout(hideTimerRef.current);
    };
  }, [bumpControls]);

  const togglePlay = useCallback(() => {
    const video = videoRef.current;
    if (!video) return;
    if (video.paused) {
      void video.play();
    } else {
      video.pause();
    }
  }, []);

  const seekTo = useCallback(
    (targetSec: number) => {
      const clamped = Math.max(0, totalDuration > 0 ? Math.min(totalDuration - 0.5, targetSec) : targetSec);
      setUpNextCountdown(null);
      setResumeToast(null);
      if (effectiveMode === 'direct') {
        const video = videoRef.current;
        if (video) {
          video.currentTime = clamped;
          setRawCurrentTime(clamped);
        }
      } else {
        setStreamOffset(clamped);
        setRawCurrentTime(0);
        setStreamNonce((n) => n + 1);
      }
    },
    [effectiveMode, totalDuration],
  );

  const toggleMute = useCallback(() => {
    const video = videoRef.current;
    if (!video) return;
    video.muted = !video.muted;
    setMuted(video.muted);
  }, []);

  const adjustVolume = useCallback((delta: number) => {
    const video = videoRef.current;
    if (!video) return;
    const next = Math.max(0, Math.min(1, video.volume + delta));
    video.volume = next;
    video.muted = next === 0;
    setVolume(next);
    setMuted(next === 0);
  }, []);

  const toggleFullscreen = useCallback(() => {
    const el = containerRef.current;
    if (!el) return;
    if (!document.fullscreenElement) {
      void el.requestFullscreen?.();
    } else {
      void document.exitFullscreen?.();
    }
  }, []);

  // Load subtitle helpers
  const loadRemoteSubtitle = useCallback(async (id: string, label: string, url: string) => {
    setSubLoadingId(id);
    setSubError(null);
    try {
      const text = await api.fetchText(url);
      const cues = parseSubtitles(text);
      setSelectedSub({ id, label, cues });
      setLastActiveSubId(id);
      setActiveMenu('none');
    } catch (err) {
      setSubError(err instanceof Error ? err.message : 'Failed to load subtitle track');
    } finally {
      setSubLoadingId(null);
    }
  }, []);

  const handleLocalSubtitleUpload = useCallback(async (e: ChangeEvent<HTMLInputElement>) => {
    const f = e.target.files?.[0];
    if (!f) return;
    e.target.value = '';
    const text = await f.text();
    const cues = parseSubtitles(text);
    const id = `local:${f.name}:${Date.now()}`;
    const entry: SelectedSubtitle = { id, label: f.name, cues };
    setLocalSubs((prev) => [...prev, entry]);
    setSelectedSub(entry);
    setLastActiveSubId(id);
    setActiveMenu('none');
  }, []);

  const toggleSubtitlesShortcut = useCallback(() => {
    if (selectedSub) {
      setLastActiveSubId(selectedSub.id);
      setSelectedSub(null);
      return;
    }
    if (lastActiveSubId) {
      const localMatch = localSubs.find((s) => s.id === lastActiveSubId);
      if (localMatch) {
        setSelectedSub(localMatch);
        return;
      }
      if (lastActiveSubId.startsWith('bundled:')) {
        const idx = Number(lastActiveSubId.split(':')[1]);
        const b = probe?.bundledSubtitles.find((s) => s.fileIndex === idx);
        if (b) {
          void loadRemoteSubtitle(lastActiveSubId, b.name, api.getBundledSubtitleUrl(torrent.infoHash, b.fileIndex));
          return;
        }
      }
      if (lastActiveSubId.startsWith('embedded:')) {
        const idx = Number(lastActiveSubId.split(':')[1]);
        const em = probe?.subtitleTracks.find((s) => s.index === idx);
        if (em) {
          void loadRemoteSubtitle(
            lastActiveSubId,
            em.title || formatLanguage(em.language),
            api.getEmbeddedSubtitleUrl(torrent.infoHash, file.fileIndex, em.index),
          );
          return;
        }
      }
    }
    // Otherwise pick the first available bundled or embedded text sub
    const firstBundled = probe?.bundledSubtitles[0];
    if (firstBundled) {
      void loadRemoteSubtitle(
        `bundled:${firstBundled.fileIndex}`,
        firstBundled.name,
        api.getBundledSubtitleUrl(torrent.infoHash, firstBundled.fileIndex),
      );
      return;
    }
    const firstEmbedded = probe?.subtitleTracks.find((s) => s.isTextBased);
    if (firstEmbedded) {
      void loadRemoteSubtitle(
        `embedded:${firstEmbedded.index}`,
        firstEmbedded.title || formatLanguage(firstEmbedded.language),
        api.getEmbeddedSubtitleUrl(torrent.infoHash, file.fileIndex, firstEmbedded.index),
      );
    }
  }, [selectedSub, lastActiveSubId, localSubs, probe, loadRemoteSubtitle, torrent.infoHash, file.fileIndex]);

  // Keyboard shortcuts (guarded against inputs)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT' || target.isContentEditable)) {
        return;
      }
      if (showExternal) return;

      switch (e.key.toLowerCase()) {
        case ' ':
        case 'k':
          e.preventDefault();
          togglePlay();
          bumpControls();
          break;
        case 'arrowleft':
        case 'j':
          e.preventDefault();
          seekTo(effectiveTime - 10);
          bumpControls();
          break;
        case 'arrowright':
        case 'l':
          e.preventDefault();
          seekTo(effectiveTime + 10);
          bumpControls();
          break;
        case 'arrowup':
          e.preventDefault();
          adjustVolume(0.08);
          bumpControls();
          break;
        case 'arrowdown':
          e.preventDefault();
          adjustVolume(-0.08);
          bumpControls();
          break;
        case 'm':
          e.preventDefault();
          toggleMute();
          bumpControls();
          break;
        case 'f':
          e.preventDefault();
          toggleFullscreen();
          break;
        case 'c':
          e.preventDefault();
          toggleSubtitlesShortcut();
          break;
        case 'n':
          if (nextFile) {
            e.preventDefault();
            onSelectFile(nextFile.fileIndex);
          }
          break;
        case 'escape':
          if (activeMenu !== 'none') setActiveMenu('none');
          else if (showEpisodes) setShowEpisodes(false);
          break;
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    showExternal,
    togglePlay,
    seekTo,
    effectiveTime,
    adjustVolume,
    toggleMute,
    toggleFullscreen,
    toggleSubtitlesShortcut,
    nextFile,
    onSelectFile,
    bumpControls,
    activeMenu,
    showEpisodes,
  ]);

  const activeCueText = useMemo(() => {
    if (!selectedSub) return '';
    return getActiveCueText(selectedSub.cues, effectiveTime + subDelay);
  }, [selectedSub, effectiveTime, subDelay]);

  const subFontClass =
    subSize === 'sm'
      ? 'text-sm sm:text-base'
      : subSize === 'lg'
        ? 'text-xl sm:text-2xl md:text-3xl'
        : 'text-base sm:text-lg md:text-xl';

  const progressPct = totalDuration > 0 ? Math.min(100, (effectiveTime / totalDuration) * 100) : 0;

  const switchAudioTrack = (trackIndex: number) => {
    const currentPos = effectiveTime;
    setAudioTrack(trackIndex);
    setActiveMenu('none');
    if (effectiveMode === 'direct') {
      // Force remux if non-default audio track selected
      const defaultAudio = probe?.audioTracks.find((a) => a.isDefault) || probe?.audioTracks[0];
      if (!defaultAudio || trackIndex !== defaultAudio.index) {
        setStreamOffset(currentPos);
        setRawCurrentTime(0);
        setStreamNonce((n) => n + 1);
      }
    } else {
      setStreamOffset(currentPos);
      setRawCurrentTime(0);
      setStreamNonce((n) => n + 1);
    }
  };

  const switchMode = (nextMode: ModeChoice) => {
    const currentPos = effectiveTime;
    setModeChoice(nextMode);
    setActiveMenu('none');
    if (nextMode === 'direct') {
      setStreamOffset(0);
      pendingDirectResumeRef.current = currentPos;
    } else {
      setStreamOffset(currentPos);
      setRawCurrentTime(0);
      setStreamNonce((n) => n + 1);
    }
  };

  const switchQuality = (nextQuality: VideoQuality) => {
    const currentPos = effectiveTime;
    setQuality(nextQuality);
    setActiveMenu('none');
    if (effectiveMode !== 'direct' || nextQuality !== 'original') {
      setStreamOffset(currentPos);
      setRawCurrentTime(0);
      setStreamNonce((n) => n + 1);
    }
  };

  return (
    <div className="space-y-4">
      {/* Player Stage */}
      <div
        ref={containerRef}
        onMouseMove={bumpControls}
        onMouseLeave={() => isPlaying && activeMenu === 'none' && setControlsVisible(false)}
        className={`relative mx-auto overflow-hidden bg-black shadow-2xl shadow-black/80 ${
          isFullscreen
            ? 'h-screen w-screen rounded-none'
            : 'aspect-video w-full rounded-2xl border border-white/[0.08]'
        } ${!controlsVisible && isPlaying ? 'cursor-none' : ''}`}
      >
        <video
          ref={videoRef}
          className="h-full w-full object-contain"
          playsInline
          onClick={() => {
            if (activeMenu !== 'none') {
              setActiveMenu('none');
              return;
            }
            togglePlay();
          }}
          onDoubleClick={toggleFullscreen}
          onPlay={() => setIsPlaying(true)}
          onPause={() => setIsPlaying(false)}
          onWaiting={() => setIsBuffering(true)}
          onCanPlay={() => setIsBuffering(false)}
          onPlaying={() => {
            setIsBuffering(false);
            setPlaybackError(null);
            runBackgroundProbe();
          }}
          onTimeUpdate={(e) => {
            const v = e.currentTarget;
            setRawCurrentTime(v.currentTime || 0);
          }}
          onDurationChange={(e) => {
            const v = e.currentTarget;
            if (effectiveMode === 'direct' && Number.isFinite(v.duration) && v.duration > 0) {
              setDirectDuration(v.duration);
            }
          }}
          onLoadedMetadata={(e) => {
            const v = e.currentTarget;
            if (effectiveMode === 'direct' && Number.isFinite(v.duration) && v.duration > 0) {
              setDirectDuration(v.duration);
            }
            runBackgroundProbe();
            if (pendingDirectResumeRef.current !== null && effectiveMode === 'direct') {
              v.currentTime = pendingDirectResumeRef.current;
              pendingDirectResumeRef.current = null;
            }
          }}
          onEnded={() => {
            setIsPlaying(false);
            if (nextFile && settings.autoPlayNext) {
              setUpNextCountdown(5);
            }
          }}
          onError={() => {
            if (!streamUrl) return;
            setIsBuffering(false);
            if (effectiveMode === 'direct' && modeChoice === 'auto') {
              // Automatically fall back to transcode if browser rejects direct stream
              setModeChoice('transcode');
              setStreamOffset(effectiveTime);
              setStreamNonce((n) => n + 1);
            } else {
              setPlaybackError('Playback failed. Try switching mode (Transcode) or open in IINA/VLC.');
            }
          }}
        />

        {/* Hidden local subtitle file picker */}
        <input
          ref={localSubInputRef}
          type="file"
          accept=".srt,.vtt"
          className="hidden"
          onChange={(e) => void handleLocalSubtitleUpload(e)}
        />

        {/* Custom Cinema Subtitle Overlay */}
        {activeCueText && (
          <div
            className={`pointer-events-none absolute inset-x-6 z-10 flex justify-center text-center transition-all duration-200 ${
              controlsVisible ? 'bottom-24' : 'bottom-10'
            }`}
          >
            <div
              className={`max-w-[82%] whitespace-pre-line rounded-lg bg-black/65 px-3.5 py-1.5 font-medium leading-snug text-white shadow-lg backdrop-blur-[2px] ${subFontClass}`}
              style={{ textShadow: '0 2px 6px rgba(0,0,0,0.9)' }}
            >
              {activeCueText}
            </div>
          </div>
        )}

        {/* Top Bar Overlay */}
        <div
          className={`absolute inset-x-0 top-0 z-20 flex items-center justify-between gap-4 bg-gradient-to-b from-black/85 via-black/45 to-transparent px-4 py-4 transition-opacity duration-300 sm:px-6 ${
            controlsVisible || !isPlaying ? 'opacity-100' : 'pointer-events-none opacity-0'
          }`}
        >
          <div className="flex min-w-0 items-center gap-3">
            <button
              onClick={onBack}
              className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-white/10 text-white backdrop-blur-md transition hover:bg-white/20"
              title="Back to library"
            >
              <ArrowLeft className="h-4 w-4" />
            </button>
            <div className="min-w-0">
              <h2 className="truncate text-sm font-semibold text-white sm:text-base" title={file.name}>
                {cleanMediaTitle(file.name)}
              </h2>
              <div className="flex flex-wrap items-center gap-2 text-[11px] text-zinc-300 tabular-nums">
                <span className="rounded bg-white/15 px-1.5 py-0.5 font-medium uppercase tracking-wide text-emerald-300">
                  {effectiveMode}
                </span>
                {probe?.video && (
                  <span>
                    {probe.video.codec.toUpperCase()}
                    {probe.video.height > 0 ? ` · ${probe.video.height}p` : ''}
                  </span>
                )}
                <span className="text-zinc-400">·</span>
                <span className="flex items-center gap-1 text-emerald-300">
                  {formatSpeed(torrent.downloadSpeed)}
                </span>
                <span className="flex items-center gap-1 text-zinc-300">
                  <Users className="h-3 w-3" /> {torrent.numPeers}
                </span>
                <span className="hidden text-zinc-400 sm:inline">
                  Cached {formatPercent(file.progress)}
                </span>
              </div>
            </div>
          </div>

          <div className="flex shrink-0 items-center gap-2">
            {hasMultipleVideos && (
              <button
                onClick={() => setShowEpisodes((v) => !v)}
                className="flex h-9 items-center gap-1.5 rounded-full bg-white/10 px-3 text-xs font-medium text-white backdrop-blur-md transition hover:bg-white/20"
              >
                <ListVideo className="h-3.5 w-3.5" />
                <span className="hidden sm:inline">Episodes</span>
              </button>
            )}
            <button
              onClick={() => setShowExternal(true)}
              className="flex h-9 items-center gap-1.5 rounded-full bg-white/10 px-3 text-xs font-medium text-white backdrop-blur-md transition hover:bg-white/20"
              title="Open in IINA / VLC or copy stream URL"
            >
              <ExternalLink className="h-3.5 w-3.5" />
              <span className="hidden sm:inline">IINA / VLC</span>
            </button>
          </div>
        </div>

        {/* Center Loading / Error Overlay */}
        {(probing || isBuffering) && !playbackError && (
          <div className="pointer-events-none absolute inset-0 z-10 flex flex-col items-center justify-center bg-black/40 backdrop-blur-[1px]">
            <Loader2 className="h-10 w-10 animate-spin text-emerald-400" />
            <p className="mt-3 text-sm font-medium text-white">
              {probing
                ? 'Connecting to peers & inspecting media…'
                : 'Buffering stream…'}
            </p>
            <p className="mt-1 text-xs text-zinc-300 tabular-nums">
              {formatSpeed(torrent.downloadSpeed)} · {torrent.numPeers} peer{torrent.numPeers === 1 ? '' : 's'}
            </p>
          </div>
        )}

        {playbackError && (
          <div className="absolute inset-0 z-20 flex flex-col items-center justify-center bg-black/80 px-6 text-center backdrop-blur-sm">
            <AlertTriangle className="mb-3 h-10 w-10 text-amber-400" />
            <p className="max-w-md text-sm font-medium text-white">{playbackError}</p>
            {probeError && <p className="mt-1 text-xs text-zinc-400">{probeError}</p>}
            <div className="mt-4 flex flex-wrap justify-center gap-2">
              <button
                onClick={() => switchMode('transcode')}
                className="rounded-lg bg-emerald-500 px-4 py-2 text-xs font-semibold text-zinc-950 hover:bg-emerald-400"
              >
                Retry with Transcode
              </button>
              <button
                onClick={() => setShowExternal(true)}
                className="rounded-lg border border-white/15 bg-white/10 px-4 py-2 text-xs font-medium text-white hover:bg-white/20"
              >
                Open in IINA / VLC
              </button>
            </div>
          </div>
        )}

        {/* Resume Toast */}
        {resumeToast !== null && (
          <div className="absolute top-20 left-5 z-20 flex items-center gap-3 rounded-xl border border-white/10 bg-[#12151f]/95 px-3.5 py-2 text-xs text-white shadow-xl backdrop-blur-md">
            <span>Resumed from {formatDuration(resumeToast)}</span>
            <button
              onClick={() => seekTo(0)}
              className="font-semibold text-emerald-400 hover:text-emerald-300"
            >
              Start over
            </button>
            <button
              onClick={() => setResumeToast(null)}
              className="text-zinc-400 hover:text-white"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        )}

        {/* Auto-Next Countdown Card */}
        {upNextCountdown !== null && nextFile && (
          <div className="absolute right-6 bottom-24 z-20 w-72 rounded-2xl border border-white/15 bg-[#12151f]/95 p-4 shadow-2xl backdrop-blur-md">
            <p className="text-[11px] font-medium text-emerald-400 uppercase tracking-wide">
              Up next in {upNextCountdown}s
            </p>
            <p className="mt-1 truncate text-sm font-semibold text-white">
              {cleanMediaTitle(nextFile.name)}
            </p>
            <div className="mt-3 flex gap-2">
              <button
                onClick={() => {
                  setUpNextCountdown(null);
                  onSelectFile(nextFile.fileIndex);
                }}
                className="flex-1 rounded-lg bg-emerald-500 py-1.5 text-xs font-semibold text-zinc-950 hover:bg-emerald-400"
              >
                Play Now
              </button>
              <button
                onClick={() => setUpNextCountdown(null)}
                className="rounded-lg border border-white/15 px-3 py-1.5 text-xs text-zinc-300 hover:bg-white/10"
              >
                Cancel
              </button>
            </div>
          </div>
        )}

        {/* Episodes Overlay Drawer */}
        {showEpisodes && hasMultipleVideos && (
          <div className="absolute inset-y-0 right-0 z-30 flex w-full max-w-sm flex-col border-l border-white/10 bg-[#0d1018]/95 backdrop-blur-xl">
            <div className="flex items-center justify-between border-b border-white/[0.07] px-4 py-3.5">
              <h3 className="text-sm font-semibold text-white">Episodes</h3>
              <button
                onClick={() => setShowEpisodes(false)}
                className="rounded-lg p-1 text-zinc-400 hover:bg-white/10 hover:text-white"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="flex-1 overflow-y-auto p-3">
              <FileDrawer
                compact
                torrent={torrent}
                activeFileIndex={file.fileIndex}
                watchProgress={watchProgress}
                onSelectFile={(idx) => {
                  setShowEpisodes(false);
                  onSelectFile(idx);
                }}
              />
            </div>
          </div>
        )}

        {/* Bottom Controls Bar */}
        <div
          className={`absolute inset-x-0 bottom-0 z-20 bg-gradient-to-t from-black/95 via-black/70 to-transparent px-4 pt-8 pb-3.5 transition-opacity duration-300 sm:px-6 ${
            controlsVisible || !isPlaying || activeMenu !== 'none'
              ? 'opacity-100'
              : 'pointer-events-none opacity-0'
          }`}
        >
          {/* Scrubber Timeline */}
          <div className="group/bar relative mb-2.5 flex h-5 cursor-pointer items-center">
            <div className="relative h-1.5 w-full overflow-hidden rounded-full bg-white/20 transition-all group-hover/bar:h-2">
              <div
                className="absolute inset-y-0 left-0 rounded-full bg-emerald-400"
                style={{ width: `${progressPct}%` }}
              />
            </div>
            <input
              type="range"
              min={0}
              max={totalDuration > 0 ? totalDuration : 100}
              step={0.5}
              disabled={totalDuration <= 0}
              value={totalDuration > 0 ? Math.min(totalDuration, effectiveTime) : 0}
              onMouseDown={() => {
                setDragTime(effectiveTime);
                setIsSeekingDrag(true);
              }}
              onTouchStart={() => {
                setDragTime(effectiveTime);
                setIsSeekingDrag(true);
              }}
              onChange={(e) => {
                const v = Number(e.target.value);
                setDragTime(v);
              }}
              onMouseUp={(e) => {
                setIsSeekingDrag(false);
                seekTo(Number((e.target as HTMLInputElement).value));
              }}
              onTouchEnd={(e) => {
                setIsSeekingDrag(false);
                seekTo(Number((e.target as HTMLInputElement).value));
              }}
              className={`cinema-range absolute inset-0 h-full w-full opacity-0 ${
                totalDuration > 0 ? 'group-hover/bar:opacity-100' : 'cursor-default'
              }`}
              aria-label="Seek timeline"
            />
          </div>

          {/* Controls Row */}
          <div className="flex items-center justify-between gap-2">
            {/* Left controls */}
            <div className="flex items-center gap-1.5 sm:gap-2.5">
              <button
                onClick={togglePlay}
                className="flex h-9 w-9 items-center justify-center rounded-full bg-white text-zinc-950 transition hover:scale-105"
                title={isPlaying ? 'Pause (Space)' : 'Play (Space)'}
              >
                {isPlaying ? (
                  <Pause className="h-4 w-4 fill-zinc-950" />
                ) : (
                  <Play className="h-4 w-4 fill-zinc-950 ml-0.5" />
                )}
              </button>

              <button
                onClick={() => seekTo(effectiveTime - 10)}
                className="flex h-8 w-8 items-center justify-center rounded-lg text-zinc-200 transition hover:bg-white/10 hover:text-white"
                title="Back 10s (←)"
              >
                <RotateCcw className="h-4 w-4" />
              </button>
              <button
                onClick={() => seekTo(effectiveTime + 10)}
                className="flex h-8 w-8 items-center justify-center rounded-lg text-zinc-200 transition hover:bg-white/10 hover:text-white"
                title="Forward 10s (→)"
              >
                <RotateCw className="h-4 w-4" />
              </button>

              {nextFile && (
                <button
                  onClick={() => onSelectFile(nextFile.fileIndex)}
                  className="flex h-8 w-8 items-center justify-center rounded-lg text-zinc-200 transition hover:bg-white/10 hover:text-white"
                  title={`Next: ${nextFile.name} (N)`}
                >
                  <SkipForward className="h-4 w-4" />
                </button>
              )}

              {/* Volume */}
              <div className="group/vol flex items-center gap-1.5">
                <button
                  onClick={toggleMute}
                  className="flex h-8 w-8 items-center justify-center rounded-lg text-zinc-200 transition hover:bg-white/10 hover:text-white"
                  title="Mute (M)"
                >
                  {muted || volume === 0 ? (
                    <VolumeX className="h-4 w-4" />
                  ) : (
                    <Volume2 className="h-4 w-4" />
                  )}
                </button>
                <input
                  type="range"
                  min={0}
                  max={1}
                  step={0.05}
                  value={muted ? 0 : volume}
                  onChange={(e) => {
                    const v = Number(e.target.value);
                    setVolume(v);
                    setMuted(v === 0);
                    if (videoRef.current) {
                      videoRef.current.volume = v;
                      videoRef.current.muted = v === 0;
                    }
                  }}
                  className="cinema-range hidden w-20 sm:block"
                  aria-label="Volume"
                />
              </div>

              <span className="ml-1 text-xs font-medium text-zinc-200 tabular-nums">
                {formatDuration(effectiveTime)}{' '}
                <span className="text-zinc-500">
                  / {totalDuration > 0 ? formatDuration(totalDuration) : '--:--'}
                </span>
              </span>
            </div>

            {/* Right controls */}
            <div className="relative flex items-center gap-1">
              {/* Subtitles Button & Popover */}
              <div className="relative">
                <button
                  onClick={() => setActiveMenu((m) => (m === 'subs' ? 'none' : 'subs'))}
                  className={`flex h-8 items-center gap-1 rounded-lg px-2 text-xs font-medium transition ${
                    selectedSub
                      ? 'bg-emerald-500/20 text-emerald-300'
                      : 'text-zinc-200 hover:bg-white/10 hover:text-white'
                  }`}
                  title="Subtitles (C)"
                >
                  <Subtitles className="h-4 w-4" />
                </button>

                {activeMenu === 'subs' && (
                  <div className="absolute right-0 bottom-11 w-72 rounded-xl border border-white/10 bg-[#12151f]/98 p-3 shadow-2xl backdrop-blur-xl">
                    <div className="mb-2 flex items-center justify-between">
                      <span className="text-xs font-semibold text-white">Subtitles</span>
                      <button
                        onClick={() => localSubInputRef.current?.click()}
                        className="flex items-center gap-1 rounded-md bg-white/[0.08] px-2 py-1 text-[11px] text-emerald-300 hover:bg-white/[0.14]"
                      >
                        <Upload className="h-3 w-3" /> Load .srt/.vtt
                      </button>
                    </div>

                    {subError && (
                      <p className="mb-2 rounded-lg bg-rose-500/15 px-2 py-1 text-[11px] text-rose-200">
                        {subError}
                      </p>
                    )}

                    <div className="max-h-48 space-y-1 overflow-y-auto pr-1">
                      <button
                        onClick={() => {
                          setSelectedSub(null);
                          setActiveMenu('none');
                        }}
                        className={`flex w-full items-center justify-between rounded-lg px-2.5 py-1.5 text-left text-xs transition ${
                          !selectedSub
                            ? 'bg-emerald-500/20 text-emerald-300'
                            : 'text-zinc-300 hover:bg-white/[0.07]'
                        }`}
                      >
                        <span>Off</span>
                      </button>

                      {probe?.bundledSubtitles.map((sub) => {
                        const id = `bundled:${sub.fileIndex}`;
                        const active = selectedSub?.id === id;
                        return (
                          <button
                            key={id}
                            onClick={() =>
                              void loadRemoteSubtitle(
                                id,
                                sub.name,
                                api.getBundledSubtitleUrl(torrent.infoHash, sub.fileIndex),
                              )
                            }
                            className={`flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs transition ${
                              active
                                ? 'bg-emerald-500/20 text-emerald-300'
                                : 'text-zinc-300 hover:bg-white/[0.07]'
                            }`}
                          >
                            <span className="truncate">{sub.name}</span>
                            {subLoadingId === id ? (
                              <Loader2 className="h-3 w-3 shrink-0 animate-spin" />
                            ) : (
                              <span className="shrink-0 text-[10px] text-zinc-500">
                                {sub.language}
                              </span>
                            )}
                          </button>
                        );
                      })}

                      {probe?.subtitleTracks
                        .filter((s) => s.isTextBased)
                        .map((sub) => {
                          const id = `embedded:${sub.index}`;
                          const label = sub.title || formatLanguage(sub.language);
                          const active = selectedSub?.id === id;
                          return (
                            <button
                              key={id}
                              onClick={() =>
                                void loadRemoteSubtitle(
                                  id,
                                  label,
                                  api.getEmbeddedSubtitleUrl(torrent.infoHash, file.fileIndex, sub.index),
                                )
                              }
                              className={`flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs transition ${
                                active
                                  ? 'bg-emerald-500/20 text-emerald-300'
                                  : 'text-zinc-300 hover:bg-white/[0.07]'
                              }`}
                            >
                              <span className="truncate">
                                {label} <span className="text-zinc-500">(Embedded)</span>
                              </span>
                              {subLoadingId === id && (
                                <Loader2 className="h-3 w-3 shrink-0 animate-spin" />
                              )}
                            </button>
                          );
                        })}

                      {localSubs.map((sub) => (
                        <button
                          key={sub.id}
                          onClick={() => {
                            setSelectedSub(sub);
                            setLastActiveSubId(sub.id);
                            setActiveMenu('none');
                          }}
                          className={`flex w-full items-center justify-between rounded-lg px-2.5 py-1.5 text-left text-xs transition ${
                            selectedSub?.id === sub.id
                              ? 'bg-emerald-500/20 text-emerald-300'
                              : 'text-zinc-300 hover:bg-white/[0.07]'
                          }`}
                        >
                          <span className="truncate">{sub.label}</span>
                          <span className="text-[10px] text-zinc-500">Local</span>
                        </button>
                      ))}
                    </div>

                    {/* Size & Delay */}
                    <div className="mt-3 space-y-2 border-t border-white/[0.08] pt-2.5">
                      <div className="flex items-center justify-between text-[11px]">
                        <span className="text-zinc-400">Size</span>
                        <div className="flex gap-1">
                          {(['sm', 'md', 'lg'] as SubtitleSize[]).map((sz) => (
                            <button
                              key={sz}
                              onClick={() => setSubSize(sz)}
                              className={`rounded px-2 py-0.5 uppercase ${
                                subSize === sz
                                  ? 'bg-emerald-500 text-zinc-950 font-semibold'
                                  : 'bg-white/[0.07] text-zinc-300 hover:bg-white/[0.14]'
                              }`}
                            >
                              {sz}
                            </button>
                          ))}
                        </div>
                      </div>
                      <div className="flex items-center justify-between text-[11px]">
                        <span className="text-zinc-400">Sync Delay</span>
                        <div className="flex items-center gap-1 tabular-nums">
                          <button
                            onClick={() => setSubDelay((d) => Math.round((d - 0.5) * 10) / 10)}
                            className="rounded bg-white/[0.07] px-2 py-0.5 text-zinc-200 hover:bg-white/[0.14]"
                          >
                            -0.5s
                          </button>
                          <button
                            onClick={() => setSubDelay(0)}
                            className="min-w-[42px] rounded px-1 py-0.5 text-center text-emerald-300 hover:bg-white/[0.07]"
                          >
                            {subDelay > 0 ? `+${subDelay.toFixed(1)}s` : `${subDelay.toFixed(1)}s`}
                          </button>
                          <button
                            onClick={() => setSubDelay((d) => Math.round((d + 0.5) * 10) / 10)}
                            className="rounded bg-white/[0.07] px-2 py-0.5 text-zinc-200 hover:bg-white/[0.14]"
                          >
                            +0.5s
                          </button>
                        </div>
                      </div>
                    </div>
                  </div>
                )}
              </div>

              {/* Audio Track Button */}
              {probe && probe.audioTracks.length > 1 && (
                <div className="relative">
                  <button
                    onClick={() => setActiveMenu((m) => (m === 'audio' ? 'none' : 'audio'))}
                    className="flex h-8 w-8 items-center justify-center rounded-lg text-zinc-200 transition hover:bg-white/10 hover:text-white"
                    title="Audio Track"
                  >
                    <AudioLines className="h-4 w-4" />
                  </button>

                  {activeMenu === 'audio' && (
                    <div className="absolute right-0 bottom-11 w-64 rounded-xl border border-white/10 bg-[#12151f]/98 p-3 shadow-2xl backdrop-blur-xl">
                      <p className="mb-2 text-xs font-semibold text-white">Audio Track</p>
                      <div className="space-y-1">
                        {probe.audioTracks.map((track) => (
                          <button
                            key={track.index}
                            onClick={() => switchAudioTrack(track.index)}
                            className={`flex w-full items-center justify-between rounded-lg px-2.5 py-1.5 text-left text-xs transition ${
                              (audioTrack ?? defaultAudioTrack?.index) === track.index
                                ? 'bg-emerald-500/20 text-emerald-300'
                                : 'text-zinc-300 hover:bg-white/[0.07]'
                            }`}
                          >
                            <span className="truncate">
                              {track.title || formatLanguage(track.language)}
                            </span>
                            <span className="ml-2 shrink-0 text-[10px] uppercase text-zinc-400">
                              {track.codec} {track.channels > 2 ? '5.1' : track.channels === 2 ? '2.0' : ''}
                            </span>
                          </button>
                        ))}
                      </div>
                    </div>
                  )}
                </div>
              )}

              {/* Mode & Quality Menu */}
              <div className="relative">
                <button
                  onClick={() => setActiveMenu((m) => (m === 'settings' ? 'none' : 'settings'))}
                  className="flex h-8 w-8 items-center justify-center rounded-lg text-zinc-200 transition hover:bg-white/10 hover:text-white"
                  title="Playback Mode & Quality"
                >
                  <SlidersHorizontal className="h-4 w-4" />
                </button>

                {activeMenu === 'settings' && (
                  <div className="absolute right-0 bottom-11 w-64 rounded-xl border border-white/10 bg-[#12151f]/98 p-3.5 shadow-2xl backdrop-blur-xl">
                    <p className="mb-2 text-xs font-semibold text-white">Playback Mode</p>
                    <div className="grid grid-cols-2 gap-1.5">
                      {(['auto', 'direct', 'remux', 'transcode'] as ModeChoice[]).map((m) => (
                        <button
                          key={m}
                          onClick={() => switchMode(m)}
                          className={`rounded-lg px-2.5 py-1.5 text-xs font-medium capitalize transition ${
                            modeChoice === m
                              ? 'bg-emerald-500 text-zinc-950'
                              : 'bg-white/[0.06] text-zinc-300 hover:bg-white/[0.12]'
                          }`}
                        >
                          {m}
                        </button>
                      ))}
                    </div>

                    <p className="mt-3 mb-2 text-xs font-semibold text-white">Quality</p>
                    <div className="grid grid-cols-3 gap-1.5">
                      {(['original', '1080p', '720p'] as VideoQuality[]).map((q) => (
                        <button
                          key={q}
                          onClick={() => switchQuality(q)}
                          className={`rounded-lg px-2 py-1.5 text-[11px] font-medium capitalize transition ${
                            quality === q
                              ? 'bg-emerald-500 text-zinc-950'
                              : 'bg-white/[0.06] text-zinc-300 hover:bg-white/[0.12]'
                          }`}
                        >
                          {q === 'original' ? 'Orig' : q}
                        </button>
                      ))}
                    </div>

                    {probe?.reason && (
                      <p className="mt-3 rounded-lg bg-black/35 px-2.5 py-2 text-[10px] leading-relaxed text-zinc-400">
                        {probe.reason}
                      </p>
                    )}
                  </div>
                )}
              </div>

              <button
                onClick={toggleFullscreen}
                className="flex h-8 w-8 items-center justify-center rounded-lg text-zinc-200 transition hover:bg-white/10 hover:text-white"
                title="Fullscreen (F)"
              >
                {isFullscreen ? <Minimize className="h-4 w-4" /> : <Maximize className="h-4 w-4" />}
              </button>
            </div>
          </div>
        </div>
      </div>

      {/* Below-player episode selector for series */}
      {hasMultipleVideos && !isFullscreen && (
        <div className="rounded-2xl border border-white/[0.07] bg-[#0e1118] p-4 sm:p-5">
          <h3 className="mb-3 text-xs font-semibold tracking-wider text-zinc-400 uppercase">
            Episodes in this torrent
          </h3>
          <FileDrawer
            compact
            torrent={torrent}
            activeFileIndex={file.fileIndex}
            watchProgress={watchProgress}
            onSelectFile={onSelectFile}
          />
        </div>
      )}

      {showExternal && (
        <ExternalPlayerModal
          infoHash={torrent.infoHash}
          fileIndex={file.fileIndex}
          fileName={file.name}
          lanUrls={lanUrls}
          onClose={() => setShowExternal(false)}
        />
      )}
    </div>
  );
}
