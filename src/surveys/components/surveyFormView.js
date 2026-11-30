/**
 * Public Survey Student Simulator & Public Route Handler Component
 * Handles token validation from survey_links, public form submission via submit_survey_response RPC,
 * and Thank You screen ("Obrigado!").
 */

import { store } from '../../app/app-state/store.js';
import { responsesRepository } from '../../responses/repositories/responsesRepository.js';
import { surveyLinksRepository } from '../repositories/surveyLinksRepository.js';
import { surveysRepository } from '../repositories/surveysRepository.js';
import { organizationsRepository } from '../../organizations/repositories/organizationsRepository.js';
import { touchpointsRepository } from '../../touchpoints/repositories/touchpointsRepository.js';
import { syncStoreWithSupabase } from '../../core/services/dataSyncService.js';
import { showToast } from '../../shared/feedback/toast.js';
import { updateDashboard } from '../../dashboard/components/dashboardView.js';
import { escapeHtml } from '../../core/utils/sanitizer.js';
import { validateFullName, validateEmail, validateBrazilianPhone } from '../../core/utils/validators.js';

let activeTokenData = null;
let selectedTouchpointRatings = {};
let selectedTouchpointObservations = {};
let activeTouchpoints = [];

function getSurveyDraftStorageKey(token) {
  return `garden_survey_draft_${String(token || 'default').trim()}`;
}

function saveSurveyDraft(token) {
  if (!token || typeof localStorage === 'undefined') return;
  try {
    const draft = {
      score: store.selectedSurveyScore ?? null,
      touchpointRatings: { ...selectedTouchpointRatings },
      touchpointObservations: { ...selectedTouchpointObservations },
      name: document.getElementById('inputStudentName')?.value || '',
      email: document.getElementById('inputStudentEmail')?.value || '',
      phone: document.getElementById('inputStudentPhone')?.value || '',
      comment: document.getElementById('inputStudentComment')?.value || '',
      updatedAt: Date.now()
    };
    localStorage.setItem(getSurveyDraftStorageKey(token), JSON.stringify(draft));
  } catch (_) {}
}

function loadSurveyDraft(token) {
  if (!token || typeof localStorage === 'undefined') return null;
  try {
    const raw = localStorage.getItem(getSurveyDraftStorageKey(token));
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    // Expire draft after 24 hours
    if (parsed?.updatedAt && (Date.now() - parsed.updatedAt) > 24 * 3600 * 1000) {
      localStorage.removeItem(getSurveyDraftStorageKey(token));
      return null;
    }
    return parsed;
  } catch (_) {
    return null;
  }
}

function clearSurveyDraft(token) {
  if (!token || typeof localStorage === 'undefined') return;
  try {
    localStorage.removeItem(getSurveyDraftStorageKey(token));
  } catch (_) {}
}

export async function setupSurveyForm() {
  const modPublicSurvey = document.getElementById('mod-public-survey');
  const loadingCard = document.getElementById('surveyLoadingCard');
  const errorCard = document.getElementById('surveyErrorCard');
  const formCard = document.getElementById('surveyFormCard');
  const thankYouCard = document.getElementById('surveyThankYouCard');
  const tokenGroup = document.getElementById('surveyTokenSelectGroup');
  const orgLogoImg = document.getElementById('surveyOrgLogoImg');
  const orgTitle = document.getElementById('surveyOrgTitle');
  const unitTitle = document.getElementById('surveyUnitName');
  const subtitleEl = document.getElementById('surveySubtitle');
  const npsLabelEl = document.getElementById('surveyNpsQuestionLabel');
  const commentLabelEl = document.getElementById('surveyCommentQuestionLabel');

  const urlParams = new URLSearchParams(window.location.search);
  const pathname = typeof window !== 'undefined' ? (window.location.pathname || '') : '';
  const pathMatch = pathname.match(/^\/(?:p|avaliar)\/([^/?#]+)/i);
  const pathToken = pathMatch ? decodeURIComponent(pathMatch[1]) : null;
  const tokenFromUrl = urlParams.get('token') || pathToken;
  const viewParam = urlParams.get('view') || window.location.hash.replace('#', '');
  const isPublicRoute = viewParam === 'public_survey' || !!tokenFromUrl;

  // Reset cards visibility
  if (loadingCard) loadingCard.style.display = 'none';
  if (errorCard) errorCard.style.display = 'none';
  if (thankYouCard) thankYouCard.style.display = 'none';
  if (formCard) formCard.style.display = 'block';

  // Activate public survey module pane if in public route mode
  if (isPublicRoute && modPublicSurvey) {
    modPublicSurvey.classList.add('active');
  }

  // Wire Manual Device Token form inside #surveyErrorCard
  const formManualTok = document.getElementById('formManualDeviceToken');
  if (formManualTok && !formManualTok.dataset.listenerAttached) {
    formManualTok.dataset.listenerAttached = 'true';
    formManualTok.addEventListener('submit', (e) => {
      e.preventDefault();
      const rawVal = document.getElementById('inputManualDeviceToken')?.value.trim() || '';
      if (!rawVal) return;
      let extractedToken = rawVal;
      if (rawVal.includes('token=')) {
        try {
          const u = new URL(rawVal);
          extractedToken = u.searchParams.get('token') || rawVal;
        } catch (_) {
          const match = rawVal.match(/[?&]token=([^&]+)/);
          if (match && match[1]) extractedToken = decodeURIComponent(match[1]);
        }
      }
      window.location.href = `${window.location.origin}/?token=${encodeURIComponent(extractedToken.trim())}&origin=tablet`;
    });
  }

  // 1. Resolve or validate mandatory token (supports ?token= or resolving from ?q= / ?qid=)
  const initialQueueId = urlParams.get('q') || urlParams.get('qid');
  if ((!tokenFromUrl || !tokenFromUrl.trim()) && initialQueueId && supabase) {
    try {
      const { data: qInfo } = await supabase.rpc('get_survey_recipient_info', { p_queue_id: initialQueueId });
      if (qInfo?.token) {
        tokenFromUrl = qInfo.token;
      }
    } catch (_) {}
  }

  if (!tokenFromUrl || !tokenFromUrl.trim()) {
    if (loadingCard) loadingCard.style.display = 'none';
    if (formCard) formCard.style.display = 'none';
    if (errorCard) {
      errorCard.style.display = 'block';
      const errMsgEl = document.getElementById('surveyErrorMessage');
      if (errMsgEl) errMsgEl.textContent = 'Token da pesquisa é obrigatório para acessar a avaliação pública.';
    }
    return;
  }

  if (loadingCard) loadingCard.style.display = 'block';
  if (formCard) formCard.style.display = 'none';

  try {
    activeTokenData = await surveyLinksRepository.getSurveyLinkByToken(tokenFromUrl.trim());

    if (loadingCard) loadingCard.style.display = 'none';

    if (!activeTokenData || activeTokenData.is_active === false) {
      if (errorCard) {
        errorCard.style.display = 'block';
        const errMsgEl = document.getElementById('surveyErrorMessage');
        if (errMsgEl) errMsgEl.textContent = 'Este link ou QR Code de pesquisa não é mais válido, está inativo ou expirou.';
      }
      return;
    }

    // Valid token! Render active unit & org info
    if (formCard) formCard.style.display = 'block';
    if (tokenGroup) tokenGroup.style.display = 'none';

    const tabletBadge = document.getElementById('surveyTabletModeBadge');
    const tabletNameSpan = document.getElementById('surveyTabletDeviceName');
    const isTabletDevice = Boolean(activeTokenData.is_tablet_device || urlParams.get('origin') === 'tablet');
    if (tabletBadge) {
      tabletBadge.style.display = isTabletDevice ? 'block' : 'none';
      if (tabletNameSpan) {
        tabletNameSpan.textContent = activeTokenData.device_name
          ? `Totem: ${activeTokenData.device_name}`
          : 'Modo Totem Ativo';
      }
    }

    const unitObj = activeTokenData.units;
    const surveyObj = activeTokenData.surveys;

    if (orgTitle) orgTitle.textContent = surveyObj?.title ? surveyObj.title.toUpperCase() : 'GARDEN EXPERIENCE';
    if (unitTitle) unitTitle.textContent = unitObj?.name ? `${unitObj.name}` : (surveyObj?.title || 'Pesquisa de Satisfação');
    if (subtitleEl && surveyObj?.description) {
      subtitleEl.textContent = surveyObj.description;
    }

    // Fetch public branding (logo_url & trade_name) for the organization
    if (unitObj?.organization_id) {
      const branding = await organizationsRepository.fetchPublicBranding(unitObj.organization_id);
      if (branding) {
        if (orgLogoImg) orgLogoImg.src = branding.logo_url || '/logo-garden-gold.jpg';
        if (orgTitle && !surveyObj?.title && (branding.trade_name || branding.name)) {
          orgTitle.textContent = String(branding.trade_name || branding.name).toUpperCase();
        }
      }
    }

    // Fetch customized questions for this survey if available
    if (activeTokenData.survey_id) {
      const surveyQuestions = await surveysRepository.fetchQuestions(activeTokenData.survey_id);
      const npsQ = (surveyQuestions || []).find(q => q.question_type === 'nps');
      const textQ = (surveyQuestions || []).find(q => q.question_type === 'text');
      if (npsLabelEl && npsQ?.title) npsLabelEl.textContent = npsQ.title;
      if (commentLabelEl && textQ?.title) commentLabelEl.textContent = textQ.title;
    }

    // Fetch and render touchpoints for unit/organization
    const touchpoints = await touchpointsRepository.fetchTouchpointsForUnit(activeTokenData.unit_id, unitObj?.organization_id);
    const tpContainer = document.getElementById('surveyTouchpointsContainer');
    const tpList = document.getElementById('surveyTouchpointsList');
    selectedTouchpointRatings = {};
    selectedTouchpointObservations = {};
    activeTouchpoints = [];

    const updateTouchpointDetractorState = (tpId, rating) => {
      const tp = activeTouchpoints.find(t => String(t.id) === String(tpId));
      const tpName = tp?.name || 'Ponto de Contato';
      const hasObs = Boolean(tp?.allow_observation || tp?.allowObservation);
      const obsWrapper = tpList?.querySelector(`.tp-obs-wrapper[data-tp-id="${tpId}"]`);
      const obsStatus = tpList?.querySelector(`.tp-obs-status[data-tp-id="${tpId}"]`);
      const obsInput = tpList?.querySelector(`.tp-observation-input[data-tp-id="${tpId}"]`);

      if (!obsWrapper || !obsInput) return;

      const isDetractor = rating !== null && rating !== undefined && Number(rating) <= 6;

      if (isDetractor) {
        obsWrapper.style.display = 'block';
        obsInput.required = true;
        obsInput.placeholder = `Por favor, conte o motivo da nota em ${tpName} (obrigatório *)...`;
        obsInput.style.borderColor = 'rgba(239, 68, 68, 0.65)';
        if (obsStatus) {
          obsStatus.innerHTML = '<strong style="color:#ef4444; font-size:0.82rem;">(Obrigatório para nota detratora 0 a 6 *)</strong>';
        }
      } else {
        obsInput.required = false;
        obsInput.placeholder = `Observação sobre ${tpName} (opcional)...`;
        obsInput.style.borderColor = '';
        if (obsStatus) {
          obsStatus.innerHTML = '<span style="font-size:0.8rem; font-weight:500; color:var(--text-muted);">(opcional)</span>';
        }
        if (!hasObs && !obsInput.value.trim()) {
          obsWrapper.style.display = 'none';
        } else {
          obsWrapper.style.display = 'block';
        }
      }
    };

    if (tpContainer && tpList) {
      if (touchpoints && touchpoints.length > 0) {
        // Sort touchpoints by designated order_index
        activeTouchpoints = [...touchpoints].sort((a, b) => ((a.order_index ?? a.orderIndex ?? 0) - (b.order_index ?? b.orderIndex ?? 0)));

        tpList.innerHTML = '';
        activeTouchpoints.forEach(tp => {
          const itemDiv = document.createElement('div');
          itemDiv.style.cssText = 'background:rgba(255,255,255,0.035); border:1px solid var(--border-subtle); border-radius:12px; padding:1.15rem;';
          const hasObs = Boolean(tp.allow_observation || tp.allowObservation);

          itemDiv.innerHTML = `
            <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:0.45rem;">
              <span style="font-size:1.05rem; font-weight:800; color:var(--text-title); letter-spacing:0.3px;">${escapeHtml(tp.name)}</span>
              ${hasObs ? '<span style="font-size:0.78rem; font-weight:700; color:var(--gold-primary); background:rgba(217,163,35,0.12); padding:2px 8px; border-radius:6px; border:1px solid rgba(217,163,35,0.25);">💬 Comentário ativado</span>' : ''}
            </div>
            ${tp.description ? `<div style="font-size:0.9rem; color:var(--text-muted); margin-bottom:0.65rem; line-height:1.4;">${escapeHtml(tp.description)}</div>` : ''}
            <div class="tp-scale-row" style="display:flex; gap:0.3rem; justify-content:space-between; margin-top:0.4rem;">
              ${[0,1,2,3,4,5,6,7,8,9,10].map(val => `<button type="button" class="tp-rating-pill" data-tp-id="${tp.id}" data-rating="${val}" style="flex:1; min-width:24px; padding:0.65rem 0; font-size:1.1rem; font-weight:800; background:rgba(255,255,255,0.05); border:1px solid var(--border-subtle); color:var(--text-title); border-radius:8px; cursor:pointer; text-align:center;">${val}</button>`).join('')}
            </div>
            <div style="display:flex; justify-content:space-between; font-size:0.85rem; font-weight:600; color:var(--text-muted); margin-top:0.4rem;">
              <span>0 = Crítico</span>
              <span>10 = Excelente</span>
            </div>
            <div class="tp-obs-wrapper" data-tp-id="${tp.id}" style="margin-top:0.75rem; display:${hasObs ? 'block' : 'none'};">
              <label class="tp-obs-label" data-tp-id="${tp.id}" style="font-size:0.88rem; font-weight:700; color:var(--text-title); display:block; margin-bottom:0.35rem;">
                Comentário sobre ${escapeHtml(tp.name)}: <span class="tp-obs-status" data-tp-id="${tp.id}" style="font-size:0.8rem; font-weight:500; color:var(--text-muted);">(opcional)</span>
              </label>
              <input type="text" 
                     class="text-input tp-observation-input" 
                     data-tp-id="${tp.id}" 
                     placeholder="Observação sobre ${escapeHtml(tp.name)} (opcional)..." 
                     style="font-size:0.95rem; padding:0.7rem 0.9rem; width:100%; border-radius:8px; background:rgba(255,255,255,0.04); border:1px solid var(--border-subtle); color:var(--text-primary);" />
            </div>
          `;
          tpList.appendChild(itemDiv);
        });

        // Attach event listeners for touchpoint rating pills
        const tpBtns = tpList.querySelectorAll('.tp-rating-pill');
        tpBtns.forEach(btn => {
          btn.onclick = (e) => {
            e.preventDefault();
            const tpId = btn.getAttribute('data-tp-id');
            const rating = parseInt(btn.getAttribute('data-rating'), 10);
            tpList.querySelectorAll(`.tp-rating-pill[data-tp-id="${tpId}"]`).forEach(b => {
              b.style.background = 'rgba(255,255,255,0.05)';
              b.style.color = 'var(--text-title)';
              b.style.borderColor = 'var(--border-subtle)';
            });
            btn.style.background = 'linear-gradient(135deg, var(--gold-primary), #c79a2b)';
            btn.style.color = '#0d1117';
            btn.style.borderColor = 'var(--gold-primary)';
            selectedTouchpointRatings[tpId] = rating;
            updateTouchpointDetractorState(tpId, rating);
            saveSurveyDraft(tokenFromUrl);
          };
        });

        // Attach event listeners for touchpoint observation inputs
        const obsInputs = tpList.querySelectorAll('.tp-observation-input');
        obsInputs.forEach(input => {
          input.addEventListener('input', (e) => {
            const tpId = input.getAttribute('data-tp-id');
            const val = e.target.value.trim();
            if (val) {
              selectedTouchpointObservations[tpId] = val;
              input.style.borderColor = '';
            } else {
              delete selectedTouchpointObservations[tpId];
              const curRating = selectedTouchpointRatings[tpId];
              if (curRating !== undefined && Number(curRating) <= 6) {
                input.style.borderColor = 'rgba(239, 68, 68, 0.65)';
              }
            }
            saveSurveyDraft(tokenFromUrl);
          });
        });

        tpContainer.style.display = 'block';
      } else {
        tpContainer.style.display = 'none';
      }
    }

  } catch (err) {
    console.error('[setupSurveyForm token validation error]:', err);
    if (loadingCard) loadingCard.style.display = 'none';
    if (errorCard) errorCard.style.display = 'block';
    return;
  }

  const applyScoreCommentPrompt = (score) => {
    const commentInputEl = document.getElementById('inputStudentComment');
    if (!commentLabelEl || score === null || score === undefined) return;
    commentLabelEl.style.fontSize = '1.05rem';
    commentLabelEl.style.fontWeight = '700';
    commentLabelEl.style.lineHeight = '1.45';
    commentLabelEl.style.marginBottom = '0.45rem';
    commentLabelEl.style.display = 'block';

    const isDetractor = Number(score) <= 6;

    if (isDetractor) {
      commentLabelEl.innerHTML = 'Qual motivo da sua nota? <strong style="color:#ef4444; font-size:0.92rem;">(Obrigatório para nota detratora 0 a 6 *)</strong>';
      commentLabelEl.style.color = 'var(--text-title)';
      if (commentInputEl) {
        commentInputEl.required = true;
        commentInputEl.placeholder = 'Por favor, conte o motivo da sua nota para podermos melhorar (obrigatório)...';
        commentInputEl.style.borderColor = 'rgba(239, 68, 68, 0.65)';
      }
    } else {
      commentLabelEl.innerHTML = 'Qual motivo da sua nota? <span style="font-size:0.85rem; font-weight:500; color:var(--text-muted);">(opcional)</span>';
      commentLabelEl.style.color = 'var(--text-title)';
      if (commentInputEl) {
        commentInputEl.required = false;
        commentInputEl.placeholder = 'Conte-nos mais sobre sua experiência (opcional)...';
        commentInputEl.style.borderColor = '';
      }
    }
  };

  // 2. NPS score pills selection (0 to 10)
  const scoreBtns = document.querySelectorAll('.nps-score-pill');
  scoreBtns.forEach(btn => {
    btn.onclick = (e) => {
      e.preventDefault();
      scoreBtns.forEach(b => b.classList.remove('selected'));
      btn.classList.add('selected');
      const score = parseInt(btn.getAttribute('data-score'), 10);
      store.selectedSurveyScore = score;
      applyScoreCommentPrompt(score);
      saveSurveyDraft(tokenFromUrl);
    };
  });

  // 2B. Wire live draft auto-save on text inputs and restore any existing draft for this token
  const draftInputs = [
    document.getElementById('inputStudentName'),
    document.getElementById('inputStudentEmail'),
    document.getElementById('inputStudentPhone'),
    document.getElementById('inputStudentComment')
  ];
  draftInputs.forEach(inp => {
    if (inp && !inp.dataset.draftListenerAttached) {
      inp.dataset.draftListenerAttached = 'true';
      inp.addEventListener('input', () => {
        inp.style.borderColor = '';
        saveSurveyDraft(tokenFromUrl);
      });
      inp.addEventListener('change', () => saveSurveyDraft(tokenFromUrl));
    }
  });

  // Phone auto-mask (BR phone format)
  const phoneInputEl = document.getElementById('inputStudentPhone');
  if (phoneInputEl && !phoneInputEl.dataset.maskAttached) {
    phoneInputEl.dataset.maskAttached = 'true';
    phoneInputEl.addEventListener('input', (e) => {
      let v = e.target.value.replace(/\D/g, '').slice(0, 11);
      if (v.length > 10) {
        v = v.replace(/^(\d{2})(\d{5})(\d{4})$/, '($1) $2-$3');
      } else if (v.length > 5) {
        v = v.replace(/^(\d{2})(\d{4})(\d{0,4})$/, '($1) $2-$3');
      } else if (v.length > 2) {
        v = v.replace(/^(\d{2})(\d{0,5})$/, '($1) $2');
      } else if (v.length > 0) {
        v = v.replace(/^(\d{0,2})$/, '($1');
      }
      e.target.value = v;
    });
  }

  const savedDraft = loadSurveyDraft(tokenFromUrl);
  if (savedDraft) {
    if (savedDraft.score !== null && savedDraft.score !== undefined) {
      const numScore = Number(savedDraft.score);
      store.selectedSurveyScore = numScore;
      scoreBtns.forEach(b => {
        if (parseInt(b.getAttribute('data-score'), 10) === numScore) {
          b.classList.add('selected');
        } else {
          b.classList.remove('selected');
        }
      });
      applyScoreCommentPrompt(numScore);
    }

    if (savedDraft.touchpointRatings && typeof savedDraft.touchpointRatings === 'object') {
      const tpListEl = document.getElementById('surveyTouchpointsList');
      Object.entries(savedDraft.touchpointRatings).forEach(([tpId, ratingVal]) => {
        const numRating = Number(ratingVal);
        if (!isNaN(numRating) && numRating >= 0 && numRating <= 10) {
          selectedTouchpointRatings[tpId] = numRating;
          const matchingBtn = tpListEl?.querySelector(`.tp-rating-pill[data-tp-id="${tpId}"][data-rating="${numRating}"]`);
          if (matchingBtn) {
            matchingBtn.style.background = 'linear-gradient(135deg, var(--gold-primary), #c79a2b)';
            matchingBtn.style.color = '#0d1117';
            matchingBtn.style.borderColor = 'var(--gold-primary)';
          }
          if (typeof updateTouchpointDetractorState === 'function') {
            updateTouchpointDetractorState(tpId, numRating);
          }
        }
      });
    }

    if (savedDraft.touchpointObservations && typeof savedDraft.touchpointObservations === 'object') {
      const tpListEl = document.getElementById('surveyTouchpointsList');
      selectedTouchpointObservations = { ...savedDraft.touchpointObservations };
      Object.entries(savedDraft.touchpointObservations).forEach(([tpId, obsVal]) => {
        const matchingInput = tpListEl?.querySelector(`.tp-observation-input[data-tp-id="${tpId}"]`);
        if (matchingInput && obsVal) {
          matchingInput.value = obsVal;
        }
      });
    }

    const nameEl = document.getElementById('inputStudentName');
    const emailEl = document.getElementById('inputStudentEmail');
    const phoneEl = document.getElementById('inputStudentPhone');
    const commentEl = document.getElementById('inputStudentComment');
    if (nameEl && savedDraft.name) nameEl.value = savedDraft.name;
    if (emailEl && savedDraft.email) emailEl.value = savedDraft.email;
    if (phoneEl && savedDraft.phone) phoneEl.value = savedDraft.phone;
    if (commentEl && savedDraft.comment) commentEl.value = savedDraft.comment;
  }

  const nameEl = document.getElementById('inputStudentName');
  const emailEl = document.getElementById('inputStudentEmail');
  const phoneEl = document.getElementById('inputStudentPhone');

  // Check ?q= / ?qid= parameter from campaign dispatch (clean short links)
  const queueId = urlParams.get('q') || urlParams.get('qid');
  if (queueId && supabase) {
    try {
      const { data: recInfo } = await supabase.rpc('get_survey_recipient_info', { p_queue_id: queueId });
      if (recInfo) {
        if (recInfo.name && nameEl && (!nameEl.value || !nameEl.value.trim())) {
          nameEl.value = recInfo.name;
        }
        if (recInfo.email && emailEl && (!emailEl.value || !emailEl.value.trim())) {
          emailEl.value = recInfo.email;
        }
        if (recInfo.phone && phoneEl && (!phoneEl.value || !phoneEl.value.trim())) {
          const v = String(recInfo.phone).replace(/\D/g, '').slice(0, 11);
          if (v.length > 10) {
            phoneEl.value = v.replace(/^(\d{2})(\d{5})(\d{4})$/, '($1) $2-$3');
          } else if (v.length > 5) {
            phoneEl.value = v.replace(/^(\d{2})(\d{4})(\d{0,4})$/, '($1) $2-$3');
          } else {
            phoneEl.value = recInfo.phone;
          }
        }
        saveSurveyDraft(tokenFromUrl);
      }
    } catch (err) {
      console.warn('[recipientInfo RPC warning]:', err);
    }
  }

  // Prefill from campaign URL params (?nome=...&email=...&telefone=...) as fallback
  const prefilledName = urlParams.get('nome') || urlParams.get('name');
  const prefilledEmail = urlParams.get('email');
  const prefilledPhone = urlParams.get('telefone') || urlParams.get('phone');

  if (nameEl && (!nameEl.value || !nameEl.value.trim()) && prefilledName) {
    try {
      nameEl.value = decodeURIComponent(prefilledName.replace(/\+/g, ' '));
    } catch (_) {
      nameEl.value = prefilledName;
    }
  }

  if (emailEl && (!emailEl.value || !emailEl.value.trim()) && prefilledEmail) {
    try {
      emailEl.value = decodeURIComponent(prefilledEmail.replace(/\+/g, ' '));
    } catch (_) {
      emailEl.value = prefilledEmail;
    }
  }

  if (phoneEl && (!phoneEl.value || !phoneEl.value.trim()) && prefilledPhone) {
    try {
      const rawPhone = decodeURIComponent(prefilledPhone.replace(/\+/g, ' '));
      const v = rawPhone.replace(/\D/g, '').slice(0, 11);
      if (v.length > 10) {
        phoneEl.value = v.replace(/^(\d{2})(\d{5})(\d{4})$/, '($1) $2-$3');
      } else if (v.length > 5) {
        phoneEl.value = v.replace(/^(\d{2})(\d{4})(\d{0,4})$/, '($1) $2-$3');
      } else {
        phoneEl.value = rawPhone;
      }
    } catch (_) {
      phoneEl.value = prefilledPhone;
    }
  }

  if (prefilledName || prefilledEmail || prefilledPhone) {
    saveSurveyDraft(tokenFromUrl);
  }

  // 3. Form Submit Handler
  const form = document.getElementById('formPublicSurvey');
  if (form && !form.dataset.publicListenerAttached) {
    form.dataset.publicListenerAttached = 'true';

    form.addEventListener('submit', async (e) => {
      e.preventDefault();

      if (store.selectedSurveyScore === null || store.selectedSurveyScore === undefined) {
        showToast('⚠️ Por favor, selecione uma nota de 0 a 10 para o NPS.', 'warning');
        return;
      }

      const submittedScore = Number(store.selectedSurveyScore);
      const tokenSelect = document.getElementById('selectTokenSim');
      const effectiveToken = tokenFromUrl || (tokenSelect ? tokenSelect.value : null);
      const rawStudentName = document.getElementById('inputStudentName')?.value.trim() || '';
      const email = document.getElementById('inputStudentEmail')?.value.trim() || '';
      const phone = document.getElementById('inputStudentPhone')?.value.trim() || '';
      const comment = document.getElementById('inputStudentComment')?.value.trim() || '';

      const nameInput = document.getElementById('inputStudentName');
      const emailInput = document.getElementById('inputStudentEmail');
      const phoneInput = document.getElementById('inputStudentPhone');

      const nameValidation = validateFullName(rawStudentName);
      if (!nameValidation.valid) {
        showToast(`⚠️ ${nameValidation.error}`, 'warning');
        if (nameInput) {
          nameInput.style.borderColor = '#ef4444';
          nameInput.focus();
        }
        return;
      }

      const emailValidation = validateEmail(email);
      if (!emailValidation.valid) {
        showToast(`⚠️ ${emailValidation.error}`, 'warning');
        if (emailInput) {
          emailInput.style.borderColor = '#ef4444';
          emailInput.focus();
        }
        return;
      }

      const phoneValidation = validateBrazilianPhone(phone);
      if (!phoneValidation.valid) {
        showToast(`⚠️ ${phoneValidation.error}`, 'warning');
        if (phoneInput) {
          phoneInput.style.borderColor = '#ef4444';
          phoneInput.focus();
        }
        return;
      }

      const student = rawStudentName;

      // 1. General NPS score detractor validation (0 to 6 is detractor)
      if (submittedScore <= 6 && !comment) {
        showToast('⚠️ Para notas de 0 a 6 (detrator), é obrigatório informar o motivo no comentário.', 'warning');
        const commentInputEl = document.getElementById('inputStudentComment');
        if (commentInputEl) {
          commentInputEl.style.borderColor = '#ef4444';
          commentInputEl.focus();
          commentInputEl.scrollIntoView({ behavior: 'smooth', block: 'center' });
        }
        return;
      }

      // 2. Direct DOM sync for all touchpoint observation inputs
      const currentObsInputs = document.querySelectorAll('.tp-observation-input');
      currentObsInputs.forEach(inp => {
        const tid = inp.getAttribute('data-tp-id');
        const val = inp.value.trim();
        if (val) {
          selectedTouchpointObservations[tid] = val;
        } else {
          delete selectedTouchpointObservations[tid];
        }
      });

      // 3. Touchpoint detractor validation (0 to 6 is detractor) - scans every evaluated touchpoint
      if (selectedTouchpointRatings && typeof selectedTouchpointRatings === 'object') {
        for (const [tpId, tpRating] of Object.entries(selectedTouchpointRatings)) {
          if (tpRating !== null && tpRating !== undefined && Number(tpRating) <= 6) {
            const tp = (activeTouchpoints || []).find(t => String(t.id) === String(tpId));
            const tpName = tp?.name || 'Ponto de Contato';
            const tpObsInput = document.querySelector(`.tp-observation-input[data-tp-id="${tpId}"]`);
            const tpObsVal = (tpObsInput?.value || selectedTouchpointObservations[tpId] || '').trim();

            if (!tpObsVal) {
              showToast(`⚠️ Para o ponto "${tpName}" com nota ${tpRating} (detrator), o comentário é obrigatório.`, 'warning');
              if (tpObsInput) {
                const wrapper = tpObsInput.closest('.tp-obs-wrapper');
                if (wrapper) wrapper.style.display = 'block';
                tpObsInput.style.borderColor = '#ef4444';
                tpObsInput.focus();
                tpObsInput.scrollIntoView({ behavior: 'smooth', block: 'center' });
              }
              return;
            }
          }
        }
      }

      const activeOrg = store.getActiveOrg();
      const tokenInfo = activeTokenData ? { unitCode: activeTokenData.units?.code } : (activeOrg?.tokensMap ? activeOrg.tokensMap[effectiveToken] : null);
      const unitCode = tokenInfo ? tokenInfo.unitCode : (activeOrg?.units?.find(u => u.is_active || u.status === 'Ativa')?.code || null);

      const btnSubmit = document.getElementById('btnSubmitPublicSurvey');
      if (btnSubmit) {
        btnSubmit.disabled = true;
        btnSubmit.textContent = 'Enviando resposta...';
      }

      const isTabletOrigin = Boolean(activeTokenData?.is_tablet_device || new URLSearchParams(window.location.search).get('origin') === 'tablet');

      try {
        const res = await responsesRepository.submitPublicResponse({
          token: effectiveToken,
          unitCode,
          origin: isTabletOrigin ? 'tablet' : 'qr_web',
          npsScore: submittedScore,
          comment,
          student,
          email,
          phone,
          touchpointRatings: selectedTouchpointRatings,
          touchpointObservations: selectedTouchpointObservations,
          consentAccepted: true
        });

        if (res && res.success === false) {
          const errMsg = res.error || 'Falha ao registrar resposta.';
          showToast(`❌ ${errMsg}`, 'error');
          if (btnSubmit) {
            btnSubmit.disabled = false;
            btnSubmit.textContent = 'Enviar Avaliação';
          }
          return;
        }

        // Clear saved draft once submission succeeds
        clearSurveyDraft(effectiveToken || tokenFromUrl);

        // Customize Thank You screen by NPS segment (Promoter / Passive / Detractor)
        const tyIcon = document.getElementById('thankYouIcon');
        const tyTitle = document.getElementById('thankYouTitle');
        const tySub = document.getElementById('thankYouSubtitle');
        const tyDetail = document.getElementById('thankYouDetail');
        const orgDisplayName = orgTitle?.textContent || 'Garden Experience';

        if (submittedScore >= 9) {
          if (tyIcon) tyIcon.textContent = '🌟';
          if (tyTitle) tyTitle.textContent = 'Que alegria ter você conosco!';
          if (tySub) tySub.textContent = `Ficamos muito felizes em saber que você ama treinar na ${orgDisplayName}!`;
          if (tyDetail) tyDetail.textContent = 'Nosso compromisso é fazer do seu momento de treino a melhor parte do seu dia. Conte sempre com toda a nossa equipe! 💪✨';
        } else if (submittedScore >= 7) {
          if (tyIcon) tyIcon.textContent = '🙏';
          if (tyTitle) tyTitle.textContent = 'Muito obrigado pela sua avaliação!';
          if (tySub) tySub.textContent = 'Sua resposta foi registrada com sucesso.';
          if (tyDetail) tyDetail.textContent = 'Estamos em constante evolução e vamos usar suas observações para tornar sua experiência ainda melhor nos seus próximos treinos!';
        } else {
          if (tyIcon) tyIcon.textContent = '🤝';
          if (tyTitle) tyTitle.textContent = 'Agradecemos sua sinceridade e transparência';
          if (tySub) tySub.textContent = 'Sua avaliação foi encaminhada com prioridade para a coordenação da sua unidade.';
          if (tyDetail) tyDetail.textContent = 'Levamos seu feedback muito a sério. Nossa equipe já está atenta às suas observações para ajustar o que for necessário e garantir o padrão de excelência que você merece.';
        }

        // Trigger optional Detractor Webhook if configured & score <= 6
        if (submittedScore <= 6) {
          try {
            const webhookUrl = typeof localStorage !== 'undefined' ? localStorage.getItem('garden_detractor_webhook_url') : null;
            if (webhookUrl && webhookUrl.startsWith('http') && typeof fetch === 'function') {
              fetch(webhookUrl, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                  event: 'detractor_alert',
                  organization: orgDisplayName,
                  unit: unitTitle?.textContent || unitCode || 'Geral',
                  npsScore: submittedScore,
                  student,
                  email,
                  phone,
                  comment,
                  createdAt: new Date().toISOString()
                })
              }).catch(() => {});
            }
          } catch (_) {}
        }

        // Hide form and display Thank You Card ("Obrigado!")
        if (formCard) formCard.style.display = 'none';
        if (thankYouCard) thankYouCard.style.display = 'block';

        const autoResetContainer = document.getElementById('surveyAutoResetContainer');
        const btnResetNow = document.getElementById('btnResetPublicSurvey');

        if (isTabletOrigin) {
          // Only in Totem / Tablet mode: show countdown bar and auto-restart for the next student
          if (autoResetContainer) autoResetContainer.style.display = 'block';
          if (btnResetNow) btnResetNow.style.display = 'inline-flex';
          startPublicSurveyAutoReset();
        } else {
          // Regular QR Code / Public Link on student's phone: keep on Thank You screen without restarting
          clearPublicSurveyAutoReset();
          if (autoResetContainer) autoResetContainer.style.display = 'none';
          if (btnResetNow) btnResetNow.style.display = 'none';
        }

        if (store.isSupabaseConnected && store.currentUser) {
          await syncStoreWithSupabase();
          updateDashboard();
        }

        showToast('🎉 Avaliação registrada com sucesso! Obrigado pelo seu feedback.', 'success');
      } catch (err) {
        console.error('[setupSurveyForm submit error]:', err);
        showToast('❌ Erro inesperado ao enviar resposta.', 'error');
      } finally {
        if (btnSubmit) {
          btnSubmit.disabled = false;
          btnSubmit.textContent = 'Enviar Avaliação';
        }
      }
    });
  }

  let autoResetIntervalId = null;

  function clearPublicSurveyAutoReset() {
    if (autoResetIntervalId) {
      clearInterval(autoResetIntervalId);
      autoResetIntervalId = null;
    }
  }

  function resetPublicSurveyForm() {
    clearPublicSurveyAutoReset();
    clearSurveyDraft(tokenFromUrl);
    form?.reset();
    scoreBtns.forEach(b => b.classList.remove('selected'));
    store.selectedSurveyScore = null;
    selectedTouchpointRatings = {};
    selectedTouchpointObservations = {};
    if (commentLabelEl) {
      commentLabelEl.textContent = 'Qual motivo da sua nota?';
      commentLabelEl.style.color = 'var(--text-title)';
    }
    if (commentInputEl) {
      commentInputEl.required = false;
      commentInputEl.placeholder = 'Conte-nos mais sobre sua experiência...';
      commentInputEl.style.borderColor = '';
    }
    const tpBtns = document.querySelectorAll('.tp-rating-pill');
    tpBtns.forEach(b => {
      b.style.background = 'rgba(255,255,255,0.05)';
      b.style.color = 'var(--text-title)';
      b.style.borderColor = 'var(--border-subtle)';
    });
    const obsInputs = document.querySelectorAll('.tp-observation-input');
    obsInputs.forEach(i => {
      i.value = '';
    });
    if (thankYouCard) thankYouCard.style.display = 'none';
    if (formCard) formCard.style.display = 'block';
  }

  function startPublicSurveyAutoReset() {
    clearPublicSurveyAutoReset();
    const labelEl = document.getElementById('surveyAutoResetLabel');
    const barEl = document.getElementById('surveyAutoResetProgressBar');
    const pauseBtn = document.getElementById('btnPauseAutoReset');

    let configuredSecs = 10;
    try {
      const saved = typeof localStorage !== 'undefined' ? parseInt(localStorage.getItem('garden_kiosk_reset_seconds'), 10) : 10;
      if (!isNaN(saved) && saved >= 3 && saved <= 120) configuredSecs = saved;
    } catch (_) {}

    let remaining = configuredSecs;
    let isPaused = false;

    const updateUi = () => {
      if (labelEl) {
        labelEl.innerHTML = isPaused
          ? '⏸️ Reinício automático pausado'
          : `🔄 Reiniciando para nova avaliação em <strong style="color:var(--gold-primary);">${remaining}s</strong>`;
      }
      if (barEl) {
        const pct = Math.max(0, Math.round((remaining / configuredSecs) * 100));
        barEl.style.width = `${pct}%`;
      }
      if (pauseBtn) {
        pauseBtn.textContent = isPaused ? 'Retomar' : 'Pausar';
      }
    };

    updateUi();

    if (pauseBtn) {
      pauseBtn.onclick = () => {
        isPaused = !isPaused;
        updateUi();
      };
    }

    autoResetIntervalId = setInterval(() => {
      if (isPaused) return;
      remaining -= 1;
      updateUi();
      if (remaining <= 0) {
        resetPublicSurveyForm();
      }
    }, 1000);

    // Ensure Node.js test runner does not hang waiting for this interval
    if (autoResetIntervalId && typeof autoResetIntervalId.unref === 'function') {
      autoResetIntervalId.unref();
    }
  }

  // 4. Thank You Card Reset Button
  const btnReset = document.getElementById('btnResetPublicSurvey');
  if (btnReset) {
    btnReset.onclick = () => {
      resetPublicSurveyForm();
    };
  }
}
