-- STH-101: write share.accept / share.decline / share.leave audit rows inside
-- the SECURITY DEFINER transition, keyed by stream_shares.owner_id (never by
-- email lookup). State change + audit are one transaction; a failed audit
-- rolls back the share update. Optional p_ip for the audit inet column.

DROP FUNCTION IF EXISTS app.share_respond(uuid, uuid, boolean);
--> statement-breakpoint
CREATE FUNCTION app.share_respond(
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
    owner_id, actor_type, actor_id, action, stream_id, message_count, ip
  ) VALUES (
    v_owner_id,
    'user',
    p_viewer,
    CASE WHEN p_accept THEN 'share.accept' ELSE 'share.decline' END,
    v_stream_id,
    NULL,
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
REVOKE ALL ON FUNCTION app.share_respond(uuid, uuid, boolean, inet) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.share_respond(uuid, uuid, boolean, inet) TO sms_app;
--> statement-breakpoint

DROP FUNCTION IF EXISTS app.share_leave(uuid, uuid);
--> statement-breakpoint
CREATE FUNCTION app.share_leave(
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
    owner_id, actor_type, actor_id, action, stream_id, message_count, ip
  ) VALUES (
    v_owner_id,
    'user',
    p_viewer,
    'share.leave',
    v_stream_id,
    NULL,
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
REVOKE ALL ON FUNCTION app.share_leave(uuid, uuid, inet) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.share_leave(uuid, uuid, inet) TO sms_app;
