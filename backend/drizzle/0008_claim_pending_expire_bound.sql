-- STH-70: claim_pending_shares must not roll back the whole claim when an
-- expired bound pending row still occupies the (stream_id, grantee_id) unique
-- index. Revoke those rows first, then bind unmatched invites.
-- Qualify column refs: RETURNS TABLE names (share_id, stream_id, invited_at,
-- expires_at) are PL/pgSQL variables and otherwise shadow table columns.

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
  -- Expired pending rows stay in both partial unique indexes until retired.
  -- Clear the viewer's expired bound pendings so a fresh unbound invite for the
  -- same grantee can bind without 23505 aborting the entire UPDATE.
  UPDATE stream_shares ss
  SET status = 'revoked', ended_at = now(), ended_by = p_viewer
  WHERE ss.grantee_id = p_viewer
    AND ss.status = 'pending'
    AND ss.expires_at <= now();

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
