import { useState } from 'react';
import { Archive, Cpu, Layers, Loader2, Shuffle } from 'lucide-react';
import type { OutputFormatOption, QueuedFile, ScrubMode } from '../types/exif';
import { ExposedGpsRadar } from './ExposedGpsRadar';

interface ControlPanelProps {
  mode: ScrubMode;
  onModeChange: (mode: ScrubMode) => void;
  randomizeFilenames: boolean;
  onToggleRandomize: () => void;
  onRandomizeAll: () => void;
  autoFixOrientation: boolean;
  stripIcc: boolean;
  outputFormat: OutputFormatOption;
  outputQuality: number;
  onToggleOrientation: () => void;
  onToggleStripIcc: () => void;
  onOutputFormatChange: (format: OutputFormatOption) => void;
  onOutputQualityChange: (quality: number) => void;
  items: QueuedFile[];
  activeItem: QueuedFile | null;
  onSelectItem: (id: string) => void;
  onDownloadZip: () => Promise<void>;
  isDownloadingZip: boolean;
  isRescrubbing: boolean;
}

export function ControlPanel({
  mode,
  onModeChange,
  randomizeFilenames,
  onToggleRandomize,
  onRandomizeAll,
  autoFixOrientation,
  stripIcc,
  outputFormat,
  outputQuality,
  onToggleOrientation,
  onToggleStripIcc,
  onOutputFormatChange,
  onOutputQualityChange,
  items,
  activeItem,
  onSelectItem,
  onDownloadZip,
  isDownloadingZip,
  isRescrubbing,
}: ControlPanelProps) {
  const [justRandomized, setJustRandomized] = useState(false);
  const cleanCount = items.filter((i) => i.status === 'clean' && i.scrubbedBlob).length;

  const handleRandomizeClick = () => {
    onRandomizeAll();
    setJustRandomized(true);
    setTimeout(() => setJustRandomized(false), 900);
  };

  return (
    <aside className="glass-panel space-y-5 rounded-2xl p-5 lg:sticky lg:top-20">
      {/* Mode Switcher */}
      <div>
        <div className="mb-2 flex items-center justify-between">
          <span className="text-xs font-semibold tracking-wider text-slate-300 uppercase">
            Stripping Engine Mode
          </span>
          {isRescrubbing && (
            <span className="inline-flex items-center gap-1 font-mono text-[11px] text-emerald-400">
              <Loader2 className="h-3 w-3 animate-spin" />
              Re-scrubbing...
            </span>
          )}
        </div>

        <div className="grid grid-cols-2 gap-1.5 rounded-xl border border-slate-800 bg-[#090D16] p-1">
          <button
            type="button"
            onClick={() => onModeChange('lossless')}
            className={`flex cursor-pointer items-center justify-center gap-1.5 rounded-lg px-2.5 py-2 text-xs font-semibold transition ${
              mode === 'lossless'
                ? 'bg-[#10B981] text-slate-950 shadow-sm'
                : 'text-slate-400 hover:text-slate-200'
            }`}
          >
            <Cpu className="h-3.5 w-3.5 shrink-0" />
            <span>Lossless Binary Surgery</span>
          </button>

          <button
            type="button"
            onClick={() => onModeChange('deep')}
            className={`flex cursor-pointer items-center justify-center gap-1.5 rounded-lg px-2.5 py-2 text-xs font-semibold transition ${
              mode === 'deep'
                ? 'bg-[#10B981] text-slate-950 shadow-sm'
                : 'text-slate-400 hover:text-slate-200'
            }`}
          >
            <Layers className="h-3.5 w-3.5 shrink-0" />
            <span>Deep Pixel Clean</span>
          </button>
        </div>

        <p className="mt-2.5 text-xs leading-relaxed text-slate-400">
          {mode === 'lossless' ? (
            <>
              <strong className="text-slate-200">Rust/WASM Binary Surgery:</strong> Slices out
              JPEG <span className="font-mono text-slate-300">APP1/APP13/COM</span>, WebP{' '}
              <span className="font-mono text-slate-300">EXIF/XMP</span>, and PNG metadata chunks
              directly without re-encoding pixels (0% quality loss).
            </>
          ) : (
            <>
              <strong className="text-slate-200">HTML5 Canvas Re-Render:</strong> Bakes EXIF
              orientation upright, redraws raw pixels onto a sterile canvas to wipe stubborn XMP,
              ICC profiles, and C2PA/AI markers, and exports a fresh blob.
            </>
          )}
        </p>
      </div>

      {/* Offline GPS Radar */}
      <ExposedGpsRadar
        items={items}
        activeItem={activeItem}
        onSelect={onSelectItem}
      />

      {/* Privacy & Output Controls */}
      <div className="space-y-3 rounded-xl border border-slate-800/90 bg-slate-950/50 p-3.5">
        <div className="flex items-center justify-between gap-2">
          <div className="min-w-0">
            <div className="text-xs font-semibold text-slate-200">Randomize Filenames</div>
            <div className="mt-0.5 text-[11px] text-slate-400">
              Rename outputs like{' '}
              <span className="font-mono text-emerald-300">clean_a8f92b.jpg</span>
            </div>
          </div>

          <div className="flex shrink-0 items-center gap-2">
            <button
              type="button"
              onClick={handleRandomizeClick}
              title="Enable and generate fresh random filenames for all queued photos"
              className="inline-flex cursor-pointer items-center gap-1 rounded-lg border border-emerald-500/35 bg-emerald-500/10 px-2.5 py-1 text-[11px] font-semibold text-emerald-300 transition hover:bg-emerald-500/20"
            >
              <Shuffle className="h-3 w-3" />
              <span>{justRandomized ? 'Randomized!' : 'Randomize'}</span>
            </button>

            <button
              type="button"
              role="switch"
              aria-checked={randomizeFilenames}
              aria-label="Randomize Filenames"
              onClick={onToggleRandomize}
              className={`relative inline-flex h-6 w-11 shrink-0 cursor-pointer items-center rounded-full border transition ${
                randomizeFilenames
                  ? 'border-emerald-400/50 bg-[#10B981]'
                  : 'border-slate-700 bg-slate-800'
              }`}
            >
              <span
                className={`inline-block h-4 w-4 transform rounded-full bg-white transition ${
                  randomizeFilenames ? 'translate-x-6' : 'translate-x-1'
                }`}
              />
            </button>
          </div>
        </div>

        <div className="h-px bg-slate-800/80" />

        <div className="flex items-center justify-between gap-3">
          <div>
            <div className="text-xs font-semibold text-slate-200">
              Auto-Fix Portrait Orientation
            </div>
            <div className="mt-0.5 text-[11px] text-slate-400">
              Bake EXIF orientation into pixels before stripping tags
            </div>
          </div>
          <button
            type="button"
            role="switch"
            aria-checked={autoFixOrientation}
            aria-label="Auto-Fix Portrait Orientation"
            onClick={onToggleOrientation}
            className={`relative inline-flex h-6 w-11 shrink-0 cursor-pointer items-center rounded-full border transition ${
              autoFixOrientation
                ? 'border-emerald-400/50 bg-[#10B981]'
                : 'border-slate-700 bg-slate-800'
            }`}
          >
            <span
              className={`inline-block h-4 w-4 transform rounded-full bg-white transition ${
                autoFixOrientation ? 'translate-x-6' : 'translate-x-1'
              }`}
            />
          </button>
        </div>

        <div className="h-px bg-slate-800/80" />

        <div className="flex items-center justify-between gap-3">
          <div>
            <div className="text-xs font-semibold text-slate-200">
              Strip ICC Color Profile
            </div>
            <div className="mt-0.5 text-[11px] text-slate-400">
              {mode === 'deep'
                ? 'Always stripped in Deep Pixel Clean mode'
                : 'Remove embedded ICC headers (Display P3 / monitor names) losslessly'}
            </div>
          </div>
          <button
            type="button"
            role="switch"
            disabled={mode === 'deep'}
            aria-checked={mode === 'deep' ? true : stripIcc}
            aria-label="Strip ICC Color Profile"
            onClick={onToggleStripIcc}
            className={`relative inline-flex h-6 w-11 shrink-0 cursor-pointer items-center rounded-full border transition disabled:cursor-not-allowed disabled:opacity-60 ${
              mode === 'deep' || stripIcc
                ? 'border-emerald-400/50 bg-[#10B981]'
                : 'border-slate-700 bg-slate-800'
            }`}
          >
              <span
                className={`inline-block h-4 w-4 transform rounded-full bg-white transition ${
                  mode === 'deep' || stripIcc ? 'translate-x-6' : 'translate-x-1'
                }`}
              />
            </button>
          </div>

        <div className="h-px bg-slate-800/80" />

        {/* Output Format & Quality Controls */}
        <div className="space-y-2.5">
          <div className="flex items-center justify-between gap-2">
            <div>
              <div className="text-xs font-semibold text-slate-200">Output Format &amp; Quality</div>
              <div className="mt-0.5 text-[11px] text-slate-400">
                Applies to Deep Clean, HEIC/AVIF, or format conversion
              </div>
            </div>
            <span className="font-mono text-[11px] font-semibold text-emerald-300">
              {outputFormat === 'png' ? 'Lossless PNG' : `${outputQuality}%`}
            </span>
          </div>

          <div className="grid grid-cols-4 gap-1 rounded-lg border border-slate-800 bg-[#090D16] p-1">
            {(
              [
                { id: 'auto', label: 'Auto' },
                { id: 'jpeg', label: 'JPG' },
                { id: 'png', label: 'PNG' },
                { id: 'webp', label: 'WebP' },
              ] as const
            ).map((opt) => (
              <button
                key={opt.id}
                type="button"
                onClick={() => onOutputFormatChange(opt.id)}
                className={`cursor-pointer rounded px-2 py-1 font-mono text-[11px] font-semibold transition ${
                  outputFormat === opt.id
                    ? 'bg-[#10B981] text-slate-950'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>

          {outputFormat !== 'png' && (
            <div className="flex items-center gap-3 pt-0.5">
              <span className="font-mono text-[10px] text-slate-500">80%</span>
              <input
                type="range"
                min={80}
                max={100}
                step={1}
                value={outputQuality}
                aria-label="Output image quality"
                onChange={(e) => onOutputQualityChange(Number(e.target.value))}
                className="h-1.5 flex-1 cursor-pointer accent-[#10B981]"
              />
              <span className="font-mono text-[10px] text-slate-500">100%</span>
            </div>
          )}
        </div>
      </div>

      {/* Primary Batch CTA */}
      <button
        type="button"
        disabled={cleanCount === 0 || isDownloadingZip || isRescrubbing}
        onClick={onDownloadZip}
        className="flex w-full cursor-pointer items-center justify-center gap-2 rounded-xl bg-[#10B981] px-4 py-3 text-sm font-bold text-slate-950 shadow-[0_0_28px_rgba(16,185,129,0.28)] transition hover:bg-emerald-400 disabled:cursor-not-allowed disabled:opacity-45 disabled:shadow-none"
      >
        {isDownloadingZip ? (
          <>
            <Loader2 className="h-4 w-4 animate-spin" />
            <span>Packaging ZIP...</span>
          </>
        ) : (
          <>
            <Archive className="h-4 w-4" />
            <span>
              Scrub &amp; Download All (.ZIP)
              {cleanCount > 0 ? ` (${cleanCount})` : ''}
            </span>
          </>
        )}
      </button>
    </aside>
  );
}
