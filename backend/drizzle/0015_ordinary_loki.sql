-- STH-112: drop redundant non-unique index. UNIQUE (stream_id, membership_seq)
-- already backs order=sequence keyset seeks (same btree leading columns).
DROP INDEX IF EXISTS "idx_stream_membership_stream_seq";
