export {
  REDACT_MAX_INPUT_CHARS,
  REDACT_PLACEHOLDERS,
  ibanValid,
  luhnValid,
  redactForClassifier,
  type RedactPlaceholder,
} from "./redact.js";
export {
  AI_OPTOUT_DEFAULT_PHONE_REGION,
  MAX_AI_OPTOUT_PATTERN_LEN,
  MAX_AI_OPTOUTS_PER_OWNER,
  anyOptoutMatches,
  categorizeSender,
  isPhoneShaped,
  normalizeForOptoutMatch,
  normalizePhoneShaped,
  normalizeSenderForOptoutMatch,
  parseAiOptoutPattern,
  sanitizeSenderText,
  senderMatchesOptout,
  type ParsedAiOptoutPattern,
  type SenderCategory,
} from "./optout-pattern.js";
export {
  prepareForClassifier,
  type PrepareForClassifierReady,
  type PrepareForClassifierResult,
  type PrepareForClassifierSkip,
  type PreparedForAi,
} from "./prepare.js";
// `toPreparedForAi` stays module-private (STH-30 / #36); tests import from prepare.js.
export { AiOptoutError, type AiOptoutErrorCode, type AiOptoutFieldError } from "./errors.js";
export type { SenderAiOptout } from "./types.js";
