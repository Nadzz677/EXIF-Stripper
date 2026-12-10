import init, {
  inspect_image,
  strip_lossless_with_options,
} from '../../exifzero-wasm/pkg/exifzero_wasm.js';
import type { MetadataReport } from '../types/exif';

export class WasmExecutionError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'WasmExecutionError';
  }
}

export class WorkerTransportError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'WorkerTransportError';
  }
}

interface PendingTask {
  resolve: (value: WorkerResponse) => void;
  reject: (reason?: unknown) => void;
  timer: ReturnType<typeof setTimeout>;
}

interface WorkerResponse {
  id: number;
  ok: boolean;
  report?: MetadataReport;
  buffer?: ArrayBuffer;
  error?: string;
}

const WORKER_TIMEOUT_MS = 20_000;
const BIDI_AND_CONTROL_RE =
  /[\u0000-\u001F\u007F-\u009F\u200E\u200F\u061C\u202A-\u202E\u2066-\u2069]/g;

let mainThreadInitPromise: Promise<void> | null = null;
let workerInstance: Worker | null = null;
let workerUnsupported = false;
let workerHasSucceeded = false;
let nextRequestId = 1;
const pendingTasks = new Map<number, PendingTask>();

function cleanUiString(val: string, maxLen = 180): string {
  const cleaned = val.replace(BIDI_AND_CONTROL_RE, ' ').replace(/\s+/g, ' ').trim();
  return cleaned.length > maxLen ? `${cleaned.slice(0, maxLen)}...` : cleaned;
}

function cleanOptionalUiString(val: string | null | undefined, maxLen = 180): string | null {
  if (!val) return null;
  const cleaned = cleanUiString(val, maxLen);
  return cleaned.length > 0 ? cleaned : null;
}

function normalizeReport(raw: MetadataReport): MetadataReport {
  const gps =
    raw.gps && Number.isFinite(raw.gps.latitude) && Number.isFinite(raw.gps.longitude)
      ? {
          latitude: raw.gps.latitude,
          longitude: raw.gps.longitude,
          altitude:
            raw.gps.altitude !== null &&
            raw.gps.altitude !== undefined &&
            Number.isFinite(raw.gps.altitude)
              ? raw.gps.altitude
              : null,
          formatted: cleanUiString(raw.gps.formatted, 80),
        }
      : null;

  return {
    ...raw,
    riskLabel: cleanUiString(raw.riskLabel, 100),
    gps,
    cameraMake: cleanOptionalUiString(raw.cameraMake),
    cameraModel: cleanOptionalUiString(raw.cameraModel),
    lensModel: cleanOptionalUiString(raw.lensModel),
    serialNumber: cleanOptionalUiString(raw.serialNumber),
    dateTime: cleanOptionalUiString(raw.dateTime),
    software: cleanOptionalUiString(raw.software),
    technical: {
      width: raw.technical?.width ?? null,
      height: raw.technical?.height ?? null,
      bitDepth: raw.technical?.bitDepth ?? null,
      colorType: cleanOptionalUiString(raw.technical?.colorType, 48),
      encoding: cleanOptionalUiString(raw.technical?.encoding, 48),
      dpi: cleanOptionalUiString(raw.technical?.dpi, 48),
      colorSpace: cleanOptionalUiString(raw.technical?.colorSpace, 48),
      hasAlpha: raw.technical?.hasAlpha ?? null,
      isAnimated: raw.technical?.isAnimated ?? null,
    },
    aiTags: (raw.aiTags ?? []).map((t) => cleanUiString(t, 80)).filter(Boolean),
    segmentsFound: (raw.segmentsFound ?? []).map((s) => cleanUiString(s, 80)).filter(Boolean),
    tags: (raw.tags ?? []).slice(0, 256).map((t) => ({
      category: cleanUiString(t.category, 24),
      source: cleanUiString(t.source, 48),
      name: cleanUiString(t.name, 80),
      value: cleanUiString(t.value, 180),
    })),
  };
}

function rejectAndResetWorker(reason: string): void {
  if (workerInstance) {
    try {
      workerInstance.terminate();
    } catch {
      // ignore termination failure
    }
    workerInstance = null;
  }
  for (const [, pending] of pendingTasks) {
    clearTimeout(pending.timer);
    pending.reject(new WorkerTransportError(reason));
  }
  pendingTasks.clear();
}

function getWorker(): Worker | null {
  if (workerUnsupported || typeof Worker === 'undefined') {
    return null;
  }
  if (!workerInstance) {
    try {
      const worker = new Worker(new URL('./wasmWorker.ts', import.meta.url), {
        type: 'module',
      });
      worker.onmessage = (event: MessageEvent<WorkerResponse>) => {
        const msg = event.data;
        const pending = pendingTasks.get(msg.id);
        if (!pending) return;
        clearTimeout(pending.timer);
        pendingTasks.delete(msg.id);
        if (msg.ok) {
          workerHasSucceeded = true;
          pending.resolve(msg);
        } else {
          pending.reject(new WasmExecutionError(msg.error || 'WASM execution error'));
        }
      };
      worker.onerror = () => {
        if (!workerHasSucceeded) {
          workerUnsupported = true;
        }
        rejectAndResetWorker('WASM worker terminated due to runtime error');
      };
      worker.onmessageerror = () => {
        rejectAndResetWorker('WASM worker message deserialization error');
      };
      workerInstance = worker;
    } catch {
      workerUnsupported = true;
      return null;
    }
  }
  return workerInstance;
}

async function ensureMainThreadWasmInit(): Promise<void> {
  if (!mainThreadInitPromise) {
    mainThreadInitPromise = init()
      .then(() => undefined)
      .catch((err) => {
        mainThreadInitPromise = null;
        throw err;
      });
  }
  return mainThreadInitPromise;
}

function runWorkerRequest(
  type: 'inspect' | 'strip',
  bytes: Uint8Array,
  stripIcc = false,
): Promise<WorkerResponse> {
  const worker = getWorker();
  if (!worker) {
    return Promise.reject(new WorkerTransportError('Worker unavailable'));
  }

  return new Promise<WorkerResponse>((resolve, reject) => {
    const id = nextRequestId++;
    const timer = setTimeout(() => {
      if (pendingTasks.has(id)) {
        rejectAndResetWorker('WASM worker timed out');
      }
    }, WORKER_TIMEOUT_MS);

    pendingTasks.set(id, { resolve, reject, timer });
    const copyBuffer = bytes.slice().buffer;
    worker.postMessage({ id, type, buffer: copyBuffer, stripIcc }, [copyBuffer]);
  });
}

export async function inspectImageBytes(bytes: Uint8Array): Promise<MetadataReport> {
  try {
    const response = await runWorkerRequest('inspect', bytes);
    if (response.report) {
      return normalizeReport(response.report);
    }
  } catch (err) {
    if (err instanceof WasmExecutionError) {
      throw err;
    }
    if (workerHasSucceeded) {
      throw err;
    }
  }

  await ensureMainThreadWasmInit();
  try {
    const report = inspect_image(bytes) as MetadataReport;
    return normalizeReport(report);
  } catch (err) {
    throw new WasmExecutionError(err instanceof Error ? err.message : String(err));
  }
}

export async function stripLosslessBytes(
  bytes: Uint8Array,
  stripIcc = false,
): Promise<Uint8Array> {
  try {
    const response = await runWorkerRequest('strip', bytes, stripIcc);
    if (response.buffer) {
      return new Uint8Array(response.buffer);
    }
  } catch (err) {
    if (err instanceof WasmExecutionError) {
      throw err;
    }
    if (workerHasSucceeded) {
      throw err;
    }
  }

  await ensureMainThreadWasmInit();
  try {
    const result = strip_lossless_with_options(bytes, stripIcc);
    return result instanceof Uint8Array ? result : new Uint8Array(result);
  } catch (err) {
    throw new WasmExecutionError(err instanceof Error ? err.message : String(err));
  }
}
