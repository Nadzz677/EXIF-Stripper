import { ShieldCheck } from 'lucide-react';

interface NavbarProps {
  onOpenLegal: (tab: 'privacy' | 'terms') => void;
}

export function Navbar({ onOpenLegal }: NavbarProps) {
  return (
    <header className="sticky top-0 z-40 border-b border-[#1E293B] bg-[#090D16]/85 backdrop-blur-xl">
      <div className="mx-auto flex max-w-7xl flex-wrap items-center justify-between gap-4 px-4 py-3.5 sm:px-6 lg:px-8">
        <div className="flex flex-wrap items-center gap-3">
          <a href="#" className="group flex items-center gap-2.5 focus:outline-none">
            <span className="flex h-9 w-9 items-center justify-center rounded-xl border border-emerald-500/30 bg-emerald-500/10 text-[#10B981] shadow-[0_0_20px_rgba(16,185,129,0.16)] transition group-hover:border-emerald-400/50 group-hover:bg-emerald-500/15">
              <ShieldCheck className="h-5 w-5" />
            </span>
            <span className="text-lg font-bold tracking-tight text-slate-50">ExifZero</span>
          </a>

          <div className="inline-flex items-center gap-2 rounded-full border border-emerald-500/25 bg-emerald-500/10 px-3 py-1 text-xs font-medium text-emerald-300">
            <span className="relative flex h-2 w-2">
              <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-[#10B981] opacity-75" />
              <span className="relative inline-flex h-2 w-2 rounded-full bg-[#10B981]" />
            </span>
            <span>100% Local • Zero Server Uploads</span>
          </div>
        </div>

        <nav className="flex flex-wrap items-center gap-x-4 gap-y-1.5 text-xs font-medium text-slate-400 sm:gap-5 sm:text-sm">
          <a
            href="#how-it-works"
            className="transition hover:text-slate-100"
          >
            How It Works
          </a>
          <a
            href="#faq"
            className="transition hover:text-slate-100"
          >
            FAQ
          </a>
          <button
            type="button"
            onClick={() => onOpenLegal('privacy')}
            className="cursor-pointer transition hover:text-slate-100"
          >
            Privacy Policy
          </button>
          <button
            type="button"
            onClick={() => onOpenLegal('terms')}
            className="cursor-pointer transition hover:text-slate-100"
          >
            Terms of Use
          </button>
        </nav>
      </div>
    </header>
  );
}
