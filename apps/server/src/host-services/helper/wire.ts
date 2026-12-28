/**
 * The D-Bus wire format, as much of it as talking to systemd needs: little-endian messages
 * with the basic types, arrays, structs, dictionaries and variants. Only the helper uses it.
 * https://dbus.freedesktop.org/doc/dbus-specification.html#message-protocol-marshaling
 */

export const MESSAGE_CALL = 1;
export const MESSAGE_REPLY = 2;
export const MESSAGE_ERROR = 3;
export const MESSAGE_SIGNAL = 4;

/** A larger message closes the connection. The specification allows 128 MiB. */
export const MAX_MESSAGE_BYTES = 16 * 1024 * 1024;
/** Containers inside containers; the specification allows 64. */
const MAX_DEPTH = 32;

export interface Message {
  type: number;
  serial: number;
  path?: string | undefined;
  interface?: string | undefined;
  member?: string | undefined;
  errorName?: string | undefined;
  replySerial?: number | undefined;
  destination?: string | undefined;
  sender?: string | undefined;
  signature?: string | undefined;
  body: unknown[];
}

/** Splits a signature into its complete types: `sa{sv}(ou)` is `s`, `a{sv}` and `(ou)`. */
export function splitSignature(signature: string): string[] {
  const types: string[] = [];
  let at = 0;
  while (at < signature.length) {
    const end = endOfType(signature, at, 0);
    types.push(signature.slice(at, end));
    at = end;
  }
  return types;
}

function endOfType(signature: string, start: number, depth: number): number {
  if (depth > MAX_DEPTH) throw new Error('D-Bus signature is nested too deeply');
  const code = signature[start];
  if (code === undefined) throw new Error('D-Bus signature ends early');
  if (code === 'a') return endOfType(signature, start + 1, depth + 1);
  if (code !== '(' && code !== '{') return start + 1;
  const close = code === '(' ? ')' : '}';
  let at = start + 1;
  while (signature[at] !== close) at = endOfType(signature, at, depth + 1);
  return at + 1;
}

function alignmentOf(code: string): number {
  switch (code) {
    case 'y':
    case 'g':
    case 'v':
      return 1;
    case 'n':
    case 'q':
      return 2;
    case 'x':
    case 't':
    case 'd':
    case '(':
    case '{':
      return 8;
    default:
      return 4;
  }
}

class Writer {
  #parts: Buffer[] = [];
  length = 0;

  push(part: Buffer) {
    this.#parts.push(part);
    this.length += part.length;
  }

  align(to: number) {
    const padding = (to - (this.length % to)) % to;
    if (padding > 0) this.push(Buffer.alloc(padding));
  }

  uint32(value: number) {
    this.align(4);
    const part = Buffer.alloc(4);
    part.writeUInt32LE(value);
    this.push(part);
    return part;
  }

  write(type: string, value: unknown) {
    switch (type[0]) {
      case 'y':
        this.push(Buffer.from([value as number]));
        return;
      case 'b':
        this.uint32(value ? 1 : 0);
        return;
      case 'u':
        this.uint32(value as number);
        return;
      case 'i':
        this.uint32((value as number) >>> 0);
        return;
      case 't': {
        this.align(8);
        const part = Buffer.alloc(8);
        part.writeBigUInt64LE(value as bigint);
        this.push(part);
        return;
      }
      case 's':
      case 'o': {
        const text = Buffer.from(`${value as string}\0`, 'utf8');
        this.uint32(text.length - 1);
        this.push(text);
        return;
      }
      case 'g': {
        const text = Buffer.from(`${value as string}\0`, 'latin1');
        this.push(Buffer.from([text.length - 1]));
        this.push(text);
        return;
      }
      case 'v': {
        const variant = value as Variant;
        this.write('g', variant.signature);
        this.write(variant.signature, variant.value);
        return;
      }
      case 'a': {
        const item = type.slice(1);
        const length = this.uint32(0);
        this.align(alignmentOf(item[0]!));
        const start = this.length;
        for (const entry of value as unknown[]) this.write(item, entry);
        length.writeUInt32LE(this.length - start);
        return;
      }
      case '(':
      case '{': {
        this.align(8);
        const fields = splitSignature(type.slice(1, -1));
        fields.forEach((field, index) => this.write(field, (value as unknown[])[index]));
        return;
      }
      default:
        throw new Error(`D-Bus type ${type} is not supported`);
    }
  }

  buffer() {
    return Buffer.concat(this.#parts);
  }
}

/** A value with its own type, to write a `v`. Reading one gives the plain value. */
export interface Variant {
  signature: string;
  value: unknown;
}

class Reader {
  at = 0;
  readonly #data: Buffer;

  constructor(data: Buffer) {
    this.#data = data;
  }

  align(to: number) {
    this.at += (to - (this.at % to)) % to;
  }

  #take(bytes: number): number {
    const start = this.at;
    if (start + bytes > this.#data.length) throw new Error('D-Bus message ends early');
    this.at += bytes;
    return start;
  }

  #text(length: number): string {
    const start = this.#take(length + 1);
    return this.#data.toString('utf8', start, start + length);
  }

  read(type: string, depth = 0): unknown {
    if (depth > MAX_DEPTH) throw new Error('D-Bus value is nested too deeply');
    const code = type[0]!;
    this.align(alignmentOf(code));
    switch (code) {
      case 'y':
        return this.#data.readUInt8(this.#take(1));
      case 'b':
        return this.#data.readUInt32LE(this.#take(4)) !== 0;
      case 'n':
        return this.#data.readInt16LE(this.#take(2));
      case 'q':
        return this.#data.readUInt16LE(this.#take(2));
      case 'i':
        return this.#data.readInt32LE(this.#take(4));
      case 'u':
      case 'h':
        return this.#data.readUInt32LE(this.#take(4));
      case 'x':
        return this.#data.readBigInt64LE(this.#take(8));
      case 't':
        return this.#data.readBigUInt64LE(this.#take(8));
      case 'd':
        return this.#data.readDoubleLE(this.#take(8));
      case 's':
      case 'o':
        return this.#text(this.#data.readUInt32LE(this.#take(4)));
      case 'g':
        return this.#text(this.#data.readUInt8(this.#take(1)));
      case 'v': {
        const types = splitSignature(this.read('g') as string);
        if (types.length !== 1) throw new Error('D-Bus variant must hold one value');
        return this.read(types[0]!, depth + 1);
      }
      case 'a': {
        const length = this.#data.readUInt32LE(this.#take(4));
        const item = type.slice(1);
        this.align(alignmentOf(item[0]!));
        const end = this.at + length;
        if (end > this.#data.length) throw new Error('D-Bus array ends early');
        const items: unknown[] = [];
        while (this.at < end) {
          const before = this.at;
          items.push(this.read(item, depth + 1));
          if (this.at === before) throw new Error('D-Bus array item is empty');
        }
        return items;
      }
      case '(':
      case '{':
        return splitSignature(type.slice(1, -1)).map((field) => this.read(field, depth + 1));
      default:
        throw new Error(`D-Bus type ${type} is not supported`);
    }
  }
}

/** Header fields by their code, with the type each is written as. */
const FIELDS = [
  [1, 'path', 'o'],
  [2, 'interface', 's'],
  [3, 'member', 's'],
  [4, 'errorName', 's'],
  [5, 'replySerial', 'u'],
  [6, 'destination', 's'],
  [7, 'sender', 's'],
  [8, 'signature', 'g'],
] as const;

export function encodeMessage(message: Message): Buffer {
  const body = new Writer();
  const types = splitSignature(message.signature ?? '');
  types.forEach((type, index) => body.write(type, message.body[index]));
  const header = new Writer();
  header.push(Buffer.from([0x6c, message.type, 0, 1]));
  header.uint32(body.length);
  header.uint32(message.serial);
  header.write(
    'a(yv)',
    FIELDS.filter(([, key]) => message[key] !== undefined && message[key] !== '').map(
      ([code, key, signature]) => [code, { signature, value: message[key] } satisfies Variant],
    ),
  );
  header.align(8);
  return Buffer.concat([header.buffer(), body.buffer()]);
}

/**
 * The first whole message in `data` and how many bytes it took, or null if more is needed.
 * Throws on anything that is not a little-endian D-Bus message, or is too large.
 */
export function decodeMessage(data: Buffer): { message: Message; bytes: number } | null {
  if (data.length < 16) return null;
  if (data[0] !== 0x6c || data[3] !== 1) throw new Error('Not a D-Bus message');
  const bodyLength = data.readUInt32LE(4);
  const fieldsLength = data.readUInt32LE(12);
  const bodyStart = Math.ceil((16 + fieldsLength) / 8) * 8;
  const bytes = bodyStart + bodyLength;
  if (bytes > MAX_MESSAGE_BYTES) throw new Error('D-Bus message is too large');
  if (data.length < bytes) return null;

  const message: Message = { type: data[1]!, serial: data.readUInt32LE(8), body: [] };
  const header = new Reader(data.subarray(0, bodyStart));
  header.at = 12;
  for (const [code, value] of header.read('a(yv)') as [number, unknown][]) {
    const field = FIELDS.find(([known]) => known === code);
    if (field) Object.assign(message, { [field[1]]: value });
  }
  const body = new Reader(data.subarray(bodyStart, bytes));
  message.body = splitSignature(message.signature ?? '').map((type) => body.read(type));
  return { message, bytes };
}
