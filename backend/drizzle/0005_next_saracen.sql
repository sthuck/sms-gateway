-- STH-80 follow-up: UNIQUE (stream_id, membership_seq) already backs
-- order=sequence seeks; drop the redundant secondary index from 0004.
DROP INDEX IF EXISTS "idx_stream_membership_stream_seq";
