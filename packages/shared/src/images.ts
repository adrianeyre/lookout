/**
 * Docker's Images, as `docker images` lists them: one row for each name and tag. Shared by the
 * server and the Docker page (ADR-0016). Images no Container uses can be deleted (ADR-0017).
 */

export interface DockerImage {
  /** Docker's full ID, `sha256:` and 64 hex digits. The page shows its first 12 digits. */
  id: string;
  /** The repository, such as `nginx` or `ghcr.io/owner/app`, or null for one with no name. */
  name: string | null;
  /** The tag, such as `1.27-alpine`, or null for an untagged Image. */
  tag: string | null;
  /** When the Image was built, ms since the epoch, or null if Docker didn't say. */
  createdAt: number | null;
  /** Its size on disk, layers it shares with other Images included, as `docker images` shows. */
  sizeBytes: number;
  /**
   * The names of every Container, running or stopped, created from this Image. Empty means
   * unused: only then can it be deleted (ADR-0017).
   */
  usedBy: string[];
}

export interface ImagesSnapshot {
  /** Newest first, as `docker images` lists them. */
  images: DockerImage[];
}

export const IMAGES_PATH = '/api/images';

/** An Image ID as the page shows it: 12 hex digits, without `sha256:`. */
export function shortImageId(id: string): string {
  return id.replace(/^sha256:/, '').slice(0, 12);
}

/** An Image ID in the delete path: its 64 hex digits, without `sha256:`. Anything else is unknown. */
export const IMAGE_ID_HEX = /^[0-9a-f]{64}$/;

/** What the operator types to confirm deleting an Image: `name:tag`, the name, or its short ID. */
export function imageConfirmName(image: Pick<DockerImage, 'id' | 'name' | 'tag'>): string {
  if (image.name !== null && image.tag !== null) return `${image.name}:${image.tag}`;
  return image.name ?? shortImageId(image.id);
}

/**
 * "Delete" (ADR-0017): takes the Image's ID, and one of its names (as `imageConfirmName` gives
 * it) typed to confirm. It deletes the Image, and with it every name and tag it has.
 */
export function imageDeletePath(id: string): string {
  return `/api/images/${encodeURIComponent(id.replace(/^sha256:/, ''))}/delete`;
}

export interface ImageDeleteRequest {
  confirmName: string;
}
