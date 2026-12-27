-- Local AI only. Accept feature, zero estimate, digest and byte count from the signed-in caller.
-- Return an open request for the existing service-only settle path, or an allowance refusal.
-- Preserve role, company, feature and audit checks. Never read a key or change cloud grants, balances or functions.
-- Requires migration 134. Releases 146 (shared mode) and 162 (monthly request tiers) are optional.
-- Rollback: DROP FUNCTION public.ai_helper_reserve_local(TEXT, INTEGER, TEXT, INTEGER);
BEGIN;

CREATE OR REPLACE FUNCTION public.ai_helper_reserve_local(
  p_feature TEXT, p_estimate_pence INTEGER, p_input_digest TEXT, p_input_bytes INTEGER
)
RETURNS JSONB
LANGUAGE plpgsql VOLATILE SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_org UUID := public._ai_helper_caller(ARRAY['admin', 'office']);
  v_month DATE := date_trunc('month', now() AT TIME ZONE 'Europe/London')::DATE;
  v_period TEXT := to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM');
  v_start TIMESTAMPTZ := date_trunc('month', now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC';
  v_enabled BOOLEAN;
  v_tier TEXT;
  v_limit INTEGER;
  v_used INTEGER;
  v_id UUID;
BEGIN
  IF p_feature IS NULL OR p_feature NOT IN ('roundup', 'rfq', 'assistant')
     OR p_estimate_pence IS DISTINCT FROM 0
     OR p_input_digest IS NULL OR p_input_digest !~ '^[0-9a-f]{64}$'
     OR p_input_bytes IS NULL OR p_input_bytes NOT BETWEEN 0 AND 200000 THEN
    RAISE EXCEPTION 'Invalid local AI helper request.' USING ERRCODE = '22023';
  END IF;

  -- Same lock as ai_helper_reserve_allowance. Hold it through the count, insert and audit.
  PERFORM pg_advisory_xact_lock(hashtextextended('ai_allowance:' || v_org::TEXT || ':' || v_period, 0));

  SELECT CASE p_feature WHEN 'roundup' THEN s.roundup_enabled
                        WHEN 'rfq' THEN s.rfq_enabled
                        WHEN 'assistant' THEN s.assistant_enabled END
    INTO v_enabled FROM public.ai_helper_settings s WHERE s.organization_id = v_org FOR SHARE;
  IF v_enabled IS NOT TRUE THEN
    RAISE EXCEPTION 'The AI helper is off for this company.' USING ERRCODE = '42501', HINT = 'ai_helper_off';
  END IF;
  -- Recheck mode after locking settings in case it changed since the server read ai_helper_status.
  IF to_regclass('public.ai_helper_tolra_companies') IS NOT NULL THEN
    IF EXISTS (SELECT 1 FROM public.ai_helper_tolra_companies WHERE organization_id = v_org AND enabled) THEN
      RAISE EXCEPTION 'Local AI is unavailable in shared mode.' USING ERRCODE = '42501';
    END IF;
  END IF;

  -- Before release 162 the optional field is absent. Only a missing or null tier means no count limit.
  SELECT to_jsonb(o) ->> 'ai_allowance_tier' INTO STRICT v_tier
    FROM public.organizations o WHERE o.id = v_org FOR SHARE;
  IF v_tier IS NOT NULL THEN
    v_limit := CASE v_tier WHEN 'small' THEN 100 WHEN 'medium' THEN 400 WHEN 'large' THEN 1500 END;
    IF v_limit IS NULL THEN
      RETURN jsonb_build_object('ok', FALSE, 'reason', 'no_allowance', 'period', v_period);
    END IF;
    SELECT count(*) INTO v_used FROM public.ai_helper_requests r
      WHERE r.organization_id = v_org AND r.status <> 'refused'
        AND r.created_at >= v_start AND r.created_at < v_start + interval '1 month';
    IF v_used >= v_limit THEN
      RETURN jsonb_build_object('ok', FALSE, 'reason', 'allowance', 'period', v_period, 'limit', v_limit, 'used', v_used);
    END IF;
  END IF;

  INSERT INTO public.ai_helper_requests
    (organization_id, user_id, feature, month, status, input_digest, input_bytes, reserved_pence)
  VALUES (v_org, auth.uid(), p_feature, v_month, 'reserved', p_input_digest, p_input_bytes, 0)
  RETURNING id INTO v_id;
  PERFORM public._ai_helper_audit(v_org, 'ai_helper_requested', 'ai_helper_requests', v_id::TEXT,
    jsonb_build_object('feature', p_feature, 'provider', 'local', 'input_bytes', p_input_bytes, 'estimate_pence', 0));
  RETURN jsonb_build_object('ok', TRUE, 'request_id', v_id);
END
$$;

REVOKE ALL ON FUNCTION public.ai_helper_reserve_local(TEXT, INTEGER, TEXT, INTEGER) FROM PUBLIC, anon, service_role;
GRANT EXECUTE ON FUNCTION public.ai_helper_reserve_local(TEXT, INTEGER, TEXT, INTEGER) TO authenticated;

COMMIT;
