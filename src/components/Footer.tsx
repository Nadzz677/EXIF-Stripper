interface FooterProps {
  onOpenLegal: (tab: 'privacy' | 'terms') => void;
}

export function Footer({ onOpenLegal }: FooterProps) {
  return (
    <footer className="border-t border-[#1E293B] bg-[#090D16]/90">
      <div className="mx-auto flex max-w-7xl flex-col items-center justify-between gap-4 px-4 py-7 text-xs text-slate-400 sm:flex-row sm:px-6 lg:px-8">
        <div className="flex flex-wrap items-center justify-center gap-x-2.5 gap-y-1 text-center sm:justify-start">
          <span className="inline-block h-2 w-2 rounded-full bg-[#10B981] shadow-[0_0_10px_#10B981]" />
          <span className="font-medium text-slate-300">
            100% Client-Side Browser Processing
          </span>
          <span className="text-slate-600">•</span>
          <span>No Cookies • No Analytics • Zero Server Uploads</span>
        </div>

        <div className="flex items-center gap-5">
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
        </div>
      </div>
    </footer>
  );
}
