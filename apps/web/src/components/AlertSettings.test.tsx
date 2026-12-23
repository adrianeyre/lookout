import { defaultAlertSettings, type AlertsInfo } from '@lookout/shared';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AlertSettingsForm } from './AlertSettings.tsx';

/** Answers /api/alerts as the server would. */
function fakeServer(over: Partial<AlertsInfo> = {}, testError?: string) {
  let info: AlertsInfo = {
    configured: true,
    saveable: true,
    settings: defaultAlertSettings(),
    lastSentAt: null,
    lastError: null,
    ...over,
  };
  const posts: { url: string; body: unknown }[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      if (init?.method !== 'POST') return Response.json(info);
      const body = JSON.parse(init.body as string) as AlertsInfo['settings'];
      posts.push({ url, body });
      if (url === '/api/alerts') info = { ...info, settings: body };
      else if (testError) return Response.json({ error: testError }, { status: 502 });
      return Response.json(info);
    }),
  );
  return posts;
}

const button = (name: string) => screen.getByRole<HTMLButtonElement>('button', { name });
const withAddress = { settings: { ...defaultAlertSettings(), email: 'you@example.com' } };

afterEach(() => vi.unstubAllGlobals());

describe('AlertSettingsForm', () => {
  it('saves the address and each Alert that is on', async () => {
    const posts = fakeServer();
    const user = userEvent.setup();
    render(<AlertSettingsForm />);
    const email = await screen.findByLabelText('Email address');
    expect(button('Save Alerts').disabled).toBe(true);
    expect(button('Send a test email').disabled).toBe(true);

    await user.type(email, ' you@example.com ');
    await user.click(screen.getByRole('checkbox', { name: /^CPU busy/ }));
    await user.click(screen.getByRole('checkbox', { name: /^Website down/ }));
    await user.click(button('Save Alerts'));
    expect(await screen.findByText('Saved.')).toBeDefined();
    const { kinds } = defaultAlertSettings();
    expect(posts).toEqual([
      {
        url: '/api/alerts',
        body: { email: 'you@example.com', kinds: { ...kinds, cpu: true, site: false } },
      },
    ]);
    expect(button('Send a test email').disabled).toBe(false);
  });

  it('refuses an address that is not one', async () => {
    fakeServer();
    const user = userEvent.setup();
    render(<AlertSettingsForm />);
    const email = await screen.findByLabelText('Email address');
    await user.type(email, 'you@');
    expect(email.getAttribute('aria-invalid')).toBe('true');
    expect(button('Save Alerts').disabled).toBe(true);
  });

  it('sends a test email, or says why it could not', async () => {
    fakeServer(withAddress);
    const user = userEvent.setup();
    const { unmount } = render(<AlertSettingsForm />);
    await user.click(await screen.findByRole('button', { name: 'Send a test email' }));
    expect(await screen.findByText('Test email sent to you@example.com.')).toBeDefined();
    unmount();

    fakeServer(withAddress, 'The email server refused the API key');
    render(<AlertSettingsForm />);
    await user.click(await screen.findByRole('button', { name: 'Send a test email' }));
    expect((await screen.findByRole('alert')).textContent).toMatch(/refused the API key/);
  });

  it('shows that the latest email was not sent', async () => {
    fakeServer({ ...withAddress, lastError: 'The email server cannot be reached' });
    render(<AlertSettingsForm />);
    expect(await screen.findByText(/The latest email was not sent/)).toBeDefined();
  });

  it('says how to set up an email server when there is none', async () => {
    fakeServer({ configured: false });
    render(<AlertSettingsForm />);
    expect(await screen.findByText('LOOKOUT_EMAIL_URL')).toBeDefined();
    expect(screen.queryByLabelText('Email address')).toBeNull();
  });
});
