/**
 * Campaign Queue Unit Filtering & Per-Unit Stats Utilities
 * Supports matching units by ID, code, canonical unit number (Unidade 1..4), or name keywords.
 */

export function normalizeUnitStr(str) {
  return String(str || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function extractUnitNumber(normStr) {
  const m = normStr.match(/unidade\s*(\d+)/);
  return m ? m[1] : null;
}

function extractUnitCore(normStr) {
  if (!normStr) return '';
  const parenMatch = normStr.match(/\(([^)]+)\)/);
  if (parenMatch && parenMatch[1]) {
    return parenMatch[1].trim();
  }
  return normStr
    .replace(/garden\s*gold/g, '')
    .replace(/academia/g, '')
    .replace(/unidade\s*\d+/g, '')
    .replace(/[()\-–—]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Checks whether a campaign_queue item belongs to the selected unit filter.
 * @param {object} item - Row from campaign_queue
 * @param {string} unitFilter - 'all', '__none__', unit name, unit code, or unit id
 * @param {Array} unitsList - Active organization units (store.UNITS)
 */
export function matchesCampaignUnit(item, unitFilter, unitsList = []) {
  if (!unitFilter || unitFilter === 'all') return true;

  const rawItemUnit = (item?.unit_name || '').trim();
  if (unitFilter === '__none__') {
    return !rawItemUnit && !item?.unit_id;
  }

  const normFilterInput = normalizeUnitStr(unitFilter);
  const unitObj = (unitsList || []).find(u =>
    (u.id && String(u.id) === String(unitFilter)) ||
    (u.code && normalizeUnitStr(u.code) === normFilterInput) ||
    (u.name && normalizeUnitStr(u.name) === normFilterInput)
  );

  if (unitObj && item?.unit_id && String(item.unit_id) === String(unitObj.id)) {
    return true;
  }

  const normItem = normalizeUnitStr(rawItemUnit);
  if (!normItem) return false;

  const targetName = normalizeUnitStr(unitObj?.name || unitFilter);
  if (normItem === targetName) return true;

  // If both specify "unidade N", compare the unit numbers strictly
  const itemNum = extractUnitNumber(normItem);
  const filterNum = extractUnitNumber(targetName);
  if (itemNum && filterNum) {
    return itemNum === filterNum;
  }

  // Compare distinguishing core names (e.g. "joquei", "bandeirantes", "alto do corrego", "cidade nova")
  const filterCore = extractUnitCore(targetName);
  const itemCore = extractUnitCore(normItem);

  if (filterCore && filterCore.length >= 4 && normItem.includes(filterCore)) {
    return true;
  }
  if (itemCore && itemCore.length >= 4 && targetName.includes(itemCore)) {
    return true;
  }

  return false;
}

/**
 * Builds the unit filter options list with live student counts per unit.
 * Preserves store.UNITS order (e.g. Unidade 1, 2, 3, 4) and appends any extra unit names found in queueItems.
 */
export function buildCampaignUnitOptions(unitsList = [], queueItems = []) {
  const items = Array.isArray(queueItems) ? queueItems : [];
  const units = Array.isArray(unitsList) ? unitsList : [];

  const options = units.map(u => {
    const value = u.name || u.code || String(u.id);
    const count = items.filter(it => matchesCampaignUnit(it, value, units)).length;
    return {
      value,
      label: u.name || u.code || 'Unidade',
      code: u.code || '',
      count
    };
  });

  // Include any unit_name present in queueItems that did not match any configured unit
  const unmatchedNames = new Map();
  let unassignedCount = 0;

  items.forEach(it => {
    const matchedConfigured = options.some(opt => matchesCampaignUnit(it, opt.value, units));
    if (matchedConfigured) return;

    const rawName = (it?.unit_name || '').trim();
    if (!rawName) {
      unassignedCount++;
      return;
    }
    const norm = normalizeUnitStr(rawName);
    if (!unmatchedNames.has(norm)) {
      unmatchedNames.set(norm, { value: rawName, label: rawName, code: '', count: 0 });
    }
    unmatchedNames.get(norm).count++;
  });

  unmatchedNames.forEach(opt => options.push(opt));

  if (unassignedCount > 0) {
    options.push({
      value: '__none__',
      label: 'Sem Unidade Definida',
      code: '',
      count: unassignedCount
    });
  }

  return {
    totalCount: items.length,
    options
  };
}

/**
 * Computes KPI & status tab statistics for a list of queue items.
 */
export function computeQueueStats(items = []) {
  const list = Array.isArray(items) ? items : [];
  const todayStr = new Date().toISOString().split('T')[0];

  let pending = 0;
  let sent = 0;
  let responded = 0;
  let sentToday = 0;

  list.forEach(item => {
    if (item.status === 'pending') pending++;
    else if (item.status === 'sent') sent++;
    else if (item.status === 'responded') responded++;

    if (item.sent_at && String(item.sent_at).startsWith(todayStr)) {
      sentToday++;
    }
  });

  const totalDelivered = sent + responded;
  return {
    total: list.length,
    pending,
    sent,
    responded,
    sentToday,
    totalDelivered
  };
}

/**
 * Sorts campaign queue items chronologically by onboarding_date.
 * Items without a date always appear at the bottom.
 * Ties on the same date are broken alphabetically by student_name.
 * @param {Array} items
 * @param {'asc'|'desc'} direction - 'asc' (oldest first) or 'desc' (newest first)
 */
export function sortQueueItemsByDate(items = [], direction = 'asc') {
  const list = Array.isArray(items) ? [...items] : [];
  const dir = direction === 'desc' ? -1 : 1;

  return list.sort((a, b) => {
    const dateA = a?.onboarding_date ? String(a.onboarding_date).slice(0, 10) : '';
    const dateB = b?.onboarding_date ? String(b.onboarding_date).slice(0, 10) : '';

    if (!dateA && !dateB) {
      return (a?.student_name || '').localeCompare(b?.student_name || '', 'pt-BR');
    }
    if (!dateA) return 1;
    if (!dateB) return -1;

    if (dateA !== dateB) {
      return dateA.localeCompare(dateB) * dir;
    }

    return (a?.student_name || '').localeCompare(b?.student_name || '', 'pt-BR');
  });
}

/**
 * Selects the exact batch of pending items to dispatch, strictly prioritizing
 * the oldest onboarding_date first so no overdue student is ever left behind.
 * Undated rows always appear after all dated rows.
 */
export function selectBatchForDispatch(pendingItems = [], {
  balancedByUnit = false,
  unitFilter = null,
  batchSize = 20,
  perUnitCount = 10,
  unitsList = []
} = {}) {
  const pendingOnly = (Array.isArray(pendingItems) ? pendingItems : [])
    .filter(it => !it.status || it.status === 'pending');

  if (pendingOnly.length === 0) return [];

  if (balancedByUnit) {
    // Group pending items by unit, sort each unit strictly oldest-date first,
    // and pick up to perUnitCount oldest pending students per unit.
    const byUnit = new Map();
    pendingOnly.forEach(it => {
      const uKey = (it.unit_name || '').trim() || 'Sem Unidade';
      if (!byUnit.has(uKey)) byUnit.set(uKey, []);
      byUnit.get(uKey).push(it);
    });

    const limitPerUnit = Math.max(1, Number(perUnitCount) || 10);
    const selected = [];
    const sortedUnitKeys = [...byUnit.keys()].sort((a, b) => a.localeCompare(b, 'pt-BR'));

    sortedUnitKeys.forEach(uKey => {
      const sortedUnitItems = sortQueueItemsByDate(byUnit.get(uKey), 'asc');
      selected.push(...sortedUnitItems.slice(0, limitPerUnit));
    });

    return sortQueueItemsByDate(selected, 'asc');
  }

  let candidates = pendingOnly;
  if (unitFilter && unitFilter !== 'all') {
    candidates = candidates.filter(it => matchesCampaignUnit(it, unitFilter, unitsList));
  }

  const sortedCandidates = sortQueueItemsByDate(candidates, 'asc');
  const maxCount = Math.max(1, Number(batchSize) || 20);
  return sortedCandidates.slice(0, maxCount);
}
