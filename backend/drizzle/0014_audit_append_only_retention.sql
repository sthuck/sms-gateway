-- STH-30 / STH-113: append-only privileges for audit_log + retention purge.
-- sms_app may INSERT/SELECT only. Purge goes through SECURITY DEFINER
-- app.purge_audit_log; EXECUTE is granted ONLY to sms_audit_retention.
-- sms_app may SET ROLE to that membership (INHERIT FALSE) for the worker job.
-- The 30-day floor is enforced inside the function (not only in app config).

REVOKE UPDATE, DELETE, TRUNCATE ON TABLE audit_log FROM sms_app;
--> statement-breakpoint

DO $do$
BEGIN
  IF NOT EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = 'sms_audit_retention') THEN
    CREATE ROLE sms_audit_retention
      NOLOGIN
      NOSUPERUSER
      NOCREATEDB
      NOCREATEROLE
      NOINHERIT
      NOREPLICATION
      NOBYPASSRLS;
  END IF;
END
$do$;
--> statement-breakpoint
GRANT USAGE ON SCHEMA app TO sms_audit_retention;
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
  v_floor timestamptz;
BEGIN
  IF p_cutoff IS NULL THEN
    RAISE EXCEPTION 'purge_audit_log: cutoff required'
      USING ERRCODE = 'invalid_parameter_value';
  END IF;

  -- Hard floor: never delete rows newer than now() - 30 days, regardless of
  -- caller config. A compromised sms_app process that SET ROLEs still cannot
  -- wipe recent audit history (STH-113).
  v_floor := now() - interval '30 days';
  IF p_cutoff > v_floor THEN
    RAISE EXCEPTION 'purge_audit_log: cutoff must be at least 30 days before now()'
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
REVOKE ALL ON FUNCTION app.purge_audit_log(timestamptz, integer) FROM sms_app;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.purge_audit_log(timestamptz, integer) TO sms_audit_retention;
--> statement-breakpoint
-- Membership without privilege inheritance: sms_app must SET ROLE to purge.
GRANT sms_audit_retention TO sms_app WITH INHERIT FALSE;
