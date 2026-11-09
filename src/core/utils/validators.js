/**
 * Contact Information Validation Utilities
 * Hardens public survey submission against fake names, gibberish characters, and invalid emails.
 */

export function validateFullName(name) {
  if (!name || typeof name !== 'string') {
    return { valid: false, error: 'Por favor, informe seu Nome Completo.' };
  }

  const trimmed = name.trim();

  // Must have at least 5 characters total (e.g. "Ana Sá")
  if (trimmed.length < 5) {
    return { valid: false, error: 'O nome informado é muito curto. Por favor, informe seu nome e sobrenome.' };
  }

  // Must contain only letters (including latin accents), spaces, hyphens, and apostrophes
  const lettersRegex = /^[A-Za-zÀ-ÖØ-öø-ÿ\s'-]+$/u;
  if (!lettersRegex.test(trimmed)) {
    return { valid: false, error: 'O nome deve conter apenas letras (sem números, pontos ou símbolos).' };
  }

  // Must contain at least two words (first name and surname)
  const words = trimmed.split(/\s+/).filter(Boolean);
  if (words.length < 2) {
    return { valid: false, error: 'Por favor, informe seu Nome e Sobrenome (mínimo duas palavras).' };
  }

  // Each word must have at least 2 letters (rejects "a b" or single characters)
  if (words.some(w => w.length < 2)) {
    return { valid: false, error: 'Cada parte do seu nome deve ter pelo menos 2 letras.' };
  }

  // Check for repeated identical words (e.g. "teste teste", "aaa aaa")
  if (words.length === 2 && words[0].toLowerCase() === words[1].toLowerCase()) {
    return { valid: false, error: 'Por favor, informe um nome e sobrenome válidos.' };
  }

  // Check for placeholder/junk words
  const blockedTerms = ['teste', 'anonimo', 'anônimo', 'desconhecido', 'sem nome', 'nao sei', 'cliente', 'aluno', 'nenhum', 'asdf'];
  const lower = trimmed.toLowerCase();
  for (const term of blockedTerms) {
    if (lower === term || lower.startsWith(term + ' ') || lower.endsWith(' ' + term)) {
      return { valid: false, error: 'Por favor, informe seu nome real para registro.' };
    }
  }

  return { valid: true };
}

export function validateEmail(email) {
  if (!email || typeof email !== 'string') {
    return { valid: false, error: 'Por favor, informe seu E-mail.' };
  }

  const trimmed = email.trim();

  // Basic RFC-compliant email structure with proper domain & TLD
  const emailPattern = /^[a-zA-Z0-9](?:[a-zA-Z0-9._%+-]*[a-zA-Z0-9])?@[a-zA-Z0-9](?:[a-zA-Z0-9.-]*[a-zA-Z0-9])?(?:\.[a-zA-Z0-9](?:[a-zA-Z0-9-]*[a-zA-Z0-9])?)*\.[a-zA-Z]{2,}$/;
  if (!emailPattern.test(trimmed)) {
    return { valid: false, error: 'Formato de e-mail inválido (ex: seuemail@gmail.com).' };
  }

  // Check for consecutive dots anywhere
  if (trimmed.includes('..')) {
    return { valid: false, error: 'O e-mail não pode conter pontos consecutivos (..).' };
  }

  const [userPart, domainPart] = trimmed.split('@');
  if (!userPart || !domainPart) {
    return { valid: false, error: 'Formato de e-mail inválido.' };
  }

  // Reject ".com" or common TLDs inside username (e.g. ".com.com.com@gahj.com")
  if (/\.com(?:\.|$)/i.test(userPart)) {
    return { valid: false, error: 'O nome de usuário do e-mail não pode conter extensões como .com.' };
  }

  // Domain checks
  const domainLower = domainPart.toLowerCase();
  
  // Known disposable / fake / gibberish domains
  const blockedDomains = [
    'gahj.com', 'fake.com', 'mailinator.com', '10minutemail.com', 'tempmail.com',
    'yopmail.com', 'guerrillamail.com', 'throwawaymail.com', 'dispostable.com',
    'trashmail.com', 'sharklasers.com', 'email.com.com'
  ];

  if (blockedDomains.includes(domainLower)) {
    return { valid: false, error: 'Por favor, informe um endereço de e-mail pessoal ou corporativo válido.' };
  }

  // Ensure domain has at least one dot and TLD of at least 2 chars
  const domainParts = domainLower.split('.');
  if (domainParts.length < 2 || domainParts.some(p => p.length === 0)) {
    return { valid: false, error: 'Domínio do e-mail inválido.' };
  }

  const tld = domainParts[domainParts.length - 1];
  if (tld.length < 2 || /^\d+$/.test(tld)) {
    return { valid: false, error: 'Extensão de domínio do e-mail inválida.' };
  }

  return { valid: true };
}

export function validateBrazilianPhone(phone) {
  if (!phone || typeof phone !== 'string') {
    return { valid: false, error: 'Por favor, informe seu WhatsApp / Telefone com DDD.' };
  }

  const digits = phone.replace(/\D/g, '');

  if (digits.length < 10 || digits.length > 11) {
    return { valid: false, error: 'Telefone / WhatsApp deve ter 10 ou 11 dígitos com DDD (ex: (38) 99999-9999).' };
  }

  // Check for repeated sequence of same digit (e.g. 11111111111, 00000000000)
  if (/^(\d)\1+$/.test(digits)) {
    return { valid: false, error: 'Número de telefone inválido (dígitos repetidos).' };
  }

  // Valid Brazilian DDDs
  const validDDDs = [
    11,12,13,14,15,16,17,18,19,
    21,22,24,27,28,
    31,32,33,34,35,37,38,
    41,42,43,44,45,46,47,48,49,
    51,53,54,55,
    61,62,63,64,65,66,67,68,69,
    71,73,74,75,77,79,
    81,82,83,84,85,86,87,88,89,
    91,92,93,94,95,96,97,98,99
  ];

  const ddd = parseInt(digits.slice(0, 2), 10);
  if (!validDDDs.includes(ddd)) {
    return { valid: false, error: `O DDD (${digits.slice(0, 2)}) não é um DDD válido no Brasil.` };
  }

  // If 11 digits (mobile / cell phone), third digit must be 9
  if (digits.length === 11 && digits[2] !== '9') {
    return { valid: false, error: 'Celular / WhatsApp deve iniciar com o dígito 9 após o DDD.' };
  }

  return { valid: true };
}
