import { useEffect, useId, useRef, useState, type ReactNode, type SyntheticEvent } from 'react';
import {
  hostServiceActionPath,
  hostServiceActionsOffered,
  type HostService,
  type HostServiceAction,
  type HostServiceActionResult,
  type HostServicesSnapshot,
} from '@lookout/shared';
import { postJson } from '../api.ts';
import { shortName } from '../host-services.ts';

export const HOST_SERVICE_WORDS: Record<
  HostServiceAction,
  { verb: string; progress: string; done: string }
> = {
  start: { verb: 'Start', progress: 'Starting', done: 'Started' },
  stop: { verb: 'Stop', progress: 'Stopping', done: 'Stopped' },
  restart: { verb: 'Restart', progress: 'Restarting', done: 'Restarted' },
};

function Names({ label, names, testId }: { label: string; names: string[]; testId: string }) {
  if (names.length === 0) return null;
  return (
    <div className="dialog__text" data-testid={testId}>
      <p className="dialog__text">{label}</p>
      <ul className="dialog__names">
        {names.map((name) => (
          <li key={name}>
            <bdi>{shortName(name)}</bdi>
          </li>
        ))}
      </ul>
    </div>
  );
}

/**
 * Asks before Stop and Restart, naming everything else that would stop too (PRD SVC-7). A
 * native modal dialog, so focus stays inside it and Escape cancels.
 */
export function ConfirmHostServiceDialog({
  action,
  service,
  onConfirm,
  onCancel,
}: {
  action: 'stop' | 'restart';
  service: HostService;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const { verb } = HOST_SERVICE_WORDS[action];

  useEffect(() => {
    const element = dialog.current;
    if (!element || element.open) return;
    if (typeof element.showModal === 'function') element.showModal();
    else element.setAttribute('open', '');
  }, []);

  const submit = (event: SyntheticEvent) => {
    event.preventDefault();
    onConfirm();
  };

  return (
    <dialog
      ref={dialog}
      className="dialog"
      aria-labelledby={titleId}
      data-testid="service-dialog"
      onCancel={(event) => {
        event.preventDefault();
        onCancel();
      }}
    >
      <form onSubmit={submit}>
        <h2 className="dialog__title" id={titleId}>
          {verb} <bdi>{shortName(service.name)}</bdi>?
        </h2>
        {action === 'stop' ? (
          <>
            <p className="dialog__text">
              Whatever it does for the Host is unavailable until it is started again. The stop lasts
              until the next boot: nothing is disabled, so the Host then starts as it usually does.
            </p>
            <Names
              label="These sockets stop too, so that they do not start it again:"
              names={service.sockets}
              testId="service-dialog-sockets"
            />
            <Names
              label="These need it, and would stop too:"
              names={service.alsoStops}
              testId="service-dialog-also"
            />
          </>
        ) : (
          <>
            <p className="dialog__text">
              It stops and starts again. Whatever it does for the Host is briefly unavailable.
            </p>
            <Names
              label="These need it, and would stop and start again too:"
              names={service.alsoRestarts}
              testId="service-dialog-also"
            />
          </>
        )}
        <div className="dialog__buttons">
          <button type="button" className="button button--quiet" onClick={onCancel}>
            Cancel
          </button>
          <button type="submit" className="button button--danger" data-testid="service-confirm">
            {verb}
          </button>
        </div>
      </form>
    </dialog>
  );
}

/** What became of the last action on a Host Service, or that one is under way. */
export type ActionProgress =
  | { name: string; action: HostServiceAction; state: 'pending' }
  | { name: string; action: HostServiceAction; state: 'done' }
  | { name: string; action: HostServiceAction; state: 'failed'; error: string };

/** Progress and success, announced politely; an error, announced at once. */
export function ActionStatus({ progress }: { progress: ActionProgress | null }) {
  const words = progress && HOST_SERVICE_WORDS[progress.action];
  return (
    <>
      <p className="actions__status" role="status" data-testid="service-action-status">
        {progress?.state === 'pending' && (
          <>
            <span className="spinner" aria-hidden="true" /> {words!.progress}{' '}
            <bdi>{shortName(progress.name)}</bdi>…
          </>
        )}
        {progress?.state === 'done' && (
          <>
            {words!.done} <bdi>{shortName(progress.name)}</bdi>.
          </>
        )}
      </p>
      {progress?.state === 'failed' && (
        <p className="error" role="alert" data-testid="service-action-error">
          {words!.verb} <bdi>{shortName(progress.name)}</bdi> failed: {progress.error}
        </p>
      )}
    </>
  );
}

/**
 * The Host Service Actions its state calls for (PRD SVC-5). One the helper would refuse is
 * disabled, with the reason beside it (SVC-8).
 */
export function HostServiceActions({
  service,
  disabled,
  refocus,
  onChoose,
}: {
  service: HostService;
  /** Another action is under way. */
  disabled: boolean;
  /** The last action was this one's: put focus back, as the button used may be gone. */
  refocus: boolean;
  onChoose: (action: HostServiceAction) => void;
}) {
  const group = useRef<HTMLDivElement>(null);
  const noteId = useId();
  const offered = hostServiceActionsOffered(service.state);
  const reasons = [
    ...new Set(offered.map((action) => service.refused[action]).filter((r) => r !== undefined)),
  ];

  useEffect(() => {
    // Only when nothing else took focus while it ran.
    if (!refocus || document.activeElement !== document.body) return;
    group.current?.querySelector<HTMLButtonElement>('button:not(:disabled)')?.focus();
  }, [refocus]);

  return (
    <div className="service__actions">
      <div
        ref={group}
        className="actions__buttons"
        role="group"
        aria-label={`Host Service Actions: ${shortName(service.name)}`}
      >
        {offered.map((action) => (
          <button
            key={action}
            type="button"
            className={`button button--small ${
              action === 'start'
                ? ''
                : action === 'restart'
                  ? 'button--quiet'
                  : 'button--danger-quiet'
            }`}
            disabled={disabled || service.refused[action] !== undefined}
            aria-describedby={service.refused[action] === undefined ? undefined : noteId}
            onClick={() => onChoose(action)}
            data-testid={`service-${action}`}
          >
            {HOST_SERVICE_WORDS[action].verb}
            <span className="visually-hidden">: {shortName(service.name)}</span>
          </button>
        ))}
      </div>
      {reasons.length > 0 && (
        <p className="muted service__reason" id={noteId} data-testid="service-reason">
          {reasons.join(' ')}
        </p>
      )}
    </div>
  );
}

/**
 * Runs Host Service Actions one at a time: Start at once, Stop and Restart once confirmed in
 * `dialog`, which the page puts somewhere. `onSnapshot` gets every Host Service as it is after.
 */
export function useHostServiceAction(onSnapshot: (snapshot: HostServicesSnapshot) => void): {
  progress: ActionProgress | null;
  choose: (service: HostService, action: HostServiceAction) => void;
  dialog: ReactNode;
} {
  const [progress, setProgress] = useState<ActionProgress | null>(null);
  const [confirming, setConfirming] = useState<{
    action: 'stop' | 'restart';
    service: HostService;
  } | null>(null);

  const run = async (name: string, action: HostServiceAction) => {
    setConfirming(null);
    setProgress({ name, action, state: 'pending' });
    const result = await postJson<HostServiceActionResult>(hostServiceActionPath(name, action));
    if (result.ok) {
      onSnapshot(result.value.snapshot);
      setProgress({ name, action, state: 'done' });
    } else setProgress({ name, action, state: 'failed', error: result.message });
  };
  return {
    progress,
    choose: (service, action) => {
      if (action === 'start') void run(service.name, action);
      else setConfirming({ action, service });
    },
    dialog: confirming && (
      <ConfirmHostServiceDialog
        action={confirming.action}
        service={confirming.service}
        onConfirm={() => void run(confirming.service.name, confirming.action)}
        onCancel={() => setConfirming(null)}
      />
    ),
  };
}
