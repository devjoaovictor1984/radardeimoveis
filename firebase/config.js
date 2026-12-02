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

// Cliente OAuth "Aplicativo da Web" do projeto (Google Cloud → Credenciais).
// Usado no login com ESCOLHA DE CONTA (launchWebAuthFlow). Precisa ter como
// URI de redirecionamento autorizado: https://<id-da-extensão>.chromiumapp.org/
// (hoje https://bclmnbflflgjhhhflcafdchjdmkdimmm.chromiumapp.org/).
// Vazio = usa só chrome.identity.getAuthToken (conta do perfil do Chrome).
export const GOOGLE_WEB_CLIENT_ID = '102843795989-nej03ejomjuvpu3417fkcpre46842fdu.apps.googleusercontent.com';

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
    appraisalComparables: 3, // comparáveis usados na prévia do Laudo de Avaliação (salvar PDF é Premium)
    photosPerProperty: 1,  // fotos enviadas por imóvel (capa); galeria completa é Premium
    warnAt:        18,    // avisa quando faltam 2 slots
    // Laudos completos (com marca d'água) para quem verificou o CPF.
    // Precisa bater com TRIAL_DEFAULT_LIMIT em firestore.rules.
    trialReports:  3,
  },
  premium: {
    maxProperties: Infinity,
    reportGroups:  Infinity,
    selectionItems: Infinity,
    appraisalComparables: Infinity,
    photosPerProperty: 5,
  },
};

// ── Backend (Cloud Functions via Firebase Hosting) ──────
// Liberação automática do Premium pelo webhook do Mercado Pago.
//
// LIGADO: pagou → premium, parou de pagar → free, sozinho.
// O admin continua podendo fixar Premium/Free à mão (planOverride),
// pelo painel da extensão ou por https://radar-de-imoveis.web.app/admin.
// Backend: Cloudflare Worker (worker/), que grava no Firestore com a conta
// de serviço — o Firebase continua no plano Spark. Ver worker/README.md.
// Com false, volta ao modo 100% manual (o admin grava 'plan' direto).
export const BACKEND_ENABLED = true;

// Endereço do Worker (precisa estar também em host_permissions do manifest).
export const FUNCTIONS_BASE = 'https://radar-imoveis-api.eu-joaovictorvieira.workers.dev';

export const ENDPOINTS = {
  claimPlan: `${FUNCTIONS_BASE}/api/claim-plan`,
  checkout:  `${FUNCTIONS_BASE}/api/checkout`,
  adminPlan: `${FUNCTIONS_BASE}/api/admin-plan`,
};

// Página pública de verificação de laudos (Firebase Hosting, plano Spark).
// O número impresso no laudo abre aqui: VERIFY_BASE_URL + 'RI-XXXX-XXXX'.
export const VERIFY_BASE_URL = 'https://radar-de-imoveis.web.app/v/';

// Link estático do plano no Mercado Pago.
// Usado como fallback quando o backend não consegue gerar um checkout
// personalizado (aí a liberação depende do e-mail do pagador bater).
export const MERCADO_PAGO_FALLBACK_URL =
  'https://www.mercadopago.com.br/subscriptions/checkout?preapproval_plan_id=43f4ef735ea34f9bb52ca6ecbe5424ab';
