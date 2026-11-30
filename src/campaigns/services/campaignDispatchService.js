import { supabase } from '../../core/supabase/client.js';
import { store } from '../../app/app-state/store.js';
import { getOrganizationEmailConfig, isDirectEmailConfigured, sendDirectCustomerEmail } from '../../followups/services/directEmailService.js';
import { communicationRepository } from '../../communication/repositories/communicationRepository.js';

export const campaignDispatchService = {
  /**
   * Dispatch a batch of pending emails from the queue
   * @param {Object} options
   * @param {string} options.campaignId
   * @param {string} options.organizationId
   * @param {number} options.batchSize - Max number of emails to dispatch (e.g. 15 or 20)
   * @param {Function} options.onProgress - Optional progress callback ({ current, total, studentName, success })
   * @returns {Promise<{ sent: number, failed: number, errors: Array }>}
   */
  async dispatchBatch({ campaignId, organizationId, batchSize = 15, onProgress = null }) {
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
    const { data: campaign, error: campErr } = await supabase
      .from('campaigns')
      .select('*')
      .eq('id', campaignId)
      .single();

    if (campErr || !campaign) {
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

    // 4. Fetch the next N pending queue items
    const { data: queueItems, error: queueErr } = await supabase
      .from('campaign_queue')
      .select('*')
      .eq('organization_id', orgId)
      .eq('campaign_id', campaignId)
      .eq('status', 'pending')
      .order('created_at', { ascending: true })
      .limit(Number(batchSize) || 15);

    if (queueErr) {
      throw new Error(queueErr.message || 'Erro ao carregar fila de disparo.');
    }

    if (!queueItems || queueItems.length === 0) {
      return { sent: 0, failed: 0, errors: [], message: 'Nenhum aluno pendente na fila para envio.' };
    }

    const orgName = store.getActiveOrg()?.name || 'Garden Gold';
    const baseUrl = typeof window !== 'undefined' ? window.location.origin : 'https://garden-experience-green.vercel.app';

    let sentCount = 0;
    let failedCount = 0;
    const errors = [];

    for (let i = 0; i < queueItems.length; i++) {
      const item = queueItems[i];

      // Match token for this student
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

      // Generate personalized survey link
      const surveyUrl = `${baseUrl}/?token=${encodeURIComponent(effectiveToken)}&nome=${encodeURIComponent(item.student_name)}&email=${encodeURIComponent(item.student_email)}&telefone=${encodeURIComponent(item.student_phone || '')}&utm_source=email_campaign&utm_campaign=${encodeURIComponent(campaign.name || 'campanha')}`;

      // Replace placeholders
      const studentFirstName = item.student_name.split(' ')[0] || item.student_name;
      const unitDisplay = item.unit_name || orgName;
      const instructorDisplay = item.instructor_name || 'nossa equipe';

      const subject = (campaign.subject_template || 'Como está sendo sua experiência na {{organization_name}}? 🏋️')
        .replace(/\{\{organization_name\}\}/g, orgName)
        .replace(/\{\{student_name\}\}/g, studentFirstName)
        .replace(/\{\{unit_name\}\}/g, unitDisplay);

      const rawBody = (campaign.body_template || 'Olá, {{student_name}}!\n\nQueremos garantir que você tenha a melhor experiência possível na unidade {{unit_name}}.\n\nDe 0 a 10, como você avalia sua experiência conosco?')
        .replace(/\{\{student_name\}\}/g, studentFirstName)
        .replace(/\{\{organization_name\}\}/g, orgName)
        .replace(/\{\{unit_name\}\}/g, unitDisplay)
        .replace(/\{\{instructor_name\}\}/g, instructorDisplay);

      const fullMessage = `${rawBody}\n\n👉 Para responder, basta clicar no link abaixo (leva menos de 1 minuto):\n${surveyUrl}`;

      try {
        await sendDirectCustomerEmail({
          toEmail: item.student_email,
          studentName: item.student_name,
          subject,
          message: fullMessage,
          organizationId: orgId,
          configOverride: emailConfig,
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
            organization_id: orgId,
            channel: 'email',
            direction: 'outbound',
            recipient: item.student_email,
            subject,
            body: `Disparo de pesquisa enviado para ${item.student_name} (${unitDisplay}). Link: ${surveyUrl}`,
          });
        } catch (logErr) {
          console.warn('[dispatchBatch log warning]:', logErr);
        }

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
        console.error(`[dispatchBatch error for ${item.student_email}]:`, sendErr);
        failedCount++;
        errors.push({ student: item.student_name, email: item.student_email, error: sendErr.message });

        await supabase
          .from('campaign_queue')
          .update({
            status: 'failed',
            error_message: sendErr.message || 'Erro de envio',
            updated_at: new Date().toISOString(),
          })
          .eq('id', item.id);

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

      // Small throttle between emails (e.g. 300ms) to ensure smooth sending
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
  }
};
