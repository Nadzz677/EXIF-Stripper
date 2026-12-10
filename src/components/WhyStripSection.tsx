import { Fingerprint, Lock, MapPin } from 'lucide-react';

const REASONS = [
  {
    icon: MapPin,
    accent: 'text-[#EF4444] bg-red-500/10 border-red-500/25',
    title: 'Stop Home Address Leaks',
    description:
      'Modern smartphones embed exact GPS latitude, longitude, and altitude inside every photo. Sharing marketplace listings or social posts can reveal your home, workplace, or daily routine.',
  },
  {
    icon: Fingerprint,
    accent: 'text-[#F59E0B] bg-amber-500/10 border-amber-500/25',
    title: 'Prevent Device Fingerprinting',
    description:
      'Cameras and phones silently write device make, model, lens specs, vendor MakerNotes, and body serial numbers, allowing trackers to link anonymous uploads back to the exact same hardware.',
  },
  {
    icon: Lock,
    accent: 'text-[#10B981] bg-emerald-500/10 border-emerald-500/25',
    title: 'Protect Client & Source Privacy',
    description:
      'Journalists, investigators, and creative studios use ExifZero to wipe editing software histories, timestamps, IPTC author tags, and AI provenance markers before publishing.',
  },
];

export function WhyStripSection() {
  return (
    <section id="how-it-works" className="mx-auto max-w-7xl px-4 py-14 sm:px-6 lg:px-8">
      <div className="mb-8 text-center">
        <span className="font-mono text-xs font-semibold tracking-widest text-[#10B981] uppercase">
          Privacy Architecture
        </span>
        <h2 className="mt-2 text-2xl font-bold tracking-tight text-slate-50 sm:text-3xl">
          Why Strip Photo Metadata?
        </h2>
        <p className="mx-auto mt-2.5 max-w-2xl text-sm text-slate-400">
          Every image file carries invisible binary headers. ExifZero inspects and excises them
          directly in browser memory via Rust &amp; WebAssembly.
        </p>
      </div>

      <div className="grid grid-cols-1 gap-5 md:grid-cols-3">
        {REASONS.map((reason) => {
          const Icon = reason.icon;
          return (
            <div
              key={reason.title}
              className="glass-panel rounded-2xl p-6 transition hover:border-slate-700"
            >
              <div
                className={`mb-4 inline-flex h-11 w-11 items-center justify-center rounded-xl border ${reason.accent}`}
              >
                <Icon className="h-5 w-5" />
              </div>
              <h3 className="text-base font-semibold text-slate-100">{reason.title}</h3>
              <p className="mt-2 text-sm leading-relaxed text-slate-400">
                {reason.description}
              </p>
            </div>
          );
        })}
      </div>
    </section>
  );
}
