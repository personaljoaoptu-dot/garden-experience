-- Migration 38: RPC to securely fetch recipient info for short survey links
CREATE OR REPLACE FUNCTION public.get_survey_recipient_info(p_queue_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_rec record;
BEGIN
  SELECT student_name, student_email, student_phone, unit_name, survey_token
  INTO v_rec
  FROM public.campaign_queue
  WHERE id = p_queue_id;

  IF NOT FOUND THEN
    RETURN NULL;
  END IF;

  RETURN jsonb_build_object(
    'name', v_rec.student_name,
    'email', v_rec.student_email,
    'phone', v_rec.student_phone,
    'unit_name', v_rec.unit_name,
    'token', v_rec.survey_token
  );
END;
$$;

GRANT EXECUTE ON FUNCTION public.get_survey_recipient_info(uuid) TO anon, authenticated, service_role, public;
