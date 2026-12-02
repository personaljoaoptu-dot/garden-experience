import { describe, it } from 'node:test';
import assert from 'node:assert';
import { parseSpreadsheetText } from '../src/campaigns/utils/spreadsheetParser.js';
import { matchesCampaignUnit, buildCampaignUnitOptions, computeQueueStats, sortQueueItemsByDate, selectBatchForDispatch } from '../src/campaigns/utils/campaignUnitFilter.js';

describe('Campaigns & Spreadsheet Parser Suite', () => {
  it('1. Parses Google Sheets TSV format with headers from user screenshot', () => {
    // Exact structure matching user's spreadsheet: ALUNO, ID, PLANO, INSTRUTOR, DATA, TELEFONE, CONTATO, EMAIL
    const rawTsv = [
      'ALUNO\tID\tPLANO\tINSTRUTOR\tDATA\tTELEFONE\tCONTATO\tEMAIL',
      'CARLOS HENRIQUE DA SILVA\t7189\tASSINATURA\tCLECIA\t04/11/2026\t(38)998892366\tFEITO\tcarlos.silva@gmail.com',
      'JOÃO LUCAS OLIVEIRA ALMEIDA\t11295\tTRIMESTRAL\tCLECIA\t04/11/2026\t38999050097\tFEITO\tjoao.lucas@hotmail.com',
      'ADILIA DOS REIS CALCADO\t7652\tANUAL PROMOCIONAL\tCLECIA\t10/11/2026\t(38)999639825\tAGUARDA...\tadilia@gmail.com'
    ].join('\n');

    const result = parseSpreadsheetText(rawTsv, { filterOnlyDone: true, defaultUnit: 'Bandeirantes' });

    assert.strictEqual(result.totalFound, 3);
    assert.strictEqual(result.validRows.length, 2);
    assert.strictEqual(result.filteredOut.length, 1);
    assert.strictEqual(result.invalidRows.length, 0);

    const first = result.validRows[0];
    assert.strictEqual(first.student_name, 'CARLOS HENRIQUE DA SILVA');
    assert.strictEqual(first.external_evo_id, '7189');
    assert.strictEqual(first.instructor_name, 'CLECIA');
    assert.strictEqual(first.onboarding_date, '2026-11-04');
    assert.strictEqual(first.student_phone, '(38)998892366');
    assert.strictEqual(first.student_email, 'carlos.silva@gmail.com');
    assert.strictEqual(first.unit_name, 'Bandeirantes');
  });

  it('2. Correctly excludes rows with missing or fake email', () => {
    const rawTsv = [
      'ALUNO\tID\tPLANO\tINSTRUTOR\tDATA\tTELEFONE\tCONTATO\tEMAIL',
      'MARIA FERNANDA SOUZA\t1234\tMENSAL\tMATHEUS\t05/11/2026\t38999998888\tFEITO\t', // Missing email
      'PEDRO HENRIQUE VIANA\t15381\tASSINATURA\tMATHEUS\t09/11/2026\t38997532152\tFEITO\t.com.com.com@gahj.com', // Fake email
      'YASMIN MESQUITA DUARTE\t15343\tMENSAL\tMATHEUS\t04/11/2026\t64999959249\tFEITO\tyasmin.duarte@gmail.com' // Valid
    ].join('\n');

    const result = parseSpreadsheetText(rawTsv, { filterOnlyDone: true });

    assert.strictEqual(result.validRows.length, 1);
    assert.strictEqual(result.invalidRows.length, 2);
    assert.strictEqual(result.validRows[0].student_name, 'YASMIN MESQUITA DUARTE');
  });

  it('3. Can disable the "FEITO" filter to import all students when requested', () => {
    const rawTsv = [
      'ALUNO\tID\tPLANO\tINSTRUTOR\tDATA\tTELEFONE\tCONTATO\tEMAIL',
      'GUSTAVO RODRIGUES ALMEIDA\t15379\tASSINATURA\tCLECIA\t09/11/2026\t38984238806\tFEITO\tgustavo@gmail.com',
      'CAMILLA XAVIER GONÇALVES\t5841\tANUAL\tEDUARDO\t10/11/2026\t38991620236\tAGUARDA...\tcamilla@gmail.com'
    ].join('\n');

    const result = parseSpreadsheetText(rawTsv, { filterOnlyDone: false });

    assert.strictEqual(result.validRows.length, 2);
    assert.strictEqual(result.filteredOut.length, 0);
  });

  it('4. Ignores header banner lines (e.g. BOAS VINDAS BANDEIRANTES)', () => {
    const rawTsv = [
      'BOAS VINDAS BANDEIRANTES\t\t\t\t\t\t\t',
      'Tabela_1\t\t\t\t\t\t\t',
      'ALUNO\tID\tPLANO\tINSTRUTOR\tDATA\tTELEFONE\tCONTATO\tEMAIL',
      'WANDERLEI DOS REIS SOUSA\t15376\tMENSAL\tEDUARDO\t09/11/2026\t38999201848\tFEITO\twanderlei@gmail.com'
    ].join('\n');

    const result = parseSpreadsheetText(rawTsv, { filterOnlyDone: true });

    assert.strictEqual(result.validRows.length, 1);
    assert.strictEqual(result.validRows[0].student_name, 'WANDERLEI DOS REIS SOUSA');
    assert.strictEqual(result.validRows[0].instructor_name, 'EDUARDO');
  });

  it('5. Pulls students with pending contact (AGUARDANDO / NOT CONTACTED) by default', () => {
    const rawTsv = [
      'ALUNO\tID\tPLANO\tINSTRUTOR\tDATA\tTELEFONE\tCONTATO\tEMAIL',
      'CARLOS HENRIQUE DA SILVA\t7189\tASSINATURA\tCLECIA\t04/11/2026\t(38)998892366\tFEITO\tcarlos.silva@gmail.com',
      'JOÃO LUCAS OLIVEIRA ALMEIDA\t11295\tTRIMESTRAL\tCLECIA\t04/11/2026\t38999050097\tFEITO\tjoao.lucas@hotmail.com',
      'ADILIA DOS REIS CALCADO\t7652\tANUAL PROMOCIONAL\tCLECIA\t10/11/2026\t(38)999639825\tAGUARDA...\tadilia@gmail.com',
      'LEONARDO SILVA REIS\t15400\tSEMESTRAL\tMOISES\t17/11/2026\t38998808445\tAGUARDANDO\tleonardo@gmail.com'
    ].join('\n');

    // Default contactStatusFilter is 'pending' (contato não realizado)
    const result = parseSpreadsheetText(rawTsv, { contactStatusFilter: 'pending' });

    assert.strictEqual(result.totalFound, 4);
    assert.strictEqual(result.validRows.length, 2); // ADILIA and LEONARDO
    assert.strictEqual(result.filteredOut.length, 2); // CARLOS and JOÃO (FEITO)
    assert.strictEqual(result.validRows[0].student_name, 'ADILIA DOS REIS CALCADO');
    assert.strictEqual(result.validRows[1].student_name, 'LEONARDO SILVA REIS');
  });

  it('6. Parses rows directly copied without headers and with AGUARDANDO status from user screenshot', () => {
    const rawTsv = [
      'LEONARDO DA SILVA REIS\t15400\tSEMESTRAL\tMOISÉS\t17/11/2026\t38998808445\tAGUARDANDO',
      'RAYKE DA SILVA\t9700\tMENSAL\tMOISÉS\t17/11/2026\t(38)999706088\tAGUARDANDO',
      'RAFAELA VIEIRA SANTIAGO\t15400\tMENSAL PRESENTE RAYSSA\t18/11/2026\t38999050270\tAGUARDANDO',
      'JAQUELINE GONÇALVES COELHO\t15506\tASSINATURA\tMARIA GABRIELLA\t23/11/2026\t38998760981\tAGUARDANDO'
    ].join('\n');

    const result = parseSpreadsheetText(rawTsv, { contactStatusFilter: 'pending', defaultUnit: 'Cidade Nova' });

    assert.strictEqual(result.totalFound, 4);
    assert.strictEqual(result.validRows.length, 4);
    assert.strictEqual(result.filteredOut.length, 0);
    assert.strictEqual(result.invalidRows.length, 0);

    const first = result.validRows[0];
    assert.strictEqual(first.student_name, 'LEONARDO DA SILVA REIS');
    assert.strictEqual(first.external_evo_id, '15400');
    assert.strictEqual(first.plan_name, 'SEMESTRAL');
    assert.strictEqual(first.instructor_name, 'MOISÉS');
    assert.strictEqual(first.onboarding_date, '2026-11-17');
    assert.strictEqual(first.student_phone, '38998808445');
    assert.strictEqual(first.status_contact, 'AGUARDANDO');
    assert.strictEqual(first.unit_name, 'Cidade Nova');
    assert.ok(first.student_email.includes('@gardengold.com.br'));
  });

  it('7. Filters campaign queue items accurately by unit 1, 2, 3, 4 or all without cross-matching', () => {
    const units = [
      { id: 'u1', code: 'JOQUEI', name: 'Garden Gold Unidade 1 (Joquei)' },
      { id: 'u2', code: 'BANDEIRANTES', name: 'Garden Gold Unidade 2 (Bandeirantes)' },
      { id: 'u3', code: 'ALTO_CORREGO', name: 'Garden Gold Unidade 3 (Alto do Corrego)' },
      { id: 'u4', code: 'CIDADE_NOVA', name: 'Garden Gold Unidade 4 (Cidade Nova)' }
    ];

    const items = [
      { id: '1', student_name: 'Aluno U1', unit_name: 'Garden Gold Unidade 1 (Joquei)', status: 'responded' },
      { id: '2', student_name: 'Aluno U2', unit_name: 'Bandeirantes', status: 'pending' },
      { id: '3', student_name: 'Aluno U3 A', unit_name: 'Garden Gold Unidade 3 (Alto do Corrego)', status: 'pending' },
      { id: '4', student_name: 'Aluno U3 B', unit_name: 'Alto do Córrego', status: 'sent' },
      { id: '5', student_name: 'Aluno U4', unit_name: 'Garden Gold Unidade 4 (Cidade Nova)', status: 'pending' }
    ];

    assert.strictEqual(items.filter(it => matchesCampaignUnit(it, 'all', units)).length, 5);
    assert.strictEqual(items.filter(it => matchesCampaignUnit(it, 'Garden Gold Unidade 1 (Joquei)', units)).length, 1);
    assert.strictEqual(items.filter(it => matchesCampaignUnit(it, 'Garden Gold Unidade 2 (Bandeirantes)', units)).length, 1);
    assert.strictEqual(items.filter(it => matchesCampaignUnit(it, 'Garden Gold Unidade 3 (Alto do Corrego)', units)).length, 2);
    assert.strictEqual(items.filter(it => matchesCampaignUnit(it, 'Garden Gold Unidade 4 (Cidade Nova)', units)).length, 1);

    // Matching by unit code from global header selector works too
    assert.strictEqual(items.filter(it => matchesCampaignUnit(it, 'ALTO_CORREGO', units)).length, 2);

    const { totalCount, options } = buildCampaignUnitOptions(units, items);
    assert.strictEqual(totalCount, 5);
    assert.strictEqual(options.length, 4);
    assert.strictEqual(options[0].count, 1);
    assert.strictEqual(options[1].count, 1);
    assert.strictEqual(options[2].count, 2);
    assert.strictEqual(options[3].count, 1);
  });

  it('8. Computes accurate per-unit KPI stats for filtered queue items', () => {
    const today = new Date().toISOString();
    const u3Items = [
      { id: 'a', status: 'pending', sent_at: null },
      { id: 'b', status: 'sent', sent_at: today },
      { id: 'c', status: 'responded', sent_at: today }
    ];

    const stats = computeQueueStats(u3Items);
    assert.strictEqual(stats.total, 3);
    assert.strictEqual(stats.pending, 1);
    assert.strictEqual(stats.sent, 1);
    assert.strictEqual(stats.responded, 1);
    assert.strictEqual(stats.sentToday, 2);
    assert.strictEqual(stats.totalDelivered, 2);
  });

  it('9. Sorts queue items chronologically by onboarding_date with undated rows at the bottom', () => {
    const items = [
      { id: '1', student_name: 'Fernando', onboarding_date: '2026-11-23' },
      { id: '2', student_name: 'Sem Data', onboarding_date: null },
      { id: '3', student_name: 'Caroline', onboarding_date: '2026-11-16' },
      { id: '4', student_name: 'Maria', onboarding_date: '2026-11-17' },
      { id: '5', student_name: 'Gabriel', onboarding_date: '2026-11-17' },
      { id: '6', student_name: 'Anne', onboarding_date: '2026-11-24' }
    ];

    const asc = sortQueueItemsByDate(items, 'asc');
    assert.deepStrictEqual(asc.map(i => i.student_name), [
      'Caroline', // 16/11
      'Gabriel',  // 17/11 (alphabetical before Maria)
      'Maria',    // 17/11
      'Fernando', // 23/11
      'Anne',     // 24/11
      'Sem Data'  // null always at bottom
    ]);

    const desc = sortQueueItemsByDate(items, 'desc');
    assert.deepStrictEqual(desc.map(i => i.student_name), [
      'Anne',     // 24/11
      'Fernando', // 23/11
      'Gabriel',  // 17/11
      'Maria',    // 17/11
      'Caroline', // 16/11
      'Sem Data'  // null always at bottom
    ]);
  });

  it('10. Handles NAO FEITO status, middle initials, Jr., shared family phone, and invalid calendar dates without dropping rows', () => {
    const rawTsv = [
      'MARIA E SILVA\t1001\tMENSAL\tMOISES\t31/11/2026\t38999990001\tNÃO FEITO',
      'CARLOS JR.\t1002\tANUAL\tCLECIA\t15/11/2026\t38999990001\tNÃO REALIZADO',
      'ANA CLARA (KIDS)\t1003\tASSINATURA\tRAYSSA\t16/11/2026\t5538999990002\tAGUARDANDO',
      'JA ATENDIDO SILVA\t1004\tMENSAL\tRAYSSA\t16/11/2026\t38999990003\tFEITO'
    ].join('\n');

    const result = parseSpreadsheetText(rawTsv, { contactStatusFilter: 'pending', allowPhoneFallback: true });

    assert.strictEqual(result.validRows.length, 3);
    assert.strictEqual(result.filteredOut.length, 1);
    assert.strictEqual(result.invalidRows.length, 0);

    // Invalid date 31/11/2026 becomes null instead of crashing Postgres
    assert.strictEqual(result.validRows[0].onboarding_date, null);
    assert.strictEqual(result.validRows[1].onboarding_date, '2026-11-15');

    // Siblings sharing phone 38999990001 get distinct generated emails so both import
    assert.notStrictEqual(result.validRows[0].student_email, result.validRows[1].student_email);
  });

  it('11. selectBatchForDispatch strictly selects oldest onboarding dates first in balanced, single-unit, and general modes', () => {
    const units = [
      { id: 'u1', code: 'JOQUEI', name: 'Garden Gold Unidade 1 (Joquei)' },
      { id: 'u2', code: 'BANDEIRANTES', name: 'Garden Gold Unidade 2 (Bandeirantes)' },
      { id: 'u3', code: 'ALTO_CORREGO', name: 'Garden Gold Unidade 3 (Alto do Corrego)' }
    ];

    // Intentionally scrambled input order (as if returned from Postgres heap)
    const pendingItems = [
      { id: 'b-late', student_name: 'Bandeirantes 26/11', unit_name: 'Garden Gold Unidade 2 (Bandeirantes)', onboarding_date: '2026-11-26', status: 'pending' },
      { id: 'b-mid', student_name: 'Bandeirantes 18/11', unit_name: 'Garden Gold Unidade 2 (Bandeirantes)', onboarding_date: '2026-11-18', status: 'pending' },
      { id: 'b-old', student_name: 'Bandeirantes 12/11', unit_name: 'Garden Gold Unidade 2 (Bandeirantes)', onboarding_date: '2026-11-12', status: 'pending' },
      { id: 'b-null', student_name: 'Bandeirantes Sem Data', unit_name: 'Garden Gold Unidade 2 (Bandeirantes)', onboarding_date: null, status: 'pending' },
      { id: 'j-late', student_name: 'Joquei 27/11', unit_name: 'Garden Gold Unidade 1 (Joquei)', onboarding_date: '2026-11-27', status: 'pending' },
      { id: 'j-old', student_name: 'Joquei 16/11', unit_name: 'Garden Gold Unidade 1 (Joquei)', onboarding_date: '2026-11-16', status: 'pending' },
      { id: 'c-old', student_name: 'Corrego 12/11', unit_name: 'Garden Gold Unidade 3 (Alto do Corrego)', onboarding_date: '2026-11-12', status: 'pending' },
      { id: 'c-late', student_name: 'Corrego 25/11', unit_name: 'Garden Gold Unidade 3 (Alto do Corrego)', onboarding_date: '2026-11-25', status: 'pending' },
      { id: 'already-sent', student_name: 'Ja Enviado 01/11', unit_name: 'Garden Gold Unidade 1 (Joquei)', onboarding_date: '2026-11-01', status: 'sent' }
    ];

    // 1. Balanced mode (1 per unit): must pick 12/11 from Bandeirantes, 16/11 from Joquei, 12/11 from Corrego — NEVER 26/11 or 27/11
    const balanced = selectBatchForDispatch(pendingItems, { balancedByUnit: true, perUnitCount: 1, unitsList: units });
    assert.deepStrictEqual(balanced.map(i => i.id), ['b-old', 'c-old', 'j-old']);

    // 2. Single unit mode with accent ("Alto do Córrego"): must pick 12/11 first
    const onlyCorrego = selectBatchForDispatch(pendingItems, { balancedByUnit: false, unitFilter: 'Alto do Córrego', batchSize: 1, unitsList: units });
    assert.deepStrictEqual(onlyCorrego.map(i => i.id), ['c-old']);

    // 3. General mode (batchSize 3): must pick the 3 oldest pending dates across all units
    const general = selectBatchForDispatch(pendingItems, { balancedByUnit: false, unitFilter: null, batchSize: 3, unitsList: units });
    assert.deepStrictEqual(general.map(i => i.id), ['b-old', 'c-old', 'j-old']);
  });
});
