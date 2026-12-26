import { useState } from 'react';
import { imageConfirmName, imageDeletePath, shortImageId, type DockerImage } from '@lookout/shared';
import { postJson } from '../api.ts';
import { formatAgo, formatBytes, formatTimestamp } from '../format.ts';
import type { ImagesState } from '../images.ts';
import { Card } from './Card.tsx';
import { TypeToConfirmDialog } from './TypeToConfirmDialog.tsx';

/** Docker's word for a missing name or tag, as `docker images` shows it. */
function None() {
  return <span className="muted">&lt;none&gt;</span>;
}

function Created({ createdAt, now }: { createdAt: number | null; now: number }) {
  if (createdAt === null) return <span className="muted">—</span>;
  return (
    <time dateTime={new Date(createdAt).toISOString()} title={formatTimestamp(createdAt)}>
      {formatAgo(createdAt, now)} ago
    </time>
  );
}

/** A solid green dot when a Container, running or stopped, was created from the Image. */
function InUse({ image }: { image: DockerImage }) {
  if (image.usedBy.length === 0) {
    return <span className="visually-hidden">Not in use</span>;
  }
  const users = image.usedBy.join(', ');
  return (
    <span className="image-in-use" title={`In use by ${users}`}>
      <span className="image-in-use__dot" aria-hidden="true" />
      <span className="visually-hidden">In use by {users}</span>
    </span>
  );
}

function ImageRow({
  image,
  now,
  busy,
  onDelete,
}: {
  image: DockerImage;
  now: number;
  busy: string | null;
  onDelete: (image: DockerImage) => void;
}) {
  const label = imageConfirmName(image);
  return (
    <tr
      className={image.usedBy.length === 0 ? 'unused' : undefined}
      data-testid="image-row"
      data-id={image.id}
      data-in-use={image.usedBy.length > 0 ? 'true' : 'false'}
    >
      <td data-label="In use" data-testid="image-in-use" className="images-table__in-use">
        <InUse image={image} />
      </td>
      <th scope="row" data-label="Name" data-testid="image-name">
        {image.name === null ? <None /> : <bdi>{image.name}</bdi>}
      </th>
      <td data-label="Tag" data-testid="image-tag">
        {image.tag === null ? <None /> : <bdi>{image.tag}</bdi>}
      </td>
      <td data-label="Image ID" data-testid="image-id">
        <code title={image.id}>{shortImageId(image.id)}</code>
      </td>
      <td data-label="Created" data-testid="image-created">
        <Created createdAt={image.createdAt} now={now} />
      </td>
      <td data-label="Size" data-testid="image-size" className="images-table__size">
        {formatBytes(image.sizeBytes)}
      </td>
      <td className="images-table__actions">
        {image.usedBy.length === 0 && (
          <button
            type="button"
            className="button button--danger button--small"
            disabled={busy !== null}
            onClick={() => onDelete(image)}
            data-testid="image-delete"
          >
            {busy === image.id ? 'Deleting…' : 'Delete'}
            <span className="visually-hidden">
              : <bdi>{label}</bdi>
            </span>
          </button>
        )}
      </td>
    </tr>
  );
}

function deleteText(image: DockerImage, all: readonly DockerImage[]): string {
  const names = all.filter((row) => row.id === image.id && row.name !== null).map(imageConfirmName);
  const tags =
    names.length > 1 ? ` with all ${names.length} of its names and tags (${names.join(', ')})` : '';
  return (
    `Image ${shortImageId(image.id)} is deleted${tags}. No Container uses it now. ` +
    'One pulled from a registry can be pulled again; one built on this Host cannot be brought back.'
  );
}

/** One entry for each unused Image, by ID, however many names and tags it has. */
function unusedImages(images: readonly DockerImage[]): DockerImage[] {
  const seen = new Set<string>();
  return images.filter((image) => {
    if (image.usedBy.length > 0 || seen.has(image.id)) return false;
    seen.add(image.id);
    return true;
  });
}

/** What Delete all asks to be typed: a phrase, as no one name stands for them all. */
export const DELETE_ALL_CONFIRM = 'all unused Images';

function deleteAllText(unused: readonly DockerImage[]): string {
  const count = unused.length === 1 ? '1 Image' : `${unused.length} Images`;
  return (
    `${count} no Container uses ${unused.length === 1 ? 'is' : 'are'} deleted, one at a time, ` +
    'with all their names and tags. Images that come into use meanwhile are left alone. ' +
    'One pulled from a registry can be pulled again; one built on this Host cannot be brought back.'
  );
}

/**
 * Every Image on the Host (ADR-0016), as `docker images` lists them: one row for each name and
 * tag, with whether a Container uses it, its ID, when it was built and its size. An Image no
 * Container uses has Delete (ADR-0017), and Delete all deletes every one of them; the server
 * checks each again, and never forces.
 */
export function ImagesCard({
  state,
  now,
  refresh = () => {},
}: {
  state: ImagesState;
  now: number;
  refresh?: () => void;
}) {
  const [asking, setAsking] = useState<DockerImage | null>(null);
  const [askingAll, setAskingAll] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);

  const remove = async (image: DockerImage, confirmName: string) => {
    setAsking(null);
    setBusy(image.id);
    setMessage(null);
    const result = await postJson<{ deleted: string }>(imageDeletePath(image.id), {
      confirmName,
    });
    setBusy(null);
    setMessage(
      result.ok
        ? { ok: true, text: `Deleted ${imageConfirmName(image)}` }
        : { ok: false, text: result.message },
    );
    refresh();
  };

  // Each unused Image goes through the same server-checked delete as its own Delete button,
  // newest first so an Image is deleted before one it is built on. One that has gone already
  // (taken with an Image built on it) is not a failure.
  const removeAll = async (unused: readonly DockerImage[]) => {
    setAskingAll(false);
    setMessage(null);
    let deleted = 0;
    const failed: string[] = [];
    for (const image of unused) {
      setBusy(image.id);
      const result = await postJson<{ deleted: string }>(imageDeletePath(image.id), {
        confirmName: imageConfirmName(image),
      });
      if (result.ok) deleted += 1;
      else if (result.status !== 404) {
        failed.push(`${imageConfirmName(image)}: ${result.message}`);
      }
    }
    setBusy(null);
    const done = `Deleted ${deleted} ${deleted === 1 ? 'Image' : 'Images'}`;
    setMessage(
      failed.length === 0
        ? { ok: true, text: done }
        : { ok: false, text: `${done}; ${failed.length} could not be: ${failed.join('; ')}` },
    );
    refresh();
  };

  const unused = state.status === 'ok' ? unusedImages(state.snapshot.images) : [];
  const deleteAll =
    unused.length > 0 ? (
      <button
        type="button"
        className="button button--danger button--small"
        disabled={busy !== null}
        onClick={() => setAskingAll(true)}
        data-testid="images-delete-all"
      >
        Delete all
        <span className="visually-hidden"> unused Images</span>
      </button>
    ) : undefined;

  let body;
  if (state.status === 'loading') {
    body = (
      <p className="muted" role="status">
        Loading Images…
      </p>
    );
  } else if (state.status === 'error') {
    body = (
      <p className="error" role="alert" data-testid="images-error">
        {state.message}
      </p>
    );
  } else if (state.snapshot.images.length === 0) {
    body = (
      <p className="muted" data-testid="images-none">
        There are no Images.
      </p>
    );
  } else {
    const { images } = state.snapshot;
    const distinct = new Set(images.map((image) => image.id)).size;
    body = (
      <>
        <p className="muted" data-testid="images-count">
          {distinct} {distinct === 1 ? 'Image' : 'Images'}
          {images.length > distinct ? `, ${images.length} names and tags` : ''}. A size includes
          layers shared with other Images.
        </p>
        <table className="images-table">
          <thead>
            <tr>
              <th scope="col">
                <span className="visually-hidden">In use</span>
              </th>
              <th scope="col">Name</th>
              <th scope="col">Tag</th>
              <th scope="col">Image ID</th>
              <th scope="col">Created</th>
              <th scope="col" className="images-table__size">
                Size
              </th>
              <th scope="col">
                <span className="visually-hidden">Actions</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {images.map((image) => (
              <ImageRow
                key={`${image.id}:${image.name ?? ''}:${image.tag ?? ''}`}
                image={image}
                now={now}
                busy={busy}
                onDelete={setAsking}
              />
            ))}
          </tbody>
        </table>
      </>
    );
  }
  return (
    <Card title="Images" testId="images" actions={deleteAll}>
      {message && (
        <p
          className={message.ok ? 'notice' : 'error'}
          role={message.ok ? 'status' : 'alert'}
          data-testid="image-delete-result"
        >
          {message.text}
        </p>
      )}
      {body}
      {asking !== null && state.status === 'ok' && (
        <TypeToConfirmDialog
          name={imageConfirmName(asking)}
          text={deleteText(asking, state.snapshot.images)}
          testId="image"
          onConfirm={(confirmName) => void remove(asking, confirmName)}
          onCancel={() => setAsking(null)}
        />
      )}
      {askingAll && unused.length > 0 && (
        <TypeToConfirmDialog
          name={DELETE_ALL_CONFIRM}
          text={deleteAllText(unused)}
          testId="images-all"
          onConfirm={() => void removeAll(unused)}
          onCancel={() => setAskingAll(false)}
        />
      )}
    </Card>
  );
}
