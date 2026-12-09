import { useState, type FormEvent } from "react";
import { useActionData, useNavigation } from "react-router-dom";
import type { OwnerDevice, PreviewStreamResponse, Stream, StreamMode } from "../../api/types";
import { config } from "../../config";
import {
  errorsAt,
  groupFieldErrors,
  mergeFieldErrors,
  NAME_PATH,
  unplacedErrors,
} from "../error-paths";
import type { StreamActionFailure } from "../loaders";
import { RuleEditorContext, type RuleEditorValue } from "../rule-editor-context";
import { hasIncompleteRules } from "../rules";
import { draftFromStream, type StreamDraft } from "../stream-body";
import { useStreamPreview } from "../use-stream-preview";
import { useSaveStream } from "../use-save-stream";
import { BuilderErrors } from "./BuilderErrors";
import { RuleBudgetHint } from "./RuleBudgetHint";
import { RootRuleGroup } from "./RuleGroupEditor";
import { StreamModeField } from "./StreamModeField";
import { StreamNameField } from "./StreamNameField";
import { StreamPreviewPanel } from "./StreamPreviewPanel";

type Props = {
  stream: Stream | null;
  devices: OwnerDevice[];
  initialPreview: PreviewStreamResponse | null;
  aiEnabled?: boolean;
};

export function StreamBuilderForm({
  stream,
  devices,
  initialPreview,
  aiEnabled = config.streamsAiEnabled,
}: Props) {
  const [draft, setDraft] = useState<StreamDraft>(() => draftFromStream(stream));
  const [submittedDraft, setSubmittedDraft] = useState<StreamDraft | null>(null);
  const preview = useStreamPreview(initialPreview);
  const saveStream = useSaveStream(stream);
  const actionData = useActionData() as StreamActionFailure | undefined;
  const saving = useNavigation().state !== "idle";

  // A failed save only describes the draft that was submitted, not later edits.
  const saveFailure = submittedDraft === draft ? actionData : undefined;
  const allErrors = mergeFieldErrors(preview.state.errors, saveFailure?.errors ?? []);
  const errorMap = groupFieldErrors(allErrors);

  const editRules = (rules: StreamDraft["rules"]) => {
    const next = { ...draft, rules };
    setDraft(next);
    preview.schedulePreview(next);
  };
  const editMode = (mode: StreamMode) => {
    const next = { ...draft, mode };
    setDraft(next);
    preview.schedulePreview(next);
  };

  const editor: RuleEditorValue = {
    rules: draft.rules,
    errors: errorMap,
    devices,
    onRulesChange: editRules,
  };

  const onSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setSubmittedDraft(draft);
    saveStream(draft);
  };

  const canSave = draft.name.trim().length > 0 && !hasIncompleteRules(draft.rules) && !saving;

  return (
    <div ref={preview.cancelOnUnmountRef} className="builder">
      <form className="builder-form" onSubmit={onSubmit} noValidate>
        <BuilderErrors
          message={saveFailure?.error ?? null}
          unplaced={unplacedErrors(allErrors, draft.rules)}
        />
        <StreamNameField
          value={draft.name}
          messages={errorsAt(errorMap, NAME_PATH)}
          onChange={(name) => setDraft({ ...draft, name })}
        />
        <StreamModeField mode={draft.mode} aiEnabled={aiEnabled} onChange={editMode} />
        <fieldset className="builder-rules">
          <legend>Conditions</legend>
          <RuleEditorContext.Provider value={editor}>
            <RootRuleGroup rules={draft.rules} />
          </RuleEditorContext.Provider>
          <RuleBudgetHint rules={draft.rules} />
        </fieldset>
        <div className="builder-actions">
          <button type="submit" className="btn btn-primary" disabled={!canSave}>
            {saving ? "Saving…" : stream ? "Save changes" : "Create stream"}
          </button>
        </div>
      </form>
      <StreamPreviewPanel state={preview.state} />
    </div>
  );
}
