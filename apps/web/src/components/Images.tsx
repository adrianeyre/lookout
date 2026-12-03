import { shortImageId, type DockerImage } from '@lookout/shared';
import { formatAgo, formatBytes, formatTimestamp } from '../format.ts';
import type { ImagesState } from '../images.ts';
import { Card } from './Card.tsx';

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

function ImageRow({ image, now }: { image: DockerImage; now: number }) {
  return (
    <tr data-testid="image-row" data-id={image.id}>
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
      <td data-label="Size" data-testid="image-size">
        {formatBytes(image.sizeBytes)}
      </td>
    </tr>
  );
}

/**
 * Every Image on the Host (ADR-0016), as `docker images` lists them: one row for each name and
 * tag, with its ID, when it was built and its size. Read-only.
 */
export function ImagesCard({ state, now }: { state: ImagesState; now: number }) {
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
              <th scope="col">Name</th>
              <th scope="col">Tag</th>
              <th scope="col">Image ID</th>
              <th scope="col">Created</th>
              <th scope="col">Size</th>
            </tr>
          </thead>
          <tbody>
            {images.map((image) => (
              <ImageRow
                key={`${image.id}:${image.name ?? ''}:${image.tag ?? ''}`}
                image={image}
                now={now}
              />
            ))}
          </tbody>
        </table>
      </>
    );
  }
  return (
    <Card title="Images" testId="images">
      {body}
    </Card>
  );
}
