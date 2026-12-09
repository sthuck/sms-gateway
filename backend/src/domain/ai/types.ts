export type SenderAiOptout = {
  id: string;
  ownerId: string;
  /** Owner-entered pattern (may include trailing `*`). */
  pattern: string;
  /** Normalised match key (E.164 / lowercase; trailing `*` for prefix). */
  normalized: string;
  createdAt: Date;
};
