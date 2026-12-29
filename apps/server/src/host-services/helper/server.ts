/** The helper's Unix socket: one JSON line in, one out, within strict limits. */
import { chmod, lstat, unlink } from 'node:fs/promises';
import { createServer, type Server, type Socket } from 'node:net';
import type { HostServicesHelper, Log } from './helper.ts';
import { MAX_REQUEST_BYTES, parseRequest, type HelperError } from './protocol.ts';

/** A request must arrive whole within this. */
const REQUEST_TIMEOUT_MS = 5000;
const MAX_CONNECTIONS = 16;

const BAD_REQUEST: HelperError = {
  ok: false,
  code: 'bad-request',
  error: 'The helper did not understand the request.',
};

export interface ServerOptions {
  requestTimeoutMs?: number;
}

export function createHelperServer(
  helper: Pick<HostServicesHelper, 'list' | 'act'>,
  log: Log,
  options: ServerOptions = {},
): Server {
  return createLineServer(
    parseRequest,
    (request) =>
      request.op === 'list' ? helper.list(request.known) : helper.act(request.action, request.name),
    log,
    options,
  );
}

/**
 * A helper's server (this one's and the temp files helper's): `answer` gets only what `parse`
 * accepted; anything else is refused.
 */
export function createLineServer<Request>(
  parse: (line: string) => Request | null,
  answer: (request: Request) => Promise<object>,
  log: Log,
  options: ServerOptions = {},
): Server {
  const server = createServer((socket) => {
    receive(socket, options.requestTimeoutMs ?? REQUEST_TIMEOUT_MS, async (line) => {
      const request = line === null ? null : parse(line);
      if (request === null) {
        log.warn({}, 'Refused a request that was malformed, too large or too slow');
        return BAD_REQUEST;
      }
      return answer(request);
    });
  });
  server.maxConnections = MAX_CONNECTIONS;
  return server;
}

/** Reads one line, null if it is too long or does not come in time, and writes the answer. */
function receive(
  socket: Socket,
  timeoutMs: number,
  answer: (line: string | null) => Promise<object>,
) {
  const chunks: Buffer[] = [];
  let size = 0;
  let answered = false;
  const finish = (line: string | null) => {
    if (answered) return;
    answered = true;
    clearTimeout(timer);
    socket.off('data', onData);
    // Anything more is read and dropped, so that the answer still gets through.
    socket.resume();
    void answer(line).then((response) => {
      socket.end(`${JSON.stringify(response)}\n`);
      // An answer nobody reads does not hold a connection for ever.
      setTimeout(() => socket.destroy(), timeoutMs).unref();
    });
  };
  const onData = (chunk: Buffer) => {
    const end = chunk.indexOf(0x0a);
    size += end === -1 ? chunk.length : end;
    if (size > MAX_REQUEST_BYTES) return finish(null);
    chunks.push(end === -1 ? chunk : chunk.subarray(0, end));
    if (end !== -1) finish(Buffer.concat(chunks).toString('utf8'));
  };
  const timer = setTimeout(() => finish(null), timeoutMs);
  socket.on('data', onData);
  // Gone before asking: there is no one to answer.
  socket.on('end', () => {
    if (!answered) socket.destroy();
  });
  socket.on('error', () => socket.destroy());
  socket.on('close', () => clearTimeout(timer));
}

/** Listens on `path`, which only its owner and group (Lookout's) may then open. */
export async function listen(server: Server, path: string): Promise<void> {
  // The socket a previous run left behind; anything else there is not the helper's to remove.
  const existing = await lstat(path).catch(() => null);
  if (existing?.isSocket()) await unlink(path);
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(path, () => {
      server.off('error', reject);
      resolve();
    });
  });
  await chmod(path, 0o660);
}
