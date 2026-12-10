import { useCallback, useEffect, useRef, useState } from 'react';
import { FaqSection } from './components/FaqSection';
import { Footer } from './components/Footer';
import { HeroDropzone } from './components/HeroDropzone';
import { LegalModal } from './components/LegalModal';
import { Navbar } from './components/Navbar';
import { WhyStripSection } from './components/WhyStripSection';
import { WorkspaceSplit } from './components/WorkspaceSplit';
import {
  downloadBatchZip,
  downloadSingleFile,
  isSupportedImageFile,
  MAX_QUEUE_FILES,
  processNewFile,
  randomizeQueuedItemName,
  rescanQueuedItem,
  rescrubQueuedItem,
} from './engine/fileProcessor';
import type { OutputFormatOption, QueuedFile, ScrubMode } from './types/exif';

function formatErrorMessage(err: unknown, fallback: string): string {
  if (err instanceof Error && err.message) return err.message;
  if (typeof err === 'string' && err) return err;
  if (typeof err === 'object' && err !== null && 'message' in err) {
    const msg = String((err as { message: unknown }).message);
    if (msg) return msg;
  }
  return fallback;
}

export function App() {
  const [items, setItems] = useState<QueuedFile[]>([]);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [mode, setMode] = useState<ScrubMode>('lossless');
  const [randomizeFilenames, setRandomizeFilenames] = useState(false);
  const [autoFixOrientation, setAutoFixOrientation] = useState(true);
  const [stripIcc, setStripIcc] = useState(false);
  const [outputFormat, setOutputFormat] = useState<OutputFormatOption>('auto');
  const [outputQuality, setOutputQuality] = useState(95);
  const [isProcessing, setIsProcessing] = useState(false);
  const [batchProgress, setBatchProgress] = useState<{ done: number; total: number } | null>(null);
  const [isRescrubbing, setIsRescrubbing] = useState(false);
  const [isDownloadingZip, setIsDownloadingZip] = useState(false);
  const [unsupportedNotice, setUnsupportedNotice] = useState<string | null>(null);
  const [legalTab, setLegalTab] = useState<'privacy' | 'terms' | null>(null);

  const itemsRef = useRef<QueuedFile[]>([]);
  itemsRef.current = items;

  const settingsRef = useRef<{
    mode: ScrubMode;
    autoFixOrientation: boolean;
    stripIcc: boolean;
    outputFormat: OutputFormatOption;
    outputQuality: number;
  }>({
    mode,
    autoFixOrientation,
    stripIcc,
    outputFormat,
    outputQuality,
  });
  const rescrubGenRef = useRef(0);
  const clearGenRef = useRef(0);
  const cancelBatchRef = useRef(false);

  useEffect(() => {
    return () => {
      for (const item of itemsRef.current) {
        URL.revokeObjectURL(item.thumbnailUrl);
      }
    };
  }, []);

  const handleFilesSelected = useCallback(async (files: File[]) => {
    const startClearGen = clearGenRef.current;
    const wasQueueEmpty = itemsRef.current.length === 0;
    const supportedAll = files.filter(isSupportedImageFile);
    const rejectedCount = files.length - supportedAll.length;
    const remainingSlots = Math.max(0, MAX_QUEUE_FILES - itemsRef.current.length);
    const overflowCount = Math.max(0, supportedAll.length - remainingSlots);
    const supported = supportedAll.slice(0, remainingSlots);

    const notices: string[] = [];
    if (rejectedCount > 0) {
      notices.push(
        `Skipped ${rejectedCount} unsupported file${rejectedCount === 1 ? '' : 's'} (supported: JPG, PNG, WEBP, HEIC, AVIF)`,
      );
    }
    if (overflowCount > 0) {
      notices.push(
        `Queue limit reached (${MAX_QUEUE_FILES} photos max); skipped ${overflowCount} extra file${overflowCount === 1 ? '' : 's'}`,
      );
    }

    if (supported.length === 0) {
      setUnsupportedNotice(notices.length > 0 ? notices.join(' • ') : null);
      return;
    }

    cancelBatchRef.current = false;
    setIsProcessing(true);
    setBatchProgress({ done: 0, total: supported.length });
    try {
      const processed: QueuedFile[] = [];
      const errors: string[] = [];

      for (let idx = 0; idx < supported.length; idx++) {
        if (clearGenRef.current !== startClearGen || cancelBatchRef.current) {
          if (cancelBatchRef.current && idx < supported.length) {
            const skipped = supported.length - idx;
            notices.push(`Cancelled remaining ${skipped} file${skipped === 1 ? '' : 's'}`);
          }
          break;
        }
        const file = supported[idx];
        try {
          const snap = settingsRef.current;
          let item = await processNewFile(
            file,
            snap.mode,
            snap.autoFixOrientation,
            snap.stripIcc,
            snap.outputFormat,
            snap.outputQuality,
          );

          const latest = settingsRef.current;
          if (
            item.appliedMode !== latest.mode ||
            snap.autoFixOrientation !== latest.autoFixOrientation ||
            snap.stripIcc !== latest.stripIcc ||
            snap.outputFormat !== latest.outputFormat ||
            snap.outputQuality !== latest.outputQuality
          ) {
            const oldUrl = item.thumbnailUrl;
            item = await rescrubQueuedItem(
              item,
              latest.mode,
              latest.autoFixOrientation,
              latest.stripIcc,
              latest.outputFormat,
              latest.outputQuality,
            );
            URL.revokeObjectURL(oldUrl);
          }

          if (clearGenRef.current !== startClearGen) {
            URL.revokeObjectURL(item.thumbnailUrl);
            break;
          }

          if (wasQueueEmpty && processed.length === 0) {
            item = { ...item, expanded: true };
          }
          processed.push(item);
        } catch (err) {
          errors.push(formatErrorMessage(err, `Failed to process ${file.name}`));
        } finally {
          setBatchProgress({ done: idx + 1, total: supported.length });
        }
      }

      if (errors.length > 0) {
        notices.push(
          errors.length === 1
            ? errors[0]
            : `${errors[0]} (+${errors.length - 1} more error${errors.length === 2 ? '' : 's'})`,
        );
      }
      setUnsupportedNotice(notices.length > 0 ? notices.join(' • ') : null);

      if (processed.length > 0 && clearGenRef.current === startClearGen) {
        setItems((prev) => [...prev, ...processed]);
        setActiveId((prev) => prev ?? processed[0].id);
      }
    } finally {
      setIsProcessing(false);
      setBatchProgress(null);
      cancelBatchRef.current = false;
    }
  }, []);

  const handleCancelBatch = () => {
    cancelBatchRef.current = true;
  };

  const applySettingsRescrub = useCallback(
    async (
      nextMode: ScrubMode,
      nextOrientation: boolean,
      nextStripIcc: boolean,
      nextFormat: OutputFormatOption,
      nextQuality: number,
    ) => {
      const current = itemsRef.current;
      if (current.length === 0) return;

      const gen = ++rescrubGenRef.current;
      setIsRescrubbing(true);

      const results = new Map<string, QueuedFile>();
      const errors: string[] = [];

      try {
        const CONCURRENCY = 3;
        for (let i = 0; i < current.length; i += CONCURRENCY) {
          if (gen !== rescrubGenRef.current) break;
          const batch = current.slice(i, i + CONCURRENCY);
          const settled = await Promise.allSettled(
            batch.map((item) =>
              rescrubQueuedItem(
                item,
                nextMode,
                nextOrientation,
                nextStripIcc,
                nextFormat,
                nextQuality,
              ),
            ),
          );
          for (let j = 0; j < settled.length; j++) {
            const outcome = settled[j];
            const orig = batch[j];
            if (outcome.status === 'fulfilled') {
              results.set(orig.id, outcome.value);
            } else {
              const msg = formatErrorMessage(
                outcome.reason,
                `Failed to re-scrub ${orig.originalName}`,
              );
              errors.push(msg);
              results.set(orig.id, {
                ...orig,
                status: 'error',
                scrubbedBlob: null,
                scrubbedReport: null,
                error: msg,
              });
            }
          }
        }

        if (gen !== rescrubGenRef.current) {
          for (const item of results.values()) {
            if (!itemsRef.current.some((cur) => cur.thumbnailUrl === item.thumbnailUrl)) {
              URL.revokeObjectURL(item.thumbnailUrl);
            }
          }
          return;
        }

        if (errors.length > 0) {
          setUnsupportedNotice(
            errors.length === 1 ? errors[0] : `${errors[0]} (+${errors.length - 1} more)`,
          );
        }

        setItems((prev) => {
          const prevIds = new Set(prev.map((p) => p.id));
          for (const [id, nextItem] of results) {
            if (!prevIds.has(id)) {
              const wasExisting =
                current.find((c) => c.id === id)?.thumbnailUrl === nextItem.thumbnailUrl;
              if (!wasExisting) {
                URL.revokeObjectURL(nextItem.thumbnailUrl);
              }
            }
          }

          return prev.map((existing) => {
            const nextItem = results.get(existing.id);
            if (!nextItem) return existing;
            if (existing.thumbnailUrl && existing.thumbnailUrl !== nextItem.thumbnailUrl) {
              URL.revokeObjectURL(existing.thumbnailUrl);
            }
            return {
              ...nextItem,
              expanded: existing.expanded,
            };
          });
        });
      } finally {
        if (gen === rescrubGenRef.current) {
          setIsRescrubbing(false);
        }
      }
    },
    [],
  );

  useEffect(() => {
    const onPaste = (e: ClipboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable)) {
        return;
      }
      const pastedFiles: File[] = [];
      if (e.clipboardData?.files?.length) {
        pastedFiles.push(...Array.from(e.clipboardData.files));
      } else if (e.clipboardData?.items?.length) {
        for (const item of Array.from(e.clipboardData.items)) {
          if (item.kind === 'file' && item.type.startsWith('image/')) {
            const file = item.getAsFile();
            if (file) pastedFiles.push(file);
          }
        }
      }
      if (pastedFiles.length > 0) {
        e.preventDefault();
        void handleFilesSelected(pastedFiles);
      }
    };
    window.addEventListener('paste', onPaste);
    return () => window.removeEventListener('paste', onPaste);
  }, [handleFilesSelected]);

  const handleModeChange = (nextMode: ScrubMode) => {
    if (nextMode === mode) return;
    setMode(nextMode);
    settingsRef.current = {
      mode: nextMode,
      autoFixOrientation,
      stripIcc,
      outputFormat,
      outputQuality,
    };
    void applySettingsRescrub(nextMode, autoFixOrientation, stripIcc, outputFormat, outputQuality);
  };

  const handleToggleOrientation = () => {
    const next = !autoFixOrientation;
    setAutoFixOrientation(next);
    settingsRef.current = {
      mode,
      autoFixOrientation: next,
      stripIcc,
      outputFormat,
      outputQuality,
    };
    void applySettingsRescrub(mode, next, stripIcc, outputFormat, outputQuality);
  };

  const handleToggleStripIcc = () => {
    const next = !stripIcc;
    setStripIcc(next);
    settingsRef.current = {
      mode,
      autoFixOrientation,
      stripIcc: next,
      outputFormat,
      outputQuality,
    };
    void applySettingsRescrub(mode, autoFixOrientation, next, outputFormat, outputQuality);
  };

  const handleOutputFormatChange = (nextFormat: OutputFormatOption) => {
    if (nextFormat === outputFormat) return;
    setOutputFormat(nextFormat);
    settingsRef.current = {
      mode,
      autoFixOrientation,
      stripIcc,
      outputFormat: nextFormat,
      outputQuality,
    };
    void applySettingsRescrub(mode, autoFixOrientation, stripIcc, nextFormat, outputQuality);
  };

  const handleOutputQualityChange = (nextQuality: number) => {
    setOutputQuality(nextQuality);
    settingsRef.current = {
      mode,
      autoFixOrientation,
      stripIcc,
      outputFormat,
      outputQuality: nextQuality,
    };
    void applySettingsRescrub(mode, autoFixOrientation, stripIcc, outputFormat, nextQuality);
  };

  const handleToggleExpand = (id: string) => {
    setItems((prev) =>
      prev.map((item) => (item.id === id ? { ...item, expanded: !item.expanded } : item)),
    );
  };

  const handleToggleExpandAll = () => {
    setItems((prev) => {
      const allOpen = prev.length > 0 && prev.every((item) => item.expanded);
      return prev.map((item) => ({ ...item, expanded: !allOpen }));
    });
  };

  const handleRemoveItem = (id: string) => {
    const current = itemsRef.current;
    const target = current.find((item) => item.id === id);
    if (target) {
      URL.revokeObjectURL(target.thumbnailUrl);
    }
    const next = current.filter((item) => item.id !== id);
    setItems(next);
    if (activeId === id || (activeId && !next.some((item) => item.id === activeId))) {
      setActiveId(next[0]?.id ?? null);
    }
  };

  const handleClearQueue = () => {
    clearGenRef.current += 1;
    rescrubGenRef.current += 1;
    cancelBatchRef.current = true;
    setIsRescrubbing(false);
    for (const item of itemsRef.current) {
      URL.revokeObjectURL(item.thumbnailUrl);
    }
    setItems([]);
    setActiveId(null);
    setUnsupportedNotice(null);
  };

  const handleRescan = async (id: string) => {
    const target = itemsRef.current.find((item) => item.id === id);
    if (!target || !target.scrubbedBlob) return;
    const rescanned = await rescanQueuedItem(target);
    setItems((prev) =>
      prev.map((item) => {
        if (item.id !== id || item.scrubbedBlob !== target.scrubbedBlob) {
          return item;
        }
        return {
          ...item,
          scrubbedReport: rescanned.scrubbedReport,
          rescanCount: item.rescanCount + 1,
          lastRescannedAt: rescanned.lastRescannedAt,
        };
      }),
    );
  };

  const handleDownloadSingle = (item: QueuedFile) => {
    downloadSingleFile(item, randomizeFilenames);
  };

  const handleToggleRandomize = () => {
    setRandomizeFilenames((prev) => !prev);
  };

  const handleRandomizeAll = () => {
    setRandomizeFilenames(true);
    setItems((prev) => prev.map((item) => randomizeQueuedItemName(item)));
  };

  const handleRandomizeOne = (id: string) => {
    setRandomizeFilenames(true);
    setItems((prev) =>
      prev.map((item) => (item.id === id ? randomizeQueuedItemName(item) : item)),
    );
  };

  const handleDownloadZip = async () => {
    if (items.length === 0 || isDownloadingZip) return;
    setIsDownloadingZip(true);
    try {
      await downloadBatchZip(items, randomizeFilenames);
    } finally {
      setIsDownloadingZip(false);
    }
  };

  return (
    <div className="flex min-h-screen flex-col text-slate-100">
      <Navbar onOpenLegal={(tab) => setLegalTab(tab)} />

      <main className="flex-1">
        <HeroDropzone
          onFilesSelected={handleFilesSelected}
          isProcessing={isProcessing}
          batchProgress={batchProgress}
          onCancelBatch={handleCancelBatch}
          unsupportedNotice={unsupportedNotice}
        />

        <WorkspaceSplit
          items={items}
          activeId={activeId}
          mode={mode}
          randomizeFilenames={randomizeFilenames}
          autoFixOrientation={autoFixOrientation}
          stripIcc={stripIcc}
          outputFormat={outputFormat}
          outputQuality={outputQuality}
          isDownloadingZip={isDownloadingZip}
          isRescrubbing={isRescrubbing}
          onSelect={setActiveId}
          onToggleExpand={handleToggleExpand}
          onToggleExpandAll={handleToggleExpandAll}
          onClearQueue={handleClearQueue}
          onRescan={handleRescan}
          onDownloadSingle={handleDownloadSingle}
          onRemove={handleRemoveItem}
          onModeChange={handleModeChange}
          onToggleRandomize={handleToggleRandomize}
          onRandomizeAll={handleRandomizeAll}
          onRandomizeOne={handleRandomizeOne}
          onToggleOrientation={handleToggleOrientation}
          onToggleStripIcc={handleToggleStripIcc}
          onOutputFormatChange={handleOutputFormatChange}
          onOutputQualityChange={handleOutputQualityChange}
          onDownloadZip={handleDownloadZip}
        />

        <WhyStripSection />
        <FaqSection />
      </main>

      <Footer onOpenLegal={(tab) => setLegalTab(tab)} />

      <LegalModal
        activeTab={legalTab}
        onSwitchTab={(tab) => setLegalTab(tab)}
        onClose={() => setLegalTab(null)}
      />
    </div>
  );
}

export default App;
