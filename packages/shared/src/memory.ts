/**
 * What uses the Host's memory (the Memory page): /proc/meminfo split into its parts, and the
 * processes holding the most, grouped by program and by Container. Read when asked, never kept.
 */

/** Where the Memory page asks. */
export const MEMORY_DETAIL_PATH = '/api/memory/detail';
/** Programs listed, largest first. */
export const MEMORY_TOP_PROCESSES = 30;

export interface MemoryPart {
  key: 'apps' | 'shared' | 'cache' | 'kernel' | 'free';
  name: string;
  bytes: number;
  /** One line saying what it is. */
  description: string;
}

/** Every process of one program in one Container (or on the Host itself), together. */
export interface MemoryProcess {
  /** The program's name as the kernel has it (`comm`), at most 15 characters. */
  name: string;
  /** The Container it runs in, by name, or null if it runs on the Host itself. */
  container: string | null;
  /** How many processes. */
  count: number;
  /** Resident memory (RSS), summed; memory shared between them is counted in each. */
  bytes: number;
}

export interface MemoryDetail {
  totalBytes: number;
  usedBytes: number;
  /** Apps, shared, cache, kernel and free: together about totalBytes. */
  parts: MemoryPart[];
  /** Largest first. */
  processes: MemoryProcess[];
  /** Processes whose memory could not be read (gone, or hidden from Lookout's user). */
  unreadable: number;
  readAt: number;
}
