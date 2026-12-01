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

  const usedGeneratedEmails = new Set();

  dataRows.forEach((row, idx) => {
    // Skip empty rows
    if (row.every(c => !c)) return;

    // Smart row parser classifies values either by header positions or by cell content heuristics
    const parsedRow = parseRowSmart(row, columnMap, options, usedGeneratedEmails);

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
      const isNegated = /\b(NAO|SEM|PENDENTE|AGUARD)\b/.test(normStatus) || normStatus.includes('NAO ') || normStatus.includes('AGUARD');
      const isDone = !isNegated && (normStatus.includes('FEITO') || normStatus === 'SIM' || normStatus === 'OK' || normStatus.includes('CONCLU') || normStatus.includes('REALIZADO'));

      if (filterMode === 'pending') {
        // Only accept students where contact was NOT completed yet (AGUARDANDO, NÃO FEITO, PENDENTE, etc.)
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

    // Validation (relaxed name validation for admin spreadsheet imports so middle initials / Jr. / accents never drop real students)
    const nameValid = validateSpreadsheetStudentName(rowObj.student_name);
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

function validateSpreadsheetStudentName(name) {
  if (!name || typeof name !== 'string') {
    return { valid: false, error: 'Nome ausente.' };
  }
  const trimmed = name.trim();
  if (trimmed.length < 2 || !/[A-Za-zÀ-ÖØ-öø-ÿ]{2,}/u.test(trimmed)) {
    return { valid: false, error: 'Nome muito curto ou sem letras.' };
  }
  const norm = trimmed.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
  const exactBlocked = ['aluno', 'nome', 'cliente', 'teste', 'anonimo', 'sem nome', 'desconhecido', 'total', 'tabela_1', 'tabela 1'];
  if (exactBlocked.includes(norm) || norm.startsWith('boas vindas')) {
    return { valid: false, error: 'Linha de cabeçalho ou texto genérico.' };
  }
  return { valid: true };
}

function makeNameSlug(name) {
  return String(name || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '.')
    .replace(/^\.+|\.+$/g, '')
    .slice(0, 32);
}

function parseRowSmart(row, columnMap = null, options = {}, usedGeneratedEmails = new Set()) {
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
    if (!contactStatus && (u.includes('AGUARD') || u.includes('FEITO') || u === 'SIM' || u === 'NAO' || u.includes('NAO REALIZ') || u.includes('PEND'))) {
      contactStatus = val;
      return;
    }

    // Check if cell is phone: (XX) XXXXX-XXXX, +55..., or 8-13 digits
    const digitsOnly = val.replace(/\D/g, '');
    const looksLikePhoneChars = /^[\d\s()+-]+$/.test(val);
    if (!phone && looksLikePhoneChars && ((digitsOnly.length >= 10 && digitsOnly.length <= 13) || (digitsOnly.length >= 8 && digitsOnly.length <= 9 && /[-()\s]/.test(val)))) {
      phone = val;
      return;
    }

    // Check if cell is EVO ID: 1 to 7 pure digits
    if (!evoId && /^\d{1,7}$/.test(val)) {
      evoId = val;
      return;
    }

    // Check if cell is Plan
    if (!plan && (u.includes('SEMESTRAL') || u.includes('MENSAL') || u.includes('ASSINATURA') || u.includes('ANUAL') || u.includes('TRIMESTRAL') || u.includes('GYMPASS') || u.includes('TOTALPASS') || u.includes('WELLHUB') || u.includes('DIARIA') || u.includes('EXPERIMENTAL'))) {
      plan = val;
      return;
    }

    unassigned.push({ idx, val });
  });

  // Name is first unassigned cell with 2+ words, or first cell
  if (!name) {
    const nameCandidate = unassigned.find(u => u.val.includes(' ') && !/^\d+$/.test(u.val)) || unassigned[0];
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

  // Auto-generate placeholder email when no email column exists OR allowPhoneFallback is enabled
  let _isGeneratedEmail = false;
  const hasEmailColumn = columnMap && columnMap.email !== -1;
  const canGenerateFallback = Boolean(options.allowPhoneFallback) || !hasEmailColumn;
  if (!email && canGenerateFallback && (phone || evoId || name)) {
    const cleanPhone = (phone || '').replace(/\D/g, '');
    const cleanId = (evoId || '').replace(/\D/g, '');
    const slug = makeNameSlug(name);
    let candidate = `aluno.${cleanPhone || cleanId || slug}@gardengold.com.br`;

    // Prevent family members sharing the same phone in a single paste from colliding as duplicates
    if (usedGeneratedEmails.has(candidate)) {
      const disambiguator = cleanId || slug || String(usedGeneratedEmails.size + 1);
      candidate = `aluno.${cleanPhone || 'id'}.${disambiguator}@gardengold.com.br`;
    }
    usedGeneratedEmails.add(candidate);
    email = candidate;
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
    const [, dStr, mStr, yStr] = brMatch;
    const day = Number(dStr);
    const month = Number(mStr);
    const year = Number(yStr.length === 2 ? `20${yStr}` : yStr);
    if (month < 1 || month > 12 || day < 1 || day > 31) return null;
    const check = new Date(year, month - 1, day);
    if (check.getFullYear() !== year || check.getMonth() !== month - 1 || check.getDate() !== day) {
      return null;
    }
    return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
  }
  // Handle ISO YYYY-MM-DD
  const isoMatch = dateStr.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (isoMatch) {
    const [, yStr, mStr, dStr] = isoMatch;
    const year = Number(yStr);
    const month = Number(mStr);
    const day = Number(dStr);
    const check = new Date(year, month - 1, day);
    if (check.getFullYear() !== year || check.getMonth() !== month - 1 || check.getDate() !== day) {
      return null;
    }
    return dateStr;
  }
  // Try direct date string
  const d = new Date(dateStr);
  return isNaN(d.getTime()) ? null : d.toISOString().split('T')[0];
}
