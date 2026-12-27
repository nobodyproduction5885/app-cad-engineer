import { useEffect, useState, type FormEvent } from 'react';
import type { SketchConstraintV6, SketchEntityV1 } from '../engine/cad-contract';
import { formatEditableAngleDegrees } from '../sketch/sketch-constraint-annotations';
import {
  lineLength,
  type ArcNumericEdit,
  type CircleNumericEdit,
  type LineNumericEdit,
} from '../sketch/sketch-editor-controller';
import type { SketchEditorSnapshot } from '../sketch/sketch-types';
import type {
  EngineEvaluationState,
  SolverEvaluationState,
  WorkspaceNodeV2,
} from '../workspace/workspace-types';

interface PropertiesPanelProps {
  selectedNode?: WorkspaceNodeV2;
  evaluation: EngineEvaluationState;
  solver: SolverEvaluationState;
  sketchEditor: SketchEditorSnapshot;
  onDistanceChange: (featureId: string, distance: number) => Promise<void>;
  onEditLine: (entityId: string, edit: LineNumericEdit) => boolean;
  onEditCircle: (entityId: string, edit: CircleNumericEdit) => boolean;
  onEditArc: (entityId: string, edit: ArcNumericEdit) => boolean;
  onDeleteSketchSelection: () => boolean;
  onEditDistanceConstraint: (constraintId: string, value: number) => boolean;
  onEditFixedPointConstraint: (
    constraintId: string,
    position: { x: number; y: number },
  ) => boolean;
  onEditAngleConstraint: (constraintId: string, valueRadians: number) => boolean;
  onEditRadialDimensionConstraint: (constraintId: string, value: number) => boolean;
  onDeleteConstraint: (constraintId: string) => boolean;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function finiteInput(value: string, label: string): number {
  const parsed = value.trim() === '' ? Number.NaN : Number(value);
  if (!Number.isFinite(parsed)) throw new RangeError(`${label} must be a finite number.`);
  return parsed;
}

function EvaluationDetails({
  evaluation,
  featureId,
}: {
  evaluation: EngineEvaluationState;
  featureId: string;
}) {
  if (evaluation.status === 'empty') {
    return <p className="panel-muted">No engine evaluation has run.</p>;
  }
  if (evaluation.status === 'loading') {
    return <p className="panel-muted">Evaluating request {evaluation.requestSequence}…</p>;
  }
  if (evaluation.status === 'unsupported' || evaluation.status === 'error') {
    return (
      <div className={`structured-error ${evaluation.status}`} role="alert">
        <strong>{evaluation.error.code}</strong>
        <span>{evaluation.error.message}</span>
        {evaluation.error.path === undefined ? null : <code>Path: {evaluation.error.path}</code>}
        {evaluation.error.referenceId === undefined ? null : (
          <code>Reference: {evaluation.error.referenceId}</code>
        )}
      </div>
    );
  }
  const geometry = evaluation.result.type === 'document-evaluated'
    ? evaluation.result.bodies.find((body) =>
        'appliedFeatureIds' in body
          ? body.appliedFeatureIds.includes(featureId)
          : body.featureId === featureId,
      )
    : evaluation.result.featureId === featureId
      ? evaluation.result
      : undefined;
  if (geometry === undefined) {
    return <p className="panel-muted">The selected feature has no current engine result.</p>;
  }

  const { mesh, solid } = geometry;
  const profile = 'profile' in geometry ? geometry.profile : undefined;
  const tessellation = 'tessellation' in geometry ? geometry.tessellation : undefined;
  const lineage = 'appliedFeatureIds' in geometry ? geometry : undefined;
  return (
    <dl className="metrics-grid">
      <div><dt>Volume</dt><dd>{solid.volume} mm³</dd></div>
      <div><dt>Surface area</dt><dd>{solid.surfaceArea} mm²</dd></div>
      <div className="metrics-wide">
        <dt>Bounds</dt>
        <dd>{solid.boundingBox.min.join(', ')} → {solid.boundingBox.max.join(', ')} mm</dd>
      </div>
      {profile === undefined ? <>
        <div><dt>Topology vertices</dt><dd>{'topologyVertexCount' in solid ? solid.topologyVertexCount : '—'}</dd></div>
        <div><dt>Topology edges</dt><dd>{'topologyEdgeCount' in solid ? solid.topologyEdgeCount : '—'}</dd></div>
      </> : <>
        <div><dt>Profile area</dt><dd>{profile.area} mm²</dd></div>
        <div><dt>Boundary perimeter</dt><dd>{profile.totalPerimeter} mm</dd></div>
        <div><dt>Loops / holes</dt><dd>{profile.loopCount} / {profile.holeCount}</dd></div>
        <div><dt>Lines / arcs / circles</dt><dd>{profile.lineEdgeCount} / {profile.arcEdgeCount} / {profile.fullCircleCount}</dd></div>
      </>}
      <div><dt>Faces</dt><dd>{solid.faceCount}</dd></div>
      <div><dt>Triangles</dt><dd>{mesh.diagnostics.triangleCount}</dd></div>
      {tessellation === undefined ? null : <>
        <div><dt>Tessellated vertices</dt><dd>{tessellation.tessellatedVertexCount}</dd></div>
        <div><dt>Chord tolerance</dt><dd>{tessellation.chordalToleranceMm} mm</dd></div>
      </>}
      {lineage === undefined ? null : <>
        <div className="metrics-wide"><dt>Stable body</dt><dd><code>{lineage.bodyId}</code></dd></div>
        <div className="metrics-wide"><dt>Applied history</dt><dd>{lineage.appliedFeatureIds.join(' → ')}</dd></div>
      </>}
      <div><dt>Closed</dt><dd>{solid.closed ? 'Yes' : 'No'}</dd></div>
      <div><dt>Manifold</dt><dd>{solid.manifold ? 'Yes' : 'No'}</dd></div>
    </dl>
  );
}

function ProfileReadiness({ sketchEditor }: { sketchEditor: SketchEditorSnapshot }) {
  const diagnostic = sketchEditor.profileDiagnostic;
  const supported = diagnostic.code === 'supported-closed-line-loop'
    || diagnostic.code === 'supported-profile-region';
  return (
    <div className="profile-readiness">
      <h3>Profile readiness</h3>
      <div className={`diagnostic-card ${supported ? 'supported' : ''}`} role="status">
        <strong>{diagnostic.code}</strong>
        <span>{diagnostic.message}</span>
        {diagnostic.entityId === undefined ? null : <code>Entity: {diagnostic.entityId}</code>}
        {diagnostic.pointRole === undefined ? null : <code>Point: {diagnostic.pointRole}</code>}
        {diagnostic.point === undefined ? null : (
          <code>World: {diagnostic.point.x}, {diagnostic.point.y} mm</code>
        )}
      </div>
      <p className="panel-muted">
        This diagnostic is advisory. Generated WASM remains authoritative when source is submitted.
      </p>
    </div>
  );
}

function SolverDetails({ solver }: { solver: SolverEvaluationState }) {
  if (solver.status === 'empty') {
    return <p className="panel-muted">No constraint solve has run.</p>;
  }
  if (solver.status === 'loading') {
    return <p className="panel-muted">Solving request {solver.requestSequence}…</p>;
  }
  if (solver.status !== 'ready') {
    return (
      <div className={`structured-error ${solver.status}`} role="alert">
        <strong>{solver.error.code}</strong>
        <span>{solver.error.message}</span>
        {solver.error.path === undefined ? null : <code>Path: {solver.error.path}</code>}
        {solver.error.referenceId === undefined ? null : (
          <code>Reference: {solver.error.referenceId}</code>
        )}
      </div>
    );
  }
  const diagnostics = solver.diagnostics;
  return (
    <div className="solver-details" role="status" aria-label="Constraint solver diagnostics">
      <dl className="metrics-grid">
        <div><dt>Classification</dt><dd>{diagnostics.classification}</dd></div>
        <div><dt>Degrees of freedom</dt><dd>{diagnostics.remainingDegreesOfFreedom}</dd></div>
        <div><dt>Numerical rank</dt><dd>{diagnostics.numericalRank}</dd></div>
        <div><dt>Equations</dt><dd>{diagnostics.equationCount}</dd></div>
        <div><dt>Iterations</dt><dd>{diagnostics.iterations}</dd></div>
        <div><dt>Point groups</dt><dd>{diagnostics.pointGroupCount}</dd></div>
        {'scalarGroupCount' in diagnostics ? (
          <div><dt>Radius groups</dt><dd>{diagnostics.scalarGroupCount}</dd></div>
        ) : null}
        {'pointHandleCount' in diagnostics ? <>
          <div><dt>Point handles</dt><dd>{diagnostics.pointHandleCount}</dd></div>
          <div><dt>Topology constraints</dt><dd>{diagnostics.topologyConstraintCount}</dd></div>
          <div><dt>Intrinsic equations</dt><dd>{diagnostics.intrinsicEquationCount}</dd></div>
          <div><dt>User equations</dt><dd>{diagnostics.userEquationCount}</dd></div>
          <div><dt>Solver variables</dt><dd>{diagnostics.activeVariableCount}</dd></div>
        </> : null}
        <div><dt>Maximum residual</dt><dd>{diagnostics.maximumResidual}</dd></div>
      </dl>
      <ul className="constraint-residuals" aria-label="Per-constraint residuals">
        {diagnostics.perConstraintResiduals.map((residual) => (
          <li key={residual.constraintId}>
            <code>{residual.constraintId}</code><span>{residual.residual}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

function NumberField({
  id,
  label,
  value,
  onChange,
  suffix = 'mm',
}: {
  id: string;
  label: string;
  value: string;
  onChange: (value: string) => void;
  suffix?: string;
}) {
  return (
    <div className="property-field">
      <label htmlFor={id}>{label} ({suffix})</label>
      <input
        id={id}
        type="number"
        inputMode="decimal"
        step="any"
        value={value}
        onChange={(event) => onChange(event.target.value)}
      />
    </div>
  );
}

interface EntityFormValues {
  first: string;
  second: string;
  third: string;
  fourth: string;
  fifth: string;
}

function entityFormValues(entity: SketchEntityV1): EntityFormValues {
  if (entity.type === 'line') {
    return {
      first: String(entity.start.x),
      second: String(entity.start.y),
      third: String(entity.end.x),
      fourth: String(entity.end.y),
      fifth: String(lineLength(entity)),
    };
  }
  if (entity.type === 'circle') {
    return {
      first: String(entity.center.x),
      second: String(entity.center.y),
      third: String(entity.radius),
      fourth: '',
      fifth: '',
    };
  }
  return {
    first: String(entity.center.x),
    second: String(entity.center.y),
    third: String(entity.radius),
    fourth: String(entity.startAngle * 180 / Math.PI),
    fifth: String(entity.endAngle * 180 / Math.PI),
  };
}

function SketchEntityProperties({
  entity,
  onEditLine,
  onEditCircle,
  onEditArc,
  onDelete,
}: {
  entity: SketchEntityV1;
  onEditLine: PropertiesPanelProps['onEditLine'];
  onEditCircle: PropertiesPanelProps['onEditCircle'];
  onEditArc: PropertiesPanelProps['onEditArc'];
  onDelete: () => boolean;
}) {
  const [values, setValues] = useState(() => entityFormValues(entity));
  const [formError, setFormError] = useState('');
  const [formStatus, setFormStatus] = useState('');

  const updateValue = (key: keyof EntityFormValues, value: string) => {
    setValues((current) => ({ ...current, [key]: value }));
  };

  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setFormError('');
    setFormStatus('');
    try {
      let changed: boolean;
      if (entity.type === 'line') {
        const requestedLength = finiteInput(values.fifth, 'Length');
        const currentLength = lineLength(entity);
        changed = onEditLine(entity.id, {
          startX: finiteInput(values.first, 'Start X'),
          startY: finiteInput(values.second, 'Start Y'),
          endX: finiteInput(values.third, 'End X'),
          endY: finiteInput(values.fourth, 'End Y'),
          ...(requestedLength === currentLength ? {} : { length: requestedLength }),
        });
      } else if (entity.type === 'circle') {
        changed = onEditCircle(entity.id, {
          centerX: finiteInput(values.first, 'Center X'),
          centerY: finiteInput(values.second, 'Center Y'),
          radius: finiteInput(values.third, 'Radius'),
        });
      } else {
        changed = onEditArc(entity.id, {
          centerX: finiteInput(values.first, 'Center X'),
          centerY: finiteInput(values.second, 'Center Y'),
          radius: finiteInput(values.third, 'Radius'),
          startAngle: finiteInput(values.fourth, 'Start angle') * Math.PI / 180,
          endAngle: finiteInput(values.fifth, 'End angle') * Math.PI / 180,
        });
      }
      setFormStatus(changed ? 'Geometry updated in one sketch transaction.' : 'Geometry is unchanged.');
    } catch (error: unknown) {
      setFormError(errorMessage(error));
    }
  };

  const handleDelete = () => {
    setFormError('');
    setFormStatus('');
    try {
      setFormStatus(onDelete() ? 'Selected geometry deleted.' : 'No selected geometry was deleted.');
    } catch (error: unknown) {
      setFormError(errorMessage(error));
    }
  };

  return (
    <section className="entity-properties" aria-labelledby="entity-properties-heading">
      <h3 id="entity-properties-heading">{entity.type} geometry</h3>
      <dl className="identity-list">
        <div><dt>Entity ID</dt><dd><code>{entity.id}</code></dd></div>
        <div><dt>Persistent units</dt><dd>millimeters</dd></div>
      </dl>
      <form onSubmit={handleSubmit} noValidate>
        <div className="property-grid">
          {entity.type === 'line' ? (
            <>
              <NumberField id="line-start-x" label="Start X" value={values.first} onChange={(value) => updateValue('first', value)} />
              <NumberField id="line-start-y" label="Start Y" value={values.second} onChange={(value) => updateValue('second', value)} />
              <NumberField id="line-end-x" label="End X" value={values.third} onChange={(value) => updateValue('third', value)} />
              <NumberField id="line-end-y" label="End Y" value={values.fourth} onChange={(value) => updateValue('fourth', value)} />
              <NumberField id="line-length" label="Length" value={values.fifth} onChange={(value) => updateValue('fifth', value)} />
              <p className="field-help property-field-wide">Length edits anchor the start point and preserve direction.</p>
            </>
          ) : entity.type === 'circle' ? (
            <>
              <NumberField id="circle-center-x" label="Center X" value={values.first} onChange={(value) => updateValue('first', value)} />
              <NumberField id="circle-center-y" label="Center Y" value={values.second} onChange={(value) => updateValue('second', value)} />
              <NumberField id="circle-radius" label="Radius" value={values.third} onChange={(value) => updateValue('third', value)} />
            </>
          ) : (
            <>
              <NumberField id="arc-center-x" label="Center X" value={values.first} onChange={(value) => updateValue('first', value)} />
              <NumberField id="arc-center-y" label="Center Y" value={values.second} onChange={(value) => updateValue('second', value)} />
              <NumberField id="arc-radius" label="Radius" value={values.third} onChange={(value) => updateValue('third', value)} />
              <NumberField id="arc-start-angle" label="Start angle" suffix="degrees" value={values.fourth} onChange={(value) => updateValue('fourth', value)} />
              <NumberField id="arc-end-angle" label="End angle" suffix="degrees" value={values.fifth} onChange={(value) => updateValue('fifth', value)} />
              <p className="field-help property-field-wide">Angles display as degrees and persist as radians.</p>
            </>
          )}
        </div>
        <div className="property-actions">
          <button type="submit">Apply geometry</button>
          <button type="button" className="danger-button" onClick={handleDelete}>Delete</button>
        </div>
      </form>
      {formError === '' ? null : <p className="form-error" role="alert">{formError}</p>}
      {formStatus === '' ? null : <p className="form-status" role="status">{formStatus}</p>}
    </section>
  );
}

function ConstraintProperties({
  constraint,
  onEditDistance,
  onEditFixedPoint,
  onEditAngle,
  onEditRadial,
  onDelete,
}: {
  constraint: SketchConstraintV6;
  onEditDistance: PropertiesPanelProps['onEditDistanceConstraint'];
  onEditFixedPoint: PropertiesPanelProps['onEditFixedPointConstraint'];
  onEditAngle: PropertiesPanelProps['onEditAngleConstraint'];
  onEditRadial: PropertiesPanelProps['onEditRadialDimensionConstraint'];
  onDelete: PropertiesPanelProps['onDeleteConstraint'];
}) {
  const originalAngleDegreesText = constraint.type === 'angle'
    ? formatEditableAngleDegrees(constraint.value)
    : undefined;
  const [first, setFirst] = useState(() => {
    if (constraint.type === 'distance') return String(constraint.value);
    if (constraint.type === 'fixed-point') return String(constraint.position.x);
    if (constraint.type === 'angle') return originalAngleDegreesText as string;
    if (constraint.type === 'radial-dimension') return String(constraint.value);
    return '';
  });
  const [second, setSecond] = useState(
    constraint.type === 'fixed-point' ? String(constraint.position.y) : '',
  );
  const [formError, setFormError] = useState('');
  const [formStatus, setFormStatus] = useState('');

  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setFormError('');
    setFormStatus('');
    try {
      if (constraint.type === 'angle' && first === originalAngleDegreesText) {
        setFormStatus('Constraint is unchanged.');
        return;
      }
      const changed = constraint.type === 'distance'
        ? onEditDistance(constraint.id, finiteInput(first, 'Distance target'))
        : constraint.type === 'fixed-point'
          ? onEditFixedPoint(constraint.id, {
              x: finiteInput(first, 'Fixed X'),
              y: finiteInput(second, 'Fixed Y'),
            })
          : constraint.type === 'angle'
            ? (() => {
                const degrees = finiteInput(first, 'Angle target');
                if (degrees <= -180 || degrees >= 180) {
                  throw new RangeError('Angle target must be strictly between -180 and 180 degrees.');
                }
                return onEditAngle(constraint.id, degrees * Math.PI / 180);
              })()
            : constraint.type === 'radial-dimension'
              ? onEditRadial(constraint.id, finiteInput(first, 'Radial dimension target'))
            : false;
      setFormStatus(changed ? 'Constraint updated in one sketch transaction.' : 'Constraint is unchanged.');
    } catch (error: unknown) {
      setFormError(errorMessage(error));
    }
  };

  const referenceText = constraint.type === 'point-on-line'
    ? `${constraint.point.entityId}.${constraint.point.point} on infinite line ${constraint.lineId}`
    : constraint.type === 'point-on-circle'
      ? `${constraint.point.entityId}.${constraint.point.point} on full circle ${constraint.circleId}`
    : constraint.type === 'distance' || constraint.type === 'coincident' || constraint.type === 'tangent'
    ? `${constraint.first.entityId}.${constraint.first.point} → ${constraint.second.entityId}.${constraint.second.point}`
    : constraint.type === 'fixed-point'
      ? `${constraint.point.entityId}.${constraint.point.point}`
      : constraint.type === 'horizontal' || constraint.type === 'vertical'
        ? constraint.lineId
        : constraint.type === 'parallel'
          || constraint.type === 'perpendicular'
          || constraint.type === 'equal-length'
          || constraint.type === 'angle'
          ? `${constraint.firstLineId} → ${constraint.secondLineId}`
          : constraint.type === 'radial-dimension'
            ? constraint.curveId
            : `${constraint.firstCurveId} → ${constraint.secondCurveId}`;
  const editable = constraint.type === 'distance'
    || constraint.type === 'fixed-point'
    || constraint.type === 'angle'
    || constraint.type === 'radial-dimension';

  return (
    <section className="entity-properties" aria-labelledby="constraint-properties-heading">
      <h3 id="constraint-properties-heading">{constraint.type} constraint</h3>
      <dl className="identity-list">
        <div><dt>Constraint ID</dt><dd><code>{constraint.id}</code></dd></div>
        <div><dt>References</dt><dd><code>{referenceText}</code></dd></div>
      </dl>
      <form onSubmit={handleSubmit} noValidate>
        <div className="property-grid">
          {constraint.type === 'distance' ? (
            <NumberField
              id="constraint-distance-target"
              label="Distance target"
              value={first}
              onChange={setFirst}
            />
          ) : constraint.type === 'fixed-point' ? (
            <>
              <NumberField id="constraint-fixed-x" label="Fixed X" value={first} onChange={setFirst} />
              <NumberField id="constraint-fixed-y" label="Fixed Y" value={second} onChange={setSecond} />
            </>
          ) : constraint.type === 'angle' ? (
            <>
              <NumberField id="constraint-angle-target" label="Directed angle target" suffix="degrees" value={first} onChange={setFirst} />
              <p className="field-help property-field-wide">Degrees are converted once and persisted as radians. Valid range: -180 to 180, exclusive.</p>
            </>
          ) : constraint.type === 'radial-dimension' ? (
            <NumberField
              id="constraint-radial-target"
              label={constraint.mode === 'radius' ? 'Radius target' : 'Diameter target'}
              value={first}
              onChange={setFirst}
            />
          ) : (
            <p className="field-help property-field-wide">This geometric relation has no numeric target.</p>
          )}
        </div>
        <div className="property-actions">
          {editable ? <button type="submit">Apply constraint</button> : null}
          <button
            type="button"
            className="danger-button"
            onClick={() => setFormStatus(onDelete(constraint.id) ? 'Constraint deleted.' : 'Constraint was unchanged.')}
          >
            Delete constraint
          </button>
        </div>
      </form>
      {formError === '' ? null : <p className="form-error" role="alert">{formError}</p>}
      {formStatus === '' ? null : <p className="form-status" role="status">{formStatus}</p>}
    </section>
  );
}

export function PropertiesPanel({
  selectedNode,
  evaluation,
  solver,
  sketchEditor,
  onDistanceChange,
  onEditLine,
  onEditCircle,
  onEditArc,
  onDeleteSketchSelection,
  onEditDistanceConstraint,
  onEditFixedPointConstraint,
  onEditAngleConstraint,
  onEditRadialDimensionConstraint,
  onDeleteConstraint,
}: PropertiesPanelProps) {
  const selectedConstraint = sketchEditor.selectedConstraintId === undefined
    ? undefined
    : sketchEditor.constraints.find(
        (constraint) => constraint.id === sketchEditor.selectedConstraintId,
      );
  const selectedEntityIds = [...new Set(sketchEditor.selection.map((reference) => reference.entityId))];
  const selectedEntity = selectedEntityIds.length === 1
    ? sketchEditor.entities.find((entity) => entity.id === selectedEntityIds[0])
    : undefined;
  const selectedDistance = selectedNode?.type === 'feature' ? selectedNode.data.distance : undefined;
  const [distanceInput, setDistanceInput] = useState(
    selectedDistance === undefined ? '' : String(selectedDistance),
  );
  const [formError, setFormError] = useState('');
  const [formStatus, setFormStatus] = useState('');
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    setDistanceInput(selectedDistance === undefined ? '' : String(selectedDistance));
    setFormError('');
    setFormStatus('');
  }, [selectedNode?.id, selectedDistance]);

  if (selectedConstraint !== undefined) {
    return (
      <section className="properties-panel" aria-labelledby="properties-heading">
        <h2 id="properties-heading">Properties</h2>
        <ConstraintProperties
          key={JSON.stringify(selectedConstraint)}
          constraint={selectedConstraint}
          onEditDistance={onEditDistanceConstraint}
          onEditFixedPoint={onEditFixedPointConstraint}
          onEditAngle={onEditAngleConstraint}
          onEditRadial={onEditRadialDimensionConstraint}
          onDelete={onDeleteConstraint}
        />
        <div className="evaluation-summary">
          <h3>Constraint solver</h3>
          <p className={`evaluation-badge ${solver.status}`}>{solver.status}</p>
          <SolverDetails solver={solver} />
        </div>
        <ProfileReadiness sketchEditor={sketchEditor} />
      </section>
    );
  }

  if (selectedEntity !== undefined) {
    return (
      <section className="properties-panel" aria-labelledby="properties-heading">
        <h2 id="properties-heading">Properties</h2>
        <SketchEntityProperties
          key={JSON.stringify(selectedEntity)}
          entity={selectedEntity}
          onEditLine={onEditLine}
          onEditCircle={onEditCircle}
          onEditArc={onEditArc}
          onDelete={onDeleteSketchSelection}
        />
        <ProfileReadiness sketchEditor={sketchEditor} />
        <SolverDetails solver={solver} />
      </section>
    );
  }

  if (selectedEntityIds.length > 1) {
    return (
      <section className="properties-panel" aria-labelledby="properties-heading">
        <h2 id="properties-heading">Properties</h2>
        <p>{selectedEntityIds.length} sketch entities selected.</p>
        <p className="panel-muted">Drag or use arrow keys to move them as one transaction.</p>
        <button type="button" className="danger-button" onClick={onDeleteSketchSelection}>Delete selected geometry</button>
        <ProfileReadiness sketchEditor={sketchEditor} />
        <SolverDetails solver={solver} />
      </section>
    );
  }

  if (!selectedNode) {
    return (
      <section className="properties-panel" aria-labelledby="properties-heading">
        <h2 id="properties-heading">Properties</h2>
        <p className="panel-muted">Select sketch geometry, a sketch, or an extrusion.</p>
        <ProfileReadiness sketchEditor={sketchEditor} />
        <SolverDetails solver={solver} />
      </section>
    );
  }

  if (selectedNode.type === 'sketch') {
    const source = selectedNode.data.document.sketches.find(
      (candidate) => candidate.id === selectedNode.data.sketchId,
    );
    return (
      <section className="properties-panel" aria-labelledby="properties-heading">
        <h2 id="properties-heading">Properties</h2>
        <dl className="identity-list">
          <div><dt>Name</dt><dd>{selectedNode.name}</dd></div>
          <div><dt>ID</dt><dd><code>{selectedNode.id}</code></dd></div>
          <div><dt>Plane</dt><dd>{source?.plane.toUpperCase() ?? 'Unavailable'}</dd></div>
          <div><dt>Entities</dt><dd>{source?.entities.length ?? 0}</dd></div>
          <div><dt>Editor source</dt><dd>{sketchEditor.sourceIdentity?.id === selectedNode.id ? 'Loaded' : 'Not loaded'}</dd></div>
        </dl>
        <p className="panel-muted">Sketch geometry and constraints persist as validated document-v4 world coordinates.</p>
        <div className="evaluation-summary">
          <h3>Constraint solver</h3>
          <p className={`evaluation-badge ${solver.status}`}>{solver.status}</p>
          <SolverDetails solver={solver} />
        </div>
        <ProfileReadiness sketchEditor={sketchEditor} />
      </section>
    );
  }

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setFormError('');
    setFormStatus('');
    const trimmed = distanceInput.trim();
    const distance = trimmed === '' ? Number.NaN : Number(trimmed);
    if (!Number.isFinite(distance) || distance <= 0) {
      setFormError('Distance must be a positive finite number.');
      return;
    }
    if (distance === selectedNode.data.distance) {
      setFormStatus('Distance is unchanged.');
      return;
    }

    setSubmitting(true);
    try {
      await onDistanceChange(selectedNode.id, distance);
      setFormStatus(`Distance updated to ${distance} mm.`);
    } catch (error: unknown) {
      setFormError(errorMessage(error));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <section className="properties-panel" aria-labelledby="properties-heading">
      <h2 id="properties-heading">Properties</h2>
      <dl className="identity-list">
        <div><dt>Name</dt><dd>{selectedNode.name}</dd></div>
        <div><dt>ID</dt><dd><code>{selectedNode.id}</code></dd></div>
        <div><dt>Sketch</dt><dd><code>{selectedNode.data.sketchId}</code></dd></div>
        <div><dt>Operation</dt><dd>{selectedNode.data.operation}</dd></div>
        {selectedNode.data.targetBodyId === undefined ? null : (
          <div><dt>Target body</dt><dd><code>{selectedNode.data.targetBodyId}</code></dd></div>
        )}
      </dl>

      <form className="distance-form" onSubmit={(event) => void handleSubmit(event)} noValidate>
        <label htmlFor="extrude-distance">Extrusion distance</label>
        <div className="distance-control">
          <input
            id="extrude-distance"
            inputMode="decimal"
            type="number"
            min="0.001"
            step="0.1"
            value={distanceInput}
            onChange={(event) => setDistanceInput(event.target.value)}
            aria-describedby="distance-units distance-help"
            aria-invalid={formError !== ''}
          />
          <span id="distance-units">mm</span>
        </div>
        <p id="distance-help" className="field-help">Positive extrusion is the supported direction.</p>
        <button type="submit" disabled={submitting}>
          {submitting ? 'Evaluating…' : 'Apply distance'}
        </button>
      </form>
      {formError === '' ? null : <p className="form-error" role="alert">{formError}</p>}
      {formStatus === '' ? null : <p className="form-status" role="status">{formStatus}</p>}

      <div className="evaluation-summary">
        <h3>Engine evaluation</h3>
        <p className={`evaluation-badge ${evaluation.status}`}>{evaluation.status}</p>
        <EvaluationDetails evaluation={evaluation} featureId={selectedNode.id} />
      </div>
      <ProfileReadiness sketchEditor={sketchEditor} />
      <div className="evaluation-summary">
        <h3>Constraint solver</h3>
        <p className={`evaluation-badge ${solver.status}`}>{solver.status}</p>
        <SolverDetails solver={solver} />
      </div>
    </section>
  );
}
