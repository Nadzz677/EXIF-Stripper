import { useState } from 'react';
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Copy,
  Download,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  Shuffle,
  Trash2,
} from 'lucide-react';
import {
  copyCleanImageToClipboard,
  formatBytes,
  getOutputFilename,
} from '../engine/fileProcessor';
import type { QueuedFile } from '../types/exif';
import { DiffDrawer } from './DiffDrawer';

interface FileCardProps {
  item: QueuedFile;
  isActive: boolean;
  randomizeFilenames: boolean;
  onSelect: (id: string) => void;
  onToggleExpand: (id: string) => void;
  onRescan: (id: string) => Promise<void>;
  onDownload: (item: QueuedFile) => void;
  onRandomizeOne: (id: string) => void;
  onRemove: (id: string) => void;
}

export function FileCard({
  item,
  isActive,
  randomizeFilenames,
  onSelect,
  onToggleExpand,
  onRescan,
  onDownload,
  onRandomizeOne,
  onRemove,
}: FileCardProps) {
  const [rescanning, setRescanning] = useState(false);
  const [copyState, setCopyState] = useState<'idle' | 'copied' | 'error'>('idle');

  const origRisk = item.originalReport.riskLevel;
  const scrubbedTags = item.scrubbedReport?.totalTags ?? 0;
  const scrubbedSegments = item.scrubbedReport?.segmentsFound.length ?? 0;
  const isClean =
    item.status === 'clean' &&
    item.scrubbedReport !== null &&
    scrubbedTags === 0 &&
    scrubbedSegments === 0;
  const outputFilename = getOutputFilename(item, randomizeFilenames);

  const inputExt = item.originalReport.format === 'jpeg' ? 'jpg' : item.originalReport.format;
  const formatConverted = item.outputExt !== inputExt;
  const showOutputPreview = randomizeFilenames || formatConverted;

  const originalRiskLabel =
    origRisk === 'clean' ? 'No Privacy Risks (0 Tags)' : item.originalReport.riskLabel;

  const handleRescan = async (e: React.MouseEvent) => {
    e.stopPropagation();
    if (rescanning || item.status !== 'clean') return;
    setRescanning(true);
    try {
      await onRescan(item.id);
    } finally {
      setTimeout(() => setRescanning(false), 320);
    }
  };

  const handleCopyImage = async (e: React.MouseEvent) => {
    e.stopPropagation();
    if (item.status !== 'clean' || !item.scrubbedBlob) return;
    try {
      await copyCleanImageToClipboard(item);
      setCopyState('copied');
      setTimeout(() => setCopyState('idle'), 1500);
    } catch {
      setCopyState('error');
      setTimeout(() => setCopyState('idle'), 1800);
    }
  };

  const riskBadgeClass =
    origRisk === 'high'
      ? 'border-red-500/35 bg-red-500/15 text-red-300'
      : origRisk === 'medium'
        ? 'border-amber-500/35 bg-amber-500/15 text-amber-300'
        : origRisk === 'low'
          ? 'border-sky-500/35 bg-sky-500/15 text-sky-300'
          : 'border-slate-700 bg-slate-800/70 text-slate-300';

  return (
    <article
      tabIndex={0}
      onClick={() => onSelect(item.id)}
      onKeyDown={(e) => {
        if (e.target === e.currentTarget && (e.key === 'Enter' || e.key === ' ')) {
          e.preventDefault();
          onSelect(item.id);
        }
      }}
      className={`glass-panel overflow-hidden rounded-2xl transition-all focus:outline-none ${
        isActive
          ? 'border-emerald-500/50 ring-1 ring-emerald-500/30'
          : 'hover:border-slate-700 focus-visible:border-emerald-500/50'
      }`}
    >
      <div className="flex flex-col gap-4 p-4 sm:flex-row sm:items-center sm:justify-between">
        {/* Left: Thumbnail + File Metadata */}
        <div className="flex min-w-0 items-center gap-3.5">
          <div className="relative h-14 w-14 shrink-0 overflow-hidden rounded-xl border border-slate-700/80 bg-slate-900">
            <img
              src={item.thumbnailUrl}
              alt={item.originalName}
              className="h-full w-full object-cover"
            />
            <span className="absolute right-1 bottom-1 rounded bg-slate-950/85 px-1 py-0.5 font-mono text-[9px] font-semibold text-slate-300 uppercase">
              {formatConverted
                ? `${item.originalReport.format}→${item.outputExt}`
                : item.originalReport.format}
            </span>
          </div>

          <div className="min-w-0 space-y-1.5">
            <div className="flex flex-wrap items-center gap-2">
              <h3 className="truncate text-sm font-semibold text-slate-100" title={item.originalName}>
                {item.originalName}
              </h3>
              <span className="font-mono text-xs text-slate-400">
                {formatBytes(item.originalReport.fileSize)}
              </span>
              {item.status === 'clean' &&
                item.scrubbedSize > 0 &&
                item.scrubbedSize !== item.originalReport.fileSize && (
                  <span
                    className={`font-mono text-xs ${
                      item.sizeDelta > 0 ? 'text-emerald-400' : 'text-slate-300'
                    }`}
                  >
                    → {formatBytes(item.scrubbedSize)}
                  </span>
                )}
            </div>

            {showOutputPreview && (
              <div className="flex items-center gap-1.5 font-mono text-[11px] text-slate-400">
                <span>
                  Output: <span className="text-emerald-300">{outputFilename}</span>
                </span>
                {randomizeFilenames && (
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      onRandomizeOne(item.id);
                    }}
                    title="Generate a new random filename"
                    aria-label={`Re-randomize filename for ${item.originalName}`}
                    className="inline-flex cursor-pointer items-center rounded border border-slate-700/80 bg-slate-900/80 p-0.5 text-slate-300 transition hover:border-emerald-500/40 hover:text-emerald-300"
                  >
                    <Shuffle className="h-3 w-3" />
                  </button>
                )}
              </div>
            )}

            <div className="flex flex-wrap items-center gap-2">
              <span
                className={`inline-flex items-center gap-1 rounded-md border px-2 py-0.5 text-[11px] font-medium ${riskBadgeClass}`}
              >
                {origRisk === 'high' ? (
                  <ShieldAlert className="h-3 w-3 text-[#EF4444]" />
                ) : origRisk === 'medium' ? (
                  <AlertTriangle className="h-3 w-3 text-[#F59E0B]" />
                ) : (
                  <CheckCircle2 className="h-3 w-3" />
                )}
                <span>{originalRiskLabel}</span>
              </span>

              {item.status === 'error' ? (
                <span className="inline-flex items-center gap-1 rounded-md border border-red-500/35 bg-red-500/15 px-2 py-0.5 text-[11px] font-medium text-red-300">
                  {item.error || 'Scrubbing failed'}
                </span>
              ) : isClean ? (
                <span className="inline-flex items-center gap-1 rounded-md border border-emerald-500/35 bg-emerald-500/15 px-2 py-0.5 text-[11px] font-semibold text-[#10B981]">
                  <ShieldCheck className="h-3 w-3" />
                  <span>
                    Verified Clean (0 Tags)
                    {item.rescanCount > 0 ? ` • Re-Scanned ×${item.rescanCount}` : ''}
                  </span>
                </span>
              ) : (
                <span className="inline-flex items-center gap-1 rounded-md border border-amber-500/35 bg-amber-500/15 px-2 py-0.5 text-[11px] font-medium text-amber-300">
                  {scrubbedTags + scrubbedSegments} Remaining
                </span>
              )}

              {item.reencodedForOrientation && (
                <span
                  title="Pixels were re-rendered via Canvas to bake EXIF orientation upright"
                  className="inline-flex items-center gap-1 rounded-md border border-slate-700 bg-slate-800/80 px-2 py-0.5 text-[11px] font-medium text-slate-300"
                >
                  Canvas Re-encoded (Orientation {item.originalReport.orientation} → 1)
                </span>
              )}
            </div>
          </div>
        </div>

        {/* Right: Card Action Controls */}
        <div
          className="flex flex-wrap items-center gap-2 sm:shrink-0"
          onClick={(e) => e.stopPropagation()}
        >
          <button
            type="button"
            disabled={item.status !== 'clean' || !item.scrubbedBlob}
            onClick={handleRescan}
            title="Re-run WASM parser on scrubbed output blob to verify 0 tags remain"
            className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-800/80 px-2.5 py-1.5 text-xs font-medium text-slate-200 transition hover:border-emerald-500/50 hover:text-emerald-300 disabled:cursor-not-allowed disabled:opacity-40"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${rescanning ? 'animate-spin text-[#10B981]' : ''}`} />
            <span>Re-Scan</span>
          </button>

          <button
            type="button"
            onClick={() => onToggleExpand(item.id)}
            aria-expanded={item.expanded}
            className="inline-flex cursor-pointer items-center gap-1 rounded-lg border border-slate-700 bg-slate-800/80 px-2.5 py-1.5 text-xs font-medium text-slate-200 transition hover:border-slate-500"
          >
            <span>{item.expanded ? 'Hide Diff' : 'Diff'}</span>
            {item.expanded ? (
              <ChevronUp className="h-3.5 w-3.5" />
            ) : (
              <ChevronDown className="h-3.5 w-3.5" />
            )}
          </button>

          <button
            type="button"
            disabled={item.status !== 'clean' || !item.scrubbedBlob}
            onClick={handleCopyImage}
            title="Copy clean image to clipboard"
            className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-800/80 px-2.5 py-1.5 text-xs font-medium text-slate-200 transition hover:border-emerald-500/50 hover:text-emerald-300 disabled:cursor-not-allowed disabled:opacity-40"
          >
            {copyState === 'copied' ? (
              <Check className="h-3.5 w-3.5 text-[#10B981]" />
            ) : (
              <Copy className="h-3.5 w-3.5" />
            )}
            <span>{copyState === 'copied' ? 'Copied!' : copyState === 'error' ? 'Failed' : 'Copy'}</span>
          </button>

          <button
            type="button"
            disabled={item.status !== 'clean' || !item.scrubbedBlob}
            onClick={() => onDownload(item)}
            title={`Download ${outputFilename}`}
            className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg bg-[#10B981] px-3 py-1.5 text-xs font-semibold text-slate-950 transition hover:bg-emerald-400 disabled:cursor-not-allowed disabled:opacity-40"
          >
            <Download className="h-3.5 w-3.5" />
            <span>Download</span>
          </button>

          <button
            type="button"
            onClick={() => onRemove(item.id)}
            aria-label={`Remove ${item.originalName}`}
            className="inline-flex cursor-pointer items-center justify-center rounded-lg border border-slate-800 bg-slate-900/70 p-1.5 text-slate-400 transition hover:border-red-500/40 hover:text-red-400"
          >
            <Trash2 className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>

      {item.expanded && <DiffDrawer item={item} />}
    </article>
  );
}
