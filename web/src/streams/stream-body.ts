import type {
  CreateStreamRequest,
  PatchStreamRequest,
  PreviewStreamRequest,
  Stream,
  StreamMode,
  StreamRule,
} from "../api/types";
import { rulesEqual, serializeRules } from "./rules";

export type StreamDraft = {
  name: string;
  mode: StreamMode;
  rules: StreamRule[];
};

export function draftFromStream(stream: Stream | null): StreamDraft {
  return {
    name: stream?.name ?? "",
    mode: stream?.mode ?? "rules",
    rules: stream?.rules_json ?? [],
  };
}

export function buildCreateBody(draft: StreamDraft): CreateStreamRequest {
  return {
    name: draft.name.trim(),
    mode: draft.mode,
    rules_json: serializeRules(draft.rules),
  };
}

/** Only changed fields, so a name-only edit does not bump the definition version. */
export function buildPatchBody(original: Stream, draft: StreamDraft): PatchStreamRequest {
  const patch: PatchStreamRequest = {};
  const name = draft.name.trim();
  if (name !== original.name) patch.name = name;
  if (draft.mode !== original.mode) patch.mode = draft.mode;
  if (!rulesEqual(draft.rules, original.rules_json)) patch.rules_json = serializeRules(draft.rules);
  return patch;
}

export function buildPreviewBody(draft: StreamDraft, limit: number): PreviewStreamRequest {
  return { mode: draft.mode, rules_json: serializeRules(draft.rules), limit };
}
