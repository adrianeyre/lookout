import { IMAGES_PATH, type ImagesSnapshot } from '@lookout/shared';
import { usePolledJson } from './stats.ts';

export type ImagesState =
  | { status: 'loading' }
  | { status: 'error'; message: string }
  | { status: 'ok'; snapshot: ImagesSnapshot };

/**
 * Docker's Images (ADR-0016), fetched now and every `intervalMs`. `refresh` fetches at once, as
 * after a delete (ADR-0017).
 */
export function useImages(intervalMs = 60_000): { state: ImagesState; refresh: () => void } {
  const loaded = usePolledJson<ImagesSnapshot>(IMAGES_PATH, () => intervalMs);
  const state: ImagesState = loaded.value
    ? { status: 'ok', snapshot: loaded.value }
    : loaded.error !== null
      ? { status: 'error', message: loaded.error }
      : { status: 'loading' };
  return { state, refresh: loaded.refresh };
}
