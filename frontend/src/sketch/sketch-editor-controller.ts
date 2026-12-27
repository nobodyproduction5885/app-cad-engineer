import type {
  ArcEntityV1,
  CircleEntityV1,
  EntityPointReferenceV1,
  LineEntityV1,
  Point2V1,
  SketchConstraintV6,
  SketchEntityV1,
  SketchV6,
} from '../engine/cad-contract';
import { validateCadDocumentV6 } from '../engine/cad-contract-validation';
import {
  DEFAULT_SKETCH_CAMERA,
  fitCameraToEntities,
  panSketchCamera,
  resetSketchCamera,
  screenToWorld,
  validateSketchCamera,
  validateSketchViewport,
  zoomSketchCameraAtPoint,
} from './sketch-camera';
import {
  circleWithRadius,
  cloneEntities,
  cloneEntity,
  clonePoint,
  lineLength,
  pointsEqual,
  positiveAngleDelta,
  translateEntity,
  withLineLength,
} from './sketch-geometry';
import { hitTestSketch } from './sketch-hit-testing';
import { SketchConstraintIdAllocator } from './sketch-constraint-id-allocator';
import { SketchIdAllocator } from './sketch-id-allocator';
import { diagnoseSketchProfile } from './sketch-profile-diagnostics';
import {
  exactCoincidentLineEndpoints,
  selectedEntityIds,
  updateSketchSelection,
  validateSketchSelection,
} from './sketch-selection';
import { snapWorldPoint } from './sketch-snapping';
import { SketchTransactionHistory, type SketchDocumentState } from './sketch-transactions';
import type {
  SketchCameraState,
  SketchEditorPersistentState,
  SketchEditorSnapshot,
  SketchEditorSourceExport,
  SketchSelectionReference,
  SketchSelectionTarget,
  SketchSourceIdentity,
  SketchTool,
  SketchViewportSize,
} from './sketch-types';

export interface SketchEditorControllerOptions {
  /** Legacy embedding compatibility; the mounted v5 application always uses explicit topology. */
  topologyMode?: 'legacy-exact-lines' | 'explicit';
  entities?: readonly SketchEntityV1[];
  constraints?: readonly SketchConstraintV6[];
  sourceIdentity?: SketchSourceIdentity;
  persistentState?: SketchEditorPersistentState;
  viewport?: SketchViewportSize;
  historyLimit?: number;
  reservedIds?: readonly string[];
}

export interface SketchPointerModifiers {
  additive?: boolean;
  snap?: boolean;
}

export interface SketchPointerEventOptions extends SketchPointerModifiers {
  button?: number;
  shiftKey?: boolean;
  pan?: boolean;
  pointerType?: string;
}

export interface LineNumericEdit {
  startX?: number;
  startY?: number;
  endX?: number;
  endY?: number;
  length?: number;
}

export interface CircleNumericEdit {
  centerX?: number;
  centerY?: number;
  radius?: number;
}

export interface ArcNumericEdit extends CircleNumericEdit {
  startAngle?: number;
  endAngle?: number;
}

interface DragState {
  before: SketchDocumentState;
  baseEntities: SketchEntityV1[];
  startWorld: Point2V1;
  references: SketchSelectionReference[];
  moveEntities: boolean;
}

type Listener = () => void;

const EMPTY_VIEWPORT: SketchViewportSize = { width: 0, height: 0 };

function assertFinitePoint(point: Point2V1, label: string): Point2V1 {
  if (!Number.isFinite(point.x) || !Number.isFinite(point.y)) {
    throw new RangeError(`${label} must be finite.`);
  }
  return { ...point };
}

function validateSourceIdentity(identity: SketchSourceIdentity | undefined): SketchSourceIdentity | undefined {
  if (identity === undefined) return undefined;
  if (identity.id.length === 0 || identity.id.trim() !== identity.id || identity.name.trim().length === 0) {
    throw new RangeError('Sketch source identity must contain a stable ID and name.');
  }
  return { ...identity };
}

function validatedEntities(
  entities: readonly SketchEntityV1[],
  identity: SketchSourceIdentity | undefined,
  constraints: readonly SketchConstraintV6[] = [],
): SketchEntityV1[] {
  const document = validateCadDocumentV6({
    documentVersion: 6,
    units: 'millimeter',
    sketches: [{
      id: identity?.id ?? 'editor-source',
      name: identity?.name ?? 'Unsaved sketch',
      plane: 'xy',
      entities: cloneEntities(entities),
      constraints: structuredClone(constraints),
    }],
    features: [],
  });
  return document.sketches[0].entities;
}

function validatedDocumentState(
  entities: readonly SketchEntityV1[],
  constraints: readonly SketchConstraintV6[],
  identity: SketchSourceIdentity | undefined,
): SketchDocumentState {
  const document = validateCadDocumentV6({
    documentVersion: 6,
    units: 'millimeter',
    sketches: [{
      id: identity?.id ?? 'editor-source',
      name: identity?.name ?? 'Unsaved sketch',
      plane: 'xy',
      entities: cloneEntities(entities),
      constraints: structuredClone(constraints),
    }],
    features: [],
  });
  return {
    entities: document.sketches[0].entities,
    constraints: document.sketches[0].constraints,
  };
}

function numeric(value: number | undefined, fallback: number, label: string): number {
  const result = value ?? fallback;
  if (!Number.isFinite(result)) throw new RangeError(`${label} must be finite.`);
  return result;
}

export class SketchEditorController {
  private readonly listeners = new Set<Listener>();
  private readonly history: SketchTransactionHistory;
  private allocator: SketchIdAllocator;
  private constraintAllocator: SketchConstraintIdAllocator;
  private entities: SketchEntityV1[];
  private constraints: SketchConstraintV6[];
  private sourceIdentity?: SketchSourceIdentity;
  private camera: SketchCameraState;
  private viewport: SketchViewportSize;
  private activeTool: SketchTool;
  private gridEnabled: boolean;
  private snapEnabled: boolean;
  private constructionVisible: boolean;
  private selection: SketchSelectionReference[];
  private selectedConstraintId?: string;
  private sourceRevision = 0;
  private hover?: SketchSelectionReference;
  private pointerWorld?: Point2V1;
  private snapPreview?: SketchEditorSnapshot['snapPreview'];
  private gesture?: SketchEditorSnapshot['gesture'];
  private lastAction?: string;
  private drag?: DragState;
  private panPointerScreen?: Point2V1;
  private disposed = false;
  private snapshot: SketchEditorSnapshot;
  private readonly reservedIds: string[];
  private readonly topologyMode: 'legacy-exact-lines' | 'explicit';

  constructor(options: SketchEditorControllerOptions = {}) {
    this.topologyMode = options.topologyMode ?? 'legacy-exact-lines';
    this.sourceIdentity = validateSourceIdentity(options.sourceIdentity);
    const initial = validatedDocumentState(
      options.entities ?? [],
      options.constraints ?? [],
      this.sourceIdentity,
    );
    this.entities = initial.entities;
    this.constraints = initial.constraints;
    this.reservedIds = [
      ...(options.reservedIds ?? []),
      ...(this.sourceIdentity === undefined ? [] : [this.sourceIdentity.id]),
    ];
    const persistent = options.persistentState;
    this.camera = validateSketchCamera(persistent?.camera ?? DEFAULT_SKETCH_CAMERA);
    this.viewport = validateSketchViewport(options.viewport ?? EMPTY_VIEWPORT);
    this.activeTool = persistent?.activeTool ?? 'select';
    this.gridEnabled = persistent?.gridEnabled ?? true;
    this.snapEnabled = persistent?.snapEnabled ?? true;
    this.constructionVisible = persistent?.constructionVisible ?? true;
    this.selection = persistent
      ? validateSketchSelection(persistent.selection, this.entities)
      : [];
    this.selectedConstraintId = persistent?.selectedConstraintId;
    if (
      this.selectedConstraintId !== undefined &&
      !this.constraints.some((constraint) => constraint.id === this.selectedConstraintId)
    ) {
      throw new RangeError(`Selected constraint '${this.selectedConstraintId}' does not exist.`);
    }
    if (
      persistent?.loadedSketchId !== undefined &&
      persistent.loadedSketchId !== this.sourceIdentity?.id
    ) {
      throw new RangeError(`Loaded sketch '${persistent.loadedSketchId}' does not match the editor source.`);
    }
    this.allocator = new SketchIdAllocator(
      this.entities,
      persistent?.nextEntitySequence,
      this.reservedIds,
    );
    this.constraintAllocator = new SketchConstraintIdAllocator(
      this.constraints,
      persistent?.nextConstraintSequence,
      [...this.reservedIds, ...this.entities.map((entity) => entity.id)],
    );
    this.history = new SketchTransactionHistory(options.historyLimit ?? 100);
    this.snapshot = this.buildSnapshot();
  }

  getSnapshot = (): SketchEditorSnapshot => this.snapshot;

  subscribe = (listener: Listener): (() => void) => {
    if (this.disposed) return () => undefined;
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  getEntities(): SketchEntityV1[] {
    return cloneEntities(this.entities);
  }

  getConstraints(): SketchConstraintV6[] {
    return structuredClone(this.constraints);
  }

  getPersistentState(): SketchEditorPersistentState {
    return {
      camera: { center: clonePoint(this.camera.center), pixelsPerMillimeter: this.camera.pixelsPerMillimeter },
      activeTool: this.activeTool,
      gridEnabled: this.gridEnabled,
      snapEnabled: this.snapEnabled,
      constructionVisible: this.constructionVisible,
      selection: this.selection.map((reference) => ({ ...reference })),
      nextEntitySequence: this.allocator.nextSequence,
      nextConstraintSequence: this.constraintAllocator.nextSequence,
      ...(this.selectedConstraintId === undefined
        ? {}
        : { selectedConstraintId: this.selectedConstraintId }),
      ...(this.sourceIdentity === undefined ? {} : { loadedSketchId: this.sourceIdentity.id }),
    };
  }

  exportSource(): SketchEditorSourceExport {
    return {
      ...(this.sourceIdentity === undefined ? {} : { sourceIdentity: { ...this.sourceIdentity } }),
      entities: cloneEntities(this.entities),
      constraints: structuredClone(this.constraints),
      editor: this.getPersistentState(),
    };
  }

  loadSketch(sketchValue: unknown, persistentState?: SketchEditorPersistentState): SketchV6 {
    this.assertActive();
    const document = validateCadDocumentV6({
      documentVersion: 6,
      units: 'millimeter',
      sketches: [sketchValue],
      features: [],
    });
    const sketch = document.sketches[0];
    this.sourceIdentity = { id: sketch.id, name: sketch.name };
    this.entities = cloneEntities(sketch.entities);
    this.constraints = structuredClone(sketch.constraints);
    this.history.clear();
    this.camera = validateSketchCamera(persistentState?.camera ?? fitCameraToEntities(this.entities, this.viewport));
    this.activeTool = persistentState?.activeTool ?? 'select';
    this.gridEnabled = persistentState?.gridEnabled ?? true;
    this.snapEnabled = persistentState?.snapEnabled ?? true;
    this.constructionVisible = persistentState?.constructionVisible ?? true;
    this.selection = persistentState
      ? validateSketchSelection(persistentState.selection, this.entities)
      : [];
    this.selectedConstraintId = persistentState?.selectedConstraintId;
    if (
      this.selectedConstraintId !== undefined &&
      !this.constraints.some((constraint) => constraint.id === this.selectedConstraintId)
    ) {
      this.selectedConstraintId = undefined;
    }
    this.allocator = new SketchIdAllocator(
      this.entities,
      persistentState?.nextEntitySequence,
      [...this.reservedIds.filter((id) => id !== this.sourceIdentity?.id), sketch.id],
    );
    this.constraintAllocator = new SketchConstraintIdAllocator(
      this.constraints,
      persistentState?.nextConstraintSequence,
      [
        ...this.reservedIds.filter((id) => id !== this.sourceIdentity?.id),
        sketch.id,
        ...this.entities.map((entity) => entity.id),
      ],
    );
    this.clearTransient();
    this.lastAction = `Loaded '${sketch.name}'.`;
    this.publish();
    return { ...sketch, entities: cloneEntities(sketch.entities), constraints: structuredClone(sketch.constraints) };
  }

  clearSource(): void {
    this.assertActive();
    this.entities = [];
    this.constraints = [];
    this.sourceIdentity = undefined;
    this.selection = [];
    this.selectedConstraintId = undefined;
    this.history.clear();
    this.allocator = new SketchIdAllocator([], 1, this.reservedIds.filter((id) => id !== this.sourceIdentity?.id));
    this.constraintAllocator = new SketchConstraintIdAllocator();
    this.clearTransient();
    this.lastAction = 'Cleared sketch source.';
    this.publish();
  }

  /** Restore the editor-owned portion of a cleared browser workspace to product defaults. */
  resetForWorkspace(nextEntitySequence = 1, nextConstraintSequence = 1): void {
    this.assertActive();
    this.entities = [];
    this.constraints = [];
    this.sourceIdentity = undefined;
    this.selection = [];
    this.selectedConstraintId = undefined;
    this.history.clear();
    this.allocator = new SketchIdAllocator([], nextEntitySequence);
    this.constraintAllocator = new SketchConstraintIdAllocator([], nextConstraintSequence);
    this.camera = resetSketchCamera();
    this.activeTool = 'select';
    this.gridEnabled = true;
    this.snapEnabled = true;
    this.constructionVisible = true;
    this.clearTransient();
    this.lastAction = 'Reset sketch workspace.';
    this.publish();
  }

  /** Adopt the stable identity assigned by the workspace after saving new source. */
  adoptSourceIdentity(identityValue: SketchSourceIdentity): void {
    this.assertActive();
    const identity = validateSourceIdentity(identityValue);
    if (!identity) throw new RangeError('A source identity is required.');
    if (this.sourceIdentity && this.sourceIdentity.id !== identity.id) {
      throw new RangeError(`Loaded source '${this.sourceIdentity.id}' cannot be renamed to '${identity.id}'.`);
    }
    const validated = validatedDocumentState(this.entities, this.constraints, identity);
    this.sourceIdentity = identity;
    this.entities = validated.entities;
    this.constraints = validated.constraints;
    this.allocator = new SketchIdAllocator(
      this.entities,
      this.allocator.nextSequence,
      [...this.reservedIds.filter((id) => id !== identity.id), identity.id],
    );
    this.constraintAllocator = new SketchConstraintIdAllocator(
      this.constraints,
      this.constraintAllocator.nextSequence,
      [
        ...this.reservedIds.filter((id) => id !== identity.id),
        identity.id,
        ...this.entities.map((entity) => entity.id),
      ],
    );
    this.lastAction = `Adopted source identity '${identity.id}'.`;
    this.publish();
  }

  /** Synchronize a renamed loaded source without resetting editor-owned state or history. */
  synchronizeSourceIdentity(identityValue: SketchSourceIdentity): void {
    this.assertActive();
    const identity = validateSourceIdentity(identityValue);
    if (!identity) throw new RangeError('A source identity is required.');
    if (!this.sourceIdentity) {
      throw new RangeError(`Source '${identity.id}' cannot be synchronized because no source is loaded.`);
    }
    if (this.sourceIdentity.id !== identity.id) {
      throw new RangeError(
        `Loaded source '${this.sourceIdentity.id}' cannot be synchronized to '${identity.id}'.`,
      );
    }
    if (this.sourceIdentity.name === identity.name) return;
    const validated = validatedDocumentState(this.entities, this.constraints, identity);
    this.sourceIdentity = identity;
    this.entities = validated.entities;
    this.constraints = validated.constraints;
    this.lastAction = `Synchronized source name '${identity.name}'.`;
    this.publish();
  }

  setViewportSize(viewport: SketchViewportSize): void {
    this.assertActive();
    this.viewport = validateSketchViewport(viewport);
    this.publish();
  }

  setCamera(camera: SketchCameraState): void {
    this.assertActive();
    this.camera = validateSketchCamera(camera);
    this.publish();
  }

  screenToWorld(screenPoint: Point2V1): Point2V1 {
    return screenToWorld(screenPoint, this.camera, this.viewport);
  }

  zoomAt(screenPoint: Point2V1, factor: number): void {
    this.assertActive();
    this.camera = zoomSketchCameraAtPoint(this.camera, this.viewport, screenPoint, factor);
    this.lastAction = 'Zoomed sketch view.';
    this.publish();
  }

  panBy(screenDelta: Point2V1): void {
    this.assertActive();
    this.camera = panSketchCamera(this.camera, screenDelta);
    this.lastAction = 'Panned sketch view.';
    this.publish();
  }

  fit(): void {
    this.assertActive();
    this.camera = fitCameraToEntities(this.entities, this.viewport);
    this.lastAction = 'Fitted sketch geometry.';
    this.publish();
  }

  fitView(): void {
    this.fit();
  }

  resetView(): void {
    this.assertActive();
    this.camera = resetSketchCamera();
    this.lastAction = 'Reset sketch view.';
    this.publish();
  }

  setTool(tool: SketchTool): void {
    this.assertActive();
    this.cancel();
    this.activeTool = tool;
    this.lastAction = `Activated ${tool} tool.`;
    this.publish();
  }

  setGridEnabled(enabled: boolean): void {
    this.assertActive();
    this.gridEnabled = enabled;
    this.publish();
  }

  setSnapEnabled(enabled: boolean): void {
    this.assertActive();
    this.snapEnabled = enabled;
    this.snapPreview = undefined;
    this.publish();
  }

  setConstructionVisible(visible: boolean): void {
    this.assertActive();
    this.constructionVisible = visible;
    this.publish();
  }

  updatePointer(screenPoint: Point2V1): Point2V1 {
    this.assertActive();
    if (this.drag) {
      this.updateDrag(screenPoint);
      return this.screenToWorld(screenPoint);
    }
    if (this.panPointerScreen) {
      const delta = {
        x: screenPoint.x - this.panPointerScreen.x,
        y: screenPoint.y - this.panPointerScreen.y,
      };
      this.panPointerScreen = { ...screenPoint };
      this.camera = panSketchCamera(this.camera, delta);
      this.pointerWorld = this.screenToWorld(screenPoint);
      this.publish();
      return { ...this.pointerWorld };
    }
    const closurePoint = this.gesture?.type === 'author' ? this.gesture.points[0] : undefined;
    if (this.activeTool === 'select') {
      this.hover = this.hitTest(screenPoint);
    }
    const snapped = this.snapEnabled
      ? snapWorldPoint(screenPoint, this.entities, this.camera, this.viewport, {
          closurePoint,
          includeGrid: this.gridEnabled,
        })
      : { point: this.screenToWorld(screenPoint) };
    this.pointerWorld = { ...snapped.point };
    this.snapPreview = snapped.snap;
    this.publish();
    return { ...snapped.point };
  }

  hoverAt(screenPoint: Point2V1): SketchSelectionReference | undefined {
    this.assertActive();
    this.hover = this.hitTest(screenPoint);
    this.updatePointer(screenPoint);
    return this.hover;
  }

  beginPointer(screenPoint: Point2V1, options: SketchPointerEventOptions = {}): boolean {
    this.assertActive();
    if (options.pan || options.button === 1) {
      this.panPointerScreen = { ...screenPoint };
      this.gesture = { type: 'pan', points: [this.screenToWorld(screenPoint)], label: 'Pan sketch view' };
      this.publish();
      return true;
    }
    if (this.activeTool === 'select') {
      const hit = this.hitTest(screenPoint);
      if (!hit) {
        if (!(options.additive ?? options.shiftKey)) this.selection = [];
        this.hover = undefined;
        this.lastAction = 'Cleared sketch selection.';
        this.publish();
        return false;
      }
      return this.beginDrag(screenPoint, { additive: options.additive ?? options.shiftKey });
    }
    this.updatePointer(screenPoint);
    return true;
  }

  endPointer(screenPoint: Point2V1, options: SketchPointerEventOptions = {}): boolean {
    this.assertActive();
    if (this.panPointerScreen) {
      this.updatePointer(screenPoint);
      this.panPointerScreen = undefined;
      this.gesture = undefined;
      this.lastAction = 'Panned sketch view.';
      this.publish();
      return true;
    }
    if (options.pan || options.button === 1) return false;
    if (this.drag) return this.endDrag(screenPoint);
    return this.activeTool === 'select' ? false : this.addToolPoint(screenPoint);
  }

  clearPointer(): void {
    this.assertActive();
    this.pointerWorld = undefined;
    this.hover = undefined;
    this.snapPreview = undefined;
    this.publish();
  }

  addToolPoint(screenPoint: Point2V1): boolean {
    this.assertActive();
    if (this.activeTool === 'select') {
      this.selectAt(screenPoint, false);
      return false;
    }
    const point = this.updatePointer(screenPoint);
    const existing = this.gesture?.type === 'author' ? this.gesture.points : [];
    const points = [...existing.map(clonePoint), point];
    const required = this.activeTool === 'arc' ? 3 : 2;
    if (points.length < required) {
      this.gesture = { type: 'author', points, label: `Create ${this.activeTool}` };
      this.publish();
      return false;
    }
    const [first, second, third] = points;
    if (this.activeTool === 'line') this.createLine(first, second);
    else if (this.activeTool === 'rectangle') this.createRectangle(first, second);
    else if (this.activeTool === 'circle') this.createCircle(first, second);
    else if (third) this.createArc(first, second, third);
    this.gesture = undefined;
    this.snapPreview = undefined;
    this.publish();
    return true;
  }

  cancel(): void {
    if (this.disposed) return;
    if (this.drag) this.entities = cloneEntities(this.drag.before.entities);
    this.drag = undefined;
    this.panPointerScreen = undefined;
    this.gesture = undefined;
    this.snapPreview = undefined;
    this.lastAction = 'Cancelled active operation.';
    this.publish();
  }

  createLine(startValue: Point2V1, endValue: Point2V1): LineEntityV1 {
    const start = assertFinitePoint(startValue, 'Line start');
    const end = assertFinitePoint(endValue, 'Line end');
    if (pointsEqual(start, end)) throw new RangeError('A line cannot have coincident endpoints.');
    const entity: LineEntityV1 = { type: 'line', id: this.allocator.allocate('line'), start, end };
    this.appendEntities('Create line', [entity]);
    return cloneEntity(entity) as LineEntityV1;
  }

  createRectangle(firstValue: Point2V1, secondValue: Point2V1): LineEntityV1[] {
    const first = assertFinitePoint(firstValue, 'Rectangle corner');
    const second = assertFinitePoint(secondValue, 'Rectangle corner');
    const minX = Math.min(first.x, second.x);
    const maxX = Math.max(first.x, second.x);
    const minY = Math.min(first.y, second.y);
    const maxY = Math.max(first.y, second.y);
    if (minX === maxX || minY === maxY) throw new RangeError('A rectangle must have positive width and height.');
    const points = [
      { x: minX, y: minY }, { x: maxX, y: minY },
      { x: maxX, y: maxY }, { x: minX, y: maxY },
    ];
    const entities = points.map((start, index): LineEntityV1 => ({
      type: 'line',
      id: this.allocator.allocate('line'),
      start: { ...start },
      end: { ...points[(index + 1) % points.length] },
    }));
    if (this.topologyMode === 'explicit') {
      // The rectangle tool explicitly authors its four corner connections in one transaction.
      const connections: SketchConstraintV6[] = entities.map((line, index) => ({
        type: 'coincident', id: this.constraintAllocator.allocate(),
        first: { entityId: line.id, point: 'end' },
        second: { entityId: entities[(index + 1) % entities.length].id, point: 'start' },
      }));
      this.replaceDocumentState('Create rectangle', [...this.entities, ...entities], [...this.constraints, ...connections]);
    } else this.appendEntities('Create rectangle', entities);
    return cloneEntities(entities) as LineEntityV1[];
  }

  createCircle(centerValue: Point2V1, radiusPointValue: Point2V1): CircleEntityV1 {
    const center = assertFinitePoint(centerValue, 'Circle center');
    const radiusPoint = assertFinitePoint(radiusPointValue, 'Circle radius point');
    const radius = Math.hypot(radiusPoint.x - center.x, radiusPoint.y - center.y);
    if (!(radius > 0)) throw new RangeError('A circle radius must be positive.');
    const entity: CircleEntityV1 = { type: 'circle', id: this.allocator.allocate('circle'), center, radius };
    this.appendEntities('Create circle', [entity]);
    return cloneEntity(entity) as CircleEntityV1;
  }

  createArc(centerValue: Point2V1, startValue: Point2V1, endValue: Point2V1): ArcEntityV1 {
    const center = assertFinitePoint(centerValue, 'Arc center');
    const start = assertFinitePoint(startValue, 'Arc start');
    const end = assertFinitePoint(endValue, 'Arc end');
    const radius = Math.hypot(start.x - center.x, start.y - center.y);
    const startAngle = Math.atan2(start.y - center.y, start.x - center.x);
    const endAngle = Math.atan2(end.y - center.y, end.x - center.x);
    if (!(radius > 0) || startAngle === endAngle) throw new RangeError('An arc requires positive radius and non-zero span.');
    const entity: ArcEntityV1 = {
      type: 'arc', id: this.allocator.allocate('arc'), center, radius, startAngle, endAngle,
    };
    this.appendEntities('Create arc', [entity]);
    return cloneEntity(entity) as ArcEntityV1;
  }

  selectAt(screenPoint: Point2V1, additive: boolean): SketchSelectionReference | undefined {
    this.assertActive();
    const hit = this.hitTest(screenPoint);
    this.selection = updateSketchSelection(this.selection, hit, additive);
    this.hover = hit;
    this.lastAction = hit ? `Selected ${hit.entityId} ${hit.target}.` : 'Cleared sketch selection.';
    this.publish();
    return hit;
  }

  setSelection(selection: readonly SketchSelectionReference[]): void {
    this.assertActive();
    this.selection = validateSketchSelection(selection, this.entities);
    this.publish();
  }

  beginDrag(screenPoint: Point2V1, modifiers: SketchPointerModifiers = {}): boolean {
    this.assertActive();
    const hit = this.hitTest(screenPoint);
    if (!hit) return false;
    if (!this.selection.some((item) => item.entityId === hit.entityId && item.target === hit.target)) {
      this.selection = updateSketchSelection(this.selection, hit, modifiers.additive ?? false);
    }
    const references = hit.target === 'start' || hit.target === 'end'
      ? this.connectedPointHandles(this.entities, hit.entityId, hit.target)
      : hit.target === 'entity'
        ? this.selection.filter((item) => item.target === 'entity')
        : [hit];
    this.drag = {
      before: {
        entities: cloneEntities(this.entities),
        constraints: structuredClone(this.constraints),
      },
      baseEntities: cloneEntities(this.entities),
      startWorld: this.screenToWorld(screenPoint),
      references,
      moveEntities: hit.target === 'entity',
    };
    this.gesture = { type: 'drag', points: [clonePoint(this.drag.startWorld)], label: 'Move sketch geometry' };
    this.publish();
    return true;
  }

  updateDrag(screenPoint: Point2V1): void {
    this.assertActive();
    if (!this.drag) return;
    const world = this.screenToWorld(screenPoint);
    const delta = { x: world.x - this.drag.startWorld.x, y: world.y - this.drag.startWorld.y };
    this.entities = this.applyDrag(this.drag.baseEntities, this.drag.references, this.drag.moveEntities, delta);
    this.pointerWorld = world;
    this.publish();
  }

  endDrag(screenPoint?: Point2V1): boolean {
    this.assertActive();
    if (!this.drag) return false;
    const before = this.drag.before;
    try {
      if (screenPoint) this.updateDrag(screenPoint);
    } catch (error: unknown) {
      this.entities = cloneEntities(before.entities);
      this.drag = undefined;
      this.gesture = undefined;
      this.snapPreview = undefined;
      this.lastAction = 'Rejected invalid sketch move.';
      this.publish();
      throw error;
    }
    this.drag = undefined;
    this.gesture = undefined;
    this.snapPreview = undefined;
    let next: SketchEntityV1[];
    try {
      next = validatedEntities(this.entities, this.sourceIdentity, this.constraints);
    } catch (error: unknown) {
      this.entities = cloneEntities(before.entities);
      this.lastAction = 'Rejected invalid sketch move.';
      this.publish();
      throw error;
    }
    const committed = this.history.commit('Move sketch geometry', before, {
      entities: next,
      constraints: structuredClone(this.constraints),
    });
    this.entities = next;
    if (committed) this.sourceRevision += 1;
    this.lastAction = committed ? 'Moved sketch geometry.' : 'Sketch move was unchanged.';
    this.publish();
    return committed;
  }

  translateSelection(deltaValue: Point2V1, label = 'Move selected geometry'): boolean {
    const delta = assertFinitePoint(deltaValue, 'Selection translation');
    const ids = new Set(selectedEntityIds(this.selection));
    if (ids.size === 0 || (delta.x === 0 && delta.y === 0)) return false;
    return this.replaceEntities(label, this.entities.map((entity) =>
      ids.has(entity.id) ? translateEntity(entity, delta) : cloneEntity(entity),
    ));
  }

  nudgeSelection(deltaOrX: Point2V1 | number, y?: number): boolean {
    this.assertActive();
    const delta = assertFinitePoint(typeof deltaOrX === 'number'
      ? { x: deltaOrX, y: y ?? 0 }
      : deltaOrX, 'Selection nudge');
    if (this.selection.length === 0 || (delta.x === 0 && delta.y === 0)) return false;

    const base = cloneEntities(this.entities);
    const entityIds = new Set(
      this.selection
        .filter((reference) => reference.target === 'entity')
        .map((reference) => reference.entityId),
    );
    let next = base.map((entity) =>
      entityIds.has(entity.id) ? translateEntity(entity, delta) : cloneEntity(entity),
    );

    const entityOrder = new Map(base.map((entity, index) => [entity.id, index]));
    const targetOrder: Record<SketchSelectionTarget, number> = {
      entity: 0,
      center: 1,
      start: 2,
      end: 3,
      radius: 4,
      'arc-start': 5,
      'arc-end': 6,
    };
    const controls = this.selection
      .filter((reference) => reference.target !== 'entity')
      .map((reference) => ({ ...reference }))
      .sort((first, second) =>
        targetOrder[first.target] - targetOrder[second.target] ||
        (entityOrder.get(first.entityId) ?? Number.MAX_SAFE_INTEGER) -
          (entityOrder.get(second.entityId) ?? Number.MAX_SAFE_INTEGER),
      );
    const movedEndpointGroups = new Set<string>();

    for (const reference of controls) {
      const original = base.find((entity) => entity.id === reference.entityId);
      if (!original) continue;
      if (
        original.type === 'line' &&
        (reference.target === 'start' || reference.target === 'end')
      ) {
        const point = original[reference.target];
        const groupKey = JSON.stringify(this.connectedPointHandles(base, reference.entityId, reference.target));
        if (movedEndpointGroups.has(groupKey)) continue;
        movedEndpointGroups.add(groupKey);
        next = this.moveReferences(
          next,
          this.connectedPointHandles(base, reference.entityId, reference.target),
          { x: point.x + delta.x, y: point.y + delta.y },
        );
        continue;
      }

      const sourcePoint = this.controlPointForDrag(original, reference.target);
      if (!sourcePoint) continue;
      const currentIndex = next.findIndex((entity) => entity.id === reference.entityId);
      if (currentIndex < 0) continue;
      next[currentIndex] = this.entityWithControlPoint(
        next[currentIndex],
        reference.target,
        { x: sourcePoint.x + delta.x, y: sourcePoint.y + delta.y },
      );
    }
    return this.replaceEntities('Nudge selected geometry', next);
  }

  movePoint(entityId: string, target: Exclude<SketchSelectionTarget, 'entity'>, pointValue: Point2V1): boolean {
    const point = assertFinitePoint(pointValue, 'Control point');
    const entity = this.entities.find((item) => item.id === entityId);
    if (!entity) throw new RangeError(`Entity '${entityId}' does not exist.`);
    if (entity.type === 'line' && (target === 'start' || target === 'end')) {
      const references = this.connectedPointHandles(this.entities, entityId, target);
      return this.replaceEntities('Move connected endpoint', this.moveReferences(this.entities, references, point));
    }
    return this.replaceEntity(this.entityWithControlPoint(entity, target, point), 'Edit control point');
  }

  replaceEntity(replacementValue: SketchEntityV1, label = 'Edit sketch entity'): boolean {
    this.assertActive();
    const index = this.entities.findIndex((entity) => entity.id === replacementValue.id);
    if (index < 0) throw new RangeError(`Entity '${replacementValue.id}' does not exist.`);
    if (this.entities[index].type !== replacementValue.type) throw new RangeError('Entity type cannot change during an edit.');
    const next = cloneEntities(this.entities);
    next[index] = cloneEntity(replacementValue);
    return this.replaceEntities(label, next);
  }

  editLine(entityId: string, edit: LineNumericEdit): boolean {
    const entity = this.entities.find((item): item is LineEntityV1 => item.id === entityId && item.type === 'line');
    if (!entity) throw new RangeError(`Line '${entityId}' does not exist.`);
    let next: LineEntityV1 = {
      ...entity,
      start: { x: numeric(edit.startX, entity.start.x, 'Start X'), y: numeric(edit.startY, entity.start.y, 'Start Y') },
      end: { x: numeric(edit.endX, entity.end.x, 'End X'), y: numeric(edit.endY, entity.end.y, 'End Y') },
    };
    if (edit.length !== undefined) next = withLineLength(next, edit.length);
    let entities = cloneEntities(this.entities);
    if (!pointsEqual(entity.start, next.start)) {
      entities = this.moveReferences(
        entities,
        this.connectedPointHandles(this.entities, entityId, 'start'),
        next.start,
      );
    }
    if (!pointsEqual(entity.end, next.end)) {
      entities = this.moveReferences(
        entities,
        this.connectedPointHandles(this.entities, entityId, 'end'),
        next.end,
      );
    }
    return this.replaceEntities('Edit line properties', entities);
  }

  editCircle(entityId: string, edit: CircleNumericEdit): boolean {
    const entity = this.entities.find((item): item is CircleEntityV1 => item.id === entityId && item.type === 'circle');
    if (!entity) throw new RangeError(`Circle '${entityId}' does not exist.`);
    const next = circleWithRadius({
      ...entity,
      center: { x: numeric(edit.centerX, entity.center.x, 'Center X'), y: numeric(edit.centerY, entity.center.y, 'Center Y') },
    }, numeric(edit.radius, entity.radius, 'Radius'));
    return this.replaceEntity(next, 'Edit circle properties');
  }

  editArc(entityId: string, edit: ArcNumericEdit): boolean {
    const entity = this.entities.find((item): item is ArcEntityV1 => item.id === entityId && item.type === 'arc');
    if (!entity) throw new RangeError(`Arc '${entityId}' does not exist.`);
    const next: ArcEntityV1 = {
      ...entity,
      center: { x: numeric(edit.centerX, entity.center.x, 'Center X'), y: numeric(edit.centerY, entity.center.y, 'Center Y') },
      radius: numeric(edit.radius, entity.radius, 'Radius'),
      startAngle: numeric(edit.startAngle, entity.startAngle, 'Start angle'),
      endAngle: numeric(edit.endAngle, entity.endAngle, 'End angle'),
    };
    if (next.radius <= 0) throw new RangeError('Radius must be positive and finite.');
    if (next.startAngle === next.endAngle) throw new RangeError('Arc span must remain non-zero.');
    return this.replaceEntity(next, 'Edit arc properties');
  }

  deleteSelection(): boolean {
    const ids = new Set(selectedEntityIds(this.selection));
    if (ids.size === 0) return false;
    const remainingConstraints = this.constraints.filter((constraint) => {
      if (constraint.type === 'distance' || constraint.type === 'coincident' || constraint.type === 'tangent') {
        return !ids.has(constraint.first.entityId) && !ids.has(constraint.second.entityId);
      }
      if (constraint.type === 'fixed-point') return !ids.has(constraint.point.entityId);
      if (constraint.type === 'point-on-line') return !ids.has(constraint.point.entityId) && !ids.has(constraint.lineId);
      if (constraint.type === 'point-on-circle') return !ids.has(constraint.point.entityId) && !ids.has(constraint.circleId);
      if (constraint.type === 'horizontal' || constraint.type === 'vertical') {
        return !ids.has(constraint.lineId);
      }
      if (
        constraint.type === 'parallel'
        || constraint.type === 'perpendicular'
        || constraint.type === 'equal-length'
        || constraint.type === 'angle'
      ) {
        return !ids.has(constraint.firstLineId) && !ids.has(constraint.secondLineId);
      }
      if (constraint.type === 'radial-dimension') return !ids.has(constraint.curveId);
      return !ids.has(constraint.firstCurveId) && !ids.has(constraint.secondCurveId);
    });
    const committed = this.replaceDocumentState(
      ids.size === 1 ? 'Delete sketch entity' : 'Delete sketch entities',
      this.entities.filter((entity) => !ids.has(entity.id)),
      remainingConstraints,
    );
    if (committed) this.selection = [];
    this.publish();
    return committed;
  }

  selectConstraint(constraintId?: string): void {
    this.assertActive();
    if (
      constraintId !== undefined &&
      !this.constraints.some((constraint) => constraint.id === constraintId)
    ) {
      throw new RangeError(`Constraint '${constraintId}' does not exist.`);
    }
    this.selectedConstraintId = constraintId;
    this.lastAction = constraintId === undefined
      ? 'Cleared constraint selection.'
      : `Selected constraint '${constraintId}'.`;
    this.publish();
  }

  createFixedPointConstraint(): SketchConstraintV6 {
    this.assertActive();
    const references = this.eligibleConstraintReferences();
    if (references.length !== 1 || this.selection.length !== 1) {
      throw new RangeError('Select exactly one eligible point handle for a fixed-point constraint.');
    }
    const selected = references[0];
    const entity = this.entities.find((candidate) => candidate.id === selected.entityId);
    if (!entity) throw new RangeError(`Entity '${selected.entityId}' does not exist.`);
    const position = this.controlPointForDrag(entity, selected.target);
    if (!position) throw new RangeError('The selected point handle cannot be fixed.');
    const constraint: SketchConstraintV6 = {
      type: 'fixed-point',
      id: this.constraintAllocator.allocate(),
      point: this.constraintReference(selected),
      position: clonePoint(position),
    };
    const committed = this.replaceDocumentState(
      'Create fixed-point constraint',
      this.entities,
      [...this.constraints, constraint],
    );
    if (!committed) throw new Error('Fixed-point constraint transaction was unexpectedly empty.');
    this.selectedConstraintId = constraint.id;
    this.publish();
    return structuredClone(constraint);
  }

  createDistanceConstraint(): SketchConstraintV6 {
    this.assertActive();
    const references = this.eligibleConstraintReferences();
    if (references.length !== 2 || this.selection.length !== 2) {
      throw new RangeError('Select exactly two eligible point handles for a distance constraint.');
    }
    const points = references.map((reference) => {
      const entity = this.entities.find((candidate) => candidate.id === reference.entityId);
      const point = entity && this.controlPointForDrag(entity, reference.target);
      if (!point) throw new RangeError('The selected point handle cannot be dimensioned.');
      return point;
    });
    const value = Math.hypot(points[1].x - points[0].x, points[1].y - points[0].y);
    if (!Number.isFinite(value) || value <= 0) {
      throw new RangeError('A distance constraint requires two distinct points.');
    }
    const constraint: SketchConstraintV6 = {
      type: 'distance',
      id: this.constraintAllocator.allocate(),
      first: this.constraintReference(references[0]),
      second: this.constraintReference(references[1]),
      value,
    };
    const committed = this.replaceDocumentState(
      'Create distance constraint',
      this.entities,
      [...this.constraints, constraint],
    );
    if (!committed) throw new Error('Distance constraint transaction was unexpectedly empty.');
    this.selectedConstraintId = constraint.id;
    this.publish();
    return structuredClone(constraint);
  }

  createLineLengthConstraint(): SketchConstraintV6 {
    const line = this.selectedLines(1)[0];
    const matches = this.constraints.filter((constraint) => {
      if (constraint.type !== 'distance') return false;
      const forward = constraint.first.entityId === line.id
        && constraint.first.point === 'start'
        && constraint.second.entityId === line.id
        && constraint.second.point === 'end';
      const reversed = constraint.first.entityId === line.id
        && constraint.first.point === 'end'
        && constraint.second.entityId === line.id
        && constraint.second.point === 'start';
      return forward || reversed;
    });
    if (matches.length > 1) {
      throw new RangeError(
        `Line '${line.id}' has ambiguous length constraints: ${matches.map((constraint) => `'${constraint.id}'`).join(', ')}.`,
      );
    }
    if (matches.length === 1) {
      const existing = matches[0];
      this.selectedConstraintId = existing.id;
      this.lastAction = `Selected existing line-length constraint '${existing.id}'.`;
      this.publish();
      return structuredClone(existing);
    }
    const value = lineLength(line);
    if (!Number.isFinite(value) || value <= 0) {
      throw new RangeError('A line-length constraint requires a non-degenerate line.');
    }
    return this.appendConstraint('Create line-length constraint', {
      type: 'distance',
      id: this.constraintAllocator.allocate(),
      first: { entityId: line.id, point: 'start' },
      second: { entityId: line.id, point: 'end' },
      value,
    });
  }

  createHorizontalConstraint(): SketchConstraintV6 {
    const line = this.selectedLines(1)[0];
    return this.appendConstraint('Create horizontal constraint', {
      type: 'horizontal',
      id: this.constraintAllocator.allocate(),
      lineId: line.id,
    });
  }

  createVerticalConstraint(): SketchConstraintV6 {
    const line = this.selectedLines(1)[0];
    return this.appendConstraint('Create vertical constraint', {
      type: 'vertical',
      id: this.constraintAllocator.allocate(),
      lineId: line.id,
    });
  }

  createParallelConstraint(): SketchConstraintV6 {
    const [first, second] = this.selectedLines(2);
    return this.appendConstraint('Create parallel constraint', {
      type: 'parallel',
      id: this.constraintAllocator.allocate(),
      firstLineId: first.id,
      secondLineId: second.id,
    });
  }

  createPerpendicularConstraint(): SketchConstraintV6 {
    const [first, second] = this.selectedLines(2);
    return this.appendConstraint('Create perpendicular constraint', {
      type: 'perpendicular',
      id: this.constraintAllocator.allocate(),
      firstLineId: first.id,
      secondLineId: second.id,
    });
  }

  createEqualLengthConstraint(): SketchConstraintV6 {
    const [first, second] = this.selectedLines(2);
    return this.appendConstraint('Create equal-length constraint', {
      type: 'equal-length',
      id: this.constraintAllocator.allocate(),
      firstLineId: first.id,
      secondLineId: second.id,
    });
  }

  createAngleConstraint(valueRadians: number): SketchConstraintV6 {
    this.validateAngleTarget(valueRadians);
    const [first, second] = this.selectedLines(2);
    return this.appendConstraint('Create angle constraint', {
      type: 'angle',
      id: this.constraintAllocator.allocate(),
      firstLineId: first.id,
      secondLineId: second.id,
      value: valueRadians,
    });
  }

  createRadialDimensionConstraint(mode: 'radius' | 'diameter'): SketchConstraintV6 {
    const curve = this.selectedCurves(1)[0];
    const matches = this.constraints.filter(
      (constraint) => constraint.type === 'radial-dimension'
        && constraint.curveId === curve.id
        && constraint.mode === mode,
    );
    if (matches.length > 1) {
      throw new RangeError(
        `Curve '${curve.id}' has ambiguous ${mode} constraints: ${matches.map((constraint) => `'${constraint.id}'`).join(', ')}.`,
      );
    }
    const existing = matches[0];
    if (existing !== undefined) {
      this.selectedConstraintId = existing.id;
      this.lastAction = `Selected existing ${mode} constraint '${existing.id}'.`;
      this.publish();
      return structuredClone(existing);
    }
    return this.appendConstraint(`Create ${mode} dimension`, {
      type: 'radial-dimension',
      id: this.constraintAllocator.allocate(),
      curveId: curve.id,
      mode,
      value: mode === 'radius' ? curve.radius : curve.radius * 2,
    });
  }

  createEqualRadiusConstraint(): SketchConstraintV6 {
    const [first, second] = this.selectedCurves(2);
    return this.appendConstraint('Create equal-radius constraint', {
      type: 'equal-radius',
      id: this.constraintAllocator.allocate(),
      firstCurveId: first.id,
      secondCurveId: second.id,
    });
  }

  private hitTest(screenPoint: Point2V1): SketchSelectionReference | undefined {
    const hit = hitTestSketch(this.entities, screenPoint, this.camera, this.viewport);
    if (hit && this.topologyMode === 'explicit') {
      if (hit.target === 'arc-start') return { ...hit, target: 'start' };
      if (hit.target === 'arc-end') return { ...hit, target: 'end' };
    }
    return hit;
  }

  pointConstraintAvailability(count: 1 | 2): { enabled: boolean; reason: string } {
    const enabled =
      this.selection.length === count && this.eligibleConstraintReferences().length === count;
    return {
      enabled,
      reason: enabled
        ? count === 1
          ? 'Fix the selected point at its current position.'
          : 'Capture the distance between the selected points.'
        : `Select exactly ${count} point handle${count === 1 ? '' : 's'}.`,
    };
  }

  private connectedPointHandles(
    entities: readonly SketchEntityV1[],
    entityId: string,
    target: 'start' | 'end',
  ): SketchSelectionReference[] {
    if (
      this.topologyMode === 'legacy-exact-lines' &&
      !this.constraints.some((c) => c.type === 'coincident')
    ) {
      const entity = entities.find((e) => e.id === entityId);
      if (entity?.type === 'line') return exactCoincidentLineEndpoints(entities, entityId, target);
    }
    const key = (id: string, role: string) => JSON.stringify([id, role]);
    const keys = new Set([key(entityId, target)]);
    let changed = true;
    while (changed) {
      changed = false;
      for (const constraint of this.constraints) {
        if (constraint.type !== 'coincident') continue;
        const first = key(constraint.first.entityId, constraint.first.point);
        const second = key(constraint.second.entityId, constraint.second.point);
        if (keys.has(first) || keys.has(second)) {
          const previous = keys.size;
          keys.add(first);
          keys.add(second);
          changed ||= previous !== keys.size;
        }
      }
    }
    return entities.flatMap((entity) =>
      (['center', 'start', 'end'] as const)
        .filter((role) => keys.has(key(entity.id, role)))
        .map((role) => ({ entityId: entity.id, target: role })),
    );
  }

  incidenceAvailability(type: 'coincident' | 'point-on-line' | 'point-on-circle'): {
    enabled: boolean;
    reason: string;
  } {
    const points = this.eligibleConstraintReferences();
    if (type === 'coincident') {
      const enabled =
        this.selection.length === 2 &&
        points.length === 2 &&
        !(points[0].entityId === points[1].entityId && points[0].target === points[1].target);
      return {
        enabled,
        reason: enabled
          ? 'Join the two selected point handles.'
          : 'Select exactly two distinct point handles.',
      };
    }
    const targets = this.selection.filter((s) => s.target === 'entity');
    const entity =
      targets.length === 1 ? this.entities.find((e) => e.id === targets[0].entityId) : undefined;
    const kind = type === 'point-on-line' ? 'line' : 'circle';
    const enabled =
      this.selection.length === 2 &&
      points.length === 1 &&
      entity?.type === kind &&
      entity.id !== points[0].entityId;
    return {
      enabled,
      reason: enabled
        ? `Constrain the selected point to the ${kind === 'line' ? 'infinite supporting line' : 'full circle'}.`
        : `Select exactly one point handle and one distinct ${kind} entity.`,
    };
  }

  createIncidenceConstraint(
    type: 'coincident' | 'point-on-line' | 'point-on-circle',
  ): SketchConstraintV6 {
    this.assertActive();
    const availability = this.incidenceAvailability(type);
    if (!availability.enabled) throw new RangeError(availability.reason);
    const references = this.eligibleConstraintReferences()
      .sort((a, b) => {
        const entityOrder =
          this.entities.findIndex((e) => e.id === a.entityId) -
          this.entities.findIndex((e) => e.id === b.entityId);
        const roles = ['center', 'start', 'end'];
        return entityOrder || roles.indexOf(a.target) - roles.indexOf(b.target);
      })
      .map((r) => this.constraintReference(r));
    const id = this.constraintAllocator.allocate();
    if (type === 'coincident')
      return this.appendConstraint('Create Coincident constraint', {
        type,
        id,
        first: references[0],
        second: references[1],
      });
    const target = this.selection.find((s) => s.target === 'entity')!.entityId;
    return this.appendConstraint(
      type === 'point-on-line'
        ? 'Create Point on line constraint'
        : 'Create Point on circle constraint',
      type === 'point-on-line'
        ? { type, id, point: references[0], lineId: target }
        : { type, id, point: references[0], circleId: target },
    );
  }

  tangentAvailability(): { enabled: boolean; reason: string } {
    if (this.topologyMode !== 'explicit') {
      return {
        enabled: false,
        reason: 'Tangent requires explicit Coincident topology.',
      };
    }
    const references = this.eligibleConstraintReferences();
    if (this.selection.length !== 2 || references.length !== 2) {
      return {
        enabled: false,
        reason: 'Select exactly one line endpoint and one arc endpoint.',
      };
    }
    const [first, second] = references;
    if (
      (first.target !== 'start' && first.target !== 'end') ||
      (second.target !== 'start' && second.target !== 'end')
    ) {
      return {
        enabled: false,
        reason: 'Tangent supports only start/end handles.',
      };
    }
    const firstEntity = this.entities.find((entity) => entity.id === first.entityId);
    const secondEntity = this.entities.find((entity) => entity.id === second.entityId);
    if (
      !firstEntity ||
      !secondEntity ||
      !(
        (firstEntity.type === 'line' && secondEntity.type === 'arc') ||
        (firstEntity.type === 'arc' && secondEntity.type === 'line')
      )
    ) {
      return {
        enabled: false,
        reason: 'Tangent requires one distinct line endpoint and one arc endpoint.',
      };
    }
    const connected = this.connectedPointHandles(this.entities, first.entityId, first.target);
    if (!connected.some((reference) =>
      reference.entityId === second.entityId && reference.target === second.target
    )) {
      return {
        enabled: false,
        reason: 'Join the selected endpoints with Coincident before adding Tangent.',
      };
    }
    if (this.constraints.some((constraint) =>
      constraint.type === 'tangent' && (
        (
          constraint.first.entityId === first.entityId &&
          constraint.first.point === first.target &&
          constraint.second.entityId === second.entityId &&
          constraint.second.point === second.target
        ) || (
          constraint.first.entityId === second.entityId &&
          constraint.first.point === second.target &&
          constraint.second.entityId === first.entityId &&
          constraint.second.point === first.target
        )
      )
    )) {
      return {
        enabled: false,
        reason: 'These endpoints already have a Tangent constraint.',
      };
    }
    return {
      enabled: true,
      reason: 'Constrain the selected Coincident line and arc endpoints to be tangent.',
    };
  }

  createTangentConstraint(): SketchConstraintV6 {
    this.assertActive();
    const availability = this.tangentAvailability();
    if (!availability.enabled) throw new RangeError(availability.reason);
    const references = this.eligibleConstraintReferences()
      .sort((a, b) => {
        const order =
          this.entities.findIndex((entity) => entity.id === a.entityId) -
          this.entities.findIndex((entity) => entity.id === b.entityId);
        const roles = ['start', 'end'];
        return order || roles.indexOf(a.target) - roles.indexOf(b.target);
      })
      .map((reference) => this.constraintReference(reference));
    return this.appendConstraint('Create Tangent constraint', {
      type: 'tangent',
      id: this.constraintAllocator.allocate(),
      first: references[0],
      second: references[1],
    });
  }

  createConcentricConstraint(): SketchConstraintV6 {
    const [first, second] = this.selectedCurves(2);
    return this.appendConstraint('Create concentric constraint', {
      type: 'concentric',
      id: this.constraintAllocator.allocate(),
      firstCurveId: first.id,
      secondCurveId: second.id,
    });
  }

  editDistanceConstraint(constraintId: string, value: number): boolean {
    if (!Number.isFinite(value) || value <= 0) {
      throw new RangeError('Distance target must be positive and finite.');
    }
    let found = false;
    const constraints = this.constraints.map((constraint): SketchConstraintV6 => {
      if (constraint.id !== constraintId) return structuredClone(constraint);
      if (constraint.type !== 'distance') {
        throw new RangeError(`Constraint '${constraintId}' is not a distance constraint.`);
      }
      found = true;
      return { ...constraint, value };
    });
    if (!found) throw new RangeError(`Constraint '${constraintId}' does not exist.`);
    return this.replaceDocumentState('Edit distance constraint', this.entities, constraints);
  }

  editFixedPointConstraint(constraintId: string, positionValue: Point2V1): boolean {
    const position = assertFinitePoint(positionValue, 'Fixed-point target');
    let found = false;
    const constraints = this.constraints.map((constraint): SketchConstraintV6 => {
      if (constraint.id !== constraintId) return structuredClone(constraint);
      if (constraint.type !== 'fixed-point') {
        throw new RangeError(`Constraint '${constraintId}' is not a fixed-point constraint.`);
      }
      found = true;
      return { ...constraint, position };
    });
    if (!found) throw new RangeError(`Constraint '${constraintId}' does not exist.`);
    return this.replaceDocumentState('Edit fixed-point constraint', this.entities, constraints);
  }

  editAngleConstraint(constraintId: string, valueRadians: number): boolean {
    this.validateAngleTarget(valueRadians);
    let found = false;
    const constraints = this.constraints.map((constraint): SketchConstraintV6 => {
      if (constraint.id !== constraintId) return structuredClone(constraint);
      if (constraint.type !== 'angle') {
        throw new RangeError(`Constraint '${constraintId}' is not an angle constraint.`);
      }
      found = true;
      return { ...constraint, value: valueRadians };
    });
    if (!found) throw new RangeError(`Constraint '${constraintId}' does not exist.`);
    return this.replaceDocumentState('Edit angle constraint', this.entities, constraints);
  }

  editRadialDimensionConstraint(constraintId: string, value: number): boolean {
    if (!Number.isFinite(value) || value <= 0) {
      throw new RangeError('Radial dimension target must be positive and finite.');
    }
    let found = false;
    const constraints = this.constraints.map((constraint): SketchConstraintV6 => {
      if (constraint.id !== constraintId) return structuredClone(constraint);
      if (constraint.type !== 'radial-dimension') {
        throw new RangeError(`Constraint '${constraintId}' is not a radial dimension.`);
      }
      found = true;
      return { ...constraint, value };
    });
    if (!found) throw new RangeError(`Constraint '${constraintId}' does not exist.`);
    return this.replaceDocumentState('Edit radial dimension', this.entities, constraints);
  }

  deleteConstraint(constraintId = this.selectedConstraintId): boolean {
    if (constraintId === undefined) return false;
    if (!this.constraints.some((constraint) => constraint.id === constraintId)) {
      throw new RangeError(`Constraint '${constraintId}' does not exist.`);
    }
    const committed = this.replaceDocumentState(
      'Delete sketch constraint',
      this.entities,
      this.constraints.filter((constraint) => constraint.id !== constraintId),
    );
    if (committed && this.selectedConstraintId === constraintId) {
      this.selectedConstraintId = undefined;
      this.publish();
    }
    return committed;
  }

  applySolvedSketch(sketchValue: SketchV6): void {
    this.assertActive();
    const validated = validateCadDocumentV6({
      documentVersion: 6,
      units: 'millimeter',
      sketches: [sketchValue],
      features: [],
    }).sketches[0];
    if (validated.id !== this.sourceIdentity?.id) {
      throw new RangeError(`Solved sketch '${validated.id}' does not match the loaded source.`);
    }
    if (JSON.stringify(validated.constraints) !== JSON.stringify(this.constraints)) {
      throw new RangeError('Solved sketch changed authoritative constraint declarations.');
    }
    if (
      validated.entities.length !== this.entities.length ||
      validated.entities.some(
        (entity, index) =>
          entity.id !== this.entities[index].id || entity.type !== this.entities[index].type,
      )
    ) {
      throw new RangeError('Solved sketch changed stable entity identities or order.');
    }
    this.entities = cloneEntities(validated.entities);
    this.lastAction = 'Applied correlated solved geometry.';
    this.publish();
  }

  undo(): boolean {
    this.assertActive();
    const restored = this.history.undo({
      entities: this.entities,
      constraints: this.constraints,
    });
    if (!restored) return false;
    const validated = validatedDocumentState(
      restored.entities,
      restored.constraints,
      this.sourceIdentity,
    );
    this.entities = validated.entities;
    this.constraints = validated.constraints;
    this.selection = this.selection.filter((reference) => this.entities.some((entity) => entity.id === reference.entityId));
    if (!this.constraints.some((constraint) => constraint.id === this.selectedConstraintId)) {
      this.selectedConstraintId = undefined;
    }
    this.sourceRevision += 1;
    this.lastAction = 'Undid sketch transaction.';
    this.publish();
    return true;
  }

  redo(): boolean {
    this.assertActive();
    const restored = this.history.redo({
      entities: this.entities,
      constraints: this.constraints,
    });
    if (!restored) return false;
    const validated = validatedDocumentState(
      restored.entities,
      restored.constraints,
      this.sourceIdentity,
    );
    this.entities = validated.entities;
    this.constraints = validated.constraints;
    this.selection = this.selection.filter((reference) => this.entities.some((entity) => entity.id === reference.entityId));
    if (!this.constraints.some((constraint) => constraint.id === this.selectedConstraintId)) {
      this.selectedConstraintId = undefined;
    }
    this.sourceRevision += 1;
    this.lastAction = 'Redid sketch transaction.';
    this.publish();
    return true;
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.drag = undefined;
    this.panPointerScreen = undefined;
    this.listeners.clear();
    this.snapshot = this.buildSnapshot();
  }

  private appendEntities(label: string, additions: readonly SketchEntityV1[]): void {
    this.replaceEntities(label, [...this.entities, ...additions]);
  }

  private appendConstraint(label: string, constraint: SketchConstraintV6): SketchConstraintV6 {
    const committed = this.replaceDocumentState(label, this.entities, [...this.constraints, constraint]);
    if (!committed) throw new Error(`${label} transaction was unexpectedly empty.`);
    this.selectedConstraintId = constraint.id;
    this.publish();
    return structuredClone(constraint);
  }

  private selectedLines(expectedCount: 1 | 2): LineEntityV1[] {
    const entitySelections = this.selection.filter((reference) => reference.target === 'entity');
    const selected = entitySelections.map((reference) =>
      this.entities.find((entity): entity is LineEntityV1 =>
        entity.id === reference.entityId && entity.type === 'line',
      ),
    );
    const unique = new Set(selected.filter((line): line is LineEntityV1 => line !== undefined).map((line) => line.id));
    if (
      entitySelections.length !== expectedCount ||
      selected.some((line) => line === undefined) ||
      unique.size !== expectedCount
    ) {
      const noun = expectedCount === 1 ? 'line entity' : 'distinct line entities';
      throw new RangeError(`Select exactly ${expectedCount} ${noun} using whole-entity selection.`);
    }
    return selected as LineEntityV1[];
  }

  private selectedCurves(expectedCount: 1 | 2): (CircleEntityV1 | ArcEntityV1)[] {
    const entitySelections = this.selection.filter((reference) => reference.target === 'entity');
    const selected = entitySelections.map((reference) =>
      this.entities.find(
        (entity): entity is CircleEntityV1 | ArcEntityV1 =>
          entity.id === reference.entityId && (entity.type === 'circle' || entity.type === 'arc'),
      ),
    );
    const unique = new Map(
      selected
        .filter((curve): curve is CircleEntityV1 | ArcEntityV1 => curve !== undefined)
        .map((curve) => [curve.id, curve] as const),
    );
    if (
      this.selection.length !== expectedCount
      || entitySelections.length !== expectedCount
      || selected.some((curve) => curve === undefined)
      || unique.size !== expectedCount
    ) {
      const noun = expectedCount === 1 ? 'circle or arc' : 'distinct circles or arcs';
      throw new RangeError(`Select exactly ${expectedCount} ${noun} using whole-entity selection.`);
    }
    return [...unique.values()];
  }

  private validateAngleTarget(valueRadians: number): void {
    if (!Number.isFinite(valueRadians) || valueRadians <= -Math.PI || valueRadians >= Math.PI) {
      throw new RangeError('Directed angle target must be finite and strictly between -180 and 180 degrees.');
    }
  }

  private replaceEntities(label: string, nextValue: readonly SketchEntityV1[]): boolean {
    return this.replaceDocumentState(label, nextValue, this.constraints);
  }

  private replaceDocumentState(
    label: string,
    nextEntities: readonly SketchEntityV1[],
    nextConstraints: readonly SketchConstraintV6[],
  ): boolean {
    this.assertActive();
    const next = validatedDocumentState(nextEntities, nextConstraints, this.sourceIdentity);
    const before = {
      entities: cloneEntities(this.entities),
      constraints: structuredClone(this.constraints),
    };
    const committed = this.history.commit(label, before, next);
    if (!committed) return false;
    this.entities = next.entities;
    this.constraints = next.constraints;
    this.selection = this.selection.filter((reference) => this.entities.some((entity) => entity.id === reference.entityId));
    if (!this.constraints.some((constraint) => constraint.id === this.selectedConstraintId)) {
      this.selectedConstraintId = undefined;
    }
    this.sourceRevision += 1;
    this.lastAction = label;
    this.publish();
    return true;
  }

  private applyDrag(
    base: readonly SketchEntityV1[],
    references: readonly SketchSelectionReference[],
    moveEntities: boolean,
    delta: Point2V1,
  ): SketchEntityV1[] {
    if (moveEntities) {
      const ids = new Set(references.map((reference) => reference.entityId));
      return base.map((entity) => ids.has(entity.id) ? translateEntity(entity, delta) : cloneEntity(entity));
    }
    const reference = references[0];
    if (!reference) return cloneEntities(base);
    const entity = base.find((item) => item.id === reference.entityId);
    if (!entity) return cloneEntities(base);
    const sourcePoint = this.controlPointForDrag(entity, reference.target);
    if (!sourcePoint) return cloneEntities(base);
    const target = { x: sourcePoint.x + delta.x, y: sourcePoint.y + delta.y };
    return this.moveReferences(base, references, target);
  }

  private eligibleConstraintReferences(): SketchSelectionReference[] {
    return this.selection.filter((reference) => {
      const entity = this.entities.find((candidate) => candidate.id === reference.entityId);
      if (!entity) return false;
      if (entity.type === 'line') return reference.target === 'start' || reference.target === 'end';
      return reference.target === 'center' || (entity.type === 'arc' && (reference.target === 'start' || reference.target === 'end'));
    });
  }

  private constraintReference(reference: SketchSelectionReference): EntityPointReferenceV1 {
    if (reference.target !== 'start' && reference.target !== 'end' && reference.target !== 'center') {
      throw new RangeError(`Selection target '${reference.target}' is not solver-eligible.`);
    }
    return { entityId: reference.entityId, point: reference.target };
  }

  private moveReferences(
    entities: readonly SketchEntityV1[],
    references: readonly SketchSelectionReference[],
    target: Point2V1,
  ): SketchEntityV1[] {
    return entities.map((entity) => references.filter(reference => reference.entityId === entity.id)
      .reduce((current, reference) => this.entityWithControlPoint(current, reference.target, target), cloneEntity(entity)));
  }

  private entityWithControlPoint(
    entity: SketchEntityV1,
    target: SketchSelectionTarget,
    point: Point2V1,
  ): SketchEntityV1 {
    if (entity.type === 'line') {
      if (target === 'start') return { ...entity, start: { ...point }, end: clonePoint(entity.end) };
      if (target === 'end') return { ...entity, start: clonePoint(entity.start), end: { ...point } };
    }
    if (entity.type === 'circle') {
      if (target === 'center') return { ...entity, center: { ...point } };
      if (target === 'radius') return circleWithRadius(entity, Math.hypot(point.x - entity.center.x, point.y - entity.center.y));
    }
    if (entity.type === 'arc') {
      if (target === 'center') return { ...entity, center: { ...point } };
      if (target === 'radius') {
        const radius = Math.hypot(point.x - entity.center.x, point.y - entity.center.y);
        if (!(radius > 0)) throw new RangeError('Arc radius must remain positive.');
        return { ...entity, center: clonePoint(entity.center), radius };
      }
      if (target === 'arc-start' || target === 'start') {
        const angle = Math.atan2(point.y - entity.center.y, point.x - entity.center.x);
        if (angle === entity.endAngle) throw new RangeError('Arc span must remain non-zero.');
        return { ...entity, center: clonePoint(entity.center), startAngle: angle };
      }
      if (target === 'arc-end' || target === 'end') {
        const angle = Math.atan2(point.y - entity.center.y, point.x - entity.center.x);
        if (angle === entity.startAngle) throw new RangeError('Arc span must remain non-zero.');
        return { ...entity, center: clonePoint(entity.center), endAngle: angle };
      }
    }
    throw new RangeError(`Control '${target}' is not valid for '${entity.type}'.`);
  }

  private controlPointForDrag(entity: SketchEntityV1, target: SketchSelectionTarget): Point2V1 | undefined {
    if (entity.type === 'line') return target === 'start' ? entity.start : target === 'end' ? entity.end : undefined;
    if (target === 'center') return entity.center;
    if (entity.type === 'circle' && target === 'radius') return { x: entity.center.x + entity.radius, y: entity.center.y };
    if (entity.type === 'arc' && target === 'radius') {
      const middleAngle = entity.startAngle + positiveAngleDelta(entity.startAngle, entity.endAngle) / 2;
      return {
        x: entity.center.x + Math.cos(middleAngle) * entity.radius,
        y: entity.center.y + Math.sin(middleAngle) * entity.radius,
      };
    }
    if (entity.type === 'arc' && (target === 'arc-start' || target === 'start')) {
      return {
        x: entity.center.x + Math.cos(entity.startAngle) * entity.radius,
        y: entity.center.y + Math.sin(entity.startAngle) * entity.radius,
      };
    }
    if (entity.type === 'arc' && (target === 'arc-end' || target === 'end')) {
      return {
        x: entity.center.x + Math.cos(entity.endAngle) * entity.radius,
        y: entity.center.y + Math.sin(entity.endAngle) * entity.radius,
      };
    }
    return undefined;
  }

  private clearTransient(): void {
    this.hover = undefined;
    this.pointerWorld = undefined;
    this.snapPreview = undefined;
    this.gesture = undefined;
    this.drag = undefined;
    this.panPointerScreen = undefined;
  }

  private buildSnapshot(): SketchEditorSnapshot {
    return {
      entities: cloneEntities(this.entities),
      constraints: structuredClone(this.constraints),
      ...(this.sourceIdentity === undefined ? {} : { sourceIdentity: { ...this.sourceIdentity } }),
      camera: { center: clonePoint(this.camera.center), pixelsPerMillimeter: this.camera.pixelsPerMillimeter },
      viewport: { ...this.viewport },
      activeTool: this.activeTool,
      gridEnabled: this.gridEnabled,
      snapEnabled: this.snapEnabled,
      constructionVisible: this.constructionVisible,
      selection: this.selection.map((reference) => ({ ...reference })),
      ...(this.hover === undefined ? {} : { hover: { ...this.hover } }),
      ...(this.pointerWorld === undefined ? {} : { pointerWorld: clonePoint(this.pointerWorld) }),
      ...(this.snapPreview === undefined ? {} : { snapPreview: { ...this.snapPreview, point: clonePoint(this.snapPreview.point) } }),
      ...(this.gesture === undefined ? {} : { gesture: { ...this.gesture, points: this.gesture.points.map(clonePoint) } }),
      ...(this.lastAction === undefined ? {} : { lastAction: this.lastAction }),
      profileDiagnostic: diagnoseSketchProfile({
        id: this.sourceIdentity?.id ?? 'editor-source',
        entities: this.entities,
        constraints: this.constraints,
      }),
      nextEntitySequence: this.allocator.nextSequence,
      nextConstraintSequence: this.constraintAllocator.nextSequence,
      ...(this.selectedConstraintId === undefined
        ? {}
        : { selectedConstraintId: this.selectedConstraintId }),
      sourceRevision: this.sourceRevision,
      canUndo: this.history.canUndo,
      canRedo: this.history.canRedo,
      disposed: this.disposed,
    };
  }

  private publish(): void {
    if (this.disposed) return;
    this.snapshot = this.buildSnapshot();
    this.listeners.forEach((listener) => listener());
  }

  private assertActive(): void {
    if (this.disposed) throw new Error('SketchEditorController has been disposed and cannot be reused.');
  }
}

export { lineLength };
