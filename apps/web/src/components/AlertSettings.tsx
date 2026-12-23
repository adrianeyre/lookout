import { useEffect, useId, useState, type SubmitEvent } from 'react';
import {
  ALERT_EMAIL_GAP_MINUTES,
  ALERT_KINDS,
  ALERT_KIND_INFO,
  ALERT_REPEAT_HOURS,
  MAX_EMAIL_LENGTH,
  isEmailAddress,
  type AlertSettings,
  type AlertsInfo,
} from '@lookout/shared';
import { getAlerts, saveAlerts, testAlerts, type FetchResult } from '../api.ts';
import { formatTimestamp } from '../format.ts';

type State =
  | { kind: 'idle' }
  | { kind: 'busy'; doing: 'save' | 'test' }
  | { kind: 'done'; message: string }
  | { kind: 'error'; message: string };

const same = (a: AlertSettings, b: AlertSettings) =>
  a.email === b.email && ALERT_KINDS.every((kind) => a.kinds[kind] === b.kinds[kind]);

/**
 * Alerts (ADR-0018): the address they go to, and which to send. Kept by the server, so they are
 * the same in every browser. Without an email server it says how to set one up.
 */
export function AlertSettingsForm() {
  const [info, setInfo] = useState<AlertsInfo | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const [draft, setDraft] = useState<AlertSettings | null>(null);
  const [state, setState] = useState<State>({ kind: 'idle' });
  const id = useId();

  useEffect(() => {
    let live = true;
    void getAlerts().then((result) => {
      if (!live) return;
      if (result.ok) {
        setInfo(result.value);
        setDraft(result.value.settings);
      } else setFailure(result.message);
    });
    return () => {
      live = false;
    };
  }, []);

  if (failure !== null) return <p className="muted">Alerts could not be loaded: {failure}</p>;
  if (info === null || draft === null) return <p className="muted">Loading…</p>;
  if (!info.configured || !info.saveable) {
    return (
      <section className="settings" aria-label="Alerts">
        <p className="muted">
          Lookout can email you when something stays wrong. It sends through an email-platform
          server: set <code>LOOKOUT_EMAIL_URL</code> and <code>LOOKOUT_EMAIL_API_KEY</code> in{' '}
          <code>.env</code>, with a <code>LOOKOUT_DATA_DIR</code> to keep your choices in, then
          recreate Lookout.
        </p>
      </section>
    );
  }

  const email = draft.email.trim();
  const invalid = email !== '' && !isEmailAddress(email);
  const settings = { ...draft, email };
  const changed = !same(settings, info.settings);
  const busy = state.kind === 'busy';

  const run = async (
    doing: 'save' | 'test',
    call: () => Promise<FetchResult<AlertsInfo>>,
    message: string,
  ) => {
    setState({ kind: 'busy', doing });
    const result = await call();
    if (result.ok) {
      setInfo(result.value);
      setState({ kind: 'done', message });
    } else setState({ kind: 'error', message: result.message });
  };

  const save = (event: SubmitEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (busy || invalid || !changed) return;
    void run(
      'save',
      () => saveAlerts(settings),
      email === '' ? 'Saved. No Alerts are sent without an address.' : 'Saved.',
    );
  };

  const change = (next: Partial<AlertSettings>) => {
    setDraft({ ...draft, ...next });
    if (!busy) setState({ kind: 'idle' });
  };

  return (
    <section className="settings" aria-label="Alerts">
      <p className="muted">
        An email when something stays wrong, not for every blip: each problem is sent once, problems
        are grouped, there are at least {ALERT_EMAIL_GAP_MINUTES} minutes between emails, and one
        that keeps coming back is sent at most every {ALERT_REPEAT_HOURS} hours.
      </p>
      <form className="alerts-form" onSubmit={save} noValidate>
        <div className="field">
          <label className="field__label" htmlFor={`${id}-email`}>
            Email address
          </label>
          <input
            className="field__input"
            id={`${id}-email`}
            type="email"
            autoComplete="email"
            maxLength={MAX_EMAIL_LENGTH}
            value={draft.email}
            onChange={(event) => change({ email: event.target.value })}
            aria-describedby={`${id}-email-hint`}
            aria-invalid={invalid || undefined}
          />
          <span
            id={`${id}-email-hint`}
            className={invalid ? 'field__hint field__hint--error' : 'field__hint'}
          >
            {invalid
              ? 'Enter one email address, such as you@example.com'
              : 'Where Alerts go. Leave it empty to send none.'}
          </span>
        </div>
        <fieldset className="settings__group">
          <legend>Send an Alert for</legend>
          <div className="choices">
            {ALERT_KINDS.map((kind) => (
              <label key={kind} className="choice">
                <input
                  type="checkbox"
                  checked={draft.kinds[kind]}
                  onChange={(event) =>
                    change({ kinds: { ...draft.kinds, [kind]: event.target.checked } })
                  }
                />
                <span className="choice__text">
                  <span className="choice__label">{ALERT_KIND_INFO[kind].label}</span>
                  <span className="choice__hint">{ALERT_KIND_INFO[kind].hint}</span>
                </span>
              </label>
            ))}
          </div>
        </fieldset>
        <div className="alerts-form__actions">
          <button className="button" type="submit" disabled={busy || invalid || !changed}>
            {state.kind === 'busy' && state.doing === 'save' ? 'Saving…' : 'Save Alerts'}
          </button>
          <button
            className="button button--quiet"
            type="button"
            disabled={busy || changed || info.settings.email === ''}
            onClick={() =>
              void run('test', testAlerts, `Test email sent to ${info.settings.email}.`)
            }
          >
            {state.kind === 'busy' && state.doing === 'test' ? 'Sending…' : 'Send a test email'}
          </button>
        </div>
        <p className="password-form__status" role="status" aria-live="polite">
          {state.kind === 'done' && state.message}
        </p>
        {state.kind === 'error' && (
          <p className="error" role="alert">
            {state.message}
          </p>
        )}
        {info.lastError !== null && state.kind !== 'error' && (
          <p className="error">The latest email was not sent. {info.lastError}</p>
        )}
        {info.lastSentAt !== null && (
          <p className="field__hint">Last Alert sent {formatTimestamp(info.lastSentAt)}</p>
        )}
      </form>
    </section>
  );
}
