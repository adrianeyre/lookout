import { useCallback, useEffect, useState } from 'react';
import {
  SITE_LOG_LIMIT,
  siteLogPath,
  type SiteLog,
  type SiteLogFilter,
  type TrafficSource,
} from '@lookout/shared';
import { getJson } from '../api.ts';
import { formatTimestamp } from '../format.ts';
import { Card } from './Card.tsx';

/** Why the log is empty, in words. */
export function logEmptyText(source: TrafficSource, filter: SiteLogFilter): string {
  switch (source) {
    case 'not-configured':
      return 'The requests log needs the access logs: LOOKOUT_ACCESS_LOGS is not set.';
    case 'no-logs':
      return "No access log file matches LOOKOUT_ACCESS_LOGS, or it can't be read.";
    case 'no-entries':
    case 'ok':
      return filter === 'errors'
        ? 'No 4xx or 5xx responses for this site in the access logs.'
        : "No requests for this site in the access logs. If it doesn't go through that proxy, see its Containers' own logs.";
  }
}

function statusTone(status: number): string {
  if (status >= 500) return 'critical';
  return status >= 400 ? 'warn' : 'ok';
}

/**
 * A Hosted Site's latest requests from the reverse proxy's access logs, newest first. Read when
 * the page opens and on Refresh rather than on a timer, as each read searches the log files.
 */
export function SiteLogCard({ id }: { id: string }) {
  const [filter, setFilter] = useState<SiteLogFilter>('all');
  const [version, setVersion] = useState(0);
  const [loaded, setLoaded] = useState<{
    key: string;
    log: SiteLog | null;
    error: string | null;
  }>();
  const key = `${filter}:${version}`;
  const refresh = useCallback(() => setVersion((v) => v + 1), []);
  useEffect(() => {
    let cancelled = false;
    void getJson<SiteLog>(siteLogPath(id, filter)).then((result) => {
      if (cancelled) return;
      setLoaded(
        result.ok
          ? { key, log: result.value, error: null }
          : { key, log: null, error: result.message },
      );
    });
    return () => {
      cancelled = true;
    };
  }, [id, filter, key]);
  const loading = loaded?.key !== key;
  const log = loaded?.log;

  return (
    <Card title="Requests log" testId="site-log">
      <div className="site-log__bar">
        <label className="toggle">
          <input
            type="checkbox"
            checked={filter === 'errors'}
            onChange={(event) => setFilter(event.target.checked ? 'errors' : 'all')}
          />
          Errors only
        </label>
        <button
          type="button"
          className="button button--quiet button--small"
          onClick={refresh}
          disabled={loading}
          data-testid="site-log-refresh"
        >
          Refresh
        </button>
        <span className="muted" role="status" data-testid="site-log-status">
          {loading
            ? 'Reading the access logs…'
            : log && log.entries.length > 0
              ? log.entries.length >= SITE_LOG_LIMIT
                ? `Latest ${SITE_LOG_LIMIT} requests`
                : `${log.entries.length} ${log.entries.length === 1 ? 'request' : 'requests'}`
              : ''}
        </span>
      </div>
      {loaded?.error && (
        <p className="error" role="alert" data-testid="site-log-error">
          {loaded.error}
        </p>
      )}
      {log && log.entries.length === 0 && !loading && (
        <p className="muted stats-empty" data-testid="site-log-empty">
          {logEmptyText(log.source, filter)}
        </p>
      )}
      {log && log.entries.length > 0 && (
        <div className="site-log__scroll" tabIndex={0} role="region" aria-label="Requests log">
          <table className="site-log">
            <thead>
              <tr>
                <th scope="col">Time</th>
                <th scope="col">Status</th>
                <th scope="col">Request</th>
                <th scope="col">Address</th>
                <th scope="col">User agent</th>
              </tr>
            </thead>
            <tbody>
              {log.entries.map((entry, index) => (
                <tr key={`${entry.ts}-${index}`} data-testid="site-log-row">
                  <td className="site-log__time">{formatTimestamp(entry.ts)}</td>
                  <td>
                    <span
                      className={`site-log__status site-log__status--${statusTone(entry.status)}`}
                    >
                      {entry.status}
                    </span>
                  </td>
                  <td className="site-log__request">
                    {entry.method} <bdi>{entry.path}</bdi>
                    {entry.query && (
                      <span
                        className="muted"
                        title="The query string is left out: it can hold tokens"
                      >
                        ?…
                      </span>
                    )}
                  </td>
                  <td>
                    <bdi>{entry.ip ?? '—'}</bdi>
                  </td>
                  <td className="site-log__agent">
                    {entry.bot && <span className="muted">Bot · </span>}
                    <bdi>{entry.userAgent ?? 'None'}</bdi>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {log && !loading && (
        <p className="muted stats-empty">
          {log.truncated && 'The logs are long, so only the newest part was searched. '}
          Lookout’s own checks are left out.
        </p>
      )}
    </Card>
  );
}
