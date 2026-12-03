"use client";

import React from "react";
import { Theme } from "@astryxdesign/core/theme";
import { kinoTheme } from "@/app/kino-theme";

export function KinoThemeProvider({ children }: { children: React.ReactNode }) {
  return (
    <Theme theme={kinoTheme} mode="dark">
      {children}
    </Theme>
  );
}
