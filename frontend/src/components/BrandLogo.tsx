import React from "react";

export function BrandLogo({ compact = false }: { compact?: boolean }) {
  return (
    <div className="flex select-none items-center gap-2">
      {/* Dual-frame aperture mark — single accent, hollow iris */}
      <svg
        width="24"
        height="16"
        viewBox="0 0 24 16"
        fill="none"
        xmlns="http://www.w3.org/2000/svg"
        className="shrink-0 text-accent"
        aria-hidden="true"
      >
        <path d="M2 3L10 8L2 13V3Z" fill="currentColor" />
        <path d="M22 3L14 8L22 13V3Z" fill="currentColor" />
        <circle cx="12" cy="8" r="2.1" stroke="currentColor" strokeWidth="1.3" />
      </svg>

      {!compact && (
        <span className="text-[13px] font-semibold tracking-[0.1em] text-ink">
          KINO
        </span>
      )}
    </div>
  );
}

/**
 * Searching viewfinder mark: lens + play reticle.
 */
export function SearchingLogo({
  size = 15,
  active = false,
  className = "",
}: {
  size?: number;
  active?: boolean;
  className?: string;
}) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 20 20"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      className={`shrink-0 ${active ? "text-accent" : "text-faint"} ${className}`}
      aria-hidden="true"
    >
      <circle cx="8.75" cy="8.75" r="5.75" stroke="currentColor" strokeWidth="1.65" />
      <path d="M7.5 6.4L11.2 8.75L7.5 11.1V6.4Z" fill="currentColor" />
      <path d="M13.1 13.1L17.2 17.2" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
    </svg>
  );
}

export function FrameyMascot({ size = 20 }: { size?: number }) {
  return (
    <div
      style={{ width: `${size}px`, height: `${size}px` }}
      className="flex shrink-0 items-center justify-center rounded-full bg-accent"
    >
      <div className="flex items-center gap-[3px]">
        <span className="h-[3px] w-[3px] rounded-full bg-paper" />
        <span className="h-[3px] w-[3px] rounded-full bg-paper" />
      </div>
    </div>
  );
}
