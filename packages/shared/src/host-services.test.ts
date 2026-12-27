import { describe, expect, it } from 'vitest';
import {
  compareHostServices,
  hostServiceActionPath,
  hostServiceActionsOffered,
  isHostServiceAction,
  isHostServiceName,
} from './host-services.ts';

describe('Host Services', () => {
  it('knows a service’s name from anything else', () => {
    for (const name of ['ssh.service', 'getty@tty1.service', 'a\\x2db@c-d@e.service']) {
      expect(isHostServiceName(name), name).toBe(true);
    }
    for (const name of ['ssh', 'ssh.socket', 'getty@.service', 'a/b.service', 'a b.service', 3]) {
      expect(isHostServiceName(name), String(name)).toBe(false);
    }
  });

  it('has three actions and offers them by state', () => {
    expect(['start', 'stop', 'restart'].every(isHostServiceAction)).toBe(true);
    expect(['kill', 'enable', '', null].some(isHostServiceAction)).toBe(false);
    expect(hostServiceActionsOffered('running')).toEqual(['stop', 'restart']);
    expect(hostServiceActionsOffered('failed')).toEqual(['start']);
    expect(hostServiceActionsOffered('stopped')).toEqual(['start']);
  });

  it('sorts failed ones first, then by name', () => {
    const list = [
      { name: 'b.service', state: 'running' },
      { name: 'z.service', state: 'failed' },
      { name: 'A.service', state: 'stopped' },
    ] as const;
    expect([...list].sort(compareHostServices).map((s) => s.name)).toEqual([
      'z.service',
      'A.service',
      'b.service',
    ]);
  });

  it('sorts by the name without .service, so print comes before print-web', () => {
    const list = ['print-web.service', 'print.service'].map((name) => ({
      name,
      state: 'running' as const,
    }));
    expect(list.sort(compareHostServices).map((s) => s.name)).toEqual([
      'print.service',
      'print-web.service',
    ]);
  });

  it('escapes a name in its URL', () => {
    expect(hostServiceActionPath('a\\x2d@b.service', 'stop')).toBe(
      '/api/host-services/a%5Cx2d%40b.service/stop',
    );
  });
});
