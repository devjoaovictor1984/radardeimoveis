/**
 * ════════════════════════════════════════════════════════
 *  Configuração do Firebase — Radar de Imóveis
 * ════════════════════════════════════════════════════════
 *
 *  SETUP (faça uma vez):
 *  1. Acesse https://console.firebase.google.com/
 *  2. Crie um projeto (ex: "radar-imoveis")
 *  3. Em Authentication > Sign-in method: ative "Google"
 *  4. Em Project Settings > General > Your apps: adicione um app Web
 *  5. Copie apiKey e projectId abaixo
 *
 *  Para o oauth2.client_id no manifest.json:
 *  1. Vá em Project Settings > Integrations > Google Identity Platform
 *     (ou Google Cloud Console > APIs & Services > Credentials)
 *  2. Copie o "Web client ID" — formato: NÚMERO-xxx.apps.googleusercontent.com
 *  3. Em Authorized JavaScript origins: adicione chrome-extension://SEU_EXTENSION_ID
 *
 *  Regras Firestore (cole no console do Firebase):
 *  ─────────────────────────────────────────────
 *  rules_version = '2';
 *  service cloud.firestore {
 *    match /databases/{database}/documents {
 *      match /users/{userId} {
 *        allow read, write: if request.auth != null
 *                           && request.auth.uid == userId;
 *      }
 *    }
 *  }
 */

export const FIREBASE_CONFIG = {
  apiKey:    'AIzaSyBVvRDw7t8GMMaUU4zY-SThxMG_MnT8eq8',
  projectId: 'radar-de-imoveis',
};

// ── Limites por plano ───────────────────────────────────
export const PLAN_LIMITS = {
  free: {
    maxProperties: 20,
    reportGroups:  1,     // grupos visíveis no relatório (restante fica bloqueado)
    selectionItems: 3,    // imóveis na prévia da Seleção para Cliente (salvar PDF é Premium)
    warnAt:        18,    // avisa quando faltam 2 slots
  },
  premium: {
    maxProperties: Infinity,
    reportGroups:  Infinity,
    selectionItems: Infinity,
  },
};

// ── Backend (Cloud Functions via Firebase Hosting) ──────
// Liberação automática do Premium pelo webhook do Mercado Pago.
//
// DESLIGADO por enquanto: a liberação é manual pelo painel admin
// (extensão ou https://radar-de-imoveis.web.app/admin no celular).
// Para ligar: fazer o deploy das functions + rewrites do Hosting
// (ver functions/README.md) e trocar esta flag para true.
export const BACKEND_ENABLED = false;

// URLs estáveis: o Hosting faz rewrite para as functions em
// southamerica-east1, então o ID gerado da function não vaza pra cá.
export const FUNCTIONS_BASE = 'https://radar-de-imoveis.web.app';

export const ENDPOINTS = {
  claimPlan: `${FUNCTIONS_BASE}/api/claim-plan`,
  checkout:  `${FUNCTIONS_BASE}/api/checkout`,
};

// Link estático do plano no Mercado Pago.
// Usado como fallback quando o backend não consegue gerar um checkout
// personalizado (aí a liberação depende do e-mail do pagador bater).
export const MERCADO_PAGO_FALLBACK_URL =
  'https://www.mercadopago.com.br/subscriptions/checkout?preapproval_plan_id=43f4ef735ea34f9bb52ca6ecbe5424ab';
