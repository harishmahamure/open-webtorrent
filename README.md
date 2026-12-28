# TorrentStream

A personal, streaming-first local torrent video web app optimized for effortless playback on macOS and LAN devices (phone, tablet, TV).

## Features

- **Batch On-Demand Library (10–15+ Torrents)** — Select or drag & drop 10–15+ `.torrent` files (or paste multiple magnet links separated by spaces/newlines). Added torrents stay in zero-bandwidth **Standby** mode and persist across server restarts. Clicking **Watch** activates only that torrent on demand and automatically puts other active torrents back to Standby (configurable in Settings).
- **Instant Sequential Streaming** — Prioritizes the video header (5 MB), footer (2 MB for MP4 `moov`/MKV Cues), and a 32 MB sequential lookahead window while deselecting unused files.
- **Automatic Remux & Hardware Transcode** — Probes media via `ffprobe` and picks the fastest mode:
  - **Direct** for browser-native MP4/WebM (H.264/VP9 + AAC/Opus)
  - **Remux** for MKV/AVI/TS or AC3/DTS/5.1 audio (copies H.264 video, converts audio to stereo AAC)
  - **Transcode** for HEVC/H.265, 10-bit video, or downscaling (uses Apple VideoToolbox hardware acceleration when available, with `libx264` fallback)
- **Full Subtitle Support** — Bundled torrent `.srt`/`.vtt`/`.ass` files, embedded MKV/MP4 text tracks, and local `.srt`/`.vtt` upload with size (`S`/`M`/`L`) and timing offset (`±0.5s`) controls.
- **TV Series Ready** — Naturally sorted episode lists, watch progress resume toast, and 5-second auto-next episode countdown.
- **External Players & LAN Sharing** — Copyable direct HTTP stream URLs (localhost & Wi-Fi LAN IP), downloadable `.m3u` playlist, and `iina://` / `vlc://` quick-launch links.
- **Disk-Friendly Cache** — Isolated per-torrent cache folders, auto-cleanup on removal, and one-click Clear All Cache in Settings.

## Quick Start

```bash
pnpm install
pnpm build
pnpm start
```

Open **http://localhost:3333** (or the LAN URL printed in your terminal to watch from your phone/iPad/TV).

### Development Mode

```bash
pnpm dev
```

Starts the Vite client dev server on `http://localhost:5173` (proxying `/api` to `http://127.0.0.1:3333`) alongside the `tsx watch` backend server.

## End-to-End Verification

```bash
pnpm verify
```

Generates temporary H.264 MP4 and HEVC MKV (with AC3 audio and embedded SRT subtitles) test torrents, streams them through the server, and verifies probing, HTTP range streaming, transcoding + seeking, subtitle extraction, `.m3u` playlist export, process cleanup on disconnect, and cache deletion.

## Keyboard Shortcuts

| Key | Action |
| --- | --- |
| `Space` / `K` | Play / Pause |
| `←` / `J` | Seek back 10s |
| `→` / `L` | Seek forward 10s |
| `↑` / `↓` | Volume up / down |
| `M` | Mute / Unmute |
| `C` | Toggle subtitles |
| `F` | Toggle fullscreen |
| `N` | Next episode |

## Requirements

- Node.js >= 22
- `pnpm`
- `ffmpeg` and `ffprobe` installed (e.g. via `brew install ffmpeg`)
