import init, {
  inspect_image,
  strip_lossless_with_options,
} from '../../exifzero-wasm/pkg/exifzero_wasm.js';

interface WorkerRequest {
  id: number;
  type: 'inspect' | 'strip';
  buffer: ArrayBuffer;
  stripIcc?: boolean;
}

let initPromise: Promise<void> | null = null;

function ensureInit(): Promise<void> {
  if (!initPromise) {
    initPromise = init()
      .then(() => undefined)
      .catch((err) => {
        initPromise = null;
        throw err;
      });
  }
  return initPromise;
}

const workerScope = self as unknown as {
  onmessage: ((event: MessageEvent<WorkerRequest>) => void) | null;
  postMessage(message: unknown, transfer?: Transferable[]): void;
};

workerScope.onmessage = async (event: MessageEvent<WorkerRequest>) => {
  const { id, type, buffer, stripIcc } = event.data;
  try {
    await ensureInit();
    const input = new Uint8Array(buffer);

    if (type === 'inspect') {
      const report = inspect_image(input);
      workerScope.postMessage({ id, ok: true, report });
    } else {
      const stripped = strip_lossless_with_options(input, Boolean(stripIcc));
      const outBytes = stripped instanceof Uint8Array ? stripped : new Uint8Array(stripped);
      const outBuffer = outBytes.slice().buffer;
      workerScope.postMessage({ id, ok: true, buffer: outBuffer }, [outBuffer]);
    }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    workerScope.postMessage({ id, ok: false, error: message });
  }
};
