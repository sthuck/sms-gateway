-- STH-30: audit actor types, target columns, keyset index, share-function actors.
-- Remap legacy audit_actor_type (user|device|agent) → (owner_session|pat|device|grantee).

CREATE TYPE "public"."audit_target_type" AS ENUM('owner_access_token', 'stream_share', 'device');
--> statement-breakpoint
ALTER TABLE "audit_log" ALTER COLUMN "actor_type" SET DATA TYPE text;
--> statement-breakpoint
DROP TYPE "public"."audit_actor_type";
--> statement-breakpoint
CREATE TYPE "public"."audit_actor_type" AS ENUM('owner_session', 'pat', 'device', 'grantee');
--> statement-breakpoint
UPDATE "audit_log" SET "actor_type" = CASE "actor_type"
  WHEN 'device' THEN 'device'
  WHEN 'agent' THEN 'pat'
  WHEN 'user' THEN CASE
    WHEN "action" IN ('share.accept', 'share.decline', 'share.leave', 'share.read') THEN 'grantee'
    ELSE 'owner_session'
  END
  ELSE 'owner_session'
END;
--> statement-breakpoint
ALTER TABLE "audit_log" ALTER COLUMN "actor_type" SET DATA TYPE "public"."audit_actor_type" USING "actor_type"::"public"."audit_actor_type";
--> statement-breakpoint
ALTER TABLE "audit_log" ADD COLUMN "target_type" "audit_target_type";
--> statement-breakpoint
ALTER TABLE "audit_log" ADD COLUMN "target_id" uuid;
--> statement-breakpoint
ALTER TABLE "audit_log" ADD COLUMN "user_agent" text;
--> statement-breakpoint
ALTER TABLE "audit_log" ADD COLUMN "metadata" jsonb DEFAULT '{}'::jsonb NOT NULL;
--> statement-breakpoint
CREATE INDEX "idx_audit_log_owner_at_id" ON "audit_log" USING btree ("owner_id","at" DESC NULLS LAST,"id" DESC NULLS LAST);
--> statement-breakpoint

-- Grantee actions: record actor_type = grantee (was 'user').
CREATE OR REPLACE FUNCTION app.share_respond(
  p_viewer uuid,
  p_share_id uuid,
  p_accept boolean,
  p_ip inet DEFAULT NULL
)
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
DECLARE
  v_share_id uuid;
  v_stream_id uuid;
  v_owner_id uuid;
  v_status share_status;
  v_accepted_at timestamptz;
  v_ended_at timestamptz;
BEGIN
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
  RETURNING ss.id, ss.stream_id, ss.owner_id, ss.status, ss.accepted_at, ss.ended_at
  INTO v_share_id, v_stream_id, v_owner_id, v_status, v_accepted_at, v_ended_at;

  IF v_share_id IS NULL THEN
    RETURN;
  END IF;

  INSERT INTO audit_log (
    owner_id, actor_type, actor_id, action, stream_id, message_count, target_type, target_id, ip
  ) VALUES (
    v_owner_id,
    'grantee',
    p_viewer,
    CASE WHEN p_accept THEN 'share.accept' ELSE 'share.decline' END,
    v_stream_id,
    NULL,
    'stream_share',
    v_share_id,
    p_ip
  );

  share_id := v_share_id;
  stream_id := v_stream_id;
  status := v_status;
  accepted_at := v_accepted_at;
  ended_at := v_ended_at;
  RETURN NEXT;
END;
$fn$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION app.share_leave(
  p_viewer uuid,
  p_share_id uuid,
  p_ip inet DEFAULT NULL
)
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
DECLARE
  v_share_id uuid;
  v_stream_id uuid;
  v_owner_id uuid;
  v_status share_status;
  v_ended_at timestamptz;
BEGIN
  UPDATE stream_shares ss
  SET
    status = 'revoked'::share_status,
    ended_at = now(),
    ended_by = p_viewer
  WHERE ss.id = p_share_id
    AND ss.grantee_id = p_viewer
    AND ss.status = 'active'
  RETURNING ss.id, ss.stream_id, ss.owner_id, ss.status, ss.ended_at
  INTO v_share_id, v_stream_id, v_owner_id, v_status, v_ended_at;

  IF v_share_id IS NULL THEN
    RETURN;
  END IF;

  INSERT INTO audit_log (
    owner_id, actor_type, actor_id, action, stream_id, message_count, target_type, target_id, ip
  ) VALUES (
    v_owner_id,
    'grantee',
    p_viewer,
    'share.leave',
    v_stream_id,
    NULL,
    'stream_share',
    v_share_id,
    p_ip
  );

  share_id := v_share_id;
  stream_id := v_stream_id;
  status := v_status;
  ended_at := v_ended_at;
  RETURN NEXT;
END;
$fn$;
--> statement-breakpoint

-- shared_stream_page: same body as 0011 with grantee actor + share target.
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

  v_limit := LEAST(GREATEST(COALESCE(p_limit, 1), 1), 201);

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
    owner_id, actor_type, actor_id, action, stream_id, message_count, target_type, target_id, ip
  ) VALUES (
    v_owner_id, 'grantee', p_viewer, 'share.read', p_stream_id, v_count, 'stream_share', v_share_id, p_ip
  );
END;
$fn$;
