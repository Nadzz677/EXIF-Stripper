import { useRef, useState } from 'react';
import { ImagePlus, Loader2, ShieldAlert, UploadCloud, WifiOff } from 'lucide-react';

interface HeroDropzoneProps {
  onFilesSelected: (files: File[]) => void;
  isProcessing: boolean;
  batchProgress: { done: number; total: number } | null;
  onCancelBatch: () => void;
  unsupportedNotice: string | null;
}

const MAX_DIRECTORY_SCAN_FILES = 200;

async function readEntryFiles(
  entry: FileSystemEntry,
  collected: File[],
): Promise<void> {
  if (collected.length >= MAX_DIRECTORY_SCAN_FILES) return;

  if (entry.isFile) {
    const file = await new Promise<File | null>((resolve) => {
      (entry as FileSystemFileEntry).file(
        (f) => resolve(f),
        () => resolve(null),
      );
    });
    if (file) collected.push(file);
    return;
  }

  if (entry.isDirectory) {
    const reader = (entry as FileSystemDirectoryEntry).createReader();
    while (collected.length < MAX_DIRECTORY_SCAN_FILES) {
      const batch = await new Promise<FileSystemEntry[]>((resolve) => {
        reader.readEntries(
          (entries) => resolve(entries),
          () => resolve([]),
        );
      });
      if (batch.length === 0) break;
      for (const child of batch) {
        if (collected.length >= MAX_DIRECTORY_SCAN_FILES) break;
        await readEntryFiles(child, collected);
      }
    }
  }
}

async function extractDroppedFiles(dataTransfer: DataTransfer): Promise<File[]> {
  const items = dataTransfer.items;
  if (items && items.length > 0 && typeof items[0].webkitGetAsEntry === 'function') {
    const entries: FileSystemEntry[] = [];
    for (const item of Array.from(items)) {
      const entry = item.webkitGetAsEntry();
      if (entry) entries.push(entry);
    }
    if (entries.some((e) => e.isDirectory)) {
      const collected: File[] = [];
      for (const entry of entries) {
        if (collected.length >= MAX_DIRECTORY_SCAN_FILES) break;
        await readEntryFiles(entry, collected);
      }
      return collected;
    }
  }
  return Array.from(dataTransfer.files);
}

export function HeroDropzone({
  onFilesSelected,
  isProcessing,
  batchProgress,
  onCancelBatch,
  unsupportedNotice,
}: HeroDropzoneProps) {
  const inputRef = useRef<HTMLInputElement | null>(null);
  const [isDragging, setIsDragging] = useState(false);

  const handleFiles = (fileList: FileList | null) => {
    if (!fileList || fileList.length === 0) return;
    onFilesSelected(Array.from(fileList));
  };

  return (
    <section className="mx-auto max-w-7xl px-4 pt-10 pb-8 sm:px-6 lg:px-8">
      <div className="mx-auto max-w-3xl text-center">
        <div className="mb-4 inline-flex items-center gap-2 rounded-full border border-slate-800 bg-slate-900/70 px-3.5 py-1 text-xs font-medium text-slate-300">
          <WifiOff className="h-3.5 w-3.5 text-[#10B981]" />
          <span>Turn off Wi-Fi or inspect DevTools Network tab to verify zero uploads</span>
        </div>

        <h1 className="text-3xl font-extrabold tracking-tight text-slate-50 sm:text-5xl sm:leading-[1.12]">
          Scrub Hidden GPS &amp; Camera Data From Your Photos
        </h1>

        <p className="mx-auto mt-4 max-w-2xl text-base leading-relaxed text-slate-400 sm:text-lg">
          Powered by a compiled Rust &amp; WebAssembly binary engine running purely inside browser
          memory. Turn off your Wi-Fi to verify that your photos never leave your device.
        </p>
      </div>

      <div
        role="button"
        tabIndex={0}
        aria-label="Drop photos or folders here, paste with Ctrl+V, or select files"
        onClick={() => inputRef.current?.click()}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            inputRef.current?.click();
          }
        }}
        onDragOver={(e) => {
          e.preventDefault();
          e.stopPropagation();
          if (!isDragging) setIsDragging(true);
        }}
        onDragLeave={(e) => {
          e.preventDefault();
          e.stopPropagation();
          if (e.currentTarget.contains(e.relatedTarget as Node | null)) {
            return;
          }
          setIsDragging(false);
        }}
        onDrop={(e) => {
          e.preventDefault();
          e.stopPropagation();
          setIsDragging(false);
          void extractDroppedFiles(e.dataTransfer).then((files) => {
            if (files.length > 0) onFilesSelected(files);
          });
        }}
        className={`glass-panel group relative mx-auto mt-8 max-w-5xl cursor-pointer overflow-hidden rounded-2xl border-2 border-dashed p-8 text-center transition-all duration-200 sm:p-10 ${
          isDragging
            ? 'border-[#10B981] bg-emerald-500/10 shadow-[0_0_40px_rgba(16,185,129,0.2)]'
            : 'border-[#1E293B] hover:border-emerald-500/50 hover:bg-slate-900/80'
        }`}
      >
        <input
          ref={inputRef}
          type="file"
          multiple
          accept=".jpg,.jpeg,.png,.webp,.heic,.heif,.avif,image/jpeg,image/png,image/webp,image/heic,image/heif,image/avif"
          className="hidden"
          onChange={(e) => {
            handleFiles(e.target.files);
            e.target.value = '';
          }}
        />

        <div className="mx-auto flex max-w-xl flex-col items-center">
          <div
            className={`mb-4 flex h-14 w-14 items-center justify-center rounded-2xl border transition ${
              isDragging
                ? 'border-[#10B981] bg-[#10B981]/20 text-[#10B981]'
                : 'border-slate-700/80 bg-slate-800/70 text-emerald-400 group-hover:border-emerald-500/40 group-hover:bg-emerald-500/10'
            }`}
          >
            {isDragging ? (
              <ImagePlus className="h-7 w-7" />
            ) : (
              <UploadCloud className="h-7 w-7" />
            )}
          </div>

          <p className="text-lg font-semibold text-slate-100">
            {isDragging
              ? 'Release to scrub metadata locally'
              : 'Drag & drop photos or folders here, or press Ctrl+V to paste'}
          </p>
          <p className="mt-1.5 text-sm text-slate-400">
            Supports single or batch uploads:{' '}
            <span className="font-mono text-xs text-slate-300">JPG</span>,{' '}
            <span className="font-mono text-xs text-slate-300">PNG</span>,{' '}
            <span className="font-mono text-xs text-slate-300">WEBP</span>,{' '}
            <span className="font-mono text-xs text-slate-300">HEIC</span>,{' '}
            <span className="font-mono text-xs text-slate-300">AVIF</span>
          </p>

          <div className="mt-6 flex flex-wrap items-center justify-center gap-3">
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                inputRef.current?.click();
              }}
              className="inline-flex cursor-pointer items-center gap-2 rounded-xl bg-[#10B981] px-5 py-2.5 text-sm font-semibold text-slate-950 shadow-[0_0_24px_rgba(16,185,129,0.28)] transition hover:bg-emerald-400"
            >
              {isProcessing ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <ImagePlus className="h-4 w-4" />
              )}
              <span>
                {isProcessing && batchProgress
                  ? `Processing ${batchProgress.done}/${batchProgress.total}...`
                  : isProcessing
                    ? 'Processing Batch...'
                    : 'Select Photos'}
              </span>
            </button>

            {isProcessing && (
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  onCancelBatch();
                }}
                className="inline-flex cursor-pointer items-center rounded-xl border border-slate-700 bg-slate-900/80 px-4 py-2.5 text-sm font-medium text-slate-300 transition hover:border-red-500/40 hover:text-red-300"
              >
                Cancel
              </button>
            )}
          </div>
        </div>

        {unsupportedNotice && (
          <div className="mt-5 inline-flex items-center gap-2 rounded-lg border border-amber-500/30 bg-amber-500/10 px-3.5 py-2 text-xs text-amber-300">
            <ShieldAlert className="h-4 w-4 shrink-0" />
            <span>{unsupportedNotice}</span>
          </div>
        )}
      </div>
    </section>
  );
}
