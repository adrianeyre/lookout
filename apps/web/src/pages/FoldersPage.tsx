import { useEffect } from 'react';
import { FOLDER_DETAIL_PATH, PRIVATE_FOLDERS, type FolderDetail } from '@lookout/shared';
import { Card } from '../components/Card.tsx';
import { Link } from '../components/Link.tsx';
import { SizeBars } from '../components/SizeCharts.tsx';
import { scanStatusText } from '../folders.ts';
import { formatBytes, formatPercent } from '../format.ts';
import { useNow } from '../hooks.ts';
import { useLiveEvent } from '../live.ts';
import { PATHS, folderPath } from '../router.ts';
import { usePolledJson } from '../stats.ts';

/** Sizes only change when a scan finishes, which the live stream says. */
const POLL_MS = 5 * 60_000;

export const folderDetailUrl = (path: string) =>
  `${FOLDER_DETAIL_PATH}?${new URLSearchParams({ path }).toString()}`;

/** The folders from `from` down to `to`, each a step deeper: "/var", "/var/lib", … */
export function foldersBetween(from: string, to: string): string[] {
  if (to !== from && !to.startsWith(from === '/' ? '/' : `${from}/`)) return [to];
  const rest = to
    .slice(from.length)
    .split('/')
    .filter((part) => part !== '');
  const steps = [from];
  for (const part of rest)
    steps.push(steps.at(-1) === '/' ? `/${part}` : `${steps.at(-1)}/${part}`);
  return steps;
}

const percentOf = (part: number, whole: number) => (whole > 0 ? (part / whole) * 100 : 0);

function Back() {
  return (
    <p className="back">
      <Link href={PATHS.host} className="button button--quiet button--back">
        <span aria-hidden="true">←</span> Host
      </Link>
    </p>
  );
}

/**
 * One folder's subfolders, largest first, from the latest scan. Each is
 * compared with the server's disc, the top-level folder the reader started from, and shown
 * with its own size, so the folder using the most space can be followed down.
 */
export function FoldersPage({ path, top }: { path: string; top: string | null }) {
  const detail = usePolledJson<FolderDetail>(folderDetailUrl(path), () => POLL_MS);
  const topLevel = top ?? detail.value?.mountPoint ?? path;
  const topDetail = usePolledJson<FolderDetail>(folderDetailUrl(topLevel), () => POLL_MS);
  const scan = useLiveEvent('folders');
  const now = useNow(30_000);

  // A scan that finishes brings new sizes.
  const finishedAt = scan?.finishedAt ?? null;
  const { refresh } = detail;
  const { refresh: refreshTop } = topDetail;
  useEffect(() => {
    if (finishedAt !== null) {
      refresh();
      refreshTop();
    }
  }, [finishedAt, refresh, refreshTop]);

  const head = (
    <div className="folders-page__head">
      <Back />
      <h1 className="page-title folders-page__title" data-testid="folders-page-title">
        Disc folders: <bdi>{path}</bdi>
      </h1>
      {scan && (
        <p className="muted folders__status" role="status" data-testid="folders-page-status">
          {scanStatusText(scan, now)}
        </p>
      )}
    </div>
  );

  const value = detail.value;
  if (!value) {
    return (
      <>
        {head}
        {detail.error ? (
          <p className="error" role="alert" data-testid="folders-page-error">
            {detail.status === 404
              ? `The latest scan has no size for this folder. It may be smaller than 1 MiB, inside a home folder (${PRIVATE_FOLDERS.join(' or ')}), on a disc Lookout cannot read, or not scanned yet.`
              : detail.error}
          </p>
        ) : (
          <p className="muted" role="status">
            Loading…
          </p>
        )}
      </>
    );
  }

  const topBytes = topLevel === path ? value.bytes : (topDetail.value?.bytes ?? null);
  const crumbs = foldersBetween(value.mountPoint, path);
  const rows = [...value.children];
  const largest = rows[0];

  return (
    <>
      {head}
      <nav className="crumbs" aria-label="Folders above this one">
        <ol>
          {crumbs.map((crumb) => (
            <li key={crumb}>
              {crumb === path ? (
                <span aria-current="page">
                  <bdi>{crumb}</bdi>
                </span>
              ) : (
                <Link href={folderPath(crumb, top)} testId="folders-crumb">
                  <bdi>{crumb}</bdi>
                </Link>
              )}
            </li>
          ))}
        </ol>
      </nav>

      <Card title="This folder" testId="folders-page-summary">
        <p className="headline">
          <span className="headline__value" data-testid="folders-page-size">
            {formatBytes(value.bytes)}
          </span>
          <span className="headline__label">
            {formatPercent(percentOf(value.bytes, value.diskBytes))} of the{' '}
            {formatBytes(value.diskBytes)} disc <bdi>{value.device}</bdi> (
            <bdi>{value.mountPoint}</bdi>)
          </span>
        </p>
        <SizeBars
          testId="folders-page-bars"
          bars={[
            {
              label: 'Server disc',
              name: `Server disc ${value.device}`,
              value: value.diskBytes,
              text: `${formatBytes(value.diskUsedBytes)} used of ${formatBytes(value.diskBytes)}`,
              tone: 'total',
            },
            ...(topLevel !== path && topBytes !== null
              ? [
                  {
                    label: (
                      <>
                        Top level <bdi>{topLevel}</bdi>
                      </>
                    ),
                    name: `Top level ${topLevel}`,
                    value: topBytes,
                    text: formatBytes(topBytes),
                    tone: 'parent' as const,
                  },
                ]
              : []),
            {
              label: <bdi>{path}</bdi>,
              name: path,
              value: value.bytes,
              text: formatBytes(value.bytes),
              tone: 'self',
            },
          ]}
        />
        {largest && (
          <p className="muted folders__note" data-testid="folders-page-largest">
            Its largest subfolder is <bdi>{largest.path}</bdi>, {formatBytes(largest.bytes)} (
            {formatPercent(percentOf(largest.bytes, value.bytes))} of it).
          </p>
        )}
      </Card>

      <Card title="Subfolders, largest first" testId="folders-page-children">
        {rows.length === 0 ? (
          <p className="muted" data-testid="folders-page-none">
            No subfolder of 1 MiB or more: its space is in its own files.
          </p>
        ) : (
          <ol className="subfolders">
            {rows.map((child) => (
              <li key={child.path} className="subfolders__item" data-testid="subfolder">
                <div className="disks__head">
                  <span className="disks__mount" data-testid="subfolder-name">
                    {child.hasDetail ? (
                      <Link href={folderPath(child.path, topLevel)}>
                        <bdi>{child.name}</bdi>/
                      </Link>
                    ) : (
                      <>
                        <bdi>{child.name}</bdi>/
                      </>
                    )}
                  </span>
                  <span className="disks__percent">
                    <span data-testid="subfolder-size">{formatBytes(child.bytes)}</span>
                    <span className="muted">
                      {formatPercent(percentOf(child.bytes, value.bytes))} of this folder
                    </span>
                  </span>
                </div>
                <SizeBars
                  testId="subfolder-bars"
                  bars={[
                    {
                      label: 'Server disc',
                      name: `Server disc ${value.device}`,
                      value: value.diskBytes,
                      text: formatBytes(value.diskBytes),
                      tone: 'total',
                    },
                    {
                      label: (
                        <>
                          Top level <bdi>{topLevel}</bdi>
                        </>
                      ),
                      name: `Top level ${topLevel}`,
                      value: topBytes ?? 0,
                      text: topBytes === null ? '—' : formatBytes(topBytes),
                      tone: 'parent',
                    },
                    {
                      label: <bdi>{child.name}</bdi>,
                      name: child.path,
                      value: child.bytes,
                      text: formatBytes(child.bytes),
                      tone: 'self',
                    },
                  ]}
                />
              </li>
            ))}
          </ol>
        )}
        {value.otherBytes > 0 && (
          <p className="muted folders__note" data-testid="folders-page-other">
            Its own files, and subfolders under 1 MiB: {formatBytes(value.otherBytes)}.
          </p>
        )}
        {value.mounts.length > 0 && (
          <div className="folders__note" data-testid="folders-page-mounts">
            <p className="muted">Other discs mounted here, which these sizes leave out:</p>
            <ul className="subfolders__mounts">
              {value.mounts.map((mount) => (
                <li key={mount.path}>
                  <Link href={folderPath(mount.path, mount.path)}>
                    <bdi>{mount.path}</bdi>
                  </Link>{' '}
                  <span className="muted">{formatBytes(mount.usedBytes)} used</span>
                </li>
              ))}
            </ul>
          </div>
        )}
        {value.partial && (
          <p className="notice folders__note">
            The scan stopped early at its limits, so these sizes may be short.
          </p>
        )}
        {value.unreadable > 0 && (
          <p className="notice folders__note">
            {value.unreadable.toLocaleString('en-GB')}{' '}
            {value.unreadable === 1 ? 'folder' : 'folders'} could not be read, so these sizes leave
            them out.
          </p>
        )}
      </Card>
    </>
  );
}
