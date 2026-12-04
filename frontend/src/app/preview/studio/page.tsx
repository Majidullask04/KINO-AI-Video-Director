"use client";

import React from "react";
import { StudioView } from "@/components/views/StudioView";
import type { Project } from "@/types";

const PROJECT: Project = {
  id: "p1",
  title: "Aperture — Launch Film",
  target_duration: 24,
  aspect_ratio: "16:9",
  created_at: Date.now(),
  duration: 24,
  version_count: 3,
  status: "ready",
};

export default function PreviewStudio() {
  return (
    <StudioView
      activeProject={PROJECT}
      activePreviewUrl=""
      versions={[]}
      decisions={[]}
      selectedDecision={null}
      graphState={null}
      preferences={[]}
      directorBriefing={null}
      isRevising={false}
      isUploadingFootage={false}
      uploadStatusText=""
      isSubmittingFeedback={false}
      onSelectDecision={() => {}}
      onSendRevision={async () => {}}
      onRefreshGraph={() => {}}
      onSubmitFeedback={async () => {}}
      onUploadFootageFiles={async () => {}}
      onGoHome={() => {}}
      onOpenTerminal={() => {}}
      onUpdateProjectTitle={async () => {}}
    />
  );
}
