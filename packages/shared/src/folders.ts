/**
 * The Host's largest folders (the Host page's "Largest folders" Widget). Lookout walks each
 * real filesystem now and then and keeps only the result, in memory.
 */

/** How many folders the Widget shows. */
export const FOLDER_COUNT = 10;

/**
 * Never walked into: people's home folders hold their private files, and the scan is a
 * Widget, not a search (#107). Space under them is left out of every size.
 */
export const PRIVATE_FOLDERS = ['/home', '/root'] as const;

/** What bounds one scan (#109): past any of them it stops and says it is partial. */
export const FOLDER_SCAN_LIMITS = {
  /** Hard-linked files remembered, so each is counted once; past this they may count twice. */
  hardLinks: 1_000_000,
  /** Directory entries looked at, in all. */
  entries: 5_000_000,
  /** Folders deep below a filesystem's root. */
  depth: 256,
  /** How long one scan may run. */
  durationMs: 10 * 60_000,
} as const;

export interface FolderUsage {
  /** The folder on the Host, such as "/var/lib/docker/volumes". */
  path: string;
  /** Disk space it uses, counted in blocks like `du`, with hard links counted once. */
  bytes: number;
  /** The filesystem it is on, and that filesystem's size. */
  mountPoint: string;
  diskBytes: number;
  /** bytes / diskBytes, 0 to 100. */
  percentOfDisk: number;
}

export type FolderScanState = 'waiting' | 'scanning' | 'done' | 'failed';

export interface FolderScan {
  state: FolderScanState;
  /** The latest finished scan's heaviest folders, heaviest first; none of them inside another. */
  folders: FolderUsage[];
  /** When the latest scan started and finished, ms since the epoch. */
  startedAt: number | null;
  finishedAt: number | null;
  /** Folders walked so far by the scan running now. */
  walked: number;
  /** Folders the latest scan could not read, which its sizes leave out. */
  unreadable: number;
  /** True when the latest scan stopped at one of FOLDER_SCAN_LIMITS, so sizes may be short. */
  partial: boolean;
  /** Why the latest scan failed. */
  error: string | null;
  /** When the next scheduled scan starts, or null when only "Scan now" starts one. */
  nextAt: number | null;
}

/** Where "Scan now" posts. */
export const FOLDER_SCAN_PATH = '/api/folders/scan';

/**
 * Folder sizes the latest scan kept, for the Disc folders page: a folder at least
 * FOLDER_TREE_MIN_BYTES, and at most FOLDER_TREE_MAX of the largest. Kept in memory only.
 */
export const FOLDER_TREE_MIN_BYTES = 1024 * 1024;
export const FOLDER_TREE_MAX = 20_000;
/** Subfolders listed under one folder, largest first; the rest are summed as "other". */
export const FOLDER_TREE_CHILDREN = 100;

/** Where the Disc folders page asks for one folder's subfolders, with `?path=`. */
export const FOLDER_DETAIL_PATH = '/api/folders/detail';

export interface FolderChild {
  name: string;
  /** The subfolder on the Host. */
  path: string;
  bytes: number;
  /** True if the scan kept this subfolder's own subfolders, so it can be opened in turn. */
  hasDetail: boolean;
}

export interface FolderDetail {
  path: string;
  /** Disc space it uses, counted like `du`. */
  bytes: number;
  /** The disc it is on: its mount point, device, size and space used. */
  mountPoint: string;
  device: string;
  diskBytes: number;
  diskUsedBytes: number;
  /** Its subfolders the scan kept, largest first. */
  children: FolderChild[];
  /** Its files, and subfolders too small to keep, together. */
  otherBytes: number;
  /** Other discs mounted somewhere directly inside it, which its size leaves out. */
  mounts: { path: string; usedBytes: number }[];
  /** When the scan these sizes come from finished, and whether it was cut short. */
  scannedAt: number | null;
  partial: boolean;
  unreadable: number;
}
