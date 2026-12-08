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
  processNewFile,
  rescanQueuedItem,
  rescrubQueuedItem,
} from './engine/fileProcessor';
import type { QueuedFile, ScrubMode } from './types/exif';

export function App() {
  const [items, setItems] = useState<QueuedFile[]>([]);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [mode, setMode] = useState<ScrubMode>('lossless');
  const [randomizeFilenames, setRandomizeFilenames] = useState(false);
  const [autoFixOrientation, setAutoFixOrientation] = useState(true);
  const [isProcessing, setIsProcessing] = useState(false);
  const [isRescrubbing, setIsRescrubbing] = useState(false);
  const [isDownloadingZip, setIsDownloadingZip] = useState(false);
  const [unsupportedNotice, setUnsupportedNotice] = useState<string | null>(null);
  const [legalTab, setLegalTab] = useState<'privacy' | 'terms' | null>(null);

  const itemsRef = useRef<QueuedFile[]>([]);
  itemsRef.current = items;

  useEffect(() => {
    return () => {
      for (const item of itemsRef.current) {
        URL.revokeObjectURL(item.thumbnailUrl);
      }
    };
  }, []);

  const handleFilesSelected = useCallback(
    async (files: File[]) => {
      const supported = files.filter(isSupportedImageFile);
      const rejectedCount = files.length - supported.length;

      if (rejectedCount > 0) {
        setUnsupportedNotice(
          `Skipped ${rejectedCount} unsupported file${rejectedCount === 1 ? '' : 's'}. Supported: JPG, PNG, WEBP, HEIC.`,
        );
      } else {
        setUnsupportedNotice(null);
      }

      if (supported.length === 0) return;

      setIsProcessing(true);
      try {
        const processed: QueuedFile[] = [];
        const errors: string[] = [];

        for (const file of supported) {
          try {
            const item = await processNewFile(file, mode, autoFixOrientation);
            processed.push(item);
          } catch (err) {
            const msg = err instanceof Error ? err.message : `Failed to process ${file.name}`;
            errors.push(msg);
          }
        }

        if (errors.length > 0) {
          setUnsupportedNotice(errors[0]);
        }

        if (processed.length > 0) {
          setItems((prev) => [...prev, ...processed]);
          setActiveId((prev) => prev ?? processed[0].id);
        }
      } finally {
        setIsProcessing(false);
      }
    },
    [mode, autoFixOrientation],
  );

  const applySettingsRescrub = useCallback(
    async (nextMode: ScrubMode, nextOrientation: boolean) => {
      const current = itemsRef.current;
      if (current.length === 0) return;

      setIsRescrubbing(true);
      try {
        const updated = await Promise.all(
          current.map((item) => rescrubQueuedItem(item, nextMode, nextOrientation)),
        );
        setItems(updated);
      } finally {
        setIsRescrubbing(false);
      }
    },
    [],
  );

  const handleModeChange = (nextMode: ScrubMode) => {
    if (nextMode === mode) return;
    setMode(nextMode);
    void applySettingsRescrub(nextMode, autoFixOrientation);
  };

  const handleToggleOrientation = () => {
    const next = !autoFixOrientation;
    setAutoFixOrientation(next);
    void applySettingsRescrub(mode, next);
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
    setItems((prev) => {
      const target = prev.find((item) => item.id === id);
      if (target) {
        URL.revokeObjectURL(target.thumbnailUrl);
      }
      const next = prev.filter((item) => item.id !== id);
      if (activeId === id) {
        setActiveId(next[0]?.id ?? null);
      }
      return next;
    });
  };

  const handleClearQueue = () => {
    for (const item of items) {
      URL.revokeObjectURL(item.thumbnailUrl);
    }
    setItems([]);
    setActiveId(null);
  };

  const handleRescan = async (id: string) => {
    const target = itemsRef.current.find((item) => item.id === id);
    if (!target) return;
    const rescanned = await rescanQueuedItem(target);
    setItems((prev) => prev.map((item) => (item.id === id ? rescanned : item)));
  };

  const handleDownloadSingle = (item: QueuedFile) => {
    downloadSingleFile(item, randomizeFilenames);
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
          unsupportedNotice={unsupportedNotice}
        />

        <WorkspaceSplit
          items={items}
          activeId={activeId}
          mode={mode}
          randomizeFilenames={randomizeFilenames}
          autoFixOrientation={autoFixOrientation}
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
          onToggleRandomize={() => setRandomizeFilenames((prev) => !prev)}
          onToggleOrientation={handleToggleOrientation}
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
