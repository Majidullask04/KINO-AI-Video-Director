"""
Autonomous CLI Plan Engine & Self-Healing Sequencer for HyperFrames.
Executes multi-stage video authoring pipelines with automatic
HyperFrames contract check gates, self-healing diagnostic loops,
and local Git checkpoint commits.
"""

import os
import re
import time
import logging
from typing import Dict, Any, List, Optional, AsyncGenerator

from backend.cli.runner import (
    run_command_async,
    stream_command,
    build_agent_args,
    kill_project_process,
)
from backend.projects.manager import (
    ensure_project_workspace,
    create_git_checkpoint,
    read_file,
    write_file,
    generate_project_manifest
)

logger = logging.getLogger("kino.plans")

# ----------------------------------------------------------------------
# Predefined Reusable CLI Plan Blueprints
# ----------------------------------------------------------------------
PLAN_BLUEPRINTS = [
    {
        "id": "quick_edit",
        "name": "Quick Edit (Single-Turn)",
        "description": "Fast, focused edit to index.html + verify + checkpoint without a full multi-file rewrite",
        "stages": [
            {
                "id": "quick_edit_stage",
                "name": "1. Apply Focused Edit",
                "target_file": "index.html",
                "prompt_template": "Apply ONLY this requested edit to index.html, keeping all existing assets and timing intact unless asked to change them. Follow HYPERFRAMES_RULES.md. Request: {brief}"
            },
            {
                "id": "verification_loop",
                "name": "2. HyperFrames Check",
                "type": "verify_and_heal",
                "max_retries": 2
            }
        ]
    },
    {
        "id": "full_production",
        "name": "Full Video Production Plan",
        "description": "End-to-end autonomous video creation: Storyboard -> Design System -> HTML Composition -> Self-Healing Gate",
        "stages": [
            {
                "id": "script_storyboard",
                "name": "1. Script & Narrative Direction",
                "target_file": "STORYBOARD.md",
                "prompt_template": "Read assets/manifest.json and write an energetic, high-retention 4-beat scene structure into STORYBOARD.md and dialogue into SCRIPT.md for this brief: {brief}"
            },
            {
                "id": "design_tokens",
                "name": "2. Brand Tokens & frame.md",
                "target_file": "frame.md",
                "prompt_template": "Define high-contrast brand color tokens, typography rules (type floor >= 28px), and GSAP easing rules in frame.md for: {brief}"
            },
            {
                "id": "composition",
                "name": "3. HyperFrames HTML/GSAP Scene Authoring",
                "target_file": "index.html",
                "prompt_template": "Read HYPERFRAMES_RULES.md, frame.md, STORYBOARD.md, and assets/manifest.json. Author index.html conforming strictly to the HyperFrames render contract. Ensure paused GSAP timeline on window.__timelines['main'], clip data-start/data-duration attributes, and initial opacity 0 for subsequent cuts."
            },
            {
                "id": "verification_loop",
                "name": "4. Quality Gate & Self-Healing Loop",
                "type": "verify_and_heal",
                "max_retries": 3
            }
        ]
    },
    {
        "id": "kinetic_typography",
        "name": "Kinetic Typography & Captions Plan",
        "description": "Layers synchronized kinetic typography captions and lower thirds around existing footage",
        "stages": [
            {
                "id": "captions_layering",
                "name": "1. Kinetic Overlay Authoring",
                "target_file": "index.html",
                "prompt_template": "Add dynamic kinetic typography headlines and captions into index.html using Track 0. Align every caption to the voiceover timestamps in SCRIPT.md with type floor >= 28px. Brief: {brief}"
            },
            {
                "id": "verification_loop",
                "name": "2. Quality Gate & Self-Healing Loop",
                "type": "verify_and_heal",
                "max_retries": 3
            }
        ]
    },
    {
        "id": "social_vertical",
        "name": "Social 9:16 Vertical Reflow Plan",
        "description": "Adapts an existing composition into vertical 1080x1920 with safe zones for TikTok/Reels/Shorts",
        "stages": [
            {
                "id": "reflow_vertical",
                "name": "1. Vertical Recomposition (9:16)",
                "target_file": "index.html",
                "prompt_template": "Update index.html root stage to 1080x1920 (9:16 aspect ratio). Reflow video elements and titles to respect vertical safe zones (top 15% and bottom 20% clear for social UI). Brief: {brief}"
            },
            {
                "id": "verification_loop",
                "name": "2. Quality Gate & Self-Healing Loop",
                "type": "verify_and_heal",
                "max_retries": 3
            }
        ]
    }
]

def get_plan_blueprints() -> List[Dict[str, Any]]:
    """Returns installable plan templates."""
    return PLAN_BLUEPRINTS

def get_blueprint_by_id(plan_id: str) -> Optional[Dict[str, Any]]:
    """Finds blueprint by ID."""
    return next((p for p in PLAN_BLUEPRINTS if p["id"] == plan_id), None)

def kill_active_plan_process(project_id: str) -> bool:
    """Kills any running agent/plan subprocess for the project."""
    return kill_project_process(project_id)


_ERROR_COUNT_RE = re.compile(r"\b([1-9]\d*)\s+error\(s\)", re.IGNORECASE)


def _check_failed(exit_code: int, output: str) -> bool:
    """Interprets `npx hyperframes check` output.

    The CLI can print a per-section "0 error(s)" line while the overall report
    still failed (StaticGuard/runtime errors), so an explicit non-zero error
    count or failure glyph always wins over exit code 0.
    """
    if exit_code != 0:
        return True
    if _ERROR_COUNT_RE.search(output or ""):
        return True
    return "✗" in (output or "") or "Invalid HyperFrame contract" in (output or "")


async def run_autonomous_plan_stream(
    project_id: str,
    plan_id: str,
    agent_id: str = "claude",
    brief: str = "Create a high-energy product launch video",
    custom_stages: Optional[List[Dict[str, Any]]] = None
) -> AsyncGenerator[Dict[str, Any], None]:
    """
    Executes a multi-stage CLI plan with live streaming events,
    automatic npx hyperframes check verification, self-healing diagnostic feedback loop,
    and Git checkpoint commits.
    """
    # Resolves existing (legacy or scoped) folders and scaffolds a missing one
    # instead of failing with "Project directory not found".
    proj_dir = ensure_project_workspace(project_id)
    if not os.path.isdir(proj_dir):
        yield {"type": "error", "message": f"Project directory not found: {project_id}"}
        return

    blueprint = get_blueprint_by_id(plan_id)
    stages = custom_stages or (blueprint["stages"] if blueprint else PLAN_BLUEPRINTS[0]["stages"])

    # Ensure manifest is fresh before plan starts
    generate_project_manifest(project_id)

    yield {
        "type": "plan_start",
        "plan_id": plan_id,
        "agent_id": agent_id,
        "stages_count": len(stages),
        "timestamp": int(time.time() * 1000)
    }

    for stage_idx, stage in enumerate(stages):
        stage_name = stage.get("name", f"Stage {stage_idx + 1}")
        stage_type = stage.get("type", "agent_step")

        yield {
            "type": "stage_start",
            "stage_index": stage_idx,
            "stage_name": stage_name,
            "stage_type": stage_type
        }

        # Handle Verification & Self-Healing Loop
        if stage_type == "verify_and_heal":
            max_retries = int(stage.get("max_retries", 3))
            passed = False
            last_report = ""

            for attempt in range(max_retries + 1):
                yield {
                    "type": "stdout",
                    "text": f"\n🔍 [Quality Gate] Running `npx hyperframes check` (Attempt {attempt + 1}/{max_retries + 1})...\n"
                }

                res = await run_command_async(
                    ["npx", "hyperframes", "check"],
                    cwd=proj_dir,
                    timeout=180,
                    project_id=project_id,
                )
                combined_report = f"{res.get('stdout', '')}\n{res.get('stderr', '')}".strip()
                check_failed = _check_failed(int(res.get("exit_code", -1)), combined_report)

                if not check_failed:
                    passed = True
                    yield {
                        "type": "stdout",
                        "text": "\n✨ [Quality Gate PASSED] HyperFrames check passed with 0 errors!\n"
                    }
                    # Create Git checkpoint commit
                    commit_hash = create_git_checkpoint(
                        project_id,
                        f"checkpoint({stage.get('id', 'verify')}): HyperFrames check passed (0 errors)"
                    )
                    yield {
                        "type": "checkpoint_created",
                        "commit_hash": commit_hash,
                        "message": "Quality gate passed and workspace checkpointed"
                    }
                    break
                else:
                    # Check failed: extract diagnostics
                    last_report = combined_report
                    yield {
                        "type": "stdout",
                        "text": f"\n⚠️ [Quality Gate Warning] Check reported issues:\n{combined_report[:800]}\n"
                    }

                    if attempt < max_retries:
                        yield {
                            "type": "stdout",
                            "text": f"\n🛠 [Self-Healing Loop] Prompting {agent_id} with diagnostic errors to fix autonomously...\n"
                        }
                        healing_prompt = (
                            f"You edited index.html, but `npx hyperframes check` reported the following contract errors:\n\n"
                            f"{combined_report[:1200]}\n\n"
                            f"Please inspect and fix index.html now. Remember: paused GSAP timeline on window.__timelines['main'], "
                            f"class='clip' with data-start and data-duration on every timed element, type floor >= 28px, "
                            f"and no audio-with-mute conflicts."
                        )
                        # Invoke agent to heal, streaming its output live.
                        try:
                            heal_cmd = _build_agent_cmd(agent_id, healing_prompt)
                        except FileNotFoundError as exc:
                            yield {"type": "error", "message": str(exc)}
                            break

                        async for event in stream_command(
                            heal_cmd, cwd=proj_dir, timeout=900, project_id=project_id
                        ):
                            if event.get("type") != "exit":
                                yield event

                        yield {
                            "type": "workspace_updated",
                            "project_id": project_id,
                            "source": "self_heal",
                        }
                    else:
                        yield {
                            "type": "stdout",
                            "text": f"\n❌ [Quality Gate] Exceeded maximum self-healing retries ({max_retries}). Continuing with warnings.\n"
                        }

            yield {
                "type": "stage_complete",
                "stage_index": stage_idx,
                "passed": passed,
                "report": last_report[:600]
            }

        else:
            # Standard Agent Execution Stage
            prompt_template = stage.get("prompt_template", "{brief}")
            stage_prompt = prompt_template.replace("{brief}", brief)

            yield {
                "type": "stdout",
                "text": f"\n🚀 [{agent_id.upper()}] Executing {stage_name}...\nPrompt: {stage_prompt[:200]}...\n"
            }

            exit_code: Optional[int] = None
            try:
                cmd = _build_agent_cmd(agent_id, stage_prompt)
            except FileNotFoundError as exc:
                yield {"type": "error", "message": str(exc)}
                return

            async for event in stream_command(cmd, cwd=proj_dir, timeout=900, project_id=project_id):
                if event.get("type") == "exit":
                    exit_code = int(event.get("exit_code", -1))
                else:
                    yield event

            if exit_code is None:
                yield {
                    "type": "error",
                    "message": f"Agent '{agent_id}' did not report an exit code.",
                }
                return

            # Create Git checkpoint after stage
            commit_hash = create_git_checkpoint(
                project_id,
                f"checkpoint({stage.get('id', 'step')}): completed {stage_name}"
            )

            # Update HANDOFF.md
            handoff = read_file(project_id, "HANDOFF.md") or ""
            entry = f"\n\n### Stage Completed: {stage_name} ({time.strftime('%Y-%m-%d %H:%M:%S')})\n"
            entry += f"- **Agent:** {agent_id}\n- **Checkpoint:** `{commit_hash or 'uncommitted'}`\n"
            write_file(project_id, "HANDOFF.md", handoff + entry)

            yield {
                "type": "stage_complete",
                "stage_index": stage_idx,
                "exit_code": exit_code,
                "commit_hash": commit_hash
            }
            yield {
                "type": "workspace_updated",
                "project_id": project_id,
                "source": "plan",
            }

    yield {
        "type": "plan_complete",
        "project_id": project_id,
        "plan_id": plan_id,
        "timestamp": int(time.time() * 1000)
    }

def _build_agent_cmd(agent_id: str, prompt: str) -> List[str]:
    """Constructs command arguments for the specified agent profile."""
    return build_agent_args(agent_id, prompt)
