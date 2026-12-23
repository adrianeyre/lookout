import type { EmailConfig } from '../config.ts';

/** The template in email-platform that Alerts are sent with. */
export const ALERT_TEMPLATE = 'lookout-alert';
const TIMEOUT_MS = 15_000;

/** What the template shows. Every value is text; email-platform escapes it. */
export interface AlertVariables {
  title: string;
  hostName: string;
  sentAt: string;
  problems: { title: string; detail: string }[];
  fixed: { title: string; detail: string }[];
  dashboardUrl?: string;
}

export interface AlertEmail {
  to: string;
  variables: AlertVariables;
  /** The same email always has the same key, so trying again never sends it twice. */
  idempotencyKey: string;
}

export type SendResult =
  | { ok: true }
  | {
      ok: false;
      /** For Settings: says what to do about it, and holds no address or key. */
      error: string;
      /** It may have been accepted all the same, so only the very same email may be tried again. */
      uncertain: boolean;
    };

export type SendAlert = (email: AlertEmail) => Promise<SendResult>;

/** Sends through email-platform's `POST /v1/messages`. */
export function alertMailer(config: EmailConfig, timeoutMs = TIMEOUT_MS): SendAlert {
  return async ({ to, variables, idempotencyKey }) => {
    let response: Response;
    try {
      response = await fetch(`${config.url}/v1/messages`, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${config.apiKey}`,
          'content-type': 'application/json',
          'idempotency-key': idempotencyKey,
        },
        body: JSON.stringify({ to: [to], templateSlug: ALERT_TEMPLATE, variables }),
        // A redirect would carry the email, and perhaps the key, somewhere nobody configured.
        redirect: 'error',
        signal: AbortSignal.timeout(timeoutMs),
      });
      // Drained so the connection is released; the answer itself is not needed.
      await response.body?.cancel();
    } catch {
      return { ok: false, error: 'The email server cannot be reached', uncertain: true };
    }
    if (response.ok) return { ok: true };
    return {
      ok: false,
      error: refusal(response.status),
      uncertain: response.status >= 500,
    };
  };
}

function refusal(status: number): string {
  if (status === 401 || status === 403) {
    return 'The email server refused the API key. Check LOOKOUT_EMAIL_API_KEY.';
  }
  if (status === 404) {
    return `The email server has no "${ALERT_TEMPLATE}" template, or LOOKOUT_EMAIL_URL is wrong.`;
  }
  if (status === 422) return 'The email server refused the address or the template.';
  if (status === 429) return 'The email server is limiting how many emails Lookout sends.';
  return `The email server answered with HTTP ${status}`;
}
