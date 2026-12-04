export type { ClaimSource, DropReason, StructureClaim, Verdict } from "./claims.ts";
export type {
  DensityCandidate, DensityRequest, InspectRequest, InspectVerdict,
  StructureRequest, TriageModel,
} from "./model.ts";
export type { IndexUnit, SpeechIndex, TopicRun, TrimCandidate } from "./speech-index.ts";
export type { CacheKeyParts } from "./cache.ts";
export type { InspectFlag, InspectOutcome } from "./inspect.ts";
export type { ReportInput } from "./report.ts";
export type { AnalysisUsage } from "./openai-triage.ts";
export type { VisualFlagCode, VisualSample, VisualUnitFlags } from "./visual.ts";
export type { Credentials } from "./credentials.ts";

export { acceptedDropIds, verifyClaims } from "./claims.ts";
export { OPENAI_ASSEMBLY_TEXT_BASE, OPENAI_ASSEMBLY_TEXT_EFFORT, OPENAI_ASSEMBLY_TEXT_MODEL, OPENAI_ASSEMBLY_TEXT_TIMEOUT_MS, OPENAI_ASSEMBLY_TEXT_TOTAL_TIMEOUT_MS, OPENAI_BASE, OPENAI_LEGACY_NOTICE, OPENAI_MISSING_NOTICE, OPENAI_TEXT_MODEL, OPENAI_VISUAL_BASE, OPENAI_VISUAL_MODEL, openAiKey, resolveAssemblyTextProvider, resolveOpenAi } from "./provider.ts";
export type { AssemblyTextProvider, AssemblyTextSelection, OpenAiSelection } from "./provider.ts";
export { readCredentials, writeCredentials, credentialsPath } from "./credentials.ts";
export { readAnalysisCredentials, createCredentialsReader } from "./analysis-credentials.ts";
export { mtimeCached } from "./config-cache.ts";
export type { AnalysisCredentials } from "./analysis-credentials.ts";
export { companyCredentialsFromEnv, envWithStoredTypeSafe, installCompanyCredentials, resolveTypeSafe, resolveVoiceIsolation, voiceIsolationAccess } from "./company-credentials.ts";
export { analysisClientOptions, assemblyTextClientOptions, createAnalysisClient, createVisualClient, visualClientOptions } from "./analysis-client.ts";
export { payloadProfile, payloadProfileKey } from "./payload-profile.ts";
export type { PayloadProfile } from "./payload-profile.ts";
export { isJsonFormatRejected, OpenAiCompatClient } from "./openai-compat.ts";
export { applyDensityBudget, DENSITY_INSTRUCTIONS } from "./density.ts";
export { base64Bytes, extractTriageFrames, MAX_TRIAGE_FRAMES, MAX_VIDEO_PAYLOAD_BYTES, OpenAiTriageModel, parseDensityCandidates, parseInspectVerdict, parseStructureClaims, readChoice, TRIAGE_FRAME_INTERVAL_SECONDS } from "./openai-triage.ts";
export type { TriageFrameExtractor, TriageFrames } from "./openai-triage.ts";
export { keepListFrom } from "./keeplist.ts";
export { FakeTriageModel } from "./model.ts";
export { applyInspect, flagsWithoutSubstitute, normalizeInspectVerdict } from "./inspect.ts";
export { buildUnitsBlock, INSPECT_INSTRUCTIONS, PROMPT_VERSION, STRUCTURE_INSTRUCTIONS } from "./prompt.ts";
export { renderReport } from "./report.ts";
export { cacheKey, providerIdentity, readCache, writeCache } from "./cache.ts";
export { looksLikeDeadAir, parseSpeechIndex, topicSpan, unitByIdOrThrow, unitsById } from "./speech-index.ts";
export {
  MOTOR_DUPLICATE_THRESHOLD,
  RESTATEMENT_THRESHOLD,
  SHORT_JACCARD_THRESHOLD,
  SHORT_UNIT_TOKEN_LIMIT,
  characterSimilarity,
  headOverlap,
  isRestatement,
  shortUnitSimilarity,
  similarity,
} from "./similarity.ts";
export { hasDirectorCue } from "./cues.ts";
export { MAX_INDEX_GAP, retakeClaims } from "./retakes.ts";
export { mechanicalClaims, mechanicalKeepList } from "./mechanical.ts";
export { buildEditCatalog, groupIndependentQuestions } from "./catalog.ts";
export type { CandidateKind, CatalogOptions, EditCandidate, EditCatalog, QuestionBatch, QuestionGroup } from "./catalog.ts";
export { CircuitBreaker, routeTriage } from "./routing.ts";
export type { FastDecision, RouteMode, RouteOptions, RouteResult } from "./routing.ts";
export { decideWithTypeSafe } from "./typesafe-decide.ts";
export type { TypeSafeDecideClient } from "./typesafe-decide.ts";
export {
  CRITICAL_CORPUS,
  DECISION_CATEGORIES,
  defaultCalibrationConfig,
  evaluateCase,
  humanLabelFromModels,
  proposalFromNoul,
  reportCalibration,
  runOfflineCalibration,
  routeCorpusCase,
} from "./calibration.ts";
export type {
  CalibrationCase,
  CalibrationConfig,
  CalibrationReport,
  CaseEvaluation,
  DecisionCategory,
  HumanLabel,
  MachineProposal,
  OutcomeKind,
  Split,
} from "./calibration.ts";
export {
  HAND_ON_FACE_AMBIGUOUS,
  HAND_ON_FACE_BAD,
  LOOKS_AWAY_AMBIGUOUS,
  LOOKS_AWAY_BAD,
  NO_FACE_AMBIGUOUS,
  NO_FACE_BAD,
  flagsFor,
  nearestSample,
  parseVisualIndex,
  sampleLooksBadAtJoin,
} from "./visual.ts";

export {
  classifyFillers, FILLER_AUTO_CATEGORIES, FILLER_CATEGORIES, FILLER_MECHANIC_VERSION, FILLER_MIN_GAP_SECONDS,
  FILLER_ANSWERS_PT, FILLER_TAGS_PT, FILLERS_AMBIGUOUS_PT, FILLERS_HARD_PT, FILLERS_UNIT_ONLY_PT,
  isFillerAligned, normalizeFillerText, opensWithFillerAnswer,
} from "./fillers.ts";
export type { FillerCandidate, FillerCategory, FillerFlow, FillerToken } from "./fillers.ts";
export {
  createFillerObserveClient, fillerNoteKey, FILLER_JEV_BATCH_SIZE, FILLER_JEV_MAX_PER_GENERATION,
  FILLER_JEV_QUESTION_VERSION, matchingFillerNote, publishFillerNotes, scoreAmbiguous,
} from "./fillers-observe.ts";
export type { FillerNote, FillerObserveClient, FillerObserveItem, FillerObserveResult } from "./fillers-observe.ts";
export {
  assertFillerGoldGate, evaluateFillerGold, fillerGoldGate, FILLER_NEGATIVE_CATEGORIES,
  isFillerCompatibilityCell, measureFillerGold, parseFillerGold,
} from "./filler-gold.ts";
export type {
  FillerGold, FillerGoldCell, FillerGoldEvaluation, FillerGoldGate, FillerGoldItem,
  FillerGoldMetrics, FillerNegativeCategory,
} from "./filler-gold.ts";
