import { useEffect, useState } from 'react';
import { ChevronDown, ChevronRight, Eye, EyeOff, ShieldCheck, ShieldX } from 'lucide-react';
import { formatBytes } from '../engine/fileProcessor';
import type { MetadataReport, QueuedFile } from '../types/exif';

interface DiffDrawerProps {
  item: QueuedFile;
}

interface DiffRow {
  label: string;
  kind: 'risky' | 'safe';
  before: string;
  beforeExposed: boolean;
  after: string;
  afterExposed: boolean;
  mono: boolean;
}

function formatDimensions(report: MetadataReport | null): string {
  const tech = report?.technical;
  if (!tech || tech.width === null || tech.height === null) {
    return 'Container-decoded';
  }
  return `${tech.width} × ${tech.height} px`;
}

function formatEncodingAndColor(report: MetadataReport | null): string {
  if (!report) return 'Unavailable';
  const tech = report.technical;
  const parts: string[] = [report.format.toUpperCase()];
  const colorParts: string[] = [];
  if (tech.bitDepth !== null) colorParts.push(`${tech.bitDepth}-bit`);
  if (tech.colorType) colorParts.push(tech.colorType);
  if (colorParts.length > 0) parts.push(colorParts.join(' '));
  if (tech.encoding) parts.push(tech.encoding);
  if (tech.hasAlpha) parts.push('Alpha');
  if (tech.isAnimated) parts.push('Animated');
  return parts.join(' • ');
}

function formatColorSpaceAndDpi(report: MetadataReport | null): string {
  const tech = report?.technical;
  if (!tech) return 'Standard';
  const parts: string[] = [];
  if (tech.colorSpace) parts.push(tech.colorSpace);
  if (tech.dpi) parts.push(tech.dpi);
  return parts.length > 0 ? parts.join(' • ') : 'Standard / Unspecified';
}

function shortHash(hex: string): string {
  if (!hex || hex.length < 24) return hex || 'Unavailable';
  return `${hex.slice(0, 12)}...${hex.slice(-8)}`;
}

export function DiffDrawer({ item }: DiffDrawerProps) {
  const [showRawTags, setShowRawTags] = useState(false);
  const [showVisualCompare, setShowVisualCompare] = useState(false);
  const [origPreviewUrl, setOrigPreviewUrl] = useState<string | null>(null);
  const orig = item.originalReport;
  const scrubbed = item.scrubbedReport;

  useEffect(() => {
    if (!showVisualCompare) {
      setOrigPreviewUrl(null);
      return;
    }
    const sourceBlob = item.decodedSourceBlob ?? item.originalFile;
    const url = URL.createObjectURL(sourceBlob);
    setOrigPreviewUrl(url);
    return () => {
      URL.revokeObjectURL(url);
    };
  }, [showVisualCompare, item.decodedSourceBlob, item.originalFile]);

  const cameraSummary = [orig.cameraMake, orig.cameraModel, orig.lensModel]
    .filter(Boolean)
    .join(' • ');
  const cameraAndSerial = [
    cameraSummary || (orig.hasMakerNote ? 'Vendor MakerNote Present' : null),
    orig.serialNumber ? `SN: ${orig.serialNumber}` : null,
  ]
    .filter(Boolean)
    .join(' | ');

  const scrubbedHasCamera = Boolean(
    scrubbed &&
      (scrubbed.cameraMake ||
        scrubbed.cameraModel ||
        scrubbed.lensModel ||
        scrubbed.serialNumber ||
        scrubbed.hasMakerNote),
  );

  const softwareAndAi = [
    orig.software,
    orig.aiTags.length > 0 ? orig.aiTags.join(', ') : null,
  ]
    .filter(Boolean)
    .join(' • ');

  const scrubbedHasSoftwareOrAi = Boolean(
    scrubbed && (scrubbed.software || scrubbed.aiTags.length > 0),
  );

  const sizeDelta = item.sizeDelta;
  const sizeDeltaLabel =
    item.status !== 'clean'
      ? 'Scrub failed'
      : sizeDelta > 0
        ? `-${formatBytes(sizeDelta)} saved`
        : sizeDelta < 0
          ? `+${formatBytes(Math.abs(sizeDelta))} (${orig.format === 'heic' ? 'HEIC→JPG' : 'canvas re-encode'})`
          : '0 B change';

  const riskyRows: DiffRow[] = [
    {
      label: 'GPS Coordinates',
      kind: 'risky',
      before: orig.gps ? orig.gps.formatted : 'None detected',
      beforeExposed: Boolean(orig.gps),
      after: scrubbed?.gps ? scrubbed.gps.formatted : 'STRIPPED (0 bytes)',
      afterExposed: Boolean(scrubbed?.gps),
      mono: true,
    },
    {
      label: 'Camera & Serial',
      kind: 'risky',
      before: cameraAndSerial || 'None detected',
      beforeExposed: Boolean(cameraAndSerial),
      after: scrubbedHasCamera ? 'Present' : 'STRIPPED (0 bytes)',
      afterExposed: scrubbedHasCamera,
      mono: Boolean(orig.serialNumber),
    },
    {
      label: 'Date & Time',
      kind: 'risky',
      before: orig.dateTime || 'None detected',
      beforeExposed: Boolean(orig.dateTime),
      after: scrubbed?.dateTime || 'STRIPPED (0 bytes)',
      afterExposed: Boolean(scrubbed?.dateTime),
      mono: true,
    },
    {
      label: 'Software / AI Tags',
      kind: 'risky',
      before: softwareAndAi || 'None detected',
      beforeExposed: Boolean(softwareAndAi),
      after: scrubbedHasSoftwareOrAi ? 'Present' : 'STRIPPED (0 bytes)',
      afterExposed: scrubbedHasSoftwareOrAi,
      mono: false,
    },
  ];

  const safeRows: DiffRow[] = [
    {
      label: 'Dimensions',
      kind: 'safe',
      before:
        orig.technical.width !== null
          ? formatDimensions(orig)
          : formatDimensions(scrubbed),
      beforeExposed: false,
      after: scrubbed ? formatDimensions(scrubbed) : 'Unavailable',
      afterExposed: false,
      mono: true,
    },
    {
      label: 'Format & Color',
      kind: 'safe',
      before: formatEncodingAndColor(orig),
      beforeExposed: false,
      after: scrubbed ? formatEncodingAndColor(scrubbed) : 'Unavailable',
      afterExposed: false,
      mono: false,
    },
    {
      label: 'Color Space & DPI',
      kind: 'safe',
      before: formatColorSpaceAndDpi(orig),
      beforeExposed: false,
      after: scrubbed ? formatColorSpaceAndDpi(scrubbed) : 'Unavailable',
      afterExposed: false,
      mono: false,
    },
    ...(orig.hasIccProfile
      ? [
          {
            label: 'ICC Color Profile',
            kind: 'safe' as const,
            before: 'Embedded ICC Profile',
            beforeExposed: false,
            after: scrubbed?.hasIccProfile
              ? 'Preserved (Lossless Color)'
              : 'STRIPPED (0 bytes)',
            afterExposed: false,
            mono: false,
          },
        ]
      : []),
    {
      label: 'File Size',
      kind: 'safe',
      before: formatBytes(orig.fileSize),
      beforeExposed: false,
      after: `${formatBytes(item.scrubbedSize)} (${sizeDeltaLabel})`,
      afterExposed: false,
      mono: true,
    },
    {
      label: 'SHA-256 Hash',
      kind: 'safe',
      before: shortHash(item.originalSha256),
      beforeExposed: false,
      after: `${shortHash(item.scrubbedSha256)} (${
        item.originalSha256 !== item.scrubbedSha256 ? 'Hash Changed' : 'Identical'
      })`,
      afterExposed: false,
      mono: true,
    },
  ];

  const allRows = [...riskyRows, ...safeRows];

  const beforeBadgeLabel =
    orig.totalTags > 0
      ? `${orig.totalTags} ${orig.totalTags === 1 ? 'Tag' : 'Tags'}`
      : orig.segmentsFound.length > 0
        ? `${orig.segmentsFound.length} ${orig.segmentsFound.length === 1 ? 'Segment' : 'Segments'}`
        : '0 Tags';

  const afterRemaining =
    (scrubbed?.totalTags ?? 0) + (scrubbed?.segmentsFound.length ?? 0);

  return (
    <div className="border-t border-[#1E293B] bg-[#090D16]/70 px-4 py-4 sm:px-5">
      <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
        {/* Column Headers */}
        <div className="flex items-center justify-between rounded-lg border border-red-500/20 bg-red-500/5 px-3 py-2">
          <div className="flex items-center gap-2">
            <ShieldX className="h-4 w-4 text-[#EF4444]" />
            <span className="text-xs font-semibold tracking-wider text-slate-200 uppercase">
              ORIGINAL (BEFORE)
            </span>
          </div>
          <span className="rounded-md bg-red-500/15 px-2 py-0.5 font-mono text-xs font-semibold text-red-300">
            {beforeBadgeLabel}
          </span>
        </div>

        <div className="flex items-center justify-between rounded-lg border border-emerald-500/25 bg-emerald-500/10 px-3 py-2">
          <div className="flex flex-wrap items-center gap-2">
            <ShieldCheck className="h-4 w-4 text-[#10B981]" />
            <span className="text-xs font-semibold tracking-wider text-emerald-200 uppercase">
              SCRUBBED (AFTER)
            </span>
            {item.reencodedForOrientation && (
              <span className="rounded bg-slate-800/90 px-1.5 py-0.5 font-mono text-[10px] text-slate-300">
                Orientation Baked
              </span>
            )}
          </div>
          <span className="rounded-md bg-emerald-500/20 px-2 py-0.5 font-mono text-xs font-semibold text-emerald-300">
            {scrubbed ? `${afterRemaining} Tags` : '0 Tags'}
          </span>
        </div>
      </div>

      {/* Comparison Rows: Risky (red-tinted front) + Safe (normal white) */}
      <div className="mt-3 divide-y divide-slate-800/80 overflow-hidden rounded-xl border border-slate-800/90 bg-slate-950/50">
        {allRows.map((row) => {
          const isRisky = row.kind === 'risky';
          return (
            <div
              key={row.label}
              className={`grid grid-cols-1 gap-2 border-l-2 px-3.5 py-2.5 text-xs md:grid-cols-[160px_1fr_1fr] md:items-center md:gap-4 ${
                isRisky
                  ? 'border-l-red-500/70 bg-red-500/[0.03]'
                  : 'border-l-slate-700/60'
              }`}
            >
              <div
                className={`flex items-center gap-2 font-medium ${
                  isRisky ? 'text-red-300' : 'text-slate-100'
                }`}
              >
                {isRisky && (
                  <span className="inline-block h-1.5 w-1.5 shrink-0 rounded-full bg-[#EF4444]" />
                )}
                <span>{row.label}</span>
              </div>

              <div
                className={`break-words ${row.mono ? 'font-mono' : ''} ${
                  isRisky
                    ? row.beforeExposed
                      ? 'text-red-300'
                      : 'text-slate-400'
                    : 'text-slate-200'
                }`}
              >
                {row.before}
              </div>

              <div
                className={`break-words ${row.mono || isRisky ? 'font-mono' : ''} ${
                  isRisky
                    ? row.afterExposed
                      ? 'text-amber-300'
                      : 'text-[#10B981]'
                    : row.label === 'File Size' && sizeDelta > 0
                      ? 'text-emerald-300'
                      : 'text-slate-200'
                }`}
              >
                {row.after}
              </div>
            </div>
          );
        })}
      </div>

      {/* Visual Compare + Raw Tag Breakdown */}
      <div className="mt-3 flex flex-wrap items-center gap-4">
        <button
          type="button"
          onClick={() => setShowVisualCompare((prev) => !prev)}
          className="inline-flex cursor-pointer items-center gap-1.5 text-xs font-medium text-slate-300 transition hover:text-emerald-300"
        >
          {showVisualCompare ? (
            <EyeOff className="h-3.5 w-3.5 text-emerald-400" />
          ) : (
            <Eye className="h-3.5 w-3.5 text-emerald-400" />
          )}
          <span>{showVisualCompare ? 'Hide Visual Compare' : 'Compare Visual (Before vs. After)'}</span>
        </button>

        {(orig.segmentsFound.length > 0 || orig.tags.length > 0) && (
          <button
            type="button"
            onClick={() => setShowRawTags((prev) => !prev)}
            className="inline-flex cursor-pointer items-center gap-1.5 text-xs font-medium text-slate-400 transition hover:text-slate-200"
          >
            {showRawTags ? (
              <ChevronDown className="h-3.5 w-3.5" />
            ) : (
              <ChevronRight className="h-3.5 w-3.5" />
            )}
            <span>
              Inspect {orig.tags.length} extracted tag{orig.tags.length === 1 ? '' : 's'} &amp;{' '}
              {orig.segmentsFound.length} stripped segment
              {orig.segmentsFound.length === 1 ? '' : 's'}
            </span>
          </button>
        )}
      </div>

      {showVisualCompare && (
        <div className="mt-3 grid grid-cols-1 gap-3 rounded-xl border border-slate-800/80 bg-slate-950/70 p-3 sm:grid-cols-2">
          <div className="space-y-1.5">
            <div className="flex items-center justify-between text-[11px] font-medium text-slate-400">
              <span>ORIGINAL (BEFORE)</span>
              <span className="font-mono text-slate-500">{formatBytes(orig.fileSize)}</span>
            </div>
            <div className="flex h-44 items-center justify-center overflow-hidden rounded-lg border border-slate-800 bg-[#090D16] p-2">
              {origPreviewUrl ? (
                <img
                  src={origPreviewUrl}
                  alt={`Original preview of ${item.originalName}`}
                  className="pointer-events-none max-h-full max-w-full select-none object-contain"
                />
              ) : (
                <span className="text-xs text-slate-500">Preview unavailable</span>
              )}
            </div>
          </div>

          <div className="space-y-1.5">
            <div className="flex items-center justify-between text-[11px] font-medium text-emerald-300">
              <span>SCRUBBED (AFTER)</span>
              <span className="font-mono text-emerald-400">{formatBytes(item.scrubbedSize)}</span>
            </div>
            <div className="flex h-44 items-center justify-center overflow-hidden rounded-lg border border-emerald-500/25 bg-[#090D16] p-2">
              <img
                src={item.thumbnailUrl}
                alt={`Scrubbed preview of ${item.originalName}`}
                className="max-h-full max-w-full object-contain"
              />
            </div>
          </div>
        </div>
      )}

      {(orig.segmentsFound.length > 0 || orig.tags.length > 0) && showRawTags && (
        <div className="mt-2.5 space-y-2 rounded-xl border border-slate-800/80 bg-slate-950/70 p-3">
          {orig.segmentsFound.length > 0 && (
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="mr-1 text-[11px] font-medium text-slate-400">
                Stripped Containers:
              </span>
              {orig.segmentsFound.map((seg) => (
                <span
                  key={seg}
                  className="rounded border border-slate-700 bg-slate-900 px-2 py-0.5 font-mono text-[11px] text-slate-300"
                >
                  {seg}
                </span>
              ))}
              {item.autoOriented && (
                <span className="rounded border border-emerald-500/30 bg-emerald-500/10 px-2 py-0.5 font-mono text-[11px] text-emerald-300">
                  Orientation {orig.orientation} → 1 Baked
                </span>
              )}
            </div>
          )}

          {orig.tags.length > 0 && (
            <div className="max-h-44 space-y-1 overflow-y-auto pr-1">
              {orig.tags.map((tag, idx) => (
                <div
                  key={`${tag.source}-${tag.name}-${idx}`}
                  className="flex flex-wrap items-baseline justify-between gap-2 rounded border border-slate-800/60 bg-slate-900/50 px-2.5 py-1 text-[11px]"
                >
                  <div className="flex items-center gap-2">
                    <span className="rounded bg-slate-800 px-1.5 py-0.5 font-mono text-[10px] text-slate-400">
                      {tag.source}
                    </span>
                    <span className="font-medium text-slate-200">{tag.name}</span>
                  </div>
                  <span className="break-all font-mono text-slate-400">{tag.value}</span>
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
