import { useState, type FormEvent } from "react";
import { useActionData, useNavigation } from "react-router-dom";
import type { OwnerDevice, PreviewStreamResponse, Stream } from "../../api/types";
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
import { conditionsRequiredMessage, hasIncompleteRules } from "../rules";
import { draftFromStream, type StreamDraft } from "../stream-body";
import { useStreamDraft } from "../use-stream-draft";
import { useStreamPreview } from "../use-stream-preview";
import { useSaveStream } from "../use-save-stream";
import { BuilderErrors } from "./BuilderErrors";
import { SharedRulesBanner } from "./SharedRulesBanner";
import { RuleBudgetHint } from "./RuleBudgetHint";
import { RootRuleGroup } from "./RuleGroupEditor";
import { StreamModeField } from "./StreamModeField";
import { StreamNameField } from "./StreamNameField";
import { StreamPreviewPanel } from "./StreamPreviewPanel";

type Props = {
  stream: Stream | null;
  devices: OwnerDevice[];
  initialPreview: PreviewStreamResponse | null;
  /** Active shares of the stream being edited; `null` when sharing is off or unknown. */
  activeShareCount?: number | null;
  aiEnabled?: boolean;
};

export function StreamBuilderForm({
  stream,
  devices,
  initialPreview,
  activeShareCount = null,
  aiEnabled = config.streamsAiEnabled,
}: Props) {
  const [submittedDraft, setSubmittedDraft] = useState<StreamDraft | null>(null);
  const [triedToSave, setTriedToSave] = useState(false);
  const preview = useStreamPreview(initialPreview);
  const [draft, editDraft] = useStreamDraft(() => draftFromStream(stream), preview.schedulePreview);
  const saveStream = useSaveStream(stream);
  const actionData = useActionData() as StreamActionFailure | undefined;
  const saving = useNavigation().state !== "idle";
  const [initialRules] = useState(draft.rules);

  // A failed save only describes the draft that was submitted, not later edits.
  const saveFailure = submittedDraft === draft ? actionData : undefined;
  const allErrors = mergeFieldErrors(preview.state.errors, saveFailure?.errors ?? []);
  const errorMap = groupFieldErrors(allErrors);

  const editor: RuleEditorValue = {
    rules: draft.rules,
    errors: errorMap,
    devices,
    updateRules: (update) => editDraft((current) => ({ rules: update(current.rules) })),
  };

  // The API rejects an empty rule set for rules/hybrid streams. Show why only after the user
  // tried to save or edited the rules, so a fresh form is not red.
  const missingConditions = conditionsRequiredMessage(draft.mode, draft.rules);
  const rulesTouched = draft.rules !== initialRules;
  const requiredMessage = triedToSave || rulesTouched ? missingConditions : null;

  const onSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (missingConditions) {
      setTriedToSave(true);
      return;
    }
    setSubmittedDraft(draft);
    saveStream(draft);
  };

  const canSave = draft.name.trim().length > 0 && !hasIncompleteRules(draft.rules) && !saving;

  return (
    <div className="builder">
      <form className="builder-form" onSubmit={onSubmit} noValidate>
        <SharedRulesBanner activeCount={activeShareCount} />
        <BuilderErrors
          message={saveFailure?.error ?? null}
          unplaced={unplacedErrors(allErrors, draft.rules)}
        />
        <StreamNameField
          value={draft.name}
          messages={errorsAt(errorMap, NAME_PATH)}
          onChange={(name) => editDraft({ name })}
        />
        <StreamModeField
          mode={draft.mode}
          aiEnabled={aiEnabled}
          onChange={(mode) => editDraft({ mode })}
        />
        <fieldset className="builder-rules">
          <legend>Conditions</legend>
          <RuleEditorContext.Provider value={editor}>
            <RootRuleGroup rules={draft.rules} requiredMessage={requiredMessage} />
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
