import { useEffect, useId, useRef, useState, type SyntheticEvent } from 'react';
import {
  DEFAULT_TEMP_AGE,
  TEMP_AGES,
  TEMP_FILES_PATH,
  TEMP_FOLDERS,
  TEMP_PURGE_PATH,
  type TempAge,
  type TempChoice,
  type TempFilesSnapshot,
  type TempPurgeRequest,
  type TempPurgeResult,
  type TempReport,
} from '@lookout/shared';
import { postJson } from '../api.ts';
import { formatAgo, formatBytes } from '../format.ts';
import { usePolledJson } from '../stats.ts';
import { Card } from './Card.tsx';
import { REPO_URL } from './footer/content.tsx';

/** Reading them walks every temporary file, so an open page asks seldom. */
const POLL_MS = 5 * 60_000;
const HELP_URL = `${REPO_URL}#temporary-files`;

const ageText = (days: TempAge) => (days === 1 ? '1 day' : `${days} days`);
const itemsText = (count: number) =>
  `${count.toLocaleString('en-GB')} ${count === 1 ? 'item' : 'items'}`;

function Items({ choice, now }: { choice: TempChoice; now: number }) {
  const more = choice.count - choice.largest.length;
  return (
    <>
      <ul className="dialog__names temp__items" data-testid="temp-items">
        {choice.largest.map((item) => (
          <li key={item.path}>
            <bdi>{item.path}</bdi>
            {item.folder ? '/' : ''}{' '}
            <span className="muted">
              {formatBytes(item.bytes)}, last used {formatAgo(item.usedAt, now)} ago
            </span>
          </li>
        ))}
      </ul>
      {more > 0 && (
        <p className="dialog__text" data-testid="temp-more">
          And {more.toLocaleString('en-GB')} smaller.
        </p>
      )}
    </>
  );
}

/** Asks before a purge, naming the largest of what goes. Escape cancels. */
function PurgeDialog({
  choice,
  now,
  onConfirm,
  onCancel,
}: {
  choice: TempChoice;
  now: number;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  useEffect(() => {
    const element = dialog.current;
    if (!element || element.open) return;
    if (typeof element.showModal === 'function') element.showModal();
    else element.setAttribute('open', '');
  }, []);
  const submit = (event: SyntheticEvent) => {
    event.preventDefault();
    onConfirm();
  };
  return (
    <dialog
      ref={dialog}
      className="dialog"
      aria-labelledby={titleId}
      data-testid="temp-dialog"
      onCancel={(event) => {
        event.preventDefault();
        onCancel();
      }}
    >
      <form onSubmit={submit}>
        <h2 className="dialog__title" id={titleId}>
          Purge {itemsText(choice.count)}, {formatBytes(choice.bytes)}?
        </h2>
        <p className="dialog__text">
          These files and folders in {TEMP_FOLDERS.join(' and ')} are deleted for good. Nothing in
          them has been used for {ageText(choice.days)}.
        </p>
        <Items choice={choice} now={now} />
        <div className="dialog__buttons">
          <button type="button" className="button button--quiet" onClick={onCancel} autoFocus>
            Cancel
          </button>
          <button type="submit" className="button button--danger" data-testid="temp-confirm">
            Purge
          </button>
        </div>
      </form>
    </dialog>
  );
}

type Progress =
  | { state: 'pending' }
  | { state: 'done'; count: number; bytes: number; failed: number }
  | { state: 'failed'; error: string };

function Report({
  report,
  now,
  onPurged,
}: {
  report: TempReport;
  now: number;
  onPurged: (snapshot: TempFilesSnapshot) => void;
}) {
  const [days, setDays] = useState<TempAge>(DEFAULT_TEMP_AGE);
  const [confirming, setConfirming] = useState(false);
  const [progress, setProgress] = useState<Progress | null>(null);
  const choice = report.choices.find((c) => c.days === days);
  const total = report.folders.reduce((sum, { bytes }) => sum + bytes, 0);

  const purge = async () => {
    setConfirming(false);
    setProgress({ state: 'pending' });
    const request: TempPurgeRequest = { olderThanDays: days };
    const result = await postJson<TempPurgeResult>(TEMP_PURGE_PATH, request);
    if (result.ok) {
      const { count, bytes, failed, snapshot } = result.value;
      setProgress({ state: 'done', count, bytes, failed });
      onPurged(snapshot);
    } else setProgress({ state: 'failed', error: result.message });
  };
  const pending = progress?.state === 'pending';

  return (
    <>
      <p className="headline">
        <span className="headline__value" data-testid="temp-total">
          {formatBytes(total)}
        </span>
        <span className="headline__label">in temporary files</span>
      </p>
      <table className="rates">
        <thead>
          <tr>
            <th scope="col">Folder</th>
            <th scope="col">Items</th>
            <th scope="col">Size</th>
          </tr>
        </thead>
        <tbody>
          {report.folders.map((folder) => (
            <tr key={folder.path} data-testid="temp-folder">
              <th scope="row">{folder.path}</th>
              <td>{folder.count.toLocaleString('en-GB')}</td>
              <td>{formatBytes(folder.bytes)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <form
        className="temp__purge"
        onSubmit={(event) => {
          event.preventDefault();
          setConfirming(true);
        }}
      >
        <label className="field">
          <span className="field__label">Not used for</span>
          <select
            className="field__input"
            value={days}
            disabled={pending}
            onChange={(event) => {
              setDays(Number(event.target.value) as TempAge);
              setProgress(null);
            }}
          >
            {TEMP_AGES.map((age) => (
              <option key={age} value={age}>
                {ageText(age)}
              </option>
            ))}
          </select>
        </label>
        <button
          type="submit"
          className="button button--danger-quiet"
          disabled={pending || !choice || choice.count === 0}
          data-testid="temp-purge"
        >
          {pending ? 'Purging…' : 'Purge…'}
        </button>
      </form>
      <p className="muted folders__note" data-testid="temp-due">
        {choice && choice.count > 0
          ? `Purging frees ${formatBytes(choice.bytes)} from ${itemsText(choice.count)}.`
          : `Nothing has gone unused for ${ageText(days)}.`}
      </p>
      <p className="actions__status" role="status" data-testid="temp-status">
        {pending && (
          <>
            <span className="spinner" aria-hidden="true" /> Purging temporary files…
          </>
        )}
        {progress?.state === 'done' &&
          `Purged ${itemsText(progress.count)}, ${formatBytes(progress.bytes)} freed.${
            progress.failed > 0 ? ` ${itemsText(progress.failed)} could not be deleted.` : ''
          }`}
      </p>
      {progress?.state === 'failed' && (
        <p className="error" role="alert" data-testid="temp-error">
          Purge failed: {progress.error}
        </p>
      )}
      {report.partial && (
        <p className="notice folders__note" data-testid="temp-partial">
          There are too many to read in one go, so these sizes may be short. What was not read is
          kept.
        </p>
      )}
      <p className="muted folders__note">
        A folder goes only when nothing in it was used in that time. Files that Containers mount are
        kept.
      </p>
      {confirming && choice && (
        <PurgeDialog
          choice={choice}
          now={now}
          onConfirm={() => void purge()}
          onCancel={() => setConfirming(false)}
        />
      )}
    </>
  );
}

/** What the Host's temporary folders hold, and Purge to delete the old ones (ADR-0020). */
export function TempFilesCard({ now }: { now: number }) {
  const { value, error, refresh } = usePolledJson<TempFilesSnapshot>(
    TEMP_FILES_PATH,
    () => POLL_MS,
    { whileVisible: true },
  );
  // What a purge answered with, until the next read.
  const [purged, setPurged] = useState<{ over: typeof value; snapshot: TempFilesSnapshot }>();
  const snapshot = purged && purged.over === value ? purged.snapshot : value;
  const help = (text: string) => (
    <a href={HELP_URL} target="_blank" rel="noopener noreferrer">
      {text}
    </a>
  );
  let body;
  if (!snapshot) {
    body = error ? (
      <p className="error" role="alert">
        {error}
      </p>
    ) : (
      <p className="muted" role="status">
        Loading…
      </p>
    );
  } else if (snapshot.helper === 'off') {
    body = (
      <p className="muted" data-testid="temp-off">
        Purging old files from {TEMP_FOLDERS.join(' and ')} needs an optional helper.{' '}
        {help('How to add it')}.
      </p>
    );
  } else if (!snapshot.report) {
    body = (
      <>
        <p className="error" role="alert" data-testid="temp-error">
          {snapshot.error} {snapshot.helper === 'unreachable' && help('How to put it right')}
        </p>
        <button type="button" className="button button--quiet button--small" onClick={refresh}>
          Try again
        </button>
      </>
    );
  } else {
    body = (
      <Report
        report={snapshot.report}
        now={now}
        onPurged={(after) => setPurged({ over: value, snapshot: after })}
      />
    );
  }
  return (
    <Card title="Temporary files" testId="temp-card">
      {body}
    </Card>
  );
}
