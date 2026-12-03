import { useEffect, useId, useRef, useState, type SyntheticEvent } from 'react';

/**
 * Asks for a name typed exactly before deleting something that cannot be brought back. Escape
 * cancels. `testId` prefixes the dialog's test IDs: `<testId>-delete-dialog`,
 * `<testId>-confirm-name` and `<testId>-confirm-delete`.
 */
export function TypeToConfirmDialog({
  name,
  text,
  testId,
  onConfirm,
  onCancel,
}: {
  name: string;
  text: string;
  testId: string;
  onConfirm: (confirmName: string) => void;
  onCancel: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const [typed, setTyped] = useState('');
  const confirmed = typed === name;

  useEffect(() => {
    const element = dialog.current;
    if (!element || element.open) return;
    if (typeof element.showModal === 'function') element.showModal();
    else element.setAttribute('open', '');
  }, []);

  const submit = (event: SyntheticEvent) => {
    event.preventDefault();
    if (confirmed) onConfirm(typed);
  };

  return (
    <dialog
      ref={dialog}
      className="dialog"
      aria-labelledby={titleId}
      data-testid={`${testId}-delete-dialog`}
      onCancel={(event) => {
        event.preventDefault();
        onCancel();
      }}
    >
      <form onSubmit={submit}>
        <h2 className="dialog__title" id={titleId}>
          Delete <bdi>{name}</bdi>?
        </h2>
        <p className="dialog__text">{text}</p>
        <label className="field">
          <span className="field__label">
            Type{' '}
            <code>
              <bdi>{name}</bdi>
            </code>{' '}
            to confirm
          </span>
          <input
            className="field__input"
            value={typed}
            onChange={(event) => setTyped(event.target.value)}
            autoComplete="off"
            autoCapitalize="off"
            autoCorrect="off"
            spellCheck={false}
            data-testid={`${testId}-confirm-name`}
            autoFocus
          />
        </label>
        <div className="dialog__buttons">
          <button type="button" className="button button--quiet" onClick={onCancel}>
            Cancel
          </button>
          <button
            type="submit"
            className="button button--danger"
            disabled={!confirmed}
            data-testid={`${testId}-confirm-delete`}
          >
            Delete
          </button>
        </div>
      </form>
    </dialog>
  );
}
