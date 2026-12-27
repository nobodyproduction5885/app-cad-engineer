import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { normalMatrix3FromMatrix4 } from '../src/rendering/matrix';
import {
  analyzePixelBuffer,
  calculateCanvasBackingSize,
  WebGlMeshRenderer,
} from '../src/rendering/webgl-mesh-renderer';
import type { IndexedMeshV1 } from '../src/engine/cad-contract';

let passed = 0;
function test(name: string, callback: () => void): void {
  callback();
  passed += 1;
  console.log(`ok ${passed} - ${name}`);
}

test('calculates initial backing size from CSS dimensions and DPR', () => {
  assert.deepEqual(calculateCanvasBackingSize(640, 360, 2), {
    cssWidth: 640,
    cssHeight: 360,
    pixelRatio: 2,
    width: 1280,
    height: 720,
    drawable: true,
  });
});

test('caps excessive DPR without stretching the viewport', () => {
  const size = calculateCanvasBackingSize(800, 600, 4, 2);
  assert.equal(size.pixelRatio, 2);
  assert.equal(size.width, 1600);
  assert.equal(size.height, 1200);
  assert.equal(size.width / size.height, 4 / 3);
});

test('caps backing dimensions with one uniform ratio', () => {
  const size = calculateCanvasBackingSize(4000, 2000, 2, 2, 4096);
  assert.equal(size.pixelRatio, 1.024);
  assert.equal(size.width, 4096);
  assert.equal(size.height, 2048);
  assert.equal(size.width / size.height, 2);
});

test('zero-size transitions are non-drawable and discard stale dimensions', () => {
  const hidden = calculateCanvasBackingSize(0, 600, 2);
  assert.equal(hidden.drawable, false);
  assert.equal(hidden.width, 0);
  assert.equal(hidden.height, 0);
  const restored = calculateCanvasBackingSize(320, 200, 1.5);
  assert.equal(restored.drawable, true);
  assert.equal(restored.width, 480);
  assert.equal(restored.height, 300);
});

test('resize calculation is deterministic and rejects invalid inputs', () => {
  const first = calculateCanvasBackingSize(333.25, 207.5, 1.25);
  const second = calculateCanvasBackingSize(333.25, 207.5, 1.25);
  assert.deepEqual(first, second);
  assert.throws(() => calculateCanvasBackingSize(-1, 200, 1), /non-negative/u);
  assert.throws(() => calculateCanvasBackingSize(200, 200, 0), /positive/u);
  assert.throws(() => calculateCanvasBackingSize(200, Number.NaN, 1), /finite/u);
});

test('pixel evidence recognizes a framebuffer containing only the clear color', () => {
  const clearColor = [0, 0, 0, 1] as const;
  const pixels = new Uint8Array([
    0, 0, 0, 255,
    0, 0, 0, 255,
  ]);
  const evidence = analyzePixelBuffer(pixels, 2, 1, clearColor);
  assert.equal(evidence.nonBackgroundPixelCount, 0);
  assert.equal(evidence.width, 2);
  assert.equal(evidence.height, 1);
});

test('pixel evidence detects drawing and yields a deterministic checksum', () => {
  const clearColor = [0, 0, 0, 1] as const;
  const pixels = new Uint8Array([
    0, 0, 0, 255,
    20, 50, 100, 255,
  ]);
  const first = analyzePixelBuffer(pixels, 2, 1, clearColor);
  const second = analyzePixelBuffer(pixels, 2, 1, clearColor);
  assert.equal(first.nonBackgroundPixelCount, 1);
  assert.deepEqual(first, second);
  assert.notEqual(first.checksum, 0);
  assert.throws(() => analyzePixelBuffer(pixels, 3, 1, clearColor), /length/u);
});

test('normal matrix is the inverse transpose of non-uniform model scale', () => {
  const model = new Float32Array([
    2, 0, 0, 0,
    0, 4, 0, 0,
    0, 0, 8, 0,
    0, 0, 0, 1,
  ]);
  const normal = normalMatrix3FromMatrix4(model);
  assert.deepEqual([...normal], [0.5, 0, 0, 0, 0.25, 0, 0, 0, 0.125]);
});

test('solid viewport owns a cancellable native wheel listener with exact cleanup', () => {
  const source = readFileSync(
    new URL('../src/components/SolidViewport.tsx', import.meta.url),
    'utf8',
  );
  assert.match(
    source,
    /addEventListener\('wheel', handleWheel, \{ passive: false \}\)/u,
  );
  assert.match(source, /removeEventListener\('wheel', handleWheel\)/u);
  assert.doesNotMatch(source, /\bonWheel=/u);
  assert.equal(source.match(/disabled=\{!interactionEnabled\}/gu)?.length, 4);
});

test('body color is declared in the fragment shader that consumes it', () => {
  const source = readFileSync(
    new URL('../src/rendering/webgl-mesh-renderer.ts', import.meta.url),
    'utf8',
  );
  const fragment = /const FRAGMENT_SHADER = `([\s\S]*?)`;/u.exec(source)?.[1] ?? '';
  const vertex = /const VERTEX_SHADER = `([\s\S]*?)`;/u.exec(source)?.[1] ?? '';
  assert.match(fragment, /uniform vec3 u_color;/u);
  assert.match(fragment, /outColor = vec4\(u_color \* lighting, 1\.0\);/u);
  assert.doesNotMatch(vertex, /uniform vec3 u_color;/u);
});

class ResourceCountingWebGl {
  readonly VERTEX_SHADER = 1;
  readonly FRAGMENT_SHADER = 2;
  readonly COMPILE_STATUS = 3;
  readonly LINK_STATUS = 4;
  readonly MAX_VIEWPORT_DIMS = 5;
  readonly DEPTH_TEST = 6;
  readonly LEQUAL = 7;
  readonly CULL_FACE = 8;
  readonly ARRAY_BUFFER = 9;
  readonly ELEMENT_ARRAY_BUFFER = 10;
  readonly STATIC_DRAW = 11;
  readonly FLOAT = 12;
  readonly NO_ERROR = 0;
  readonly COLOR_BUFFER_BIT = 13;
  readonly DEPTH_BUFFER_BIT = 14;
  readonly TRIANGLES = 15;
  readonly UNSIGNED_INT = 16;
  readonly RGBA = 17;
  createdVertexArrays = 0;
  deletedVertexArrays = 0;
  createdBuffers = 0;
  deletedBuffers = 0;
  deletedPrograms = 0;
  createShader(): object { return {}; }
  shaderSource(): void {}
  compileShader(): void {}
  getShaderParameter(): boolean { return true; }
  getShaderInfoLog(): string { return ''; }
  deleteShader(): void {}
  createProgram(): object { return {}; }
  attachShader(): void {}
  linkProgram(): void {}
  getProgramParameter(): boolean { return true; }
  getProgramInfoLog(): string { return ''; }
  detachShader(): void {}
  deleteProgram(): void { this.deletedPrograms += 1; }
  getUniformLocation(): object { return {}; }
  enable(): void {}
  depthFunc(): void {}
  disable(): void {}
  clearDepth(): void {}
  getParameter(): Int32Array { return new Int32Array([4096, 4096]); }
  createVertexArray(): object { this.createdVertexArrays += 1; return {}; }
  createBuffer(): object { this.createdBuffers += 1; return {}; }
  deleteVertexArray(): void { this.deletedVertexArrays += 1; }
  deleteBuffer(): void { this.deletedBuffers += 1; }
  bindVertexArray(): void {}
  bindBuffer(): void {}
  bufferData(): void {}
  enableVertexAttribArray(): void {}
  vertexAttribPointer(): void {}
  getError(): number { return this.NO_ERROR; }
  viewport(): void {}
  clearColor(): void {}
  clear(): void {}
  useProgram(): void {}
  uniformMatrix4fv(): void {}
  uniformMatrix3fv(): void {}
  uniform3fv(): void {}
  drawElements(): void {}
}

function resourceMesh(sourceFeatureId: string, offset: number): IndexedMeshV1 {
  return {
    units: 'millimeter',
    sourceFeatureId,
    positions: [offset, 0, 0, offset + 1, 0, 0, offset, 1, 0],
    normals: [0, 0, 1, 0, 0, 1, 0, 0, 1],
    indices: [0, 1, 2],
    diagnostics: { vertexCount: 3, triangleCount: 1, boundaryEdgeCount: 0, manifold: true },
  };
}

test('multi-body add update remove and dispose release every GPU resource exactly once', () => {
  const gl = new ResourceCountingWebGl();
  const canvas = { width: 0, height: 0 } as HTMLCanvasElement;
  const renderer = new WebGlMeshRenderer(canvas, {
    context: gl as unknown as WebGL2RenderingContext,
  });
  renderer.setScene([
    { bodyId: 'body-a', mesh: resourceMesh('modifier-a', 0), visible: true, selected: false },
    { bodyId: 'body-b', mesh: resourceMesh('body-b', 6), visible: true, selected: true },
  ]);
  assert.equal(renderer.bodyCount, 2);
  renderer.setScene([
    { bodyId: 'body-b', mesh: resourceMesh('body-b', 7), visible: true, selected: false },
  ]);
  assert.equal(renderer.bodyCount, 1);
  assert.equal(gl.createdVertexArrays, 3);
  assert.equal(gl.deletedVertexArrays, 2);
  assert.equal(gl.createdBuffers, 9);
  assert.equal(gl.deletedBuffers, 6);
  renderer.dispose();
  assert.equal(renderer.bodyCount, 0);
  assert.equal(gl.createdVertexArrays, gl.deletedVertexArrays);
  assert.equal(gl.createdBuffers, gl.deletedBuffers);
  assert.equal(gl.deletedPrograms, 1);
});

console.log(`webgl-mesh-renderer: ${passed} tests passed`);
