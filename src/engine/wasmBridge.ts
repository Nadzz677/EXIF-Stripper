import init, {
  inspect_image,
  strip_lossless,
} from '../../exifzero-wasm/pkg/exifzero_wasm.js';
import type { MetadataReport } from '../types/exif';

interface PendingTask {
  resolve: (value: unknown) => void;
  reject: (reason?: unknown) => void;
}

interface WorkerResponse {
  id: number;
  ok: boolean;
  report?: MetadataReport;
  buffer?: ArrayBuffer;
  error?: string;
}

let mainThreadInitPromise: Promise<void> | null = null;
let workerInstance: Worker | null = null;
let workerDisabled = false;
let nextRequestId = 1;
const pendingTasks = new Map<number, PendingTask>();

function normalizeReport(raw: MetadataReport): MetadataReport {
  return {
    ...raw,
    gps: raw.gps
      ? {
          latitude: raw.gps.latitude,
          longitude: raw.gps.longitude,
          altitude: raw.gps.altitude ?? null,
          formatted: raw.gps.formatted,
        }
      : null,
    cameraMake: raw.cameraMake ?? null,
    cameraModel: raw.cameraModel ?? null,
    lensModel: raw.lensModel ?? null,
    serialNumber: raw.serialNumber ?? null,
    dateTime: raw.dateTime ?? null,
    software: raw.software ?? null,
    aiTags: raw.aiTags ?? [],
    segmentsFound: raw.segmentsFound ?? [],
    tags: raw.tags ?? [],
  };
}

function getWorker(): Worker | null {
  if (workerDisabled || typeof Worker === 'undefined') {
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
        pendingTasks.delete(msg.id);
        if (msg.ok) {
          pending.resolve(msg);
        } else {
          pending.reject(new Error(msg.error || 'WASM worker error'));
        }
      };
      worker.onerror = () => {
        workerDisabled = true;
        workerInstance = null;
        for (const [, pending] of pendingTasks) {
          pending.reject(new Error('WASM worker failed; falling back to main thread'));
        }
        pendingTasks.clear();
      };
      workerInstance = worker;
    } catch {
      workerDisabled = true;
      return null;
    }
  }
  return workerInstance;
}

async function ensureMainThreadWasmInit(): Promise<void> {
  if (!mainThreadInitPromise) {
    mainThreadInitPromise = init().then(() => undefined);
  }
  return mainThreadInitPromise;
}

function runWorkerRequest(
  type: 'inspect' | 'strip',
  bytes: Uint8Array,
): Promise<WorkerResponse> {
  const worker = getWorker();
  if (!worker) {
    return Promise.reject(new Error('Worker unavailable'));
  }

  return new Promise<WorkerResponse>((resolve, reject) => {
    const id = nextRequestId++;
    pendingTasks.set(id, {
      resolve: (val) => resolve(val as WorkerResponse),
      reject,
    });
    // Copy buffer before transfer so caller's Uint8Array stays intact for mode re-scrubs
    const copyBuffer = bytes.slice().buffer;
    worker.postMessage({ id, type, buffer: copyBuffer }, [copyBuffer]);
  });
}

export async function inspectImageBytes(bytes: Uint8Array): Promise<MetadataReport> {
  try {
    const response = await runWorkerRequest('inspect', bytes);
    if (response.report) {
      return normalizeReport(response.report);
    }
  } catch {
    // Fallback to main thread WASM
  }

  await ensureMainThreadWasmInit();
  const report = inspect_image(bytes) as MetadataReport;
  return normalizeReport(report);
}

export async function stripLosslessBytes(bytes: Uint8Array): Promise<Uint8Array> {
  try {
    const response = await runWorkerRequest('strip', bytes);
    if (response.buffer) {
      return new Uint8Array(response.buffer);
    }
  } catch {
    // Fallback to main thread WASM
  }

  await ensureMainThreadWasmInit();
  const result = strip_lossless(bytes);
  return result instanceof Uint8Array ? result : new Uint8Array(result);
}
