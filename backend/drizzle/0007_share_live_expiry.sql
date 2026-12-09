-- STH-84 follow-up: treat expired pending as dead in claim/respond conflict
-- checks (matches invite-path retirement in the repository).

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
