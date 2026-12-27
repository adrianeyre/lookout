/**
 * The Host Services helper's entry point (ADR-0019), run by compose.host-services.yaml from the
 * same Image as Lookout in a Container of its own. `--check` is its health check.
 */
import { createConnection } from 'node:net';
import { HostServicesHelper, type Log } from './host-services/helper/helper.ts';
import { ProtectedServices, parseProtectedServices } from './host-services/helper/protection.ts';
import { createHelperServer, listen } from './host-services/helper/server.ts';

const DEFAULT_SOCKET = '/run/lookout-host-services/helper.sock';
const SYSTEM_BUS = '/run/dbus/system_bus_socket';

const socketPath = process.env.LOOKOUT_HOST_SERVICES_SOCKET?.trim() || DEFAULT_SOCKET;

const write = (level: number, fields: object, msg: string) =>
  console.log(JSON.stringify({ level, time: Date.now(), ...fields, msg }));
const log: Log = {
  info: (fields, message) => write(30, fields, message),
  warn: (fields, message) => write(40, fields, message),
};

if (process.argv.includes('--check')) {
  const probe = createConnection(socketPath);
  probe.setTimeout(3000, () => process.exit(1));
  probe.once('connect', () => process.exit(0));
  probe.once('error', () => process.exit(1));
} else {
  let added: string[];
  try {
    added = parseProtectedServices(process.env.LOOKOUT_PROTECTED_SERVICES ?? '');
  } catch (error) {
    console.error(`The Host Services helper cannot start. ${(error as Error).message}`);
    process.exit(1);
  }
  const helper = new HostServicesHelper({
    busPath: SYSTEM_BUS,
    protectedServices: new ProtectedServices(added),
    log,
  });
  const server = createHelperServer(helper, log);
  try {
    await listen(server, socketPath);
  } catch (error) {
    console.error(`The Host Services helper cannot listen on ${socketPath}: ${String(error)}`);
    process.exit(1);
  }
  log.info({ socket: socketPath, protected: added }, 'Host Services helper listening');
  for (const signal of ['SIGINT', 'SIGTERM'] as const) {
    process.once(signal, () => {
      log.info({ signal }, 'Shutting down');
      process.exit(0);
    });
  }
}
