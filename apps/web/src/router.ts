import { useSyncExternalStore } from 'react';

export type Route =
  | { name: 'host' }
  | { name: 'folders'; path: string; top: string | null }
  | { name: 'memory' }
  | { name: 'containers' }
  | { name: 'container'; id: string }
  | { name: 'websites' }
  | { name: 'site'; id: string }
  | { name: 'services' }
  | { name: 'service'; id: string }
  | { name: 'software' }
  | { name: 'settings' }
  | { name: 'login' };

export type PageName = Route['name'];

export const PATHS = {
  host: '/',
  memory: '/memory',
  containers: '/containers',
  websites: '/websites',
  services: '/services',
  software: '/software',
  settings: '/settings',
  login: '/login',
} as const;

/** The detail view of one Container (FR-20), which has its own URL. */
export function containerPath(id: string): string {
  return `/containers/${encodeURIComponent(id)}`;
}

/** The Site Stats page of one Hosted Site, by its ID. */
export function sitePath(id: string): string {
  return `/websites/${encodeURIComponent(id)}`;
}

/** One Host Service's own page, by systemd's name for it. */
export function servicePath(name: string): string {
  return `/services/${encodeURIComponent(name)}`;
}

/**
 * The Disc folders page of one folder on the Host. `top` is the folder the reader started
 * from on the Host page, which each subfolder is compared with as they go deeper.
 */
export function folderPath(path: string, top: string | null = null): string {
  const query = new URLSearchParams({ path });
  if (top !== null) query.set('top', top);
  return `/folders?${query.toString()}`;
}

/** The page for a location: a path, and for the Disc folders page its query. */
export function routeFor(location: string): Route | null {
  const [pathname = '', search = ''] = location.split('?', 2);
  const path = pathname.replace(/\/+$/, '') || '/';
  if (path === '/') return { name: 'host' };
  if (path === '/memory') return { name: 'memory' };
  if (path === '/folders') {
    const query = new URLSearchParams(search);
    const folder = query.get('path');
    if (folder === null || !folder.startsWith('/')) return null;
    const top = query.get('top');
    return { name: 'folders', path: folder, top: top?.startsWith('/') ? top : null };
  }
  if (path === '/containers') return { name: 'containers' };
  if (path === '/websites') return { name: 'websites' };
  if (path === '/services') return { name: 'services' };
  if (path === '/software') return { name: 'software' };
  if (path === '/settings') return { name: 'settings' };
  if (path === '/login') return { name: 'login' };
  const container = /^\/containers\/([^/]+)$/.exec(path);
  if (container) {
    try {
      return { name: 'container', id: decodeURIComponent(container[1]!) };
    } catch {
      return null;
    }
  }
  const service = /^\/services\/([^/]+)$/.exec(path);
  if (service) {
    try {
      return { name: 'service', id: decodeURIComponent(service[1]!) };
    } catch {
      return null;
    }
  }
  const site = /^\/websites\/([^/]+)$/.exec(path);
  if (site) {
    try {
      return { name: 'site', id: decodeURIComponent(site[1]!) };
    } catch {
      return null;
    }
  }
  return null;
}

const listeners = new Set<() => void>();
const notify = () => listeners.forEach((listener) => listener());

function subscribe(listener: () => void) {
  listeners.add(listener);
  window.addEventListener('popstate', notify);
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0) window.removeEventListener('popstate', notify);
  };
}

export function usePathname(): string {
  return useSyncExternalStore(subscribe, () => window.location.pathname);
}

/** The path and query, so a page that differs only by its query is a new page. */
export function useLocation(): string {
  return useSyncExternalStore(subscribe, () => window.location.pathname + window.location.search);
}

/** Client-side navigation between the SPA's pages, without a reload. */
export function navigate(path: string): void {
  if (path === window.location.pathname + window.location.search) return;
  window.history.pushState(null, '', path);
  window.scrollTo(0, 0);
  notify();
}
