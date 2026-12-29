/**
 * Renders Lookout's real pages and components with the made-up data in fixtures.ts, for
 * screenshots (PRD WEB-6). There is no server behind it: the live stream, the page-scoped
 * streams and the API are all answered here, so it cannot show a real Host or Container.
 *
 * Open /screenshots/index.html?page=host|folders|memory|containers|detail|websites|site|software|services|service|settings under Vite (`pnpm screenshots`
 * does this).
 */
import { StrictMode, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { hostServiceDetailPath } from '@lookout/shared';
import { Layout } from '../src/components/Layout.tsx';
import { EventSourceContext, LiveClient, LiveContext } from '../src/live.ts';
import { ContainerDetailPage } from '../src/pages/ContainerDetailPage.tsx';
import { ContainersPage } from '../src/pages/ContainersPage.tsx';
import { FoldersPage } from '../src/pages/FoldersPage.tsx';
import { HostPage } from '../src/pages/HostPage.tsx';
import { MemoryPage } from '../src/pages/MemoryPage.tsx';
import { ServicePage } from '../src/pages/ServicePage.tsx';
import { ServicesPage } from '../src/pages/ServicesPage.tsx';
import { SettingsPage } from '../src/pages/SettingsPage.tsx';
import { SiteStatsPage } from '../src/pages/SiteStatsPage.tsx';
import { SoftwarePage } from '../src/pages/SoftwarePage.tsx';
import { WebsitesPage } from '../src/pages/WebsitesPage.tsx';
import '../src/styles.css';
import {
  ALERTS,
  DETAIL,
  DETAIL_ID,
  FOLDERS,
  FOLDER_DETAIL,
  HOST,
  HOST_SERVICES,
  TEMP_FILES,
  HOST_SERVICE_DETAIL,
  IMAGES,
  LOGS,
  MEMORY_DETAIL,
  SETTINGS,
  SITES,
  SNAPSHOT,
  SOFTWARE,
  STATS,
  STATS_OVERVIEW,
  STATS_SITE_ID,
  VOLUMES,
  WINDOW,
  siteStats,
} from './fixtures.ts';

/** An EventSource that replays fixture events for its URL, then stays open. */
class FixtureEventSource extends EventTarget {
  readyState = 0;
  onopen: (() => void) | null = null;
  onerror: (() => void) | null = null;
  readonly url: string;

  constructor(url: string) {
    super();
    this.url = url;
    setTimeout(() => {
      this.readyState = 1;
      this.onopen?.();
      for (const [name, data] of eventsFor(url)) {
        this.dispatchEvent(new MessageEvent(name, { data: JSON.stringify(data) }));
      }
    }, 0);
  }

  close() {
    this.readyState = 2;
  }
}

function eventsFor(url: string): [string, unknown][] {
  if (url === '/api/stream') {
    return [
      ['settings', SETTINGS],
      ['window', WINDOW],
      ['host', HOST],
      ['containers', SNAPSHOT],
      ['sites', SITES],
      ['folders', FOLDERS],
    ];
  }
  if (url === '/api/containers/stats') return [['stats', STATS]];
  if (url.startsWith(`/api/containers/${DETAIL_ID}/logs`)) {
    return [
      ['reset', { tail: 500 }],
      ['lines', LOGS],
    ];
  }
  return [];
}

const createEventSource = (url: string) => new FixtureEventSource(url) as unknown as EventSource;

// The API calls the pages make, answered from fixtures; everything else is refused, so
// nothing leaves the page.
window.fetch = async (input) => {
  const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
  const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200 });
  if (url === `/api/containers/${DETAIL_ID}`) return json(DETAIL);
  if (url === '/api/alerts') return json(ALERTS);
  if (url === '/api/session') return json({ authenticated: true, passwordChangeable: true });
  if (url === '/api/stats') return json(STATS_OVERVIEW);
  if (url === '/api/volumes') return json(VOLUMES);
  if (url === '/api/images') return json(IMAGES);
  if (url === '/api/memory/detail') return json(MEMORY_DETAIL);
  if (url === '/api/software') return json(SOFTWARE);
  if (url === '/api/temp-files') return json(TEMP_FILES);
  if (url === '/api/host-services') return json(HOST_SERVICES);
  if (url === hostServiceDetailPath(HOST_SERVICE_DETAIL.service.name)) {
    return json(HOST_SERVICE_DETAIL);
  }
  if (url.startsWith('/api/folders/detail?')) {
    const folder = new URLSearchParams(url.split('?')[1]).get('path');
    if (folder === FOLDER_DETAIL.path) return json(FOLDER_DETAIL);
  }
  const stats = /^\/api\/stats\/sites\/([^?]+)\?range=(24h|7d|30d|90d)$/.exec(url);
  if (stats && stats[1] === STATS_SITE_ID) return json(siteStats(stats[2] as '24h'));
  return new Response(JSON.stringify({ error: 'Not available in the screenshot harness' }), {
    status: 404,
  });
};

type HarnessPage =
  | 'host'
  | 'folders'
  | 'memory'
  | 'containers'
  | 'detail'
  | 'websites'
  | 'site'
  | 'software'
  | 'services'
  | 'service'
  | 'settings';
const PAGES: readonly HarnessPage[] = [
  'host',
  'folders',
  'memory',
  'containers',
  'detail',
  'websites',
  'site',
  'software',
  'services',
  'service',
  'settings',
];

function Harness({ page }: { page: HarnessPage }) {
  const [client] = useState(() => {
    const live = new LiveClient({ onExpired: () => undefined, createEventSource });
    live.connect();
    return live;
  });
  return (
    <LiveContext.Provider value={client}>
      <EventSourceContext.Provider value={createEventSource}>
        <Layout page={page === 'detail' ? 'container' : page}>
          {page === 'host' && <HostPage />}
          {page === 'folders' && <FoldersPage path={FOLDER_DETAIL.path} top={FOLDER_DETAIL.path} />}
          {page === 'memory' && <MemoryPage />}
          {page === 'containers' && <ContainersPage />}
          {page === 'detail' && <ContainerDetailPage id={DETAIL_ID} />}
          {page === 'websites' && <WebsitesPage />}
          {page === 'site' && <SiteStatsPage id={STATS_SITE_ID} />}
          {page === 'software' && <SoftwarePage />}
          {page === 'services' && <ServicesPage />}
          {page === 'service' && <ServicePage name={HOST_SERVICE_DETAIL.service.name} />}
          {page === 'settings' && <SettingsPage />}
        </Layout>
      </EventSourceContext.Provider>
    </LiveContext.Provider>
  );
}

const requested = new URLSearchParams(window.location.search).get('page');
const page: HarnessPage = PAGES.find((name) => name === requested) ?? 'host';

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <Harness page={page} />
  </StrictMode>,
);
