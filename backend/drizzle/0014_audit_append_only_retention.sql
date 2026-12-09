-- STH-30: append-only privileges for audit_log + retention purge helper.
-- sms_app may INSERT/SELECT only. Purge goes through SECURITY DEFINER
-- app.purge_audit_log (EXECUTE granted to sms_app for the worker job).

REVOKE UPDATE, DELETE, TRUNCATE ON TABLE audit_log FROM sms_app;
--> statement-breakpoint

CREATE OR REPLACE FUNCTION app.purge_audit_log(
  p_cutoff timestamptz,
  p_batch integer DEFAULT 1000
)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, app, pg_temp
AS $fn$
DECLARE
  v_batch integer;
  v_deleted integer;
BEGIN
  IF p_cutoff IS NULL THEN
    RAISE EXCEPTION 'purge_audit_log: cutoff required'
      USING ERRCODE = 'invalid_parameter_value';
  END IF;

  v_batch := LEAST(GREATEST(COALESCE(p_batch, 1000), 1), 5000);

  WITH doomed AS (
    SELECT ctid
    FROM audit_log
    WHERE at < p_cutoff
    ORDER BY at ASC
    LIMIT v_batch
  )
  DELETE FROM audit_log a
  USING doomed d
  WHERE a.ctid = d.ctid;

  GET DIAGNOSTICS v_deleted = ROW_COUNT;
  RETURN v_deleted;
END;
$fn$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.purge_audit_log(timestamptz, integer) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.purge_audit_log(timestamptz, integer) TO sms_app;
