-- STH-80: commit-ordered membership_seq for stream resume cursors.
--
-- A plain BIGSERIAL is NOT commit-ordered: two writers can allocate 11 and 12,
-- then commit 12 before 11, so a reader that already resumed past 12 skips 11
-- forever. Instead each stream holds last_membership_seq; writers allocate with
--   UPDATE streams SET last_membership_seq = last_membership_seq + $n
--   WHERE id = $1 RETURNING last_membership_seq
-- inside the same transaction that inserts membership rows. The row lock
-- serializes concurrent writers per stream until commit, so a seq becomes
-- visible to readers only after the allocating transaction commits — and any
-- seq allocated earlier by a still-open txn is not yet visible either.

ALTER TABLE "streams" ADD COLUMN "last_membership_seq" bigint DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "streams" ADD CONSTRAINT "streams_last_membership_seq_nonneg" CHECK ("streams"."last_membership_seq" >= 0);--> statement-breakpoint
ALTER TABLE "stream_membership" ADD COLUMN "membership_seq" bigint;--> statement-breakpoint
-- Deterministic backfill for existing rows (created_at, message_id).
WITH ranked AS (
  SELECT
    stream_id,
    message_id,
    ROW_NUMBER() OVER (
      PARTITION BY stream_id
      ORDER BY created_at ASC, message_id ASC
    ) AS seq
  FROM stream_membership
)
UPDATE stream_membership sm
SET membership_seq = ranked.seq
FROM ranked
WHERE sm.stream_id = ranked.stream_id
  AND sm.message_id = ranked.message_id;--> statement-breakpoint
UPDATE streams s
SET last_membership_seq = COALESCE((
  SELECT MAX(sm.membership_seq) FROM stream_membership sm WHERE sm.stream_id = s.id
), 0);--> statement-breakpoint
ALTER TABLE "stream_membership" ALTER COLUMN "membership_seq" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "stream_membership" ADD CONSTRAINT "stream_membership_seq_positive" CHECK ("stream_membership"."membership_seq" >= 1);--> statement-breakpoint
ALTER TABLE "stream_membership" ADD CONSTRAINT "stream_membership_stream_seq_unique" UNIQUE("stream_id","membership_seq");--> statement-breakpoint
CREATE INDEX "idx_stream_membership_stream_seq" ON "stream_membership" USING btree ("stream_id","membership_seq");
