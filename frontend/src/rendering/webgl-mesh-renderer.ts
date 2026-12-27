import type { IndexedMeshV1 } from '../engine/cad-contract';
import {
  copyMatrix4,
  identityMatrix4,
  normalMatrix3FromMatrix4,
} from './matrix';
import { prepareMeshScene, type PreparedMeshScene } from './mesh-scene';

export type WebGlRendererErrorCode =
  | 'webgl2-unavailable'
  | 'shader-initialization-failed'
  | 'buffer-initialization-failed'
  | 'render-failed'
  | 'renderer-disposed';

export class WebGlRendererError extends Error {
  readonly code: WebGlRendererErrorCode;

  constructor(code: WebGlRendererErrorCode, message: string) {
    super(message);
    this.name = 'WebGlRendererError';
    this.code = code;
  }
}

export interface RenderFrame {
  readonly viewMatrix: ArrayLike<number>;
  readonly projectionMatrix: ArrayLike<number>;
  readonly modelMatrix?: ArrayLike<number>;
}

export type ClearColor = readonly [number, number, number, number];

export interface CanvasBackingSize {
  readonly cssWidth: number;
  readonly cssHeight: number;
  readonly pixelRatio: number;
  readonly width: number;
  readonly height: number;
  readonly drawable: boolean;
}

export interface CanvasResizeResult extends CanvasBackingSize {
  readonly changed: boolean;
}

export interface PixelEvidence {
  readonly width: number;
  readonly height: number;
  readonly nonBackgroundPixelCount: number;
  readonly checksum: number;
}

export interface WebGlMeshRendererOptions {
  readonly context?: WebGL2RenderingContext;
  readonly maxDevicePixelRatio?: number;
  readonly clearColor?: ClearColor;
}

interface MeshGpuResources {
  readonly bodyId: string;
  readonly vertexArray: WebGLVertexArrayObject;
  readonly positionBuffer: WebGLBuffer;
  readonly normalBuffer: WebGLBuffer;
  readonly indexBuffer: WebGLBuffer;
  readonly indexCount: number;
  readonly scene: PreparedMeshScene;
  readonly color: readonly [number, number, number];
  visible: boolean;
  selected: boolean;
}

interface ProgramUniforms {
  readonly model: WebGLUniformLocation;
  readonly view: WebGLUniformLocation;
  readonly projection: WebGLUniformLocation;
  readonly normal: WebGLUniformLocation;
  readonly color: WebGLUniformLocation;
}

export interface RenderBodyScene {
  readonly bodyId: string;
  readonly mesh: IndexedMeshV1;
  readonly visible: boolean;
  readonly selected: boolean;
}

const POSITION_ATTRIBUTE = 0;
const NORMAL_ATTRIBUTE = 1;
const DEFAULT_MAX_DEVICE_PIXEL_RATIO = 2;
const DEFAULT_MAX_BACKING_DIMENSION = 16384;
const DEFAULT_CLEAR_COLOR: ClearColor = [0.035, 0.055, 0.075, 1];

export function deterministicBodyColor(bodyId: string): readonly [number, number, number] {
  let hash = 0x811c9dc5;
  for (let index = 0; index < bodyId.length; index += 1) {
    hash = Math.imul(hash ^ bodyId.charCodeAt(index), 0x01000193) >>> 0;
  }
  const hue = (hash % 360) / 360;
  const saturation = 0.58;
  const lightness = 0.58;
  const channel = (offset: number): number => {
    const value = (offset + hue) % 1;
    const wave = Math.max(0, Math.min(value * 6, 4 - value * 6, 1));
    return lightness + saturation * (wave - 0.5) * (1 - Math.abs(2 * lightness - 1));
  };
  return [channel(1 / 3), channel(0), channel(2 / 3)];
}

const VERTEX_SHADER = `#version 300 es
layout(location = 0) in vec3 a_position;
layout(location = 1) in vec3 a_normal;

uniform mat4 u_model;
uniform mat4 u_view;
uniform mat4 u_projection;
uniform mat3 u_normal;

out vec3 v_worldNormal;

void main() {
  vec4 worldPosition = u_model * vec4(a_position, 1.0);
  v_worldNormal = normalize(u_normal * a_normal);
  gl_Position = u_projection * u_view * worldPosition;
}
`;

const FRAGMENT_SHADER = `#version 300 es
precision highp float;

in vec3 v_worldNormal;
uniform vec3 u_color;
out vec4 outColor;

void main() {
  vec3 normal = normalize(v_worldNormal);
  vec3 lightDirection = normalize(vec3(0.35, -0.45, 0.82));
  float diffuse = max(dot(normal, lightDirection), 0.0);
  float lighting = 0.28 + 0.72 * diffuse;
  outColor = vec4(u_color * lighting, 1.0);
}
`;

function finiteNonNegative(value: number, label: string): number {
  if (!Number.isFinite(value) || value < 0) {
    throw new RangeError(`${label} must be a finite non-negative number.`);
  }
  return value;
}

function positiveFinite(value: number, label: string): number {
  if (!Number.isFinite(value) || value <= 0) {
    throw new RangeError(`${label} must be a finite positive number.`);
  }
  return value;
}

function validatedClearColor(value: ClearColor): ClearColor {
  if (
    value.length !== 4 ||
    value.some((component) => !Number.isFinite(component) || component < 0 || component > 1)
  ) {
    throw new RangeError('Clear color components must be finite values between zero and one.');
  }
  return [...value] as ClearColor;
}

export function calculateCanvasBackingSize(
  cssWidth: number,
  cssHeight: number,
  devicePixelRatio: number,
  maxDevicePixelRatio = DEFAULT_MAX_DEVICE_PIXEL_RATIO,
  maxDimension = DEFAULT_MAX_BACKING_DIMENSION,
): CanvasBackingSize {
  const width = finiteNonNegative(cssWidth, 'CSS width');
  const height = finiteNonNegative(cssHeight, 'CSS height');
  const requestedRatio = positiveFinite(devicePixelRatio, 'Device-pixel ratio');
  const ratioCap = positiveFinite(maxDevicePixelRatio, 'Maximum device-pixel ratio');
  const dimensionCap = positiveFinite(maxDimension, 'Maximum backing dimension');
  if (width === 0 || height === 0) {
    return {
      cssWidth: width,
      cssHeight: height,
      pixelRatio: Math.min(requestedRatio, ratioCap),
      width: 0,
      height: 0,
      drawable: false,
    };
  }

  const pixelRatio = Math.min(
    requestedRatio,
    ratioCap,
    dimensionCap / width,
    dimensionCap / height,
  );
  return {
    cssWidth: width,
    cssHeight: height,
    pixelRatio,
    width: Math.max(1, Math.round(width * pixelRatio)),
    height: Math.max(1, Math.round(height * pixelRatio)),
    drawable: true,
  };
}

export function analyzePixelBuffer(
  pixels: Uint8Array,
  width: number,
  height: number,
  clearColor: ClearColor = DEFAULT_CLEAR_COLOR,
  tolerance = 2,
): PixelEvidence {
  if (!Number.isSafeInteger(width) || width < 0 || !Number.isSafeInteger(height) || height < 0) {
    throw new RangeError('Pixel evidence dimensions must be non-negative integers.');
  }
  if (!Number.isSafeInteger(tolerance) || tolerance < 0 || tolerance > 255) {
    throw new RangeError('Pixel comparison tolerance must be an integer from 0 through 255.');
  }
  if (pixels.length !== width * height * 4) {
    throw new RangeError('Pixel buffer length does not match its dimensions.');
  }
  const background = validatedClearColor(clearColor).map((component) =>
    Math.round(component * 255),
  );
  let nonBackgroundPixelCount = 0;
  let checksum = 0x811c9dc5;
  for (let offset = 0; offset < pixels.length; offset += 4) {
    let differs = false;
    for (let component = 0; component < 4; component += 1) {
      const byte = pixels[offset + component];
      checksum = Math.imul(checksum ^ byte, 0x01000193) >>> 0;
      if (Math.abs(byte - background[component]) > tolerance) differs = true;
    }
    if (differs) nonBackgroundPixelCount += 1;
  }
  return { width, height, nonBackgroundPixelCount, checksum };
}

function compileShader(
  gl: WebGL2RenderingContext,
  shaderType: number,
  source: string,
): WebGLShader {
  const shader = gl.createShader(shaderType);
  if (!shader) {
    throw new WebGlRendererError(
      'shader-initialization-failed',
      'WebGL2 could not allocate a shader.',
    );
  }
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    const details = gl.getShaderInfoLog(shader)?.trim() || 'No compiler diagnostic was provided.';
    gl.deleteShader(shader);
    throw new WebGlRendererError(
      'shader-initialization-failed',
      `WebGL2 shader compilation failed: ${details}`,
    );
  }
  return shader;
}

function createProgram(gl: WebGL2RenderingContext): WebGLProgram {
  const vertexShader = compileShader(gl, gl.VERTEX_SHADER, VERTEX_SHADER);
  let fragmentShader: WebGLShader | undefined;
  let program: WebGLProgram | undefined;
  try {
    fragmentShader = compileShader(gl, gl.FRAGMENT_SHADER, FRAGMENT_SHADER);
    program = gl.createProgram() ?? undefined;
    if (!program) {
      throw new WebGlRendererError(
        'shader-initialization-failed',
        'WebGL2 could not allocate a shader program.',
      );
    }
    gl.attachShader(program, vertexShader);
    gl.attachShader(program, fragmentShader);
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
      const details = gl.getProgramInfoLog(program)?.trim() || 'No linker diagnostic was provided.';
      throw new WebGlRendererError(
        'shader-initialization-failed',
        `WebGL2 shader linking failed: ${details}`,
      );
    }
    gl.detachShader(program, vertexShader);
    gl.detachShader(program, fragmentShader);
    return program;
  } catch (error: unknown) {
    if (program) gl.deleteProgram(program);
    throw error;
  } finally {
    gl.deleteShader(vertexShader);
    if (fragmentShader) gl.deleteShader(fragmentShader);
  }
}

function requiredUniform(
  gl: WebGL2RenderingContext,
  program: WebGLProgram,
  name: string,
): WebGLUniformLocation {
  const location = gl.getUniformLocation(program, name);
  if (!location) {
    throw new WebGlRendererError(
      'shader-initialization-failed',
      `WebGL2 shader program is missing required uniform ${name}.`,
    );
  }
  return location;
}

export class WebGlMeshRenderer {
  readonly canvas: HTMLCanvasElement;
  readonly gl: WebGL2RenderingContext;

  private readonly program: WebGLProgram;
  private readonly uniforms: ProgramUniforms;
  private readonly maxDevicePixelRatio: number;
  private readonly maxBackingDimension: number;
  private clearColor: ClearColor;
  private meshResources = new Map<string, MeshGpuResources>();
  private disposed = false;
  private size: CanvasBackingSize = {
    cssWidth: 0,
    cssHeight: 0,
    pixelRatio: 1,
    width: 0,
    height: 0,
    drawable: false,
  };

  constructor(canvas: HTMLCanvasElement, options: WebGlMeshRendererOptions = {}) {
    this.canvas = canvas;
    this.maxDevicePixelRatio = positiveFinite(
      options.maxDevicePixelRatio ?? DEFAULT_MAX_DEVICE_PIXEL_RATIO,
      'Maximum device-pixel ratio',
    );
    this.clearColor = validatedClearColor(options.clearColor ?? DEFAULT_CLEAR_COLOR);
    let context: WebGL2RenderingContext | null = options.context ?? null;
    if (!context) {
      try {
        context = canvas.getContext('webgl2', {
          alpha: false,
          antialias: true,
          depth: true,
          preserveDrawingBuffer: false,
          powerPreference: 'high-performance',
        });
      } catch (error: unknown) {
        const message = error instanceof Error ? error.message : String(error);
        throw new WebGlRendererError(
          'webgl2-unavailable',
          `WebGL2 context creation failed: ${message}`,
        );
      }
    }
    if (!context) {
      throw new WebGlRendererError(
        'webgl2-unavailable',
        'WebGL2 is unavailable. The engine result is preserved, but no mesh can be rendered.',
      );
    }
    this.gl = context;
    const viewportDimensions = context.getParameter(context.MAX_VIEWPORT_DIMS) as
      | Int32Array
      | number[];
    this.maxBackingDimension = Math.max(
      1,
      Math.min(
        Number(viewportDimensions?.[0]) || DEFAULT_MAX_BACKING_DIMENSION,
        Number(viewportDimensions?.[1]) || DEFAULT_MAX_BACKING_DIMENSION,
        DEFAULT_MAX_BACKING_DIMENSION,
      ),
    );
    this.program = createProgram(context);
    try {
      this.uniforms = {
        model: requiredUniform(context, this.program, 'u_model'),
        view: requiredUniform(context, this.program, 'u_view'),
        projection: requiredUniform(context, this.program, 'u_projection'),
        normal: requiredUniform(context, this.program, 'u_normal'),
        color: requiredUniform(context, this.program, 'u_color'),
      };
    } catch (error: unknown) {
      context.deleteProgram(this.program);
      throw error;
    }
    context.enable(context.DEPTH_TEST);
    context.depthFunc(context.LEQUAL);
    context.disable(context.CULL_FACE);
    context.clearDepth(1);
  }

  get hasMesh(): boolean {
    return this.meshResources.size > 0;
  }

  get isDisposed(): boolean {
    return this.disposed;
  }

  get backingSize(): CanvasBackingSize {
    return { ...this.size };
  }

  get currentScene(): PreparedMeshScene | undefined {
    return this.meshResources.values().next().value?.scene;
  }

  get currentScenes(): readonly PreparedMeshScene[] {
    return [...this.meshResources.values()].map((resource) => resource.scene);
  }

  get bodyCount(): number {
    return this.meshResources.size;
  }

  setClearColor(color: ClearColor): void {
    this.ensureActive();
    this.clearColor = validatedClearColor(color);
  }

  setMesh(mesh: IndexedMeshV1): PreparedMeshScene {
    const scene = prepareMeshScene(mesh);
    this.setPreparedMesh(scene);
    return scene;
  }

  setPreparedMesh(scene: PreparedMeshScene): void {
    this.ensureActive();
    const replacement = this.createMeshResources(
      scene.sourceFeatureId,
      scene,
      true,
      false,
    );
    const previous = this.meshResources;
    this.meshResources = new Map([[scene.sourceFeatureId, replacement]]);
    for (const resources of previous.values()) this.deleteMeshResources(resources);
  }

  setScene(bodies: readonly RenderBodyScene[]): readonly PreparedMeshScene[] {
    this.ensureActive();
    const replacements = new Map<string, MeshGpuResources>();
    try {
      for (const body of bodies) {
        if (body.bodyId.length === 0 || body.bodyId.trim() !== body.bodyId) {
          throw new WebGlRendererError('buffer-initialization-failed', 'Body IDs must be non-empty.');
        }
        if (replacements.has(body.bodyId)) {
          throw new WebGlRendererError(
            'buffer-initialization-failed',
            `Body '${body.bodyId}' is duplicated in the scene.`,
          );
        }
        const scene = prepareMeshScene(body.mesh);
        replacements.set(
          body.bodyId,
          this.createMeshResources(body.bodyId, scene, body.visible, body.selected),
        );
      }
    } catch (error: unknown) {
      for (const resources of replacements.values()) this.deleteMeshResources(resources);
      throw error;
    }
    const previous = this.meshResources;
    this.meshResources = replacements;
    for (const resources of previous.values()) this.deleteMeshResources(resources);
    return [...replacements.values()].map((resource) => resource.scene);
  }

  setBodyVisibility(bodyId: string, visible: boolean): void {
    this.ensureActive();
    const resources = this.meshResources.get(bodyId);
    if (resources === undefined) return;
    resources.visible = visible;
    if (!visible) resources.selected = false;
  }

  setSelectedBody(bodyId?: string): void {
    this.ensureActive();
    for (const resources of this.meshResources.values()) {
      resources.selected = resources.visible && resources.bodyId === bodyId;
    }
  }

  clearMesh(): void {
    for (const resources of this.meshResources.values()) this.deleteMeshResources(resources);
    this.meshResources.clear();
  }

  resize(
    cssWidth: number,
    cssHeight: number,
    devicePixelRatio = 1,
  ): CanvasResizeResult {
    this.ensureActive();
    const next = calculateCanvasBackingSize(
      cssWidth,
      cssHeight,
      devicePixelRatio,
      this.maxDevicePixelRatio,
      this.maxBackingDimension,
    );
    const changed =
      this.canvas.width !== next.width ||
      this.canvas.height !== next.height ||
      this.size.cssWidth !== next.cssWidth ||
      this.size.cssHeight !== next.cssHeight ||
      this.size.pixelRatio !== next.pixelRatio;
    if (this.canvas.width !== next.width) this.canvas.width = next.width;
    if (this.canvas.height !== next.height) this.canvas.height = next.height;
    if (changed) this.gl.viewport(0, 0, next.width, next.height);
    this.size = next;
    return { ...next, changed };
  }

  resizeToDisplaySize(
    container: Element = this.canvas,
    devicePixelRatio?: number,
  ): CanvasResizeResult {
    const bounds = container.getBoundingClientRect();
    const ratio =
      devicePixelRatio ??
      (typeof window === 'undefined' ? 1 : window.devicePixelRatio);
    return this.resize(bounds.width, bounds.height, ratio);
  }

  render(frame: RenderFrame): boolean {
    this.ensureActive();
    if (!this.size.drawable) return false;
    const gl = this.gl;
    const model = frame.modelMatrix
      ? copyMatrix4(frame.modelMatrix, 'Model matrix')
      : identityMatrix4();
    const view = copyMatrix4(frame.viewMatrix, 'View matrix');
    const projection = copyMatrix4(frame.projectionMatrix, 'Projection matrix');
    const normal = normalMatrix3FromMatrix4(model);

    gl.viewport(0, 0, this.size.width, this.size.height);
    gl.clearColor(...this.clearColor);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    if (this.meshResources.size === 0) return false;

    gl.useProgram(this.program);
    gl.uniformMatrix4fv(this.uniforms.model, false, model);
    gl.uniformMatrix4fv(this.uniforms.view, false, view);
    gl.uniformMatrix4fv(this.uniforms.projection, false, projection);
    gl.uniformMatrix3fv(this.uniforms.normal, false, normal);
    let drew = false;
    for (const resources of this.meshResources.values()) {
      if (!resources.visible) continue;
      const color = resources.selected ? [1, 0.62, 0.16] as const : resources.color;
      gl.uniform3fv(this.uniforms.color, color);
      gl.bindVertexArray(resources.vertexArray);
      gl.drawElements(gl.TRIANGLES, resources.indexCount, gl.UNSIGNED_INT, 0);
      drew = true;
    }
    gl.bindVertexArray(null);
    const error = gl.getError();
    if (error !== gl.NO_ERROR) {
      throw new WebGlRendererError(
        'render-failed',
        `WebGL2 indexed drawing failed with error 0x${error.toString(16)}.`,
      );
    }
    return drew;
  }

  capturePixelEvidence(tolerance = 2): PixelEvidence {
    this.ensureActive();
    if (!this.size.drawable) {
      return { width: 0, height: 0, nonBackgroundPixelCount: 0, checksum: 0x811c9dc5 };
    }
    const pixels = new Uint8Array(this.size.width * this.size.height * 4);
    this.gl.finish();
    this.gl.readPixels(
      0,
      0,
      this.size.width,
      this.size.height,
      this.gl.RGBA,
      this.gl.UNSIGNED_BYTE,
      pixels,
    );
    const error = this.gl.getError();
    if (error !== this.gl.NO_ERROR) {
      throw new WebGlRendererError(
        'render-failed',
        `WebGL2 pixel readback failed with error 0x${error.toString(16)}.`,
      );
    }
    return analyzePixelBuffer(
      pixels,
      this.size.width,
      this.size.height,
      this.clearColor,
      tolerance,
    );
  }

  dispose(): void {
    if (this.disposed) return;
    this.clearMesh();
    this.gl.bindVertexArray(null);
    this.gl.useProgram(null);
    this.gl.deleteProgram(this.program);
    this.disposed = true;
  }

  private createMeshResources(
    bodyId: string,
    scene: PreparedMeshScene,
    visible: boolean,
    selected: boolean,
  ): MeshGpuResources {
    const gl = this.gl;
    const vertexArray = gl.createVertexArray();
    const positionBuffer = gl.createBuffer();
    const normalBuffer = gl.createBuffer();
    const indexBuffer = gl.createBuffer();
    if (!vertexArray || !positionBuffer || !normalBuffer || !indexBuffer) {
      if (vertexArray) gl.deleteVertexArray(vertexArray);
      if (positionBuffer) gl.deleteBuffer(positionBuffer);
      if (normalBuffer) gl.deleteBuffer(normalBuffer);
      if (indexBuffer) gl.deleteBuffer(indexBuffer);
      throw new WebGlRendererError(
        'buffer-initialization-failed',
        'WebGL2 could not allocate all required mesh buffers.',
      );
    }
    try {
      gl.bindVertexArray(vertexArray);
      gl.bindBuffer(gl.ARRAY_BUFFER, positionBuffer);
      gl.bufferData(gl.ARRAY_BUFFER, scene.positions, gl.STATIC_DRAW);
      gl.enableVertexAttribArray(POSITION_ATTRIBUTE);
      gl.vertexAttribPointer(POSITION_ATTRIBUTE, 3, gl.FLOAT, false, 0, 0);

      gl.bindBuffer(gl.ARRAY_BUFFER, normalBuffer);
      gl.bufferData(gl.ARRAY_BUFFER, scene.normals, gl.STATIC_DRAW);
      gl.enableVertexAttribArray(NORMAL_ATTRIBUTE);
      gl.vertexAttribPointer(NORMAL_ATTRIBUTE, 3, gl.FLOAT, false, 0, 0);

      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, indexBuffer);
      gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, scene.indices, gl.STATIC_DRAW);
      const error = gl.getError();
      if (error !== gl.NO_ERROR) {
        throw new WebGlRendererError(
          'buffer-initialization-failed',
          `WebGL2 mesh upload failed with error 0x${error.toString(16)}.`,
        );
      }
      return {
        bodyId,
        vertexArray,
        positionBuffer,
        normalBuffer,
        indexBuffer,
        indexCount: scene.indices.length,
        scene,
        color: deterministicBodyColor(bodyId),
        visible,
        selected: visible && selected,
      };
    } catch (error: unknown) {
      gl.deleteVertexArray(vertexArray);
      gl.deleteBuffer(positionBuffer);
      gl.deleteBuffer(normalBuffer);
      gl.deleteBuffer(indexBuffer);
      throw error;
    } finally {
      gl.bindVertexArray(null);
      gl.bindBuffer(gl.ARRAY_BUFFER, null);
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, null);
    }
  }

  private deleteMeshResources(resources: MeshGpuResources): void {
    this.gl.deleteVertexArray(resources.vertexArray);
    this.gl.deleteBuffer(resources.positionBuffer);
    this.gl.deleteBuffer(resources.normalBuffer);
    this.gl.deleteBuffer(resources.indexBuffer);
  }

  private ensureActive(): void {
    if (this.disposed) {
      throw new WebGlRendererError('renderer-disposed', 'WebGL2 renderer has been disposed.');
    }
  }
}
