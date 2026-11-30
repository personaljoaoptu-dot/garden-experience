/**
 * Campaigns & Onboarding Dispatch View Component
 * Handles spreadsheet import (paste & file), deduplication, queue management and batch email dispatch
 */

import { store } from '../../app/app-state/store.js';
import { escapeHtml } from '../../core/utils/sanitizer.js';
import { showToast } from '../../shared/feedback/toast.js';
import { campaignsRepository } from '../repositories/campaignsRepository.js';
import { campaignDispatchService } from '../services/campaignDispatchService.js';
import { parseSpreadsheetText } from '../utils/spreadsheetParser.js';

let activeCampaign = null;
let queueItems = [];
let currentFilter = 'all';
let searchQuery = '';
let isDispatching = false;
let parsedPreviewResult = null;

export async function renderCampaignsView() {
  const container = document.getElementById('campaignsContainer');
  if (!container) return;

  const orgId = store.activeOrgId || store.getActiveOrg()?.id;
  const orgName = store.getActiveOrg()?.name || 'Garden Gold';

  // 1. Fetch or initialize active campaign
  activeCampaign = await campaignsRepository.getOrCreateDefaultCampaign(orgId);
  const campId = activeCampaign?.id;

  // 2. Fetch stats and queue
  const stats = await campaignsRepository.fetchQueueStats(orgId, campId);
  queueItems = await campaignsRepository.fetchQueue({ organizationId: orgId, campaignId: campId });

  // 3. Render HTML
  container.innerHTML = `
    <div class="header-content" style="margin-bottom: 1.25rem;">
      <div style="display:flex; justify-content:space-between; align-items:flex-start; flex-wrap:wrap; gap:1rem;">
        <div>
          <h2 style="font-size:1.45rem; font-weight:800; color:var(--text-title); margin:0; display:flex; align-items:center; gap:0.5rem;">
            🚀 Campanhas & Disparo de Boas-Vindas
          </h2>
          <p style="color:var(--text-muted); font-size:0.85rem; margin:0.35rem 0 0 0;">
            Importe listas de alunos do Google Sheets/Excel e envie pesquisas NPS em lotes diários automáticos com 1 clique.
          </p>
        </div>

        <div style="display:flex; gap:0.6rem; flex-wrap:wrap;">
          <button type="button" id="btnOpenImportModal" class="btn-primary-gold" style="padding:0.55rem 1.1rem; font-weight:700; font-size:0.85rem; display:flex; align-items:center; gap:0.4rem;">
            📋 Importar Planilha de Alunos
          </button>
          <button type="button" id="btnOpenCampaignConfigModal" class="btn-outline-gold" style="padding:0.55rem 0.9rem; font-size:0.85rem; display:flex; align-items:center; gap:0.4rem;">
            ⚙️ Configurar E-mail
          </button>
        </div>
      </div>
    </div>

    <!-- KPI Metric Cards -->
    <div style="display:grid; grid-template-columns: repeat(auto-fit, minmax(170px, 1fr)); gap:0.85rem; margin-bottom:1.35rem;">
      <div class="card-bg" style="padding:1rem; border-radius:10px; border:1px solid rgba(255,255,255,0.08);">
        <div style="font-size:0.75rem; color:var(--text-muted); text-transform:uppercase; letter-spacing:0.05em; margin-bottom:0.35rem;">Total na Fila</div>
        <div style="font-size:1.6rem; font-weight:800; color:var(--text-title);" id="kpiCampTotal">${stats.total}</div>
        <div style="font-size:0.72rem; color:var(--text-muted); margin-top:0.25rem;">Alunos cadastrados</div>
      </div>

      <div class="card-bg" style="padding:1rem; border-radius:10px; border:1px solid rgba(212,175,55,0.3); background:rgba(212,175,55,0.06);">
        <div style="font-size:0.75rem; color:var(--gold-primary); text-transform:uppercase; letter-spacing:0.05em; margin-bottom:0.35rem;">⏳ Aguardando Envio</div>
        <div style="font-size:1.6rem; font-weight:800; color:var(--gold-primary);" id="kpiCampPending">${stats.pending}</div>
        <div style="font-size:0.72rem; color:var(--text-muted); margin-top:0.25rem;">Prontos para disparar</div>
      </div>

      <div class="card-bg" style="padding:1rem; border-radius:10px; border:1px solid rgba(16,185,129,0.3); background:rgba(16,185,129,0.06);">
        <div style="font-size:0.75rem; color:#10b981; text-transform:uppercase; letter-spacing:0.05em; margin-bottom:0.35rem;">✉️ Disparados Hoje</div>
        <div style="font-size:1.6rem; font-weight:800; color:#10b981;" id="kpiCampSentToday">${stats.sentToday}</div>
        <div style="font-size:0.72rem; color:var(--text-muted); margin-top:0.25rem;">Limite diário: ${activeCampaign?.daily_limit || 20}</div>
      </div>

      <div class="card-bg" style="padding:1rem; border-radius:10px; border:1px solid rgba(255,255,255,0.08);">
        <div style="font-size:0.75rem; color:var(--text-muted); text-transform:uppercase; letter-spacing:0.05em; margin-bottom:0.35rem;">🚀 Total Enviados</div>
        <div style="font-size:1.6rem; font-weight:800; color:var(--text-title);" id="kpiCampSent">${stats.sent}</div>
        <div style="font-size:0.72rem; color:var(--text-muted); margin-top:0.25rem;">E-mails entregues</div>
      </div>

      <div class="card-bg" style="padding:1rem; border-radius:10px; border:1px solid rgba(59,130,246,0.3); background:rgba(59,130,246,0.06);">
        <div style="font-size:0.75rem; color:#60a5fa; text-transform:uppercase; letter-spacing:0.05em; margin-bottom:0.35rem;">✅ Respondidas</div>
        <div style="font-size:1.6rem; font-weight:800; color:#60a5fa;" id="kpiCampResponded">${stats.responded}</div>
        <div style="font-size:0.72rem; color:var(--text-muted); margin-top:0.25rem;">
          ${stats.sent > 0 ? `${Math.round((stats.responded / stats.sent) * 100)}% conversão` : '0% conversão'}
        </div>
      </div>
    </div>

    <!-- Batch Dispatch Action Card -->
    <div class="card-bg" style="padding:1.1rem 1.25rem; border-radius:12px; border:1px solid rgba(212,175,55,0.25); background:linear-gradient(135deg, rgba(21,31,24,0.9), rgba(13,17,23,0.9)); margin-bottom:1.35rem;">
      <div style="display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:1rem;">
        <div>
          <div style="font-size:1rem; font-weight:700; color:var(--gold-primary); display:flex; align-items:center; gap:0.4rem;">
            ⚡ Disparo do Lote Diário
          </div>
          <div style="font-size:0.8rem; color:var(--text-muted); margin-top:0.25rem;">
            Envie pesquisas aos poucos para manter excelente entregabilidade no Gmail e dar tempo para sua equipe atender aos retornos.
          </div>
        </div>

        <div style="display:flex; align-items:center; gap:0.75rem; flex-wrap:wrap;">
          <div style="display:flex; align-items:center; gap:0.4rem;">
            <label style="font-size:0.78rem; color:var(--text-muted);">Tamanho do lote:</label>
            <input type="number" id="inputBatchSize" value="${activeCampaign?.daily_limit || 20}" min="1" max="100" style="width:70px; padding:0.4rem 0.5rem; background:rgba(0,0,0,0.3); border:1px solid rgba(255,255,255,0.15); border-radius:6px; color:#fff; text-align:center; font-weight:700; font-size:0.88rem;">
          </div>

          <button type="button" id="btnDispatchBatch" class="btn-primary-gold" ${stats.pending === 0 ? 'disabled' : ''} style="padding:0.55rem 1.25rem; font-weight:800; font-size:0.88rem; box-shadow:0 4px 14px rgba(212,175,55,0.25);">
            🚀 Disparar Lote de Hoje (${Math.min(stats.pending, activeCampaign?.daily_limit || 20)})
          </button>
        </div>
      </div>

      <!-- Live Dispatch Progress Bar (hidden by default) -->
      <div id="dispatchProgressWrapper" style="display:none; margin-top:1rem; padding-top:0.85rem; border-top:1px solid rgba(255,255,255,0.08);">
        <div style="display:flex; justify-content:space-between; font-size:0.78rem; color:var(--text-muted); margin-bottom:0.35rem;">
          <span id="dispatchProgressStatus">Enviando e-mails...</span>
          <span id="dispatchProgressPercent">0%</span>
        </div>
        <div style="height:8px; background:rgba(255,255,255,0.08); border-radius:4px; overflow:hidden;">
          <div id="dispatchProgressBar" style="width:0%; height:100%; background:linear-gradient(90deg, #d4af37, #10b981); transition:width 0.25s ease;"></div>
        </div>
      </div>
    </div>

    <!-- Queue Management Table Card -->
    <div class="card-bg" style="padding:1.15rem; border-radius:12px; border:1px solid rgba(255,255,255,0.08);">
      <div style="display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:0.75rem; margin-bottom:1rem;">
        <!-- Filter Tabs -->
        <div style="display:flex; gap:0.4rem; flex-wrap:wrap;" id="campFilterTabs">
          <button type="button" class="btn-outline-gold btn-sm active" data-filter="all" style="font-size:0.75rem; padding:0.3rem 0.65rem;">
            Todas (<span id="tabCountAll">${queueItems.length}</span>)
          </button>
          <button type="button" class="btn-outline-gold btn-sm" data-filter="pending" style="font-size:0.75rem; padding:0.3rem 0.65rem;">
            ⏳ Pendentes (<span id="tabCountPending">${stats.pending}</span>)
          </button>
          <button type="button" class="btn-outline-gold btn-sm" data-filter="sent" style="font-size:0.75rem; padding:0.3rem 0.65rem;">
            🚀 Enviadas (<span id="tabCountSent">${stats.sent}</span>)
          </button>
          <button type="button" class="btn-outline-gold btn-sm" data-filter="responded" style="font-size:0.75rem; padding:0.3rem 0.65rem;">
            ✅ Respondidas (<span id="tabCountResponded">${stats.responded}</span>)
          </button>
        </div>

        <!-- Search Bar -->
        <div style="position:relative; min-width:240px;">
          <input type="text" id="inputCampSearch" placeholder="Buscar por aluno, e-mail, instrutor..." class="text-input" style="padding:0.4rem 0.8rem; font-size:0.8rem; border-radius:8px;">
        </div>
      </div>

      <!-- Queue Table -->
      <div style="overflow-x:auto;">
        <table class="data-table" style="width:100%; font-size:0.82rem; border-collapse:collapse;">
          <thead>
            <tr style="border-bottom:1px solid rgba(255,255,255,0.1); text-align:left; color:var(--text-muted); font-size:0.74rem; text-transform:uppercase; letter-spacing:0.04em;">
              <th style="padding:0.6rem 0.75rem;">Aluno / ID EVO</th>
              <th style="padding:0.6rem 0.75rem;">E-mail / Telefone</th>
              <th style="padding:0.6rem 0.75rem;">Unidade</th>
              <th style="padding:0.6rem 0.75rem;">Instrutor</th>
              <th style="padding:0.6rem 0.75rem;">Data Onboarding</th>
              <th style="padding:0.6rem 0.75rem; text-align:center;">Status</th>
              <th style="padding:0.6rem 0.75rem;">Data Envio</th>
              <th style="padding:0.6rem 0.75rem; text-align:center;">Ações</th>
            </tr>
          </thead>
          <tbody id="campQueueTableBody">
            ${renderQueueRows(queueItems)}
          </tbody>
        </table>
      </div>
    </div>

    <!-- MODAL: Import Students (Paste / File) -->
    <div id="modalImportStudents" class="modal-overlay" style="display:none; position:fixed; inset:0; background:rgba(0,0,0,0.85); z-index:9999; justify-content:center; align-items:center; padding:1rem; overflow-y:auto;">
      <div class="card-bg" style="width:100%; max-width:760px; padding:1.5rem; border-radius:14px; border:1px solid var(--gold-primary); box-shadow:0 12px 36px rgba(0,0,0,0.7); max-height:90vh; overflow-y:auto;">
        <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:1rem; border-bottom:1px solid rgba(255,255,255,0.08); padding-bottom:0.75rem;">
          <div>
            <h3 style="font-size:1.15rem; font-weight:800; color:var(--gold-primary); margin:0;">
              📋 Importar Alunos de Boas-Vindas
            </h3>
            <p style="font-size:0.78rem; color:var(--text-muted); margin:0.25rem 0 0 0;">
              Cole linhas copiadas do Google Sheets ou suba seu arquivo. O sistema detecta as colunas automaticamente.
            </p>
          </div>
          <button type="button" id="btnCloseImportModal" style="background:none; border:none; color:var(--text-muted); font-size:1.4rem; cursor:pointer;">✕</button>
        </div>

        <!-- Options row -->
        <div style="display:grid; grid-template-columns:repeat(auto-fit, minmax(220px, 1fr)); gap:0.85rem; margin-bottom:1rem;">
          <div>
            <label style="font-size:0.78rem; font-weight:600; color:var(--text-muted); display:block; margin-bottom:0.3rem;">Unidade Padrão:</label>
            <select id="selectImportDefaultUnit" class="text-input" style="padding:0.45rem 0.65rem; font-size:0.82rem;">
              <option value="">Detectar da planilha / Todas</option>
              ${(store.UNITS || []).map(u => `<option value="${escapeHtml(u.name)}">${escapeHtml(u.name)}</option>`).join('')}
            </select>
          </div>

          <div style="display:flex; align-items:flex-end;">
            <label style="display:flex; align-items:center; gap:0.45rem; cursor:pointer; font-size:0.8rem; color:var(--text-main);">
              <input type="checkbox" id="chkFilterOnlyDone" checked style="accent-color:var(--gold-primary); width:16px; height:16px;">
              <span>Apenas alunos com <strong>CONTATO = FEITO</strong></span>
            </label>
          </div>
        </div>

        <!-- Tabs: Paste vs File -->
        <div style="display:flex; gap:0.5rem; margin-bottom:0.75rem; border-bottom:1px solid rgba(255,255,255,0.08); padding-bottom:0.4rem;">
          <button type="button" id="tabImportPaste" class="btn-outline-gold btn-sm active" style="font-size:0.8rem; padding:0.35rem 0.8rem;">
            📋 Copiar & Colar Direto (Ctrl+V)
          </button>
          <button type="button" id="tabImportFile" class="btn-outline-gold btn-sm" style="font-size:0.8rem; padding:0.35rem 0.8rem;">
            📁 Carregar Arquivo (.xlsx, .csv)
          </button>
        </div>

        <!-- Pane 1: Paste Text -->
        <div id="paneImportPaste">
          <textarea id="txtImportSpreadsheet" rows="6" class="textarea-input" placeholder="Dica: No Google Sheets, selecione as linhas dos alunos (incluindo o cabeçalho se quiser), dê Ctrl+C e cole aqui diretamente (Ctrl+V)..." style="font-family:monospace; font-size:0.76rem; width:100%;"></textarea>
        </div>

        <!-- Pane 2: File Upload (hidden by default) -->
        <div id="paneImportFile" style="display:none;">
          <div style="border:2px dashed rgba(212,175,55,0.4); border-radius:10px; padding:1.5rem; text-align:center; background:rgba(0,0,0,0.2);">
            <input type="file" id="fileImportSpreadsheet" accept=".csv,.tsv,.txt" style="display:none;">
            <button type="button" id="btnTriggerFileSelect" class="btn-outline-gold btn-sm" style="margin-bottom:0.5rem;">
              Escolher Arquivo no Computador (.csv, .tsv)
            </button>
            <div id="fileUploadName" style="font-size:0.78rem; color:var(--text-muted);">Formatos suportados: CSV, TSV (exportados do Google Sheets ou Excel)</div>
          </div>
        </div>

        <div style="margin-top:0.85rem; display:flex; justify-content:space-between; align-items:center;">
          <span style="font-size:0.74rem; color:var(--text-muted);">
            💡 O sistema identifica Nome, E-mail, Telefone, ID EVO, Instrutor e Data automaticamente.
          </span>
          <button type="button" id="btnAnalyzeSpreadsheet" class="btn-primary-gold btn-sm" style="padding:0.45rem 1rem; font-weight:700;">
            🔍 Analisar Linhas
          </button>
        </div>

        <!-- Preview Results Box (hidden until parsed) -->
        <div id="importPreviewBox" style="display:none; margin-top:1.25rem; padding-top:1rem; border-top:1px solid rgba(255,255,255,0.1);">
          <div id="importPreviewSummary" style="font-size:0.84rem; margin-bottom:0.75rem;"></div>

          <div style="max-height:180px; overflow-y:auto; border:1px solid rgba(255,255,255,0.08); border-radius:8px; margin-bottom:1rem;">
            <table class="data-table" style="width:100%; font-size:0.74rem; border-collapse:collapse;">
              <thead>
                <tr style="background:rgba(0,0,0,0.3); color:var(--text-muted);">
                  <th style="padding:0.4rem 0.6rem;">Aluno</th>
                  <th style="padding:0.4rem 0.6rem;">E-mail</th>
                  <th style="padding:0.4rem 0.6rem;">Unidade</th>
                  <th style="padding:0.4rem 0.6rem;">Instrutor</th>
                  <th style="padding:0.4rem 0.6rem;">Contato</th>
                </tr>
              </thead>
              <tbody id="importPreviewTableBody"></tbody>
            </table>
          </div>

          <div style="display:flex; justify-content:flex-end; gap:0.6rem;">
            <button type="button" id="btnCancelImport" class="btn-outline-gold btn-sm" style="padding:0.45rem 0.85rem;">
              Cancelar
            </button>
            <button type="button" id="btnConfirmImport" class="btn-primary-gold btn-sm" style="padding:0.45rem 1.25rem; font-weight:800;">
              ✅ Confirmar e Adicionar à Fila
            </button>
          </div>
        </div>
      </div>
    </div>

    <!-- MODAL: Campaign Config -->
    <div id="modalCampaignConfig" class="modal-overlay" style="display:none; position:fixed; inset:0; background:rgba(0,0,0,0.85); z-index:9999; justify-content:center; align-items:center; padding:1rem; overflow-y:auto;">
      <div class="card-bg" style="width:100%; max-width:650px; padding:1.5rem; border-radius:14px; border:1px solid var(--gold-primary); box-shadow:0 12px 36px rgba(0,0,0,0.7);">
        <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:1rem; border-bottom:1px solid rgba(255,255,255,0.08); padding-bottom:0.75rem;">
          <h3 style="font-size:1.15rem; font-weight:800; color:var(--gold-primary); margin:0;">
            ⚙️ Configurações da Campanha de Boas-Vindas
          </h3>
          <button type="button" id="btnCloseConfigModal" style="background:none; border:none; color:var(--text-muted); font-size:1.4rem; cursor:pointer;">✕</button>
        </div>

        <div style="margin-bottom:0.85rem;">
          <label style="font-size:0.78rem; font-weight:600; color:var(--text-muted); display:block; margin-bottom:0.3rem;">Limite Diário Recomendado de Envios:</label>
          <input type="number" id="cfgCampDailyLimit" value="${activeCampaign?.daily_limit || 20}" min="5" max="100" class="text-input" style="width:120px;">
          <span style="font-size:0.72rem; color:var(--text-muted); display:block; margin-top:0.25rem;">
            💡 Recomendamos entre 15 e 30 por dia para manter 100% de entrega no Gmail sem cair em spam.
          </span>
        </div>

        <div style="margin-bottom:0.85rem;">
          <label style="font-size:0.78rem; font-weight:600; color:var(--text-muted); display:block; margin-bottom:0.3rem;">Assunto do E-mail:</label>
          <input type="text" id="cfgCampSubject" value="${escapeHtml(activeCampaign?.subject_template || 'Como foi sua experiência de boas-vindas na {{organization_name}}? 🏋️')}" class="text-input">
        </div>

        <div style="margin-bottom:0.85rem;">
          <label style="font-size:0.78rem; font-weight:600; color:var(--text-muted); display:block; margin-bottom:0.3rem;">Mensagem do E-mail:</label>
          <textarea id="cfgCampBody" rows="5" class="textarea-input" style="font-size:0.82rem;">${escapeHtml(activeCampaign?.body_template || '')}</textarea>
          <div style="font-size:0.72rem; color:var(--text-muted); margin-top:0.3rem; line-height:1.4;">
            Tags automáticas disponíveis: <code style="color:var(--gold-primary);">{{student_name}}</code>, <code style="color:var(--gold-primary);">{{organization_name}}</code>, <code style="color:var(--gold-primary);">{{unit_name}}</code>, <code style="color:var(--gold-primary);">{{instructor_name}}</code>.
            <br>O link exclusivo da pesquisa com identificação automática é anexado ao final do e-mail.
          </div>
        </div>

        <div style="display:flex; justify-content:flex-end; gap:0.6rem; margin-top:1.2rem;">
          <button type="button" id="btnCancelConfig" class="btn-outline-gold btn-sm" style="padding:0.45rem 0.85rem;">
            Cancelar
          </button>
          <button type="button" id="btnSaveCampaignConfig" class="btn-primary-gold btn-sm" style="padding:0.45rem 1.25rem; font-weight:800;">
            💾 Salvar Configurações
          </button>
        </div>
      </div>
    </div>
  `;

  attachCampaignHandlers();
}

function renderQueueRows(items) {
  if (!items || items.length === 0) {
    return `
      <tr>
        <td colspan="8" style="text-align:center; padding:2.5rem 1rem; color:var(--text-muted);">
          Nenhum aluno cadastrado na fila ainda.<br>
          <span style="font-size:0.78rem; color:var(--gold-primary); margin-top:0.35rem; display:inline-block;">
            Clique no botão acima <strong>"Importar Planilha de Alunos"</strong> para adicionar seus contatos do Google Sheets!
          </span>
        </td>
      </tr>
    `;
  }

  return items.map(item => {
    let statusBadge = '<span style="display:inline-block; padding:0.2rem 0.6rem; border-radius:999px; font-size:0.72rem; font-weight:700; background:rgba(212,175,55,0.15); color:var(--gold-primary); border:1px solid rgba(212,175,55,0.3);">⏳ Pendente</span>';
    if (item.status === 'sent') {
      statusBadge = '<span style="display:inline-block; padding:0.2rem 0.6rem; border-radius:999px; font-size:0.72rem; font-weight:700; background:rgba(16,185,129,0.15); color:#10b981; border:1px solid rgba(16,185,129,0.3);">🚀 Enviado</span>';
    } else if (item.status === 'responded') {
      statusBadge = '<span style="display:inline-block; padding:0.2rem 0.6rem; border-radius:999px; font-size:0.72rem; font-weight:700; background:rgba(59,130,246,0.15); color:#60a5fa; border:1px solid rgba(59,130,246,0.3);">✅ Respondido</span>';
    } else if (item.status === 'failed') {
      statusBadge = `<span style="display:inline-block; padding:0.2rem 0.6rem; border-radius:999px; font-size:0.72rem; font-weight:700; background:rgba(239,68,68,0.15); color:#f87171; border:1px solid rgba(239,68,68,0.3);" title="${escapeHtml(item.error_message || '')}">⚠️ Falha</span>`;
    }

    const sentDateFormatted = item.sent_at
      ? new Date(item.sent_at).toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' })
      : '—';

    const onbDateFormatted = item.onboarding_date
      ? item.onboarding_date.split('-').reverse().join('/')
      : '—';

    return `
      <tr style="border-bottom:1px solid rgba(255,255,255,0.05); transition:background 0.15s;" onmouseover="this.style.background='rgba(255,255,255,0.02)'" onmouseout="this.style.background='transparent'">
        <td style="padding:0.65rem 0.75rem;">
          <div style="font-weight:700; color:var(--text-title);">${escapeHtml(item.student_name)}</div>
          ${item.external_evo_id ? `<div style="font-size:0.7rem; color:var(--text-muted);">ID EVO: ${escapeHtml(item.external_evo_id)}</div>` : ''}
        </td>
        <td style="padding:0.65rem 0.75rem;">
          <div style="color:var(--text-main);">${escapeHtml(item.student_email)}</div>
          ${item.student_phone ? `<div style="font-size:0.7rem; color:var(--text-muted);">${escapeHtml(item.student_phone)}</div>` : ''}
        </td>
        <td style="padding:0.65rem 0.75rem; color:var(--text-muted);">${escapeHtml(item.unit_name || '—')}</td>
        <td style="padding:0.65rem 0.75rem; color:var(--text-muted);">${escapeHtml(item.instructor_name || '—')}</td>
        <td style="padding:0.65rem 0.75rem; color:var(--text-muted); font-size:0.78rem;">${onbDateFormatted}</td>
        <td style="padding:0.65rem 0.75rem; text-align:center;">${statusBadge}</td>
        <td style="padding:0.65rem 0.75rem; font-size:0.78rem; color:var(--text-muted);">${sentDateFormatted}</td>
        <td style="padding:0.65rem 0.75rem; text-align:center;">
          <button type="button" class="btn-delete-queue-item" data-id="${item.id}" style="background:none; border:none; color:#f87171; cursor:pointer; font-size:0.85rem; padding:0.2rem 0.4rem;" title="Remover da fila">
            🗑️
          </button>
        </td>
      </tr>
    `;
  }).join('');
}

function attachCampaignHandlers() {
  const modalImport = document.getElementById('modalImportStudents');
  const modalConfig = document.getElementById('modalCampaignConfig');

  // Open / Close Import Modal
  document.getElementById('btnOpenImportModal')?.addEventListener('click', () => {
    if (modalImport) modalImport.style.display = 'flex';
  });
  document.getElementById('btnCloseImportModal')?.addEventListener('click', () => {
    if (modalImport) modalImport.style.display = 'none';
  });
  document.getElementById('btnCancelImport')?.addEventListener('click', () => {
    if (modalImport) modalImport.style.display = 'none';
  });

  // Open / Close Config Modal
  document.getElementById('btnOpenCampaignConfigModal')?.addEventListener('click', () => {
    if (modalConfig) modalConfig.style.display = 'flex';
  });
  document.getElementById('btnCloseConfigModal')?.addEventListener('click', () => {
    if (modalConfig) modalConfig.style.display = 'none';
  });
  document.getElementById('btnCancelConfig')?.addEventListener('click', () => {
    if (modalConfig) modalConfig.style.display = 'none';
  });

  // Import Tabs: Paste vs File
  const tabPaste = document.getElementById('tabImportPaste');
  const tabFile = document.getElementById('tabImportFile');
  const panePaste = document.getElementById('paneImportPaste');
  const paneFile = document.getElementById('paneImportFile');

  tabPaste?.addEventListener('click', () => {
    tabPaste.classList.add('active');
    tabFile?.classList.remove('active');
    if (panePaste) panePaste.style.display = 'block';
    if (paneFile) paneFile.style.display = 'none';
  });

  tabFile?.addEventListener('click', () => {
    tabFile.classList.add('active');
    tabPaste?.classList.remove('active');
    if (panePaste) panePaste.style.display = 'none';
    if (paneFile) paneFile.style.display = 'block';
  });

  // File Select Trigger
  const fileInput = document.getElementById('fileImportSpreadsheet');
  const fileSelectBtn = document.getElementById('btnTriggerFileSelect');
  const fileNameLabel = document.getElementById('fileUploadName');

  fileSelectBtn?.addEventListener('click', () => fileInput?.click());
  fileInput?.addEventListener('change', (e) => {
    const file = e.target.files?.[0];
    if (file) {
      if (fileNameLabel) fileNameLabel.textContent = `Arquivo selecionado: ${file.name} (${Math.round(file.size / 1024)} KB)`;
      const reader = new FileReader();
      reader.onload = (event) => {
        const text = event.target?.result;
        const txtArea = document.getElementById('txtImportSpreadsheet');
        if (txtArea && text) {
          txtArea.value = text;
        }
      };
      reader.readAsText(file);
    }
  });

  // Analyze Spreadsheet button
  document.getElementById('btnAnalyzeSpreadsheet')?.addEventListener('click', () => {
    const rawText = document.getElementById('txtImportSpreadsheet')?.value || '';
    const defaultUnit = document.getElementById('selectImportDefaultUnit')?.value || '';
    const filterOnlyDone = document.getElementById('chkFilterOnlyDone')?.checked !== false;

    if (!rawText.trim()) {
      showToast('⚠️ Cole o conteúdo copiado do Google Sheets antes de analisar.', 'warning');
      return;
    }

    parsedPreviewResult = parseSpreadsheetText(rawText, { defaultUnit, filterOnlyDone });

    const previewBox = document.getElementById('importPreviewBox');
    const summaryEl = document.getElementById('importPreviewSummary');
    const tableBody = document.getElementById('importPreviewTableBody');

    if (!previewBox || !summaryEl || !tableBody) return;

    previewBox.style.display = 'block';

    if (parsedPreviewResult.validRows.length === 0) {
      summaryEl.innerHTML = `
        <div style="color:#f87171; font-weight:700;">
          ⚠️ Nenhum aluno válido encontrado para importação.
        </div>
        <div style="font-size:0.75rem; color:var(--text-muted); margin-top:0.25rem;">
          ${parsedPreviewResult.filteredOut.length} linha(s) ignoradas por não estarem com status 'FEITO', e ${parsedPreviewResult.invalidRows.length} linha(s) com e-mail/nome ausente ou inválido.
        </div>
      `;
      tableBody.innerHTML = '<tr><td colspan="5" style="text-align:center; padding:1rem; color:var(--text-muted);">Nenhum dado válido para exibir.</td></tr>';
      document.getElementById('btnConfirmImport').disabled = true;
      return;
    }

    document.getElementById('btnConfirmImport').disabled = false;
    summaryEl.innerHTML = `
      <div style="color:#10b981; font-weight:700;">
        ✅ <strong>${parsedPreviewResult.validRows.length}</strong> alunos prontos para serem adicionados à fila!
      </div>
      <div style="font-size:0.75rem; color:var(--text-muted); margin-top:0.25rem;">
        ${parsedPreviewResult.filteredOut.length > 0 ? `(${parsedPreviewResult.filteredOut.length} linhas ignoradas por status 'AGUARDA')` : ''}
        ${parsedPreviewResult.invalidRows.length > 0 ? `• (${parsedPreviewResult.invalidRows.length} linhas com e-mail ausente/inválido)` : ''}
      </div>
    `;

    // Render preview of first 5 items
    const sample = parsedPreviewResult.validRows.slice(0, 5);
    tableBody.innerHTML = sample.map(r => `
      <tr style="border-bottom:1px solid rgba(255,255,255,0.05);">
        <td style="padding:0.4rem 0.6rem; font-weight:700; color:var(--text-title);">${escapeHtml(r.student_name)}</td>
        <td style="padding:0.4rem 0.6rem; color:var(--gold-primary);">${escapeHtml(r.student_email)}</td>
        <td style="padding:0.4rem 0.6rem; color:var(--text-muted);">${escapeHtml(r.unit_name || defaultUnit || '—')}</td>
        <td style="padding:0.4rem 0.6rem; color:var(--text-muted);">${escapeHtml(r.instructor_name || '—')}</td>
        <td style="padding:0.4rem 0.6rem; color:#10b981;">FEITO</td>
      </tr>
    `).join('');
  });

  // Confirm Import button
  document.getElementById('btnConfirmImport')?.addEventListener('click', async () => {
    if (!parsedPreviewResult || parsedPreviewResult.validRows.length === 0) return;

    const confirmBtn = document.getElementById('btnConfirmImport');
    if (confirmBtn) {
      confirmBtn.disabled = true;
      confirmBtn.textContent = '⏳ Gravando na Fila...';
    }

    try {
      const orgId = store.activeOrgId || store.getActiveOrg()?.id;
      const defaultUnit = document.getElementById('selectImportDefaultUnit')?.value || '';

      const res = await campaignsRepository.addToQueue({
        campaignId: activeCampaign?.id,
        organizationId: orgId,
        records: parsedPreviewResult.validRows,
        defaultUnitName: defaultUnit,
      });

      showToast(`🎉 ${res.inserted} alunos adicionados à fila com sucesso! ${res.duplicates > 0 ? `(${res.duplicates} duplicados ignorados)` : ''}`, 'success');

      if (modalImport) modalImport.style.display = 'none';
      await renderCampaignsView();
    } catch (err) {
      showToast(`⚠️ Erro ao salvar alunos: ${err.message}`, 'error');
    } finally {
      if (confirmBtn) {
        confirmBtn.disabled = false;
        confirmBtn.textContent = '✅ Confirmar e Adicionar à Fila';
      }
    }
  });

  // Save Campaign Config
  document.getElementById('btnSaveCampaignConfig')?.addEventListener('click', async () => {
    const dailyLimit = Number(document.getElementById('cfgCampDailyLimit')?.value) || 20;
    const subject = document.getElementById('cfgCampSubject')?.value.trim();
    const body = document.getElementById('cfgCampBody')?.value.trim();

    if (!subject) {
      showToast('⚠️ Informe o assunto do e-mail.', 'warning');
      return;
    }

    try {
      await campaignsRepository.updateCampaign(activeCampaign?.id, {
        daily_limit: dailyLimit,
        subject_template: subject,
        body_template: body,
      });

      showToast('✅ Configurações da campanha salvas com sucesso!', 'success');
      if (modalConfig) modalConfig.style.display = 'none';
      await renderCampaignsView();
    } catch (err) {
      showToast(`⚠️ Erro ao salvar: ${err.message}`, 'error');
    }
  });

  // Dispatch Daily Batch Button
  document.getElementById('btnDispatchBatch')?.addEventListener('click', async () => {
    if (isDispatching) return;

    const batchSize = Number(document.getElementById('inputBatchSize')?.value) || activeCampaign?.daily_limit || 20;
    const dispatchBtn = document.getElementById('btnDispatchBatch');
    const progressWrapper = document.getElementById('dispatchProgressWrapper');
    const progressBar = document.getElementById('dispatchProgressBar');
    const progressStatus = document.getElementById('dispatchProgressStatus');
    const progressPercent = document.getElementById('dispatchProgressPercent');

    if (!confirm(`Deseja iniciar o disparo do lote de hoje com até ${batchSize} alunos?`)) {
      return;
    }

    isDispatching = true;
    if (dispatchBtn) {
      dispatchBtn.disabled = true;
      dispatchBtn.textContent = '⏳ Disparando e-mails...';
    }
    if (progressWrapper) progressWrapper.style.display = 'block';

    try {
      const orgId = store.activeOrgId || store.getActiveOrg()?.id;
      const result = await campaignDispatchService.dispatchBatch({
        campaignId: activeCampaign?.id,
        organizationId: orgId,
        batchSize,
        onProgress: ({ current, total, studentName, success }) => {
          const pct = Math.round((current / total) * 100);
          if (progressBar) progressBar.style.width = `${pct}%`;
          if (progressPercent) progressPercent.textContent = `${pct}%`;
          if (progressStatus) progressStatus.textContent = `Enviando para ${studentName} (${current}/${total})...`;
        }
      });

      if (result.sent > 0) {
        showToast(`🚀 Sucesso! ${result.sent} e-mails de pesquisa disparados com sucesso!`, 'success');
      } else {
        showToast(result.message || 'Nenhum e-mail disparado.', 'warning');
      }

      await renderCampaignsView();
    } catch (err) {
      console.error('[Dispatch Error]:', err);
      showToast(`⚠️ ${err.message || 'Erro ao disparar lote de e-mails.'}`, 'error');
    } finally {
      isDispatching = false;
      if (dispatchBtn) {
        dispatchBtn.disabled = false;
        dispatchBtn.textContent = '🚀 Disparar Lote de Hoje';
      }
      if (progressWrapper) {
        setTimeout(() => {
          progressWrapper.style.display = 'none';
        }, 3000);
      }
    }
  });

  // Filter Tabs
  document.querySelectorAll('#campFilterTabs button').forEach(btn => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('#campFilterTabs button').forEach(b => b.classList.remove('active'));
      btn.classList.add('active');
      currentFilter = btn.getAttribute('data-filter') || 'all';
      filterAndRenderTable();
    });
  });

  // Search Input
  document.getElementById('inputCampSearch')?.addEventListener('input', (e) => {
    searchQuery = (e.target.value || '').toLowerCase().trim();
    filterAndRenderTable();
  });

  // Delete Queue Item Handlers
  document.getElementById('campQueueTableBody')?.addEventListener('click', async (e) => {
    const delBtn = e.target.closest('.btn-delete-queue-item');
    if (!delBtn) return;
    const itemId = delBtn.getAttribute('data-id');
    if (!itemId) return;

    if (confirm('Deseja remover este aluno da fila de disparo?')) {
      const ok = await campaignsRepository.deleteQueueItem(itemId);
      if (ok) {
        showToast('Aluno removido da fila.', 'success');
        await renderCampaignsView();
      }
    }
  });
}

function filterAndRenderTable() {
  const tbody = document.getElementById('campQueueTableBody');
  if (!tbody) return;

  let filtered = queueItems;

  if (currentFilter !== 'all') {
    filtered = filtered.filter(item => item.status === currentFilter);
  }

  if (searchQuery) {
    filtered = filtered.filter(item => {
      const name = (item.student_name || '').toLowerCase();
      const email = (item.student_email || '').toLowerCase();
      const phone = (item.student_phone || '').toLowerCase();
      const instructor = (item.instructor_name || '').toLowerCase();
      const unit = (item.unit_name || '').toLowerCase();
      return name.includes(searchQuery) || email.includes(searchQuery) || phone.includes(searchQuery) || instructor.includes(searchQuery) || unit.includes(searchQuery);
    });
  }

  tbody.innerHTML = renderQueueRows(filtered);
}
