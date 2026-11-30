import { supabase } from '../../core/supabase/client.js';
import { store } from '../../app/app-state/store.js';
import { getOrganizationEmailConfig, isDirectEmailConfigured, sendDirectCustomerEmail } from '../../followups/services/directEmailService.js';
import { communicationRepository } from '../../communication/repositories/communicationRepository.js';

export const campaignDispatchService = {
  /**
   * Helper to resolve common dispatch context (tokens, org, campaign, email config)
   */
  async getDispatchContext(organizationId, campaignId) {
    const orgId = organizationId || store.activeOrgId || store.getActiveOrg()?.id;
    if (!orgId) {
      throw new Error('Organização ativa não identificada.');
    }

    // 1. Verify email configuration
    const emailConfig = await getOrganizationEmailConfig(orgId);
    if (!isDirectEmailConfigured(emailConfig)) {
      throw new Error('Configuração de e-mail de disparo não encontrada. Configure seu Gmail e Senha de App na Central de Respostas antes de disparar.');
    }

    // 2. Fetch campaign details
    let campaign = null;
    if (campaignId) {
      const { data: camp } = await supabase
        .from('campaigns')
        .select('*')
        .eq('id', campaignId)
        .maybeSingle();
      campaign = camp;
    }
    if (!campaign) {
      const { data: defaultCamp } = await supabase
        .from('campaigns')
        .select('*')
        .eq('organization_id', orgId)
        .order('created_at', { ascending: true })
        .limit(1)
        .maybeSingle();
      campaign = defaultCamp;
    }
    if (!campaign) {
      throw new Error('Campanha não encontrada.');
    }

    // 3. Fetch active survey tokens for this organization
    const { data: surveyLinks } = await supabase
      .from('survey_links')
      .select('token, unit_id, is_active, units(id, name, code)')
      .eq('is_active', true);

    const tokenMapByUnitId = {};
    const tokenMapByUnitName = {};
    let defaultToken = store.currentSurveyToken || 'generic';

    (surveyLinks || []).forEach(sl => {
      if (sl.token) {
        if (!defaultToken || defaultToken === 'generic') defaultToken = sl.token;
        if (sl.unit_id) tokenMapByUnitId[sl.unit_id] = sl.token;
        if (sl.units?.name) {
          const normName = sl.units.name.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
          tokenMapByUnitName[normName] = sl.token;
        }
      }
    });

    const orgName = store.getActiveOrg()?.name || 'Garden Gold';
    const baseUrl = typeof window !== 'undefined' ? window.location.origin : 'https://garden-experience-green.vercel.app';

    return {
      orgId,
      emailConfig,
      campaign,
      tokenMapByUnitId,
      tokenMapByUnitName,
      defaultToken,
      orgName,
      baseUrl
    };
  },

  /**
   * Dispatches a single student by queue item ID immediately
   * @param {Object} options
   * @param {string} options.queueItemId
   * @param {string} [options.organizationId]
   */
  async dispatchSingleItem({ queueItemId, organizationId }) {
    if (!queueItemId) {
      throw new Error('ID do aluno na fila não informado.');
    }

    const { data: item, error } = await supabase
      .from('campaign_queue')
      .select('*')
      .eq('id', queueItemId)
      .single();

    if (error || !item) {
      throw new Error('Registro do aluno não encontrado na fila de disparo.');
    }

    const ctx = await this.getDispatchContext(organizationId || item.organization_id, item.campaign_id);
    await this._executeDispatchItem(item, ctx);

    return { success: true, item };
  },

  /**
   * Dispatches survey via WhatsApp directly for a single student
   * Generates customized link, opens WhatsApp Web/App, and updates queue status
   */
  async dispatchWhatsAppItem({ queueItemId, organizationId, overridePhone = null }) {
    if (!queueItemId) {
      throw new Error('ID do aluno não informado.');
    }

    const { data: item, error } = await supabase
      .from('campaign_queue')
      .select('*')
      .eq('id', queueItemId)
      .single();

    if (error || !item) {
      throw new Error('Registro do aluno não encontrado.');
    }

    const orgId = organizationId || item.organization_id || store.activeOrgId || store.getActiveOrg()?.id;
    const orgName = store.getActiveOrg()?.name || 'Garden Gold';
    const baseUrl = typeof window !== 'undefined' ? window.location.origin : 'https://garden-experience-green.vercel.app';

    // Fetch active survey tokens
    const { data: surveyLinks } = await supabase
      .from('survey_links')
      .select('token, unit_id, is_active, units(id, name, code)')
      .eq('is_active', true);

    const tokenMapByUnitId = {};
    const tokenMapByUnitName = {};
    let defaultToken = store.currentSurveyToken || 'generic';

    (surveyLinks || []).forEach(sl => {
      if (sl.token) {
        if (!defaultToken || defaultToken === 'generic') defaultToken = sl.token;
        if (sl.unit_id) tokenMapByUnitId[sl.unit_id] = sl.token;
        if (sl.units?.name) {
          const normName = sl.units.name.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
          tokenMapByUnitName[normName] = sl.token;
        }
      }
    });

    let effectiveToken = defaultToken;
    if (item.unit_id && tokenMapByUnitId[item.unit_id]) {
      effectiveToken = tokenMapByUnitId[item.unit_id];
    } else if (item.unit_name) {
      const norm = item.unit_name.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
      for (const [key, tok] of Object.entries(tokenMapByUnitName)) {
        if (norm.includes(key) || key.includes(norm)) {
          effectiveToken = tok;
          break;
        }
      }
    }

    const cleanStudentName = (item.student_name || '').trim();
    const cleanStudentEmail = (item.student_email || '').trim();
    const cleanStudentPhone = (item.student_phone || '').trim();

    // Clean URL params (encoded cleanly once as part of the overall message URI)
    const surveyUrl = `${baseUrl}/?token=${effectiveToken}&nome=${cleanStudentName}&email=${cleanStudentEmail}&telefone=${cleanStudentPhone}&utm_source=whatsapp`;

    const studentFirstName = cleanStudentName.split(' ')[0] || cleanStudentName;
    let cleanUnitName = (item.unit_name || '')
      .replace(/garden\s*gold/gi, '')
      .replace(/^[\s—–-]+/, '')
      .replace(/[()]/g, '')
      .trim();
    if (!cleanUnitName) cleanUnitName = orgName;

    const message = `Olá, ${studentFirstName}! Tudo bem? 😃\n\nAqui é da equipe da *${orgName}*!\nQueremos muito saber como está sendo sua experiência na unidade *${cleanUnitName}*.\n\nCriamos uma avaliação rápida (leva menos de 1 minuto):\n🔗 ${surveyUrl}\n\nSua opinião é o que nos move a entregar o melhor ambiente, estrutura e atendimento todos os dias.\n\nMuito obrigado e ótimos treinos! 💪✨`;

    let rawPhone = String(overridePhone || item.student_phone || '').replace(/\D/g, '');
    if (!rawPhone) {
      throw new Error('Telefone / WhatsApp não cadastrado para este aluno.');
    }
    if ((rawPhone.length === 10 || rawPhone.length === 11) && !rawPhone.startsWith('55')) {
      rawPhone = `55${rawPhone}`;
    }

    // Direct WhatsApp API deep-link (avoids wa.me 302 redirect UTF-8 emoji corruption)
    const waUrl = `https://api.whatsapp.com/send?phone=${rawPhone}&text=${encodeURIComponent(message)}`;
    if (typeof window !== 'undefined') {
      window.open(waUrl, '_blank', 'noopener,noreferrer');
    }

    // Mark as sent in queue
    await supabase
      .from('campaign_queue')
      .update({
        status: 'sent',
        sent_at: new Date().toISOString(),
        survey_token: effectiveToken,
        error_message: null,
        updated_at: new Date().toISOString(),
      })
      .eq('id', item.id);

    // Safe comm log
    try {
      await communicationRepository.saveCommunicationLog({
        organization_id: orgId,
        channel: 'whatsapp',
        direction: 'outbound',
        recipient: rawPhone,
        subject: `Pesquisa NPS via WhatsApp (${unitDisplay})`,
        body: message,
      });
    } catch (_) {}

    return { success: true, waUrl, message, phone: rawPhone, studentName: item.student_name };
  },

  /**
   * Dispatch a batch of pending emails from the queue
   * Supports: FIFO limit, specific unitFilter, or balancedByUnit (e.g. 10 per unit)
   * @param {Object} options
   * @param {string} options.campaignId
   * @param {string} options.organizationId
   * @param {number} [options.batchSize=20] - Max total number of emails to dispatch
   * @param {string} [options.unitFilter=null] - Optional specific unit name to dispatch
   * @param {boolean} [options.balancedByUnit=false] - Whether to distribute evenly among units
   * @param {number} [options.perUnitCount=10] - Number of emails per unit when balancedByUnit is true
   * @param {Function} [options.onProgress] - Optional progress callback ({ current, total, studentName, success })
   * @returns {Promise<{ sent: number, failed: number, errors: Array }>}
   */
  async dispatchBatch({
    campaignId,
    organizationId,
    batchSize = 20,
    unitFilter = null,
    balancedByUnit = false,
    perUnitCount = 10,
    onProgress = null
  }) {
    const ctx = await this.getDispatchContext(organizationId, campaignId);
    let queueItems = [];

    if (balancedByUnit) {
      // Balanced distribution: take up to perUnitCount from each distinct unit
      const { data: allPending, error: pErr } = await supabase
        .from('campaign_queue')
        .select('*')
        .eq('organization_id', ctx.orgId)
        .eq('campaign_id', ctx.campaign.id)
        .eq('status', 'pending')
        .order('created_at', { ascending: true })
        .limit(200);

      if (pErr) {
        throw new Error(pErr.message || 'Erro ao carregar fila de disparo.');
      }

      if (allPending && allPending.length > 0) {
        const byUnit = {};
        allPending.forEach(it => {
          const uKey = it.unit_name || 'Sem Unidade';
          if (!byUnit[uKey]) byUnit[uKey] = [];
          byUnit[uKey].push(it);
        });

        const selected = [];
        const limitPerUnit = Number(perUnitCount) || 10;
        Object.keys(byUnit).forEach(uKey => {
          selected.push(...byUnit[uKey].slice(0, limitPerUnit));
        });

        queueItems = selected;
      }
    } else {
      let query = supabase
        .from('campaign_queue')
        .select('*')
        .eq('organization_id', ctx.orgId)
        .eq('campaign_id', ctx.campaign.id)
        .eq('status', 'pending')
        .order('created_at', { ascending: true });

      if (unitFilter && unitFilter !== 'all') {
        query = query.ilike('unit_name', `%${unitFilter}%`);
      }

      const { data, error: qErr } = await query.limit(Number(batchSize) || 20);
      if (qErr) {
        throw new Error(qErr.message || 'Erro ao carregar fila de disparo.');
      }
      queueItems = data || [];
    }

    if (!queueItems || queueItems.length === 0) {
      return { sent: 0, failed: 0, errors: [], message: 'Nenhum aluno pendente na fila para o filtro selecionado.' };
    }

    let sentCount = 0;
    let failedCount = 0;
    const errors = [];

    for (let i = 0; i < queueItems.length; i++) {
      const item = queueItems[i];
      try {
        await this._executeDispatchItem(item, ctx);
        sentCount++;
        if (onProgress) {
          onProgress({
            current: i + 1,
            total: queueItems.length,
            studentName: item.student_name,
            success: true,
          });
        }
      } catch (sendErr) {
        failedCount++;
        errors.push({ student: item.student_name, email: item.student_email, error: sendErr.message });
        if (onProgress) {
          onProgress({
            current: i + 1,
            total: queueItems.length,
            studentName: item.student_name,
            success: false,
            error: sendErr.message,
          });
        }
      }

      // Small throttle between emails (350ms) to ensure smooth sending
      if (i < queueItems.length - 1) {
        await new Promise(res => setTimeout(res, 350));
      }
    }

    return {
      sent: sentCount,
      failed: failedCount,
      total: queueItems.length,
      errors,
    };
  },

  /**
   * Internal helper to execute email dispatch for a single queue item
   */
  async _executeDispatchItem(item, ctx) {
    // 1. Match token for this student
    let effectiveToken = ctx.defaultToken;
    if (item.unit_id && ctx.tokenMapByUnitId[item.unit_id]) {
      effectiveToken = ctx.tokenMapByUnitId[item.unit_id];
    } else if (item.unit_name) {
      const norm = item.unit_name.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
      for (const [key, tok] of Object.entries(ctx.tokenMapByUnitName)) {
        if (norm.includes(key) || key.includes(norm)) {
          effectiveToken = tok;
          break;
        }
      }
    }

    // 2. Generate personalized survey link
    const surveyUrl = `${ctx.baseUrl}/?token=${encodeURIComponent(effectiveToken)}&nome=${encodeURIComponent(item.student_name)}&email=${encodeURIComponent(item.student_email)}&telefone=${encodeURIComponent(item.student_phone || '')}&utm_source=email_campaign&utm_campaign=${encodeURIComponent(ctx.campaign.name || 'campanha')}`;

    // 3. Format placeholders
    const studentFirstName = item.student_name.split(' ')[0] || item.student_name;
    const unitDisplay = item.unit_name || ctx.orgName;
    const instructorDisplay = item.instructor_name || 'nossa equipe';

    const subject = (ctx.campaign.subject_template || '{{student_name}}, sua opinião sobre a {{organization_name}}')
      .replace(/\{\{organization_name\}\}/g, ctx.orgName)
      .replace(/\{\{student_name\}\}/g, studentFirstName)
      .replace(/\{\{unit_name\}\}/g, unitDisplay);

    const rawBody = (ctx.campaign.body_template || 'Olá, {{student_name}}!\n\nQueremos garantir que você tenha a melhor experiência possível na unidade {{unit_name}}.\n\nDe 0 a 10, como você avalia sua experiência conosco?')
      .replace(/\{\{student_name\}\}/g, studentFirstName)
      .replace(/\{\{organization_name\}\}/g, ctx.orgName)
      .replace(/\{\{unit_name\}\}/g, unitDisplay)
      .replace(/\{\{instructor_name\}\}/g, instructorDisplay);

    const fullMessage = `${rawBody}\n\n👉 Para responder, basta clicar no link abaixo (leva menos de 1 minuto):\n${surveyUrl}`;

    try {
      await sendDirectCustomerEmail({
        toEmail: item.student_email,
        studentName: item.student_name,
        subject,
        message: fullMessage,
        organizationId: ctx.orgId,
        configOverride: ctx.emailConfig,
      });

      // Mark queue item as sent
      await supabase
        .from('campaign_queue')
        .update({
          status: 'sent',
          sent_at: new Date().toISOString(),
          survey_token: effectiveToken,
          error_message: null,
          updated_at: new Date().toISOString(),
        })
        .eq('id', item.id);

      // Log communication safely
      try {
        await communicationRepository.saveCommunicationLog({
          organization_id: ctx.orgId,
          channel: 'email',
          direction: 'outbound',
          recipient: item.student_email,
          subject,
          body: `Disparo de pesquisa enviado para ${item.student_name} (${unitDisplay}). Link: ${surveyUrl}`,
        });
      } catch (logErr) {
        console.warn('[campaignDispatchService log warning]:', logErr);
      }
    } catch (sendErr) {
      console.error(`[campaignDispatchService error for ${item.student_email}]:`, sendErr);

      await supabase
        .from('campaign_queue')
        .update({
          status: 'failed',
          error_message: sendErr.message || 'Erro de envio',
          updated_at: new Date().toISOString(),
        })
        .eq('id', item.id);

      throw sendErr;
    }
  }
};
