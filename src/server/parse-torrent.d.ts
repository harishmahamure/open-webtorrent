declare module 'parse-torrent' {
  export interface ParsedTorrentFile {
    name: string;
    path: string;
    length: number;
    offset: number;
  }

  export interface ParsedTorrent {
    infoHash: string;
    name?: string;
    length?: number;
    files?: ParsedTorrentFile[];
    announce?: string[];
    urlList?: string[];
  }

  export function toMagnetURI(parsed: ParsedTorrent): string;
  export default function parseTorrent(torrentId: string | Buffer | Uint8Array): Promise<ParsedTorrent>;
}
