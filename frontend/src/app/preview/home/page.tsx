"use client";

import React from "react";
import { HomeDashboardView } from "@/components/views/HomeDashboardView";
import type { Project } from "@/types";

const MOCK: Project[] = [
  { id: "p1", title: "Aperture — Launch Film", target_duration: 24, aspect_ratio: "16:9", created_at: Date.now(), duration: 24, version_count: 3, status: "ready" },
  { id: "p2", title: "Field Notes: Kyoto", target_duration: 48, aspect_ratio: "9:16", created_at: Date.now() - 86400000, duration: 48, version_count: 1, status: "draft" },
  { id: "p3", title: "Northline Skate", target_duration: 30, aspect_ratio: "16:9", created_at: Date.now() - 172800000, duration: 30, version_count: 2, status: "ready" },
  { id: "p4", title: "Studio Tour 04", target_duration: 12, aspect_ratio: "1:1", created_at: Date.now() - 300000000, duration: 12, version_count: 5, status: "ready" },
  { id: "p5", title: "Ceramics — Slow Cut", target_duration: 60, aspect_ratio: "4:5", created_at: Date.now() - 400000000, duration: 60, version_count: 1, status: "draft" },
];

export default function PreviewHome() {
  return (
    <HomeDashboardView
      projects={MOCK}
      activeProject={MOCK[0]}
      onSelectProject={() => { }}
      onOpenStudio={() => { }}
      onCreateNewProject={async (): Promise<string | undefined> => undefined}
      onRefreshProjects={() => { }}
    />
  );
}
