import { useEffect, useRef, useState, type FormEvent, type MouseEvent } from 'react';
import type { ExtrudeOperationV2 } from '../engine/cad-contract';

interface FeatureDialogProps {
  isOpen: boolean;
  onClose: () => void;
  sketches: readonly { id: string; name: string; booleanEligible: boolean; eligibilityReason?: string }[];
  bodies: readonly { id: string; name: string; eligible: boolean; reason?: string }[];
  initialSketchId?: string;
  onConfirm: (
    sketchId: string,
    distance: number,
    operation: ExtrudeOperationV2,
    targetBodyId?: string,
  ) => Promise<void>;
}

const FOCUSABLE_SELECTOR = [
  'a[href]',
  'button:not([disabled])',
  'input:not([disabled])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  '[tabindex]:not([tabindex="-1"])',
].join(',');

function focusableElements(container: HTMLElement): HTMLElement[] {
  return [...container.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)].filter(
    (element) => !element.hidden && element.getAttribute('aria-hidden') !== 'true',
  );
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function FeatureDialog({
  isOpen,
  onClose,
  sketches,
  bodies,
  initialSketchId,
  onConfirm,
}: FeatureDialogProps) {
  const dialogRef = useRef<HTMLElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const onCloseRef = useRef(onClose);
  const returnFocusRef = useRef<HTMLElement | null>(null);
  const submittingRef = useRef(false);
  const [distanceInput, setDistanceInput] = useState('10');
  const [sketchId, setSketchId] = useState(initialSketchId ?? sketches[0]?.id ?? '');
  const [operation, setOperation] = useState<ExtrudeOperationV2>('new-body');
  const [targetBodyId, setTargetBodyId] = useState(
    bodies.find((body) => body.eligible)?.id ?? '',
  );
  const [error, setError] = useState('');
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    onCloseRef.current = onClose;
  }, [onClose]);

  useEffect(() => {
    if (!isOpen) return undefined;
    const activeElement = document.activeElement;
    returnFocusRef.current = activeElement instanceof HTMLElement ? activeElement : null;
    setDistanceInput('10');
    setSketchId(initialSketchId ?? sketches[0]?.id ?? '');
    setOperation('new-body');
    setTargetBodyId(bodies.find((body) => body.eligible)?.id ?? '');
    setError('');
    const frame = window.requestAnimationFrame(() => inputRef.current?.focus());
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !submittingRef.current) {
        onCloseRef.current();
        return;
      }
      if (event.key !== 'Tab') return;
      const dialog = dialogRef.current;
      if (!dialog) return;
      const focusable = focusableElements(dialog);
      if (focusable.length === 0) {
        event.preventDefault();
        dialog.focus();
        return;
      }
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      const active = document.activeElement;
      const activeIndex =
        active instanceof HTMLElement ? focusable.indexOf(active) : -1;
      if (event.shiftKey && activeIndex <= 0) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && (activeIndex === -1 || active === last)) {
        event.preventDefault();
        first.focus();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      window.cancelAnimationFrame(frame);
      window.removeEventListener('keydown', handleKeyDown);
      const returnFocus = returnFocusRef.current;
      returnFocusRef.current = null;
      if (returnFocus?.isConnected) returnFocus.focus({ preventScroll: true });
    };
  }, [bodies, initialSketchId, isOpen, sketches]);

  if (!isOpen) return null;

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setError('');
    const trimmed = distanceInput.trim();
    const distance = trimmed === '' ? Number.NaN : Number(trimmed);
    if (!Number.isFinite(distance) || distance <= 0) {
      setError('Distance must be a positive finite number.');
      return;
    }
    if (!sketches.some((sketch) => sketch.id === sketchId)) {
      setError('Select an existing source sketch.');
      return;
    }
    const selectedSketch = sketches.find((sketch) => sketch.id === sketchId);
    if (operation !== 'new-body' && !selectedSketch?.booleanEligible) {
      setError(selectedSketch?.eligibilityReason ?? 'Join and cut require a line-only planar profile.');
      return;
    }
    if (operation !== 'new-body' && !bodies.some((body) => body.id === targetBodyId && body.eligible)) {
      setError('Select an eligible line-only target body created earlier in history.');
      return;
    }

    submittingRef.current = true;
    setSubmitting(true);
    try {
      await onConfirm(
        sketchId,
        distance,
        operation,
        operation === 'new-body' ? undefined : targetBodyId,
      );
      onClose();
    } catch (submissionError: unknown) {
      setError(errorMessage(submissionError));
    } finally {
      submittingRef.current = false;
      setSubmitting(false);
    }
  };

  const handleOverlayClick = (event: MouseEvent<HTMLDivElement>) => {
    if (event.target === event.currentTarget && !submitting) onClose();
  };

  return (
    <div className="dialog-overlay" onMouseDown={handleOverlayClick} role="presentation">
      <section
        ref={dialogRef}
        className="dialog"
        role="dialog"
        tabIndex={-1}
        aria-modal="true"
        aria-labelledby="extrude-dialog-title"
        aria-describedby="extrude-dialog-description"
      >
        <h2 id="extrude-dialog-title">Extrude</h2>
        <p id="extrude-dialog-description" className="dialog-description">
          Add one ordered feature. New body creates stable lineage; join and cut modify an earlier body.
        </p>
        <form onSubmit={(event) => void handleSubmit(event)} noValidate>
          <div className="dialog-field">
            <label htmlFor="new-extrude-sketch">Source sketch</label>
            <select
              id="new-extrude-sketch"
              value={sketchId}
              onChange={(event) => setSketchId(event.target.value)}
              required
            >
              {sketches.map((sketch) => (
                <option key={sketch.id} value={sketch.id}>{sketch.name} ({sketch.id})</option>
              ))}
            </select>
          </div>
          <div className="dialog-field">
            <label htmlFor="new-extrude-operation">Operation</label>
            <select
              id="new-extrude-operation"
              value={operation}
              onChange={(event) => setOperation(event.target.value as ExtrudeOperationV2)}
            >
              <option value="new-body">New body</option>
              <option value="join" disabled={!bodies.some((body) => body.eligible)}>Join</option>
              <option value="cut" disabled={!bodies.some((body) => body.eligible)}>Cut</option>
            </select>
          </div>
          {operation === 'new-body' ? null : (
            <div className="dialog-field">
              <label htmlFor="new-extrude-target">Target body</label>
              <select
                id="new-extrude-target"
                value={targetBodyId}
                onChange={(event) => setTargetBodyId(event.target.value)}
                required
              >
                {bodies.map((body) => (
                  <option key={body.id} value={body.id} disabled={!body.eligible}>
                    {body.name} ({body.id}){body.eligible ? '' : ` — ${body.reason}`}
                  </option>
                ))}
              </select>
              {sketches.find((sketch) => sketch.id === sketchId)?.booleanEligible ? (
                <p className="field-help">Line-only planar Boolean profile eligible.</p>
              ) : (
                <p className="form-error">
                  {sketches.find((sketch) => sketch.id === sketchId)?.eligibilityReason}
                </p>
              )}
            </div>
          )}
          <div className="dialog-field">
            <label htmlFor="new-extrude-distance">Distance (millimeters)</label>
            <input
              ref={inputRef}
              id="new-extrude-distance"
              type="number"
              inputMode="decimal"
              value={distanceInput}
              onChange={(event) => setDistanceInput(event.target.value)}
              min="0.001"
              step="0.1"
              required
              aria-invalid={error !== ''}
            />
          </div>
          {error === '' ? null : <p className="form-error" role="alert">{error}</p>}
          <div className="dialog-actions">
            <button type="button" onClick={onClose} disabled={submitting}>Cancel</button>
            <button type="submit" disabled={submitting}>
              {submitting ? 'Evaluating…' : 'Create extrusion'}
            </button>
          </div>
        </form>
      </section>
    </div>
  );
}
