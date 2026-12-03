import { imageConfirmName, shortImageId, type DockerImage } from '@lookout/shared';
import type { DockerClient, EngineImage } from './client.ts';
import type { InspectedContainer } from './parse.ts';

/**
 * A reference's name and tag. The tag follows the last `:` after the last `/`, so a registry's
 * port (`registry:5000/app`) stays in the name. Docker's `<none>` means there is none.
 */
export function splitReference(reference: string): { name: string | null; tag: string | null } {
  const slash = reference.lastIndexOf('/');
  const colon = reference.lastIndexOf(':');
  const [name, tag] =
    colon > slash ? [reference.slice(0, colon), reference.slice(colon + 1)] : [reference, ''];
  return {
    name: name === '' || name === '<none>' ? null : name,
    tag: tag === '' || tag === '<none>' ? null : tag,
  };
}

/** The repository an untagged Image was pulled from, from its first `name@sha256:…` digest. */
function digestName(digests: readonly string[]): string | null {
  for (const digest of digests) {
    const at = digest.indexOf('@');
    const name = at > 0 ? digest.slice(0, at) : '';
    if (name !== '' && name !== '<none>') return name;
  }
  return null;
}

/** The Containers, running or stopped, created from each Image ID, by name. */
export function imageUsers(containers: readonly InspectedContainer[]): Map<string, string[]> {
  const users = new Map<string, string[]>();
  for (const container of [...containers].sort((a, b) => a.name.localeCompare(b.name))) {
    if (container.imageId === '') continue;
    const list = users.get(container.imageId) ?? [];
    list.push(container.name);
    users.set(container.imageId, list);
  }
  return users;
}

/**
 * Docker's Images as `docker images` lists them (ADR-0016): one row for each name and tag, so an
 * Image with two tags is two rows; an untagged one is a single row, named from its digest if it
 * has one. Newest first, then by name and tag. Each row names the Containers, running or
 * stopped, created from its Image (ADR-0017).
 */
export function imageRows(
  images: readonly EngineImage[],
  containers: readonly InspectedContainer[] = [],
): DockerImage[] {
  const users = imageUsers(containers);
  const rows = images.flatMap((image) => {
    const base = {
      id: image.id,
      createdAt: image.createdAt,
      sizeBytes: image.sizeBytes,
      usedBy: users.get(image.id) ?? [],
    };
    const tagged = image.repoTags
      .map(splitReference)
      .filter((reference) => reference.name !== null || reference.tag !== null);
    if (tagged.length === 0) {
      return [{ ...base, name: digestName(image.repoDigests), tag: null }];
    }
    return tagged.map((reference) => ({ ...base, ...reference }));
  });
  return rows.sort(
    (a, b) =>
      (b.createdAt ?? -Infinity) - (a.createdAt ?? -Infinity) ||
      (a.name ?? '￿').localeCompare(b.name ?? '￿') ||
      (a.tag ?? '').localeCompare(b.tag ?? '') ||
      a.id.localeCompare(b.id),
  );
}

export interface ImageLogger {
  info(obj: unknown, msg: string): void;
}

export type ImageDeleteOutcome =
  | { result: 'deleted' }
  | { result: 'unknown' }
  | { result: 'mismatch' }
  | { result: 'busy' }
  | { result: 'in-use'; containers: string[] }
  | { result: 'failed'; error: unknown };

/**
 * Lists Docker's Images with who uses them, and deletes unused ones (ADR-0017). A delete takes
 * the Image ID and one of its names typed to confirm. The server checks, on a fresh list just
 * before deleting, that no Container, running or stopped, was created from it, and never
 * forces: Docker itself refuses an Image a Container uses.
 */
export class ImageService {
  readonly #docker: DockerClient;
  readonly #log: ImageLogger;
  #deleting = false;

  constructor(docker: DockerClient, log: ImageLogger) {
    this.#docker = docker;
    this.#log = log;
  }

  async rows(): Promise<DockerImage[]> {
    const [images, containers] = await Promise.all([
      this.#docker.listImages(),
      this.#docker.listContainers(),
    ]);
    return imageRows(images, containers);
  }

  /** `id` is Docker's full ID, `sha256:` and 64 hex digits. */
  async delete(id: string, confirmName: unknown): Promise<ImageDeleteOutcome> {
    if (this.#deleting) return { result: 'busy' };
    this.#deleting = true;
    try {
      const rows = (await this.rows()).filter((row) => row.id === id);
      if (rows.length === 0) return { result: 'unknown' };
      const accepted = new Set([shortImageId(id), ...rows.map(imageConfirmName)]);
      if (typeof confirmName !== 'string' || !accepted.has(confirmName)) {
        return { result: 'mismatch' };
      }
      const users = rows[0]!.usedBy;
      if (users.length > 0) return { result: 'in-use', containers: users };
      try {
        await this.#docker.removeImage(id);
      } catch (error) {
        return { result: 'failed', error };
      }
      this.#log.info({ image: id }, 'Image deleted');
      return { result: 'deleted' };
    } finally {
      this.#deleting = false;
    }
  }
}
