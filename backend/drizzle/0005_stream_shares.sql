-- STH-69: stream_shares + grantee SECURITY DEFINER accessors (Phase 7).
-- No include_history / visible_from / mask_codes columns (Aviad 9 Dec).
-- No policy changes on streams, stream_membership, or messages.

CREATE TYPE "public"."share_status" AS ENUM('pending', 'active', 'declined', 'revoked');--> statement-breakpoint
CREATE TABLE "stream_shares" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"owner_id" uuid NOT NULL,
	"stream_id" uuid NOT NULL,
	"invitee_email" text NOT NULL,
	"grantee_id" uuid,
	"status" "share_status" DEFAULT 'pending' NOT NULL,
	"invited_at" timestamp with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp with time zone DEFAULT now() + interval '14 days' NOT NULL,
	"accepted_at" timestamp with time zone,
	"ended_at" timestamp with time zone,
	"ended_by" uuid,
	"last_read_at" timestamp with time zone,
	CONSTRAINT "stream_shares_active_requires_grantee" CHECK ("stream_shares"."status" <> 'active' OR "stream_shares"."grantee_id" IS NOT NULL)
);
--> statement-breakpoint
ALTER TABLE "stream_shares" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "stream_shares" ADD CONSTRAINT "stream_shares_owner_id_users_id_fk" FOREIGN KEY ("owner_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stream_shares" ADD CONSTRAINT "stream_shares_stream_id_streams_id_fk" FOREIGN KEY ("stream_id") REFERENCES "public"."streams"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stream_shares" ADD CONSTRAINT "stream_shares_grantee_id_users_id_fk" FOREIGN KEY ("grantee_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "stream_shares_stream_invitee_pending_active_unique" ON "stream_shares" USING btree ("stream_id","invitee_email") WHERE "stream_shares"."status" IN ('pending', 'active');--> statement-breakpoint
CREATE INDEX "idx_stream_shares_owner_stream" ON "stream_shares" USING btree ("owner_id","stream_id");--> statement-breakpoint
CREATE INDEX "idx_stream_shares_grantee_status" ON "stream_shares" USING btree ("grantee_id","status") WHERE "stream_shares"."grantee_id" IS NOT NULL;--> statement-breakpoint
CREATE POLICY "owner_isolation" ON "stream_shares" AS PERMISSIVE FOR ALL TO "sms_app" USING (owner_id = app.current_owner_id()) WITH CHECK (owner_id = app.current_owner_id());
--> statement-breakpoint
-- FORCE RLS: required for every owner_id table (Drizzle cannot emit this).
ALTER TABLE "stream_shares" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
-- Grantee-side: pending invites claimed by viewer + active shares.
CREATE OR REPLACE FUNCTION app.share_list_incoming(p_viewer uuid)
RETURNS TABLE (
  share_id uuid,
  stream_id uuid,
  stream_name text,
  status share_status,
  invited_at timestamptz,
  expires_at timestamptz,
  accepted_at timestamptz,
  owner_display_name text,
  owner_email text
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, app, pg_temp
AS $fn$
BEGIN
  RETURN QUERY
  SELECT
    ss.id,
    ss.stream_id,
    s.name,
    ss.status,
    ss.invited_at,
    ss.expires_at,
    ss.accepted_at,
    u.display_name,
    u.email
  FROM stream_shares ss
  JOIN streams s ON s.id = ss.stream_id
  JOIN users u ON u.id = ss.owner_id
  WHERE ss.grantee_id = p_viewer
    AND (
      (ss.status = 'pending' AND ss.expires_at > now())
      OR ss.status = 'active'
    )
  ORDER BY ss.invited_at DESC, ss.id DESC;
END;
$fn$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.share_list_incoming(uuid) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.share_list_incoming(uuid) TO sms_app;
--> statement-breakpoint
-- Active shares as stream-list entries for merging into GET /v1/streams.
CREATE OR REPLACE FUNCTION app.shared_stream_list(p_viewer uuid)
RETURNS TABLE (
  stream_id uuid,
  stream_name text,
  owner_display_name text,
  owner_email text,
  share_id uuid,
  accepted_at timestamptz
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, app, pg_temp
AS $fn$
BEGIN
  RETURN QUERY
  SELECT
    ss.stream_id,
    s.name,
    u.display_name,
    u.email,
    ss.id,
    ss.accepted_at
  FROM stream_shares ss
  JOIN streams s ON s.id = ss.stream_id
  JOIN users u ON u.id = ss.owner_id
  WHERE ss.grantee_id = p_viewer
    AND ss.status = 'active'
  ORDER BY ss.accepted_at DESC NULLS LAST, ss.id DESC;
END;
$fn$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.shared_stream_list(uuid) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.shared_stream_list(uuid) TO sms_app;
--> statement-breakpoint
-- Accept or decline a pending, non-expired invite claimed by the viewer.
CREATE OR REPLACE FUNCTION app.share_respond(p_viewer uuid, p_share_id uuid, p_accept boolean)
RETURNS TABLE (
  share_id uuid,
  stream_id uuid,
  status share_status,
  accepted_at timestamptz,
  ended_at timestamptz
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, app, pg_temp
AS $fn$
BEGIN
  RETURN QUERY
  UPDATE stream_shares ss
  SET
    status = CASE WHEN p_accept THEN 'active'::share_status ELSE 'declined'::share_status END,
    accepted_at = CASE WHEN p_accept THEN now() ELSE ss.accepted_at END,
    ended_at = CASE WHEN p_accept THEN NULL ELSE now() END,
    ended_by = CASE WHEN p_accept THEN NULL ELSE p_viewer END
  WHERE ss.id = p_share_id
    AND ss.grantee_id = p_viewer
    AND ss.status = 'pending'
    AND ss.expires_at > now()
    AND (NOT p_accept OR ss.grantee_id IS NOT NULL)
  RETURNING ss.id, ss.stream_id, ss.status, ss.accepted_at, ss.ended_at;
END;
$fn$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.share_respond(uuid, uuid, boolean) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.share_respond(uuid, uuid, boolean) TO sms_app;
--> statement-breakpoint
-- Grantee leaves an active share (status → revoked).
CREATE OR REPLACE FUNCTION app.share_leave(p_viewer uuid, p_share_id uuid)
RETURNS TABLE (
  share_id uuid,
  stream_id uuid,
  status share_status,
  ended_at timestamptz
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, app, pg_temp
AS $fn$
BEGIN
  RETURN QUERY
  UPDATE stream_shares ss
  SET
    status = 'revoked'::share_status,
    ended_at = now(),
    ended_by = p_viewer
  WHERE ss.id = p_share_id
    AND ss.grantee_id = p_viewer
    AND ss.status = 'active'
  RETURNING ss.id, ss.stream_id, ss.status, ss.ended_at;
END;
$fn$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.share_leave(uuid, uuid) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.share_leave(uuid, uuid) TO sms_app;
--> statement-breakpoint
-- At login: bind pending invites whose invitee_email matches account email.
CREATE OR REPLACE FUNCTION app.claim_pending_shares(p_viewer uuid, p_account_email text)
RETURNS TABLE (
  share_id uuid,
  stream_id uuid,
  invited_at timestamptz,
  expires_at timestamptz
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, app, pg_temp
AS $fn$
BEGIN
  RETURN QUERY
  UPDATE stream_shares ss
  SET grantee_id = p_viewer
  WHERE ss.status = 'pending'
    AND ss.grantee_id IS NULL
    AND ss.expires_at > now()
    AND lower(ss.invitee_email) = lower(p_account_email)
  RETURNING ss.id, ss.stream_id, ss.invited_at, ss.expires_at;
END;
$fn$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.claim_pending_shares(uuid, text) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.claim_pending_shares(uuid, text) TO sms_app;
--> statement-breakpoint
-- Sole cross-tenant message read. Requires an active share for the viewer.
-- Mirrors GET /v1/streams/{id}/messages order modes (STH-80):
--   order=received_at → (received_at, id) DESC keyset via p_cursor_t / p_cursor_id
--   order=sequence    → membership_seq ASC resume via p_after_seq (exclusive)
-- Returns whitelisted columns + owner_id (decrypt) + membership_seq.
-- Writes share.read audit and bumps last_read_at in the same transaction.
-- When access is denied, returns zero rows and writes nothing.
-- Caller must validate p_order / p_limit (never pass user input unchecked).
CREATE OR REPLACE FUNCTION app.shared_stream_page(
  p_viewer uuid,
  p_stream_id uuid,
  p_limit integer,
  p_order text,
  p_cursor_t bigint,
  p_cursor_id uuid,
  p_after_seq bigint,
  p_ip inet
)
RETURNS TABLE (
  id uuid,
  sender text,
  body_ciphertext bytea,
  received_at timestamptz,
  received_at_us bigint,
  direction message_direction,
  device_id uuid,
  device_msg_id varchar,
  owner_id uuid,
  membership_seq bigint
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, app, pg_temp
AS $fn$
DECLARE
  v_share_id uuid;
  v_owner_id uuid;
  v_count integer := 0;
  r RECORD;
BEGIN
  SELECT ss.id, ss.owner_id
  INTO v_share_id, v_owner_id
  FROM stream_shares ss
  WHERE ss.stream_id = p_stream_id
    AND ss.grantee_id = p_viewer
    AND ss.status = 'active';

  IF v_share_id IS NULL THEN
    RETURN;
  END IF;

  IF p_order = 'sequence' THEN
    FOR r IN
      SELECT
        m.id AS id,
        m.sender AS sender,
        m.body_ciphertext AS body_ciphertext,
        m.received_at AS received_at,
        (EXTRACT(EPOCH FROM m.received_at) * 1000000)::bigint AS received_at_us,
        m.direction AS direction,
        m.device_id AS device_id,
        m.device_msg_id AS device_msg_id,
        m.owner_id AS owner_id,
        sm.membership_seq AS membership_seq
      FROM stream_membership sm
      INNER JOIN messages m ON m.id = sm.message_id
      WHERE sm.stream_id = p_stream_id
        AND sm.owner_id = v_owner_id
        AND m.owner_id = v_owner_id
        AND sm.membership_seq > COALESCE(p_after_seq, 0)
      ORDER BY sm.membership_seq ASC
      LIMIT p_limit
    LOOP
      v_count := v_count + 1;
      id := r.id;
      sender := r.sender;
      body_ciphertext := r.body_ciphertext;
      received_at := r.received_at;
      received_at_us := r.received_at_us;
      direction := r.direction;
      device_id := r.device_id;
      device_msg_id := r.device_msg_id;
      owner_id := r.owner_id;
      membership_seq := r.membership_seq;
      RETURN NEXT;
    END LOOP;
  ELSE
    FOR r IN
      SELECT
        m.id AS id,
        m.sender AS sender,
        m.body_ciphertext AS body_ciphertext,
        m.received_at AS received_at,
        (EXTRACT(EPOCH FROM m.received_at) * 1000000)::bigint AS received_at_us,
        m.direction AS direction,
        m.device_id AS device_id,
        m.device_msg_id AS device_msg_id,
        m.owner_id AS owner_id,
        sm.membership_seq AS membership_seq
      FROM stream_membership sm
      INNER JOIN messages m ON m.id = sm.message_id
      WHERE sm.stream_id = p_stream_id
        AND sm.owner_id = v_owner_id
        AND m.owner_id = v_owner_id
        AND (
          p_cursor_t IS NULL
          OR (m.received_at, m.id) < (
            'epoch'::timestamptz + p_cursor_t * interval '1 microsecond',
            p_cursor_id
          )
        )
      ORDER BY m.received_at DESC, m.id DESC
      LIMIT p_limit
    LOOP
      v_count := v_count + 1;
      id := r.id;
      sender := r.sender;
      body_ciphertext := r.body_ciphertext;
      received_at := r.received_at;
      received_at_us := r.received_at_us;
      direction := r.direction;
      device_id := r.device_id;
      device_msg_id := r.device_msg_id;
      owner_id := r.owner_id;
      membership_seq := r.membership_seq;
      RETURN NEXT;
    END LOOP;
  END IF;

  -- Qualify stream_shares.id: RETURNS TABLE exposes an `id` OUT variable.
  UPDATE stream_shares ss
  SET last_read_at = now()
  WHERE ss.id = v_share_id;

  INSERT INTO audit_log (
    owner_id, actor_type, actor_id, action, stream_id, message_count, ip
  ) VALUES (
    v_owner_id, 'user', p_viewer, 'share.read', p_stream_id, v_count, p_ip
  );
END;
$fn$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.shared_stream_page(uuid, uuid, integer, text, bigint, uuid, bigint, inet) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.shared_stream_page(uuid, uuid, integer, text, bigint, uuid, bigint, inet) TO sms_app;
