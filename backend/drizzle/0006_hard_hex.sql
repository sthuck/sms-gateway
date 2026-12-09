-- STH-69 follow-up / STH-83: share↔stream owner consistency, one live share
-- per (stream, grantee), shared_stream_page input guards, expired-on-read lists.
-- Does not edit 0005; CREATE OR REPLACE the affected SECURITY DEFINER functions.

-- Parent UNIQUE must exist before the composite FK.
ALTER TABLE "streams" ADD CONSTRAINT "streams_id_owner_id_unique" UNIQUE("id","owner_id");--> statement-breakpoint
ALTER TABLE "stream_shares" DROP CONSTRAINT "stream_shares_stream_id_streams_id_fk";--> statement-breakpoint
ALTER TABLE "stream_shares" ADD CONSTRAINT "stream_shares_stream_id_owner_id_streams_id_owner_id_fk" FOREIGN KEY ("stream_id","owner_id") REFERENCES "public"."streams"("id","owner_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stream_shares" ADD CONSTRAINT "stream_shares_grantee_not_owner" CHECK ("stream_shares"."grantee_id" IS DISTINCT FROM "stream_shares"."owner_id");--> statement-breakpoint
CREATE UNIQUE INDEX "stream_shares_stream_grantee_pending_active_unique" ON "stream_shares" USING btree ("stream_id","grantee_id") WHERE "stream_shares"."grantee_id" IS NOT NULL AND "stream_shares"."status" IN ('pending', 'active');
--> statement-breakpoint
-- Include expired pending invites (status still 'pending' in DB; app maps to
-- expired on read). Keep owner pin on the streams join.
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
  JOIN streams s ON s.id = ss.stream_id AND s.owner_id = ss.owner_id
  JOIN users u ON u.id = ss.owner_id
  WHERE ss.grantee_id = p_viewer
    AND (
      ss.status = 'pending'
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
  JOIN streams s ON s.id = ss.stream_id AND s.owner_id = ss.owner_id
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
-- Accept: refuse cleanly when another live share already exists for
-- (stream_id, grantee). Decline still proceeds. Never raises on conflict.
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
    AND (
      NOT p_accept
      OR NOT EXISTS (
        SELECT 1
        FROM stream_shares other
        WHERE other.stream_id = ss.stream_id
          AND other.grantee_id = p_viewer
          AND other.id IS DISTINCT FROM ss.id
          AND (
            other.status = 'active'
            OR (other.status = 'pending' AND other.expires_at > now())
          )
      )
    )
  RETURNING ss.id, ss.stream_id, ss.status, ss.accepted_at, ss.ended_at;
END;
$fn$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.share_respond(uuid, uuid, boolean) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.share_respond(uuid, uuid, boolean) TO sms_app;
--> statement-breakpoint
-- Claim: skip invites that would collide with an existing live share for
-- this viewer on the same stream (leave them unclaimed). Compare the stored
-- lowercased invitee_email to lower(p_account_email) so the column stays
-- sargable.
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
    AND ss.invitee_email = lower(p_account_email)
    AND NOT EXISTS (
      SELECT 1
      FROM stream_shares existing
      WHERE existing.stream_id = ss.stream_id
        AND existing.grantee_id = p_viewer
        AND (
          existing.status = 'active'
          OR (existing.status = 'pending' AND existing.expires_at > now())
        )
    )
  RETURNING ss.id, ss.stream_id, ss.invited_at, ss.expires_at;
END;
$fn$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.claim_pending_shares(uuid, text) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.claim_pending_shares(uuid, text) TO sms_app;
--> statement-breakpoint
-- Clamp limit; RAISE on unknown order; pin share owner to streams.owner_id.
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
  v_limit integer;
  r RECORD;
BEGIN
  IF p_order IS DISTINCT FROM 'received_at' AND p_order IS DISTINCT FROM 'sequence' THEN
    RAISE EXCEPTION 'shared_stream_page: invalid order %', p_order
      USING ERRCODE = 'invalid_parameter_value';
  END IF;

  v_limit := LEAST(GREATEST(COALESCE(p_limit, 1), 1), 101);

  SELECT ss.id, ss.owner_id
  INTO v_share_id, v_owner_id
  FROM stream_shares ss
  JOIN streams s ON s.id = ss.stream_id AND s.owner_id = ss.owner_id
  WHERE ss.stream_id = p_stream_id
    AND ss.grantee_id = p_viewer
    AND ss.status = 'active'
    AND ss.owner_id = s.owner_id;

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
      LIMIT v_limit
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
      LIMIT v_limit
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
