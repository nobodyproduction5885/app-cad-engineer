export type Vector3 = readonly [number, number, number];
export type Matrix4 = Float32Array;
export type Matrix3 = Float32Array;

const VECTOR_EPSILON = 1e-12;

function finiteNumber(value: number, label: string): number {
  if (!Number.isFinite(value)) {
    throw new RangeError(`${label} must be finite.`);
  }
  return value;
}

export function isFiniteVector3(value: unknown): value is Vector3 {
  return (
    Array.isArray(value) &&
    value.length === 3 &&
    value.every((component) => typeof component === 'number' && Number.isFinite(component))
  );
}

export function addVector3(left: Vector3, right: Vector3): Vector3 {
  return [left[0] + right[0], left[1] + right[1], left[2] + right[2]];
}

export function subtractVector3(left: Vector3, right: Vector3): Vector3 {
  return [left[0] - right[0], left[1] - right[1], left[2] - right[2]];
}

export function scaleVector3(vector: Vector3, scale: number): Vector3 {
  finiteNumber(scale, 'Vector scale');
  return [vector[0] * scale, vector[1] * scale, vector[2] * scale];
}

export function dotVector3(left: Vector3, right: Vector3): number {
  return left[0] * right[0] + left[1] * right[1] + left[2] * right[2];
}

export function crossVector3(left: Vector3, right: Vector3): Vector3 {
  return [
    left[1] * right[2] - left[2] * right[1],
    left[2] * right[0] - left[0] * right[2],
    left[0] * right[1] - left[1] * right[0],
  ];
}

export function vector3Length(vector: Vector3): number {
  return Math.hypot(vector[0], vector[1], vector[2]);
}

export function normalizeVector3(vector: Vector3, label = 'Vector'): Vector3 {
  if (!isFiniteVector3(vector)) {
    throw new RangeError(`${label} must contain three finite components.`);
  }
  const length = vector3Length(vector);
  if (length <= VECTOR_EPSILON) {
    throw new RangeError(`${label} must have non-zero length.`);
  }
  return scaleVector3(vector, 1 / length);
}

function finiteMatrix4(value: ArrayLike<number>, label: string): void {
  if (value.length !== 16) {
    throw new RangeError(`${label} must contain 16 values.`);
  }
  for (let index = 0; index < value.length; index += 1) {
    finiteNumber(value[index], `${label}[${index}]`);
  }
}

export function identityMatrix4(): Matrix4 {
  return new Float32Array([
    1, 0, 0, 0,
    0, 1, 0, 0,
    0, 0, 1, 0,
    0, 0, 0, 1,
  ]);
}

export function copyMatrix4(value: ArrayLike<number>, label = 'Matrix'): Matrix4 {
  finiteMatrix4(value, label);
  const result = new Float32Array(value);
  for (let index = 0; index < result.length; index += 1) {
    if (!Number.isFinite(result[index])) {
      throw new RangeError(`${label}[${index}] cannot be represented as a finite float32.`);
    }
  }
  return result;
}

/** Multiplies column-major matrices, returning left * right. */
export function multiplyMatrix4(left: ArrayLike<number>, right: ArrayLike<number>): Matrix4 {
  finiteMatrix4(left, 'Left matrix');
  finiteMatrix4(right, 'Right matrix');
  const result = new Float32Array(16);
  for (let column = 0; column < 4; column += 1) {
    for (let row = 0; row < 4; row += 1) {
      let value = 0;
      for (let term = 0; term < 4; term += 1) {
        value += left[term * 4 + row] * right[column * 4 + term];
      }
      result[column * 4 + row] = value;
    }
  }
  return result;
}

export function perspectiveMatrix4(
  verticalFovRadians: number,
  aspectRatio: number,
  near: number,
  far: number,
): Matrix4 {
  finiteNumber(verticalFovRadians, 'Vertical field of view');
  finiteNumber(aspectRatio, 'Aspect ratio');
  finiteNumber(near, 'Near plane');
  finiteNumber(far, 'Far plane');
  if (verticalFovRadians <= 0 || verticalFovRadians >= Math.PI) {
    throw new RangeError('Vertical field of view must be between zero and pi.');
  }
  if (aspectRatio <= 0) throw new RangeError('Aspect ratio must be positive.');
  if (near <= 0 || far <= near) {
    throw new RangeError('Perspective planes must satisfy 0 < near < far.');
  }

  const focalLength = 1 / Math.tan(verticalFovRadians / 2);
  const rangeInverse = 1 / (near - far);
  return new Float32Array([
    focalLength / aspectRatio, 0, 0, 0,
    0, focalLength, 0, 0,
    0, 0, (far + near) * rangeInverse, -1,
    0, 0, 2 * far * near * rangeInverse, 0,
  ]);
}

export function lookAtMatrix4(eye: Vector3, target: Vector3, up: Vector3): Matrix4 {
  if (!isFiniteVector3(eye) || !isFiniteVector3(target) || !isFiniteVector3(up)) {
    throw new RangeError('Look-at vectors must contain finite values.');
  }
  const forward = normalizeVector3(subtractVector3(target, eye), 'View direction');
  const side = normalizeVector3(crossVector3(forward, up), 'Camera right vector');
  const cameraUp = crossVector3(side, forward);
  const backward = scaleVector3(forward, -1);

  return new Float32Array([
    side[0], cameraUp[0], backward[0], 0,
    side[1], cameraUp[1], backward[1], 0,
    side[2], cameraUp[2], backward[2], 0,
    -dotVector3(side, eye), -dotVector3(cameraUp, eye), -dotVector3(backward, eye), 1,
  ]);
}

/** Returns the inverse-transpose of the upper-left 3x3 matrix. */
export function normalMatrix3FromMatrix4(matrix: ArrayLike<number>): Matrix3 {
  finiteMatrix4(matrix, 'Model matrix');
  const a = matrix[0];
  const b = matrix[4];
  const c = matrix[8];
  const d = matrix[1];
  const e = matrix[5];
  const f = matrix[9];
  const g = matrix[2];
  const h = matrix[6];
  const i = matrix[10];
  const determinant = a * (e * i - f * h) - b * (d * i - f * g) + c * (d * h - e * g);
  if (!Number.isFinite(determinant) || Math.abs(determinant) <= VECTOR_EPSILON) {
    throw new RangeError('Model matrix must have an invertible finite normal transform.');
  }
  const inverseDeterminant = 1 / determinant;
  return new Float32Array([
    (e * i - f * h) * inverseDeterminant,
    (c * h - b * i) * inverseDeterminant,
    (b * f - c * e) * inverseDeterminant,
    (f * g - d * i) * inverseDeterminant,
    (a * i - c * g) * inverseDeterminant,
    (c * d - a * f) * inverseDeterminant,
    (d * h - e * g) * inverseDeterminant,
    (b * g - a * h) * inverseDeterminant,
    (a * e - b * d) * inverseDeterminant,
  ]);
}

export function matrixValuesAreFinite(matrix: ArrayLike<number>): boolean {
  for (let index = 0; index < matrix.length; index += 1) {
    if (!Number.isFinite(matrix[index])) return false;
  }
  return true;
}
