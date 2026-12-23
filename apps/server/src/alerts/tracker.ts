import { ALERT_REPEAT_HOURS, type AlertKind, type ProblemKind } from '@lookout/shared';
import type { Readings } from './readings.ts';

const MINUTE_MS = 60_000;
const REPEAT_MS = ALERT_REPEAT_HOURS * 60 * MINUTE_MS;
/** A problem not yet emailed about is forgotten once it has been fine for this long… */
const PENDING_CLEAR_MS = 2 * MINUTE_MS;
/** …and one that was is over only after this long, so a flapping one stays one problem. */
const ALERTED_CLEAR_MS = 5 * MINUTE_MS;
/** An email waits this long for problems about to be due, so one cause is one email. */
const GATHER_MS = 2 * MINUTE_MS;

/**
 * - `pending`: seen, but not for long enough to email about.
 * - `alerted`: emailed about, and not over.
 * - `recovered`: over, and a "back to normal" email is owed.
 * - `quiet`: over; kept only so the same problem is not emailed about again too soon.
 */
export type AlertState = 'pending' | 'alerted' | 'recovered' | 'quiet';

export interface AlertRecord {
  key: string;
  kind: ProblemKind;
  state: AlertState;
  /** Whether the latest reading was bad. */
  bad: boolean;
  /** When Lookout first saw the problem. */
  since: number;
  /** When the problem began, as far as is known; for the email only. */
  from: number;
  /** Since when it has been fine, or null while it is not. */
  okSince: number | null;
  title: string;
  detail: string;
  delayMs: number;
  /** When it was last emailed about, or null if it never has been. */
  sentAt: number | null;
}

export interface Due {
  problems: AlertRecord[];
  fixed: AlertRecord[];
}

/**
 * Turns readings, taken every so often, into the few things worth an email. It holds no clock
 * and sends nothing, so every rule against spam (ADR-0018) can be tested by giving it times.
 */
export class AlertTracker {
  readonly #records = new Map<string, AlertRecord>();

  /**
   * Carries on from a saved state. Whatever had not been emailed about starts again: Lookout was
   * not watching meanwhile, and while a Host boots much is briefly wrong.
   */
  constructor(saved: readonly AlertRecord[] = []) {
    for (const record of saved) {
      if (record.state === 'pending') {
        if (record.sentAt === null) continue;
        this.#records.set(record.key, { ...record, state: 'quiet', bad: false, okSince: null });
      } else {
        this.#records.set(record.key, { ...record, okSince: null });
      }
    }
  }

  get records(): AlertRecord[] {
    return [...this.#records.values()];
  }

  clear(): void {
    this.#records.clear();
  }

  update(
    { readings, unknown }: Readings,
    enabled: Readonly<Record<AlertKind, boolean>>,
    now: number,
  ): void {
    const seen = new Set<string>();
    for (const reading of readings) {
      if (!enabled[reading.kind]) continue;
      seen.add(reading.key);
      const record = this.#records.get(reading.key);
      if (reading.level === 'bad') {
        const { key, kind, title, detail, delayMs } = reading;
        const starts = !record || record.state === 'quiet';
        const since = starts ? now : record.since;
        this.#records.set(key, {
          key,
          kind,
          title,
          detail,
          delayMs,
          since,
          // Back before anyone was told it was over: still the same problem.
          state: starts ? 'pending' : record.state === 'recovered' ? 'alerted' : record.state,
          bad: true,
          from: Math.min(reading.from ?? since, starts ? now : record.from),
          okSince: null,
          sentAt: record?.sentAt ?? null,
        });
      } else if (record) {
        record.bad = false;
        if (reading.level === 'hold') record.okSince = null;
        else this.#fine(record, enabled.recovery, now);
      }
    }
    for (const record of this.#records.values()) {
      if (!enabled[record.kind]) this.#settle(record);
      else if (!seen.has(record.key) && !unknown.has(record.kind)) {
        // Gone, such as a removed Container: over, but not "back to normal".
        record.bad = false;
        this.#fine(record, false, now);
      }
      if (!enabled.recovery && record.state === 'recovered') this.#settle(record);
      const repeatable = record.sentAt === null || now - record.sentAt >= REPEAT_MS;
      if (record.state === 'quiet' && repeatable) this.#records.delete(record.key);
    }
  }

  /** What to email about now: empty while more is about to be due. */
  due(now: number): Due {
    const waiting = this.records
      .filter((record) => record.state === 'pending' && record.bad)
      .map((record) => ({
        record,
        at: Math.max(record.since + record.delayMs, (record.sentAt ?? -Infinity) + REPEAT_MS),
      }));
    const problems = waiting.filter(({ at }) => at <= now);
    const first = Math.min(...problems.map(({ at }) => at));
    if (problems.length > 0 && waiting.some(({ at }) => at > now && at <= first + GATHER_MS)) {
      return { problems: [], fixed: [] };
    }
    return {
      problems: problems.map(({ record }) => record),
      fixed: this.records.filter((record) => record.state === 'recovered'),
    };
  }

  /** Records that an email about these was accepted. */
  sent(problems: readonly string[], fixed: readonly string[], now: number): void {
    for (const key of problems) {
      const record = this.#records.get(key);
      if (!record) continue;
      record.sentAt = now;
      if (record.state === 'pending') record.state = 'alerted';
    }
    for (const key of fixed) {
      const record = this.#records.get(key);
      if (record?.state === 'recovered') this.#settle(record);
    }
  }

  #fine(record: AlertRecord, tell: boolean, now: number): void {
    record.okSince ??= now;
    const lasted = now - record.okSince;
    if (record.state === 'pending' && lasted >= PENDING_CLEAR_MS) this.#settle(record);
    if (record.state === 'alerted' && lasted >= ALERTED_CLEAR_MS) {
      if (tell) record.state = 'recovered';
      else this.#settle(record);
    }
  }

  #settle(record: AlertRecord): void {
    record.state = 'quiet';
    record.bad = false;
  }
}
