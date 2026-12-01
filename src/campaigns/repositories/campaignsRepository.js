import { supabase } from '../../core/supabase/client.js';
import { store } from '../../app/app-state/store.js';

export const campaignsRepository = {
  /**
   * Get or create the default onboarding campaign for an organization
   */
  async getOrCreateDefaultCampaign(organizationId) {
    const orgId = organizationId || store.activeOrgId || store.getActiveOrg()?.id;
    if (!orgId) return null;

    if (!supabase || !store.isSupabaseConnected) {
      return {
        id: 'local_camp_default',
        organization_id: orgId,
        name: 'Campanhas & Disparos NPS',
        channel: 'email',
        daily_limit: 20,
        subject_template: '{{student_name}}, como está sua experiência na {{organization_name}}?',
        body_template: 'Olá, {{student_name}}!\n\nQueremos garantir que você tenha a melhor experiência possível na unidade {{unit_name}}.\n\nDe 0 a 10, como você avalia sua experiência conosco?\n\nClique no botão abaixo para avaliar em menos de 1 minuto:',
        is_active: true,
      };
    }

    try {
      const { data, error } = await supabase
        .from('campaigns')
        .select('*')
        .eq('organization_id', orgId)
        .order('created_at', { ascending: true })
        .limit(1)
        .maybeSingle();

      if (!error && data) {
        return data;
      }

      // Create default campaign
      const orgName = store.getActiveOrg()?.name || 'Garden Gold';
      const newCampaign = {
        organization_id: orgId,
        name: `Campanhas & Disparos ${orgName}`,
        description: 'Pesquisas de NPS disparadas aos alunos em lotes diários com acompanhamento de conversão.',
        channel: 'email',
        daily_limit: 20,
        subject_template: `{{student_name}}, como está sua experiência na {{organization_name}}?`,
        body_template: `Olá, {{student_name}}!\n\nQueremos garantir que você tenha a melhor experiência possível na unidade {{unit_name}}.\n\nDe 0 a 10, como você avalia sua experiência conosco?\n\nClique no botão abaixo para avaliar em menos de 1 minuto:`,
        is_active: true,
      };

      const { data: created, error: createErr } = await supabase
        .from('campaigns')
        .insert(newCampaign)
        .select()
        .single();

      if (createErr) {
        console.warn('[campaignsRepository.getOrCreateDefaultCampaign createErr]:', createErr.message);
        return null;
      }

      return created;
    } catch (err) {
      console.warn('[campaignsRepository.getOrCreateDefaultCampaign error]:', err);
      return null;
    }
  },

  /**
   * Update campaign settings (daily limit, templates, etc.)
   */
  async updateCampaign(campaignId, patch) {
    if (!campaignId) return null;
    try {
      const { data, error } = await supabase
        .from('campaigns')
        .update({
          ...patch,
          updated_at: new Date().toISOString()
        })
        .eq('id', campaignId)
        .select()
        .single();

      if (error) throw error;
      return data;
    } catch (err) {
      console.warn('[campaignsRepository.updateCampaign error]:', err);
      return null;
    }
  },

  /**
   * Add a list of parsed student records to the campaign queue with deduplication
   */
  async addToQueue({ campaignId, organizationId, records, defaultUnitId, defaultUnitName }) {
    if (!campaignId || !organizationId || !Array.isArray(records) || records.length === 0) {
      return { inserted: 0, duplicates: 0, total: 0 };
    }

    try {
      // 1. Check existing emails in this organization's queue in safe chunks of 200
      const emailsToCheck = [...new Set(records.map(r => r.student_email.toLowerCase().trim()))];
      const existingSet = new Set();

      for (let i = 0; i < emailsToCheck.length; i += 200) {
        const emailChunk = emailsToCheck.slice(i, i + 200);
        const { data: existingRows } = await supabase
          .from('campaign_queue')
          .select('student_email')
          .eq('organization_id', organizationId)
          .in('student_email', emailChunk);

        (existingRows || []).forEach(r => {
          if (r?.student_email) existingSet.add(r.student_email.toLowerCase().trim());
        });
      }

      // 2. Filter out duplicates
      const newRecords = [];
      let duplicateCount = 0;

      for (const rec of records) {
        const cleanEmail = rec.student_email.toLowerCase().trim();
        if (existingSet.has(cleanEmail)) {
          duplicateCount++;
          continue;
        }
        existingSet.add(cleanEmail); // Prevent duplicates inside the same batch

        newRecords.push({
          campaign_id: campaignId,
          organization_id: organizationId,
          unit_id: rec.unit_id || defaultUnitId || null,
          unit_name: rec.unit_name || defaultUnitName || '',
          student_name: rec.student_name.trim(),
          student_email: cleanEmail,
          student_phone: rec.student_phone ? rec.student_phone.trim() : null,
          external_evo_id: rec.external_evo_id ? String(rec.external_evo_id).trim() : null,
          instructor_name: rec.instructor_name ? rec.instructor_name.trim() : null,
          plan_name: rec.plan_name ? String(rec.plan_name).trim() : null,
          onboarding_date: rec.onboarding_date || null,
          status: 'pending',
        });
      }

      if (newRecords.length === 0) {
        return { inserted: 0, duplicates: duplicateCount, total: records.length };
      }

      // 3. Batch insert in chunks of 100 with row-by-row fallback on chunk error
      const CHUNK_SIZE = 100;
      let insertedCount = 0;

      for (let i = 0; i < newRecords.length; i += CHUNK_SIZE) {
        const chunk = newRecords.slice(i, i + CHUNK_SIZE);
        const { data, error } = await supabase
          .from('campaign_queue')
          .insert(chunk)
          .select('id');

        if (error) {
          console.warn('[campaignsRepository.addToQueue chunk error, retrying row-by-row]:', error.message);
          for (const singleRow of chunk) {
            const { data: singleData, error: singleErr } = await supabase
              .from('campaign_queue')
              .insert(singleRow)
              .select('id');
            if (!singleErr && singleData) {
              insertedCount += singleData.length;
            } else if (singleErr) {
              console.warn('[campaignsRepository.addToQueue row error]:', singleRow.student_name, singleErr.message);
            }
          }
        } else {
          insertedCount += (data || []).length;
        }
      }

      return {
        inserted: insertedCount,
        duplicates: duplicateCount,
        total: records.length,
      };
    } catch (err) {
      console.warn('[campaignsRepository.addToQueue error]:', err);
      throw err;
    }
  },

  /**
   * Fetch all matching queue items with automatic pagination (never truncates at 50 or 1000 rows)
   */
  async fetchQueue({ campaignId, organizationId, status, limit = null, offset = 0 }) {
    const orgId = organizationId || store.activeOrgId;
    if (!orgId) return [];

    try {
      const PAGE_SIZE = 1000;
      const allRows = [];
      let currentOffset = offset;

      while (true) {
        const remaining = limit ? (limit - allRows.length) : PAGE_SIZE;
        if (remaining <= 0) break;
        const pageSize = Math.min(PAGE_SIZE, remaining);

        let query = supabase
          .from('campaign_queue')
          .select('*')
          .eq('organization_id', orgId);

        if (campaignId) query = query.eq('campaign_id', campaignId);
        if (status && status !== 'all') query = query.eq('status', status);

        const { data, error } = await query
          .order('onboarding_date', { ascending: true, nullsFirst: false })
          .order('student_name', { ascending: true })
          .range(currentOffset, currentOffset + pageSize - 1);

        if (error) {
          console.warn('[campaignsRepository.fetchQueue error]:', error.message);
          break;
        }

        const batch = data || [];
        allRows.push(...batch);
        if (batch.length < pageSize) break;
        currentOffset += batch.length;
      }

      return allRows;
    } catch (err) {
      console.warn('[campaignsRepository.fetchQueue error]:', err);
      return [];
    }
  },

  /**
   * Fetch queue statistics
   */
  async fetchQueueStats(organizationId, campaignId) {
    const orgId = organizationId || store.activeOrgId;
    if (!orgId) return { total: 0, pending: 0, sent: 0, responded: 0, sentToday: 0 };

    try {
      let query = supabase
        .from('campaign_queue')
        .select('status, sent_at')
        .eq('organization_id', orgId);

      if (campaignId) query = query.eq('campaign_id', campaignId);

      const { data, error } = await query;
      if (error || !data) {
        return { total: 0, pending: 0, sent: 0, responded: 0, sentToday: 0 };
      }

      const todayStr = new Date().toISOString().split('T')[0];
      let total = data.length;
      let pending = 0;
      let sent = 0;
      let responded = 0;
      let sentToday = 0;

      data.forEach(item => {
        if (item.status === 'pending') pending++;
        else if (item.status === 'sent') sent++;
        else if (item.status === 'responded') responded++;

        if (item.sent_at && item.sent_at.startsWith(todayStr)) {
          sentToday++;
        }
      });

      const totalDelivered = sent + responded;
      return { total, pending, sent, responded, sentToday, totalDelivered };
    } catch (err) {
      console.warn('[campaignsRepository.fetchQueueStats error]:', err);
      return { total: 0, pending: 0, sent: 0, responded: 0, sentToday: 0 };
    }
  },

  /**
   * Add a single student manually to the queue
   */
  async addSingleStudent({ campaignId, organizationId, student }) {
    if (!campaignId || !organizationId || !student?.student_name || !student?.student_email) {
      throw new Error('Nome e e-mail do aluno são obrigatórios.');
    }

    try {
      const payload = {
        campaign_id: campaignId,
        organization_id: organizationId,
        unit_id: student.unit_id || null,
        unit_name: student.unit_name || '',
        student_name: student.student_name.trim(),
        student_email: student.student_email.toLowerCase().trim(),
        student_phone: student.student_phone ? student.student_phone.trim() : null,
        external_evo_id: student.external_evo_id ? String(student.external_evo_id).trim() : null,
        instructor_name: student.instructor_name ? student.instructor_name.trim() : null,
        plan_name: student.plan_name ? String(student.plan_name).trim() : null,
        onboarding_date: student.onboarding_date || null,
        status: student.status || 'pending',
      };

      const { data, error } = await supabase
        .from('campaign_queue')
        .insert(payload)
        .select()
        .single();

      if (error) throw error;
      return data;
    } catch (err) {
      console.warn('[campaignsRepository.addSingleStudent error]:', err);
      throw err;
    }
  },

  /**
   * Update a queue item
   */
  async updateQueueItem(queueId, patch) {
    if (!queueId) return null;
    try {
      const { data, error } = await supabase
        .from('campaign_queue')
        .update({
          ...patch,
          updated_at: new Date().toISOString()
        })
        .eq('id', queueId)
        .select()
        .single();

      if (error) throw error;
      return data;
    } catch (err) {
      console.warn('[campaignsRepository.updateQueueItem error]:', err);
      return null;
    }
  },

  /**
   * Delete a queue item
   */
  async deleteQueueItem(queueId) {
    try {
      const { error } = await supabase
        .from('campaign_queue')
        .delete()
        .eq('id', queueId);
      return !error;
    } catch (_) {
      return false;
    }
  },

  /**
   * Clear queue by status (e.g. clear only 'pending' or 'all')
   */
  async clearQueue(organizationId, campaignId, status = 'pending') {
    try {
      let query = supabase
        .from('campaign_queue')
        .delete()
        .eq('organization_id', organizationId);

      if (campaignId) query = query.eq('campaign_id', campaignId);
      if (status && status !== 'all') query = query.eq('status', status);

      const { error } = await query;
      return !error;
    } catch (_) {
      return false;
    }
  }
};
