import { MEMORY_DETAIL_PATH, type MemoryDetail } from '@lookout/shared';
import { Card } from '../components/Card.tsx';
import { Link } from '../components/Link.tsx';
import { SizeBars } from '../components/SizeCharts.tsx';
import { HighlightProvider, highlightProps, useHighlighter } from '../components/highlight.tsx';
import { formatBytes, formatPercent } from '../format.ts';
import { PATHS } from '../router.ts';
import { usePolledJson } from '../stats.ts';

/** How often the page reads the Host's memory again while it is open. */
export const MEMORY_POLL_MS = 5000;

const percentOf = (part: number, whole: number) => (whole > 0 ? (part / whole) * 100 : 0);

/**
 * What uses the Host's memory: its parts (programs, cache, kernel…) as one bar, and the
 * programs holding the most, each compared with the server's memory and what is in use.
 */
export function MemoryPage() {
  const detail = usePolledJson<MemoryDetail>(MEMORY_DETAIL_PATH, () => MEMORY_POLL_MS);
  const highlighter = useHighlighter();
  const head = (
    <div className="folders-page__head">
      <p className="back">
        <Link href={PATHS.host} className="button button--quiet button--back">
          <span aria-hidden="true">←</span> Host
        </Link>
      </p>
      <h1 className="page-title" data-testid="memory-page-title">
        What is using the memory
      </h1>
    </div>
  );
  const value = detail.value;
  if (!value) {
    return (
      <>
        {head}
        {detail.error ? (
          <p className="error" role="alert" data-testid="memory-page-error">
            {detail.error}
          </p>
        ) : (
          <p className="muted" role="status">
            Loading…
          </p>
        )}
      </>
    );
  }
  return (
    <>
      {head}
      <HighlightProvider highlighter={highlighter}>
        <Card title="Memory use" testId="memory-parts">
          <p className="headline">
            <span className="headline__value" data-testid="memory-page-used">
              {formatBytes(value.usedBytes)}
            </span>
            <span className="headline__label">
              in use of {formatBytes(value.totalBytes)} (
              {formatPercent(percentOf(value.usedBytes, value.totalBytes))})
            </span>
          </p>
          <div
            className="stack-bar"
            role="img"
            aria-label={value.parts.map((p) => `${p.name} ${formatBytes(p.bytes)}`).join(', ')}
          >
            {value.parts.map((part) => (
              <span
                key={part.key}
                data-testid="memory-part-bar"
                title={`${part.name}: ${formatBytes(part.bytes)}`}
                {...highlightProps(highlighter, part.key)}
                className={`stack-bar__part stack-bar__part--${part.key}`}
                style={{ inlineSize: `${percentOf(part.bytes, value.totalBytes)}%` }}
              />
            ))}
          </div>
          <table className="rates memory-parts">
            <tbody>
              {value.parts.map((part) => (
                <tr
                  key={part.key}
                  data-testid="memory-part"
                  data-part={part.key}
                  className="hl"
                  {...highlightProps(highlighter, part.key)}
                >
                  <th scope="row">
                    <span className={`swatch stack-bar__part--${part.key}`} aria-hidden="true" />
                    {part.name}
                    <span className="memory-parts__about muted">{part.description}</span>
                  </th>
                  <td>{formatBytes(part.bytes)}</td>
                  <td>{formatPercent(percentOf(part.bytes, value.totalBytes))}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </Card>
      </HighlightProvider>

      <Card title="Programs using the most memory" testId="memory-processes">
        {value.processes.length === 0 ? (
          <p className="muted">No processes could be read.</p>
        ) : (
          <ol className="subfolders">
            {value.processes.map((process) => (
              <li
                key={`${process.container ?? ''}/${process.name}`}
                className="subfolders__item"
                data-testid="memory-process"
              >
                <div className="disks__head">
                  <span className="disks__mount" data-testid="memory-process-name">
                    <bdi>{process.name}</bdi>
                    {process.count > 1 && (
                      <span className="muted"> × {process.count.toLocaleString('en-GB')}</span>
                    )}
                  </span>
                  <span className="disks__percent">
                    <span data-testid="memory-process-size">{formatBytes(process.bytes)}</span>
                  </span>
                </div>
                <p className="muted memory-process__where">
                  {process.container === null ? (
                    'On the Host'
                  ) : (
                    <>
                      In Container <bdi>{process.container}</bdi>
                    </>
                  )}
                </p>
                <SizeBars
                  bars={[
                    {
                      label: 'Server memory',
                      name: 'Server memory',
                      value: value.totalBytes,
                      text: formatBytes(value.totalBytes),
                      tone: 'total',
                    },
                    {
                      label: 'In use',
                      name: 'In use',
                      value: value.usedBytes,
                      text: formatBytes(value.usedBytes),
                      tone: 'parent',
                    },
                    {
                      label: <bdi>{process.name}</bdi>,
                      name: process.name,
                      value: process.bytes,
                      text: formatBytes(process.bytes),
                      tone: 'self',
                    },
                  ]}
                />
              </li>
            ))}
          </ol>
        )}
        <p className="muted folders__note">
          Each program&apos;s resident memory, all its processes together. Memory processes share is
          counted in each, so these can add up to more than is in use.
        </p>
        {value.unreadable > 0 && (
          <p className="notice folders__note" data-testid="memory-unreadable">
            {value.unreadable.toLocaleString('en-GB')}{' '}
            {value.unreadable === 1 ? 'process' : 'processes'} could not be read, so they are left
            out.
          </p>
        )}
      </Card>
    </>
  );
}
