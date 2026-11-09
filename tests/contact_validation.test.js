import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { validateFullName, validateEmail, validateBrazilianPhone } from '../src/core/utils/validators.js';

describe('Contact Anti-Junk & Anti-Fake Validation Suite', () => {

  describe('Full Name Validation', () => {
    it('rejects empty, null, or undefined', () => {
      assert.strictEqual(validateFullName('').valid, false);
      assert.strictEqual(validateFullName(null).valid, false);
      assert.strictEqual(validateFullName(undefined).valid, false);
    });

    it('rejects symbols, dots, and numbers like ".." or "123"', () => {
      assert.strictEqual(validateFullName('..').valid, false);
      assert.strictEqual(validateFullName('...').valid, false);
      assert.strictEqual(validateFullName('João 123').valid, false);
      assert.strictEqual(validateFullName('Maria!!').valid, false);
    });

    it('rejects single names without surname (must be at least 2 words)', () => {
      assert.strictEqual(validateFullName('Pedro').valid, false);
      assert.strictEqual(validateFullName('João').valid, false);
      assert.strictEqual(validateFullName('Silva').valid, false);
    });

    it('rejects single-letter words like "a b" or "j p"', () => {
      assert.strictEqual(validateFullName('a b').valid, false);
      assert.strictEqual(validateFullName('J Silva').valid, false);
    });

    it('rejects repeated identical words like "teste teste" or "aaa aaa"', () => {
      assert.strictEqual(validateFullName('teste teste').valid, false);
      assert.strictEqual(validateFullName('aaa aaa').valid, false);
    });

    it('rejects placeholder names like "anonimo", "sem nome", "desconhecido"', () => {
      assert.strictEqual(validateFullName('Aluno Anonimo').valid, false);
      assert.strictEqual(validateFullName('Sem Nome').valid, false);
    });

    it('accepts legitimate full names with Portuguese accents, hyphens, and apostrophes', () => {
      assert.strictEqual(validateFullName('João Pedro').valid, true);
      assert.strictEqual(validateFullName('Maria de Souza').valid, true);
      assert.strictEqual(validateFullName('Emanuel Costa Lima').valid, true);
      assert.strictEqual(validateFullName('Érica Álvares').valid, true);
      assert.strictEqual(validateFullName('Ana-Paula O\'Connor').valid, true);
    });
  });

  describe('Email Validation', () => {
    it('rejects empty or non-string', () => {
      assert.strictEqual(validateEmail('').valid, false);
      assert.strictEqual(validateEmail(null).valid, false);
    });

    it('rejects the exact fake email from user report: ".com.com.com@gahj.com"', () => {
      assert.strictEqual(validateEmail('.com.com.com@gahj.com').valid, false);
    });

    it('rejects consecutive dots or dots at the start/end', () => {
      assert.strictEqual(validateEmail('joao..silva@gmail.com').valid, false);
      assert.strictEqual(validateEmail('.joao@gmail.com').valid, false);
    });

    it('rejects .com inside username before @', () => {
      assert.strictEqual(validateEmail('user.com@gmail.com').valid, false);
    });

    it('rejects blocked disposable and fake domains', () => {
      assert.strictEqual(validateEmail('aluno@gahj.com').valid, false);
      assert.strictEqual(validateEmail('aluno@mailinator.com').valid, false);
      assert.strictEqual(validateEmail('aluno@10minutemail.com').valid, false);
      assert.strictEqual(validateEmail('aluno@tempmail.com').valid, false);
    });

    it('rejects domains without TLD or invalid format', () => {
      assert.strictEqual(validateEmail('aluno@gmail').valid, false);
      assert.strictEqual(validateEmail('aluno@.com').valid, false);
    });

    it('accepts legitimate email addresses', () => {
      assert.strictEqual(validateEmail('emanueledfisica@hotmail.com').valid, true);
      assert.strictEqual(validateEmail('joao.pedro@gmail.com').valid, true);
      assert.strictEqual(validateEmail('contato@gardengold.com.br').valid, true);
      assert.strictEqual(validateEmail('maria-souza_12@outlook.com').valid, true);
    });
  });

  describe('Brazilian Phone Validation', () => {
    it('rejects empty or less than 10 digits', () => {
      assert.strictEqual(validateBrazilianPhone('').valid, false);
      assert.strictEqual(validateBrazilianPhone('123456789').valid, false);
    });

    it('rejects repeated sequence of same digit', () => {
      assert.strictEqual(validateBrazilianPhone('11111111111').valid, false);
      assert.strictEqual(validateBrazilianPhone('00000000000').valid, false);
      assert.strictEqual(validateBrazilianPhone('99999999999').valid, false);
    });

    it('rejects invalid Brazilian DDDs', () => {
      assert.strictEqual(validateBrazilianPhone('00999999999').valid, false);
      assert.strictEqual(validateBrazilianPhone('01999999999').valid, false);
      assert.strictEqual(validateBrazilianPhone('20999999999').valid, false);
      assert.strictEqual(validateBrazilianPhone('52999999999').valid, false);
    });

    it('for 11 digits (mobile), requires 9 as the first digit after DDD', () => {
      assert.strictEqual(validateBrazilianPhone('38367198931').valid, false); // Starts with 3 after DDD
      assert.strictEqual(validateBrazilianPhone('38999480924').valid, true);  // Starts with 9 after DDD
    });

    it('accepts legitimate 10-digit landlines and 11-digit mobile numbers', () => {
      assert.strictEqual(validateBrazilianPhone('(38) 99948-0924').valid, true);
      assert.strictEqual(validateBrazilianPhone('(11) 98765-4321').valid, true);
      assert.strictEqual(validateBrazilianPhone('(38) 3671-9893').valid, true); // 10 digits landline
    });
  });

});
