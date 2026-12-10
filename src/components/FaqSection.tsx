import { useState } from 'react';
import { ChevronDown } from 'lucide-react';

const FAQ_ITEMS = [
  {
    q: 'How can I be 100% sure my photos are never uploaded to a server?',
    a: 'ExifZero has no backend API and no upload endpoints. All binary parsing and segment stripping run locally inside your browser using a compiled Rust WebAssembly module. You can disconnect your Wi-Fi or open your browser DevTools Network tab while dropping photos to verify zero bytes leave your device.',
  },
  {
    q: 'What is the difference between Lossless Binary Surgery and Deep Pixel Clean?',
    a: 'Lossless Binary Surgery parses JPEG (APP1, APP13, COM), WebP (EXIF, XMP, VP8X flags), and PNG (eXIf, tEXt, iTXt, zTXt, tIME) byte buffers directly and strips metadata chunks without touching pixel data, preserving 100% original image quality. Deep Pixel Clean decodes raw pixels onto a clean HTML5 canvas, bakes orientation upright, and exports a brand-new image file to eradicate even ICC profiles or non-standard markers.',
  },
  {
    q: 'Will stripping EXIF metadata make my portrait smartphone photos rotate sideways?',
    a: 'Not when "Auto-Fix Portrait Orientation" is enabled. ExifZero reads the EXIF Orientation tag (values 1 to 8) before removing metadata and applies the exact inverse transform so portrait photos remain upright in every viewer.',
  },
  {
    q: 'How does the Re-Scan button verify that 0 tags remain?',
    a: 'Clicking Re-Scan feeds the actual scrubbed output Blob from browser memory back into the Rust/WASM inspector from scratch, confirming that 0 EXIF, GPS, XMP, IPTC, or AI/C2PA segments remain in the final downloadable file.',
  },
  {
    q: 'Are HEIC photos from iPhone supported offline?',
    a: 'Yes. ExifZero inspects embedded EXIF and XMP metadata inside HEIC containers first so you can see exposed GPS and serial numbers in the diff table, then converts and scrubs the image client-side into a clean JPG output ready for individual or batch .ZIP download.',
  },
];

export function FaqSection() {
  const [openIndex, setOpenIndex] = useState<number | null>(0);

  return (
    <section id="faq" className="mx-auto max-w-4xl px-4 py-12 sm:px-6 lg:px-8">
      <div className="mb-8 text-center">
        <span className="font-mono text-xs font-semibold tracking-widest text-[#10B981] uppercase">
          Technical Transparency
        </span>
        <h2 className="mt-2 text-2xl font-bold tracking-tight text-slate-50 sm:text-3xl">
          Frequently Asked Questions
        </h2>
      </div>

      <div className="space-y-3">
        {FAQ_ITEMS.map((item, idx) => {
          const isOpen = openIndex === idx;
          return (
            <div
              key={item.q}
              className="glass-panel overflow-hidden rounded-2xl transition hover:border-slate-700"
            >
              <button
                type="button"
                aria-expanded={isOpen}
                onClick={() => setOpenIndex(isOpen ? null : idx)}
                className="flex w-full cursor-pointer items-center justify-between gap-4 px-5 py-4 text-left"
              >
                <span className="text-sm font-semibold text-slate-100 sm:text-base">
                  {item.q}
                </span>
                <ChevronDown
                  className={`h-4 w-4 shrink-0 text-slate-400 transition-transform duration-200 ${
                    isOpen ? 'rotate-180 text-[#10B981]' : ''
                  }`}
                />
              </button>

              {isOpen && (
                <div className="border-t border-slate-800/80 px-5 py-4 text-sm leading-relaxed text-slate-400">
                  {item.a}
                </div>
              )}
            </div>
          );
        })}
      </div>
    </section>
  );
}
