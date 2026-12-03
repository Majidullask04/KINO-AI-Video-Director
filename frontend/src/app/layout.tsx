import "@astryxdesign/core/reset.css";
import "./globals.css";
import type { Metadata } from "next";
import { AuthGate } from "@/components/AuthGate";
import { KinoThemeProvider } from "@/components/KinoThemeProvider";

export const metadata: Metadata = {
  title: "KINO — AI Video Director",
  description: "Local-first AI Video Director powered by deterministic HTML compositions and FFmpeg-Skill.",
};

export default function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <html lang="en" className="h-full antialiased dark">
      <head>
        <link rel="preconnect" href="https://fonts.googleapis.com" />
        <link rel="preconnect" href="https://fonts.gstatic.com" crossOrigin="anonymous" />
        <link
          href="https://fonts.googleapis.com/css2?family=JetBrains+Mono:wght@400;500&family=Mona+Sans:wdth,wght@100,400;100,500;100,600;125,300&display=swap"
          rel="stylesheet"
        />
      </head>
      <body className="min-h-full flex flex-col bg-paper text-ink font-sans antialiased">
        <KinoThemeProvider>
          <AuthGate>{children}</AuthGate>
        </KinoThemeProvider>
      </body>
    </html>
  );
}
