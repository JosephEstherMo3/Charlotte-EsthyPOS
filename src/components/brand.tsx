import Link from "next/link";

export const ATTRIBUTION = "Created during internship at Hamplus Hub";
export const BRAND_TAGLINE = "Sell smarter • Understand better • Grow faster";

/**
 * Brand mark icon using the official Charlotte Esthy Point of Sale receipt badge.
 */
export function BrandMark({ size = 36, className = "" }: { size?: number; className?: string }) {
  return (
    <div
      style={{ width: size, height: size }}
      className={`relative inline-flex shrink-0 items-center justify-center ${className}`}
    >
      <img
        src="/logo-badge.png"
        alt="Esthy-POS Logo"
        className="h-full w-full object-contain"
      />
    </div>
  );
}

/**
 * Branded Sidebar Logo matching the Esthy-POS Intelligent Retail OS design:
 * Receipt badge in an accent ring with "Esthy-POS" and "Sell smarter • Understand better • Grow faster".
 */
export function BrandSidebarLogo({ href = "/dashboard" }: { href?: string }) {
  return (
    <Link
      href={href}
      className="group flex flex-col items-center text-center transition-transform hover:scale-[1.02]"
    >
      <div className="relative mb-2 flex h-13 w-13 items-center justify-center rounded-2xl bg-white/5 p-1.5 shadow-inner ring-1 ring-white/10 group-hover:ring-emerald-400/40">
        <img
          src="/logo-badge.png"
          alt="Esthy-POS Logo"
          className="h-full w-full object-contain drop-shadow"
        />
      </div>
      <div className="flex items-center gap-1.5">
        <span className="text-lg font-black tracking-tight text-white">Esthy-POS</span>
        <span className="rounded-md bg-emerald-500/20 px-1.5 py-0.5 text-[10px] font-black tracking-wide text-emerald-400 ring-1 ring-emerald-500/30">
          RETAIL OS
        </span>
      </div>
      <p className="mt-1 text-[10px] font-medium tracking-wide text-blue-200/70">
        {BRAND_TAGLINE}
      </p>
    </Link>
  );
}

/**
 * Official Esthy-POS Point of Sale logo for horizontal contexts.
 */
export function BrandLogo({
  light = false,
  size = 48,
  className = "",
  href,
}: {
  light?: boolean;
  size?: number;
  className?: string;
  href?: string;
}) {
  const content = (
    <div className={`flex items-center gap-2.5 ${className}`}>
      <div
        style={{ width: size * 0.75, height: size * 0.75 }}
        className="relative flex shrink-0 items-center justify-center rounded-xl bg-white/5 p-1 ring-1 ring-white/10"
      >
        <img
          src="/logo-badge.png"
          alt="Esthy-POS Badge"
          className="h-full w-full object-contain"
        />
      </div>
      <div className="flex flex-col text-left">
        <div className="flex items-center gap-1.5 leading-none">
          <span className={`text-base font-black tracking-tight ${light ? "text-white" : "text-navy-900"}`}>
            Esthy-POS
          </span>
          <span className="rounded bg-emerald-500/20 px-1 py-0.5 text-[9px] font-black uppercase text-emerald-500">
            OS
          </span>
        </div>
        <span className={`text-[10px] font-medium ${light ? "text-navy-200/80" : "text-slate-500"}`}>
          Intelligent Retail System
        </span>
      </div>
    </div>
  );

  if (href) {
    return (
      <Link href={href} className="inline-flex transition-transform hover:scale-[1.02]">
        {content}
      </Link>
    );
  }

  return <div className="inline-flex">{content}</div>;
}

export function Attribution({ className = "", light = false }: { className?: string; light?: boolean }) {
  return (
    <p className={`flex items-center justify-center gap-2 text-xs ${light ? "text-navy-300" : "text-slate-500"} ${className}`}>
      <span aria-hidden className="h-px w-5 bg-emerald-500/70" />
      <span className="italic">{ATTRIBUTION}</span>
      <span aria-hidden className="h-px w-5 bg-emerald-500/70" />
    </p>
  );
}
