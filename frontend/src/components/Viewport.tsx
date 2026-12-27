import { useState } from 'react';
import type { CameraState } from '../rendering/camera';
import type { SketchEditorController } from '../sketch/sketch-editor-controller';
import type { EngineEvaluationState, ViewportMode } from '../workspace/workspace-types';
import { SketchViewport } from './SketchViewport';
import { SolidViewport, type SolidRendererState } from './SolidViewport';

interface ViewportProps {
  className?: string;
  mode: ViewportMode;
  evaluation: EngineEvaluationState;
  camera?: CameraState;
  onModeChange: (mode: ViewportMode) => void;
  onCameraChange: (camera: CameraState) => void;
  sketchController: SketchEditorController;
  bodyVisibility: Readonly<Record<string, boolean>>;
  selectedBodyId?: string;
  onSelectBody: (bodyId?: string) => void;
}

function evaluationStatus(evaluation: EngineEvaluationState): string {
  switch (evaluation.status) {
    case 'empty':
      return 'No engine mesh is available.';
    case 'loading':
      return `Generated-WASM evaluation request ${evaluation.requestSequence} is loading.`;
    case 'ready':
      if (evaluation.result.type === 'document-evaluated') {
        const vertices = evaluation.result.bodies.reduce(
          (total, body) => total + body.mesh.diagnostics.vertexCount,
          0,
        );
        const triangles = evaluation.result.bodies.reduce(
          (total, body) => total + body.mesh.diagnostics.triangleCount,
          0,
        );
        return `Generated-WASM document ready: ${evaluation.result.bodies.length} bodies, ${vertices} vertices, and ${triangles} triangles.`;
      }
      return `Generated-WASM engine mesh ready: ${evaluation.result.mesh.diagnostics.vertexCount} vertices and ${evaluation.result.mesh.diagnostics.triangleCount} triangles.`;
    case 'unsupported':
      return `Unsupported operation: ${evaluation.error.code}.`;
    case 'error':
      return `Engine evaluation error: ${evaluation.error.code}.`;
  }
}

export function Viewport({
  className = '',
  mode,
  evaluation,
  camera,
  onModeChange,
  onCameraChange,
  sketchController,
  bodyVisibility,
  selectedBodyId,
  onSelectBody,
}: ViewportProps) {
  const [rendererState, setRendererState] = useState<SolidRendererState>({ status: 'initializing' });

  return (
    <section className={`viewport ${className}`} aria-label="CAD viewport">
        <div className="viewport-toolbar" role="toolbar" aria-label="Viewport mode">
          <button
            type="button"
            className={mode === 'solid' ? 'active' : ''}
            onClick={() => onModeChange('solid')}
            aria-pressed={mode === 'solid'}
          >
            Engine mesh
          </button>
          <button
            type="button"
            className={mode === 'sketch' ? 'active' : ''}
            onClick={() => onModeChange('sketch')}
            aria-pressed={mode === 'sketch'}
          >
            Sketch
          </button>
          <span className="viewport-mode-note">
            {mode === 'solid' ? 'WebGL2 · versioned final bodies' : '2D canvas · authored sketch source'}
          </span>
        </div>

        <div className="viewport-stage">
          <SketchViewport
            hidden={mode !== 'sketch'}
            controller={sketchController}
          />
          <SolidViewport
            hidden={mode !== 'solid'}
            evaluation={evaluation}
            camera={camera}
            onCameraChange={onCameraChange}
            bodyVisibility={bodyVisibility}
            selectedBodyId={selectedBodyId}
            onSelectBody={onSelectBody}
            onRendererStateChange={setRendererState}
          />
        </div>

        <div className="viewport-status" role="status" aria-live="polite">
          <span>{evaluationStatus(evaluation)}</span>
          <span>
            Renderer: {rendererState.status}
            {rendererState.status === 'unavailable' || rendererState.status === 'error'
              ? ` (${rendererState.code})`
              : ''}
          </span>
        </div>
    </section>
  );
}
