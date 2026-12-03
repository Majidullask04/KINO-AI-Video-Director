"use client";

import React, { useEffect, useRef, useState } from "react";
import { exploded, riffle, terminal, loupe } from "@lucasmarkes/hairline";

export type HairlineKind = "exploded" | "riffle" | "terminal" | "loupe";

interface HairlineFigureProps {
  kind: HairlineKind;
  label?: string;
  intensity?: number;
  className?: string;
  showCaption?: boolean;
}

const FACTORIES = {
  exploded,
  riffle,
  terminal,
  loupe,
} as const;

export const HairlineFigure: React.FC<HairlineFigureProps> = ({
  kind,
  label,
  intensity = 0.45,
  className = "",
  showCaption = true,
}) => {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const [caption, setCaption] = useState<string>("");

  useEffect(() => {
    const el = hostRef.current;
    if (!el) return;

    const prefersReduced =
      typeof window !== "undefined" &&
      window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;

    const factory = FACTORIES[kind];
    const fig = factory(el, {
      theme: "dark",
      intensity: prefersReduced ? 0 : intensity,
      play: false,
      label,
      onRead: (text) => {
        if (showCaption) setCaption(text);
      },
    });

    return () => {
      fig.destroy();
    };
  }, [kind, intensity, label, showCaption]);

  return (
    <div
      className={`flex flex-col items-center justify-center select-none ${className}`}
      style={{ "--hairline-plate": "#0B0D10" } as React.CSSProperties}
    >
      <div
        ref={hostRef}
        className="w-full max-w-[220px] h-[140px] flex items-center justify-center"
      />
      {showCaption && caption && (
        <span className="mt-1 text-[11px] font-mono text-[#9CA3AF] tracking-tight text-center">
          {caption}
        </span>
      )}
    </div>
  );
};
