declare module 'webtorrent' {
  import { EventEmitter } from 'events';
  import { Readable } from 'stream';

  export interface TorrentFile {
    name: string;
    path: string;
    length: number;
    size: number;
    type: string;
    offset: number;
    done: boolean;
    readonly downloaded: number;
    readonly progress: number;
    select(priority?: number): void;
    deselect(): void;
    createReadStream(opts?: { start?: number; end?: number }): Readable;
    arrayBuffer(opts?: { start?: number; end?: number }): Promise<ArrayBuffer>;
    includes(piece: number): boolean;
  }

  export interface Torrent extends EventEmitter {
    infoHash: string;
    magnetURI: string;
    name: string;
    path: string;
    files: TorrentFile[];
    length: number;
    pieceLength: number;
    lastPieceLength: number;
    pieces: unknown[];
    downloaded: number;
    uploaded: number;
    downloadSpeed: number;
    uploadSpeed: number;
    progress: number;
    ratio: number;
    numPeers: number;
    timeRemaining: number;
    readonly ready: boolean;
    paused: boolean;
    destroyed: boolean;
    readonly torrentFile?: Buffer | Uint8Array;
    select(start: number, end: number, priority?: number, notify?: () => void): void;
    deselect(start: number, end: number): void;
    critical(start: number, end: number): void;
    pause(): void;
    resume(): void;
    destroy(opts?: { destroyStore?: boolean }, cb?: (err?: Error | null) => void): void;
  }

  export interface WebTorrentOptions {
    dht?: boolean;
    lsd?: boolean;
    webSeeds?: boolean;
    tracker?: boolean;
    downloadLimit?: number;
    uploadLimit?: number;
  }

  export interface TorrentOptions {
    path?: string;
    announce?: string[];
    skipVerify?: boolean;
    destroyStoreOnDestroy?: boolean;
  }

  export default class WebTorrent extends EventEmitter {
    torrents: Torrent[];
    downloadSpeed: number;
    uploadSpeed: number;
    constructor(opts?: WebTorrentOptions);
    add(
      torrentId: string | Buffer | Uint8Array,
      opts?: TorrentOptions | ((torrent: Torrent) => void),
      onTorrent?: (torrent: Torrent) => void,
    ): Torrent;
    get(torrentId: string): Promise<Torrent | null>;
    remove(
      torrentId: string | Torrent,
      opts?: { destroyStore?: boolean } | ((err?: Error | null) => void),
      cb?: (err?: Error | null) => void,
    ): Promise<void>;
    throttleDownload(rate: number): boolean | undefined;
    throttleUpload(rate: number): boolean | undefined;
    destroy(cb?: (err?: Error | null) => void): void;
  }
}
