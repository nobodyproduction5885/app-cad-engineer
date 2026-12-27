import type {
  CadDocumentV1,
  CadDocumentV2,
  CadDocumentV3,
  CadDocumentV4,
  CadDocumentV5,
  CadDocumentV6,
  DocumentSummaryV1,
  EngineRequestV1,
  EngineRequestV2,
  EngineRequestV3,
  EngineRequestV4,
  EngineRequestV5,
  EngineRequestV6,
  EngineRequestV7,
  EngineRequestV8,
  EngineRequestV9,
  EngineRequestV10,
  EngineResponseV1,
  EngineResponseV2,
  EngineResponseV3,
  EngineResponseV4,
  EngineResponseV5,
  EngineResponseV6,
  EngineResponseV7,
  EngineResponseV8,
  EngineResponseV9,
  EngineResponseV10,
  DocumentEvaluatedResultV4,
  DocumentEvaluatedResultV5,
  DocumentEvaluatedResultV6,
  DocumentEvaluatedResultV7,
  DocumentEvaluatedResultV8,
  DocumentEvaluatedResultV9,
  DocumentEvaluatedResultV10,
  ExtrudeEvaluatedResultV2,
  SketchSolvedAndExtrudeEvaluatedResultV3,
  SketchSolvedResultV3,
} from './cad-contract';
import {
  CadContractError,
  correlateDocumentResultV7,
  correlateDocumentResultV8,
  correlateDocumentResultV9,
  correlateDocumentResultV10,
  parseEngineResponseJson,
  parseEngineResponseV2Json,
  parseEngineResponseV3Json,
  parseEngineResponseV4Json,
  parseEngineResponseV5Json,
  parseEngineResponseV6Json,
  parseEngineResponseV7Json,
  parseEngineResponseV8Json,
  parseEngineResponseV9Json,
  parseEngineResponseV10Json,
  validateCadDocument,
  validateCadDocumentV2,
  validateCadDocumentV3,
  validateCadDocumentV4,
  validateCadDocumentV5,
  validateCadDocumentV6,
} from './cad-contract-validation';

export interface EngineClient {
  processRequest(request: EngineRequestV1): Promise<EngineResponseV1>;
  processRequest(request: EngineRequestV2): Promise<EngineResponseV2>;
  processRequest(request: EngineRequestV3): Promise<EngineResponseV3>;
  processRequest(request: EngineRequestV4): Promise<EngineResponseV4>;
  processRequest(request: EngineRequestV5): Promise<EngineResponseV5>;
  processRequest(request: EngineRequestV6): Promise<EngineResponseV6>;
  processRequest(request: EngineRequestV7): Promise<EngineResponseV7>;
  processRequest(request: EngineRequestV8): Promise<EngineResponseV8>;
  processRequest(request: EngineRequestV9): Promise<EngineResponseV9>;
  processRequest(request: EngineRequestV10): Promise<EngineResponseV10>;
  validateDocument(document: CadDocumentV1, requestId?: string): Promise<DocumentSummaryV1>;
  evaluateExtrude(
    document: CadDocumentV1,
    featureId: string,
    requestId?: string,
  ): Promise<ExtrudeEvaluatedResultV2>;
  solveSketch(
    document: CadDocumentV1,
    sketchId: string,
    requestId?: string,
  ): Promise<SketchSolvedResultV3>;
  solveAndEvaluateExtrude(
    document: CadDocumentV1,
    sketchId: string,
    featureId: string,
    requestId?: string,
  ): Promise<SketchSolvedAndExtrudeEvaluatedResultV3>;
  evaluateDocument(
    document: CadDocumentV1,
    requestId?: string,
  ): Promise<DocumentEvaluatedResultV4>;
  evaluateDocumentV5(
    document: CadDocumentV1,
    requestId?: string,
  ): Promise<DocumentEvaluatedResultV5>;
  evaluateDocumentV6(
    document: CadDocumentV2,
    requestId?: string,
  ): Promise<DocumentEvaluatedResultV6>;
  evaluateDocumentV7(
    document: CadDocumentV3,
    requestId?: string,
  ): Promise<DocumentEvaluatedResultV7>;
  evaluateDocumentV9(
    document: CadDocumentV5,
    requestId?: string,
  ): Promise<DocumentEvaluatedResultV9>;
  evaluateDocumentV10(
    document: CadDocumentV6,
    requestId?: string,
  ): Promise<DocumentEvaluatedResultV10>;
  evaluateDocumentV8(
    document: CadDocumentV4,
    requestId?: string,
  ): Promise<DocumentEvaluatedResultV8>;
}

interface CadEngineWasmModule {
  default: () => Promise<unknown>;
  processEngineRequest: (input: string) => string;
}

export interface WasmEngineClientOptions {
  moduleUrl?: string;
  moduleLoader?: () => Promise<unknown>;
}

export type GeneratedWasmEngineErrorCode = 'wasm-load-failed' | 'engine-api-failed';

export class GeneratedWasmEngineError extends Error {
  readonly code: GeneratedWasmEngineErrorCode;
  readonly path?: string;
  readonly referenceId?: string;
  readonly cause?: unknown;

  constructor(
    code: GeneratedWasmEngineErrorCode,
    message: string,
    options: { path?: string; referenceId?: string; cause?: unknown } = {},
  ) {
    super(message);
    this.name = 'GeneratedWasmEngineError';
    this.code = code;
    this.path = options.path;
    this.referenceId = options.referenceId;
    this.cause = options.cause;
  }
}

function generatedWasmFailure(
  code: GeneratedWasmEngineErrorCode,
  context: string,
  error: unknown,
): GeneratedWasmEngineError {
  if (error instanceof GeneratedWasmEngineError) return error;
  const detail = error instanceof Error ? error.message : String(error);
  return new GeneratedWasmEngineError(
    code,
    detail.length === 0 ? context : `${context}: ${detail}`,
    {
      ...(error instanceof CadContractError && error.path !== undefined
        ? { path: error.path }
        : {}),
      ...(error instanceof CadContractError && error.referenceId !== undefined
        ? { referenceId: error.referenceId }
        : {}),
      cause: error,
    },
  );
}

export function cadEngineWasmModuleUrl(
  baseUrl?: string,
  origin = globalThis.location?.origin ?? 'http://localhost',
): string {
  const viteBaseUrl = typeof import.meta.env === 'object' ? import.meta.env.BASE_URL : '/';
  const deploymentBaseUrl = new URL(baseUrl ?? viteBaseUrl, `${origin}/`);
  return new URL('wasm/cad_engine.js', deploymentBaseUrl).toString();
}

function isWasmModule(value: unknown): value is CadEngineWasmModule {
  if (typeof value !== 'object' || value === null) return false;
  const candidate = value as Record<string, unknown>;
  return (
    typeof candidate.default === 'function' &&
    typeof candidate.processEngineRequest === 'function'
  );
}

export class WasmEngineClient implements EngineClient {
  private modulePromise?: Promise<CadEngineWasmModule>;
  private readonly moduleLoader: () => Promise<unknown>;

  constructor(options: WasmEngineClientOptions = {}) {
    if (options.moduleLoader) {
      this.moduleLoader = options.moduleLoader;
      return;
    }
    const moduleUrl = options.moduleUrl ?? cadEngineWasmModuleUrl();
    this.moduleLoader = () => import(/* @vite-ignore */ moduleUrl);
  }

  processRequest(request: EngineRequestV1): Promise<EngineResponseV1>;
  processRequest(request: EngineRequestV2): Promise<EngineResponseV2>;
  processRequest(request: EngineRequestV3): Promise<EngineResponseV3>;
  processRequest(request: EngineRequestV4): Promise<EngineResponseV4>;
  processRequest(request: EngineRequestV5): Promise<EngineResponseV5>;
  processRequest(request: EngineRequestV6): Promise<EngineResponseV6>;
  processRequest(request: EngineRequestV7): Promise<EngineResponseV7>;
  processRequest(request: EngineRequestV8): Promise<EngineResponseV8>;
  processRequest(request: EngineRequestV9): Promise<EngineResponseV9>;
  processRequest(request: EngineRequestV10): Promise<EngineResponseV10>;
  async processRequest(
    request:
      | EngineRequestV1
      | EngineRequestV2
      | EngineRequestV3
      | EngineRequestV4
      | EngineRequestV5
      | EngineRequestV6
      | EngineRequestV7
      | EngineRequestV8
      | EngineRequestV9
      | EngineRequestV10,
  ): Promise<
    | EngineResponseV1
    | EngineResponseV2
    | EngineResponseV3
    | EngineResponseV4
    | EngineResponseV5
    | EngineResponseV6
    | EngineResponseV7
    | EngineResponseV8
    | EngineResponseV9
    | EngineResponseV10
  > {
    const wasm = await this.loadModule();
    let responseJson: string;
    try {
      responseJson = wasm.processEngineRequest(JSON.stringify(request));
    } catch (error: unknown) {
      throw generatedWasmFailure(
        'engine-api-failed',
        'Generated CAD engine WASM request processing failed',
        error,
      );
    }
    try {
      const response =
        request.protocolVersion === 1
          ? parseEngineResponseJson(responseJson)
          : request.protocolVersion === 2
            ? parseEngineResponseV2Json(responseJson)
            : request.protocolVersion === 3
              ? parseEngineResponseV3Json(responseJson)
              : request.protocolVersion === 4
                ? parseEngineResponseV4Json(responseJson)
                : request.protocolVersion === 5
                  ? parseEngineResponseV5Json(responseJson)
                : request.protocolVersion === 6
                  ? parseEngineResponseV6Json(responseJson)
                  : request.protocolVersion === 7
                    ? parseEngineResponseV7Json(responseJson)
                    : request.protocolVersion === 8
                      ? parseEngineResponseV8Json(responseJson)
                      : request.protocolVersion === 9
                        ? parseEngineResponseV9Json(responseJson)
                        : parseEngineResponseV10Json(responseJson);
      if (response.requestId !== request.requestId) {
        throw new CadContractError(
          'invalid-request',
          `Engine response requestId '${response.requestId}' does not match '${request.requestId}'.`,
          '$.requestId',
        );
      }
      if (request.protocolVersion === 9 && response.protocolVersion === 9 && response.ok)
        correlateDocumentResultV9(request.command.document, response.result);
      if (request.protocolVersion === 10 && response.protocolVersion === 10 && response.ok)
        correlateDocumentResultV10(request.command.document, response.result);
      return response;
    } catch (error: unknown) {
      throw generatedWasmFailure(
        'engine-api-failed',
        'Generated CAD engine WASM returned an invalid response',
        error,
      );
    }
  }

  async validateDocument(
    document: CadDocumentV1,
    requestId = `validate-${Date.now()}`,
  ): Promise<DocumentSummaryV1> {
    const request: EngineRequestV1 = {
      protocolVersion: 1,
      requestId,
      command: {
        type: 'validate-document',
        document: validateCadDocument(document),
      },
    };
    const response = await this.processRequest(request);
    if (!response.ok) {
      throw new CadContractError(
        response.error.code,
        response.error.message,
        response.error.path,
        response.error.referenceId,
      );
    }
    return response.result.summary;
  }

  async evaluateExtrude(
    document: CadDocumentV1,
    featureId: string,
    requestId = `extrude-${Date.now()}`,
  ): Promise<ExtrudeEvaluatedResultV2> {
    const request: EngineRequestV2 = {
      protocolVersion: 2,
      requestId,
      command: {
        type: 'evaluate-extrude',
        document: validateCadDocument(document),
        featureId,
      },
    };
    const response = await this.processRequest(request);
    if (!response.ok) {
      throw new CadContractError(
        response.error.code,
        response.error.message,
        response.error.path,
        response.error.referenceId,
      );
    }
    return response.result;
  }

  async solveSketch(
    document: CadDocumentV1,
    sketchId: string,
    requestId = `solve-${Date.now()}`,
  ): Promise<SketchSolvedResultV3> {
    const request: EngineRequestV3 = {
      protocolVersion: 3,
      requestId,
      command: {
        type: 'solve-sketch',
        document: validateCadDocument(document),
        sketchId,
      },
    };
    const response = await this.processRequest(request);
    if (!response.ok) {
      throw new CadContractError(
        response.error.code,
        response.error.message,
        response.error.path,
        response.error.referenceId,
      );
    }
    if (response.result.type !== 'sketch-solved') {
      throw new CadContractError(
        'invalid-request',
        `Expected sketch-solved, received '${response.result.type}'.`,
        '$.result.type',
      );
    }
    return response.result;
  }

  async solveAndEvaluateExtrude(
    document: CadDocumentV1,
    sketchId: string,
    featureId: string,
    requestId = `solve-extrude-${Date.now()}`,
  ): Promise<SketchSolvedAndExtrudeEvaluatedResultV3> {
    const request: EngineRequestV3 = {
      protocolVersion: 3,
      requestId,
      command: {
        type: 'solve-and-evaluate-extrude',
        document: validateCadDocument(document),
        sketchId,
        featureId,
      },
    };
    const response = await this.processRequest(request);
    if (!response.ok) {
      throw new CadContractError(
        response.error.code,
        response.error.message,
        response.error.path,
        response.error.referenceId,
      );
    }
    if (response.result.type !== 'sketch-solved-and-extrude-evaluated') {
      throw new CadContractError(
        'invalid-request',
        `Expected sketch-solved-and-extrude-evaluated, received '${response.result.type}'.`,
        '$.result.type',
      );
    }
    return response.result;
  }

  async evaluateDocument(
    document: CadDocumentV1,
    requestId = `document-${Date.now()}`,
  ): Promise<DocumentEvaluatedResultV4> {
    const request: EngineRequestV4 = {
      protocolVersion: 4,
      requestId,
      command: {
        type: 'evaluate-document',
        document: validateCadDocument(document),
      },
    };
    const response = await this.processRequest(request);
    if (!response.ok) {
      throw new CadContractError(
        response.error.code,
        response.error.message,
        response.error.path,
        response.error.referenceId,
      );
    }
    return response.result;
  }

  async evaluateDocumentV5(
    document: CadDocumentV1,
    requestId = `document-v5-${Date.now()}`,
  ): Promise<DocumentEvaluatedResultV5> {
    const request: EngineRequestV5 = {
      protocolVersion: 5,
      requestId,
      command: { type: 'evaluate-document', document: validateCadDocument(document) },
    };
    const response = await this.processRequest(request);
    if (!response.ok) {
      throw new CadContractError(response.error.code, response.error.message, response.error.path, response.error.referenceId);
    }
    return response.result;
  }

  async evaluateDocumentV6(
    document: CadDocumentV2,
    requestId = `document-v6-${Date.now()}`,
  ): Promise<DocumentEvaluatedResultV6> {
    const request: EngineRequestV6 = {
      protocolVersion: 6,
      requestId,
      command: { type: 'evaluate-document', document: validateCadDocumentV2(document) },
    };
    const response = await this.processRequest(request);
    if (!response.ok) {
      throw new CadContractError(
        response.error.code,
        response.error.message,
        response.error.path,
        response.error.referenceId,
      );
    }
    return response.result;
  }

  async evaluateDocumentV7(
    document: CadDocumentV3,
    requestId = `document-v7-${Date.now()}`,
  ): Promise<DocumentEvaluatedResultV7> {
    const request: EngineRequestV7 = {
      protocolVersion: 7,
      requestId,
      command: { type: 'evaluate-document', document: validateCadDocumentV3(document) },
    };
    const response = await this.processRequest(request);
    if (!response.ok) {
      throw new CadContractError(
        response.error.code,
        response.error.message,
        response.error.path,
        response.error.referenceId,
      );
    }
    return correlateDocumentResultV7(request.command.document, response.result);
  }

  async evaluateDocumentV8(
    document: CadDocumentV4,
    requestId = `document-v8-${Date.now()}`,
  ): Promise<DocumentEvaluatedResultV8> {
    const request: EngineRequestV8 = {
      protocolVersion: 8,
      requestId,
      command: { type: 'evaluate-document', document: validateCadDocumentV4(document) },
    };
    const response = await this.processRequest(request);
    if (!response.ok) {
      throw new CadContractError(
        response.error.code,
        response.error.message,
        response.error.path,
        response.error.referenceId,
      );
    }
    return correlateDocumentResultV8(request.command.document, response.result);
  }

  async evaluateDocumentV9(
    document: CadDocumentV5,
    requestId = `document-v9-${Date.now()}`,
  ): Promise<DocumentEvaluatedResultV9> {
    const request: EngineRequestV9 = {
      protocolVersion: 9,
      requestId,
      command: { type: 'evaluate-document', document: validateCadDocumentV5(document) },
    };
    const response = await this.processRequest(request);
    if (!response.ok) {
      throw new CadContractError(
        response.error.code,
        response.error.message,
        response.error.path,
        response.error.referenceId,
      );
    }
    return correlateDocumentResultV9(request.command.document, response.result);
  }

  async evaluateDocumentV10(
    document: CadDocumentV6,
    requestId = `document-v10-${Date.now()}`,
  ): Promise<DocumentEvaluatedResultV10> {
    const request: EngineRequestV10 = {
      protocolVersion: 10,
      requestId,
      command: { type: 'evaluate-document', document: validateCadDocumentV6(document) },
    };
    const response = await this.processRequest(request);
    if (!response.ok) {
      throw new CadContractError(
        response.error.code,
        response.error.message,
        response.error.path,
        response.error.referenceId,
      );
    }
    return correlateDocumentResultV10(request.command.document, response.result);
  }

  private loadModule(): Promise<CadEngineWasmModule> {
    this.modulePromise ??= this.importModule();
    return this.modulePromise;
  }

  private async importModule(): Promise<CadEngineWasmModule> {
    let imported: unknown;
    try {
      imported = await this.moduleLoader();
    } catch (error: unknown) {
      throw generatedWasmFailure(
        'wasm-load-failed',
        'Generated CAD engine WASM module could not be loaded',
        error,
      );
    }
    if (!isWasmModule(imported)) {
      throw new GeneratedWasmEngineError(
        'engine-api-failed',
        'Generated CAD engine WASM module does not expose the expected API.',
      );
    }
    try {
      await imported.default();
    } catch (error: unknown) {
      throw generatedWasmFailure(
        'wasm-load-failed',
        'Generated CAD engine WASM initialization failed',
        error,
      );
    }
    return imported;
  }
}
