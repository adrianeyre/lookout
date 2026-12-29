/** Lookout's side of its Host Services helper: one request and one answer a connection. */
import { createConnection } from 'node:net';
import { isHostServiceName, type HostServiceAction } from '@lookout/shared';
import type {
  ActionResponse,
  HelperErrorCode,
  HelperRequest,
  ListResponse,
} from './helper/protocol.ts';

const LIST_TIMEOUT_MS = 15_000;
/** Longer than the helper's own limit on an action, so its answer comes first. */
const ACTION_TIMEOUT_MS = 150_000;
const MAX_RESPONSE_BYTES = 4 * 1024 * 1024;

export interface HelperClient {
  /** Rejects when the helper cannot be reached. */
  list(known: readonly string[]): Promise<ListResponse>;
  act(action: HostServiceAction, name: string): Promise<ActionResponse>;
}

export class SocketHelperClient implements HelperClient {
  readonly #path: string;

  constructor(path: string) {
    this.#path = path;
  }

  async list(known: readonly string[]): Promise<ListResponse> {
    const response = await this.#ask({ op: 'list', known: [...known] }, LIST_TIMEOUT_MS);
    if (isError(response)) return response;
    const { services } = response as { services?: unknown };
    if (!Array.isArray(services) || !services.every(isNamed)) throw new Error(NOT_AN_ANSWER);
    return response as ListResponse;
  }

  async act(action: HostServiceAction, name: string): Promise<ActionResponse> {
    const response = await this.#ask({ op: 'action', action, name }, ACTION_TIMEOUT_MS);
    if (isError(response)) return response;
    const { stopped } = response as { stopped?: unknown };
    if (!isNamed(response) || !Array.isArray(stopped) || !stopped.every(isNamed)) {
      throw new Error(NOT_AN_ANSWER);
    }
    return response as ActionResponse;
  }

  #ask(request: HelperRequest, timeoutMs: number): Promise<object> {
    return askHelper(this.#path, request, timeoutMs);
  }
}

/** Sends a helper one line and resolves with its answer; rejects when it cannot be reached. */
export function askHelper(path: string, request: object, timeoutMs: number): Promise<object> {
  return new Promise((resolve, reject) => {
    const socket = createConnection(path);
    const chunks: Buffer[] = [];
    let size = 0;
    const fail = (error: Error) => {
      clearTimeout(timer);
      socket.destroy();
      reject(error);
    };
    const timer = setTimeout(() => fail(new Error('The helper did not answer')), timeoutMs);
    socket.once('connect', () => socket.write(`${JSON.stringify(request)}\n`));
    socket.on('data', (chunk: Buffer) => {
      size += chunk.length;
      if (size > MAX_RESPONSE_BYTES) fail(new Error('The helper’s answer is too large'));
      else chunks.push(chunk);
    });
    socket.on('error', fail);
    socket.on('close', () => {
      clearTimeout(timer);
      try {
        const response: unknown = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        if (typeof response !== 'object' || response === null || !('ok' in response)) {
          throw new Error(NOT_AN_ANSWER);
        }
        resolve(response);
      } catch {
        // Closed part way through, or never answered.
        reject(new Error(NOT_AN_ANSWER));
      }
    });
  });
}

export const NOT_AN_ANSWER = 'The helper closed the connection without a proper answer';

export const isError = (
  response: object,
): response is { ok: false; code: HelperErrorCode; error: string } =>
  (response as { ok: unknown }).ok !== true;

const isNamed = (value: unknown): value is { name: string } =>
  typeof value === 'object' && value !== null && 'name' in value && isHostServiceName(value.name);
