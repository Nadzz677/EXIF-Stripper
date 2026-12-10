import { ChevronsDownUp, ChevronsUpDown, ShieldCheck, Trash2 } from 'lucide-react';
import { formatBytes } from '../engine/fileProcessor';
import type { QueuedFile } from '../types/exif';
import { FileCard } from './FileCard';

interface FileQueueProps {
  items: QueuedFile[];
  activeId: string | null;
  randomizeFilenames: boolean;
  onSelect: (id: string) => void;
  onToggleExpand: (id: string) => void;
  onToggleExpandAll: () => void;
  onClearQueue: () => void;
  onRescan: (id: string) => Promise<void>;
  onDownloadSingle: (item: QueuedFile) => void;
  onRandomizeOne: (id: string) => void;
  onRemove: (id: string) => void;
}

export function FileQueue({
  items,
  activeId,
  randomizeFilenames,
  onSelect,
  onToggleExpand,
  onToggleExpandAll,
  onClearQueue,
  onRescan,
  onDownloadSingle,
  onRandomizeOne,
  onRemove,
}: FileQueueProps) {
  const allExpanded = items.length > 0 && items.every((item) => item.expanded);
  const totalMetadataBytes = items.reduce(
    (acc, item) => acc + item.originalReport.metadataBytes,
    0,
  );
  const totalSavedBytes = items.reduce((acc, item) => acc + item.bytesSaved, 0);

  return (
    <div className="space-y-4">
      {/* Queue Header */}
      <div className="glass-panel flex flex-wrap items-center justify-between gap-3 rounded-2xl px-4 py-3.5 sm:px-5">
        <div className="flex flex-wrap items-center gap-2.5">
          <h2 className="text-sm font-semibold tracking-wide text-slate-100 uppercase">
            Batch File Queue &amp; Privacy X-Ray
          </h2>
          <span className="rounded-full border border-emerald-500/30 bg-emerald-500/10 px-2.5 py-0.5 font-mono text-xs font-semibold text-emerald-300">
            {items.length} {items.length === 1 ? 'File' : 'Files'}
          </span>
          {totalMetadataBytes > 0 ? (
            <span className="font-mono text-xs text-slate-400">
              {formatBytes(totalMetadataBytes)} metadata stripped
            </span>
          ) : (
            totalSavedBytes > 0 && (
              <span className="font-mono text-xs text-slate-400">
                {formatBytes(totalSavedBytes)} saved
              </span>
            )
          )}
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            disabled={items.length === 0}
            onClick={onToggleExpandAll}
            className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-800/80 px-3 py-1.5 text-xs font-medium text-slate-200 transition hover:border-slate-500 disabled:cursor-not-allowed disabled:opacity-40"
          >
            {allExpanded ? (
              <>
                <ChevronsDownUp className="h-3.5 w-3.5" />
                <span>Collapse All</span>
              </>
            ) : (
              <>
                <ChevronsUpDown className="h-3.5 w-3.5" />
                <span>Expand All</span>
              </>
            )}
          </button>

          <button
            type="button"
            disabled={items.length === 0}
            onClick={onClearQueue}
            className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-800/80 px-3 py-1.5 text-xs font-medium text-slate-300 transition hover:border-red-500/40 hover:text-red-300 disabled:cursor-not-allowed disabled:opacity-40"
          >
            <Trash2 className="h-3.5 w-3.5" />
            <span>Clear Queue</span>
          </button>
        </div>
      </div>

      {/* Empty State or Queue Cards */}
      {items.length === 0 ? (
        <div className="glass-panel-subtle flex flex-col items-center justify-center rounded-2xl border-dashed px-6 py-16 text-center">
          <div className="mb-3 flex h-12 w-12 items-center justify-center rounded-2xl border border-slate-800 bg-slate-900/90 text-[#10B981]">
            <ShieldCheck className="h-6 w-6" />
          </div>
          <p className="text-base font-semibold text-slate-200">
            No photos in queue yet
          </p>
          <p className="mt-1.5 max-w-md text-sm text-slate-400">
            Drop JPG, PNG, WebP, or HEIC images above to run an instant Privacy X-Ray and strip
            GPS coordinates, device serial numbers, and AI provenance markers.
          </p>
        </div>
      ) : (
        <div className="space-y-3">
          {items.map((item) => (
            <FileCard
              key={item.id}
              item={item}
              isActive={item.id === activeId}
              randomizeFilenames={randomizeFilenames}
              onSelect={onSelect}
              onToggleExpand={onToggleExpand}
              onRescan={onRescan}
              onDownload={onDownloadSingle}
              onRandomizeOne={onRandomizeOne}
              onRemove={onRemove}
            />
          ))}
        </div>
      )}
    </div>
  );
}
