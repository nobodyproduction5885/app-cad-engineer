import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type PointerEvent,
} from 'react';
import {
  DEFAULT_CAMERA_STATE,
  cameraProjectionMatrix,
  cameraViewMatrix,
  cameraWorldUnitsPerPixel,
  fitCameraToBounds,
  orbitCamera,
  panCamera,
  resetCamera,
  validateCameraState,
  zoomCamera,
  type CameraState,
} from '../rendering/camera';
import {
  WebGlMeshRenderer,
  WebGlRendererError,
} from '../rendering/webgl-mesh-renderer';
import {
  installPixelEvidenceAcceptanceProbe,
  pixelEvidenceAcceptanceEnabled,
} from '../rendering/pixel-evidence-acceptance';
import type { BoundingBoxV2 } from '../engine/cad-contract';
import type { BodyResultV4, BodyResultV5, BodyResultV6 } from '../engine/cad-contract';
import {
  cameraRayFromCanvasPoint,
  combinedVisibleBounds,
  pickNearestVisibleBody,
  selectedVisibleBodyBounds,
} from '../rendering/body-picking';
import type { EngineEvaluationState } from '../workspace/workspace-types';

export type SolidRendererState =
  | { status: 'initializing' | 'ready' }
  | { status: 'unavailable' | 'error'; code: string; message: string };

interface SolidViewportProps {
  hidden: boolean;
  evaluation: EngineEvaluationState;
  camera?: CameraState;
  onCameraChange: (camera: CameraState) => void;
  bodyVisibility: Readonly<Record<string, boolean>>;
  selectedBodyId?: string;
  onSelectBody: (bodyId?: string) => void;
  onRendererStateChange?: (state: SolidRendererState) => void;
}

interface PointerSample {
  x: number;
  y: number;
  button: number;
  pointerType: string;
  startX: number;
  startY: number;
}

type RenderBody = BodyResultV4 | BodyResultV5 | BodyResultV6;

function evaluatedBodies(evaluation: EngineEvaluationState): RenderBody[] {
  if (evaluation.status !== 'ready') return [];
  if (evaluation.result.type === 'document-evaluated') return evaluation.result.bodies;
  return [{
    bodyId: evaluation.result.featureId,
    featureId: evaluation.result.featureId,
    sketchId:
      evaluation.result.type === 'sketch-solved-and-extrude-evaluated'
        ? evaluation.result.sketchId
        : '',
    mesh: evaluation.result.mesh,
    solid: evaluation.result.solid,
  }];
}

function rendererFailure(error: unknown): SolidRendererState {
  if (error instanceof WebGlRendererError) {
    return {
      status: error.code === 'webgl2-unavailable' ? 'unavailable' : 'error',
      code: error.code,
      message: error.message,
    };
  }
  return {
    status: 'error',
    code: 'renderer-initialization-failed',
    message: error instanceof Error ? error.message : String(error),
  };
}

function pointerDistance(samples: readonly PointerSample[]): number {
  return Math.hypot(samples[0].x - samples[1].x, samples[0].y - samples[1].y);
}

export function SolidViewport({
  hidden,
  evaluation,
  camera,
  onCameraChange,
  bodyVisibility,
  selectedBodyId,
  onSelectBody,
  onRendererStateChange,
}: SolidViewportProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const pixelEvidenceRef = useRef<HTMLSpanElement>(null);
  const rendererRef = useRef<WebGlMeshRenderer>();
  const cameraRef = useRef<CameraState | undefined>(camera);
  const boundsRef = useRef<BoundingBoxV2>();
  const bodiesRef = useRef<RenderBody[]>([]);
  const aspectRef = useRef(1);
  const pointersRef = useRef(new Map<number, PointerSample>());
  const pinchDistanceRef = useRef<number>();
  const onCameraChangeRef = useRef(onCameraChange);
  const onSelectBodyRef = useRef(onSelectBody);
  const onRendererStateChangeRef = useRef(onRendererStateChange);
  const [pixelEvidenceEnabled] = useState(() =>
    typeof window !== 'undefined' && pixelEvidenceAcceptanceEnabled(window.location.search),
  );
  const [rendererState, setRendererState] = useState<SolidRendererState>({ status: 'initializing' });
  const interactionEnabled = rendererState.status === 'ready' && evaluation.status === 'ready';
  const interactionEnabledRef = useRef(interactionEnabled);
  interactionEnabledRef.current = interactionEnabled;
  const bodies = useMemo(() => evaluatedBodies(evaluation), [evaluation]);
  const selectedBounds = useMemo(
    () => selectedVisibleBodyBounds(
      bodies.map((body) => ({
        bodyId: body.bodyId,
        bounds: body.solid.boundingBox,
        visible: bodyVisibility[body.bodyId] ?? true,
      })),
      selectedBodyId,
    ),
    [bodies, bodyVisibility, selectedBodyId],
  );

  useEffect(() => {
    onCameraChangeRef.current = onCameraChange;
    onRendererStateChangeRef.current = onRendererStateChange;
    onSelectBodyRef.current = onSelectBody;
  }, [onCameraChange, onRendererStateChange, onSelectBody]);

  const publishRendererState = useCallback((next: SolidRendererState) => {
    setRendererState(next);
    onRendererStateChangeRef.current?.(next);
  }, []);

  const renderCurrent = useCallback(() => {
    const renderer = rendererRef.current;
    const activeCamera = cameraRef.current;
    if (!renderer || !activeCamera || renderer.isDisposed) return;
    const { cssWidth, cssHeight, drawable } = renderer.backingSize;
    if (!drawable || cssWidth <= 0 || cssHeight <= 0) return;
    aspectRef.current = cssWidth / cssHeight;
    try {
      renderer.render({
        viewMatrix: cameraViewMatrix(activeCamera),
        projectionMatrix: cameraProjectionMatrix(activeCamera, aspectRef.current),
      });
    } catch (error: unknown) {
      publishRendererState(rendererFailure(error));
    }
  }, [publishRendererState]);

  const resizeCurrent = useCallback(() => {
    const renderer = rendererRef.current;
    const container = containerRef.current;
    if (!renderer || !container || renderer.isDisposed) return;
    const bounds = container.getBoundingClientRect();
    try {
      renderer.resize(bounds.width, bounds.height, window.devicePixelRatio);
      if (bounds.width > 0 && bounds.height > 0) aspectRef.current = bounds.width / bounds.height;
      renderCurrent();
    } catch (error: unknown) {
      publishRendererState(rendererFailure(error));
    }
  }, [publishRendererState, renderCurrent]);

  const applyCamera = useCallback(
    (next: CameraState) => {
      const validated = validateCameraState(next);
      cameraRef.current = validated;
      renderCurrent();
      onCameraChangeRef.current(validated);
    },
    [renderCurrent],
  );

  const fitModel = useCallback(() => {
    const bounds = boundsRef.current;
    if (!bounds) return;
    applyCamera(resetCamera(bounds, { aspectRatio: aspectRef.current }));
  }, [applyCamera]);

  const fitSelected = useCallback(() => {
    if (!selectedBounds) return;
    applyCamera(resetCamera(selectedBounds, { aspectRatio: aspectRef.current }));
  }, [applyCamera, selectedBounds]);

  const clearPointerCaptures = useCallback(() => {
    const canvas = canvasRef.current;
    if (canvas) {
      for (const pointerId of pointersRef.current.keys()) {
        if (canvas.hasPointerCapture(pointerId)) canvas.releasePointerCapture(pointerId);
      }
    }
    pointersRef.current.clear();
    pinchDistanceRef.current = undefined;
  }, []);

  useEffect(() => {
    const canvas = canvasRef.current;
    const container = containerRef.current;
    if (!canvas || !container) return undefined;

    let renderer: WebGlMeshRenderer;
    try {
      renderer = new WebGlMeshRenderer(canvas);
      rendererRef.current = renderer;
      publishRendererState({ status: 'ready' });
    } catch (error: unknown) {
      publishRendererState(rendererFailure(error));
      return undefined;
    }

    const observer = new ResizeObserver(() => resizeCurrent());
    observer.observe(container);
    window.addEventListener('resize', resizeCurrent);

    let dprQuery: MediaQueryList | undefined;
    const watchDevicePixelRatio = () => {
      dprQuery?.removeEventListener('change', handleDevicePixelRatioChange);
      dprQuery = window.matchMedia(`(resolution: ${window.devicePixelRatio}dppx)`);
      dprQuery.addEventListener('change', handleDevicePixelRatioChange);
    };
    const handleDevicePixelRatioChange = () => {
      resizeCurrent();
      watchDevicePixelRatio();
    };
    watchDevicePixelRatio();
    resizeCurrent();
    const removePixelEvidenceProbe = installPixelEvidenceAcceptanceProbe({
      search: window.location.search,
      eventTarget: window,
      capture: () => {
        renderCurrent();
        return renderer.capturePixelEvidence();
      },
      publish: (evidence) => {
        const evidenceElement = pixelEvidenceRef.current;
        if (!evidenceElement) return;
        evidenceElement.dataset.sequence = String(evidence.sequence);
        evidenceElement.dataset.width = String(evidence.width);
        evidenceElement.dataset.height = String(evidence.height);
        evidenceElement.dataset.nonBackgroundPixels = String(evidence.nonBackgroundPixelCount);
        evidenceElement.dataset.checksum = String(evidence.checksum);
        evidenceElement.textContent = `Pixel evidence ${evidence.sequence}: ${evidence.nonBackgroundPixelCount} non-background.`;
      },
      onError: (error) => publishRendererState(rendererFailure(error)),
    });

    return () => {
      removePixelEvidenceProbe();
      observer.disconnect();
      window.removeEventListener('resize', resizeCurrent);
      dprQuery?.removeEventListener('change', handleDevicePixelRatioChange);
      clearPointerCaptures();
      renderer.dispose();
      rendererRef.current = undefined;
    };
  }, [clearPointerCaptures, publishRendererState, renderCurrent, resizeCurrent]);

  useEffect(() => {
    if (hidden) {
      clearPointerCaptures();
      return undefined;
    }
    const frame = window.requestAnimationFrame(resizeCurrent);
    return () => window.cancelAnimationFrame(frame);
  }, [clearPointerCaptures, hidden, resizeCurrent]);

  useEffect(() => {
    if (camera === undefined) {
      cameraRef.current = undefined;
      return;
    }
    try {
      cameraRef.current = validateCameraState(camera);
      renderCurrent();
    } catch (error: unknown) {
      publishRendererState(rendererFailure(error));
    }
  }, [camera, publishRendererState, renderCurrent]);

  useEffect(() => {
    const renderer = rendererRef.current;
    if (!renderer || rendererState.status !== 'ready') return;
    try {
      if (evaluation.status !== 'ready') {
        boundsRef.current = undefined;
        bodiesRef.current = [];
        clearPointerCaptures();
        renderer.clearMesh();
        renderCurrent();
        return;
      }
      bodiesRef.current = bodies;
      renderer.setScene(bodies.map((body) => ({
        bodyId: body.bodyId,
        mesh: body.mesh,
        visible: bodyVisibility[body.bodyId] ?? true,
        selected: selectedBodyId === body.bodyId,
      })));
      const visibleBounds = combinedVisibleBounds(
        bodies.map((body) => ({
          visible: bodyVisibility[body.bodyId] ?? true,
          bounds: body.solid.boundingBox,
        })),
      );
      boundsRef.current = visibleBounds;
      if (cameraRef.current === undefined && visibleBounds !== undefined) {
        const fitted = fitCameraToBounds(visibleBounds, { aspectRatio: aspectRef.current });
        cameraRef.current = fitted;
        onCameraChangeRef.current(fitted);
      }
      renderCurrent();
    } catch (error: unknown) {
      renderer.clearMesh();
      publishRendererState(rendererFailure(error));
    }
  }, [
    bodyVisibility,
    bodies,
    clearPointerCaptures,
    evaluation,
    publishRendererState,
    renderCurrent,
    rendererState.status,
    selectedBodyId,
  ]);

  const handlePointerDown = (event: PointerEvent<HTMLCanvasElement>) => {
    if (rendererState.status !== 'ready' || evaluation.status !== 'ready') return;
    if (event.pointerType === 'mouse' && event.button !== 0 && event.button !== 1) return;
    event.currentTarget.focus();
    event.currentTarget.setPointerCapture(event.pointerId);
    pointersRef.current.set(event.pointerId, {
      x: event.clientX,
      y: event.clientY,
      button: event.button,
      pointerType: event.pointerType,
      startX: event.clientX,
      startY: event.clientY,
    });
    const samples = [...pointersRef.current.values()];
    pinchDistanceRef.current = samples.length === 2 ? pointerDistance(samples) : undefined;
  };

  const handlePointerMove = (event: PointerEvent<HTMLCanvasElement>) => {
    if (rendererState.status !== 'ready' || evaluation.status !== 'ready') return;
    const previous = pointersRef.current.get(event.pointerId);
    const activeCamera = cameraRef.current;
    if (!previous || !activeCamera) return;
    const current: PointerSample = {
      x: event.clientX,
      y: event.clientY,
      button: previous.button,
      pointerType: previous.pointerType,
      startX: previous.startX,
      startY: previous.startY,
    };
    pointersRef.current.set(event.pointerId, current);
    const samples = [...pointersRef.current.values()];
    event.preventDefault();

    if (samples.length >= 2) {
      const nextDistance = pointerDistance(samples);
      const previousDistance = pinchDistanceRef.current;
      pinchDistanceRef.current = nextDistance;
      if (previousDistance && nextDistance > 0) {
        applyCamera(zoomCamera(activeCamera, previousDistance / nextDistance));
      }
      return;
    }

    const horizontalPixels = current.x - previous.x;
    const verticalPixels = current.y - previous.y;
    const panning = previous.button === 1 || event.shiftKey;
    if (panning) {
      const height = Math.max(rendererRef.current?.backingSize.cssHeight ?? 0, 1);
      const unitsPerPixel = cameraWorldUnitsPerPixel(activeCamera, height);
      applyCamera(
        panCamera(
          activeCamera,
          -horizontalPixels * unitsPerPixel,
          verticalPixels * unitsPerPixel,
        ),
      );
    } else {
      applyCamera(orbitCamera(activeCamera, horizontalPixels * 0.008, -verticalPixels * 0.008));
    }
  };

  const finishPointer = (event: PointerEvent<HTMLCanvasElement>) => {
    const sample = pointersRef.current.get(event.pointerId);
    const activeCamera = cameraRef.current;
    if (
      sample !== undefined &&
      activeCamera !== undefined &&
      sample.button === 0 &&
      Math.hypot(event.clientX - sample.startX, event.clientY - sample.startY) <= 4
    ) {
      const bounds = event.currentTarget.getBoundingClientRect();
      const ray = cameraRayFromCanvasPoint(
        activeCamera,
        event.clientX - bounds.left,
        event.clientY - bounds.top,
        bounds.width,
        bounds.height,
      );
      const hit = pickNearestVisibleBody(
        ray,
        bodiesRef.current.map((body) => ({
          bodyId: body.bodyId,
          mesh: body.mesh,
          visible: bodyVisibility[body.bodyId] ?? true,
        })),
      );
      onSelectBodyRef.current(hit?.bodyId);
    }
    pointersRef.current.delete(event.pointerId);
    pinchDistanceRef.current = undefined;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
  };

  const handleWheel = useCallback((event: globalThis.WheelEvent) => {
    const activeCamera = cameraRef.current;
    if (!activeCamera || !interactionEnabledRef.current) return;
    event.preventDefault();
    const delta = Math.max(-500, Math.min(500, event.deltaY));
    applyCamera(zoomCamera(activeCamera, Math.exp(delta * 0.0015)));
  }, [applyCamera]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return undefined;
    canvas.addEventListener('wheel', handleWheel, { passive: false });
    return () => canvas.removeEventListener('wheel', handleWheel);
  }, [handleWheel]);

  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (rendererState.status !== 'ready' || evaluation.status !== 'ready') return;
    const activeCamera = cameraRef.current ?? DEFAULT_CAMERA_STATE;
    let next: CameraState | undefined;
    const panStep = cameraWorldUnitsPerPixel(activeCamera, Math.max(containerRef.current?.clientHeight ?? 0, 1)) * 24;
    if (event.shiftKey && event.key === 'ArrowLeft') next = panCamera(activeCamera, -panStep, 0);
    else if (event.shiftKey && event.key === 'ArrowRight') next = panCamera(activeCamera, panStep, 0);
    else if (event.shiftKey && event.key === 'ArrowUp') next = panCamera(activeCamera, 0, panStep);
    else if (event.shiftKey && event.key === 'ArrowDown') next = panCamera(activeCamera, 0, -panStep);
    else if (event.key === 'ArrowLeft') next = orbitCamera(activeCamera, -0.08, 0);
    else if (event.key === 'ArrowRight') next = orbitCamera(activeCamera, 0.08, 0);
    else if (event.key === 'ArrowUp') next = orbitCamera(activeCamera, 0, 0.08);
    else if (event.key === 'ArrowDown') next = orbitCamera(activeCamera, 0, -0.08);
    else if (event.key === '+' || event.key === '=') next = zoomCamera(activeCamera, 0.85);
    else if (event.key === '-') next = zoomCamera(activeCamera, 1.18);
    else if (event.key === 'Home' || event.key === '0' || event.key.toLowerCase() === 'f') {
      event.preventDefault();
      fitModel();
      return;
    } else if (event.key.toLowerCase() === 's' && selectedBounds !== undefined) {
      event.preventDefault();
      fitSelected();
      return;
    }
    if (!next) return;
    event.preventDefault();
    applyCamera(next);
  };

  return (
    <section className="canvas-region solid-viewport" hidden={hidden} aria-label="Engine mesh viewport">
      <div className="sub-toolbar" role="toolbar" aria-label="Solid camera controls">
        <button type="button" onClick={fitModel} disabled={!interactionEnabled} aria-label="Fit model">
          Fit all
        </button>
        <button
          type="button"
          onClick={fitSelected}
          disabled={!interactionEnabled || selectedBounds === undefined}
          aria-label="Fit selected body"
        >
          Fit selected
        </button>
        <button type="button" onClick={fitModel} disabled={!interactionEnabled} aria-label="Reset camera">
          Reset
        </button>
        <button
          type="button"
          disabled={!interactionEnabled}
          onClick={() => cameraRef.current && applyCamera(zoomCamera(cameraRef.current, 0.85))}
          aria-label="Zoom in"
        >
          +
        </button>
        <button
          type="button"
          disabled={!interactionEnabled}
          onClick={() => cameraRef.current && applyCamera(zoomCamera(cameraRef.current, 1.18))}
          aria-label="Zoom out"
        >
          −
        </button>
      </div>
      <div
        ref={containerRef}
        className="solid-canvas-container"
        tabIndex={0}
        onKeyDown={handleKeyDown}
        aria-label="Interactive three-dimensional engine mesh"
        aria-describedby="solid-viewport-instructions"
      >
        <canvas
          ref={canvasRef}
          className={`viewport-canvas solid-canvas ${
            interactionEnabled
              ? 'interaction-enabled'
              : ''
          }`}
          tabIndex={-1}
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={finishPointer}
          onPointerCancel={finishPointer}
          aria-label="WebGL2 rendering of evaluated versioned final bodies"
        >
          WebGL2 canvas rendering is unavailable in this browser.
        </canvas>
        {rendererState.status === 'unavailable' || rendererState.status === 'error' ? (
          <div className="viewport-overlay error" role="alert">
            <strong>{rendererState.code}</strong>
            <span>{rendererState.message}</span>
          </div>
        ) : evaluation.status === 'loading' ? (
          <div className="viewport-overlay" role="status">Evaluating generated-WASM geometry…</div>
        ) : evaluation.status === 'empty' ? (
          <div className="viewport-overlay">Create an extrusion to render an engine mesh.</div>
        ) : evaluation.status === 'unsupported' || evaluation.status === 'error' ? (
          <div className="viewport-overlay error" role="alert">
            <strong>{evaluation.error.code}</strong>
            <span>{evaluation.error.message}</span>
          </div>
        ) : null}
      </div>
      {pixelEvidenceEnabled ? (
        <span
          ref={pixelEvidenceRef}
          className="visually-hidden"
          data-testid="solid-pixel-evidence"
          data-sequence="0"
          data-width="0"
          data-height="0"
          data-non-background-pixels="0"
          data-checksum="2166136261"
        >
          Pixel evidence 0: 0 non-background.
        </span>
      ) : null}
      <p id="solid-viewport-instructions" className="viewport-instructions">
        Drag to orbit. Shift-drag or middle-drag to pan. Wheel or pinch to zoom. Arrow keys orbit;
        Shift+Arrow pans; +/− zoom; Home, 0, or F fits all visible bodies; S fits the selected body.
      </p>
    </section>
  );
}
