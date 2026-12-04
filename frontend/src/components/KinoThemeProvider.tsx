"use client";

import React from "react";

/**
 * The studio now owns its design tokens in `app/tokens.css`. The previous
 * Astryx theme wrapper injected a second, conflicting reset at runtime, so
 * this shell stays deliberately inert.
 */
export function KinoThemeProvider({ children }: { children: React.ReactNode }) {
  return <>{children}</>;
}
