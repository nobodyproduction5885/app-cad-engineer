import type { PixelEvidence } from './webgl-mesh-renderer';

export const PIXEL_EVIDENCE_ACCEPTANCE_QUERY = 'cadAcceptance';
export const PIXEL_EVIDENCE_REQUEST_EVENT = 'cad-engine:capture-pixel-evidence';

export interface SequencedPixelEvidence extends PixelEvidence {
  readonly sequence: number;
}

export interface PixelEvidenceEventTarget {
  addEventListener(type: string, listener: () => void): void;
  removeEventListener(type: string, listener: () => void): void;
}

interface PixelEvidenceAcceptanceOptions {
  readonly search: string;
  readonly eventTarget: PixelEvidenceEventTarget;
  readonly capture: () => PixelEvidence;
  readonly publish: (evidence: SequencedPixelEvidence) => void;
  readonly onError?: (error: unknown) => void;
}

export function pixelEvidenceAcceptanceEnabled(search: string): boolean {
  return new URLSearchParams(search).get(PIXEL_EVIDENCE_ACCEPTANCE_QUERY) === '1';
}

export function installPixelEvidenceAcceptanceProbe(
  options: PixelEvidenceAcceptanceOptions,
): () => void {
  if (!pixelEvidenceAcceptanceEnabled(options.search)) return () => undefined;

  let sequence = 0;
  const handleRequest = () => {
    try {
      const evidence = options.capture();
      sequence += 1;
      options.publish({ sequence, ...evidence });
    } catch (error: unknown) {
      options.onError?.(error);
    }
  };
  options.eventTarget.addEventListener(PIXEL_EVIDENCE_REQUEST_EVENT, handleRequest);
  return () => {
    options.eventTarget.removeEventListener(PIXEL_EVIDENCE_REQUEST_EVENT, handleRequest);
  };
}
