export * from "./api";
export * from "./local";
export * from "./remote";
export { asAuthor, currentAuthor } from "./author";
export { UsageCounts, type UsageDay } from "./usage";
export { redactor, type DiagnosticsExtra } from "./diagnostics";
export { findDropped, importDropped } from "./dropped";
export { LOCK_FILE, lockOwner, ProjectLockedError, projectName, readProject, writeProject, type Owner } from "./persist";
export { summarizeReport } from "@beacon/camtasia";
export { askOwner, CONTROL_SOCKET, DEFAULT_SOCKET, serveControl, serveCore, type ControlHandlers, type CoreServer } from "./socket";
export {
  agentName,
  chordOf,
  enginePlacement,
  fitPercent,
  formatIssues,
  fpsRational,
  jsonSchemaOf,
  keyOfCode,
  isAudioFormat,
  isImageFormat,
  KeysSchema,
  keysLabel,
  locateTrack,
  menuKey,
  MODIFIERS,
  nestedOf,
  placeCanvas,
  projectDuration,
  SECTION_COLORS,
  SETTINGS_TABS,
  SettingsPatchSchema,
  syncKey,
  ticksToSeconds,
  UI_DIALOGS,
  VideoEncodingSchema,
  walkClips,
  type Keys,
  type ShortcutInfo,
} from "@beacon/model";
export { captureWindow, focusPage, silent, windowNumber, type DroppedFile } from "@beacon/media";
export type { LiveView, ViewTarget } from "@beacon/render";
export { samplePictures } from "./transition-preview";
