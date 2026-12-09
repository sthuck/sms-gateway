-- STH-103: raise app.shared_stream_page row cap from 101 to 201 so
-- GET /v1/streams/{id}/messages can honor contract limit 1..200 with a
-- hasMore probe row (limit+1). Signature / grants / columns unchanged.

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
