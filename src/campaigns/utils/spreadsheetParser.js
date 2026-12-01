/**
 * Smart Spreadsheet & Paste Parser
 * Parses pasted text (TSV from Google Sheets / Excel, or CSV)
 * Auto-detects columns (both with headers or directly from cell contents)
 * and filters by contact status (pending / not contacted vs done vs all)
 */

import { validateEmail, validateFullName } from '../../core/utils/validators.js';

export function parseSpreadsheetText(rawText, options = {}) {
  if (!rawText || !rawText.trim()) {
    return { headers: [], rows: [], totalFound: 0, validRows: [], filteredOut: [], invalidRows: [] };
  }

  const lines = rawText
    .split(/\r?\n/)
    .map(line => line.trim())
    .filter(Boolean);

  if (lines.length === 0) {
    return { headers: [], rows: [], totalFound: 0, validRows: [], filteredOut: [], invalidRows: [] };
  }

  // Detect delimiter: tab (Sheets/Excel copy-paste), semicolon, or comma
  const firstFew = lines.slice(0, 5).join('\n');
  const tabCount = (firstFew.match(/\t/g) || []).length;
  const semiCount = (firstFew.match(/;/g) || []).length;
  const commaCount = (firstFew.match(/,/g) || []).length;

  let delimiter = '\t';
  if (semiCount > tabCount && semiCount > commaCount) delimiter = ';';
  else if (commaCount > tabCount && commaCount > semiCount) delimiter = ',';

  // Parse lines into tokens
  const parsedGrid = lines.map(line => {
    return line.split(delimiter).map(cell => cell.trim().replace(/^["']|["']$/g, ''));
  });

  // Check if first few lines contain a banner title or unit name (like "BOAS VINDAS BANDEIRANTES")
  let headerIndex = -1;
  let detectedBannerUnit = '';
  for (let i = 0; i < Math.min(parsedGrid.length, 5); i++) {
    const rawLine = parsedGrid[i].join(' ').toUpperCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
    if (!detectedBannerUnit) {
      if (rawLine.includes('BANDEIRANTES')) {
        detectedBannerUnit = 'Garden Gold Unidade 2 (Bandeirantes)';
      } else if (rawLine.includes('JOQUEI')) {
        detectedBannerUnit = 'Garden Gold Unidade 1 (Joquei)';
      } else if (rawLine.includes('CORREGO')) {
        detectedBannerUnit = 'Garden Gold Unidade 3 (Alto do Corrego)';
      } else if (rawLine.includes('CIDADE NOVA')) {
        detectedBannerUnit = 'Garden Gold Unidade 4 (Cidade Nova)';
      }
    }

    const row = parsedGrid[i].map(c => c.toLowerCase());
    const hasHeaderClues = row.some(cell => 
      cell === 'aluno' || 
      cell === 'nome' || 
      cell === 'email' || 
      cell === 'e-mail' ||
      cell === 'telefone' || 
      cell === 'contato' ||
      cell === 'plano' ||
      cell.includes('aluno') || 
      cell.includes('nome do') || 
      cell.includes('email') || 
      cell.includes('telefone') || 
      cell.includes('contato')
    );
    if (hasHeaderClues) {
      headerIndex = i;
      break;
    }
  }

  let rawHeaders = [];
  let columnMap = null;
  let dataRows = [];

  if (headerIndex !== -1) {
    rawHeaders = parsedGrid[headerIndex] || [];
    columnMap = mapHeaders(rawHeaders);
    dataRows = parsedGrid.slice(headerIndex + 1);
  } else {
    // If no explicit header row found, all rows (excluding pure banner rows) are data rows
    dataRows = parsedGrid.filter(row => {
      const lineStr = row.join(' ').toUpperCase();
      return !(lineStr.includes('BOAS VINDAS') && row.filter(Boolean).length <= 2);
    });
  }

  const validRows = [];
  const filteredOut = [];
  const invalidRows = [];

  const defaultUnit = options.defaultUnit || detectedBannerUnit || '';

  // Filter mode: 'pending' (contato não realizado), 'done' (apenas contato feito), or 'all' (sem filtro)
  let filterMode = options.contactStatusFilter;
  if (!filterMode) {
    if (options.filterOnlyDone === false) {
      filterMode = 'all';
    } else if (options.filterOnlyDone === true) {
      filterMode = 'done';
    } else {
      filterMode = 'pending'; // Default: pull uncontacted students (contato não realizado)
    }
  }

  dataRows.forEach((row, idx) => {
    // Skip empty rows
    if (row.every(c => !c)) return;

    // Smart row parser classifies values either by header positions or by cell content heuristics
    const parsedRow = parseRowSmart(row, columnMap);

    const rowObj = {
      _rowIndex: idx + 1,
      student_name: parsedRow.name,
      student_email: parsedRow.email,
      student_phone: parsedRow.phone,
      external_evo_id: parsedRow.evoId,
      instructor_name: parsedRow.instructor,
      onboarding_date: parseDate(parsedRow.date),
      status_contact: parsedRow.contactStatus,
      unit_name: parsedRow.unit || defaultUnit,
      plan_name: parsedRow.plan,
      _isGeneratedEmail: Boolean(parsedRow._isGeneratedEmail),
    };

    // Filter by contact status
    if (rowObj.status_contact) {
      const normStatus = rowObj.status_contact.toUpperCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
      const isDone = normStatus.includes('FEITO') || normStatus.includes('SIM') || normStatus === 'OK' || normStatus.includes('CONCLU');

      if (filterMode === 'pending') {
        // Only accept students where contact was NOT completed yet (AGUARDANDO, PENDENTE, etc.)
        if (isDone) {
          filteredOut.push({ row: rowObj, reason: `Status '${rowObj.status_contact}' (contato já realizado anteriormente)` });
          return;
        }
      } else if (filterMode === 'done') {
        // Only accept students where contact is completed
        if (!isDone) {
          filteredOut.push({ row: rowObj, reason: `Status '${rowObj.status_contact}' (aguardando conclusão)` });
          return;
        }
      }
    }

    // Validation
    const nameValid = validateFullName(rowObj.student_name);
    const emailValid = validateEmail(rowObj.student_email);

    if (!nameValid.valid) {
      invalidRows.push({ row: rowObj, reason: `Nome inválido: ${nameValid.error}` });
      return;
    }

    if (!emailValid.valid) {
      invalidRows.push({ row: rowObj, reason: `E-mail ausente ou inválido (${rowObj.student_email || 'vazio'})` });
      return;
    }

    validRows.push(rowObj);
  });

  return {
    headers: rawHeaders,
    detectedColumns: columnMap,
    detectedBannerUnit,
    totalFound: dataRows.length,
    validRows,
    filteredOut,
    invalidRows
  };
}

function parseRowSmart(row, columnMap = null) {
  let name = columnMap && columnMap.name !== -1 ? getColVal(row, columnMap.name) : '';
  let email = columnMap && columnMap.email !== -1 ? getColVal(row, columnMap.email) : '';
  let phone = columnMap && columnMap.phone !== -1 ? getColVal(row, columnMap.phone) : '';
  let evoId = columnMap && columnMap.evoId !== -1 ? getColVal(row, columnMap.evoId) : '';
  let instructor = columnMap && columnMap.instructor !== -1 ? getColVal(row, columnMap.instructor) : '';
  let date = columnMap && columnMap.date !== -1 ? getColVal(row, columnMap.date) : '';
  let contactStatus = columnMap && columnMap.contactStatus !== -1 ? getColVal(row, columnMap.contactStatus) : '';
  let plan = columnMap && columnMap.plan !== -1 ? getColVal(row, columnMap.plan) : '';
  let unit = columnMap && columnMap.unit !== -1 ? getColVal(row, columnMap.unit) : '';

  // If columnMap is missing or some fields are empty, classify remaining unassigned cells
  const unassigned = [];
  row.forEach((cell, idx) => {
    const val = (cell || '').trim();
    if (!val) return;

    // Check if cell is an email
    if (!email && val.includes('@') && val.includes('.')) {
      email = val;
      return;
    }

    // Check if cell is date: DD/MM/YYYY or YYYY-MM-DD
    if (!date && (/^\d{1,2}\/\d{1,2}\/\d{2,4}$/.test(val) || /^\d{4}-\d{2}-\d{2}$/.test(val))) {
      date = val;
      return;
    }

    // Check if cell is contact status
    const u = val.toUpperCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
    if (!contactStatus && (u.includes('AGUARD') || u.includes('FEITO') || u === 'SIM' || u === 'NAO' || u.includes('PEND'))) {
      contactStatus = val;
      return;
    }

    // Check if cell is phone: (XX) XXXXX-XXXX or 10-11 digits
    const digitsOnly = val.replace(/\D/g, '');
    if (!phone && (digitsOnly.length === 10 || digitsOnly.length === 11) && (/^\(?\d{2}\)?\s*9?\d{4}-?\d{4}$/.test(val) || digitsOnly.length >= 10)) {
      phone = val;
      return;
    }

    // Check if cell is EVO ID: 3 to 7 digits
    if (!evoId && /^\d{3,7}$/.test(val)) {
      evoId = val;
      return;
    }

    // Check if cell is Plan
    if (!plan && (u.includes('SEMESTRAL') || u.includes('MENSAL') || u.includes('ASSINATURA') || u.includes('ANUAL') || u.includes('TRIMESTRAL') || u.includes('GYMPASS') || u.includes('TOTALPASS'))) {
      plan = val;
      return;
    }

    unassigned.push({ idx, val });
  });

  // Name is first unassigned cell with 2+ words, or first cell
  if (!name) {
    const nameCandidate = unassigned.find(u => u.val.includes(' ') && !/\d/.test(u.val)) || unassigned[0];
    if (nameCandidate) {
      name = nameCandidate.val;
      const remIdx = unassigned.indexOf(nameCandidate);
      if (remIdx !== -1) unassigned.splice(remIdx, 1);
    }
  }

  // Instructor is next unassigned cell without digits
  if (!instructor) {
    const instCandidate = unassigned.find(u => !/\d/.test(u.val) && u.val.length < 35);
    if (instCandidate) {
      instructor = instCandidate.val;
    }
  }

  // Auto-generate placeholder email ONLY if NO email column exists in the spreadsheet
  let _isGeneratedEmail = false;
  const hasEmailColumn = columnMap && columnMap.email !== -1;
  if (!email && !hasEmailColumn && (phone || evoId)) {
    const cleanPhone = (phone || '').replace(/\D/g, '');
    const cleanId = (evoId || '').replace(/\D/g, '');
    email = `aluno.${cleanPhone || cleanId}@gardengold.com.br`;
    _isGeneratedEmail = true;
  }

  return { name, email, phone, evoId, instructor, date, contactStatus, plan, unit, _isGeneratedEmail };
}

function mapHeaders(headers) {
  const map = {
    name: -1,
    email: -1,
    phone: -1,
    evoId: -1,
    instructor: -1,
    date: -1,
    contactStatus: -1,
    unit: -1,
    plan: -1,
  };

  headers.forEach((h, idx) => {
    const norm = (h || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');

    if (map.name === -1 && (norm.includes('aluno') || norm.includes('nome') || norm === 'cliente')) {
      map.name = idx;
    } else if (map.email === -1 && (norm.includes('email') || norm.includes('e-mail') || norm.includes('correio'))) {
      map.email = idx;
    } else if (map.phone === -1 && (norm.includes('telefone') || norm.includes('celular') || norm.includes('whats') || norm.includes('fone'))) {
      map.phone = idx;
    } else if (map.evoId === -1 && (norm === 'id' || norm.includes('matricula') || norm.includes('evo'))) {
      map.evoId = idx;
    } else if (map.instructor === -1 && (norm.includes('instrutor') || norm.includes('professor') || norm.includes('personal'))) {
      map.instructor = idx;
    } else if (map.date === -1 && (norm.includes('data') || norm.includes('inicio') || norm.includes('onboarding'))) {
      map.date = idx;
    } else if (map.contactStatus === -1 && (norm.includes('contato') || norm.includes('situacao') || norm.includes('status'))) {
      map.contactStatus = idx;
    } else if (map.unit === -1 && (norm.includes('unidade') || norm.includes('filial') || norm.includes('academia'))) {
      map.unit = idx;
    } else if (map.plan === -1 && (norm.includes('plano') || norm.includes('contrato'))) {
      map.plan = idx;
    }
  });

  return map;
}

function getColVal(row, colIndex) {
  if (colIndex === -1 || colIndex === undefined || !row[colIndex]) return '';
  return String(row[colIndex]).trim();
}

function parseDate(dateStr) {
  if (!dateStr) return null;
  // Handle DD/MM/YYYY
  const brMatch = dateStr.match(/^(\d{1,2})\/(\d{1,2})\/(\d{2,4})$/);
  if (brMatch) {
    const [, d, m, y] = brMatch;
    const fullYear = y.length === 2 ? `20${y}` : y;
    return `${fullYear}-${m.padStart(2, '0')}-${d.padStart(2, '0')}`;
  }
  // Try direct date string
  const d = new Date(dateStr);
  return isNaN(d.getTime()) ? null : d.toISOString().split('T')[0];
}
