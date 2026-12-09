ALTER TABLE "sender_ai_optout" DROP CONSTRAINT "sender_ai_optout_owner_pattern_unique";--> statement-breakpoint
ALTER TABLE "sender_ai_optout" ADD COLUMN "normalized_pattern" text;--> statement-breakpoint
-- Table had no API before STH-29. lower(sender_pattern) is a stable key for any
-- stray rows (no phone normalisation); case-variant duplicates would fail the
-- new unique constraint — acceptable for an empty/pre-API table.
UPDATE "sender_ai_optout" SET "normalized_pattern" = lower("sender_pattern") WHERE "normalized_pattern" IS NULL;--> statement-breakpoint
ALTER TABLE "sender_ai_optout" ALTER COLUMN "normalized_pattern" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "sender_ai_optout" ADD CONSTRAINT "sender_ai_optout_owner_normalized_unique" UNIQUE("owner_id","normalized_pattern");
