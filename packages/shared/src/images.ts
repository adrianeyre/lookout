/**
 * Docker's Images, as `docker images` lists them: one row for each name and tag. Shared by the
 * server and the Docker page (ADR-0016).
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
