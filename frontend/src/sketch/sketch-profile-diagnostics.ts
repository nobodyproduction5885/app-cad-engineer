import type { Point2V1, SketchV6 } from '../engine/cad-contract';
import { SKETCH_GEOMETRY_EPSILON, pointsEqual } from './sketch-geometry';
import type { SketchProfileDiagnostic, SketchSelectionTarget } from './sketch-types';

interface Segment {
  id: string;
  start: Point2V1;
  end: Point2V1;
  startIndex: number;
  endIndex: number;
}

function normalizedCoordinate(value: number): number {
  return Object.is(value, -0) ? 0 : value;
}

function pointKey(point: Point2V1): string {
  return JSON.stringify([normalizedCoordinate(point.x), normalizedCoordinate(point.y)]);
}

function diagnostic(
  sketch: Pick<SketchV6, 'id'>,
  value: Omit<SketchProfileDiagnostic, 'referenceId'>,
): SketchProfileDiagnostic {
  return { ...value, referenceId: sketch.id };
}

function cross(a: Point2V1, b: Point2V1, point: Point2V1): number {
  return (b.x - a.x) * (point.y - a.y) - (b.y - a.y) * (point.x - a.x);
}

function pointOnSegment(point: Point2V1, a: Point2V1, b: Point2V1): boolean {
  return Math.abs(cross(a, b, point)) <= SKETCH_GEOMETRY_EPSILON &&
    point.x >= Math.min(a.x, b.x) - SKETCH_GEOMETRY_EPSILON &&
    point.x <= Math.max(a.x, b.x) + SKETCH_GEOMETRY_EPSILON &&
    point.y >= Math.min(a.y, b.y) - SKETCH_GEOMETRY_EPSILON &&
    point.y <= Math.max(a.y, b.y) + SKETCH_GEOMETRY_EPSILON;
}

function segmentsIntersect(first: Segment, second: Segment): boolean {
  const abC = cross(first.start, first.end, second.start);
  const abD = cross(first.start, first.end, second.end);
  const cdA = cross(second.start, second.end, first.start);
  const cdB = cross(second.start, second.end, first.end);
  if (((abC > SKETCH_GEOMETRY_EPSILON && abD < -SKETCH_GEOMETRY_EPSILON) ||
       (abC < -SKETCH_GEOMETRY_EPSILON && abD > SKETCH_GEOMETRY_EPSILON)) &&
      ((cdA > SKETCH_GEOMETRY_EPSILON && cdB < -SKETCH_GEOMETRY_EPSILON) ||
       (cdA < -SKETCH_GEOMETRY_EPSILON && cdB > SKETCH_GEOMETRY_EPSILON))) return true;
  return (Math.abs(abC) <= SKETCH_GEOMETRY_EPSILON && pointOnSegment(second.start, first.start, first.end)) ||
    (Math.abs(abD) <= SKETCH_GEOMETRY_EPSILON && pointOnSegment(second.end, first.start, first.end)) ||
    (Math.abs(cdA) <= SKETCH_GEOMETRY_EPSILON && pointOnSegment(first.start, second.start, second.end)) ||
    (Math.abs(cdB) <= SKETCH_GEOMETRY_EPSILON && pointOnSegment(first.end, second.start, second.end));
}

function collinearOverlap(first: Segment, second: Segment): boolean {
  if (Math.abs(cross(first.start, first.end, second.start)) > SKETCH_GEOMETRY_EPSILON ||
      Math.abs(cross(first.start, first.end, second.end)) > SKETCH_GEOMETRY_EPSILON) return false;
  const useX = Math.abs(first.end.x - first.start.x) >= Math.abs(first.end.y - first.start.y);
  const [a0, a1] = useX
    ? [Math.min(first.start.x, first.end.x), Math.max(first.start.x, first.end.x)]
    : [Math.min(first.start.y, first.end.y), Math.max(first.start.y, first.end.y)];
  const [b0, b1] = useX
    ? [Math.min(second.start.x, second.end.x), Math.max(second.start.x, second.end.x)]
    : [Math.min(second.start.y, second.end.y), Math.max(second.start.y, second.end.y)];
  return Math.min(a1, b1) - Math.max(a0, b0) > SKETCH_GEOMETRY_EPSILON;
}

function incidentRole(segment: Segment, pointIndex: number): SketchSelectionTarget {
  return segment.startIndex === pointIndex ? 'start' : 'end';
}

const PROFILE_CONNECTIVITY_TOLERANCE_MM = 1e-7;
const PROFILE_COMPARISON_TOLERANCE = 1e-8;
const TAU = 2 * Math.PI;

type AnalyticEdge =
  | { kind: 'line'; id: string; start: Point2V1; end: Point2V1 }
  | {
      kind: 'arc';
      id: string;
      center: Point2V1;
      radius: number;
      startAngle: number;
      signedSweep: number;
      start: Point2V1;
      end: Point2V1;
    }
  | {
      kind: 'circle';
      id: string;
      center: Point2V1;
      radius: number;
      start: Point2V1;
      end: Point2V1;
    };

interface AnalyticLoop {
  edges: AnalyticEdge[];
}

type AnalyticIntersection =
  | { kind: 'none' }
  | { kind: 'points'; points: Point2V1[] }
  | { kind: 'overlap' };

type AnalyticAssembly =
  | { loops: AnalyticLoop[] }
  | { error: Omit<SketchProfileDiagnostic, 'referenceId'> };

function normalizeAngle(angle: number): number {
  const normalized = ((angle % TAU) + TAU) % TAU;
  return Object.is(normalized, -0) ? 0 : normalized;
}

function positiveSweep(start: number, end: number): number {
  return normalizeAngle(end - start);
}

function arcPoint(center: Point2V1, radius: number, angle: number): Point2V1 {
  return {
    x: normalizedCoordinate(center.x + radius * Math.cos(angle)),
    y: normalizedCoordinate(center.y + radius * Math.sin(angle)),
  };
}

function pointsNear(a: Point2V1, b: Point2V1): boolean {
  return Math.hypot(a.x - b.x, a.y - b.y) <= PROFILE_CONNECTIVITY_TOLERANCE_MM;
}

function finitePoint(point: Point2V1): boolean {
  return Number.isFinite(point.x) && Number.isFinite(point.y);
}

function comparePoints(a: Point2V1, b: Point2V1): number {
  return a.x - b.x || a.y - b.y;
}

function reverseAnalyticEdge(edge: AnalyticEdge): AnalyticEdge {
  if (edge.kind === 'line') return { ...edge, start: edge.end, end: edge.start };
  if (edge.kind === 'circle') return edge;
  return {
    ...edge,
    startAngle: normalizeAngle(edge.startAngle + edge.signedSweep),
    signedSweep: -edge.signedSweep,
    start: edge.end,
    end: edge.start,
  };
}

function analyticFailure(
  code: SketchProfileDiagnostic['code'],
  engineCode: NonNullable<SketchProfileDiagnostic['engineCode']>,
  message: string,
  entityId?: string,
): Omit<SketchProfileDiagnostic, 'referenceId'> {
  return {
    code,
    engineCode,
    message: `${message} Generated WASM remains authoritative.`,
    ...(entityId ? { entityId } : {}),
  };
}

function assembleAnalyticLoops(entities: SketchV6['entities']): AnalyticAssembly {
  const openEdges: AnalyticEdge[] = [];
  const loops: AnalyticLoop[] = [];
  const ids = new Set<string>();
  for (const entity of entities) {
    if (ids.has(entity.id)) {
      return {
        error: analyticFailure(
          'degenerate-profile',
          'unsupported-profile-region',
          'The profile repeats a source entity ID.',
          entity.id,
        ),
      };
    }
    ids.add(entity.id);
    if (entity.type === 'line') {
      if (
        !finitePoint(entity.start) ||
        !finitePoint(entity.end) ||
        Math.hypot(entity.end.x - entity.start.x, entity.end.y - entity.start.y) <=
          PROFILE_COMPARISON_TOLERANCE
      ) {
        return {
          error: analyticFailure(
            'degenerate-profile',
            'unsupported-profile-region',
            'Line profile edges must have finite, distinct endpoints.',
            entity.id,
          ),
        };
      }
      openEdges.push({ kind: 'line', id: entity.id, start: entity.start, end: entity.end });
      continue;
    }
    if (!finitePoint(entity.center) || !Number.isFinite(entity.radius) || entity.radius <= 0) {
      return {
        error: analyticFailure(
          'degenerate-profile',
          'unsupported-profile-region',
          `${entity.type === 'circle' ? 'Full-circle' : 'Circular-arc'} profile edges require a finite center and positive finite radius.`,
          entity.id,
        ),
      };
    }
    if (entity.type === 'circle') {
      const start = {
        x: normalizedCoordinate(entity.center.x - entity.radius),
        y: normalizedCoordinate(entity.center.y),
      };
      loops.push({
        edges: [{ kind: 'circle', id: entity.id, center: entity.center, radius: entity.radius, start, end: start }],
      });
      continue;
    }
    if (!Number.isFinite(entity.startAngle) || !Number.isFinite(entity.endAngle)) {
      return {
        error: analyticFailure(
          'degenerate-profile',
          'unsupported-profile-region',
          'Circular-arc angles must be finite.',
          entity.id,
        ),
      };
    }
    const startAngle = normalizeAngle(entity.startAngle);
    const signedSweep = positiveSweep(startAngle, normalizeAngle(entity.endAngle));
    if (signedSweep <= PROFILE_COMPARISON_TOLERANCE || TAU - signedSweep <= PROFILE_COMPARISON_TOLERANCE) {
      return {
        error: analyticFailure(
          'degenerate-profile',
          'unsupported-profile-region',
          'A document arc with equivalent start and end angles is a zero-sweep arc, not a full circle.',
          entity.id,
        ),
      };
    }
    openEdges.push({
      kind: 'arc',
      id: entity.id,
      center: entity.center,
      radius: entity.radius,
      startAngle,
      signedSweep,
      start: arcPoint(entity.center, entity.radius, startAngle),
      end: arcPoint(entity.center, entity.radius, startAngle + signedSweep),
    });
  }

  if (openEdges.length > 0) {
    const endpoints = openEdges.flatMap((edge) => [edge.start, edge.end]);
    const matches = new Array<number>(endpoints.length);
    for (let index = 0; index < endpoints.length; index += 1) {
      const candidates = endpoints
        .map((point, other) => ({ point, other }))
        .filter(
          ({ point, other }) =>
            other !== index && other >> 1 !== index >> 1 && pointsNear(point, endpoints[index]),
        )
        .map(({ other }) => other);
      if (candidates.length === 0) {
        return {
          error: analyticFailure(
            'open-profile',
            'open-profile',
            'A derived profile endpoint has no connecting edge.',
            openEdges[index >> 1].id,
          ),
        };
      }
      if (candidates.length !== 1) {
        return {
          error: analyticFailure(
            'open-profile',
            'ambiguous-curve-connectivity',
            'A derived profile endpoint connects to more than one edge within the fixed 1e-7 mm tolerance.',
            openEdges[index >> 1].id,
          ),
        };
      }
      matches[index] = candidates[0];
    }
    if (matches.some((other, index) => matches[other] !== index)) {
      return {
        error: analyticFailure(
          'open-profile',
          'ambiguous-curve-connectivity',
          'Profile endpoint matching is not reciprocal.',
        ),
      };
    }

    const visited = openEdges.map(() => false);
    while (visited.some((value) => !value)) {
      const startEdge = visited.findIndex((value) => !value);
      let currentEdge = startEdge;
      let reversed = comparePoints(endpoints[startEdge * 2 + 1], endpoints[startEdge * 2]) < 0;
      const assembled: AnalyticEdge[] = [];
      while (true) {
        if (visited[currentEdge]) {
          if (currentEdge === startEdge) break;
          return {
            error: analyticFailure(
              'open-profile',
              'ambiguous-curve-connectivity',
              'Profile traversal reached a repeated non-start edge.',
              openEdges[currentEdge].id,
            ),
          };
        }
        visited[currentEdge] = true;
        assembled.push(reversed ? reverseAnalyticEdge(openEdges[currentEdge]) : openEdges[currentEdge]);
        const exitEndpoint = currentEdge * 2 + (reversed ? 0 : 1);
        const enteringEndpoint = matches[exitEndpoint];
        currentEdge = enteringEndpoint >> 1;
        reversed = enteringEndpoint % 2 === 1;
      }
      loops.push({ edges: assembled });
    }
  }

  loops.sort((a, b) => {
    const aStart = a.edges.slice(1).reduce<Point2V1>(
      (minimum, edge) => (comparePoints(edge.start, minimum) < 0 ? edge.start : minimum),
      a.edges[0].start,
    );
    const bStart = b.edges.slice(1).reduce<Point2V1>(
      (minimum, edge) => (comparePoints(edge.start, minimum) < 0 ? edge.start : minimum),
      b.edges[0].start,
    );
    const aId = a.edges.reduce((minimum, edge) => (edge.id < minimum ? edge.id : minimum), a.edges[0].id);
    const bId = b.edges.reduce((minimum, edge) => (edge.id < minimum ? edge.id : minimum), b.edges[0].id);
    return comparePoints(aStart, bStart) || aId.localeCompare(bId);
  });
  return { loops };
}

function sweepOffset(angle: number, start: number, signedSweep: number): number {
  return signedSweep > 0 ? normalizeAngle(angle - start) : normalizeAngle(start - angle);
}

function sweepContains(edge: Extract<AnalyticEdge, { kind: 'arc' }>, angle: number): boolean {
  return sweepOffset(angle, edge.startAngle, edge.signedSweep) <=
    Math.abs(edge.signedSweep) + PROFILE_COMPARISON_TOLERANCE;
}

function analyticPointOnSegment(point: Point2V1, start: Point2V1, end: Point2V1): boolean {
  return (
    Math.abs(cross(start, end, point)) <= PROFILE_CONNECTIVITY_TOLERANCE_MM &&
    point.x >= Math.min(start.x, end.x) - PROFILE_CONNECTIVITY_TOLERANCE_MM &&
    point.x <= Math.max(start.x, end.x) + PROFILE_CONNECTIVITY_TOLERANCE_MM &&
    point.y >= Math.min(start.y, end.y) - PROFILE_CONNECTIVITY_TOLERANCE_MM &&
    point.y <= Math.max(start.y, end.y) + PROFILE_CONNECTIVITY_TOLERANCE_MM
  );
}

function analyticEdgeContainsPoint(edge: AnalyticEdge, point: Point2V1): boolean {
  if (edge.kind === 'line') return analyticPointOnSegment(point, edge.start, edge.end);
  const radialError = Math.hypot(point.x - edge.center.x, point.y - edge.center.y) - edge.radius;
  return (
    Math.abs(radialError) <= PROFILE_CONNECTIVITY_TOLERANCE_MM &&
    (edge.kind === 'circle' || sweepContains(edge, Math.atan2(point.y - edge.center.y, point.x - edge.center.x)))
  );
}

function pushUniquePoint(points: Point2V1[], point: Point2V1): void {
  if (!points.some((candidate) => pointsNear(candidate, point))) points.push(point);
}

function lineLineIntersection(
  a: Extract<AnalyticEdge, { kind: 'line' }>,
  b: Extract<AnalyticEdge, { kind: 'line' }>,
): AnalyticIntersection {
  const aDirection = { x: a.end.x - a.start.x, y: a.end.y - a.start.y };
  const bDirection = { x: b.end.x - b.start.x, y: b.end.y - b.start.y };
  const denominator = aDirection.x * bDirection.y - aDirection.y * bDirection.x;
  const separation = { x: b.start.x - a.start.x, y: b.start.y - a.start.y };
  const scale = Math.max(Math.hypot(aDirection.x, aDirection.y), Math.hypot(bDirection.x, bDirection.y));
  if (Math.abs(denominator) <= PROFILE_CONNECTIVITY_TOLERANCE_MM * scale) {
    const lineDistance =
      Math.abs(separation.x * aDirection.y - separation.y * aDirection.x) /
      Math.hypot(aDirection.x, aDirection.y);
    if (lineDistance > PROFILE_CONNECTIVITY_TOLERANCE_MM) return { kind: 'none' };
    const useX = Math.abs(aDirection.x) >= Math.abs(aDirection.y);
    const coordinate = (point: Point2V1): number => (useX ? point.x : point.y);
    const overlapMinimum = Math.max(
      Math.min(coordinate(a.start), coordinate(a.end)),
      Math.min(coordinate(b.start), coordinate(b.end)),
    );
    const overlapMaximum = Math.min(
      Math.max(coordinate(a.start), coordinate(a.end)),
      Math.max(coordinate(b.start), coordinate(b.end)),
    );
    if (overlapMaximum < overlapMinimum - PROFILE_CONNECTIVITY_TOLERANCE_MM) return { kind: 'none' };
    if (overlapMaximum - overlapMinimum > PROFILE_CONNECTIVITY_TOLERANCE_MM) return { kind: 'overlap' };
    const points: Point2V1[] = [];
    for (const point of [a.start, a.end, b.start, b.end]) {
      if (
        analyticPointOnSegment(point, a.start, a.end) &&
        analyticPointOnSegment(point, b.start, b.end)
      ) {
        pushUniquePoint(points, point);
      }
    }
    return { kind: 'points', points };
  }
  const t = (separation.x * bDirection.y - separation.y * bDirection.x) / denominator;
  const u = (separation.x * aDirection.y - separation.y * aDirection.x) / denominator;
  const parameterTolerance = PROFILE_CONNECTIVITY_TOLERANCE_MM / Math.max(scale, 1);
  if (
    t < -parameterTolerance ||
    t > 1 + parameterTolerance ||
    u < -parameterTolerance ||
    u > 1 + parameterTolerance
  ) {
    return { kind: 'none' };
  }
  return {
    kind: 'points',
    points: [{ x: a.start.x + t * aDirection.x, y: a.start.y + t * aDirection.y }],
  };
}

type CurveEdge = Extract<AnalyticEdge, { kind: 'arc' | 'circle' }>;

function lineCurveIntersection(
  line: Extract<AnalyticEdge, { kind: 'line' }>,
  curve: CurveEdge,
): AnalyticIntersection {
  const direction = { x: line.end.x - line.start.x, y: line.end.y - line.start.y };
  const offset = { x: line.start.x - curve.center.x, y: line.start.y - curve.center.y };
  const quadratic = direction.x * direction.x + direction.y * direction.y;
  const linear = 2 * (offset.x * direction.x + offset.y * direction.y);
  const constant = offset.x * offset.x + offset.y * offset.y - curve.radius * curve.radius;
  const discriminant = linear * linear - 4 * quadratic * constant;
  const discriminantTolerance = PROFILE_CONNECTIVITY_TOLERANCE_MM * Math.max(quadratic, 1);
  if (discriminant < -discriminantTolerance) return { kind: 'none' };
  const root = Math.sqrt(Math.max(discriminant, 0));
  const points: Point2V1[] = [];
  for (const parameter of [(-linear - root) / (2 * quadratic), (-linear + root) / (2 * quadratic)]) {
    const parameterTolerance =
      PROFILE_CONNECTIVITY_TOLERANCE_MM / Math.max(Math.sqrt(quadratic), 1);
    if (parameter >= -parameterTolerance && parameter <= 1 + parameterTolerance) {
      const point = {
        x: line.start.x + parameter * direction.x,
        y: line.start.y + parameter * direction.y,
      };
      if (analyticEdgeContainsPoint(curve, point)) pushUniquePoint(points, point);
    }
  }
  return points.length === 0 ? { kind: 'none' } : { kind: 'points', points };
}

function strictArcContainsAngle(edge: CurveEdge, angle: number): boolean {
  if (edge.kind === 'circle') return true;
  const angularTolerance = PROFILE_CONNECTIVITY_TOLERANCE_MM / edge.radius;
  const offset = sweepOffset(angle, edge.startAngle, edge.signedSweep);
  return offset > angularTolerance && offset < Math.abs(edge.signedSweep) - angularTolerance;
}

function coincidentCurveIntersection(a: CurveEdge, b: CurveEdge): AnalyticIntersection {
  if (a.kind === 'circle' || b.kind === 'circle') return { kind: 'overlap' };
  const points: Point2V1[] = [];
  for (const point of [a.start, a.end]) if (analyticEdgeContainsPoint(b, point)) pushUniquePoint(points, point);
  for (const point of [b.start, b.end]) if (analyticEdgeContainsPoint(a, point)) pushUniquePoint(points, point);
  const angles = [
    a.startAngle,
    a.startAngle + a.signedSweep,
    b.startAngle,
    b.startAngle + b.signedSweep,
  ];
  if (
    strictArcContainsAngle(a, angles[2]) ||
    strictArcContainsAngle(a, angles[3]) ||
    strictArcContainsAngle(b, angles[0]) ||
    strictArcContainsAngle(b, angles[1])
  ) {
    return { kind: 'overlap' };
  }
  return points.length === 0 ? { kind: 'none' } : { kind: 'points', points };
}

function curveCurveIntersection(a: CurveEdge, b: CurveEdge): AnalyticIntersection {
  const dx = b.center.x - a.center.x;
  const dy = b.center.y - a.center.y;
  const centerDistance = Math.hypot(dx, dy);
  if (centerDistance <= PROFILE_CONNECTIVITY_TOLERANCE_MM) {
    return Math.abs(a.radius - b.radius) <= PROFILE_CONNECTIVITY_TOLERANCE_MM
      ? coincidentCurveIntersection(a, b)
      : { kind: 'none' };
  }
  if (
    centerDistance > a.radius + b.radius + PROFILE_CONNECTIVITY_TOLERANCE_MM ||
    centerDistance < Math.abs(a.radius - b.radius) - PROFILE_CONNECTIVITY_TOLERANCE_MM
  ) {
    return { kind: 'none' };
  }
  const along =
    (a.radius * a.radius - b.radius * b.radius + centerDistance * centerDistance) /
    (2 * centerDistance);
  const heightSquared = a.radius * a.radius - along * along;
  if (heightSquared < -PROFILE_CONNECTIVITY_TOLERANCE_MM) return { kind: 'none' };
  const base = {
    x: a.center.x + (along * dx) / centerDistance,
    y: a.center.y + (along * dy) / centerDistance,
  };
  const height = Math.sqrt(Math.max(heightSquared, 0));
  const points: Point2V1[] = [];
  for (const sign of [-1, 1]) {
    const point = {
      x: base.x - (sign * height * dy) / centerDistance,
      y: base.y + (sign * height * dx) / centerDistance,
    };
    if (analyticEdgeContainsPoint(a, point) && analyticEdgeContainsPoint(b, point)) {
      pushUniquePoint(points, point);
    }
  }
  return points.length === 0 ? { kind: 'none' } : { kind: 'points', points };
}

function analyticIntersection(a: AnalyticEdge, b: AnalyticEdge): AnalyticIntersection {
  if (a.kind === 'line' && b.kind === 'line') return lineLineIntersection(a, b);
  if (a.kind === 'line') return lineCurveIntersection(a, b as CurveEdge);
  if (b.kind === 'line') return lineCurveIntersection(b, a as CurveEdge);
  return curveCurveIntersection(a, b);
}

function permittedAdjacentIntersection(point: Point2V1, a: AnalyticEdge, b: AnalyticEdge): boolean {
  return (
    [a.start, a.end].some((endpoint) => pointsNear(endpoint, point)) &&
    [b.start, b.end].some((endpoint) => pointsNear(endpoint, point))
  );
}

function validateAnalyticIntersections(loops: AnalyticLoop[]): Omit<SketchProfileDiagnostic, 'referenceId'> | undefined {
  for (let loopIndex = 0; loopIndex < loops.length; loopIndex += 1) {
    const loop = loops[loopIndex];
    for (let first = 0; first < loop.edges.length; first += 1) {
      for (let second = first + 1; second < loop.edges.length; second += 1) {
        const a = loop.edges[first];
        const b = loop.edges[second];
        const adjacent = second === first + 1 || (first === 0 && second + 1 === loop.edges.length);
        const intersection = analyticIntersection(a, b);
        if (intersection.kind === 'none') continue;
        const maximumConnections = loop.edges.length === 2 ? 2 : 1;
        if (
          intersection.kind === 'overlap' ||
          !adjacent ||
          intersection.points.length > maximumConnections ||
          intersection.points.some((point) => !permittedAdjacentIntersection(point, a, b))
        ) {
          return analyticFailure(
            'intersecting-profile',
            'intersecting-profile',
            `Profile edges '${a.id}' and '${b.id}' touch, cross, or overlap outside one permitted loop connection.`,
            b.id,
          );
        }
      }
    }
    for (const otherLoop of loops.slice(loopIndex + 1)) {
      for (const a of loop.edges) {
        for (const b of otherLoop.edges) {
          if (analyticIntersection(a, b).kind !== 'none') {
            return analyticFailure(
              'intersecting-profile',
              'intersecting-profile',
              `Profile edges '${a.id}' and '${b.id}' touch, cross, or overlap across loops.`,
              b.id,
            );
          }
        }
      }
    }
  }
  return undefined;
}

function rayCurveCrossingCount(point: Point2V1, edge: CurveEdge): number {
  const startAngle = edge.kind === 'circle' ? Math.PI : edge.startAngle;
  const signedSweep = edge.kind === 'circle' ? TAU : edge.signedSweep;
  const normalizedY = (point.y - edge.center.y) / edge.radius;
  if (normalizedY < -1 || normalizedY > 1) return 0;
  const principal = Math.asin(Math.max(-1, Math.min(1, normalizedY)));
  const candidates: number[] = [];
  for (const angle of [normalizeAngle(principal), normalizeAngle(Math.PI - principal)]) {
    if (
      !candidates.some((candidate) => {
        const difference = Math.abs(candidate - angle);
        return Math.min(difference, TAU - difference) <= PROFILE_COMPARISON_TOLERANCE;
      })
    ) {
      candidates.push(angle);
    }
  }
  const sweepLength = Math.abs(signedSweep);
  const angularTolerance = PROFILE_COMPARISON_TOLERANCE / Math.max(edge.radius, 1);
  return candidates.filter((angle) => {
    const offset = sweepOffset(angle, startAngle, signedSweep);
    const onHalfOpenSweep =
      offset < sweepLength &&
      (sweepLength - offset > angularTolerance || offset <= angularTolerance);
    if (!onHalfOpenSweep) return false;
    const x = edge.center.x + edge.radius * Math.cos(angle);
    const derivativeY = Math.sign(signedSweep) * edge.radius * Math.cos(angle);
    return (
      x > point.x + PROFILE_CONNECTIVITY_TOLERANCE_MM &&
      Math.abs(derivativeY) > PROFILE_COMPARISON_TOLERANCE
    );
  }).length;
}

function analyticLoopContainment(point: Point2V1, loop: AnalyticLoop): 'outside' | 'inside' | 'boundary' {
  const only = loop.edges.length === 1 ? loop.edges[0] : undefined;
  if (only?.kind === 'circle') {
    const radialDelta = Math.hypot(point.x - only.center.x, point.y - only.center.y) - only.radius;
    if (Math.abs(radialDelta) <= PROFILE_CONNECTIVITY_TOLERANCE_MM) return 'boundary';
    return radialDelta < 0 ? 'inside' : 'outside';
  }
  if (loop.edges.some((edge) => analyticEdgeContainsPoint(edge, point))) return 'boundary';
  const crossings = loop.edges.reduce((total, edge) => {
    if (edge.kind === 'line') {
      if ((edge.start.y > point.y) === (edge.end.y > point.y)) return total;
      const x =
        edge.start.x +
        ((point.y - edge.start.y) * (edge.end.x - edge.start.x)) / (edge.end.y - edge.start.y);
      return total + Number(x > point.x + PROFILE_CONNECTIVITY_TOLERANCE_MM);
    }
    return total + rayCurveCrossingCount(point, edge);
  }, 0);
  return crossings % 2 === 1 ? 'inside' : 'outside';
}

function classifyAnalyticRegion(
  sketch: Pick<SketchV6, 'id'>,
  loops: AnalyticLoop[],
): SketchProfileDiagnostic {
  const intersectionFailure = validateAnalyticIntersections(loops);
  if (intersectionFailure) return diagnostic(sketch, intersectionFailure);
  const depths = loops.map((loop, index) => {
    const sample = loop.edges[0].start;
    let depth = 0;
    for (let other = 0; other < loops.length; other += 1) {
      if (other === index) continue;
      const containment = analyticLoopContainment(sample, loops[other]);
      if (containment === 'boundary') return Number.POSITIVE_INFINITY;
      if (containment === 'inside') depth += 1;
    }
    return depth;
  });
  if (depths.some((depth) => !Number.isFinite(depth))) {
    return diagnostic(
      sketch,
      analyticFailure(
        'intersecting-profile',
        'intersecting-profile',
        'A profile-loop sample lies on another analytic boundary.',
      ),
    );
  }
  const nestedIndex = depths.findIndex((depth) => depth > 1);
  if (nestedIndex >= 0) {
    return diagnostic(
      sketch,
      analyticFailure(
        'invalid-hole',
        'invalid-hole',
        `Profile loop '${loops[nestedIndex].edges[0].id}' has nesting depth ${depths[nestedIndex]}; nested islands beyond first-level holes are unsupported.`,
        loops[nestedIndex].edges[0].id,
      ),
    );
  }
  if (depths.filter((depth) => depth === 0).length !== 1) {
    return diagnostic(
      sketch,
      analyticFailure(
        'multiple-outer-regions',
        'multiple-outer-regions',
        'Exactly one outer profile region is required; disconnected outer regions are unsupported.',
      ),
    );
  }
  const holeCount = depths.filter((depth) => depth === 1).length;
  return diagnostic(sketch, {
    code: 'supported-profile-region',
    message: `The sketch is an advisory analytic profile region with 1 outer loop and ${holeCount} hole loop${holeCount === 1 ? '' : 's'}; generated WASM remains authoritative.`,
  });
}

function diagnoseCurvedProfile(
  sketch: Pick<SketchV6, 'id' | 'entities' | 'constraints'>,
): SketchProfileDiagnostic {
  const assembly = assembleAnalyticLoops(sketch.entities);
  if ('error' in assembly) return diagnostic(sketch, assembly.error);
  return classifyAnalyticRegion(sketch, assembly.loops);
}

/** Advisory only. Generated-WASM remains the extrusion authority. */
export function diagnoseSketchProfile(
  sketch: Pick<SketchV6, 'id' | 'entities' | 'constraints'>,
): SketchProfileDiagnostic {
  if (sketch.entities.length === 0) {
    return diagnostic(sketch, {
      code: 'empty',
      engineCode: 'open-profile',
      message: 'The sketch contains no profile entities.',
    });
  }
  if (sketch.entities.some((entity) => entity.type !== 'line')) return diagnoseCurvedProfile(sketch);
  const lineAssembly = assembleAnalyticLoops(sketch.entities);
  if ('loops' in lineAssembly) {
    const region = classifyAnalyticRegion(sketch, lineAssembly.loops);
    if (lineAssembly.loops.length > 1) return region;
    if (region.code === 'supported-profile-region') {
      return diagnostic(sketch, {
        code: 'supported-closed-line-loop',
        message:
          'The sketch is a supported closed analytic line loop; generated WASM remains authoritative.',
      });
    }
  }
  if (sketch.entities.length < 3) {
    return diagnostic(sketch, {
      code: 'open-profile',
      engineCode: 'open-profile',
      message: 'A closed profile requires at least three line segments.',
      entityId: sketch.entities[sketch.entities.length - 1]?.id,
    });
  }

  const points: Point2V1[] = [];
  const pointIndices = new Map<string, number>();
  const indexFor = (point: Point2V1): number => {
    const key = pointKey(point);
    const existing = pointIndices.get(key);
    if (existing !== undefined) return existing;
    const index = points.length;
    points.push({ x: normalizedCoordinate(point.x), y: normalizedCoordinate(point.y) });
    pointIndices.set(key, index);
    return index;
  };
  const segments: Segment[] = [];
  const undirected = new Map<string, number>();
  for (const entity of sketch.entities) {
    if (entity.type !== 'line') continue;
    if (![entity.start.x, entity.start.y, entity.end.x, entity.end.y].every(Number.isFinite) ||
        pointsEqual(entity.start, entity.end)) {
      return diagnostic(sketch, {
        code: 'degenerate-profile',
        engineCode: 'degenerate-profile',
        message: `Line '${entity.id}' has invalid or coincident endpoints.`,
        entityId: entity.id,
        pointRole: 'end',
        point: { ...entity.end },
      });
    }
    const startIndex = indexFor(entity.start);
    const endIndex = indexFor(entity.end);
    const key = startIndex < endIndex ? `${startIndex}:${endIndex}` : `${endIndex}:${startIndex}`;
    if (undirected.has(key)) {
      return diagnostic(sketch, {
        code: 'duplicate-segment',
        engineCode: 'degenerate-profile',
        message: 'The profile contains a repeated undirected segment.',
        entityId: entity.id,
      });
    }
    undirected.set(key, segments.length);
    segments.push({ id: entity.id, start: entity.start, end: entity.end, startIndex, endIndex });
  }

  if (
    points.length >= 3 &&
    points.slice(2).every((point) =>
      Math.abs(cross(points[0], points[1], point)) <= SKETCH_GEOMETRY_EPSILON,
    )
  ) {
    return diagnostic(sketch, {
      code: 'degenerate-profile',
      engineCode: 'degenerate-profile',
      message: 'The profile area is zero or below the fixed geometric epsilon.',
    });
  }

  for (let first = 0; first < segments.length; first += 1) {
    for (let second = first + 1; second < segments.length; second += 1) {
      if (collinearOverlap(segments[first], segments[second])) {
        return diagnostic(sketch, {
          code: 'overlapping-segments',
          engineCode: 'degenerate-profile',
          message: 'The profile contains overlapping collinear segments.',
          entityId: segments[second].id,
        });
      }
    }
  }
  if (points.length < 3) {
    return diagnostic(sketch, {
      code: 'degenerate-profile',
      engineCode: 'degenerate-profile',
      message: 'The profile contains fewer than three unique vertices.',
    });
  }

  const adjacency = points.map(() => [] as number[]);
  for (const segment of segments) {
    adjacency[segment.startIndex].push(segment.endIndex);
    adjacency[segment.endIndex].push(segment.startIndex);
  }
  const seen = new Set<number>();
  const pending = [0];
  while (pending.length > 0) {
    const point = pending.pop();
    if (point === undefined || seen.has(point)) continue;
    seen.add(point);
    pending.push(...adjacency[point]);
  }
  if (seen.size !== points.length) {
    const pointIndex = adjacency.findIndex((_, index) => !seen.has(index));
    const segment = segments.find((item) => item.startIndex === pointIndex || item.endIndex === pointIndex);
    return diagnostic(sketch, {
      code: 'disconnected-profile',
      engineCode: 'disconnected-profile',
      message: 'The profile contains disconnected components or multiple cycles.',
      entityId: segment?.id,
      point: { ...points[pointIndex] },
      ...(segment ? { pointRole: incidentRole(segment, pointIndex) } : {}),
    });
  }

  const repeatedIndex = adjacency.findIndex((neighbors) => neighbors.length >= 4 && adjacency.every((item) => item.length % 2 === 0));
  if (repeatedIndex >= 0) {
    const segment = segments.find((item) => item.startIndex === repeatedIndex || item.endIndex === repeatedIndex);
    return diagnostic(sketch, {
      code: 'repeated-vertex',
      engineCode: 'open-profile',
      message: 'The profile repeats a non-closing vertex.',
      entityId: segment?.id,
      point: { ...points[repeatedIndex] },
      ...(segment ? { pointRole: incidentRole(segment, repeatedIndex) } : {}),
    });
  }
  const branchedIndex = adjacency.findIndex((neighbors) => neighbors.length > 2);
  if (branchedIndex >= 0) {
    const segment = segments.find((item) => item.startIndex === branchedIndex || item.endIndex === branchedIndex);
    return diagnostic(sketch, {
      code: 'branched-profile',
      engineCode: 'open-profile',
      message: 'A profile vertex has more than two incident line segments.',
      entityId: segment?.id,
      point: { ...points[branchedIndex] },
      ...(segment ? { pointRole: incidentRole(segment, branchedIndex) } : {}),
    });
  }
  const openIndex = adjacency.findIndex((neighbors) => neighbors.length !== 2);
  if (openIndex >= 0) {
    const segment = segments.find((item) => item.startIndex === openIndex || item.endIndex === openIndex);
    return diagnostic(sketch, {
      code: 'open-profile',
      engineCode: 'open-profile',
      message: 'Every profile vertex must have exactly two incident line segments.',
      entityId: segment?.id,
      point: { ...points[openIndex] },
      ...(segment ? { pointRole: incidentRole(segment, openIndex) } : {}),
    });
  }

  const cycle: number[] = [];
  let previous = -1;
  let current = 0;
  do {
    if (cycle.includes(current)) {
      return diagnostic(sketch, {
        code: 'repeated-vertex', engineCode: 'open-profile',
        message: 'The profile repeats a non-closing vertex.', point: { ...points[current] },
      });
    }
    cycle.push(current);
    const next = adjacency[current].find((candidate) => candidate !== previous);
    if (next === undefined) break;
    previous = current;
    current = next;
  } while (current !== cycle[0] && cycle.length <= points.length);

  const cycleSegments = cycle.map((pointIndex, index): Segment => ({
    id: segments.find((item) =>
      (item.startIndex === pointIndex && item.endIndex === cycle[(index + 1) % cycle.length]) ||
      (item.endIndex === pointIndex && item.startIndex === cycle[(index + 1) % cycle.length]),
    )?.id ?? '',
    start: points[pointIndex],
    end: points[cycle[(index + 1) % cycle.length]],
    startIndex: pointIndex,
    endIndex: cycle[(index + 1) % cycle.length],
  }));
  for (let first = 0; first < cycleSegments.length; first += 1) {
    for (let second = first + 1; second < cycleSegments.length; second += 1) {
      const adjacent = second === first + 1 || (first === 0 && second === cycleSegments.length - 1);
      if (!adjacent && segmentsIntersect(cycleSegments[first], cycleSegments[second])) {
        return diagnostic(sketch, {
          code: 'self-intersecting-profile',
          engineCode: 'self-intersecting-profile',
          message: 'The profile contains a non-adjacent segment intersection.',
          entityId: cycleSegments[second].id,
        });
      }
    }
  }
  let twiceArea = 0;
  for (let index = 0; index < cycle.length; index += 1) {
    const a = points[cycle[index]];
    const b = points[cycle[(index + 1) % cycle.length]];
    twiceArea += a.x * b.y - b.x * a.y;
  }
  if (Math.abs(twiceArea / 2) <= SKETCH_GEOMETRY_EPSILON) {
    return diagnostic(sketch, {
      code: 'degenerate-profile',
      engineCode: 'degenerate-profile',
      message: 'The profile area is zero or below the fixed geometric epsilon.',
    });
  }
  return diagnostic(sketch, {
    code: 'supported-closed-line-loop',
    message: 'The sketch is a supported closed line loop; the engine remains authoritative.',
  });
}

export interface BooleanProfileEligibility {
  eligible: boolean;
  diagnostic: SketchProfileDiagnostic;
  reason: string;
}

/** Advisory UI gate only. Protocol v6 and generated WASM remain authoritative. */
export function booleanProfileEligibility(
  sketch: Pick<SketchV6, 'id' | 'entities' | 'constraints'>,
): BooleanProfileEligibility {
  const result = diagnoseSketchProfile(sketch);
  if (sketch.entities.some((entity) => entity.type !== 'line')) {
    return {
      eligible: false,
      diagnostic: result,
      reason: 'Join and cut require line-only profile authority; curved profiles remain new-body only.',
    };
  }
  if (
    result.code === 'supported-closed-line-loop'
    || result.code === 'supported-profile-region'
  ) {
    return {
      eligible: true,
      diagnostic: result,
      reason: 'Line-only planar Boolean profile eligible; generated WASM remains authoritative.',
    };
  }
  return {
    eligible: false,
    diagnostic: result,
    reason: `Join and cut require a supported line-only profile region: ${result.message}`,
  };
}
