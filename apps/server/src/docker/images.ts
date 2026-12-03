import type { DockerImage } from '@lookout/shared';
import type { EngineImage } from './client.ts';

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

/**
 * Docker's Images as `docker images` lists them (ADR-0016): one row for each name and tag, so an
 * Image with two tags is two rows; an untagged one is a single row, named from its digest if it
 * has one. Newest first, then by name and tag.
 */
export function imageRows(images: readonly EngineImage[]): DockerImage[] {
  const rows = images.flatMap((image) => {
    const base = { id: image.id, createdAt: image.createdAt, sizeBytes: image.sizeBytes };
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
