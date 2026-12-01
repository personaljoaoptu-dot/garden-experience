import { describe, it } from 'node:test';
import assert from 'node:assert';
import { parseSpreadsheetText } from '../src/campaigns/utils/spreadsheetParser.js';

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
});
