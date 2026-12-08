import { useEffect, useRef } from 'react';
import { FileText, ShieldCheck, X } from 'lucide-react';

interface LegalModalProps {
  activeTab: 'privacy' | 'terms' | null;
  onSwitchTab: (tab: 'privacy' | 'terms') => void;
  onClose: () => void;
}

export function LegalModal({ activeTab, onSwitchTab, onClose }: LegalModalProps) {
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const closeButtonRef = useRef<HTMLButtonElement | null>(null);

  useEffect(() => {
    if (!activeTab) return;

    const previouslyFocused = document.activeElement as HTMLElement | null;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';

    closeButtonRef.current?.focus();

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        onClose();
        return;
      }
      if (e.key === 'Tab' && dialogRef.current) {
        const focusables = dialogRef.current.querySelectorAll<HTMLElement>(
          'button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])',
        );
        if (focusables.length === 0) return;
        const first = focusables[0];
        const last = focusables[focusables.length - 1];
        if (e.shiftKey && document.activeElement === first) {
          e.preventDefault();
          last.focus();
        } else if (!e.shiftKey && document.activeElement === last) {
          e.preventDefault();
          first.focus();
        }
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      document.body.style.overflow = prevOverflow;
      previouslyFocused?.focus();
    };
  }, [activeTab, onClose]);

  if (!activeTab) return null;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={activeTab === 'privacy' ? 'Privacy Policy' : 'Terms of Use'}
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-sm"
      onClick={onClose}
    >
      <div
        ref={dialogRef}
        className="glass-panel max-h-[85vh] w-full max-w-2xl overflow-hidden rounded-2xl shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between border-b border-slate-800 px-5 py-4">
          <div className="flex items-center gap-2" role="tablist" aria-label="Legal documents">
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === 'privacy'}
              onClick={() => onSwitchTab('privacy')}
              className={`inline-flex cursor-pointer items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold transition ${
                activeTab === 'privacy'
                  ? 'border border-emerald-500/30 bg-[#10B981]/15 text-[#10B981]'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              <ShieldCheck className="h-3.5 w-3.5" />
              <span>Privacy Policy</span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === 'terms'}
              onClick={() => onSwitchTab('terms')}
              className={`inline-flex cursor-pointer items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold transition ${
                activeTab === 'terms'
                  ? 'border border-emerald-500/30 bg-[#10B981]/15 text-[#10B981]'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              <FileText className="h-3.5 w-3.5" />
              <span>Terms of Use</span>
            </button>
          </div>

          <button
            ref={closeButtonRef}
            type="button"
            aria-label="Close modal"
            onClick={onClose}
            className="cursor-pointer rounded-lg border border-slate-800 bg-slate-900/80 p-1.5 text-slate-400 transition hover:text-slate-100"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="max-h-[68vh] space-y-4 overflow-y-auto px-6 py-5 text-sm leading-relaxed text-slate-300">
          {activeTab === 'privacy' ? (
            <>
              <h3 className="text-lg font-bold text-slate-50">
                ExifZero Zero-Tracking Privacy Policy
              </h3>
              <p className="text-slate-400">
                ExifZero is engineered from the ground up as a 100% client-side, local-first
                application. Your photos, filenames, GPS coordinates, and camera metadata never
                leave your device.
              </p>
              <div className="space-y-3 rounded-xl border border-slate-800 bg-slate-950/60 p-4 text-xs text-slate-300">
                <p>
                  <strong className="text-emerald-400">1. Zero File Uploads:</strong> Every image
                  dropped into ExifZero is read into volatile browser memory (`ArrayBuffer` /
                  `Uint8Array`) and processed exclusively by our local Rust/WebAssembly binary and
                  browser Canvas APIs.
                </p>
                <p>
                  <strong className="text-emerald-400">2. Zero Telemetry &amp; Cookies:</strong>{' '}
                  ExifZero sets no tracking cookies, runs no third-party analytics scripts, and
                  never makes external map tile requests when displaying the Exposed GPS Radar.
                </p>
                <p>
                  <strong className="text-emerald-400">3. Ephemeral Memory:</strong> Processed
                  thumbnails and scrubbed blobs exist only in your current tab session and are
                  revoked immediately when you remove a file, clear the queue, or close the tab.
                </p>
              </div>
            </>
          ) : (
            <>
              <h3 className="text-lg font-bold text-slate-50">ExifZero Terms of Use</h3>
              <p className="text-slate-400">
                By using ExifZero, you acknowledge that all metadata inspection and stripping
                operations execute locally on your hardware inside your web browser.
              </p>
              <div className="space-y-3 rounded-xl border border-slate-800 bg-slate-950/60 p-4 text-xs text-slate-300">
                <p>
                  <strong className="text-slate-100">1. Verification Responsibility:</strong>{' '}
                  ExifZero provides a live Diff Drawer and <span className="font-mono">Re-Scan</span>{' '}
                  verification loop against the scrubbed output blob. Before publishing sensitive
                  media, you remain responsible for reviewing the output file and keeping backups of
                  originals if needed.
                </p>
                <p>
                  <strong className="text-slate-100">2. Lossless vs. Deep Clean:</strong> Lossless
                  Binary Surgery strips standard metadata containers without re-encoding pixels.
                  Deep Pixel Clean re-renders pixels onto a fresh HTML5 canvas to strip ICC
                  profiles and non-standard markers.
                </p>
                <p>
                  <strong className="text-slate-100">3. No Warranty:</strong> Provided &ldquo;as
                  is&rdquo; without warranties of any kind. You retain 100% ownership and control of
                  all media processed in your browser.
                </p>
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
