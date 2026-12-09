-- STH-73: extend app.shared_stream_list with stream metadata needed by
-- GET /v1/streams and GET /v1/streams/{id} (mode/version/backfill/timestamps).
-- Still omits rules_json and ai_prompt. Return type change requires DROP.

DROP FUNCTION IF EXISTS app.shared_stream_list(uuid);
--> statement-breakpoint
CREATE FUNCTION app.shared_stream_list(p_viewer uuid)
RETURNS TABLE (
  stream_id uuid,
  stream_name text,
  mode stream_mode,
  version integer,
  backfill_status stream_backfill_status,
  created_at timestamptz,
  updated_at timestamptz,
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
    s.mode,
    s.version,
    s.backfill_status,
    s.created_at,
    s.updated_at,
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
