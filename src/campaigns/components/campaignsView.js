/**
 * Campaigns & Dispatch View Component
 * Handles spreadsheet import (paste, file, and inline interactive spreadsheet entry),
 * deduplication, queue management and batch email dispatch
 */

import { store } from '../../app/app-state/store.js';
import { supabase } from '../../core/supabase/client.js';
import { escapeHtml } from '../../core/utils/sanitizer.js';
import { showToast } from '../../shared/feedback/toast.js';
import { validateEmail, validateFullName } from '../../core/utils/validators.js';
import { campaignsRepository } from '../repositories/campaignsRepository.js';
import { campaignDispatchService } from '../services/campaignDispatchService.js';
import { parseSpreadsheetText } from '../utils/spreadsheetParser.js';
import { matchesCampaignUnit, buildCampaignUnitOptions, computeQueueStats, sortQueueItemsByDate } from '../utils/campaignUnitFilter.js';

let activeCampaign = null;
let queueItems = [];
let currentFilter = 'all';
let currentUnitFilter = 'all';
let currentDateSort = 'asc';
let searchQuery = '';
let isDispatching = false;
let parsedPreviewResult = null;
let campaignRealtimeChannel = null;
let campaignPollingTimer = null;
let isRefreshingData = false;
let globalHeaderUnitListenerBound = false;

function getUnitFilteredItems() {
  const units = store.UNITS || [];
  return queueItems.filter(item => matchesCampaignUnit(item, currentUnitFilter, units));
}

function getStatusFilteredItemsForUnitCounts() {
  if (currentFilter === 'all') return queueItems;
  return queueItems.filter(item => item.status === currentFilter);
}

function getShortUnitPillLabel(label) {
  return String(label || '').replace(/^Garden\s+Gold\s+/i, '').trim() || label;
}

function getActiveStatusFilterLabel() {
  if (currentFilter === 'sent') return 'Enviadas';
  if (currentFilter === 'pending') return 'Pendentes';
  if (currentFilter === 'responded') return 'Respondidas';
  return 'Fila';
}

function renderUnitSelectOptionsHtml() {
  const statusItems = getStatusFilteredItemsForUnitCounts();
  const { totalCount, options } = buildCampaignUnitOptions(store.UNITS || [], statusItems);
  const allOpt = `<option value="all" ${currentUnitFilter === 'all' ? 'selected' : ''}>🏢 Todas as Unidades (${totalCount})</option>`;
  const unitOpts = options.map(opt => {
    const selected = opt.value === currentUnitFilter ? 'selected' : '';
    return `<option value="${escapeHtml(opt.value)}" ${selected}>🏢 ${escapeHtml(opt.label)} (${opt.count})</option>`;
  }).join('');
  return allOpt + unitOpts;
}

function renderUnitFilterPillsHtml() {
  const statusItems = getStatusFilteredItemsForUnitCounts();
  const { totalCount, options } = buildCampaignUnitOptions(store.UNITS || [], statusItems);
  const contextLabel = getActiveStatusFilterLabel();

  const pillStyle = (active) => active
    ? 'padding:0.28rem 0.7rem; font-size:0.74rem; font-weight:700; border-radius:999px; cursor:pointer; border:1px solid var(--gold-primary); background:rgba(212,175,55,0.18); color:var(--gold-primary); transition:all 0.15s;'
    : 'padding:0.28rem 0.7rem; font-size:0.74rem; font-weight:600; border-radius:999px; cursor:pointer; border:1px solid rgba(255,255,255,0.12); background:rgba(255,255,255,0.03); color:var(--text-muted); transition:all 0.15s;';

  const allBtn = `
    <button type="button" class="camp-unit-pill" data-unit="all" style="${pillStyle(currentUnitFilter === 'all')}">
      🏢 Todas (${totalCount})
    </button>
  `;

  const unitBtns = options.map(opt => {
    const isActive = opt.value === currentUnitFilter;
    const shortLabel = getShortUnitPillLabel(opt.label);
    return `
      <button type="button" class="camp-unit-pill" data-unit="${escapeHtml(opt.value)}" style="${pillStyle(isActive)}">
        ${escapeHtml(shortLabel)} (${opt.count})
      </button>
    `;
  }).join('');

  return `
    <span style="font-size:0.74rem; font-weight:600; color:var(--text-muted); margin-right:0.2rem; white-space:nowrap;">
      🏢 Filtrar ${escapeHtml(contextLabel)} por Unidade:
    </span>
    ${allBtn}
    ${unitBtns}
  `;
}

export async function renderCampaignsView() {
  const container = document.getElementById('campaignsContainer');
  if (!container) return;

  const orgId = store.activeOrgId || store.getActiveOrg()?.id;
  const orgName = store.getActiveOrg()?.name || 'Garden Gold';

  // 1. Fetch or initialize active campaign
  activeCampaign = await campaignsRepository.getOrCreateDefaultCampaign(orgId);
  const campId = activeCampaign?.id;

  // 2. Fetch stats and queue
  const allStats = await campaignsRepository.fetchQueueStats(orgId, campId);
  queueItems = await campaignsRepository.fetchQueue({ organizationId: orgId, campaignId: campId });

  // Compute displayed KPI/tab stats for currently selected unit (or all)
  const unitFilteredItems = getUnitFilteredItems();
  const stats = currentUnitFilter === 'all' ? allStats : computeQueueStats(unitFilteredItems);

  // 3. Render HTML
  container.innerHTML = `
    <div class="header-content" style="margin-bottom: 1.25rem;">
      <div style="display:flex; justify-content:space-between; align-items:flex-start; flex-wrap:wrap; gap:1rem;">
        <div>
          <h2 style="font-size:1.45rem; font-weight:800; color:var(--text-title); margin:0; display:flex; align-items:center; gap:0.5rem; flex-wrap:wrap;">
            <span>🚀 Campanhas & Disparos</span>
            <span style="display:inline-flex; align-items:center; gap:0.35rem; font-size:0.75rem; color:#10b981; background:rgba(16,185,129,0.12); border:1px solid rgba(16,185,129,0.3); padding:0.18rem 0.6rem; border-radius:999px; font-weight:600;">
              <span style="width:7px; height:7px; background:#10b981; border-radius:50%; box-shadow:0 0 8px #10b981; animation:pulse 2s infinite;"></span>
              Tempo Real Ativo
            </span>
          </h2>
          <p style="color:var(--text-muted); font-size:0.85rem; margin:0.35rem 0 0 0;">
            Gerencie sua lista de alunos diretamente no sistema ou importe do Google Sheets/Excel para disparar pesquisas NPS em lotes diários.
          </p>
        </div>

        <div style="display:flex; gap:0.6rem; flex-wrap:wrap; align-items:center;">
          <button type="button" id="btnRefreshCampaignData" class="btn-outline-gold" style="padding:0.55rem 0.9rem; font-size:0.85rem; display:flex; align-items:center; gap:0.4rem; cursor:pointer;" title="Recarregar dados da fila em tempo real">
            <span class="campaign-refresh-icon" style="display:inline-block; font-size:0.95rem;">🔄</span>
            <span id="btnRefreshCampaignText">Atualizar</span>
          </button>
          <button type="button" id="btnOpenAddManualModal" class="btn-primary-gold" style="padding:0.55rem 1rem; font-weight:700; font-size:0.85rem; display:flex; align-items:center; gap:0.4rem;">
            ➕ Novo Aluno
          </button>
          <button type="button" id="btnOpenImportModal" class="btn-outline-gold" style="padding:0.55rem 1rem; font-weight:700; font-size:0.85rem; display:flex; align-items:center; gap:0.4rem;">
            📋 Importar / Planilha Integrada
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
        <div style="font-size:1.6rem; font-weight:800; color:var(--text-title);" id="kpiCampSent">${stats.totalDelivered || (stats.sent + stats.responded)}</div>
        <div style="font-size:0.72rem; color:var(--text-muted); margin-top:0.25rem;">E-mails / WhatsApp entregues</div>
      </div>

      <div class="card-bg" style="padding:1rem; border-radius:10px; border:1px solid rgba(59,130,246,0.3); background:rgba(59,130,246,0.06);">
        <div style="font-size:0.75rem; color:#60a5fa; text-transform:uppercase; letter-spacing:0.05em; margin-bottom:0.35rem;">✅ Respondidas</div>
        <div style="font-size:1.6rem; font-weight:800; color:#60a5fa;" id="kpiCampResponded">${stats.responded}</div>
        <div style="font-size:0.72rem; color:var(--text-muted); margin-top:0.25rem;">
          ${(stats.sent + stats.responded) > 0 ? `${Math.round((stats.responded / (stats.sent + stats.responded)) * 100)}% conversão` : '0% conversão'}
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

        <div style="display:flex; align-items:center; gap:0.6rem; flex-wrap:wrap;">
          <div style="display:flex; align-items:center; gap:0.35rem;">
            <label style="font-size:0.78rem; color:var(--text-muted);">Divisão:</label>
            <select id="selectDispatchMode" style="padding:0.42rem 0.65rem; background:rgba(0,0,0,0.45); border:1px solid rgba(212,175,55,0.3); border-radius:6px; color:#fff; font-size:0.82rem; font-weight:600;">
              <option value="balanced" selected>⚖️ Equilibrado (10 por unidade)</option>
              <option value="all">📋 Geral (Por ordem da fila)</option>
              <option value="Joquei">🏢 Só Jóquei</option>
              <option value="Bandeirantes">🏢 Só Bandeirantes</option>
              <option value="Alto do Corrego">🏢 Só Alto do Córrego</option>
              <option value="Cidade Nova">🏢 Só Cidade Nova</option>
            </select>
          </div>

          <div style="display:flex; align-items:center; gap:0.35rem;" id="wrapperBatchSize">
            <label id="lblBatchSize" style="font-size:0.78rem; color:var(--text-muted);">Qtd/Unidade:</label>
            <input type="number" id="inputBatchSize" value="10" min="1" max="100" style="width:65px; padding:0.4rem 0.5rem; background:rgba(0,0,0,0.3); border:1px solid rgba(255,255,255,0.15); border-radius:6px; color:#fff; text-align:center; font-weight:700; font-size:0.88rem;">
          </div>

          <button type="button" id="btnDispatchBatch" class="btn-primary-gold" ${allStats.pending === 0 ? 'disabled' : ''} style="padding:0.55rem 1.25rem; font-weight:800; font-size:0.88rem; box-shadow:0 4px 14px rgba(212,175,55,0.25);">
            🚀 Disparar Lote Selecionado (${allStats.pending} pendentes)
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
          <button type="button" class="btn-outline-gold btn-sm ${currentFilter === 'all' ? 'active' : ''}" data-filter="all" style="font-size:0.75rem; padding:0.3rem 0.65rem;">
            Todas (<span id="tabCountAll">${unitFilteredItems.length}</span>)
          </button>
          <button type="button" class="btn-outline-gold btn-sm ${currentFilter === 'pending' ? 'active' : ''}" data-filter="pending" style="font-size:0.75rem; padding:0.3rem 0.65rem;">
            ⏳ Pendentes (<span id="tabCountPending">${stats.pending}</span>)
          </button>
          <button type="button" class="btn-outline-gold btn-sm ${currentFilter === 'sent' ? 'active' : ''}" data-filter="sent" style="font-size:0.75rem; padding:0.3rem 0.65rem;">
            🚀 Enviadas (<span id="tabCountSent">${stats.sent}</span>)
          </button>
          <button type="button" class="btn-outline-gold btn-sm ${currentFilter === 'responded' ? 'active' : ''}" data-filter="responded" style="font-size:0.75rem; padding:0.3rem 0.65rem;">
            ✅ Respondidas (<span id="tabCountResponded">${stats.responded}</span>)
          </button>
        </div>

        <!-- Unit Selector & Search Bar -->
        <div style="display:flex; align-items:center; gap:0.6rem; flex-wrap:wrap;">
          <div style="display:flex; align-items:center; gap:0.4rem;">
            <label for="selectCampUnitFilter" style="font-size:0.78rem; font-weight:600; color:var(--gold-primary); white-space:nowrap;">Unidade:</label>
            <select id="selectCampUnitFilter" style="padding:0.42rem 0.75rem; background:rgba(0,0,0,0.45); border:1px solid rgba(212,175,55,0.4); border-radius:8px; color:#fff; font-size:0.8rem; font-weight:600; min-width:215px; cursor:pointer;">
              ${renderUnitSelectOptionsHtml()}
            </select>
          </div>

          <div style="position:relative; min-width:220px;">
            <input type="text" id="inputCampSearch" value="${escapeHtml(searchQuery)}" placeholder="Buscar por aluno, e-mail, instrutor, plano..." class="text-input" style="padding:0.4rem 0.8rem; font-size:0.8rem; border-radius:8px;">
          </div>
        </div>
      </div>

      <!-- Quick Unit Filter Bar (updates dynamically per active tab: Todas / Pendentes / Enviadas / Respondidas) -->
      <div id="campUnitFilterPills" style="display:flex; align-items:center; flex-wrap:wrap; gap:0.45rem; padding:0.65rem 0.8rem; margin-bottom:0.9rem; background:rgba(0,0,0,0.22); border:1px solid rgba(255,255,255,0.06); border-radius:10px;">
        ${renderUnitFilterPillsHtml()}
      </div>

      <!-- Queue Table -->
      <div style="overflow-x:auto;">
        <table class="data-table" style="width:100%; font-size:0.82rem; border-collapse:collapse;">
          <thead>
            <tr style="border-bottom:1px solid rgba(255,255,255,0.1); text-align:left; color:var(--text-muted); font-size:0.74rem; text-transform:uppercase; letter-spacing:0.04em;">
              <th style="padding:0.6rem 0.75rem;">Aluno / ID EVO</th>
              <th style="padding:0.6rem 0.75rem;">Plano</th>
              <th style="padding:0.6rem 0.75rem;">E-mail / Telefone</th>
              <th style="padding:0.6rem 0.75rem;">Unidade</th>
              <th style="padding:0.6rem 0.75rem;">Instrutor</th>
              <th id="thSortCampDate" style="padding:0.6rem 0.75rem; cursor:pointer; user-select:none; color:var(--gold-primary); white-space:nowrap;" title="Clique para alternar entre datas mais antigas e mais recentes">
                Data <span id="campDateSortIcon">${currentDateSort === 'asc' ? '▲' : '▼'}</span>
              </th>
              <th style="padding:0.6rem 0.75rem; text-align:center;">Status</th>
              <th style="padding:0.6rem 0.75rem;">Data Envio</th>
              <th style="padding:0.6rem 0.75rem; text-align:center;">Ações</th>
            </tr>
          </thead>
          <tbody id="campQueueTableBody">
          </tbody>
        </table>
      </div>
    </div>

    <!-- MODAL 1: Novo Aluno Manual -->
    <div id="modalAddSingleStudent" class="modal-overlay" style="display:none; position:fixed; inset:0; background:rgba(0,0,0,0.85); z-index:9999; justify-content:center; align-items:center; padding:1rem; overflow-y:auto;">
      <div class="card-bg" style="width:100%; max-width:580px; padding:1.5rem; border-radius:14px; border:1px solid var(--gold-primary); box-shadow:0 12px 36px rgba(0,0,0,0.7);">
        <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:1rem; border-bottom:1px solid rgba(255,255,255,0.08); padding-bottom:0.75rem;">
          <h3 style="font-size:1.15rem; font-weight:800; color:var(--gold-primary); margin:0;">
            ➕ Cadastrar Aluno para Disparo
          </h3>
          <button type="button" id="btnCloseSingleModal" style="background:none; border:none; color:var(--text-muted); font-size:1.4rem; cursor:pointer;">✕</button>
        </div>

        <form id="formAddSingleStudent">
          <div style="display:grid; grid-template-columns:repeat(auto-fit, minmax(220px, 1fr)); gap:0.75rem; margin-bottom:0.75rem;">
            <div>
              <label style="font-size:0.76rem; font-weight:600; color:var(--text-muted); display:block; margin-bottom:0.25rem;">Nome Completo do Aluno *</label>
              <input type="text" id="mSingleName" required class="text-input" placeholder="Ex: Carlos Henrique da Silva">
            </div>
            <div>
              <label style="font-size:0.76rem; font-weight:600; color:var(--text-muted); display:block; margin-bottom:0.25rem;">E-mail do Aluno *</label>
              <input type="email" id="mSingleEmail" required class="text-input" placeholder="Ex: carlos@email.com">
            </div>
          </div>

          <div style="display:grid; grid-template-columns:repeat(auto-fit, minmax(160px, 1fr)); gap:0.75rem; margin-bottom:0.75rem;">
            <div>
              <label style="font-size:0.76rem; font-weight:600; color:var(--text-muted); display:block; margin-bottom:0.25rem;">Telefone / WhatsApp</label>
              <input type="text" id="mSinglePhone" class="text-input" placeholder="Ex: (38) 99889-2366">
            </div>
            <div>
              <label style="font-size:0.76rem; font-weight:600; color:var(--text-muted); display:block; margin-bottom:0.25rem;">Unidade da Academia *</label>
              <select id="mSingleUnit" class="text-input" required>
                ${(store.UNITS || []).map(u => `<option value="${escapeHtml(u.name)}">${escapeHtml(u.name)}</option>`).join('')}
              </select>
            </div>
            <div>
              <label style="font-size:0.76rem; font-weight:600; color:var(--text-muted); display:block; margin-bottom:0.25rem;">ID do Aluno (EVO)</label>
              <input type="text" id="mSingleEvoId" class="text-input" placeholder="Ex: 7189">
            </div>
          </div>

          <div style="display:grid; grid-template-columns:repeat(auto-fit, minmax(160px, 1fr)); gap:0.75rem; margin-bottom:1rem;">
            <div>
              <label style="font-size:0.76rem; font-weight:600; color:var(--text-muted); display:block; margin-bottom:0.25rem;">Instrutor / Responsável</label>
              <input type="text" id="mSingleInstructor" class="text-input" placeholder="Ex: Clécia">
            </div>
            <div>
              <label style="font-size:0.76rem; font-weight:600; color:var(--text-muted); display:block; margin-bottom:0.25rem;">Plano</label>
              <input type="text" id="mSinglePlan" class="text-input" placeholder="Ex: Assinatura, Mensal...">
            </div>
            <div>
              <label style="font-size:0.76rem; font-weight:600; color:var(--text-muted); display:block; margin-bottom:0.25rem;">Data Referência</label>
              <input type="date" id="mSingleDate" class="text-input" value="${new Date().toISOString().split('T')[0]}">
            </div>
          </div>

          <div style="display:flex; justify-content:flex-end; gap:0.5rem; border-top:1px solid rgba(255,255,255,0.08); padding-top:0.85rem; flex-wrap:wrap;">
            <button type="button" id="btnCancelSingleModal" class="btn-outline-gold btn-sm" style="padding:0.45rem 0.85rem;">
              Cancelar
            </button>
            <button type="submit" id="btnSaveSingleStudent" class="btn-outline-gold btn-sm" style="padding:0.45rem 0.95rem; font-weight:700;">
              💾 Salvar na Fila
            </button>
            <button type="button" id="btnSaveAndSendSingleStudent" class="btn-primary-gold btn-sm" style="padding:0.45rem 1.15rem; font-weight:800; box-shadow:0 4px 14px rgba(212,175,55,0.3);">
              ✉️ Enviar E-mail
            </button>
            <button type="button" id="btnSaveAndSendWhatsAppSingle" class="btn-sm" style="padding:0.45rem 1.15rem; font-weight:800; background:linear-gradient(135deg, #25D366, #128C7E); color:#ffffff; border:none; border-radius:6px; cursor:pointer; box-shadow:0 4px 14px rgba(37,211,102,0.3); display:inline-flex; align-items:center; gap:0.35rem;">
              💬 Enviar WhatsApp
            </button>
          </div>
        </form>
      </div>
    </div>

    <!-- MODAL 1B: Editar Aluno da Fila -->
    <div id="modalEditQueueStudent" class="modal-overlay" style="display:none; position:fixed; inset:0; background:rgba(0,0,0,0.85); z-index:9999; justify-content:center; align-items:center; padding:1rem; overflow-y:auto;">
      <div class="card-bg" style="width:100%; max-width:580px; padding:1.5rem; border-radius:14px; border:1px solid var(--gold-primary); box-shadow:0 12px 36px rgba(0,0,0,0.7);">
        <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:1rem; border-bottom:1px solid rgba(255,255,255,0.08); padding-bottom:0.75rem;">
          <h3 style="font-size:1.15rem; font-weight:800; color:var(--gold-primary); margin:0;">
            ✏️ Editar Dados do Aluno
          </h3>
          <button type="button" id="btnCloseEditModal" style="background:none; border:none; color:var(--text-muted); font-size:1.4rem; cursor:pointer;">✕</button>
        </div>

        <form id="formEditQueueStudent">
          <input type="hidden" id="mEditItemId">

          <div style="display:grid; grid-template-columns:repeat(auto-fit, minmax(220px, 1fr)); gap:0.75rem; margin-bottom:0.75rem;">
            <div>
              <label style="font-size:0.76rem; font-weight:600; color:var(--text-muted); display:block; margin-bottom:0.25rem;">Nome Completo do Aluno *</label>
              <input type="text" id="mEditName" required class="text-input" placeholder="Ex: Carlos Henrique da Silva">
            </div>
            <div>
              <label style="font-size:0.76rem; font-weight:600; color:var(--text-muted); display:block; margin-bottom:0.25rem;">E-mail do Aluno</label>
              <input type="email" id="mEditEmail" class="text-input" placeholder="Ex: carlos@email.com (opcional se houver WhatsApp)">
            </div>
          </div>

          <div style="display:grid; grid-template-columns:repeat(auto-fit, minmax(160px, 1fr)); gap:0.75rem; margin-bottom:0.75rem;">
            <div>
              <label style="font-size:0.76rem; font-weight:600; color:var(--text-muted); display:block; margin-bottom:0.25rem;">Telefone / WhatsApp</label>
              <input type="text" id="mEditPhone" class="text-input" placeholder="Ex: (38) 99889-2366">
            </div>
            <div>
              <label style="font-size:0.76rem; font-weight:600; color:var(--text-muted); display:block; margin-bottom:0.25rem;">Unidade da Academia *</label>
              <select id="mEditUnit" class="text-input" required>
                ${(store.UNITS || []).map(u => `<option value="${escapeHtml(u.name)}">${escapeHtml(u.name)}</option>`).join('')}
              </select>
            </div>
            <div>
              <label style="font-size:0.76rem; font-weight:600; color:var(--text-muted); display:block; margin-bottom:0.25rem;">ID do Aluno (EVO)</label>
              <input type="text" id="mEditEvoId" class="text-input" placeholder="Ex: 7189">
            </div>
          </div>

          <div style="display:grid; grid-template-columns:repeat(auto-fit, minmax(150px, 1fr)); gap:0.75rem; margin-bottom:1rem;">
            <div>
              <label style="font-size:0.76rem; font-weight:600; color:var(--text-muted); display:block; margin-bottom:0.25rem;">Instrutor / Responsável</label>
              <input type="text" id="mEditInstructor" class="text-input" placeholder="Ex: Clécia">
            </div>
            <div>
              <label style="font-size:0.76rem; font-weight:600; color:var(--text-muted); display:block; margin-bottom:0.25rem;">Plano</label>
              <input type="text" id="mEditPlan" class="text-input" placeholder="Ex: Assinatura, Mensal...">
            </div>
            <div>
              <label style="font-size:0.76rem; font-weight:600; color:var(--text-muted); display:block; margin-bottom:0.25rem;">Data Referência</label>
              <input type="date" id="mEditDate" class="text-input">
            </div>
            <div>
              <label style="font-size:0.76rem; font-weight:600; color:var(--text-muted); display:block; margin-bottom:0.25rem;">Status na Fila</label>
              <select id="mEditStatus" class="text-input">
                <option value="pending">⏳ Pendente</option>
                <option value="sent">🚀 Enviado</option>
                <option value="responded">✅ Respondido</option>
                <option value="failed">⚠️ Falha</option>
              </select>
            </div>
          </div>

          <div style="display:flex; justify-content:flex-end; gap:0.5rem; border-top:1px solid rgba(255,255,255,0.08); padding-top:0.85rem; flex-wrap:wrap;">
            <button type="button" id="btnCancelEditModal" class="btn-outline-gold btn-sm" style="padding:0.45rem 0.9rem;">
              Cancelar
            </button>
            <button type="submit" id="btnSaveEditStudent" class="btn-primary-gold btn-sm" style="padding:0.45rem 1.25rem; font-weight:800; box-shadow:0 4px 14px rgba(212,175,55,0.3);">
              💾 Salvar Alterações
            </button>
          </div>
        </form>
      </div>
    </div>

    <!-- MODAL 2: Import Students & Interactive Spreadsheet Grid -->
    <div id="modalImportStudents" class="modal-overlay" style="display:none; position:fixed; inset:0; background:rgba(0,0,0,0.85); z-index:9999; justify-content:center; align-items:center; padding:1rem; overflow-y:auto;">
      <div class="card-bg" style="width:100%; max-width:980px; padding:1.5rem; border-radius:14px; border:1px solid var(--gold-primary); box-shadow:0 12px 36px rgba(0,0,0,0.7); max-height:92vh; overflow-y:auto;">
        <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:1rem; border-bottom:1px solid rgba(255,255,255,0.08); padding-bottom:0.75rem;">
          <div>
            <h3 style="font-size:1.15rem; font-weight:800; color:var(--gold-primary); margin:0;">
              📋 Importação & Planilha Integrada de Alunos
            </h3>
            <p style="font-size:0.78rem; color:var(--text-muted); margin:0.25rem 0 0 0;">
              Escolha a forma que for mais prática para você: digite direto na grade, dê Ctrl+V do Google Sheets ou suba um arquivo.
            </p>
          </div>
          <button type="button" id="btnCloseImportModal" style="background:none; border:none; color:var(--text-muted); font-size:1.4rem; cursor:pointer;">✕</button>
        </div>

        <!-- Tabs: Paste vs File vs Interactive Spreadsheet -->
        <div style="display:flex; gap:0.5rem; margin-bottom:1rem; border-bottom:1px solid rgba(255,255,255,0.08); padding-bottom:0.4rem; flex-wrap:wrap;">
          <button type="button" id="tabImportGrid" class="btn-outline-gold btn-sm active" style="font-size:0.8rem; padding:0.35rem 0.85rem;">
            ✍️ Preencher na Planilha do Sistema
          </button>
          <button type="button" id="tabImportPaste" class="btn-outline-gold btn-sm" style="font-size:0.8rem; padding:0.35rem 0.85rem;">
            📋 Copiar & Colar (Ctrl+V do Google Sheets)
          </button>
          <button type="button" id="tabImportFile" class="btn-outline-gold btn-sm" style="font-size:0.8rem; padding:0.35rem 0.85rem;">
            📁 Carregar Arquivo (.csv, .tsv)
          </button>
        </div>

        <!-- PANE 1: Interactive Spreadsheet Grid -->
        <div id="paneImportGrid">
          <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:0.6rem; flex-wrap:wrap; gap:0.5rem;">
            <div style="font-size:0.78rem; color:var(--text-muted);">
              💡 Digite as informações dos alunos nas linhas abaixo, exatamente como você faria no Excel ou Google Sheets:
            </div>
            <button type="button" id="btnAddGridRows" class="btn-outline-gold btn-sm" style="font-size:0.75rem; padding:0.25rem 0.65rem;">
              ➕ Adicionar +3 Linhas
            </button>
          </div>

          <div style="overflow-x:auto; max-height:300px; border:1px solid rgba(255,255,255,0.12); border-radius:8px; margin-bottom:1rem;">
            <table style="width:100%; border-collapse:collapse; font-size:0.76rem;" id="tableSpreadsheetGrid">
              <thead>
                <tr style="background:rgba(0,0,0,0.5); color:var(--gold-primary); text-transform:uppercase; letter-spacing:0.04em;">
                  <th style="padding:0.45rem; width:25px; text-align:center;">#</th>
                  <th style="padding:0.45rem; min-width:160px;">Aluno (Nome Completo) *</th>
                  <th style="padding:0.45rem; min-width:160px;">E-mail *</th>
                  <th style="padding:0.45rem; min-width:120px;">Telefone</th>
                  <th style="padding:0.45rem; min-width:140px;">Unidade</th>
                  <th style="padding:0.45rem; min-width:90px;">Instrutor</th>
                  <th style="padding:0.45rem; min-width:90px;">Plano</th>
                  <th style="padding:0.45rem; min-width:65px;">ID EVO</th>
                  <th style="padding:0.45rem; min-width:100px;">Contato</th>
                  <th style="padding:0.45rem; width:30px; text-align:center;">✕</th>
                </tr>
              </thead>
              <tbody id="gridSpreadsheetTbody">
                <!-- Dynamically populated rows -->
              </tbody>
            </table>
          </div>

          <div style="display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:0.5rem;">
            <span style="font-size:0.74rem; color:var(--text-muted);">
              Apenas linhas com Nome e E-mail preenchidos serão salvas na fila.
            </span>
            <div style="display:flex; gap:0.6rem;">
              <button type="button" id="btnCancelGrid" class="btn-outline-gold btn-sm" style="padding:0.45rem 0.85rem;">
                Cancelar
              </button>
              <button type="button" id="btnSaveGridRows" class="btn-primary-gold btn-sm" style="padding:0.45rem 1.25rem; font-weight:800;">
                💾 Salvar Linhas Preenchidas na Fila
              </button>
            </div>
          </div>
        </div>

        <!-- PANE 2: Paste Text (Ctrl+V) -->
        <div id="paneImportPaste" style="display:none;">
          <!-- Options row -->
          <div style="display:grid; grid-template-columns:repeat(auto-fit, minmax(220px, 1fr)); gap:0.85rem; margin-bottom:0.75rem;">
            <div>
              <label style="font-size:0.78rem; font-weight:600; color:var(--text-muted); display:block; margin-bottom:0.3rem;">Unidade Padrão:</label>
              <select id="selectImportDefaultUnit" class="text-input" style="padding:0.45rem 0.65rem; font-size:0.82rem;">
                <option value="">Detectar da planilha / Todas</option>
                ${(store.UNITS || []).map(u => `<option value="${escapeHtml(u.name)}">${escapeHtml(u.name)}</option>`).join('')}
              </select>
            </div>

            <div>
              <label style="font-size:0.78rem; font-weight:600; color:var(--text-muted); display:block; margin-bottom:0.3rem;">Filtro de Contato:</label>
              <select id="selectImportContactFilter" class="text-input" style="padding:0.45rem 0.65rem; font-size:0.82rem; font-weight:600;">
                <option value="pending" selected>⏳ Apenas Contato NÃO Realizado (AGUARDANDO / Pendente)</option>
                <option value="all">📋 Todos os Alunos (Sem filtrar contato)</option>
                <option value="done">✅ Apenas com Contato Concluído (FEITO)</option>
              </select>
            </div>
          </div>

          <textarea id="txtImportSpreadsheet" rows="6" class="textarea-input" placeholder="Dica: No Google Sheets, selecione as linhas dos alunos (incluindo o cabeçalho se quiser), dê Ctrl+C e cole aqui diretamente (Ctrl+V)..." style="font-family:monospace; font-size:0.76rem; width:100%;"></textarea>

          <div style="margin-top:0.85rem; display:flex; justify-content:space-between; align-items:center;">
            <span style="font-size:0.74rem; color:var(--text-muted);">
              💡 O sistema identifica Nome, E-mail, Telefone, ID EVO, Instrutor, Plano e Data automaticamente.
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

        <!-- PANE 3: File Upload -->
        <div id="paneImportFile" style="display:none;">
          <div style="border:2px dashed rgba(212,175,55,0.4); border-radius:10px; padding:1.5rem; text-align:center; background:rgba(0,0,0,0.2);">
            <input type="file" id="fileImportSpreadsheet" accept=".csv,.tsv,.txt" style="display:none;">
            <button type="button" id="btnTriggerFileSelect" class="btn-outline-gold btn-sm" style="margin-bottom:0.5rem;">
              Escolher Arquivo no Computador (.csv, .tsv)
            </button>
            <div id="fileUploadName" style="font-size:0.78rem; color:var(--text-muted);">Formatos suportados: CSV, TSV (exportados do Google Sheets ou Excel)</div>
          </div>
        </div>
      </div>
    </div>

    <!-- MODAL 3: Campaign Config -->
    <div id="modalCampaignConfig" class="modal-overlay" style="display:none; position:fixed; inset:0; background:rgba(0,0,0,0.85); z-index:9999; justify-content:center; align-items:center; padding:1rem; overflow-y:auto;">
      <div class="card-bg" style="width:100%; max-width:650px; padding:1.5rem; border-radius:14px; border:1px solid var(--gold-primary); box-shadow:0 12px 36px rgba(0,0,0,0.7);">
        <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:1rem; border-bottom:1px solid rgba(255,255,255,0.08); padding-bottom:0.75rem;">
          <h3 style="font-size:1.15rem; font-weight:800; color:var(--gold-primary); margin:0;">
            ⚙️ Configurações de Envio da Campanha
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
          <input type="text" id="cfgCampSubject" value="${escapeHtml(activeCampaign?.subject_template || 'Como está sendo sua experiência na {{organization_name}}? 🏋️')}" class="text-input">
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
  filterAndRenderTable();
  initSpreadsheetGrid(5); // Start with 5 clean rows ready to type
  setupCampaignRealtimeSubscription(orgId);
  startCampaignPollingTimer();
}

function initSpreadsheetGrid(count = 5) {
  const tbody = document.getElementById('gridSpreadsheetTbody');
  if (!tbody) return;

  const units = store.UNITS || [];
  const defaultUnit = units[0]?.name || 'Garden Gold Unidade 1 (Joquei)';

  let html = '';
  for (let i = 0; i < count; i++) {
    const rowNum = i + 1;
    html += `
      <tr class="grid-row" data-row="${rowNum}" style="border-bottom:1px solid rgba(255,255,255,0.06);">
        <td style="padding:0.3rem 0.45rem; text-align:center; color:var(--text-muted);">${rowNum}</td>
        <td style="padding:0.3rem 0.45rem;">
          <input type="text" class="g-name" placeholder="Nome do aluno" style="width:100%; background:rgba(0,0,0,0.3); border:1px solid rgba(255,255,255,0.12); border-radius:4px; padding:0.3rem 0.45rem; color:#fff; font-size:0.75rem;">
        </td>
        <td style="padding:0.3rem 0.45rem;">
          <input type="email" class="g-email" placeholder="aluno@email.com" style="width:100%; background:rgba(0,0,0,0.3); border:1px solid rgba(255,255,255,0.12); border-radius:4px; padding:0.3rem 0.45rem; color:#d4af37; font-size:0.75rem;">
        </td>
        <td style="padding:0.3rem 0.45rem;">
          <input type="text" class="g-phone" placeholder="(38) 99999-9999" style="width:100%; background:rgba(0,0,0,0.3); border:1px solid rgba(255,255,255,0.12); border-radius:4px; padding:0.3rem 0.45rem; color:#fff; font-size:0.75rem;">
        </td>
        <td style="padding:0.3rem 0.45rem;">
          <select class="g-unit" style="width:100%; background:rgba(0,0,0,0.4); border:1px solid rgba(255,255,255,0.12); border-radius:4px; padding:0.3rem 0.35rem; color:#fff; font-size:0.72rem;">
            ${units.map(u => `<option value="${escapeHtml(u.name)}" ${u.name === defaultUnit ? 'selected' : ''}>${escapeHtml(u.name)}</option>`).join('')}
          </select>
        </td>
        <td style="padding:0.3rem 0.45rem;">
          <input type="text" class="g-instructor" placeholder="Ex: Clécia" style="width:100%; background:rgba(0,0,0,0.3); border:1px solid rgba(255,255,255,0.12); border-radius:4px; padding:0.3rem 0.45rem; color:#fff; font-size:0.75rem;">
        </td>
        <td style="padding:0.3rem 0.45rem;">
          <input type="text" class="g-plan" placeholder="Assinatura" style="width:100%; background:rgba(0,0,0,0.3); border:1px solid rgba(255,255,255,0.12); border-radius:4px; padding:0.3rem 0.45rem; color:#fff; font-size:0.75rem;">
        </td>
        <td style="padding:0.3rem 0.45rem;">
          <input type="text" class="g-evoid" placeholder="1234" style="width:100%; background:rgba(0,0,0,0.3); border:1px solid rgba(255,255,255,0.12); border-radius:4px; padding:0.3rem 0.35rem; color:#fff; font-size:0.75rem;">
        </td>
        <td style="padding:0.3rem 0.45rem;">
          <select class="g-status" style="width:100%; background:rgba(16,185,129,0.12); border:1px solid rgba(16,185,129,0.3); border-radius:4px; padding:0.3rem 0.35rem; color:#10b981; font-weight:700; font-size:0.72rem;">
            <option value="FEITO" selected>FEITO</option>
            <option value="AGUARDA">AGUARDA...</option>
          </select>
        </td>
        <td style="padding:0.3rem 0.45rem; text-align:center;">
          <button type="button" class="btn-clear-row" style="background:none; border:none; color:var(--text-muted); cursor:pointer; font-size:0.8rem;" title="Limpar linha">✕</button>
        </td>
      </tr>
    `;
  }

  tbody.innerHTML = html;
}

function addMoreGridRows(count = 3) {
  const tbody = document.getElementById('gridSpreadsheetTbody');
  if (!tbody) return;

  const currentCount = tbody.querySelectorAll('tr').length;
  const units = store.UNITS || [];
  const defaultUnit = units[0]?.name || 'Garden Gold Unidade 1 (Joquei)';

  for (let i = 0; i < count; i++) {
    const rowNum = currentCount + i + 1;
    const tr = document.createElement('tr');
    tr.className = 'grid-row';
    tr.dataset.row = String(rowNum);
    tr.style.borderBottom = '1px solid rgba(255,255,255,0.06)';
    tr.innerHTML = `
      <td style="padding:0.3rem 0.45rem; text-align:center; color:var(--text-muted);">${rowNum}</td>
      <td style="padding:0.3rem 0.45rem;">
        <input type="text" class="g-name" placeholder="Nome do aluno" style="width:100%; background:rgba(0,0,0,0.3); border:1px solid rgba(255,255,255,0.12); border-radius:4px; padding:0.3rem 0.45rem; color:#fff; font-size:0.75rem;">
      </td>
      <td style="padding:0.3rem 0.45rem;">
        <input type="email" class="g-email" placeholder="aluno@email.com" style="width:100%; background:rgba(0,0,0,0.3); border:1px solid rgba(255,255,255,0.12); border-radius:4px; padding:0.3rem 0.45rem; color:#d4af37; font-size:0.75rem;">
      </td>
      <td style="padding:0.3rem 0.45rem;">
        <input type="text" class="g-phone" placeholder="(38) 99999-9999" style="width:100%; background:rgba(0,0,0,0.3); border:1px solid rgba(255,255,255,0.12); border-radius:4px; padding:0.3rem 0.45rem; color:#fff; font-size:0.75rem;">
      </td>
      <td style="padding:0.3rem 0.45rem;">
        <select class="g-unit" style="width:100%; background:rgba(0,0,0,0.4); border:1px solid rgba(255,255,255,0.12); border-radius:4px; padding:0.3rem 0.35rem; color:#fff; font-size:0.72rem;">
          ${units.map(u => `<option value="${escapeHtml(u.name)}" ${u.name === defaultUnit ? 'selected' : ''}>${escapeHtml(u.name)}</option>`).join('')}
        </select>
      </td>
      <td style="padding:0.3rem 0.45rem;">
        <input type="text" class="g-instructor" placeholder="Ex: Clécia" style="width:100%; background:rgba(0,0,0,0.3); border:1px solid rgba(255,255,255,0.12); border-radius:4px; padding:0.3rem 0.45rem; color:#fff; font-size:0.75rem;">
      </td>
      <td style="padding:0.3rem 0.45rem;">
        <input type="text" class="g-plan" placeholder="Assinatura" style="width:100%; background:rgba(0,0,0,0.3); border:1px solid rgba(255,255,255,0.12); border-radius:4px; padding:0.3rem 0.45rem; color:#fff; font-size:0.75rem;">
      </td>
      <td style="padding:0.3rem 0.45rem;">
        <input type="text" class="g-evoid" placeholder="1234" style="width:100%; background:rgba(0,0,0,0.3); border:1px solid rgba(255,255,255,0.12); border-radius:4px; padding:0.3rem 0.35rem; color:#fff; font-size:0.75rem;">
      </td>
      <td style="padding:0.3rem 0.45rem;">
        <select class="g-status" style="width:100%; background:rgba(16,185,129,0.12); border:1px solid rgba(16,185,129,0.3); border-radius:4px; padding:0.3rem 0.35rem; color:#10b981; font-weight:700; font-size:0.72rem;">
          <option value="FEITO" selected>FEITO</option>
          <option value="AGUARDA">AGUARDA...</option>
        </select>
      </td>
      <td style="padding:0.3rem 0.45rem; text-align:center;">
        <button type="button" class="btn-clear-row" style="background:none; border:none; color:var(--text-muted); cursor:pointer; font-size:0.8rem;" title="Limpar linha">✕</button>
      </td>
    `;
    tbody.appendChild(tr);
  }
}

function renderQueueRows(items) {
  if (!items || items.length === 0) {
    if (queueItems.length > 0) {
      return `
        <tr>
          <td colspan="9" style="text-align:center; padding:2.5rem 1rem; color:var(--text-muted);">
            Nenhum aluno encontrado para esta unidade ou filtro selecionado.<br>
            <span style="font-size:0.78rem; color:var(--gold-primary); margin-top:0.35rem; display:inline-block;">
              Tente selecionar <strong>"Todas as Unidades"</strong> ou alterar a aba de status / busca acima.
            </span>
          </td>
        </tr>
      `;
    }
    return `
      <tr>
        <td colspan="9" style="text-align:center; padding:2.5rem 1rem; color:var(--text-muted);">
          Nenhum aluno cadastrado na fila ainda.<br>
          <span style="font-size:0.78rem; color:var(--gold-primary); margin-top:0.35rem; display:inline-block;">
            Clique no botão acima <strong>"+ Novo Aluno"</strong> ou <strong>"Importar / Planilha Integrada"</strong> para começar!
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
        <td style="padding:0.65rem 0.75rem; color:var(--text-muted); font-size:0.76rem;">${escapeHtml(item.plan_name || '—')}</td>
        <td style="padding:0.65rem 0.75rem;">
          <div style="color:var(--text-main);">${escapeHtml(item.student_email)}</div>
          ${item.student_phone ? `<div style="font-size:0.7rem; color:var(--text-muted);">${escapeHtml(item.student_phone)}</div>` : ''}
        </td>
        <td style="padding:0.65rem 0.75rem; color:var(--text-muted);">${escapeHtml(item.unit_name || '—')}</td>
        <td style="padding:0.65rem 0.75rem; color:var(--text-muted);">${escapeHtml(item.instructor_name || '—')}</td>
        <td style="padding:0.65rem 0.75rem; color:var(--text-muted); font-size:0.78rem;">${onbDateFormatted}</td>
        <td style="padding:0.65rem 0.75rem; text-align:center;">${statusBadge}</td>
        <td style="padding:0.65rem 0.75rem; font-size:0.78rem; color:var(--text-muted);">${sentDateFormatted}</td>
        <td style="padding:0.65rem 0.75rem; text-align:center; white-space:nowrap;">
          ${item.status === 'pending' ? `
            <button type="button" class="btn-send-single-item btn-primary-gold btn-sm" data-id="${item.id}" style="padding:0.25rem 0.55rem; font-size:0.75rem; font-weight:700; margin-right:0.35rem;" title="Disparar este e-mail agora">
              ✉️ E-mail
            </button>
          ` : ''}
          <button type="button" class="btn-whatsapp-queue-item btn-sm" data-id="${item.id}" style="padding:0.25rem 0.65rem; font-size:0.75rem; font-weight:700; margin-right:0.35rem; background:linear-gradient(135deg, #25D366, #128C7E); color:#ffffff; border:none; border-radius:6px; cursor:pointer; box-shadow:0 2px 8px rgba(37,211,102,0.25); display:inline-flex; align-items:center; gap:0.25rem;" title="Enviar pesquisa para este aluno via WhatsApp">
            💬 WhatsApp
          </button>
          <button type="button" class="btn-edit-queue-item" data-id="${item.id}" style="background:none; border:none; color:var(--gold-primary); cursor:pointer; font-size:0.88rem; padding:0.2rem 0.35rem; margin-right:0.15rem;" title="Editar dados do aluno">
            ✏️
          </button>
          <button type="button" class="btn-delete-queue-item" data-id="${item.id}" style="background:none; border:none; color:#f87171; cursor:pointer; font-size:0.85rem; padding:0.2rem 0.35rem;" title="Remover da fila">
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
  const modalSingle = document.getElementById('modalAddSingleStudent');
  const modalEdit = document.getElementById('modalEditQueueStudent');

  // Manual Refresh Button
  document.getElementById('btnRefreshCampaignData')?.addEventListener('click', async () => {
    await refreshQueueDataOnly(false);
    showToast('🔄 Lista e indicadores atualizados!', 'info');
  });

  // Close Edit Modal handlers
  const closeEditModal = () => {
    if (modalEdit) modalEdit.style.display = 'none';
  };
  document.getElementById('btnCloseEditModal')?.addEventListener('click', closeEditModal);
  document.getElementById('btnCancelEditModal')?.addEventListener('click', closeEditModal);
  modalEdit?.addEventListener('click', (e) => {
    if (e.target === modalEdit) closeEditModal();
  });

  // Submit Edit Student Form
  document.getElementById('formEditQueueStudent')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const itemId = document.getElementById('mEditItemId')?.value;
    if (!itemId) return;

    const name = document.getElementById('mEditName')?.value.trim();
    let email = document.getElementById('mEditEmail')?.value.trim();
    const phone = document.getElementById('mEditPhone')?.value.trim();
    const unitName = document.getElementById('mEditUnit')?.value.trim();
    const evoId = document.getElementById('mEditEvoId')?.value.trim();
    const instructor = document.getElementById('mEditInstructor')?.value.trim();
    const plan = document.getElementById('mEditPlan')?.value.trim();
    const onbDate = document.getElementById('mEditDate')?.value || null;
    const status = document.getElementById('mEditStatus')?.value || 'pending';

    const nameVal = validateFullName(name);
    if (!nameVal.valid) {
      showToast(`⚠️ ${nameVal.error}`, 'warning');
      document.getElementById('mEditName')?.focus();
      return;
    }

    if (!email) {
      const cleanPhone = (phone || '').replace(/\D/g, '');
      const cleanId = (evoId || '').replace(/\D/g, '');
      if (cleanPhone || cleanId) {
        email = `aluno.${cleanPhone || cleanId}@gardengold.com.br`;
      } else {
        showToast('⚠️ Informe um e-mail ou telefone válido para o aluno.', 'warning');
        document.getElementById('mEditEmail')?.focus();
        return;
      }
    } else {
      const emailVal = validateEmail(email);
      if (!emailVal.valid) {
        showToast('⚠️ Informe um e-mail válido.', 'warning');
        document.getElementById('mEditEmail')?.focus();
        return;
      }
    }

    const saveBtn = document.getElementById('btnSaveEditStudent');
    if (saveBtn) {
      saveBtn.disabled = true;
      saveBtn.textContent = '⏳ Salvando...';
    }

    try {
      const matchedUnit = (store.UNITS || []).find(u => u.name === unitName);
      const updated = await campaignsRepository.updateQueueItem(itemId, {
        student_name: name,
        student_email: email.toLowerCase(),
        student_phone: phone || null,
        unit_id: matchedUnit?.id || null,
        unit_name: unitName || '',
        external_evo_id: evoId || null,
        instructor_name: instructor || null,
        plan_name: plan || null,
        onboarding_date: onbDate || null,
        status,
      });

      if (!updated) {
        throw new Error('Não foi possível salvar as alterações no banco de dados.');
      }

      showToast(`✅ Dados de ${name} atualizados com sucesso!`, 'success');
      closeEditModal();
      await refreshQueueDataOnly(false);
    } catch (err) {
      showToast(`⚠️ ${err.message || 'Erro ao atualizar dados do aluno.'}`, 'error');
    } finally {
      if (saveBtn) {
        saveBtn.disabled = false;
        saveBtn.textContent = '💾 Salvar Alterações';
      }
    }
  });

  // Open / Close Single Student Modal
  document.getElementById('btnOpenAddManualModal')?.addEventListener('click', () => {
    if (modalSingle) modalSingle.style.display = 'flex';
  });
  document.getElementById('btnCloseSingleModal')?.addEventListener('click', () => {
    if (modalSingle) modalSingle.style.display = 'none';
  });
  document.getElementById('btnCancelSingleModal')?.addEventListener('click', () => {
    if (modalSingle) modalSingle.style.display = 'none';
  });

  // Single Student Form Submit
  document.getElementById('formAddSingleStudent')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const name = document.getElementById('mSingleName')?.value.trim();
    const email = document.getElementById('mSingleEmail')?.value.trim();
    const phone = document.getElementById('mSinglePhone')?.value.trim();
    const unit = document.getElementById('mSingleUnit')?.value.trim();
    const evoId = document.getElementById('mSingleEvoId')?.value.trim();
    const instructor = document.getElementById('mSingleInstructor')?.value.trim();
    const plan = document.getElementById('mSinglePlan')?.value.trim();
    const onbDate = document.getElementById('mSingleDate')?.value;

    const nameVal = validateFullName(name);
    if (!nameVal.valid) {
      showToast(`⚠️ ${nameVal.error}`, 'warning');
      document.getElementById('mSingleName')?.focus();
      return;
    }

    const emailVal = validateEmail(email);
    if (!emailVal.valid) {
      showToast('⚠️ Informe um e-mail válido.', 'warning');
      document.getElementById('mSingleEmail')?.focus();
      return;
    }

    const submitBtn = document.getElementById('btnSaveSingleStudent');
    if (submitBtn) {
      submitBtn.disabled = true;
      submitBtn.textContent = '⏳ Salvando...';
    }

    try {
      const orgId = store.activeOrgId || store.getActiveOrg()?.id;
      await campaignsRepository.addSingleStudent({
        campaignId: activeCampaign?.id,
        organizationId: orgId,
        student: {
          student_name: name,
          student_email: email,
          student_phone: phone,
          unit_name: unit,
          external_evo_id: evoId,
          instructor_name: instructor,
          plan_name: plan,
          onboarding_date: onbDate,
          status: 'pending',
        }
      });

      showToast(`✅ Aluno ${name} adicionado à fila com sucesso!`, 'success');
      if (modalSingle) modalSingle.style.display = 'none';
      document.getElementById('formAddSingleStudent')?.reset();
      await renderCampaignsView();
    } catch (err) {
      showToast(`⚠️ ${err.message || 'Erro ao salvar aluno.'}`, 'error');
    } finally {
      if (submitBtn) {
        submitBtn.disabled = false;
        submitBtn.textContent = '💾 Salvar na Fila';
      }
    }
  });

  // Save and Send Single Student Now
  document.getElementById('btnSaveAndSendSingleStudent')?.addEventListener('click', async () => {
    const name = document.getElementById('mSingleName')?.value.trim();
    const email = document.getElementById('mSingleEmail')?.value.trim();
    const phone = document.getElementById('mSinglePhone')?.value.trim();
    const unit = document.getElementById('mSingleUnit')?.value.trim();
    const evoId = document.getElementById('mSingleEvoId')?.value.trim();
    const instructor = document.getElementById('mSingleInstructor')?.value.trim();
    const plan = document.getElementById('mSinglePlan')?.value.trim();
    const onbDate = document.getElementById('mSingleDate')?.value;

    const nameVal = validateFullName(name);
    if (!nameVal.valid) {
      showToast(`⚠️ ${nameVal.error}`, 'warning');
      document.getElementById('mSingleName')?.focus();
      return;
    }

    const emailVal = validateEmail(email);
    if (!emailVal.valid) {
      showToast('⚠️ Informe um e-mail válido.', 'warning');
      document.getElementById('mSingleEmail')?.focus();
      return;
    }

    const sendBtn = document.getElementById('btnSaveAndSendSingleStudent');
    if (sendBtn) {
      sendBtn.disabled = true;
      sendBtn.textContent = '⏳ Enviando e-mail...';
    }

    try {
      const orgId = store.activeOrgId || store.getActiveOrg()?.id;
      const created = await campaignsRepository.addSingleStudent({
        campaignId: activeCampaign?.id,
        organizationId: orgId,
        student: {
          student_name: name,
          student_email: email,
          student_phone: phone,
          unit_name: unit,
          external_evo_id: evoId,
          instructor_name: instructor,
          plan_name: plan,
          onboarding_date: onbDate,
          status: 'pending',
        }
      });

      if (created?.id) {
        await campaignDispatchService.dispatchSingleItem({ queueItemId: created.id, organizationId: orgId });
      }

      showToast(`🚀 E-mail de pesquisa disparado para ${name} com sucesso!`, 'success');
      if (modalSingle) modalSingle.style.display = 'none';
      document.getElementById('formAddSingleStudent')?.reset();
      await renderCampaignsView();
    } catch (err) {
      showToast(`⚠️ ${err.message || 'Erro ao enviar aluno.'}`, 'error');
    } finally {
      if (sendBtn) {
        sendBtn.disabled = false;
        sendBtn.textContent = '✉️ Enviar E-mail';
      }
    }
  });

  // Save and Send Single Student via WhatsApp Now
  document.getElementById('btnSaveAndSendWhatsAppSingle')?.addEventListener('click', async () => {
    const name = document.getElementById('mSingleName')?.value.trim();
    const email = document.getElementById('mSingleEmail')?.value.trim();
    const phone = document.getElementById('mSinglePhone')?.value.trim();
    const unit = document.getElementById('mSingleUnit')?.value.trim();
    const evoId = document.getElementById('mSingleEvoId')?.value.trim();
    const instructor = document.getElementById('mSingleInstructor')?.value.trim();
    const plan = document.getElementById('mSinglePlan')?.value.trim();
    const onbDate = document.getElementById('mSingleDate')?.value;

    const nameVal = validateFullName(name);
    if (!nameVal.valid) {
      showToast(`⚠️ ${nameVal.error}`, 'warning');
      document.getElementById('mSingleName')?.focus();
      return;
    }

    const emailVal = validateEmail(email);
    if (!emailVal.valid) {
      showToast('⚠️ Informe um e-mail válido.', 'warning');
      document.getElementById('mSingleEmail')?.focus();
      return;
    }

    if (!phone || phone.replace(/\D/g, '').length < 10) {
      showToast('⚠️ Informe um número de WhatsApp com DDD para envio direto.', 'warning');
      document.getElementById('mSinglePhone')?.focus();
      return;
    }

    const waBtn = document.getElementById('btnSaveAndSendWhatsAppSingle');
    if (waBtn) {
      waBtn.disabled = true;
      waBtn.textContent = '⏳ Abrindo...';
    }

    try {
      const orgId = store.activeOrgId || store.getActiveOrg()?.id;
      const created = await campaignsRepository.addSingleStudent({
        campaignId: activeCampaign?.id,
        organizationId: orgId,
        student: {
          student_name: name,
          student_email: email,
          student_phone: phone,
          unit_name: unit,
          external_evo_id: evoId,
          instructor_name: instructor,
          plan_name: plan,
          onboarding_date: onbDate,
          status: 'pending',
        }
      });

      if (created?.id) {
        await campaignDispatchService.dispatchWhatsAppItem({
          queueItemId: created.id,
          organizationId: orgId,
          overridePhone: phone
        });
      }

      showToast(`📲 WhatsApp aberto para ${name} com sucesso!`, 'success');
      if (modalSingle) modalSingle.style.display = 'none';
      document.getElementById('formAddSingleStudent')?.reset();
      await renderCampaignsView();
    } catch (err) {
      showToast(`⚠️ ${err.message || 'Erro ao enviar WhatsApp.'}`, 'error');
    } finally {
      if (waBtn) {
        waBtn.disabled = false;
        waBtn.textContent = '💬 Enviar WhatsApp';
      }
    }
  });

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
  document.getElementById('btnCancelGrid')?.addEventListener('click', () => {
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

  // Import Tabs: Grid vs Paste vs File
  const tabGrid = document.getElementById('tabImportGrid');
  const tabPaste = document.getElementById('tabImportPaste');
  const tabFile = document.getElementById('tabImportFile');
  const paneGrid = document.getElementById('paneImportGrid');
  const panePaste = document.getElementById('paneImportPaste');
  const paneFile = document.getElementById('paneImportFile');

  const switchTab = (activeTab, activePane) => {
    [tabGrid, tabPaste, tabFile].forEach(t => t?.classList.remove('active'));
    [paneGrid, panePaste, paneFile].forEach(p => { if (p) p.style.display = 'none'; });
    activeTab?.classList.add('active');
    if (activePane) activePane.style.display = 'block';
  };

  tabGrid?.addEventListener('click', () => switchTab(tabGrid, paneGrid));
  tabPaste?.addEventListener('click', () => switchTab(tabPaste, panePaste));
  tabFile?.addEventListener('click', () => switchTab(tabFile, paneFile));

  // Add more rows to interactive grid
  document.getElementById('btnAddGridRows')?.addEventListener('click', () => {
    addMoreGridRows(3);
  });

  // Clear single row in grid
  document.getElementById('gridSpreadsheetTbody')?.addEventListener('click', (e) => {
    const clearBtn = e.target.closest('.btn-clear-row');
    if (!clearBtn) return;
    const tr = clearBtn.closest('tr');
    if (tr) {
      tr.querySelectorAll('input').forEach(i => i.value = '');
    }
  });

  // Save Interactive Grid Rows
  document.getElementById('btnSaveGridRows')?.addEventListener('click', async () => {
    const tbody = document.getElementById('gridSpreadsheetTbody');
    if (!tbody) return;

    const rows = tbody.querySelectorAll('tr');
    const validRecords = [];

    rows.forEach(tr => {
      const name = tr.querySelector('.g-name')?.value.trim();
      const email = tr.querySelector('.g-email')?.value.trim();
      const phone = tr.querySelector('.g-phone')?.value.trim();
      const unit = tr.querySelector('.g-unit')?.value;
      const instructor = tr.querySelector('.g-instructor')?.value.trim();
      const plan = tr.querySelector('.g-plan')?.value.trim();
      const evoId = tr.querySelector('.g-evoid')?.value.trim();
      const status = tr.querySelector('.g-status')?.value;

      // Only process rows where user filled at least name or email
      if (!name && !email) return;

      const nameVal = validateFullName(name);
      const emailVal = validateEmail(email);

      if (nameVal.valid && emailVal.valid) {
        validRecords.push({
          student_name: name,
          student_email: email,
          student_phone: phone,
          unit_name: unit,
          instructor_name: instructor,
          plan_name: plan,
          external_evo_id: evoId,
          status_contact: status,
        });
      }
    });

    if (validRecords.length === 0) {
      showToast('⚠️ Preencha o Nome e o E-mail em pelo menos uma linha da grade.', 'warning');
      return;
    }

    const saveBtn = document.getElementById('btnSaveGridRows');
    if (saveBtn) {
      saveBtn.disabled = true;
      saveBtn.textContent = '⏳ Salvando linhas...';
    }

    try {
      const orgId = store.activeOrgId || store.getActiveOrg()?.id;
      const res = await campaignsRepository.addToQueue({
        campaignId: activeCampaign?.id,
        organizationId: orgId,
        records: validRecords,
      });

      showToast(`🎉 ${res.inserted} alunos salvos na fila com sucesso! ${res.duplicates > 0 ? `(${res.duplicates} duplicados ignorados)` : ''}`, 'success');
      if (modalImport) modalImport.style.display = 'none';
      await renderCampaignsView();
    } catch (err) {
      showToast(`⚠️ Erro ao salvar: ${err.message}`, 'error');
    } finally {
      if (saveBtn) {
        saveBtn.disabled = false;
        saveBtn.textContent = '💾 Salvar Linhas Preenchidas na Fila';
      }
    }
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
          // Switch to paste tab so user sees preview
          switchTab(tabPaste, panePaste);
        }
      };
      reader.readAsText(file);
    }
  });

  // Analyze Spreadsheet button (Paste tab)
  document.getElementById('btnAnalyzeSpreadsheet')?.addEventListener('click', () => {
    const rawText = document.getElementById('txtImportSpreadsheet')?.value || '';
    const defaultUnit = document.getElementById('selectImportDefaultUnit')?.value || '';
    const contactStatusFilter = document.getElementById('selectImportContactFilter')?.value || 'pending';

    if (!rawText.trim()) {
      showToast('⚠️ Cole o conteúdo copiado do Google Sheets antes de analisar.', 'warning');
      return;
    }

    parsedPreviewResult = parseSpreadsheetText(rawText, { defaultUnit, contactStatusFilter, allowPhoneFallback: true });

    const previewBox = document.getElementById('importPreviewBox');
    const summaryEl = document.getElementById('importPreviewSummary');
    const tableBody = document.getElementById('importPreviewTableBody');

    if (!previewBox || !summaryEl || !tableBody) return;

    previewBox.style.display = 'block';

    const skippedDetailsHtml = (parsedPreviewResult.invalidRows.length > 0)
      ? `<details style="margin-top:0.4rem; font-size:0.73rem; color:var(--text-muted);">
          <summary style="cursor:pointer; color:#f59e0b;">Ver ${parsedPreviewResult.invalidRows.length} linha(s) ignorada(s) por dados inválidos</summary>
          <ul style="margin:0.35rem 0 0 1.1rem; padding:0; max-height:110px; overflow-y:auto;">
            ${parsedPreviewResult.invalidRows.slice(0, 20).map(item => `<li><strong>${escapeHtml(item.row?.student_name || '(sem nome)')}</strong>: ${escapeHtml(item.reason)}</li>`).join('')}
          </ul>
        </details>`
      : '';

    if (parsedPreviewResult.validRows.length === 0) {
      const reasonFilter = contactStatusFilter === 'pending'
        ? "linhas ignoradas por já estarem com status 'FEITO'"
        : (contactStatusFilter === 'done' ? "linhas ignoradas por não estarem com status 'FEITO'" : 'linhas ignoradas');

      summaryEl.innerHTML = `
        <div style="color:#f87171; font-weight:700;">
          ⚠️ Nenhum aluno válido encontrado para importação.
        </div>
        <div style="font-size:0.75rem; color:var(--text-muted); margin-top:0.25rem;">
          ${parsedPreviewResult.filteredOut.length > 0 ? `${parsedPreviewResult.filteredOut.length} ${reasonFilter}. ` : ''}
          ${parsedPreviewResult.invalidRows.length > 0 ? `${parsedPreviewResult.invalidRows.length} linha(s) com dados incompletos ou inválidos.` : ''}
        </div>
        ${skippedDetailsHtml}
      `;
      tableBody.innerHTML = '<tr><td colspan="5" style="text-align:center; padding:1rem; color:var(--text-muted);">Nenhum dado válido para exibir.</td></tr>';
      document.getElementById('btnConfirmImport').disabled = true;
      return;
    }

    document.getElementById('btnConfirmImport').disabled = false;
    summaryEl.innerHTML = `
      <div style="color:#10b981; font-weight:700;">
        ✅ <strong>${parsedPreviewResult.validRows.length}</strong> alunos prontos para entrar na fila!
      </div>
      <div style="font-size:0.75rem; color:var(--text-muted); margin-top:0.25rem;">
        ${parsedPreviewResult.filteredOut.length > 0 ? `(${parsedPreviewResult.filteredOut.length} linhas ignoradas por já terem sido contactadas)` : ''}
        ${parsedPreviewResult.invalidRows.length > 0 ? `• (${parsedPreviewResult.invalidRows.length} linhas ignoradas por dados ausentes)` : ''}
      </div>
      ${skippedDetailsHtml}
    `;

    // Render preview of first 5 items
    const sample = parsedPreviewResult.validRows.slice(0, 5);
    tableBody.innerHTML = sample.map(r => `
      <tr style="border-bottom:1px solid rgba(255,255,255,0.05);">
        <td style="padding:0.4rem 0.6rem; font-weight:700; color:var(--text-title);">${escapeHtml(r.student_name)}</td>
        <td style="padding:0.4rem 0.6rem; color:var(--gold-primary);">
          ${escapeHtml(r.student_phone || r.student_email)}
          ${r._isGeneratedEmail ? '<span style="font-size:0.68rem; color:#25D366; background:rgba(37,211,102,0.12); padding:0.1rem 0.35rem; border-radius:4px; margin-left:0.35rem; border:1px solid rgba(37,211,102,0.3);">WhatsApp</span>' : ''}
        </td>
        <td style="padding:0.4rem 0.6rem; color:var(--text-muted);">${escapeHtml(r.unit_name || defaultUnit || '—')}</td>
        <td style="padding:0.4rem 0.6rem; color:var(--text-muted);">${escapeHtml(r.instructor_name || '—')}</td>
        <td style="padding:0.4rem 0.6rem; color:#d4af37; font-weight:600;">${escapeHtml(r.status_contact || 'AGUARDANDO')}</td>
      </tr>
    `).join('');
  });

  // Confirm Import button (Paste tab)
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

  // Change Dispatch Mode listener
  document.getElementById('selectDispatchMode')?.addEventListener('change', (e) => {
    const mode = e.target.value;
    const lbl = document.getElementById('lblBatchSize');
    const input = document.getElementById('inputBatchSize');
    if (!lbl || !input) return;
    if (mode === 'balanced') {
      lbl.textContent = 'Qtd/Unidade:';
      input.value = '10';
    } else if (mode === 'all') {
      lbl.textContent = 'Tamanho do Lote:';
      input.value = '20';
    } else {
      lbl.textContent = 'Qtd nesta unidade:';
      input.value = '10';
    }
  });

  // Dispatch Batch Button
  document.getElementById('btnDispatchBatch')?.addEventListener('click', async () => {
    if (isDispatching) return;

    const mode = document.getElementById('selectDispatchMode')?.value || 'balanced';
    const numInput = Number(document.getElementById('inputBatchSize')?.value) || 10;
    const isBalanced = mode === 'balanced';
    const unitFilter = (mode !== 'balanced' && mode !== 'all') ? mode : null;

    let confirmMsg = `Deseja iniciar o disparo do lote equilibrado com até ${numInput} alunos por unidade (priorizando as datas mais antigas primeiro)?`;
    if (unitFilter) {
      confirmMsg = `Deseja disparar até ${numInput} e-mails para alunos da unidade ${unitFilter} (priorizando as datas mais antigas primeiro)?`;
    } else if (mode === 'all') {
      confirmMsg = `Deseja disparar até ${numInput} e-mails em ordem cronológica (datas mais antigas primeiro)?`;
    }

    if (!confirm(confirmMsg)) {
      return;
    }

    isDispatching = true;
    const dispatchBtn = document.getElementById('btnDispatchBatch');
    const progressWrapper = document.getElementById('dispatchProgressWrapper');
    const progressBar = document.getElementById('dispatchProgressBar');
    const progressStatus = document.getElementById('dispatchProgressStatus');
    const progressPercent = document.getElementById('dispatchProgressPercent');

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
        batchSize: numInput,
        unitFilter,
        balancedByUnit: isBalanced,
        perUnitCount: numInput,
        onProgress: ({ current, total, studentName, onboardingDate }) => {
          const pct = Math.round((current / total) * 100);
          const dateLabel = onboardingDate ? ` [${String(onboardingDate).split('-').reverse().join('/')}]` : '';
          if (progressBar) progressBar.style.width = `${pct}%`;
          if (progressPercent) progressPercent.textContent = `${pct}%`;
          if (progressStatus) progressStatus.textContent = `Enviando para ${studentName}${dateLabel} (${current}/${total})...`;
        }
      });

      if (result.sent > 0) {
        showToast(`🚀 Sucesso! ${result.sent} e-mails de pesquisa disparados!`, 'success');
      } else {
        showToast(result.message || 'Nenhum e-mail pendente disparado.', 'warning');
      }

      await renderCampaignsView();
    } catch (err) {
      console.error('[Dispatch Error]:', err);
      showToast(`⚠️ ${err.message || 'Erro ao disparar lote de e-mails.'}`, 'error');
    } finally {
      isDispatching = false;
      if (dispatchBtn) {
        dispatchBtn.disabled = false;
        dispatchBtn.textContent = '🚀 Disparar Lote Selecionado';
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
      updateStatsUiForCurrentUnit();
      filterAndRenderTable();
    });
  });

  // Quick Unit Filter Pills (works inside Todas, Pendentes, Enviadas, Respondidas)
  document.getElementById('campUnitFilterPills')?.addEventListener('click', (e) => {
    const pill = e.target.closest('.camp-unit-pill');
    if (!pill) return;
    currentUnitFilter = pill.getAttribute('data-unit') || 'all';
    updateStatsUiForCurrentUnit();
    filterAndRenderTable();
  });

  // Unit Filter Selector
  document.getElementById('selectCampUnitFilter')?.addEventListener('change', (e) => {
    currentUnitFilter = e.target.value || 'all';
    updateStatsUiForCurrentUnit();
    filterAndRenderTable();
  });

  // Sync with global header unit selector (#filterUnit) if user changes it
  if (!globalHeaderUnitListenerBound) {
    const globalFilterUnit = document.getElementById('filterUnit');
    if (globalFilterUnit) {
      globalHeaderUnitListenerBound = true;
      globalFilterUnit.addEventListener('change', () => {
        const container = document.getElementById('campaignsContainer');
        if (!container || container.offsetParent === null) return;
        const val = globalFilterUnit.value || 'all';
        if (val === 'all') {
          currentUnitFilter = 'all';
        } else {
          const matched = (store.UNITS || []).find(u => u.code === val || String(u.id) === String(val) || u.name === val);
          currentUnitFilter = matched ? matched.name : val;
        }
        const campUnitSelect = document.getElementById('selectCampUnitFilter');
        if (campUnitSelect) campUnitSelect.value = currentUnitFilter;
        updateStatsUiForCurrentUnit();
        filterAndRenderTable();
      });
    }
  }

  // Search Input
  document.getElementById('inputCampSearch')?.addEventListener('input', (e) => {
    searchQuery = (e.target.value || '').toLowerCase().trim();
    filterAndRenderTable();
  });

  // Sort by Date Column Header Toggle
  document.getElementById('thSortCampDate')?.addEventListener('click', () => {
    currentDateSort = currentDateSort === 'asc' ? 'desc' : 'asc';
    const iconEl = document.getElementById('campDateSortIcon');
    if (iconEl) iconEl.textContent = currentDateSort === 'asc' ? '▲' : '▼';
    filterAndRenderTable();
  });

  // Queue Table Item Handlers (Send Single, Send WhatsApp & Delete)
  document.getElementById('campQueueTableBody')?.addEventListener('click', async (e) => {
    const sendBtn = e.target.closest('.btn-send-single-item');
    if (sendBtn) {
      const itemId = sendBtn.getAttribute('data-id');
      if (!itemId) return;
      sendBtn.disabled = true;
      sendBtn.textContent = '⏳ Enviando...';
      try {
        const orgId = store.activeOrgId || store.getActiveOrg()?.id;
        await campaignDispatchService.dispatchSingleItem({ queueItemId: itemId, organizationId: orgId });
        showToast('🚀 E-mail de pesquisa disparado com sucesso!', 'success');
        await renderCampaignsView();
      } catch (err) {
        showToast(`⚠️ ${err.message || 'Erro ao disparar e-mail.'}`, 'error');
        sendBtn.disabled = false;
        sendBtn.textContent = '✉️ E-mail';
      }
      return;
    }

    const waBtn = e.target.closest('.btn-whatsapp-queue-item');
    if (waBtn) {
      const itemId = waBtn.getAttribute('data-id');
      if (!itemId) return;
      const targetItem = queueItems.find(it => String(it.id) === String(itemId));
      let currentPhone = targetItem?.student_phone || '';
      if (!currentPhone || currentPhone.replace(/\D/g, '').length < 10) {
        currentPhone = prompt(`Informe o WhatsApp de ${targetItem?.student_name || 'Aluno'} (com DDD):`, currentPhone || '');
        if (!currentPhone) return;
      }

      waBtn.disabled = true;
      waBtn.textContent = '⏳ Abrindo...';
      try {
        const orgId = store.activeOrgId || store.getActiveOrg()?.id;
        const res = await campaignDispatchService.dispatchWhatsAppItem({
          queueItemId: itemId,
          organizationId: orgId,
          overridePhone: currentPhone
        });
        showToast(`📲 WhatsApp aberto para ${res.studentName || 'aluno'}!`, 'success');
        await renderCampaignsView();
      } catch (err) {
        showToast(`⚠️ ${err.message || 'Erro ao abrir WhatsApp.'}`, 'error');
        waBtn.disabled = false;
        waBtn.textContent = '💬 WhatsApp';
      }
      return;
    }

    const editBtn = e.target.closest('.btn-edit-queue-item');
    if (editBtn) {
      const itemId = editBtn.getAttribute('data-id');
      if (!itemId) return;
      const targetItem = queueItems.find(it => String(it.id) === String(itemId));
      if (!targetItem) return;

      const setVal = (id, val) => {
        const el = document.getElementById(id);
        if (el) el.value = val ?? '';
      };

      setVal('mEditItemId', targetItem.id);
      setVal('mEditName', targetItem.student_name || '');
      setVal('mEditEmail', targetItem.student_email || '');
      setVal('mEditPhone', targetItem.student_phone || '');
      setVal('mEditEvoId', targetItem.external_evo_id || '');
      setVal('mEditInstructor', targetItem.instructor_name || '');
      setVal('mEditPlan', targetItem.plan_name || '');
      setVal('mEditDate', targetItem.onboarding_date ? String(targetItem.onboarding_date).split('T')[0] : '');
      setVal('mEditStatus', targetItem.status || 'pending');

      const unitSelect = document.getElementById('mEditUnit');
      if (unitSelect) {
        const units = store.UNITS || [];
        const matchedUnit = units.find(u => matchesCampaignUnit(targetItem, u.name, units));
        const unitVal = matchedUnit ? matchedUnit.name : (targetItem.unit_name || '');
        if (unitVal && !Array.from(unitSelect.options).some(opt => opt.value === unitVal)) {
          const extraOpt = document.createElement('option');
          extraOpt.value = unitVal;
          extraOpt.textContent = unitVal;
          unitSelect.appendChild(extraOpt);
        }
        if (unitVal) unitSelect.value = unitVal;
      }

      if (modalEdit) modalEdit.style.display = 'flex';
      return;
    }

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

function updateStatsUiForCurrentUnit(allStatsOverride = null) {
  const allStats = allStatsOverride || computeQueueStats(queueItems);
  const unitItems = getUnitFilteredItems();
  const displayStats = currentUnitFilter === 'all' ? allStats : computeQueueStats(unitItems);

  // Smoothly update KPI metric cards for the selected unit (or all)
  const elTotal = document.getElementById('kpiCampTotal');
  if (elTotal) elTotal.textContent = displayStats.total;

  const elPending = document.getElementById('kpiCampPending');
  if (elPending) elPending.textContent = displayStats.pending;

  const elSentToday = document.getElementById('kpiCampSentToday');
  if (elSentToday) elSentToday.textContent = displayStats.sentToday;

  const elSent = document.getElementById('kpiCampSent');
  if (elSent) elSent.textContent = displayStats.totalDelivered || (displayStats.sent + displayStats.responded);

  const elResponded = document.getElementById('kpiCampResponded');
  if (elResponded) {
    elResponded.textContent = displayStats.responded;
    const convParent = elResponded.nextElementSibling;
    if (convParent) {
      const totalDelivered = displayStats.sent + displayStats.responded;
      convParent.textContent = totalDelivered > 0
        ? `${Math.round((displayStats.responded / totalDelivered) * 100)}% conversão`
        : '0% conversão';
    }
  }

  // Update batch dispatch button with overall pending count
  const btnBatch = document.getElementById('btnDispatchBatch');
  if (btnBatch && !isDispatching) {
    btnBatch.disabled = allStats.pending === 0;
    btnBatch.textContent = `🚀 Disparar Lote Selecionado (${allStats.pending} pendentes)`;
  }

  // Update filter tab badge counts for the selected unit
  const tAll = document.getElementById('tabCountAll');
  if (tAll) tAll.textContent = unitItems.length;

  const tPend = document.getElementById('tabCountPending');
  if (tPend) tPend.textContent = displayStats.pending;

  const tSent = document.getElementById('tabCountSent');
  if (tSent) tSent.textContent = displayStats.sent;

  const tResp = document.getElementById('tabCountResponded');
  if (tResp) tResp.textContent = displayStats.responded;

  // Refresh unit selector options counts without losing selected value
  const unitSelect = document.getElementById('selectCampUnitFilter');
  if (unitSelect) {
    unitSelect.innerHTML = renderUnitSelectOptionsHtml();
    unitSelect.value = currentUnitFilter;
  }

  // Refresh quick unit filter pills bar for the active tab (Todas / Pendentes / Enviadas / Respondidas)
  const unitPillsBar = document.getElementById('campUnitFilterPills');
  if (unitPillsBar) {
    unitPillsBar.innerHTML = renderUnitFilterPillsHtml();
  }
}

function filterAndRenderTable() {
  const tbody = document.getElementById('campQueueTableBody');
  if (!tbody) return;

  let filtered = getUnitFilteredItems();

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
      const plan = (item.plan_name || '').toLowerCase();
      return name.includes(searchQuery) || email.includes(searchQuery) || phone.includes(searchQuery) || instructor.includes(searchQuery) || unit.includes(searchQuery) || plan.includes(searchQuery);
    });
  }

  const sorted = sortQueueItemsByDate(filtered, currentDateSort);
  tbody.innerHTML = renderQueueRows(sorted);
}

/**
 * Real-time queue and KPI stats refresher
 * Refreshes stats, KPIs, filter counts, and table rows without disrupting open modals or re-rendering whole screen
 */
export async function refreshQueueDataOnly(silent = false) {
  if (isRefreshingData) return;
  const container = document.getElementById('campaignsContainer');
  if (!container) return;

  try {
    isRefreshingData = true;
    const orgId = store.activeOrgId || store.getActiveOrg()?.id;
    if (!orgId) return;

    if (!activeCampaign) {
      activeCampaign = await campaignsRepository.getOrCreateDefaultCampaign(orgId);
    }
    const campId = activeCampaign?.id;

    const refreshIcon = document.querySelector('.campaign-refresh-icon');
    if (refreshIcon) {
      refreshIcon.style.animation = 'spin 0.8s linear infinite';
    }

    const [allStats, freshQueue] = await Promise.all([
      campaignsRepository.fetchQueueStats(orgId, campId),
      campaignsRepository.fetchQueue({ organizationId: orgId, campaignId: campId })
    ]);

    queueItems = freshQueue || [];

    // Update KPI cards, tab counts, and unit selector counts preserving currentUnitFilter
    updateStatsUiForCurrentUnit(allStats);

    // Filter and update table rows without losing user unit filter, status tab, or search
    filterAndRenderTable();
  } catch (err) {
    console.warn('[refreshQueueDataOnly error]:', err);
  } finally {
    isRefreshingData = false;
    const refreshIcon = document.querySelector('.campaign-refresh-icon');
    if (refreshIcon) {
      setTimeout(() => {
        refreshIcon.style.animation = '';
      }, 400);
    }
  }
}

/**
 * Setup Supabase Realtime channel subscription specifically for campaign_queue
 */
function setupCampaignRealtimeSubscription(orgId) {
  if (!supabase || !store.isSupabaseConnected || !orgId) return;

  if (campaignRealtimeChannel) {
    try {
      supabase.removeChannel(campaignRealtimeChannel);
    } catch (_) {}
    campaignRealtimeChannel = null;
  }

  try {
    campaignRealtimeChannel = supabase
      .channel(`campaign-queue-live-${orgId}`)
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'campaign_queue', filter: `organization_id=eq.${orgId}` },
        async () => {
          await refreshQueueDataOnly(true);
        }
      )
      .on(
        'postgres_changes',
        { event: 'INSERT', schema: 'public', table: 'responses', filter: `organization_id=eq.${orgId}` },
        async () => {
          // Delay briefly so the db trigger fn_link_response_to_campaign_queue links to campaign_queue
          setTimeout(() => refreshQueueDataOnly(true), 600);
        }
      )
      .subscribe();
  } catch (err) {
    console.warn('[setupCampaignRealtimeSubscription error]:', err);
  }
}

/**
 * Start background fallback polling timer (every 8 seconds while view is active)
 */
function startCampaignPollingTimer() {
  if (campaignPollingTimer) {
    clearInterval(campaignPollingTimer);
  }
  campaignPollingTimer = setInterval(() => {
    const container = document.getElementById('campaignsContainer');
    if (container && container.offsetParent !== null) {
      refreshQueueDataOnly(true);
    }
  }, 8000);
}
