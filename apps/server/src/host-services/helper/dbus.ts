/** A small D-Bus client over a Unix socket: method calls, and the signals it asked for. */
import { createConnection, type Socket } from 'node:net';
import {
  MAX_MESSAGE_BYTES,
  MESSAGE_CALL,
  MESSAGE_ERROR,
  MESSAGE_REPLY,
  MESSAGE_SIGNAL,
  decodeMessage,
  encodeMessage,
  type Message,
} from './wire.ts';

export const DBUS_NAME = 'org.freedesktop.DBus';
/** dbus-daemon allows 128 unanswered calls on a connection; stay well inside it. */
const MAX_PENDING = 32;

/** An error the other end answered with. Its text is for the log, never for the page. */
export class DBusError extends Error {
  override name = 'DBusError';
  readonly errorName: string;
  constructor(errorName: string, text: string) {
    super(`${errorName}: ${text}`);
    this.errorName = errorName;
  }
}

export interface Call {
  destination: string;
  path: string;
  interface: string;
  member: string;
  signature?: string;
  body?: unknown[];
}

interface Pending {
  resolve: (body: unknown[]) => void;
  reject: (error: Error) => void;
  timer: NodeJS.Timeout;
}

export class DBusConnection {
  readonly #socket: Socket;
  readonly #callTimeoutMs: number;
  readonly #pending = new Map<number, Pending>();
  readonly #waiting: (() => void)[] = [];
  readonly #signals = new Set<(message: Message) => void>();
  readonly #closed = new Set<(error: Error) => void>();
  #data: Buffer = Buffer.alloc(0);
  #serial = 0;
  #active = 0;
  #failure: Error | null = null;

  private constructor(socket: Socket, callTimeoutMs: number) {
    this.#socket = socket;
    this.#callTimeoutMs = callTimeoutMs;
  }

  /** Connects, authenticates as this process's user, and says Hello. */
  static async open(path: string, callTimeoutMs = 10_000): Promise<DBusConnection> {
    const socket = createConnection(path);
    try {
      const rest = await authenticate(socket, callTimeoutMs);
      const connection = new DBusConnection(socket, callTimeoutMs);
      connection.#listen(rest);
      await connection.call({
        destination: DBUS_NAME,
        path: '/org/freedesktop/DBus',
        interface: DBUS_NAME,
        member: 'Hello',
      });
      return connection;
    } catch (error) {
      socket.destroy();
      throw error;
    }
  }

  /** Calls a method and resolves with what it returned. */
  async call(call: Call): Promise<unknown[]> {
    if (this.#active >= MAX_PENDING) {
      await new Promise<void>((resolve) => this.#waiting.push(resolve));
    }
    this.#active += 1;
    try {
      if (this.#failure) throw this.#failure;
      const serial = (this.#serial += 1);
      return await new Promise<unknown[]>((resolve, reject) => {
        const timer = setTimeout(() => {
          this.#pending.delete(serial);
          reject(new Error(`D-Bus call ${call.member} timed out`));
        }, this.#callTimeoutMs);
        this.#pending.set(serial, { resolve, reject, timer });
        this.#socket.write(
          encodeMessage({ type: MESSAGE_CALL, serial, ...call, body: call.body ?? [] }),
        );
      });
    } finally {
      this.#active -= 1;
      this.#waiting.shift()?.();
    }
  }

  onSignal(listener: (message: Message) => void): () => void {
    this.#signals.add(listener);
    return () => this.#signals.delete(listener);
  }

  /** Called if the connection ends before `close` is. */
  onFailure(listener: (error: Error) => void): () => void {
    this.#closed.add(listener);
    return () => this.#closed.delete(listener);
  }

  close(): void {
    this.#closed.clear();
    this.#fail(new Error('D-Bus connection closed'));
  }

  #listen(rest: Buffer) {
    this.#socket.on('data', (chunk: Buffer) => this.#receive(chunk));
    this.#socket.on('error', (error) => this.#fail(error));
    this.#socket.on('close', () => this.#fail(new Error('D-Bus connection lost')));
    if (rest.length > 0) this.#receive(rest);
  }

  #receive(chunk: Buffer) {
    this.#data = this.#data.length === 0 ? chunk : Buffer.concat([this.#data, chunk]);
    try {
      for (;;) {
        const decoded = decodeMessage(this.#data);
        if (!decoded) break;
        this.#data = this.#data.subarray(decoded.bytes);
        this.#dispatch(decoded.message);
      }
      if (this.#data.length > MAX_MESSAGE_BYTES) throw new Error('D-Bus message is too large');
    } catch (error) {
      this.#fail(error as Error);
    }
  }

  #dispatch(message: Message) {
    if (message.type === MESSAGE_SIGNAL) {
      for (const listener of [...this.#signals]) listener(message);
      return;
    }
    if (message.type !== MESSAGE_REPLY && message.type !== MESSAGE_ERROR) return;
    const pending = this.#pending.get(message.replySerial ?? 0);
    if (!pending) return;
    this.#pending.delete(message.replySerial!);
    clearTimeout(pending.timer);
    if (message.type === MESSAGE_REPLY) pending.resolve(message.body);
    else {
      const text = typeof message.body[0] === 'string' ? message.body[0] : '';
      pending.reject(new DBusError(message.errorName ?? 'unknown', text));
    }
  }

  #fail(error: Error) {
    if (this.#failure) return;
    this.#failure = error;
    this.#socket.destroy();
    for (const { reject, timer } of this.#pending.values()) {
      clearTimeout(timer);
      reject(error);
    }
    this.#pending.clear();
    for (const listener of [...this.#closed]) listener(error);
  }
}

/**
 * The SASL handshake: EXTERNAL, which is the user the kernel says this process is. Resolves
 * with any bytes that arrived after it.
 */
function authenticate(socket: Socket, timeoutMs: number): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    let data = Buffer.alloc(0);
    const finish = (error: Error | null, rest?: Buffer) => {
      clearTimeout(timer);
      socket.off('data', onData);
      socket.off('error', onError);
      socket.off('close', onClose);
      if (error) reject(error);
      else resolve(rest!);
    };
    const onError = (error: Error) => finish(error);
    const onClose = () => finish(new Error('D-Bus closed the connection while signing in'));
    const onData = (chunk: Buffer) => {
      data = Buffer.concat([data, chunk]);
      const end = data.indexOf('\r\n');
      if (end === -1) {
        if (data.length > 4096) finish(new Error('D-Bus sign-in answer is too long'));
        return;
      }
      const line = data.toString('latin1', 0, end);
      if (!line.startsWith('OK ')) {
        finish(new Error(`D-Bus refused the sign-in: ${line.slice(0, 200)}`));
        return;
      }
      socket.write('BEGIN\r\n');
      finish(null, data.subarray(end + 2));
    };
    const timer = setTimeout(() => finish(new Error('D-Bus sign-in timed out')), timeoutMs);
    socket.on('data', onData);
    socket.once('error', onError);
    socket.once('close', onClose);
    const uid = Buffer.from(String(process.getuid?.() ?? 0)).toString('hex');
    socket.once('connect', () => socket.write(`\0AUTH EXTERNAL ${uid}\r\n`));
  });
}
