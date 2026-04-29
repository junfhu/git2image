# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Overview

AI视频编辑器 (AI Video Editor). A web app that uploads videos, transcribes audio with Whisper, auto-generates styled video segments with prompts, synthesizes voice with VoxCPM, and renders final videos using Remotion.

## Tech Stack

- **Frontend**: React 18 + Vite + react-router-dom. Built to `dist/`.
- **Backend**: Express monolith in `server.cjs`.
- **Renderer**: Remotion 4 (`template/` directory).
- **External tools**: `ffmpeg`/`ffprobe`, OpenAI Whisper CLI, VoxCPM (conda env).

## Common Commands

| Command | Purpose |
|---------|---------|
| `npm run dev` | Runs Vite dev server (port 5173) + Express server (port 3000) with nodemon via `concurrently`. |
| `npm start` | Runs production Express server (port 3000). Serves built `dist/` and API. |
| `npm run build` | Builds frontend to `dist/` using Vite. |

There is currently no test suite or linter configured.

## Architecture

### Request Flow

1. **Upload** (`/api/upload`): User uploads a video. Backend saves it to `uploads/`, creates a project directory under `projects/<uuid>/`, and kicks off async `analyzeVideo()`.
2. **Analysis** (`analyzeVideo` in `server.cjs`): Runs `ffprobe` for metadata, `ffmpeg` for frame extraction (0.5 fps, 480px width) and audio extraction, then `whisper` (small model, Chinese) for transcription. Segments are smart-grouped by pauses and semantic starters, and each gets an auto-generated prompt/effect.
3. **Voice** (`/api/projects/:id/voice-all`): Generates `.wav` files per segment using VoxCPM TTS. Saves to project dir.
4. **Preview/Render** (`/api/projects/:id/preview` or `/render`): Copies `template/` into `projects/<uuid>/remotion/`, generates `src/constants.ts` and `src/VideoComposition.tsx` dynamically based on segment config, copies voice/keyframe assets into `public/`, then spawns `npx remotion render`.
5. **Status**: Frontend polls `/api/projects/:id/status` which reads `progress.json` and `config.json` from the project directory.

### Key Directories

- `src/`: React frontend. `App.jsx` has two routes: `/` (UploadPage) and `/editor/:projectId` (EditorPage). `api.js` wraps all fetch calls.
- `server.cjs`: Single-file Express backend. Contains all API routes, video analysis, voice generation, Remotion build logic, and progress tracking.
- `template/`: Base Remotion project. `src/index.tsx` registers the composition. `src/VideoComposition.tsx` is the static template source; it is not used directly at runtime. The real composition is generated into each project's `remotion/src/VideoComposition.tsx`.
- `projects/<uuid>/`: Per-project data. Contains `config.json` (source of truth for project state), `progress.json`, `input.mp4`, `frames/`, `voice_seg_N.wav`, and `remotion/` (copied template with generated code).
- `uploads/`: Raw uploaded video files.
- `dist/`: Vite build output. Served by Express in production.

### Effect System

Effects are rule-selected in `pickEffectByContent()` (`server.cjs:183`):
- `glitch-title`: First/last segments, exclamations, strong words, short text.
- `code-block`: Action/tutorial steps.
- `highlight`: Emphasis, comparisons, questions.
- `content-card`: Default for lists or longer text.
- `image-show`: Selected when keyframe display is primary.

The effect determines which generated TSX component is used in `VideoComposition.tsx`.

### Dynamic Code Generation

`generateCompositionCode()` (`server.cjs:623`) builds the entire `VideoComposition.tsx` as a string. It maps segments to:
- `Sequence` wrappers with per-segment timing
- Visual components (`GlitchTitle`, `HighlightPulse`, `CodeBlock`, `ContentCard`)
- `Audio` elements for voice files
- `Subtitle`, `StepIndicator`, `ShockwaveRing`, `KeyFrameImage`

Font sizes and layout constants adapt based on portrait vs landscape orientation.

### Important External Paths (Hardcoded)

- VoxCPM Python: `/home/ppcorn/miniconda3/envs/voxcpm/bin/python`
- VoxCPM model: `/home/ppcorn/voxcpm/pretrained_models/VoxCPM2`
- Reference audio for TTS: `/home/ppcorn/qwen3tts/hjf_test.wav`
- Whisper CLI must be available on PATH.

### State Management

No global state library. Frontend holds project state in `EditorPage` local state and persists via `POST /api/projects/:id`. Backend state is the filesystem: `config.json` is the source of truth for project configuration, and `progress.json` tracks transient operation status.
