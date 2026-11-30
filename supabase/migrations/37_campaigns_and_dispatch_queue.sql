-- Migration 37: Campaigns and Onboarding Email Dispatch Queue
-- Allows scheduling, importing, and drip-sending NPS surveys to students

CREATE TABLE IF NOT EXISTS public.campaigns (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  name text NOT NULL,
  description text,
  channel text NOT NULL DEFAULT 'email',
  daily_limit integer NOT NULL DEFAULT 20,
  subject_template text DEFAULT 'Como foi sua experiência de boas-vindas na {{organization_name}}? 🏋️',
  body_template text DEFAULT 'Olá, {{student_name}}!\n\nParabéns por concluir seu processo de boas-vindas na unidade {{unit_name}} com nosso(a) instrutor(a) {{instructor_name}}!\n\nQueremos garantir que você tenha a melhor experiência possível. De 0 a 10, como você avalia seus primeiros dias conosco?\n\nClique no botão abaixo para avaliar em menos de 1 minuto:',
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.campaign_queue (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  campaign_id uuid NOT NULL REFERENCES public.campaigns(id) ON DELETE CASCADE,
  organization_id uuid NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  unit_id uuid REFERENCES public.units(id) ON DELETE SET NULL,
  unit_name text,
  student_name text NOT NULL,
  student_email text NOT NULL,
  student_phone text,
  external_evo_id text,
  instructor_name text,
  plan_name text,
  onboarding_date date,
  status text NOT NULL DEFAULT 'pending', -- 'pending', 'sent', 'opened', 'responded', 'failed', 'cancelled'
  sent_at timestamptz,
  responded_at timestamptz,
  response_id uuid REFERENCES public.responses(id) ON DELETE SET NULL,
  survey_token text,
  error_message text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- Indexes for performance
CREATE INDEX IF NOT EXISTS idx_campaigns_org ON public.campaigns(organization_id);
CREATE INDEX IF NOT EXISTS idx_campaign_queue_org_status ON public.campaign_queue(organization_id, status);
CREATE INDEX IF NOT EXISTS idx_campaign_queue_camp_status ON public.campaign_queue(campaign_id, status);
CREATE INDEX IF NOT EXISTS idx_campaign_queue_email ON public.campaign_queue(organization_id, student_email);

-- Enable RLS
ALTER TABLE public.campaigns ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.campaign_queue ENABLE ROW LEVEL SECURITY;

-- Policies for campaigns
CREATE POLICY "campaigns_org_members_all" ON public.campaigns
  FOR ALL TO public
  USING (organization_id IN (SELECT get_user_organization_ids()))
  WITH CHECK (organization_id IN (SELECT get_user_organization_ids()));

-- Policies for campaign_queue
CREATE POLICY "campaign_queue_org_members_all" ON public.campaign_queue
  FOR ALL TO public
  USING (organization_id IN (SELECT get_user_organization_ids()))
  WITH CHECK (organization_id IN (SELECT get_user_organization_ids()));
