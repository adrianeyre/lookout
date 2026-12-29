import { useState } from 'react';
import {
  FOLDER_SCAN_PATH,
  PRIVATE_FOLDERS,
  type DockerDiskPart,
  type FolderScan,
  type StatsOverview,
} from '@lookout/shared';
import { postJson } from '../api.ts';
import { scanStatusText } from '../folders.ts';
import { useNow } from '../hooks.ts';
import {
  thresholdLevel,
  type CpuMetrics,
  type DiskFilesystem,
  type DiskIo,
  type HostOverview,
  type LiveWindowSnapshot,
  type MemoryMetrics,
  type NetworkInterface,
} from '@lookout/shared';
import { Card, LevelBadge, Meter, Stat } from '../components/Card.tsx';
import { Sparkline } from '../components/Sparkline.tsx';
import {
  HighlightProvider,
  highlightProps,
  useHighlighter,
  type Highlighter,
} from '../components/highlight.tsx';
import { formatBytes, formatDuration, formatLoad, formatPercent, formatRate } from '../format.ts';
import { useLiveEvent, useThresholds } from '../live.ts';
import { PageGrid } from '../grid/PageGrid.tsx';
import { BarChart } from '../components/Chart.tsx';
import { useStatsOverview } from '../stats.ts';
import { Link } from '../components/Link.tsx';
import { PIE_SLICES, PieChart } from '../components/SizeCharts.tsx';
import { PATHS, folderPath } from '../router.ts';
import { TempFilesCard } from '../components/TempFiles.tsx';
import { MeasureNow } from './SiteStatsPage.tsx';

function windowLabel(window: LiveWindowSnapshot | undefined): string {
  const minutes = window ? Math.round((window.capacity * window.sampleIntervalMs) / 60_000) : 0;
  return minutes > 0 ? `last ${minutes} minutes` : 'recent samples';
}

export function OverviewCard({ overview }: { overview: HostOverview }) {
  return (
    <Card title="Overview" testId="overview-card">
      <dl className="stats">
        <Stat label="Hostname" value={overview.hostname} testId="hostname" />
        <Stat label="OS" value={overview.os} />
        <Stat label="Kernel" value={overview.kernel} />
        <Stat label="Uptime" value={formatDuration(overview.uptimeSeconds)} testId="uptime" />
      </dl>
    </Card>
  );
}

export function CpuCard({ cpu, window }: { cpu: CpuMetrics; window?: LiveWindowSnapshot }) {
  const thresholds = useThresholds();
  const level = thresholdLevel(cpu.usagePercent, thresholds);
  const highlighter = useHighlighter();
  return (
    <HighlightProvider highlighter={highlighter}>
      <Card title="CPU" testId="cpu-card">
        <p className="headline hl" {...highlightProps(highlighter, 'CPU')}>
          <span className={`headline__value tone--${level}`} data-testid="cpu-percent">
            {formatPercent(cpu.usagePercent)}
          </span>
          <span className="headline__label">in use</span>
          <LevelBadge level={level} testId="cpu-level" />
        </p>
        <Meter percent={cpu.usagePercent} label="CPU usage" level={level} />
        {window && (
          <Sparkline
            series={[
              { name: 'CPU', values: window.points.map((p) => p.cpuPercent), tone: 'primary' },
            ]}
            capacity={window.capacity}
            max={100}
            label={`CPU usage, ${windowLabel(window)}`}
            testId="cpu-sparkline"
          />
        )}
        <dl className="stats stats--inline" aria-label="Load average">
          <Stat label="Load 1m" value={formatLoad(cpu.load.one)} testId="load-1" />
          <Stat label="5m" value={formatLoad(cpu.load.five)} />
          <Stat label="15m" value={formatLoad(cpu.load.fifteen)} />
        </dl>
        <ul className="cores" aria-label="Per-core usage">
          {cpu.perCore.map((usage, index) => {
            const coreLevel = thresholdLevel(usage, thresholds);
            return (
              <li key={index} className="cores__item">
                <span className="cores__name">Core {index}</span>
                <Meter percent={usage} label={`Core ${index} usage`} level={coreLevel} />
                <span className={`cores__value tone--${coreLevel}`}>{formatPercent(usage)}</span>
              </li>
            );
          })}
        </ul>
      </Card>
    </HighlightProvider>
  );
}

export function MemoryCard({
  memory,
  window,
}: {
  memory: MemoryMetrics;
  window?: LiveWindowSnapshot;
}) {
  const thresholds = useThresholds();
  const level = thresholdLevel(memory.usagePercent, thresholds);
  const swapLevel = thresholdLevel(memory.swap?.usagePercent ?? null, thresholds);
  const highlighter = useHighlighter();
  return (
    <HighlightProvider highlighter={highlighter}>
      <Card
        title="Memory"
        testId="memory-card"
        actions={
          <Link
            href={PATHS.memory}
            className="button button--quiet button--small"
            testId="memory-what"
          >
            What is using it
          </Link>
        }
      >
        <p className="headline hl" {...highlightProps(highlighter, 'Memory')}>
          <span className={`headline__value tone--${level}`} data-testid="memory-percent">
            {formatPercent(memory.usagePercent)}
          </span>
          <span className="headline__label">in use</span>
          <LevelBadge level={level} testId="memory-level" />
        </p>
        <Meter percent={memory.usagePercent} label="Memory usage" level={level} />
        {window && (
          <Sparkline
            series={[
              {
                name: 'Memory',
                values: window.points.map((p) => p.memoryPercent),
                tone: 'primary',
              },
            ]}
            capacity={window.capacity}
            max={100}
            label={`Memory usage, ${windowLabel(window)}`}
            testId="memory-sparkline"
          />
        )}
        <dl className="stats stats--inline">
          <Stat label="Used" value={formatBytes(memory.usedBytes)} />
          <Stat label="Available" value={formatBytes(memory.availableBytes)} />
          <Stat label="Total" value={formatBytes(memory.totalBytes)} />
        </dl>
        <h3 className="card__subtitle">
          Swap {memory.swap && <LevelBadge level={swapLevel} testId="swap-level" />}
        </h3>
        {memory.swap ? (
          <>
            <Meter percent={memory.swap.usagePercent} label="Swap usage" level={swapLevel} />
            <dl className="stats stats--inline">
              <Stat
                label="Used"
                value={`${formatBytes(memory.swap.usedBytes)} (${formatPercent(memory.swap.usagePercent)})`}
                testId="swap-used"
              />
              <Stat label="Total" value={formatBytes(memory.swap.totalBytes)} />
            </dl>
          </>
        ) : (
          <p className="muted" data-testid="no-swap">
            No swap
          </p>
        )}
      </Card>
    </HighlightProvider>
  );
}

export function DiskCard({ disks }: { disks: DiskFilesystem[] }) {
  const thresholds = useThresholds();
  return (
    <Card title="Disc space" testId="disk-card">
      {disks.length === 0 ? (
        <p className="muted">No filesystems found.</p>
      ) : (
        <ul className="disks">
          {disks.map((disk) => {
            const level = thresholdLevel(disk.usagePercent, thresholds);
            return (
              <li key={disk.mountPoint} className="disks__item" data-testid="disk">
                <div className="disks__head">
                  <span className="disks__mount" data-testid="disk-mount">
                    <Link
                      href={folderPath(disk.mountPoint, disk.mountPoint)}
                      testId="disk-folders-link"
                    >
                      <bdi>{disk.mountPoint}</bdi>
                    </Link>
                  </span>
                  <span className="disks__percent">
                    <LevelBadge level={level} testId="disk-level" />
                    <span className={`tone--${level}`} data-testid="disk-percent">
                      {formatPercent(disk.usagePercent)}
                    </span>
                  </span>
                </div>
                <Meter
                  percent={disk.usagePercent}
                  label={`${disk.mountPoint} usage`}
                  level={level}
                />
                <div className="disks__detail muted">
                  <span>
                    {disk.device} · {disk.fsType}
                  </span>
                  <span>
                    {formatBytes(disk.usedBytes)} used · {formatBytes(disk.freeBytes)} free ·{' '}
                    {formatBytes(disk.totalBytes)}
                  </span>
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </Card>
  );
}

const total = (values: (number | null)[]) =>
  values.every((v) => v === null) ? null : values.reduce<number>((a, b) => a + (b ?? 0), 0);

/** A two-series throughput chart with its legend. */
function ThroughputLegend({
  first,
  second,
  highlighter,
}: {
  first: string;
  second: string;
  highlighter: Highlighter;
}) {
  return (
    <p className="legend muted">
      <span
        className="legend__item legend__item--primary hl"
        data-testid="legend-item"
        {...highlightProps(highlighter, first)}
      >
        {first}
      </span>
      <span
        className="legend__item legend__item--secondary hl"
        data-testid="legend-item"
        {...highlightProps(highlighter, second)}
      >
        {second}
      </span>
    </p>
  );
}

export function DiskIoCard({ diskIo, window }: { diskIo: DiskIo[]; window?: LiveWindowSnapshot }) {
  const highlighter = useHighlighter();
  return (
    <HighlightProvider highlighter={highlighter}>
      <Card title="Disc I/O" testId="disk-io-card">
        <dl className="stats stats--inline stats--headline">
          <Stat
            label="Read"
            value={formatRate(total(diskIo.map((d) => d.readBytesPerSecond)))}
            testId="disk-read"
            linked={highlightProps(highlighter, 'Read')}
          />
          <Stat
            label="Write"
            value={formatRate(total(diskIo.map((d) => d.writeBytesPerSecond)))}
            testId="disk-write"
            linked={highlightProps(highlighter, 'Write')}
          />
        </dl>
        {window && (
          <>
            <Sparkline
              series={[
                {
                  name: 'Read',
                  values: window.points.map((p) => p.diskReadBytesPerSecond),
                  tone: 'primary',
                },
                {
                  name: 'Write',
                  values: window.points.map((p) => p.diskWriteBytesPerSecond),
                  tone: 'secondary',
                },
              ]}
              capacity={window.capacity}
              label={`Disc read and write throughput, ${windowLabel(window)}`}
              testId="disk-io-sparkline"
            />
            <ThroughputLegend first="Read" second="Write" highlighter={highlighter} />
          </>
        )}
        {diskIo.length === 0 ? (
          <p className="muted">No physical discs found.</p>
        ) : (
          <table className="rates">
            <thead>
              <tr>
                <th scope="col">Device</th>
                <th scope="col">Read</th>
                <th scope="col">Write</th>
              </tr>
            </thead>
            <tbody>
              {diskIo.map((disk) => (
                <tr key={disk.device} data-testid="disk-io-row">
                  <th scope="row">{disk.device}</th>
                  <td>{formatRate(disk.readBytesPerSecond)}</td>
                  <td>{formatRate(disk.writeBytesPerSecond)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </Card>
    </HighlightProvider>
  );
}

/**
 * Busiest first: by receive rate, then transmit rate, highest at the top, then by name. An
 * interface with no rate yet (the first sample) goes last.
 */
export function byTraffic(interfaces: readonly NetworkInterface[]): NetworkInterface[] {
  const rate = (value: number | null) => value ?? -1;
  return [...interfaces].sort(
    (a, b) =>
      rate(b.rxBytesPerSecond) - rate(a.rxBytesPerSecond) ||
      rate(b.txBytesPerSecond) - rate(a.txBytesPerSecond) ||
      a.name.localeCompare(b.name),
  );
}

export function NetworkCard({
  network,
  window,
}: {
  network: NetworkInterface[];
  window?: LiveWindowSnapshot;
}) {
  const [showVirtual, setShowVirtual] = useState(false);
  const shown = byTraffic(showVirtual ? network : network.filter((nic) => !nic.virtual));
  const real = network.filter((nic) => !nic.virtual);
  const hidden = network.length - real.length;
  const highlighter = useHighlighter();
  return (
    <HighlightProvider highlighter={highlighter}>
      <Card
        title="Network"
        testId="network-card"
        actions={
          <label className="toggle">
            <input
              type="checkbox"
              checked={showVirtual}
              onChange={(event) => setShowVirtual(event.target.checked)}
            />
            Show loopback and veth{hidden > 0 ? ` (${hidden})` : ''}
          </label>
        }
        lead={
          <dl className="stats stats--inline stats--headline">
            <Stat
              label="Receive"
              value={formatRate(total(real.map((n) => n.rxBytesPerSecond)))}
              testId="net-rx"
              linked={highlightProps(highlighter, 'Receive')}
            />
            <Stat
              label="Transmit"
              value={formatRate(total(real.map((n) => n.txBytesPerSecond)))}
              testId="net-tx"
              linked={highlightProps(highlighter, 'Transmit')}
            />
          </dl>
        }
      >
        {window && (
          <>
            <Sparkline
              series={[
                {
                  name: 'Receive',
                  values: window.points.map((p) => p.networkRxBytesPerSecond),
                  tone: 'primary',
                },
                {
                  name: 'Transmit',
                  values: window.points.map((p) => p.networkTxBytesPerSecond),
                  tone: 'secondary',
                },
              ]}
              capacity={window.capacity}
              label={`Network receive and transmit throughput, ${windowLabel(window)}`}
              testId="network-sparkline"
            />
            <ThroughputLegend first="Receive" second="Transmit" highlighter={highlighter} />
          </>
        )}
        {shown.length === 0 ? (
          <p className="muted">No network interfaces found.</p>
        ) : (
          <table className="rates">
            <thead>
              <tr>
                <th scope="col">Interface</th>
                <th scope="col">Receive</th>
                <th scope="col">Transmit</th>
              </tr>
            </thead>
            <tbody>
              {shown.map((nic) => (
                <tr key={nic.name} data-testid="network-row">
                  <th scope="row" data-testid="network-name">
                    {nic.name}
                  </th>
                  <td>{formatRate(nic.rxBytesPerSecond)}</td>
                  <td>{formatRate(nic.txBytesPerSecond)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </Card>
    </HighlightProvider>
  );
}

/** The Host's largest folders, by the disc space each uses, with when they were scanned. */
export function FoldersCard({ scan, now }: { scan: FolderScan | undefined; now: number }) {
  const highlighter = useHighlighter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const scanning = scan?.state === 'scanning';
  const scanNow = async () => {
    setBusy(true);
    setError(null);
    // The Widget updates from the live stream as the scan runs and ends.
    const result = await postJson<FolderScan>(FOLDER_SCAN_PATH);
    setBusy(false);
    if (!result.ok && result.status !== 409) setError(result.message);
  };
  const action = (
    <button
      type="button"
      className="button button--quiet button--small"
      onClick={() => void scanNow()}
      disabled={busy || scanning || !scan}
      data-testid="folders-scan-now"
    >
      {scanning ? 'Scanning…' : 'Scan now'}
    </button>
  );
  return (
    <Card
      title="Largest folders"
      testId="folders-card"
      actions={action}
      lead={
        !scan ? (
          <p className="muted folders__status" role="status">
            Loading…
          </p>
        ) : (
          <p className="muted folders__status" role="status" data-testid="folders-status">
            {scanStatusText(scan, now)}
          </p>
        )
      }
    >
      {scan && (
        <>
          {error && (
            <p className="error" role="alert" data-testid="folders-error">
              {error}
            </p>
          )}
          {scan.folders.length === 0 ? (
            scan.state === 'done' && <p className="muted">No folders found.</p>
          ) : (
            <div className="folders__body">
              <PieChart
                slices={pieSlices(scan.folders)}
                label={`Share of the ${scan.folders.length} largest folders: ${scan.folders
                  .map((f) => `${f.path} ${formatBytes(f.bytes)}`)
                  .join(', ')}`}
                testId="folders-pie"
                highlighter={highlighter}
              />
              <ol className="disks folders">
                {scan.folders.map((folder, index) => (
                  <li
                    key={folder.path}
                    className="disks__item hl"
                    data-testid="folder"
                    {...highlightProps(highlighter, sliceKey(scan.folders, index))}
                  >
                    <div className="disks__head">
                      <span className="disks__mount">
                        <span
                          className={`swatch pie__slice--${sliceClass(index, scan.folders.length)}`}
                          aria-hidden="true"
                        />
                        <Link href={folderPath(folder.path, folder.path)} testId="folder-link">
                          <span data-testid="folder-path">
                            <bdi>{folder.path}</bdi>
                          </span>
                        </Link>
                      </span>
                      <span className="disks__percent">
                        <span data-testid="folder-size">{formatBytes(folder.bytes)}</span>
                      </span>
                    </div>
                    <Meter
                      percent={folder.percentOfDisk}
                      label={`${folder.path} uses ${formatPercent(folder.percentOfDisk)} of ${folder.mountPoint}`}
                    />
                    <div className="disks__detail muted">
                      <span>
                        {formatPercent(folder.percentOfDisk)} of <bdi>{folder.mountPoint}</bdi>
                      </span>
                      <span>{formatBytes(folder.diskBytes)} disc</span>
                    </div>
                  </li>
                ))}
              </ol>
            </div>
          )}
          {scan.partial && (
            <p className="notice folders__note" data-testid="folders-partial">
              The scan stopped early at its limits, so these sizes may be short.
            </p>
          )}
          {scan.unreadable > 0 && (
            <p className="notice folders__note" data-testid="folders-unreadable">
              {scan.unreadable.toLocaleString('en-GB')}{' '}
              {scan.unreadable === 1 ? 'folder' : 'folders'} could not be read, so these sizes leave
              them out.
            </p>
          )}
          <p className="muted folders__note" data-testid="folders-private">
            Home folders ({PRIVATE_FOLDERS.join(' and ')}) are never scanned.
          </p>
        </>
      )}
    </Card>
  );
}

/** The key linking a folder in the list to its pie slice: its path, or "other". */
export function sliceKey(folders: readonly { path: string }[], index: number): string {
  return sliceClass(index, folders.length) === 'other' ? 'other' : folders[index]!.path;
}

/** Which pie slice a folder is: its place, or "other" past the slices a pie can show. */
export function sliceClass(index: number, count: number): string {
  return count > PIE_SLICES && index >= PIE_SLICES - 1 ? 'other' : String(index + 1);
}

/** The Largest folders pie: the largest each a slice, the rest one "other" slice. */
export function pieSlices(folders: readonly FolderScan['folders'][number][]) {
  if (folders.length <= PIE_SLICES) {
    return folders.map((f) => ({ key: f.path, value: f.bytes }));
  }
  const shown = folders.slice(0, PIE_SLICES - 1).map((f) => ({ key: f.path, value: f.bytes }));
  const rest = folders.slice(PIE_SLICES - 1).reduce((sum, f) => sum + f.bytes, 0);
  return [...shown, { key: 'other', value: rest, other: true }];
}

const DOCKER_PARTS = [
  { key: 'images', name: 'Images', point: 'imagesBytes', tone: 'primary' },
  { key: 'containers', name: 'Containers', point: 'containersBytes', tone: 'tertiary' },
  { key: 'volumes', name: 'Volumes', point: 'volumesBytes', tone: 'secondary' },
  { key: 'buildCache', name: 'Build cache', point: 'buildCacheBytes', tone: 'muted' },
] as const;

/**
 * Docker's disk usage, server-wide, like `docker system df` (#11): measured daily and kept 90
 * days. Read-only: it says what pruning could free, and never prunes.
 */
export function DockerDiskCard({
  overview,
  error,
  now,
  onMeasured,
}: {
  overview: StatsOverview | undefined;
  error: string | null;
  now: number;
  onMeasured: () => void;
}) {
  const highlighter = useHighlighter();
  let body;
  if (!overview) {
    body = error ? (
      <p className="error" role="alert" data-testid="docker-disk-error">
        {error}
      </p>
    ) : (
      <p className="muted" role="status">
        Loading…
      </p>
    );
  } else if (!overview.available) {
    body = (
      <p className="error" role="alert" data-testid="docker-disk-error">
        {overview.error ?? 'Site Stats are unavailable.'}
      </p>
    );
  } else if (!overview.docker.latest) {
    body = (
      <p className="muted" data-testid="docker-disk-empty">
        Not measured yet. Docker&apos;s disk usage is measured daily at 03:00.
      </p>
    );
  } else {
    const latest = overview.docker.latest;
    const points = overview.docker.points;
    const total = DOCKER_PARTS.reduce((sum, part) => sum + latest[part.key].bytes, 0);
    const reclaimable = DOCKER_PARTS.reduce(
      (sum, part) => sum + latest[part.key].reclaimableBytes,
      0,
    );
    const row = (name: string, part: DockerDiskPart, key: string) => (
      <tr
        key={key}
        data-testid="docker-disk-row"
        data-part={key}
        className="hl"
        {...highlightProps(highlighter, name)}
      >
        <th scope="row">{name}</th>
        <td>{part.count.toLocaleString('en-GB')}</td>
        <td>{formatBytes(part.bytes)}</td>
        <td>{formatBytes(part.reclaimableBytes)}</td>
      </tr>
    );
    body = (
      <>
        <p className="headline">
          <span className="headline__value" data-testid="docker-disk-total">
            {formatBytes(total)}
          </span>
          <span className="headline__label">used, {formatBytes(reclaimable)} reclaimable</span>
        </p>
        <table className="rates">
          <thead>
            <tr>
              <th scope="col">Type</th>
              <th scope="col">Count</th>
              <th scope="col">Size</th>
              <th scope="col">Reclaimable</th>
            </tr>
          </thead>
          <tbody>{DOCKER_PARTS.map((part) => row(part.name, latest[part.key], part.key))}</tbody>
        </table>
        {points.length > 0 && (
          <BarChart
            stacked
            series={DOCKER_PARTS.map((part) => ({
              name: part.name,
              values: points.map((p) => p[part.point]),
              tone: part.tone,
            }))}
            starts={points.map((p) => p.start)}
            bucket="day"
            label="Docker disc usage per day, last 90 days"
            format={formatBytes}
            summary="average"
            testId="docker-disk-chart"
          />
        )}
        <p className="muted folders__note">
          Reclaimable is what <code>docker system prune</code> could free. Lookout only measures; it
          never prunes.
        </p>
      </>
    );
  }
  return (
    <Card title="Docker disc" testId="docker-disk-card">
      <HighlightProvider highlighter={highlighter}>{body}</HighlightProvider>
      {overview?.available && (
        <MeasureNow
          state={overview.measure.state}
          lastMeasuredAt={overview.measure.lastMeasuredAt}
          error={overview.measure.error}
          now={now}
          onMeasured={onMeasured}
        />
      )}
    </Card>
  );
}

export function HostPage() {
  const sample = useLiveEvent('host');
  const window = useLiveEvent('window');
  const folders = useLiveEvent('folders');
  const stats = useStatsOverview();
  const now = useNow(30_000);
  if (!sample) {
    return (
      <p className="muted" role="status">
        Waiting for the first sample…
      </p>
    );
  }
  const live = window ? { window } : {};
  return (
    <PageGrid
      page="host"
      title="Host"
      titleHidden
      widgets={{
        'host.overview': <OverviewCard overview={sample.overview} />,
        'host.cpu': <CpuCard cpu={sample.cpu} {...live} />,
        'host.memory': <MemoryCard memory={sample.memory} {...live} />,
        'host.disks': <DiskCard disks={sample.disks} />,
        'host.diskIo': <DiskIoCard diskIo={sample.diskIo} {...live} />,
        'host.network': <NetworkCard network={sample.network} {...live} />,
        'host.folders': <FoldersCard scan={folders} now={now} />,
        'host.temp': <TempFilesCard now={now} />,
        'host.docker': (
          <DockerDiskCard
            overview={stats.value}
            error={stats.error}
            now={now}
            onMeasured={stats.refresh}
          />
        ),
      }}
    />
  );
}
