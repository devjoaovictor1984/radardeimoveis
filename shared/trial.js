/* ═══════════════════════════════════════════════════════════
   shared/trial.js — Free verificado (CPF) e laudos numerados
   Funções puras, sem chrome.* e sem rede, para testar no vitest.

   Regra de negócio:
   - Free sem CPF: só prévia (como sempre foi).
   - Free com CPF verificado: TRIAL_REPORTS laudos completos na vida
     da conta, com marca d'água. Um CPF vale para uma conta só.
   - Premium: ilimitado e sem marca d'água.
   A contagem vive no Firestore (users/{uid}.trialUsed) e é imposta
   pelas regras do Firestore: desinstalar a extensão não devolve nada.
   ═══════════════════════════════════════════════════════════ */

import { PLAN_LIMITS } from '../firebase/config.js';

export const TRIAL_REPORTS = PLAN_LIMITS.free.trialReports ?? 3;

// Prefixo fixo do hash. O CPF nunca é gravado em claro: guardamos
// SHA-256(prefixo + 11 dígitos) só para garantir "1 CPF = 1 conta".
export const CPF_HASH_PREFIX = 'radar-imoveis:cpf:v1:';

/** Mantém só os dígitos. */
export function cleanCpf(value) {
  return String(value ?? '').replace(/\D/g, '');
}

/** Dígitos verificadores oficiais + rejeita sequências repetidas (111.111.111-11). */
export function isValidCpf(value) {
  const cpf = cleanCpf(value);
  if (cpf.length !== 11 || /^(\d)\1{10}$/.test(cpf)) return false;
  const digits = cpf.split('').map(Number);
  for (const pos of [9, 10]) {
    let sum = 0;
    for (let i = 0; i < pos; i += 1) sum += digits[i] * (pos + 1 - i);
    const check = ((sum * 10) % 11) % 10;
    if (check !== digits[pos]) return false;
  }
  return true;
}

/** Máscara progressiva para o campo de digitação: 000.000.000-00 */
export function formatCpfInput(value) {
  const d = cleanCpf(value).slice(0, 11);
  if (d.length <= 3) return d;
  if (d.length <= 6) return `${d.slice(0, 3)}.${d.slice(3)}`;
  if (d.length <= 9) return `${d.slice(0, 3)}.${d.slice(3, 6)}.${d.slice(6)}`;
  return `${d.slice(0, 3)}.${d.slice(3, 6)}.${d.slice(6, 9)}-${d.slice(9)}`;
}

/** Exibição mascarada a partir dos 2 últimos dígitos guardados. */
export function maskedCpf(last2) {
  const tail = String(last2 || '').replace(/\D/g, '').slice(-2).padStart(2, '•');
  return `•••.•••.•••-${tail}`;
}

/** SHA-256 em hex (64 caracteres). Usa Web Crypto: existe no Chrome e no Node 18+. */
export async function sha256Hex(text) {
  const bytes = new TextEncoder().encode(text);
  const hash = await globalThis.crypto.subtle.digest('SHA-256', bytes);
  return [...new Uint8Array(hash)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

export async function cpfHash(value) {
  const cpf = cleanCpf(value);
  if (!isValidCpf(cpf)) throw new Error('CPF inválido');
  return sha256Hex(CPF_HASH_PREFIX + cpf);
}

// Sem 0/O/1/I/L: o número é digitado à mão na página de verificação.
const REPORT_ALPHABET = '23456789ABCDEFGHJKMNPQRSTUVWXYZ';
export const REPORT_ID_PATTERN = /^RI-[2-9A-HJKMNP-Z]{4}-[2-9A-HJKMNP-Z]{4}$/;

/** Número do laudo, ex.: RI-7K3P-9QXA (~39 bits aleatórios, não enumerável). */
export function newReportId(random = (n) => globalThis.crypto.getRandomValues(new Uint8Array(n))) {
  const bytes = random(8);
  let out = '';
  for (let i = 0; i < 8; i += 1) out += REPORT_ALPHABET[bytes[i] % REPORT_ALPHABET.length];
  return `RI-${out.slice(0, 4)}-${out.slice(4)}`;
}

/** Aceita "ri7k3p9qxa", "RI-7K3P-9QXA", com espaços etc. Retorna '' se não bater. */
export function normalizeReportId(value) {
  const raw = String(value || '').toUpperCase().replace(/[^0-9A-Z]/g, '');
  const body = raw.startsWith('RI') ? raw.slice(2) : raw;
  if (body.length !== 8) return '';
  const id = `RI-${body.slice(0, 4)}-${body.slice(4)}`;
  return REPORT_ID_PATTERN.test(id) ? id : '';
}

/**
 * Identidade do imóvel avaliando. Reemitir o laudo do MESMO imóvel
 * (trocar comparáveis, ajustar texto) não gasta outro crédito; trocar
 * o imóvel (endereço, área, tipo...) gasta.
 */
export function subjectFingerprint(subject = {}) {
  const norm = (v) => String(v ?? '').trim().toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/\s+/g, ' ');
  const text = [
    norm(subject.label),
    norm(subject.propertyType),
    norm(subject.neighborhood),
    norm(subject.city),
    norm(subject.condoName),
    Math.round(Number(subject.area) || 0),
    Number(subject.bedrooms) || 0,
  ].join('|');
  // FNV-1a 32 bits com duas sementes → 16 hex. Não é segurança, é identidade.
  const fnv = (seed) => {
    let h = seed >>> 0;
    for (let i = 0; i < text.length; i += 1) {
      h ^= text.charCodeAt(i);
      h = Math.imul(h, 0x01000193) >>> 0;
    }
    return h.toString(16).padStart(8, '0');
  };
  return fnv(0x811c9dc5) + fnv(0x2f6b1e3d);
}

/**
 * O laudo já emitido para este rascunho ainda vale para o imóvel atual?
 * (mesmo imóvel → reemitir não gasta crédito)
 */
export function issuedMatches(issued, subject) {
  return Boolean(issued?.reportId && issued.fingerprint && issued.fingerprint === subjectFingerprint(subject));
}

/**
 * Situação do usuário para emitir laudo.
 * @returns {{ status: 'premium'|'needs-login'|'needs-cpf'|'trial'|'exhausted', remaining: number, limit: number, used: number }}
 */
export function trialStatus({ uid, plan, cpfVerified, trialUsed, trialLimit } = {}) {
  const limit = Number.isFinite(Number(trialLimit)) && Number(trialLimit) >= 0 ? Number(trialLimit) : TRIAL_REPORTS;
  const used = Math.max(0, Number(trialUsed) || 0);
  const remaining = Math.max(0, limit - used);
  if (plan === 'premium') return { status: 'premium', remaining: Infinity, limit, used };
  if (!uid) return { status: 'needs-login', remaining: 0, limit, used };
  if (!cpfVerified) return { status: 'needs-cpf', remaining: limit, limit, used };
  return { status: remaining > 0 ? 'trial' : 'exhausted', remaining, limit, used };
}
