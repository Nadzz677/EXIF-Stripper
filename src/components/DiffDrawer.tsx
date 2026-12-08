import { useState } from 'react';
import { ChevronDown, ChevronRight, ShieldCheck, ShieldX } from 'lucide-react';
import { formatBytes } from '../engine/fileProcessor';
import type { QueuedFile } from '../types/exif';

interface DiffDrawerProps {
  item: QueuedFile;
}

export function DiffDrawer({ item }: DiffDrawerProps) {
  const [showRawTags, setShowRawTags] = useState(false);
  const orig = item.originalReport;
  const scrubbed = item.scrubbedReport;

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

  const rows = [
    {
      label: 'GPS Coordinates',
      before: orig.gps ? orig.gps.formatted : 'None detected',
      beforeExposed: Boolean(orig.gps),
      after: scrubbed?.gps ? scrubbed.gps.formatted : 'STRIPPED (0 bytes)',
      afterExposed: Boolean(scrubbed?.gps),
      mono: true,
    },
    {
      label: 'Camera & Serial',
      before: cameraAndSerial || 'None detected',
      beforeExposed: Boolean(cameraAndSerial),
      after: scrubbedHasCamera ? 'Present' : 'STRIPPED (0 bytes)',
      afterExposed: scrubbedHasCamera,
      mono: Boolean(orig.serialNumber),
    },
    {
      label: 'Date & Time',
      before: orig.dateTime || 'None detected',
      beforeExposed: Boolean(orig.dateTime),
      after: scrubbed?.dateTime || 'STRIPPED (0 bytes)',
      afterExposed: Boolean(scrubbed?.dateTime),
      mono: true,
    },
    {
      label: 'Software / AI Tags',
      before: softwareAndAi || 'None detected',
      beforeExposed: Boolean(softwareAndAi),
      after: scrubbedHasSoftwareOrAi ? 'Present' : 'STRIPPED (0 bytes)',
      afterExposed: scrubbedHasSoftwareOrAi,
      mono: false,
    },
    ...(orig.hasIccProfile
      ? [
          {
            label: 'ICC Color Profile',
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
      before: formatBytes(orig.fileSize),
      beforeExposed: false,
      after: `${formatBytes(item.scrubbedSize)} (${sizeDeltaLabel})`,
      afterExposed: false,
      mono: true,
    },
  ];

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
          <div className="flex items-center gap-2">
            <ShieldCheck className="h-4 w-4 text-[#10B981]" />
            <span className="text-xs font-semibold tracking-wider text-emerald-200 uppercase">
              SCRUBBED (AFTER)
            </span>
          </div>
          <span className="rounded-md bg-emerald-500/20 px-2 py-0.5 font-mono text-xs font-semibold text-emerald-300">
            {scrubbed ? `${afterRemaining} Tags` : '0 Tags'}
          </span>
        </div>
      </div>

      {/* Comparison Rows */}
      <div className="mt-3 divide-y divide-slate-800/80 overflow-hidden rounded-xl border border-slate-800/90 bg-slate-950/50">
        {rows.map((row) => (
          <div
            key={row.label}
            className="grid grid-cols-1 gap-2 px-3.5 py-2.5 text-xs md:grid-cols-[150px_1fr_1fr] md:items-center md:gap-4"
          >
            <div className="font-medium text-slate-400">{row.label}</div>

            <div
              className={`break-words ${row.mono ? 'font-mono' : ''} ${
                row.beforeExposed ? 'text-red-300' : 'text-slate-400'
              }`}
            >
              {row.before}
            </div>

            <div
              className={`break-words font-mono ${
                row.afterExposed
                  ? 'text-amber-300'
                  : row.label === 'File Size' && sizeDelta <= 0
                    ? 'text-slate-300'
                    : row.label === 'File Size'
                      ? 'text-emerald-300'
                      : 'text-[#10B981]'
              }`}
            >
              {row.after}
            </div>
          </div>
        ))}
      </div>

      {/* Removed Segments + Raw Tag Breakdown */}
      {(orig.segmentsFound.length > 0 || orig.tags.length > 0) && (
        <div className="mt-3">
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

          {showRawTags && (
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
      )}
    </div>
  );
}
