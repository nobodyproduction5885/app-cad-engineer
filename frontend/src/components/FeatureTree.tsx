import { useMemo, useState } from 'react';
import {
  sketchEditorActionState,
  type LoadedSketchIdentity,
} from '../workspace/sketch-editor';
import type { SketchProfileDiagnostic } from '../sketch/sketch-types';
import { booleanProfileEligibility } from '../sketch/sketch-profile-diagnostics';
import type { ExtrudeOperationV2 } from '../engine/cad-contract';
import type { EngineEvaluationState, WorkspaceNodeV2 } from '../workspace/workspace-types';
import { FeatureDialog } from './FeatureDialog';

interface FeatureTreeProps {
  className?: string;
  nodes: WorkspaceNodeV2[];
  selectedNodeId?: string;
  activeSketchId?: string;
  bodyVisibility: Readonly<Record<string, boolean>>;
  evaluation: EngineEvaluationState;
  statusMessage?: string;
  errorMessage?: string;
  loadedSketchIdentity?: LoadedSketchIdentity;
  sketchEntityCount: number;
  sketchCommitPending: boolean;
  profileDiagnostic: SketchProfileDiagnostic;
  onSelect: (nodeId: string) => void;
  onCommitViewportSketch: () => void;
  onLoadSketch: (nodeId: string) => void;
  onCreateExtrude: (
    sketchId: string,
    distance: number,
    operation: ExtrudeOperationV2,
    targetBodyId?: string,
  ) => Promise<void>;
  onNewSketch: () => void;
  onRenameNode: (nodeId: string, name: string) => Promise<void>;
  onDeleteNode: (nodeId: string, cascade: boolean) => Promise<void>;
  onReorderNode: (nodeId: string, targetIndex: number) => Promise<void>;
  onToggleBodyVisibility: (bodyId: string, visible: boolean) => void;
  onUndoGraph: () => Promise<void>;
  onRedoGraph: () => Promise<void>;
  onClearWorkspace: () => void;
}

function evaluationLabel(evaluation: EngineEvaluationState): string {
  switch (evaluation.status) {
    case 'empty':
      return 'Engine idle — save a sketch and create an extrusion.';
    case 'loading':
      return `Evaluating document (request ${evaluation.requestSequence})…`;
    case 'ready':
      return evaluation.result.type === 'document-evaluated'
        ? `Document ready from request ${evaluation.requestSequence}: ${evaluation.result.bodies.length} bodies and ${evaluation.result.bodies.reduce((total, body) => total + body.mesh.diagnostics.triangleCount, 0)} triangles.`
        : `Engine mesh ready from request ${evaluation.requestSequence}: ${evaluation.result.mesh.diagnostics.triangleCount} triangles.`;
    case 'unsupported':
      return `Request ${evaluation.requestSequence} unsupported: ${evaluation.error.code} — ${evaluation.error.message}`;
    case 'error':
      return `Request ${evaluation.requestSequence} failed: ${evaluation.error.code} — ${evaluation.error.message}`;
  }
}

export function FeatureTree({
  className = '',
  nodes,
  selectedNodeId,
  activeSketchId,
  bodyVisibility,
  evaluation,
  statusMessage,
  errorMessage,
  loadedSketchIdentity,
  sketchEntityCount,
  sketchCommitPending,
  profileDiagnostic,
  onSelect,
  onCommitViewportSketch,
  onLoadSketch,
  onCreateExtrude,
  onNewSketch,
  onRenameNode,
  onDeleteNode,
  onReorderNode,
  onToggleBodyVisibility,
  onUndoGraph,
  onRedoGraph,
  onClearWorkspace,
}: FeatureTreeProps) {
  const [dialogOpen, setDialogOpen] = useState(false);
  const selectedNode = nodes.find((node) => node.id === selectedNodeId);
  const hasSketch = nodes.some((node) => node.type === 'sketch');
  const profileReady = profileDiagnostic.code === 'supported-closed-line-loop'
    || profileDiagnostic.code === 'supported-profile-region';
  const canLoadSketch = selectedNode?.type === 'sketch';
  const sketchAction = sketchEditorActionState(
    nodes,
    loadedSketchIdentity,
    sketchEntityCount,
  );
  const featureLabels: Record<ExtrudeOperationV2, string> = {
    'new-body': 'New body',
    join: 'Join',
    cut: 'Cut',
  };
  const dialogOptions = useMemo(() => {
    const sketchNodes = nodes.filter((node) => node.type === 'sketch');
    const sketchesById = new Map(sketchNodes.map((node) => [node.id, node]));
    const eligibilityBySketchId = new Map(
      sketchNodes.map((node) => [
        node.id,
        booleanProfileEligibility(node.data.document.sketches[0]),
      ]),
    );
    return {
      sketches: sketchNodes.map((node) => {
        const eligibility = eligibilityBySketchId.get(node.id)!;
        return {
          id: node.id,
          name: node.name,
          booleanEligible: eligibility.eligible,
          ...(eligibility.eligible ? {} : { eligibilityReason: eligibility.reason }),
        };
      }),
      bodies: nodes
        .filter((node) => node.type === 'feature' && node.data.operation === 'new-body')
        .map((node) => {
          const lineage = nodes.filter(
            (candidate) => candidate.type === 'feature' && (
              candidate.id === node.id || candidate.data.targetBodyId === node.id
            ),
          );
          const ineligible = lineage.find((feature) => {
            const source = sketchesById.get(feature.data.sketchId);
            return source === undefined
              || !eligibilityBySketchId.get(source.id)?.eligible;
          });
          const eligibility = ineligible === undefined
            ? undefined
            : eligibilityBySketchId.get(ineligible.data.sketchId);
          return {
            id: node.id,
            name: node.name,
            eligible: ineligible === undefined,
            ...(ineligible === undefined
              ? {}
              : {
                  reason: eligibility?.reason
                    ?? `Lineage feature '${ineligible.id}' has no supported source sketch.`,
                }),
          };
        }),
    };
  }, [nodes]);

  return (
    <section className={`feature-tree ${className}`} aria-labelledby="feature-tree-heading">
      <div className="feature-tree-header">
        <h2 id="feature-tree-heading">Feature tree</h2>
        <div className="feature-tree-actions">
          <button type="button" onClick={onNewSketch}>New sketch</button>
          <button
            type="button"
            onClick={onCommitViewportSketch}
            disabled={sketchAction.disabled || sketchCommitPending}
            title={sketchCommitPending ? 'Sketch update is in progress.' : sketchAction.title}
            aria-busy={sketchCommitPending}
          >
            {sketchCommitPending
              ? sketchAction.operation === 'save'
                ? 'Saving…'
                : 'Updating…'
              : sketchAction.label}
          </button>
          <button
            type="button"
            onClick={() => canLoadSketch && onLoadSketch(selectedNode.id)}
            disabled={!canLoadSketch}
            title={canLoadSketch ? 'Load the selected sketch into the 2D editor' : 'Select a sketch first.'}
          >
            Load sketch
          </button>
          <button
            type="button"
            onClick={() => setDialogOpen(true)}
            disabled={!hasSketch || !profileReady}
            title={
              !hasSketch
                ? 'Save a sketch first.'
                : !profileReady
                    ? `Profile is not extrusion-ready: ${profileDiagnostic.message}`
                    : 'Create an extrusion from the supported closed line loop'
            }
          >
            Extrude
          </button>
          <button type="button" onClick={() => void onUndoGraph()}>Undo graph</button>
          <button type="button" onClick={() => void onRedoGraph()}>Redo graph</button>
        </div>
      </div>

      <div className="feature-tree-status" aria-live="polite" aria-atomic="true">
        <p>{evaluationLabel(evaluation)}</p>
        <p>
          Profile readiness: {profileDiagnostic.code} — {profileDiagnostic.message}
        </p>
        {statusMessage === undefined || statusMessage === '' ? null : <p>{statusMessage}</p>}
        {errorMessage === undefined || errorMessage === '' ? null : (
          <p className="form-error" role="alert">{errorMessage}</p>
        )}
      </div>

      <div className="feature-tree-list">
        {nodes.length === 0 ? (
          <div className="feature-tree-empty">
            <p>Draw a closed line profile in Sketch mode, then save it.</p>
          </div>
        ) : (
          <ul aria-label="Workspace nodes">
            {nodes.map((node, index) => {
              const selected = node.id === selectedNodeId;
              return (
                <li key={node.id}>
                  <button
                    type="button"
                    className={selected ? 'selected' : ''}
                    aria-pressed={selected}
                    onClick={() => onSelect(node.id)}
                  >
                    <span className="feature-icon" aria-hidden="true">
                      {node.type === 'sketch' ? '⌁' : '◇'}
                    </span>
                    <span className="feature-name">{node.name}</span>
                    {node.type === 'sketch' && node.id === activeSketchId ? (
                      <span className="feature-kind">Active editor</span>
                    ) : null}
                    <span className="feature-kind">
                      {node.type === 'sketch' ? 'Sketch' : featureLabels[node.data.operation]}
                    </span>
                    {node.dependencies.length === 0 ? null : (
                      <span className="feature-dependencies">
                        depends on {node.dependencies.join(' · ')}
                      </span>
                    )}
                  </button>
                  {node.type === 'feature' && node.data.operation === 'new-body' ? (
                    <label>
                      <input
                        type="checkbox"
                        checked={bodyVisibility[node.id] ?? true}
                        onChange={(event) => onToggleBodyVisibility(node.id, event.target.checked)}
                      />
                      Visible
                    </label>
                  ) : null}
                  <div className="node-actions" role="group" aria-label={`Actions for ${node.name}`}>
                    <button
                      type="button"
                      onClick={() => {
                        const name = window.prompt('New node name', node.name);
                        if (name !== null) void onRenameNode(node.id, name);
                      }}
                    >
                      Rename
                    </button>
                    <button
                      type="button"
                      disabled={index === 0}
                      onClick={() => void onReorderNode(node.id, index - 1)}
                    >
                      Move up
                    </button>
                    <button
                      type="button"
                      disabled={index === nodes.length - 1}
                      onClick={() => void onReorderNode(node.id, index + 1)}
                    >
                      Move down
                    </button>
                    <button
                      type="button"
                      className="danger-button"
                      onClick={() => {
                        const cascade = node.type === 'sketch' || (
                          node.type === 'feature' &&
                          nodes.some((candidate) =>
                            candidate.type === 'feature' && candidate.data.targetBodyId === node.id,
                          )
                        );
                        const confirmed = window.confirm(
                          cascade
                            ? `Delete '${node.name}' and all dependent extrusion bodies?`
                            : `Delete '${node.name}'?`,
                        );
                        if (confirmed) void onDeleteNode(node.id, cascade);
                      }}
                    >
                      Delete
                    </button>
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </div>

      <div className="feature-tree-footer">
        <button type="button" className="danger-button" onClick={onClearWorkspace}>
          Clear Workspace
        </button>
        <p>Clears validated local input and camera state after confirmation.</p>
      </div>

      <FeatureDialog
        isOpen={dialogOpen}
        onClose={() => setDialogOpen(false)}
        sketches={dialogOptions.sketches}
        bodies={dialogOptions.bodies}
        initialSketchId={
          selectedNode?.type === 'sketch' ? selectedNode.id : activeSketchId
        }
        onConfirm={onCreateExtrude}
      />
    </section>
  );
}
