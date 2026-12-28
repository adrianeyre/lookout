import { describe, expect, it } from 'vitest';
import { containerPath, folderPath, routeFor, servicePath, sitePath } from './router.ts';

describe('routeFor', () => {
  it('maps every page', () => {
    expect(routeFor('/')).toEqual({ name: 'host' });
    expect(routeFor('/containers/')).toEqual({ name: 'containers' });
    expect(routeFor('/login')).toEqual({ name: 'login' });
    expect(routeFor('/websites')).toEqual({ name: 'websites' });
    expect(routeFor('/services')).toEqual({ name: 'services' });
    expect(routeFor(servicePath('a\\x2db@c.service'))).toEqual({
      name: 'service',
      id: 'a\\x2db@c.service',
    });
    expect(routeFor('/services/a/b')).toBeNull();
    expect(routeFor('/services/%zz')).toBeNull();
    expect(routeFor('/software')).toEqual({ name: 'software' });
    expect(routeFor('/software/')).toEqual({ name: 'software' });
    expect(routeFor('/settings')).toEqual({ name: 'settings' });
    expect(routeFor('/containers/abc123')).toEqual({ name: 'container', id: 'abc123' });
    expect(routeFor('/nope')).toBeNull();
    expect(routeFor('/containers/a/b')).toBeNull();
    expect(routeFor('/websites/0123456789abcdef')).toEqual({
      name: 'site',
      id: '0123456789abcdef',
    });
    expect(routeFor('/websites/a/b')).toBeNull();
    expect(routeFor('/websites/%zz')).toBeNull();
  });

  it('round-trips a Site Stats path', () => {
    expect(sitePath('0123456789abcdef')).toBe('/websites/0123456789abcdef');
    expect(routeFor(sitePath('a b'))).toEqual({ name: 'site', id: 'a b' });
  });

  it('round-trips a Container path', () => {
    expect(routeFor(containerPath('my.app_1'))).toEqual({ name: 'container', id: 'my.app_1' });
  });

  it('round-trips a Disc folders path, with the top-level folder it started from', () => {
    expect(routeFor('/memory')).toEqual({ name: 'memory' });
    expect(routeFor(folderPath('/var/lib docker', '/var'))).toEqual({
      name: 'folders',
      path: '/var/lib docker',
      top: '/var',
    });
    expect(routeFor(folderPath('/srv'))).toEqual({ name: 'folders', path: '/srv', top: null });
    expect(routeFor('/folders')).toBeNull();
    expect(routeFor('/folders?path=srv')).toBeNull();
    expect(routeFor('/folders?path=%2Fsrv&top=x')).toEqual({
      name: 'folders',
      path: '/srv',
      top: null,
    });
  });
});
