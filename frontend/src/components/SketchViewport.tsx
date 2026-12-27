import {
  useCallback,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type KeyboardEvent,
  type PointerEvent,
} from 'react';
import type { Point2V1, SketchEntityV1 } from '../engine/cad-contract';
import { pixelEvidenceAcceptanceEnabled } from '../rendering/pixel-evidence-acceptance';
import {
  calculateSketchCanvasBackingSize,
  worldToScreen,
} from '../sketch/sketch-camera';
import { SketchEditorController } from '../sketch/sketch-editor-controller';
import {
  canvasArcSweepFromWorldAngles,
  controlPoint,
} from '../sketch/sketch-geometry';
import {
  buildConstraintAnnotations,
  formatAngleDegrees,
  hitTestConstraintAnnotation,
} from '../sketch/sketch-constraint-annotations';
import { calculateSketchGrid } from '../sketch/sketch-grid';
import type {
  SketchEditorSnapshot,
  SketchSelectionReference,
  SketchTool,
} from '../sketch/sketch-types';

interface SketchViewportProps {
  hidden: boolean;
  controller: SketchEditorController;
}

interface ActivePointer {
  x: number;
  y: number;
  mode: 'controller' | 'shift-select' | 'pinch';
}

const TOOLS: readonly SketchTool[] = ['select', 'line', 'rectangle', 'circle', 'arc'];
const HANDLE_TARGETS = ['start', 'end', 'center', 'radius', 'arc-start', 'arc-end'] as const;

function toolLabel(tool: SketchTool): string {
  return tool.charAt(0).toUpperCase() + tool.slice(1);
}

function pointerPosition(
  event: Pick<globalThis.PointerEvent, 'clientX' | 'clientY'>,
  element: HTMLElement,
): Point2V1 {
  const bounds = element.getBoundingClientRect();
  return { x: event.clientX - bounds.left, y: event.clientY - bounds.top };
}

function drawLine(
  context: CanvasRenderingContext2D,
  start: Point2V1,
  end: Point2V1,
): void {
  context.moveTo(start.x, start.y);
  context.lineTo(end.x, end.y);
}

function entityPath(
  context: CanvasRenderingContext2D,
  entity: SketchEntityV1,
  snapshot: SketchEditorSnapshot,
): void {
  const { camera, viewport } = snapshot;
  if (entity.type === 'line') {
    drawLine(
      context,
      worldToScreen(entity.start, camera, viewport),
      worldToScreen(entity.end, camera, viewport),
    );
    return;
  }
  const center = worldToScreen(entity.center, camera, viewport);
  const radius = entity.radius * camera.pixelsPerMillimeter;
  if (entity.type === 'circle') {
    context.arc(center.x, center.y, radius, 0, Math.PI * 2);
    return;
  }
  const sweep = canvasArcSweepFromWorldAngles(entity.startAngle, entity.endAngle);
  context.arc(
    center.x,
    center.y,
    radius,
    sweep.startAngle,
    sweep.endAngle,
    sweep.counterclockwise,
  );
}

function drawGrid(
  context: CanvasRenderingContext2D,
  snapshot: SketchEditorSnapshot,
): number {
  const grid = calculateSketchGrid(snapshot.camera, snapshot.viewport);
  const { width, height } = snapshot.viewport;
  const vertical = (x: number) => worldToScreen({ x, y: 0 }, snapshot.camera, snapshot.viewport).x;
  const horizontal = (y: number) => worldToScreen({ x: 0, y }, snapshot.camera, snapshot.viewport).y;

  if (snapshot.gridEnabled && grid.minorSpacing !== undefined) {
    context.beginPath();
    context.strokeStyle = '#172539';
    context.lineWidth = 1;
    grid.verticalMinor.forEach((value) => drawLine(context, { x: vertical(value), y: 0 }, { x: vertical(value), y: height }));
    grid.horizontalMinor.forEach((value) => drawLine(context, { x: 0, y: horizontal(value) }, { x: width, y: horizontal(value) }));
    context.stroke();
  }

  if (snapshot.gridEnabled) {
    context.beginPath();
    context.strokeStyle = '#26384f';
    context.lineWidth = 1;
    grid.verticalMajor.forEach((value) => drawLine(context, { x: vertical(value), y: 0 }, { x: vertical(value), y: height }));
    grid.horizontalMajor.forEach((value) => drawLine(context, { x: 0, y: horizontal(value) }, { x: width, y: horizontal(value) }));
    context.stroke();
  }

  const origin = worldToScreen({ x: 0, y: 0 }, snapshot.camera, snapshot.viewport);
  context.beginPath();
  context.strokeStyle = '#9d4e52';
  context.lineWidth = 1.5;
  drawLine(context, { x: 0, y: origin.y }, { x: width, y: origin.y });
  context.stroke();
  context.beginPath();
  context.strokeStyle = '#4f8c68';
  drawLine(context, { x: origin.x, y: 0 }, { x: origin.x, y: height });
  context.stroke();
  context.fillStyle = '#d6e1ee';
  context.font = '600 11px ui-sans-serif, system-ui, sans-serif';
  context.fillText('X', Math.max(5, width - 16), Math.min(height - 5, Math.max(14, origin.y - 7)));
  context.fillText('Y', Math.min(width - 14, Math.max(7, origin.x + 7)), 14);
  context.beginPath();
  context.arc(origin.x, origin.y, 3, 0, Math.PI * 2);
  context.fill();
  context.fillText('0,0', origin.x + 7, origin.y + 14);
  return grid.majorSpacing;
}

function selectedReference(
  selection: readonly SketchSelectionReference[],
  entityId: string,
): boolean {
  return selection.some((reference) => reference.entityId === entityId);
}

function drawHandle(
  context: CanvasRenderingContext2D,
  point: Point2V1,
  selected: boolean,
): void {
  context.beginPath();
  context.arc(point.x, point.y, selected ? 5 : 3.5, 0, Math.PI * 2);
  context.fillStyle = selected ? '#ffd18c' : '#d6e6f8';
  context.fill();
  context.strokeStyle = '#172230';
  context.lineWidth = 1;
  context.stroke();
}

function drawGesture(context: CanvasRenderingContext2D, snapshot: SketchEditorSnapshot): void {
  const gesture = snapshot.gesture;
  if (!gesture || gesture.type !== 'author' || gesture.points.length === 0 || !snapshot.pointerWorld) return;
  const points = [...gesture.points, snapshot.pointerWorld].map((point) =>
    worldToScreen(point, snapshot.camera, snapshot.viewport),
  );
  const first = points[0];
  const current = points[points.length - 1];
  context.save();
  context.beginPath();
  context.strokeStyle = '#ffae57';
  context.lineWidth = 1.5;
  context.setLineDash([6, 5]);
  if (snapshot.activeTool === 'line') {
    drawLine(context, first, current);
  } else if (snapshot.activeTool === 'rectangle') {
    context.rect(first.x, first.y, current.x - first.x, current.y - first.y);
  } else if (snapshot.activeTool === 'circle') {
    context.arc(first.x, first.y, Math.hypot(current.x - first.x, current.y - first.y), 0, Math.PI * 2);
  } else if (snapshot.activeTool === 'arc' && points.length === 2) {
    context.arc(first.x, first.y, 4, 0, Math.PI * 2);
  } else if (snapshot.activeTool === 'arc') {
    const start = points[1];
    const centerWorld = gesture.points[0];
    const startWorld = gesture.points[1];
    const endWorld = snapshot.pointerWorld;
    const sweep = canvasArcSweepFromWorldAngles(
      Math.atan2(startWorld.y - centerWorld.y, startWorld.x - centerWorld.x),
      Math.atan2(endWorld.y - centerWorld.y, endWorld.x - centerWorld.x),
    );
    context.arc(
      first.x,
      first.y,
      Math.hypot(start.x - first.x, start.y - first.y),
      sweep.startAngle,
      sweep.endAngle,
      sweep.counterclockwise,
    );
  }
  context.stroke();
  context.restore();
}

function drawConstraintAnnotations(
  context: CanvasRenderingContext2D,
  snapshot: SketchEditorSnapshot,
): void {
  const annotations = buildConstraintAnnotations(
    snapshot.entities,
    snapshot.constraints,
    snapshot.camera,
    snapshot.viewport,
  );
  annotations.forEach((annotation) => {
    const selected = annotation.constraintId === snapshot.selectedConstraintId;
    context.save();
    context.strokeStyle = selected ? '#ffd18c' : '#c6a5ff';
    context.fillStyle = selected ? '#ffd18c' : '#d8c4ff';
    context.lineWidth = selected ? 2.2 : 1.4;
    context.font = '600 11px ui-sans-serif, system-ui, sans-serif';
    if (annotation.type === 'coincident' || annotation.type === 'point-on-line' || annotation.type === 'point-on-circle') {
      context.beginPath();context.arc(annotation.anchor.x,annotation.anchor.y,6,0,Math.PI*2);context.stroke();
      context.beginPath();context.moveTo(annotation.anchor.x-9,annotation.anchor.y);context.lineTo(annotation.anchor.x+9,annotation.anchor.y);context.stroke();
    } else if (annotation.type === 'fixed-point') {
      context.beginPath();
      context.rect(annotation.anchor.x - 5, annotation.anchor.y - 5, 10, 10);
      context.moveTo(annotation.anchor.x + 5, annotation.anchor.y - 5);
      context.lineTo(annotation.label.x - 2, annotation.label.y + 2);
      context.stroke();
    } else if (annotation.type === 'angle' && annotation.arc) {
      context.beginPath();
      context.arc(
        annotation.arc.center.x,
        annotation.arc.center.y,
        annotation.arc.radius,
        annotation.arc.startAngle,
        annotation.arc.endAngle,
        annotation.arc.anticlockwise,
      );
      context.stroke();
    } else if (annotation.type === 'horizontal' || annotation.type === 'vertical') {
      context.beginPath();
      if (annotation.type === 'horizontal') {
        drawLine(context, { x: annotation.anchor.x - 8, y: annotation.anchor.y }, { x: annotation.anchor.x + 8, y: annotation.anchor.y });
      } else {
        drawLine(context, { x: annotation.anchor.x, y: annotation.anchor.y - 8 }, { x: annotation.anchor.x, y: annotation.anchor.y + 8 });
      }
      context.stroke();
    } else if (
      (annotation.type === 'parallel' || annotation.type === 'equal-length') &&
      annotation.first && annotation.second
    ) {
      context.beginPath();
      [annotation.first, annotation.second].forEach((point) => {
        drawLine(context, { x: point.x - 4, y: point.y - 6 }, { x: point.x + 4, y: point.y + 6 });
        if (annotation.type === 'parallel') {
          drawLine(context, { x: point.x + 1, y: point.y - 6 }, { x: point.x + 9, y: point.y + 6 });
        }
      });
      context.stroke();
    } else if (annotation.type === 'perpendicular') {
      context.beginPath();
      context.moveTo(annotation.anchor.x - 7, annotation.anchor.y);
      context.lineTo(annotation.anchor.x, annotation.anchor.y);
      context.lineTo(annotation.anchor.x, annotation.anchor.y - 7);
      context.stroke();
    } else if (annotation.type === 'distance' && annotation.first && annotation.second) {
      const offset = {
        x: annotation.label.x - annotation.anchor.x,
        y: annotation.label.y - annotation.anchor.y,
      };
      const firstOffset = { x: annotation.first.x + offset.x, y: annotation.first.y + offset.y };
      const secondOffset = { x: annotation.second.x + offset.x, y: annotation.second.y + offset.y };
      context.beginPath();
      drawLine(context, annotation.first, firstOffset);
      drawLine(context, annotation.second, secondOffset);
      drawLine(context, firstOffset, secondOffset);
      context.stroke();
    }
    const textWidth = context.measureText(annotation.text).width;
    context.fillStyle = selected ? 'rgba(80, 56, 14, 0.94)' : 'rgba(31, 21, 49, 0.94)';
    context.fillRect(annotation.label.x - textWidth / 2 - 4, annotation.label.y - 11, textWidth + 8, 16);
    context.fillStyle = selected ? '#fff0c8' : '#f0e8ff';
    context.fillText(annotation.text, annotation.label.x - textWidth / 2, annotation.label.y + 1);
    context.restore();
  });
}

function renderSketch(
  context: CanvasRenderingContext2D,
  snapshot: SketchEditorSnapshot,
  pixelRatio: number,
): number {
  const { width, height } = snapshot.viewport;
  context.setTransform(pixelRatio, 0, 0, pixelRatio, 0, 0);
  context.clearRect(0, 0, width, height);
  const majorSpacing = drawGrid(context, snapshot);
  const diagnosticEntityId = snapshot.profileDiagnostic.entityId;

  snapshot.entities.forEach((entity) => {
    const selected = selectedReference(snapshot.selection, entity.id);
    const hovered = snapshot.hover?.entityId === entity.id;
    const diagnostic = diagnosticEntityId === entity.id;
    context.beginPath();
    entityPath(context, entity, snapshot);
    context.strokeStyle = diagnostic
      ? '#ff7f87'
      : selected
        ? '#ffc36f'
        : hovered
          ? '#a9d4ff'
          : '#65a7ff';
    context.lineWidth = selected || hovered || diagnostic ? 2.7 : 1.8;
    context.stroke();

    if (selected) {
      HANDLE_TARGETS.forEach((target) => {
        const worldPoint = controlPoint(entity, target);
        if (!worldPoint) return;
        const explicitlySelected = snapshot.selection.some(
          (reference) => reference.entityId === entity.id && reference.target === target,
        );
        drawHandle(
          context,
          worldToScreen(worldPoint, snapshot.camera, snapshot.viewport),
          explicitlySelected,
        );
      });
    }
  });

  drawConstraintAnnotations(context, snapshot);

  drawGesture(context, snapshot);

  if (snapshot.snapPreview) {
    const point = worldToScreen(snapshot.snapPreview.point, snapshot.camera, snapshot.viewport);
    context.save();
    context.strokeStyle = '#7ef0b2';
    context.fillStyle = 'rgba(126, 240, 178, 0.16)';
    context.lineWidth = 1.5;
    context.beginPath();
    context.arc(point.x, point.y, 7, 0, Math.PI * 2);
    context.fill();
    context.stroke();
    context.beginPath();
    drawLine(context, { x: point.x - 10, y: point.y }, { x: point.x + 10, y: point.y });
    drawLine(context, { x: point.x, y: point.y - 10 }, { x: point.x, y: point.y + 10 });
    context.stroke();
    context.restore();
  }

  return majorSpacing;
}

function editableTarget(target: EventTarget | null): boolean {
  return target instanceof HTMLInputElement ||
    target instanceof HTMLTextAreaElement ||
    target instanceof HTMLSelectElement ||
    (target instanceof HTMLElement && target.isContentEditable);
}

function coordinateLabel(point: Point2V1 | undefined): string {
  return point ? `X ${point.x.toFixed(3)} mm · Y ${point.y.toFixed(3)} mm` : 'Pointer outside canvas';
}

export function SketchViewport({ hidden, controller }: SketchViewportProps) {
  const snapshot = useSyncExternalStore(
    controller.subscribe,
    controller.getSnapshot,
    controller.getSnapshot,
  );
  const containerRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const activePointers = useRef(new Map<number, ActivePointer>());
  const pinchDistance = useRef<number>();
  const pinchMidpoint = useRef<Point2V1>();
  const spacePressed = useRef(false);
  const [majorGridSpacing, setMajorGridSpacing] = useState(1);
  const [backingRevision, setBackingRevision] = useState(0);
  const [interactionError, setInteractionError] = useState('');
  const [angleDegrees, setAngleDegrees] = useState('90');

  const clearActivePointers = useCallback(() => {
    const container = containerRef.current;
    const hadPointers = activePointers.current.size > 0;
    const pointerIds = [...activePointers.current.keys()];
    activePointers.current.clear();
    if (container) {
      pointerIds.forEach((pointerId) => {
        if (container.hasPointerCapture(pointerId)) container.releasePointerCapture(pointerId);
      });
    }
    pinchDistance.current = undefined;
    pinchMidpoint.current = undefined;
    const current = controller.getSnapshot();
    if (!current.disposed && (hadPointers || current.gesture || current.pointerWorld || current.hover || current.snapPreview)) {
      controller.cancel();
      controller.clearPointer();
    }
  }, [controller]);

  const runAction = useCallback((action: () => void) => {
    try {
      setInteractionError('');
      action();
    } catch (error: unknown) {
      setInteractionError(error instanceof Error ? error.message : String(error));
    }
  }, []);

  const resizeCurrent = useCallback(() => {
    const container = containerRef.current;
    const canvas = canvasRef.current;
    if (!container || !canvas) return;
    const bounds = container.getBoundingClientRect();
    const size = calculateSketchCanvasBackingSize(bounds.width, bounds.height, window.devicePixelRatio);
    const backingChanged = canvas.width !== size.backingWidth || canvas.height !== size.backingHeight;
    if (canvas.width !== size.backingWidth) canvas.width = size.backingWidth;
    if (canvas.height !== size.backingHeight) canvas.height = size.backingHeight;
    if (backingChanged) setBackingRevision((revision) => revision + 1);
    const current = controller.getSnapshot().viewport;
    if (current.width !== size.width || current.height !== size.height) {
      controller.setViewportSize({ width: size.width, height: size.height });
    }
  }, [controller]);

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return undefined;
    const observer = new ResizeObserver(resizeCurrent);
    observer.observe(container);
    window.addEventListener('resize', resizeCurrent);
    let query: MediaQueryList | undefined;
    const handleDprChange = () => {
      resizeCurrent();
      watchDpr();
    };
    const watchDpr = () => {
      query?.removeEventListener('change', handleDprChange);
      query = window.matchMedia(`(resolution: ${window.devicePixelRatio}dppx)`);
      query.addEventListener('change', handleDprChange);
    };
    watchDpr();
    resizeCurrent();
    return () => {
      observer.disconnect();
      window.removeEventListener('resize', resizeCurrent);
      query?.removeEventListener('change', handleDprChange);
    };
  }, [resizeCurrent]);

  useEffect(() => {
    if (hidden) return undefined;
    const frame = window.requestAnimationFrame(resizeCurrent);
    return () => window.cancelAnimationFrame(frame);
  }, [hidden, resizeCurrent]);

  useEffect(() => {
    if (hidden) clearActivePointers();
  }, [clearActivePointers, hidden]);

  useEffect(() => () => clearActivePointers(), [clearActivePointers]);

  useEffect(() => {
    const canvas = canvasRef.current;
    const context = canvas?.getContext('2d');
    if (!canvas || !context || snapshot.viewport.width <= 0 || snapshot.viewport.height <= 0) return undefined;
    const frame = window.requestAnimationFrame(() => {
      const pixelRatio = canvas.width / snapshot.viewport.width;
      try {
        const spacing = renderSketch(context, snapshot, pixelRatio);
        setMajorGridSpacing((current) => current === spacing ? current : spacing);
      } catch (error: unknown) {
        setInteractionError(error instanceof Error ? error.message : String(error));
      }
    });
    return () => window.cancelAnimationFrame(frame);
  }, [backingRevision, snapshot]);

  const handleWheel = useCallback((event: globalThis.WheelEvent) => {
    const container = containerRef.current;
    if (!container || hidden) return;
    event.preventDefault();
    const point = pointerPosition(event, container);
    const delta = Math.max(-500, Math.min(500, event.deltaY));
    runAction(() => controller.zoomAt(point, Math.exp(-delta * 0.0015)));
  }, [controller, hidden, runAction]);

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return undefined;
    container.addEventListener('wheel', handleWheel, { passive: false });
    return () => container.removeEventListener('wheel', handleWheel);
  }, [handleWheel]);

  const handlePointerDown = (event: PointerEvent<HTMLDivElement>) => {
    if (event.pointerType === 'mouse' && event.button !== 0 && event.button !== 1) return;
    const point = pointerPosition(event.nativeEvent, event.currentTarget);
    if (snapshot.activeTool === 'select' && event.button === 0) {
      const annotationId = hitTestConstraintAnnotation(
        buildConstraintAnnotations(
          snapshot.entities,
          snapshot.constraints,
          snapshot.camera,
          snapshot.viewport,
        ),
        point,
      );
      if (annotationId !== undefined) {
        event.currentTarget.focus();
        runAction(() => controller.selectConstraint(annotationId));
        event.preventDefault();
        return;
      }
    }
    event.currentTarget.focus();
    event.currentTarget.setPointerCapture(event.pointerId);
    const mode: ActivePointer['mode'] =
      snapshot.activeTool === 'select' && event.shiftKey && event.button === 0
        ? 'shift-select'
        : 'controller';
    activePointers.current.set(event.pointerId, { ...point, mode });

    if (activePointers.current.size === 2) {
      activePointers.current.forEach((pointer) => { pointer.mode = 'pinch'; });
      controller.cancel();
      const pointers = [...activePointers.current.values()];
      pinchDistance.current = Math.hypot(pointers[0].x - pointers[1].x, pointers[0].y - pointers[1].y);
      pinchMidpoint.current = {
        x: (pointers[0].x + pointers[1].x) / 2,
        y: (pointers[0].y + pointers[1].y) / 2,
      };
      event.preventDefault();
      return;
    }

    runAction(() => {
      if (mode === 'shift-select') controller.selectAt(point, true);
      else controller.beginPointer(point, {
        button: event.button,
        shiftKey: event.shiftKey,
        pan: event.button === 1 || spacePressed.current,
        pointerType: event.pointerType,
      });
    });
    event.preventDefault();
  };

  const handlePointerMove = (event: PointerEvent<HTMLDivElement>) => {
    const point = pointerPosition(event.nativeEvent, event.currentTarget);
    const active = activePointers.current.get(event.pointerId);
    if (active) {
      active.x = point.x;
      active.y = point.y;
    }
    const pointers = [...activePointers.current.values()];
    if (pointers.length >= 2 && pointers.every((pointer) => pointer.mode === 'pinch')) {
      const distance = Math.hypot(pointers[0].x - pointers[1].x, pointers[0].y - pointers[1].y);
      const midpoint = { x: (pointers[0].x + pointers[1].x) / 2, y: (pointers[0].y + pointers[1].y) / 2 };
      const previousDistance = pinchDistance.current;
      const previousMidpoint = pinchMidpoint.current;
      runAction(() => {
        if (previousMidpoint) controller.panBy({ x: midpoint.x - previousMidpoint.x, y: midpoint.y - previousMidpoint.y });
        if (previousDistance && distance > 0) controller.zoomAt(midpoint, distance / previousDistance);
      });
      pinchDistance.current = distance;
      pinchMidpoint.current = midpoint;
      event.preventDefault();
      return;
    }
    runAction(() => {
      if (!active) controller.hoverAt(point);
      else if (active.mode === 'controller') controller.updatePointer(point);
      else controller.hoverAt(point);
    });
    if (active) event.preventDefault();
  };

  const finishPointer = (event: PointerEvent<HTMLDivElement>) => {
    const point = pointerPosition(event.nativeEvent, event.currentTarget);
    const active = activePointers.current.get(event.pointerId);
    activePointers.current.delete(event.pointerId);
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
    if (active?.mode === 'controller') {
      runAction(() => { controller.endPointer(point, { shiftKey: event.shiftKey }); });
    }
    if (activePointers.current.size < 2) {
      pinchDistance.current = undefined;
      pinchMidpoint.current = undefined;
    }
  };

  const handlePointerCancel = (event: PointerEvent<HTMLDivElement>) => {
    activePointers.current.delete(event.pointerId);
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
    pinchDistance.current = undefined;
    pinchMidpoint.current = undefined;
    runAction(() => controller.cancel());
  };

  const handleLostPointerCapture = (event: PointerEvent<HTMLDivElement>) => {
    const active = activePointers.current.get(event.pointerId);
    if (!active) return;
    activePointers.current.delete(event.pointerId);
    if (activePointers.current.size < 2) {
      pinchDistance.current = undefined;
      pinchMidpoint.current = undefined;
    }
    runAction(() => {
      controller.cancel();
      controller.clearPointer();
    });
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (editableTarget(event.target)) return;
    const key = event.key.toLowerCase();
    if (event.key === ' ') {
      spacePressed.current = true;
      event.preventDefault();
      return;
    }
    const command = event.ctrlKey || event.metaKey;
    let handled = true;
    runAction(() => {
      if (command && key === 'z') {
        if (event.shiftKey) controller.redo();
        else controller.undo();
      } else if (event.ctrlKey && key === 'y') controller.redo();
      else if (event.key === 'Escape') controller.cancel();
      else if (event.key === 'Delete' || event.key === 'Backspace') {
        if (snapshot.selectedConstraintId !== undefined) controller.deleteConstraint();
        else controller.deleteSelection();
      }
      else if (!command && !event.altKey && key === 'v') controller.setTool('select');
      else if (!command && !event.altKey && key === 'l') controller.setTool('line');
      else if (!command && !event.altKey && key === 'r') controller.setTool('rectangle');
      else if (!command && !event.altKey && key === 'c') controller.setTool('circle');
      else if (!command && !event.altKey && key === 'a') controller.setTool('arc');
      else if (!command && !event.altKey && key === 't') controller.createTangentConstraint();
      else if (!command && !event.altKey && key === 'f') controller.fitView();
      else if (!command && !event.altKey && key === 'g') controller.setGridEnabled(!snapshot.gridEnabled);
      else if (!command && !event.altKey && key === 'n') controller.setSnapEnabled(!snapshot.snapEnabled);
      else if (event.key.startsWith('Arrow')) {
        const step = event.altKey ? 0.01 : event.shiftKey ? 1 : 0.1;
        const delta = event.key === 'ArrowLeft'
          ? { x: -step, y: 0 }
          : event.key === 'ArrowRight'
            ? { x: step, y: 0 }
            : event.key === 'ArrowUp'
              ? { x: 0, y: step }
              : { x: 0, y: -step };
        controller.nudgeSelection(delta);
      } else handled = false;
    });
    if (handled) event.preventDefault();
  };

  const snapLabel = snapshot.snapPreview
    ? `Snap: ${snapshot.snapPreview.category}`
    : snapshot.snapEnabled
      ? 'Snap: no candidate'
      : 'Snap: off';
  const supported = snapshot.profileDiagnostic.code === 'supported-closed-line-loop'
    || snapshot.profileDiagnostic.code === 'supported-profile-region';
  const liveStatus = [
    `Active tool ${snapshot.activeTool}.`,
    snapLabel,
    `Profile ${snapshot.profileDiagnostic.code}.`,
    `${snapshot.selection.length} selection references.`,
    `${snapshot.constraints.length} constraints.`,
    snapshot.selectedConstraintId === undefined
      ? 'No selected constraint.'
      : `Selected constraint ${snapshot.selectedConstraintId}.`,
    snapshot.lastAction ?? '',
  ].filter(Boolean).join(' ');

  const pointHandles: SketchSelectionReference[] = snapshot.entities.flatMap(
    (entity): SketchSelectionReference[] => entity.type === 'line'
      ? [
          { entityId: entity.id, target: 'start' },
          { entityId: entity.id, target: 'end' },
        ]
      : entity.type === 'arc'
        ? [{entityId:entity.id,target:'center'},{entityId:entity.id,target:'start'},{entityId:entity.id,target:'end'}]
        : [{ entityId: entity.id, target: 'center' }],
  );
  const selectedLineEntityIds = snapshot.selection
    .filter((reference) => reference.target === 'entity')
    .map((reference) => snapshot.entities.find(
      (entity) => entity.id === reference.entityId && entity.type === 'line',
    )?.id)
    .filter((id): id is string => id !== undefined);
  const exactLineSelection = (
    count: number,
  ) => snapshot.selection.length === count && new Set(selectedLineEntityIds).size === count;
  const selectedCurveEntityIds = snapshot.selection
    .filter((reference) => reference.target === 'entity')
    .map((reference) => snapshot.entities.find(
      (entity) => entity.id === reference.entityId && (entity.type === 'circle' || entity.type === 'arc'),
    )?.id)
    .filter((id): id is string => id !== undefined);
  const exactCurveSelection = (
    count: number,
  ) => snapshot.selection.length === count && new Set(selectedCurveEntityIds).size === count;
  const oneLineReason = 'Select exactly one line using whole-entity selection.';
  const twoLineReason = 'Select exactly two distinct lines using whole-entity selection.';
  const oneCurveReason = 'Select exactly one circle or arc using whole-entity selection.';
  const twoCurveReason = 'Select exactly two distinct circles or arcs using whole-entity selection.';
  const acceptanceEvidenceEnabled = typeof window !== 'undefined'
    && pixelEvidenceAcceptanceEnabled(window.location.search);
  const acceptanceAngleAnnotations = acceptanceEvidenceEnabled
    ? buildConstraintAnnotations(
        snapshot.entities,
        snapshot.constraints,
        snapshot.camera,
        snapshot.viewport,
      ).filter((annotation) => annotation.type === 'angle' && annotation.arc !== undefined)
    : [];
  const acceptanceTangentAnnotations = acceptanceEvidenceEnabled
    ? buildConstraintAnnotations(
        snapshot.entities,
        snapshot.constraints,
        snapshot.camera,
        snapshot.viewport,
      ).filter((annotation) => annotation.type === 'tangent')
    : [];
  const acceptanceRadialAnnotations = acceptanceEvidenceEnabled
    ? buildConstraintAnnotations(
        snapshot.entities,
        snapshot.constraints,
        snapshot.camera,
        snapshot.viewport,
      ).filter((annotation) => (
        annotation.type === 'radial-dimension'
        || annotation.type === 'equal-radius'
        || annotation.type === 'concentric'
        || annotation.type === 'coincident'
        || annotation.type === 'point-on-line'
        || annotation.type === 'point-on-circle'
      ))
    : [];

  const togglePointHandle = (reference: SketchSelectionReference) => {
    const isSelected = snapshot.selection.some(
      (candidate) => candidate.entityId === reference.entityId && candidate.target === reference.target,
    );
    const eligible = snapshot.selection;
    controller.setSelection(
      isSelected
        ? eligible.filter(
            (candidate) => candidate.entityId !== reference.entityId || candidate.target !== reference.target,
          )
        : [...eligible, reference],
    );
    controller.selectConstraint(undefined);
  };

  return (
    <section className="canvas-region sketch-viewport" hidden={hidden} aria-label="World-space sketch editor">
      <div className="sub-toolbar sketch-toolbar" role="toolbar" aria-label="Sketch authoring controls">
        <div className="sketch-toolbar-group" role="group" aria-label="Sketch tools">
          {TOOLS.map((tool) => (
            <button
              type="button"
              key={tool}
              className={snapshot.activeTool === tool ? 'active' : ''}
              aria-label={`${toolLabel(tool)} sketch tool`}
              aria-pressed={snapshot.activeTool === tool}
              onClick={() => runAction(() => controller.setTool(tool))}
            >
              {toolLabel(tool)}
            </button>
          ))}
        </div>
        <span className="sketch-toolbar-separator" aria-hidden="true" />
        <div className="sketch-toolbar-group" role="group" aria-label="Sketch display controls">
          <button type="button" aria-pressed={snapshot.gridEnabled} onClick={() => controller.setGridEnabled(!snapshot.gridEnabled)}>Grid</button>
          <button type="button" aria-pressed={snapshot.snapEnabled} onClick={() => controller.setSnapEnabled(!snapshot.snapEnabled)}>Snap</button>
          <button
            type="button"
            disabled
            aria-pressed={snapshot.constructionVisible}
            title="Document v1 does not define construction geometry in this milestone."
          >
            Construction
          </button>
          <button type="button" onClick={() => controller.fitView()}>Fit</button>
          <button type="button" onClick={() => controller.resetView()}>Reset view</button>
        </div>
        <span className="sketch-toolbar-separator" aria-hidden="true" />
        <div className="sketch-toolbar-group" role="group" aria-label="Sketch constraint controls">
          <button
            type="button"
            disabled={!controller.pointConstraintAvailability(1).enabled}
            title={controller.pointConstraintAvailability(1).reason}
            onClick={() => runAction(() => { controller.createFixedPointConstraint(); })}
          >
            Fix point
          </button>
          <button
            type="button"
            disabled={!controller.pointConstraintAvailability(2).enabled}
            title={controller.pointConstraintAvailability(2).reason}
            onClick={() => runAction(() => { controller.createDistanceConstraint(); })}
          >
            Distance
          </button>
          <button type="button" disabled={!exactLineSelection(1)} title={exactLineSelection(1) ? 'Constrain selected line horizontal' : oneLineReason} onClick={() => runAction(() => { controller.createHorizontalConstraint(); })}>Horizontal</button>
          <button type="button" disabled={!exactLineSelection(1)} title={exactLineSelection(1) ? 'Constrain selected line vertical' : oneLineReason} onClick={() => runAction(() => { controller.createVerticalConstraint(); })}>Vertical</button>
          <button type="button" disabled={!exactLineSelection(1)} title={exactLineSelection(1) ? 'Capture selected line length' : oneLineReason} onClick={() => runAction(() => { controller.createLineLengthConstraint(); })}>Line length</button>
          <button type="button" disabled={!exactLineSelection(2)} title={exactLineSelection(2) ? 'Constrain selected lines parallel' : twoLineReason} onClick={() => runAction(() => { controller.createParallelConstraint(); })}>Parallel</button>
          <button type="button" disabled={!exactLineSelection(2)} title={exactLineSelection(2) ? 'Constrain selected lines perpendicular' : twoLineReason} onClick={() => runAction(() => { controller.createPerpendicularConstraint(); })}>Perpendicular</button>
          <button type="button" disabled={!exactLineSelection(2)} title={exactLineSelection(2) ? 'Constrain selected lines to equal length' : twoLineReason} onClick={() => runAction(() => { controller.createEqualLengthConstraint(); })}>Equal length</button>
          <label className="constraint-angle-input">
            Angle (°)
            <input type="number" step="any" min="-179.999999" max="179.999999" value={angleDegrees} onChange={(event) => setAngleDegrees(event.target.value)} aria-label="Directed angle target in degrees" />
          </label>
          <button type="button" disabled={!exactLineSelection(2)} title={exactLineSelection(2) ? 'Constrain directed angle from first selected line to second' : twoLineReason} onClick={() => runAction(() => {
            const value = Number(angleDegrees);
            if (!Number.isFinite(value)) throw new RangeError('Angle target must be finite.');
            controller.createAngleConstraint(value * Math.PI / 180);
          })}>Angle</button>
          {(['coincident','point-on-line','point-on-circle'] as const).map(type => {
            const availability=controller.incidenceAvailability(type);
            const label=type==='coincident'?'Coincident':type==='point-on-line'?'Point on line':'Point on circle';
            return <button key={type} type="button" disabled={!availability.enabled} title={availability.reason} onClick={()=>runAction(()=>{controller.createIncidenceConstraint(type);})}>{label}</button>;
          })}
          <button
            type="button"
            disabled={!controller.tangentAvailability().enabled}
            title={controller.tangentAvailability().reason}
            aria-label="Tangent constraint"
            onClick={() => runAction(() => { controller.createTangentConstraint(); })}
          >
            Tangent
          </button>
          <button type="button" disabled={!exactCurveSelection(1)} title={exactCurveSelection(1) ? 'Capture selected curve radius' : oneCurveReason} onClick={() => runAction(() => { controller.createRadialDimensionConstraint('radius'); })}>Radius</button>
          <button type="button" disabled={!exactCurveSelection(1)} title={exactCurveSelection(1) ? 'Capture selected curve diameter' : oneCurveReason} onClick={() => runAction(() => { controller.createRadialDimensionConstraint('diameter'); })}>Diameter</button>
          <button type="button" disabled={!exactCurveSelection(2)} title={exactCurveSelection(2) ? 'Constrain selected curves to equal radii' : twoCurveReason} onClick={() => runAction(() => { controller.createEqualRadiusConstraint(); })}>Equal radius</button>
          <button type="button" disabled={!exactCurveSelection(2)} title={exactCurveSelection(2) ? 'Constrain selected curves concentric' : twoCurveReason} onClick={() => runAction(() => { controller.createConcentricConstraint(); })}>Concentric</button>
          <button
            type="button"
            disabled={snapshot.selectedConstraintId === undefined}
            onClick={() => runAction(() => { controller.deleteConstraint(); })}
            aria-label="Delete selected constraint"
          >
            Delete constraint
          </button>
        </div>
        <span className="sketch-toolbar-separator" aria-hidden="true" />
        <div className="sketch-toolbar-group" role="group" aria-label="Sketch history controls">
          <button type="button" disabled={!snapshot.canUndo} onClick={() => controller.undo()} aria-label="Undo sketch transaction">Undo</button>
          <button type="button" disabled={!snapshot.canRedo} onClick={() => controller.redo()} aria-label="Redo sketch transaction">Redo</button>
          <button type="button" disabled={snapshot.selection.length === 0} onClick={() => controller.deleteSelection()} aria-label="Delete selected geometry">Delete</button>
        </div>
      </div>
      <div className="sketch-accessible-controls">
        <div className="sketch-point-list" role="group" aria-label="Sketch entities">
          {snapshot.entities.map((entity) => {
            const selected = snapshot.selection.some(
              (reference) => reference.entityId === entity.id && reference.target === 'entity',
            );
            return (
              <button
                type="button"
                key={`${entity.id}:entity`}
                aria-label={`Select ${entity.type} entity ${entity.id}`}
                aria-pressed={selected}
                onClick={() => runAction(() => {
                  const current = snapshot.selection;
                  controller.setSelection(selected
                    ? current.filter((reference) => reference.entityId !== entity.id || reference.target !== 'entity')
                    : [...current, { entityId: entity.id, target: 'entity' }]);
                  controller.selectConstraint(undefined);
                })}
              >
                {entity.id} {entity.type}
              </button>
            );
          })}
        </div>
        <div className="sketch-point-list" role="group" aria-label="Sketch point handles">
          {pointHandles.map((reference) => {
            const selected = snapshot.selection.some(
              (candidate) => candidate.entityId === reference.entityId && candidate.target === reference.target,
            );
            return (
              <button
                type="button"
                key={`${reference.entityId}:${reference.target}`}
                aria-label={`Select ${reference.entityId} ${reference.target} point`}
                aria-pressed={selected}
                onClick={() => runAction(() => togglePointHandle(reference))}
              >
                {reference.entityId} {reference.target}
              </button>
            );
          })}
        </div>
        <div className="sketch-constraint-list" role="list" aria-label="Sketch constraints">
          {snapshot.constraints.length === 0 ? (
            <span className="panel-muted">No authored constraints</span>
          ) : snapshot.constraints.map((constraint) => (
            <button
              type="button"
              role="listitem"
              key={constraint.id}
              aria-label={`Select constraint ${constraint.id}`}
              aria-pressed={constraint.id === snapshot.selectedConstraintId}
              onClick={() => runAction(() => controller.selectConstraint(
                constraint.id === snapshot.selectedConstraintId ? undefined : constraint.id,
              ))}
            >
              {constraint.id}: {constraint.type === 'distance'
                ? `${constraint.value} mm`
                : constraint.type === 'fixed-point'
                  ? 'fixed point'
                  : constraint.type === 'angle'
                    ? `${formatAngleDegrees(constraint.value)} angle`
                    : constraint.type === 'radial-dimension'
                      ? `${constraint.mode === 'radius' ? 'R' : '⌀'} ${constraint.value} mm`
                    : constraint.type}
            </button>
          ))}
        </div>
        {acceptanceAngleAnnotations.map((annotation) => (
          <span
            key={annotation.constraintId}
            className="visually-hidden"
            data-testid="angle-annotation-evidence"
            data-constraint-id={annotation.constraintId}
            data-text={annotation.text}
            data-anticlockwise={String(annotation.arc?.anticlockwise)}
            data-signed-sweep-radians={String(annotation.arc?.signedSweepRadians)}
            data-screen-sweep-radians={String(annotation.arc?.screenSweepRadians)}
            data-start-angle={String(annotation.arc?.startAngle)}
            data-end-angle={String(annotation.arc?.endAngle)}
          >
            {annotation.text} signed angle acceptance evidence
          </span>
        ))}
        {acceptanceTangentAnnotations.map((annotation) => (
          <span
            key={annotation.constraintId}
            className="visually-hidden"
            data-testid="tangent-annotation-evidence"
            data-constraint-id={annotation.constraintId}
            data-constraint-type={annotation.type}
            data-text={annotation.text}
          >
            {annotation.text} tangent constraint annotation
          </span>
        ))}
        {acceptanceRadialAnnotations.map((annotation) => (
          <span
            key={annotation.constraintId}
            className="visually-hidden"
            data-testid="radial-annotation-evidence"
            data-constraint-id={annotation.constraintId}
            data-constraint-type={annotation.type}
            data-text={annotation.text}
          >
            {annotation.text} radial constraint acceptance evidence
          </span>
        ))}
        {acceptanceEvidenceEnabled ? (
          <span
            className="visually-hidden"
            data-testid="sketch-source-revision-evidence"
            data-source-revision={String(snapshot.sourceRevision)}
          >
            Sketch source revision {snapshot.sourceRevision}
          </span>
        ) : null}
      </div>
      <div
        ref={containerRef}
        className="sketch-canvas-container interaction-enabled"
        tabIndex={0}
        onKeyDown={handleKeyDown}
        onKeyUp={(event) => { if (event.key === ' ') spacePressed.current = false; }}
        onBlur={() => { spacePressed.current = false; }}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={finishPointer}
        onPointerCancel={handlePointerCancel}
        onLostPointerCapture={handleLostPointerCapture}
        onPointerLeave={() => { if (activePointers.current.size === 0) controller.clearPointer(); }}
        aria-label="Interactive XY sketch plane in millimeters"
        aria-describedby="sketch-viewport-instructions sketch-coordinate-status sketch-live-status"
      >
        <canvas
          ref={canvasRef}
          className="viewport-canvas sketch-canvas"
          aria-label="Two-dimensional world-space XY sketch canvas"
        >
          Two-dimensional canvas rendering is unavailable in this browser.
        </canvas>
        <span className="sketch-scale-badge" aria-hidden="true">
          {majorGridSpacing.toLocaleString()} mm major · {snapshot.camera.pixelsPerMillimeter.toFixed(1)} px/mm
        </span>
      </div>
      <div className="sketch-status-strip" aria-hidden="true">
        <span>{coordinateLabel(snapshot.pointerWorld)}</span>
        <span>{snapLabel}</span>
        <span className={supported ? 'supported' : 'warning'}>
          {snapshot.profileDiagnostic.code}: {snapshot.profileDiagnostic.message}
        </span>
      </div>
      <p id="sketch-viewport-instructions" className="viewport-instructions">
        World coordinates are millimeters. V/L/R/C/A selects a tool; T adds Tangent to selected Coincident line/arc endpoints; Escape cancels; Delete removes geometry or the selected constraint;
        Ctrl/Cmd+Z undoes. Middle-drag or Space-drag pans; wheel or pinch zooms; F fits; G toggles grid;
        N toggles snapping. Arrow keys nudge selected geometry (Shift coarse, Alt fine).
      </p>
      <p id="sketch-coordinate-status" className="visually-hidden">{coordinateLabel(snapshot.pointerWorld)}</p>
      <p id="sketch-live-status" className="visually-hidden" aria-live="polite" aria-atomic="true">{liveStatus}</p>
      {interactionError === '' ? null : <p className="form-error" role="alert">{interactionError}</p>}
    </section>
  );
}
