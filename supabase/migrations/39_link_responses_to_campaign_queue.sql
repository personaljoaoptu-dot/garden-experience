-- Migration 39: Trigger to automatically link incoming survey responses to campaign queue
CREATE OR REPLACE FUNCTION public.fn_link_response_to_campaign_queue()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_email text;
  v_phone text;
BEGIN
  v_email := lower(trim(COALESCE(NEW.metadata->>'student_email', '')));
  v_phone := regexp_replace(COALESCE(NEW.metadata->>'student_phone', ''), '\D', '', 'g');

  -- Match by student email if available
  IF v_email IS NOT NULL AND v_email <> '' THEN
    UPDATE public.campaign_queue
    SET status = 'responded',
        responded_at = COALESCE(NEW.created_at, now()),
        response_id = NEW.id,
        updated_at = now()
    WHERE organization_id = NEW.organization_id
      AND lower(trim(student_email)) = v_email
      AND status IN ('sent', 'pending');
  -- Match by phone if email was empty
  ELSIF v_phone IS NOT NULL AND length(v_phone) >= 10 THEN
    UPDATE public.campaign_queue
    SET status = 'responded',
        responded_at = COALESCE(NEW.created_at, now()),
        response_id = NEW.id,
        updated_at = now()
    WHERE organization_id = NEW.organization_id
      AND regexp_replace(COALESCE(student_phone, ''), '\D', '', 'g') LIKE '%' || right(v_phone, 8)
      AND status IN ('sent', 'pending');
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_link_response_to_campaign_queue ON public.responses;
CREATE TRIGGER trg_link_response_to_campaign_queue
AFTER INSERT ON public.responses
FOR EACH ROW
EXECUTE FUNCTION public.fn_link_response_to_campaign_queue();

-- Retroactively link any existing responses
UPDATE public.campaign_queue cq
SET status = 'responded',
    responded_at = r.created_at,
    response_id = r.id,
    updated_at = now()
FROM public.responses r
WHERE cq.organization_id = r.organization_id
  AND lower(trim(cq.student_email)) = lower(trim(r.metadata->>'student_email'))
  AND cq.status IN ('sent', 'pending');
