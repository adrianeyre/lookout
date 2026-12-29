/**
 * The temp files helper's entry point (ADR-0020), run by compose.temp-files.yaml from the same
 * Image as Lookout in a Container of its own. `--check` is its health check.
 */
import { createConnection } from 'node:net';
import type { Log } from './host-services/helper/helper.ts';
import { createLineServer, listen } from './host-services/helper/server.ts';
import { TempFilesHelper } from './temp-files/helper/helper.ts';
import { parseTempRequest } from './temp-files/helper/protocol.ts';

const DEFAULT_SOCKET = '/run/lookout-temp-files/helper.sock';
/** Where compose.temp-files.yaml mounts the Host's /tmp and /var/tmp, and nothing else. */
const HOST_TEMP = '/host-temp';

const socketPath = process.env.LOOKOUT_TEMP_FILES_SOCKET?.trim() || DEFAULT_SOCKET;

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
  const helper = new TempFilesHelper({ mountedAt: (folder) => `${HOST_TEMP}${folder}`, log });
  const server = createLineServer(
    parseTempRequest,
    (request) =>
      request.op === 'report'
        ? helper.report(request.keep)
        : helper.purge(request.olderThanDays, request.keep),
    log,
  );
  try {
    await listen(server, socketPath);
  } catch (error) {
    console.error(`The temp files helper cannot listen on ${socketPath}: ${String(error)}`);
    process.exit(1);
  }
  log.info({ socket: socketPath }, 'Temp files helper listening');
  for (const signal of ['SIGINT', 'SIGTERM'] as const) {
    process.once(signal, () => process.exit(0));
  }
}
