import type { ProjectLifecycle } from "../project-lifecycle.ts";
import type { Recipe } from "../templates/types.ts";
import type { FillerCategory } from "@decupa/triage";
import type { VoiceReference } from "../voice-reference.ts";
export type Rate = { num: number; den: number };

export type SourceTimecode = {
  raw: string;
  frames: number | null;
  dropFrame: boolean;
};

export type Source = {
  id: string;
  path: string;
  sha256: string;
  durationSeconds: number;
  hasVideo: boolean;
  hasAudio: boolean;
  fps: Rate | null;
  width: number | null;
  height: number | null;
  role: "speech" | "support" | "both";
  included: boolean;
  name: string;
  size?: number;
  mtimeMs?: number;
  timecode?: SourceTimecode | null;
  rotation?: number | null;
};

export type Clip = {
  id: string;
  sceneId: string;
  sourceId: string;
  sourceStartSeconds: number;
  startFrame: number;
  durationFrames: number;
};

export type Track = { kind: "Video" | "Audio"; name: string; clips: Clip[] };

export type Assembly = {
  version: 1;
  revision: number;
  name: string;
  fps: Rate;
  width: number;
  height: number;
  canvasSourceId?: string | null;
  canvasManual?: boolean;
  rhythmProfile?: string | null;
  sources: Source[];
  tracks: Track[];
};

export type Span = {
  id: string;
  sourceId: string;
  start: number;
  end: number;
  text: string;
};

export type VisualSpan = Span & {
  confidence: "observed" | "uncertain" | "unavailable";
  tags: string[];
};

export type AnimationNote = {
  id: string; description: string; destination: "Resolve" | "After Effects";
  reference?: {templateId:string; revision:number; start:number; end:number};
};

export type Scene = {
  animationNotes?: AnimationNote[];
  id: string;
  objective: string;
  rationale: string;
  speechIds: string[];
  takes: SpeechTake[];
  visualEvidenceIds: string[];
  support: { visualId: string; offsetFrames: number; durationFrames: number }[];
  gaps: string[];
};

export type EditAction =
  | { type: "set-support"; sceneId: string; support: Scene["support"] }
  | { type: "remove" | "restore" | "protect" | "unprotect"; sceneId: string; takeId: string; wordIds: string[] }
  | { type: "correct"; sourceId: string; start: number; end: number; text: string }
  | { type: "include"; sceneId: string; sourceId: string; wordIds: string[] }
  | { type: "move-scene"; sceneId: string; direction: "up" | "down" }
  | { type: "reorder-scenes"; order: string[] }
  | { type: "delete-scene"; sceneId: string };

export type SourceRange = { start: number; end: number };

export type FillerCut = {
  generation?: string;
  wordIds: string[]; wordTexts: string[];
  category: FillerCategory; rule: string; origin: "auto" | "user";
  effective: SourceRange[];
};

export type Word = SourceRange & {
  id: string;
  sourceId: string;
  text: string;
  confidence: number | null;
  cutStart?: number;
  cutEnd?: number;
};

export type SpeechTake = SourceRange & {
  id: string;
  sourceId: string;
  speechId: string | null;
  removed: SourceRange[];
  protected: SourceRange[];
  rhythm?: { profile: string; removed: SourceRange[] };
  fillers?: { cuts: FillerCut[] };
};

export type TextCorrection = SourceRange & {
  id: string;
  sourceId: string;
  text: string;
  status: "pending" | "aligned" | "error";
  words: Word[];
  error?: string;
};

export type StageState = "pending" | "running" | "ready" | "error";

export type Preparation = {
  id: string;
  revision: number;
  mode: "prepare" | "adjust" | "preview";
  request: string;
  status: "running" | "attention" | "interrupted" | "cancelled" | "ready";
  stage: "media" | "audio" | "visual" | "proposal" | "preview";
  sources: Record<string, { media: StageState; audio: StageState; visual: StageState; error?: string }>;
  error?: string;
  note?: string;
};

export type VisualCoverage = {
  requested: SourceRange[];
  returned: SourceRange[];
  missing: SourceRange[];
};

export type Analysis = {
  sourceId: string;
  key: string;
  speech: Span[];
  visual: VisualSpan[];
  status: "ready" | "partial" | "error";
  error?: string;
  words: Word[];
  wordsStatus: "ready" | "missing";
  visualCoverage: VisualCoverage;
  retainedVisualIds?: string[];
  voiceReference?: VoiceReference;
};

export type DecisionReport = {
  mode: "off" | "observe" | "hybrid";
  status: "not-run" | "completed" | "fallback";
  model: string | null;
  elapsedMs: number;
  reason?: string;
  cuts: {id:string; sceneId:string; takeId:string; applied:boolean; score:number|null}[];
  supports?: {sceneId:string; candidateId:string|null; outcome:"selected"|"none"|"fallback"; reason:string}[];
};

export type TemplateReport = {ruleId:string;status:"applied"|"adapted"|"unavailable";reason:string;sceneIds?:string[]}[];

export type Proposal = {
  template?: Recipe | null;
  templateReport?: TemplateReport;
  decisionReport?: DecisionReport;
  id: string;
  baseRevision: number;
  scenes: Scene[];
  changedSceneIds: string[];
  explanation: string;
};

export type PreviewArtifact = {
  revision: number;
  assemblySha256: string;
  relativePath: string;
  sha256: string;
};

export type Project = {
  lifecycle?: ProjectLifecycle;
  fillerExceptions?: { wordId: string; text: string }[];
  template?: Recipe | null;
  templateReport?: TemplateReport;
  version: 2;
  id: string;
  revision: number;
  input: { kind: "script" | "brief"; text: string; targetSeconds: number };
  assembly: Assembly;
  scenes: Scene[];
  analyses: Analysis[];
  proposal: Proposal | null;
  previewRevision: number | null;
  finalApprovedRevision: number | null;
  blockedOutputRevisions?: Record<number, string>;
  corrections: TextCorrection[];
  preparation: Preparation | null;
  permissions: { model: boolean; visual: boolean };
  previewArtifact: PreviewArtifact | null;
  undo?: UndoStack;
  preparedRevision?: number;
};

export type UndoStep = { revision: number; label: string };

export type UndoStack = { head: number; steps: UndoStep[]; redo?: UndoStep[] };

export type LegacyAnalysis = {
  sourceId: string;
  key: string;
  speech: Span[];
  visual: VisualSpan[];
  status: "ready" | "partial" | "error";
  error?: string;
};

export type LegacyScene = Omit<Scene, "takes" | "visualEvidenceIds">;

export type LegacyProject = {
  version: 1;
  id: string;
  revision: number;
  input: { kind: "script" | "brief"; text: string; targetSeconds: number };
  assembly: Omit<Assembly, "sources"> & { sources: Omit<Source, "included">[] };
  scenes: LegacyScene[];
  analyses: LegacyAnalysis[];
  proposal: Proposal | null;
  structureApprovedRevision: number | null;
  previewRevision: number | null;
  finalApprovedRevision: number | null;
};
