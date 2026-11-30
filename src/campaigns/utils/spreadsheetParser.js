/**
 * Smart Spreadsheet & Paste Parser
 * Parses pasted text (TSV from Google Sheets / Excel, or CSV)
 * Auto-detects columns and filters by status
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
  let headerIndex = 0;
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
      cell.includes('aluno') || 
      cell.includes('nome') || 
      cell.includes('email') || 
      cell.includes('telefone') || 
      cell.includes('contato') ||
      cell.includes('plano')
    );
    if (hasHeaderClues) {
      headerIndex = i;
      break;
    }
  }

  const rawHeaders = parsedGrid[headerIndex] || [];
  const columnMap = mapHeaders(rawHeaders);

  const dataRows = parsedGrid.slice(headerIndex + 1);
  const validRows = [];
  const filteredOut = [];
  const invalidRows = [];

  const defaultUnit = options.defaultUnit || detectedBannerUnit || '';
  const filterOnlyDone = options.filterOnlyDone !== false; // default true: only "FEITO"

  dataRows.forEach((row, idx) => {
    // Skip empty rows
    if (row.every(c => !c)) return;

    const rowObj = {
      _rowIndex: idx + 1,
      student_name: getColVal(row, columnMap.name),
      student_email: getColVal(row, columnMap.email),
      student_phone: getColVal(row, columnMap.phone),
      external_evo_id: getColVal(row, columnMap.evoId),
      instructor_name: getColVal(row, columnMap.instructor),
      onboarding_date: parseDate(getColVal(row, columnMap.date)),
      status_contact: getColVal(row, columnMap.contactStatus),
      unit_name: getColVal(row, columnMap.unit) || defaultUnit,
      plan_name: getColVal(row, columnMap.plan),
    };

    // Check if contact status is "FEITO" (if filter is active and contact status exists)
    if (filterOnlyDone && rowObj.status_contact) {
      const normStatus = rowObj.status_contact.toUpperCase();
      if (!normStatus.includes('FEITO') && !normStatus.includes('SIM') && !normStatus.includes('OK')) {
        filteredOut.push({ row: rowObj, reason: `Status '${rowObj.status_contact}' (aguardando conclusão)` });
        return;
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
  const brMatch = dateStr.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
  if (brMatch) {
    const [, d, m, y] = brMatch;
    return `${y}-${m.padStart(2, '0')}-${d.padStart(2, '0')}`;
  }
  // Try direct date string
  const d = new Date(dateStr);
  return isNaN(d.getTime()) ? null : d.toISOString().split('T')[0];
}
