import type { QueuedFile, ScrubMode } from '../types/exif';
import { ControlPanel } from './ControlPanel';
import { FileQueue } from './FileQueue';

interface WorkspaceSplitProps {
  items: QueuedFile[];
  activeId: string | null;
  mode: ScrubMode;
  randomizeFilenames: boolean;
  autoFixOrientation: boolean;
  stripIcc: boolean;
  isDownloadingZip: boolean;
  isRescrubbing: boolean;
  onSelect: (id: string) => void;
  onToggleExpand: (id: string) => void;
  onToggleExpandAll: () => void;
  onClearQueue: () => void;
  onRescan: (id: string) => Promise<void>;
  onDownloadSingle: (item: QueuedFile) => void;
  onRemove: (id: string) => void;
  onModeChange: (mode: ScrubMode) => void;
  onToggleRandomize: () => void;
  onRandomizeAll: () => void;
  onRandomizeOne: (id: string) => void;
  onToggleOrientation: () => void;
  onToggleStripIcc: () => void;
  onDownloadZip: () => Promise<void>;
}

export function WorkspaceSplit({
  items,
  activeId,
  mode,
  randomizeFilenames,
  autoFixOrientation,
  stripIcc,
  isDownloadingZip,
  isRescrubbing,
  onSelect,
  onToggleExpand,
  onToggleExpandAll,
  onClearQueue,
  onRescan,
  onDownloadSingle,
  onRemove,
  onModeChange,
  onToggleRandomize,
  onRandomizeAll,
  onRandomizeOne,
  onToggleOrientation,
  onToggleStripIcc,
  onDownloadZip,
}: WorkspaceSplitProps) {
  const activeItem =
    items.find((i) => i.id === activeId) ?? items[0] ?? null;

  return (
    <section className="mx-auto max-w-7xl px-4 pb-16 sm:px-6 lg:px-8">
      <div className="grid grid-cols-1 items-start gap-6 lg:grid-cols-[minmax(0,65%)_minmax(0,35%)]">
        <FileQueue
          items={items}
          activeId={activeItem?.id ?? null}
          randomizeFilenames={randomizeFilenames}
          onSelect={onSelect}
          onToggleExpand={onToggleExpand}
          onToggleExpandAll={onToggleExpandAll}
          onClearQueue={onClearQueue}
          onRescan={onRescan}
          onDownloadSingle={onDownloadSingle}
          onRandomizeOne={onRandomizeOne}
          onRemove={onRemove}
        />

        <ControlPanel
          mode={mode}
          onModeChange={onModeChange}
          randomizeFilenames={randomizeFilenames}
          onToggleRandomize={onToggleRandomize}
          onRandomizeAll={onRandomizeAll}
          autoFixOrientation={autoFixOrientation}
          stripIcc={stripIcc}
          onToggleOrientation={onToggleOrientation}
          onToggleStripIcc={onToggleStripIcc}
          items={items}
          activeItem={activeItem}
          onSelectItem={onSelect}
          onDownloadZip={onDownloadZip}
          isDownloadingZip={isDownloadingZip}
          isRescrubbing={isRescrubbing}
        />
      </div>
    </section>
  );
}
