-- Migration 36: Add missing columns reply_to_email and smtp_user to organization_email_config table
ALTER TABLE public.organization_email_config 
ADD COLUMN IF NOT EXISTS reply_to_email text,
ADD COLUMN IF NOT EXISTS smtp_user text;
