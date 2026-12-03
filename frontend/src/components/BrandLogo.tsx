import React from "react";

export function BrandLogo({ compact = false }: { compact?: boolean }) {
  return (
    <div className="flex items-center gap-2 select-none">
      {/* KINO Dual-Frame Aperture Mark */}
      <svg
        width="24"
        height="16"
        viewBox="0 0 24 16"
        fill="none"
        xmlns="http://www.w3.org/2000/svg"
        className="shrink-0"
      >
        <path d="M2 3L10 8L2 13V3Z" fill="#E29224" />
        <path d="M22 3L14 8L22 13V3Z" fill="#E29224" />
        <circle cx="12" cy="8" r="2.2" fill="#10B981" />
      </svg>

      {!compact && (
        <span className="text-[14px] font-bold tracking-tight text-[#F4F4F2]">
          KINO
        </span>
      )}
    </div>
  );
}

/**
 * Custom KINO Searching Logo: precision viewfinder lens + play reticle.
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
      className={`shrink-0 transition-transform duration-150 ${className}`}
      aria-hidden="true"
    >
      {/* Outer viewfinder lens */}
      <circle
        cx="8.75"
        cy="8.75"
        r="5.75"
        stroke={active ? "#E29224" : "currentColor"}
        strokeWidth="1.65"
      />
      {/* Inner play/frame triangle reticle */}
      <path
        d="M7.5 6.4L11.2 8.75L7.5 11.1V6.4Z"
        fill={active ? "#10B981" : "#E29224"}
      />
      {/* Magnifier handle */}
      <path
        d="M13.1 13.1L17.2 17.2"
        stroke={active ? "#E29224" : "currentColor"}
        strokeWidth="1.8"
        strokeLinecap="round"
      />
    </svg>
  );
}

export function FrameyMascot({ size = 20 }: { size?: number }) {
  return (
    <div
      style={{ width: `${size}px`, height: `${size}px` }}
      className="rounded-full bg-[#E29224] flex items-center justify-center shrink-0 shadow-[0_2px_8px_rgba(226,146,36,0.35)]"
    >
      <div className="flex items-center gap-[3px]">
        <span className="w-[3px] h-[3px] rounded-full bg-[#0A0A0A]" />
        <span className="w-[3px] h-[3px] rounded-full bg-[#0A0A0A]" />
      </div>
    </div>
  );
}
