/**
 * Firebase REST API — sem SDK.
 * Usa chrome.identity para Google Auth + Firestore REST para plano do usuário.
 */
import { FIREBASE_CONFIG, ENDPOINTS, MERCADO_PAGO_FALLBACK_URL, BACKEND_ENABLED, GOOGLE_WEB_CLIENT_ID } from './config.js';

const { apiKey, projectId } = FIREBASE_CONFIG;
const IDENTITY = `https://identitytoolkit.googleapis.com/v1/accounts`;
const DOCS_ROOT = `projects/${projectId}/databases/(default)/documents`;
const FIRESTORE = `https://firestore.googleapis.com/v1/${DOCS_ROOT}`;

// ── Auth ──────────────────────────────────────────────────────

/**
 * Inicia login com Google via chrome.identity + Firebase Identity Toolkit.
 * Retorna { idToken, localId (uid), email, displayName }.
 */
export async function signInWithGoogle() {
  const googleToken = await _getGoogleTokenForLogin();

  const res = await fetch(`${IDENTITY}:signInWithIdp?key=${apiKey}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      postBody: `access_token=${googleToken}&providerId=google.com`,
      requestUri: `https://${projectId}.firebaseapp.com/__/auth/handler`,
      returnIdpCredential: true,
      returnSecureToken: true,
    }),
  });

  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(err.error?.message || 'Falha no login com Google');
  }
  return res.json();
}

/**
 * Desloga: limpa todos os tokens cacheados do chrome.identity.
 * Usa clearAllCachedAuthTokens para evitar estado inconsistente.
 */
export async function signOut() {
  // Tenta revogar o token atual antes de limpar
  await new Promise((resolve) => {
    chrome.identity.getAuthToken({ interactive: false }, (token) => {
      if (token) {
        fetch(`https://accounts.google.com/o/oauth2/revoke?token=${token}`).catch(() => {});
      }
      resolve();
    });
  });

  // Limpa TODOS os tokens cacheados (mais confiável que removeCachedAuthToken)
  await new Promise((resolve) => {
    chrome.identity.clearAllCachedAuthTokens(resolve);
  });
}

/**
 * Token do Google para o login. Primeiro tenta a tela "Escolha uma conta"
 * (o usuário pode entrar com qualquer conta Google, não só a do perfil do
 * Chrome). Se ela falhar por configuração, cai no getAuthToken antigo.
 * Cancelar a tela NÃO cai no fallback: cancela o login.
 */
async function _getGoogleTokenForLogin() {
  if (!GOOGLE_WEB_CLIENT_ID || !chrome.identity?.launchWebAuthFlow) return _getGoogleToken();
  try {
    return await _getGoogleTokenWithChooser();
  } catch (err) {
    if (err?.cancelled) throw new Error('Login cancelado.');
    console.warn('[Radar] escolha de conta indisponível, usando a conta do Chrome:', err?.message);
    return _getGoogleToken();
  }
}

export function buildGoogleAuthUrl({ clientId, redirectUri, state }) {
  const url = new URL('https://accounts.google.com/o/oauth2/v2/auth');
  url.searchParams.set('client_id', clientId);
  url.searchParams.set('response_type', 'token');
  url.searchParams.set('redirect_uri', redirectUri);
  url.searchParams.set('scope', 'openid email profile');
  url.searchParams.set('prompt', 'select_account');
  url.searchParams.set('state', state);
  return url.toString();
}

/** Lê o access_token do fragmento da URL de retorno. Lança erro se faltar ou se o state não bater. */
export function parseGoogleAuthRedirect(responseUrl, expectedState) {
  const hash = new URL(responseUrl).hash.replace(/^#/, '');
  const params = new URLSearchParams(hash);
  if (params.get('error')) throw new Error(`Google: ${params.get('error')}`);
  if (params.get('state') !== expectedState) throw new Error('state inválido');
  const token = params.get('access_token');
  if (!token) throw new Error('Google não devolveu access_token');
  return token;
}

function _getGoogleTokenWithChooser() {
  const state = crypto.getRandomValues(new Uint32Array(4)).join('-');
  const url = buildGoogleAuthUrl({
    clientId: GOOGLE_WEB_CLIENT_ID,
    redirectUri: chrome.identity.getRedirectURL(),
    state,
  });
  return new Promise((resolve, reject) => {
    chrome.identity.launchWebAuthFlow({ url, interactive: true }, (responseUrl) => {
      const lastError = chrome.runtime.lastError?.message || '';
      if (lastError || !responseUrl) {
        // Fechar a janela ou "Cancelar" chega aqui como "did not approve"/"closed".
        const err = new Error(lastError || 'sem resposta');
        err.cancelled = /did not approve|closed|cancel/i.test(lastError);
        reject(err);
        return;
      }
      try {
        resolve(parseGoogleAuthRedirect(responseUrl, state));
      } catch (e) {
        reject(e);
      }
    });
  });
}

function _getGoogleToken() {
  return new Promise((resolve, reject) => {
    // Timeout de 30s para não ficar travado indefinidamente
    const timer = setTimeout(() => {
      reject(new Error('Tempo esgotado ao conectar com o Google. Tente novamente.'));
    }, 30000);

    chrome.identity.getAuthToken({ interactive: true }, (token) => {
      clearTimeout(timer);
      if (chrome.runtime.lastError) {
        reject(new Error(chrome.runtime.lastError.message));
      } else {
        resolve(token);
      }
    });
  });
}

/**
 * Renova o idToken usando o refreshToken (válido indefinidamente).
 * Retorna o novo idToken ou lança erro se o refreshToken for inválido.
 */
export async function refreshIdToken(refreshToken) {
  const res = await fetch(
    `https://securetoken.googleapis.com/v1/token?key=${apiKey}`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: `grant_type=refresh_token&refresh_token=${encodeURIComponent(refreshToken)}`,
    }
  );
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(err.error?.message || 'Falha ao renovar token');
  }
  const data = await res.json();
  return { idToken: data.id_token, refreshToken: data.refresh_token };
}

// ── Firestore ─────────────────────────────────────────────────

/**
 * Lê o campo 'role' do documento users/{uid}.
 * Retorna '' se não existir ou em caso de erro.
 */
export async function fetchUserRole(uid, idToken) {
  try {
    const res = await fetch(`${FIRESTORE}/users/${uid}?key=${apiKey}`, {
      headers: { Authorization: `Bearer ${idToken}` },
    });
    if (!res.ok) return '';
    const doc = await res.json();
    return doc.fields?.role?.stringValue || '';
  } catch {
    return '';
  }
}

/**
 * Lê o campo 'plan' do documento users/{uid}.
 * Retorna 'free' apenas se o documento não existir (404).
 * Lança erro em qualquer outra falha (ex: token expirado → 401) para que
 * o chamador possa manter o plano cacheado em vez de sobrescrever com 'free'.
 */
export async function fetchUserPlan(uid, idToken) {
  const res = await fetch(`${FIRESTORE}/users/${uid}?key=${apiKey}`, {
    headers: { Authorization: `Bearer ${idToken}` },
  });
  if (res.status === 404) return 'free';
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(err?.error?.message || `Firestore HTTP ${res.status}`);
  }
  const doc = await res.json();
  return doc.fields?.plan?.stringValue || 'free';
}

/**
 * Garante que o documento users/{uid} existe no Firestore.
 * - Se não existir: cria com plan='free'.
 * - Se existir: atualiza apenas email, displayName e lastSeenAt (nunca sobrescreve plan).
 */
/**
 * Retorna { ok: true } em sucesso ou { ok: false, error: string } se Firestore bloqueou.
 * Nunca lança exceção — login não deve falhar por isso.
 */
export async function ensureUserDocument(uid, email, displayName, idToken) {
  const base = `${FIRESTORE}/users/${uid}?key=${apiKey}`;
  const headers = {
    Authorization: `Bearer ${idToken}`,
    'Content-Type': 'application/json',
  };
  const now = new Date().toISOString();

  let existing;
  try {
    existing = await fetch(base, { headers: { Authorization: `Bearer ${idToken}` } });
  } catch (err) {
    console.error('[Radar] Firestore: falha de rede', err);
    return { ok: false, error: 'Falha de rede' };
  }

  if (existing.status === 404) {
    const res = await fetch(base, {
      method: 'PATCH',
      headers,
      body: JSON.stringify({
        fields: {
          email:       { stringValue: email || '' },
          displayName: { stringValue: displayName || '' },
          plan:        { stringValue: 'free' },
          createdAt:   { stringValue: now },
          lastSeenAt:  { stringValue: now },
        },
      }),
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      const msg = err?.error?.message || `HTTP ${res.status}`;
      console.warn('[Radar] Firestore bloqueou criação:', msg);
      return { ok: false, error: msg };
    }
    return { ok: true };
  }

  if (existing.ok) {
    const mask = 'updateMask.fieldPaths=email&updateMask.fieldPaths=displayName&updateMask.fieldPaths=lastSeenAt';
    await fetch(`${base}&${mask}`, {
      method: 'PATCH',
      headers,
      body: JSON.stringify({
        fields: {
          email:       { stringValue: email || '' },
          displayName: { stringValue: displayName || '' },
          lastSeenAt:  { stringValue: now },
        },
      }),
    });
    return { ok: true };
  }

  const err = await existing.json().catch(() => ({}));
  const msg = err?.error?.message || `HTTP ${existing.status}`;
  console.warn('[Radar] Firestore acesso negado:', msg);
  return { ok: false, error: msg };
}

// ── Admin ──────────────────────────────────────────────────────

/**
 * Lista todos os usuários da coleção users/ (somente admin).
 * Usa runQuery para buscar até `limit` documentos ordenados por email.
 */
export async function adminListUsers(idToken, limit = 300) {
  const url = `${FIRESTORE}:runQuery?key=${apiKey}`;
  const res = await fetch(url, {
    method: 'POST',
    headers: { Authorization: `Bearer ${idToken}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      structuredQuery: {
        from: [{ collectionId: 'users' }],
        orderBy: [{ field: { fieldPath: 'email' }, direction: 'ASCENDING' }],
        limit,
      },
    }),
  });
  if (!res.ok) {
    const e = await res.json().catch(() => ({}));
    throw new Error(e?.error?.message || `HTTP ${res.status}`);
  }
  const results = await res.json();
  return results
    .filter((r) => r.document)
    .map((r) => {
      const f = r.document.fields || {};
      const parts = r.document.name.split('/');
      return {
        uid:         parts[parts.length - 1],
        email:       f.email?.stringValue       || '',
        displayName: f.displayName?.stringValue || '',
        plan:        f.plan?.stringValue        || 'free',
        role:        f.role?.stringValue        || '',
        createdAt:   f.createdAt?.stringValue   || '',
        lastSeenAt:  f.lastSeenAt?.stringValue  || '',
        cpfLast2:    f.cpfLast2?.stringValue    || '',
        trialUsed:   intField(f.trialUsed, 0),
        trialLimit:  intField(f.trialLimit, null),
        planOverride:    f.planOverride?.stringValue    || '',
        planSource:      f.planSource?.stringValue      || '',
        planReason:      f.planReason?.stringValue      || '',
        mpStatus:        f.mpStatus?.stringValue        || '',
        mpNextPaymentAt: f.mpNextPaymentAt?.stringValue || '',
        mpPayerEmail:    f.mpPayerEmail?.stringValue    || '',
      };
    });
}

/**
 * Atualiza o campo plan de um usuário (somente admin).
 */
export async function adminUpdateUserPlan(targetUid, plan, idToken) {
  const url = `${FIRESTORE}/users/${targetUid}?key=${apiKey}&updateMask.fieldPaths=plan`;
  const res = await fetch(url, {
    method: 'PATCH',
    headers: { Authorization: `Bearer ${idToken}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ fields: { plan: { stringValue: plan } } }),
  });
  if (!res.ok) {
    const e = await res.json().catch(() => ({}));
    throw new Error(e?.error?.message || `HTTP ${res.status}`);
  }
  return { ok: true };
}

/**
 * Decisão manual do admin sobre o plano (somente admin):
 *   'premium' | 'free'  fixa o plano, ignorando o pagamento
 *   'auto'              volta a seguir o Mercado Pago
 * Passa pelo backend, que recalcula o plano com as mesmas regras do
 * webhook. Com o backend desligado, grava 'plan' direto (modo manual).
 * Retorna { plan, planOverride, planSource, planReason }.
 */
export async function adminSetPlanMode(targetUid, mode, idToken) {
  if (!BACKEND_ENABLED) {
    const plan = mode === 'premium' ? 'premium' : 'free';
    await adminUpdateUserPlan(targetUid, plan, idToken);
    return { plan, planOverride: '', planSource: 'manual', planReason: 'override' };
  }
  const res = await fetch(ENDPOINTS.adminPlan, {
    method: 'POST',
    headers: { Authorization: `Bearer ${idToken}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ action: 'set-mode', uid: targetUid, mode }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data?.error || `HTTP ${res.status}`);
  const u = data.user || {};
  return {
    plan: u.plan,
    planOverride: u.planOverride || '',
    planSource: u.planSource || '',
    planReason: u.planReason || '',
  };
}

/**
 * Define quantos laudos gratuitos o usuário tem (somente admin).
 * Usado para cortesia: "+1 laudo" no painel admin.
 */
export async function adminSetTrialLimit(targetUid, trialLimit, idToken) {
  const url = `${FIRESTORE}/users/${targetUid}?key=${apiKey}&updateMask.fieldPaths=trialLimit`;
  const res = await fetch(url, {
    method: 'PATCH',
    headers: { Authorization: `Bearer ${idToken}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ fields: { trialLimit: { integerValue: String(Math.max(0, Math.round(trialLimit))) } } }),
  });
  if (!res.ok) {
    const e = await res.json().catch(() => ({}));
    throw new Error(e?.error?.message || `HTTP ${res.status}`);
  }
  return { ok: true };
}

/** Escritas do commit de exclusão de usuário (exportado para o teste das regras). */
export function buildDeleteUserWrites(targetUid, cpfHash = '', root = DOCS_ROOT) {
  const writes = [];
  if (cpfHash) writes.push({ delete: `${root}/cpf_index/${cpfHash}` });
  writes.push({ delete: `${root}/users/${targetUid}`, currentDocument: { exists: true } });
  return writes;
}

/**
 * Exclui um usuário (somente admin): apaga users/{uid} e libera o CPF
 * dele (cpf_index/{hash}) no mesmo commit, para o CPF poder ser usado
 * em outra conta. Os laudos já emitidos (reports/) ficam: quem recebeu
 * o PDF continua conseguindo verificar o número.
 * A conta Google no Firebase Authentication não é apagada (isso exige o
 * Admin SDK); se a pessoa entrar de novo, nasce um perfil Free sem CPF.
 */
export async function adminDeleteUser(targetUid, idToken) {
  const res = await fetch(`${FIRESTORE}/users/${targetUid}?key=${apiKey}&mask.fieldPaths=cpfHash`, {
    headers: { Authorization: `Bearer ${idToken}` },
  });
  if (res.status === 404) return { ok: true, cpfReleased: false };
  if (!res.ok) {
    const e = await res.json().catch(() => ({}));
    throw new Error(e?.error?.message || `HTTP ${res.status}`);
  }
  const hash = (await res.json()).fields?.cpfHash?.stringValue || '';
  const result = await commit(buildDeleteUserWrites(targetUid, hash), idToken);
  if (!result.ok) {
    const err = commitError(result, 'Não foi possível excluir o usuário.');
    if (result.status === 403) err.message = 'Sem permissão. Publique as regras novas do Firestore (firebase deploy --only firestore:rules).';
    throw err;
  }
  return { ok: true, cpfReleased: Boolean(hash) };
}

// ── Cancelar laudo (somente admin) ─────────────────────────────
//  Cancelar não apaga: marca reports/{id}.revoked = true e a página
//  pública de verificação passa a mostrar "Laudo cancelado". O motivo
//  fica em report_notes/{id}, que só o admin lê (reports/ é público).

function reportFromDoc(doc) {
  const f = doc?.fields || {};
  const str = (k) => f[k]?.stringValue || '';
  const num = (k) => Number(f[k]?.integerValue ?? f[k]?.doubleValue ?? 0) || 0;
  return {
    reportId: String(doc?.name || '').split('/').pop(),
    uid: str('uid'),
    kind: str('kind'),
    title: str('title'),
    propertyType: str('propertyType'),
    neighborhood: str('neighborhood'),
    city: str('city'),
    area: num('area'),
    value: num('value'),
    brokerName: str('brokerName'),
    brokerCreci: str('brokerCreci'),
    issuedAt: f.issuedAt?.timestampValue || '',
    revoked: f.revoked?.booleanValue === true,
    revokedAt: f.revokedAt?.timestampValue || '',
  };
}

/** Escritas do commit de cancelar/reativar laudo (exportado para o teste das regras). */
export function buildRevokeReportWrites(reportId, { revoked, reason = '', adminUid = '' }, root = DOCS_ROOT) {
  const report = {
    update: { name: `${root}/reports/${reportId}`, fields: { revoked: { booleanValue: Boolean(revoked) } } },
    // Reativar remove revokedAt (campo na máscara e ausente no documento = apagado).
    updateMask: { fieldPaths: ['revoked', 'revokedAt'] },
    currentDocument: { exists: true },
  };
  if (revoked) report.updateTransforms = [{ fieldPath: 'revokedAt', setToServerValue: 'REQUEST_TIME' }];
  const note = {
    update: {
      name: `${root}/report_notes/${reportId}`,
      fields: toFields({ action: revoked ? 'revoked' : 'restored', reason: String(reason).trim().slice(0, 500), by: adminUid }),
    },
    updateTransforms: [{ fieldPath: 'updatedAt', setToServerValue: 'REQUEST_TIME' }],
  };
  return [report, note];
}

/**
 * Busca um laudo pelo número (somente admin, para mostrar o motivo).
 * Retorna null se o número não existe.
 */
export async function adminGetReport(reportId, idToken) {
  const headers = { Authorization: `Bearer ${idToken}` };
  const id = encodeURIComponent(reportId);
  const [res, noteRes] = await Promise.all([
    fetch(`${FIRESTORE}/reports/${id}?key=${apiKey}`, { headers }),
    fetch(`${FIRESTORE}/report_notes/${id}?key=${apiKey}`, { headers }).catch(() => null),
  ]);
  if (res.status === 404) return null;
  if (!res.ok) {
    const e = await res.json().catch(() => ({}));
    throw new Error(e?.error?.message || `HTTP ${res.status}`);
  }
  const report = reportFromDoc(await res.json());
  if (noteRes?.ok) {
    const nf = (await noteRes.json()).fields || {};
    report.note = {
      action: nf.action?.stringValue || '',
      reason: nf.reason?.stringValue || '',
      by: nf.by?.stringValue || '',
      updatedAt: nf.updatedAt?.timestampValue || '',
    };
  }
  return report;
}

/** Cancela (revoked=true) ou reativa um laudo. Somente admin. */
export async function adminSetReportRevoked(reportId, revoked, { reason = '', adminUid = '' } = {}, idToken) {
  const result = await commit(buildRevokeReportWrites(reportId, { revoked, reason, adminUid }), idToken);
  if (!result.ok) {
    const err = commitError(result, revoked ? 'Não foi possível cancelar o laudo.' : 'Não foi possível reativar o laudo.');
    if (result.status === 403) err.message = 'Sem permissão. Publique as regras novas do Firestore (firebase deploy --only firestore:rules).';
    if (result.status === 404) err.message = 'Laudo não encontrado.';
    throw err;
  }
  return { ok: true };
}

/**
 * O próprio emissor cancela um laudo dele (sem volta: reativar é só
 * com o admin). As regras conferem que o laudo é dessa conta.
 */
export async function cancelOwnReport(reportId, { uid, reason = '' }, idToken) {
  const result = await commit(buildRevokeReportWrites(reportId, { revoked: true, reason, adminUid: uid }), idToken);
  if (!result.ok) {
    const err = commitError(result, 'Não foi possível cancelar o laudo.');
    if (result.status === 403) err.message = 'Este laudo não pode ser cancelado por esta conta (foi emitido por outra conta ou já está cancelado).';
    if (result.status === 404) err.message = 'Laudo não encontrado.';
    throw err;
  }
  return { ok: true };
}

/**
 * Consulta pública (sem login): o laudo foi cancelado? Usado antes de
 * reaproveitar um número já emitido. Em erro de rede responde false
 * para não travar a emissão.
 */
export async function isReportRevoked(reportId) {
  try {
    const res = await fetch(`${FIRESTORE}/reports/${encodeURIComponent(reportId)}?key=${apiKey}&mask.fieldPaths=revoked`);
    if (!res.ok) return false;
    return (await res.json()).fields?.revoked?.booleanValue === true;
  } catch {
    return false;
  }
}

// ── Free verificado (CPF) e laudos numerados ───────────────────
//  Tudo é imposto pelas regras do Firestore (firestore.rules), sem
//  Cloud Functions: cada operação é um commit atômico cujas escritas
//  as regras validam juntas (getAfter/existsAfter).

function intField(field, fallback) {
  if (!field) return fallback;
  const n = Number(field.integerValue ?? field.doubleValue);
  return Number.isFinite(n) ? n : fallback;
}

export function toFields(obj) {
  const fields = {};
  for (const [key, value] of Object.entries(obj)) {
    if (value === undefined || value === null || value === '') continue;
    if (typeof value === 'number') {
      if (!Number.isFinite(value)) continue;
      fields[key] = Number.isInteger(value) ? { integerValue: String(value) } : { doubleValue: value };
    } else if (typeof value === 'boolean') {
      fields[key] = { booleanValue: value };
    } else {
      fields[key] = { stringValue: String(value) };
    }
  }
  return fields;
}

async function commit(writes, idToken) {
  let res;
  try {
    res = await fetch(`${FIRESTORE}:commit?key=${apiKey}`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${idToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ writes }),
    });
  } catch {
    return { ok: false, status: 0, body: {} };
  }
  const body = await res.json().catch(() => ({}));
  return { ok: res.ok, status: res.status, body };
}

function commitError(result, fallback) {
  const err = new Error(fallback);
  err.status = result.status;
  err.detail = result.body?.error?.message || '';
  if (result.status === 0) err.message = 'Sem conexão com o servidor. Verifique a internet e tente de novo.';
  if (result.status === 401) err.message = 'Sua sessão expirou. Saia e entre de novo com o Google.';
  return err;
}

/**
 * Lê o perfil completo do usuário: plano, papel, CPF e créditos.
 * Mesmo contrato de erro de fetchUserPlan: 404 → perfil free vazio,
 * outras falhas lançam (o chamador mantém o cache).
 */
export async function fetchUserProfile(uid, idToken) {
  const res = await fetch(`${FIRESTORE}/users/${uid}?key=${apiKey}`, {
    headers: { Authorization: `Bearer ${idToken}` },
  });
  if (res.status === 404) {
    return { plan: 'free', role: '', cpfVerified: false, cpfLast2: '', trialUsed: 0, trialLimit: null };
  }
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(err?.error?.message || `Firestore HTTP ${res.status}`);
  }
  const f = (await res.json()).fields || {};
  return {
    plan:        f.plan?.stringValue || 'free',
    role:        f.role?.stringValue || '',
    cpfVerified: Boolean(f.cpfHash?.stringValue),
    cpfLast2:    f.cpfLast2?.stringValue || '',
    trialUsed:   intField(f.trialUsed, 0),
    trialLimit:  intField(f.trialLimit, null),
  };
}

/**
 * Vincula um CPF à conta. O CPF vai só como hash — o número nunca sai
 * do navegador. Atômico: cria cpf_index/{hash} e grava o hash no
 * usuário; se o índice já existe (CPF de outra conta), o commit
 * inteiro é recusado.
 *
 * @returns {Promise<{ ok: true } | { ok: false, reason: 'cpf-in-use'|'already-verified'|'error', message: string }>}
 */
/** Escritas do commit de vínculo de CPF (exportado para o teste das regras). */
export function buildRegisterCpfWrites(uid, { hash, last2 }, root = DOCS_ROOT) {
  return [
    {
      update: { name: `${root}/cpf_index/${hash}`, fields: toFields({ uid }) },
      updateTransforms: [{ fieldPath: 'createdAt', setToServerValue: 'REQUEST_TIME' }],
      currentDocument: { exists: false },
    },
    {
      update: { name: `${root}/users/${uid}`, fields: toFields({ cpfHash: hash, cpfLast2: last2 }) },
      updateMask: { fieldPaths: ['cpfHash', 'cpfLast2'] },
      updateTransforms: [{ fieldPath: 'cpfVerifiedAt', setToServerValue: 'REQUEST_TIME' }],
      currentDocument: { exists: true },
    },
  ];
}

/** Escritas do commit de emissão de laudo (exportado para o teste das regras). */
export function buildIssueReportWrites(uid, { reportId, kind, trialUsed, pub = {} }, root = DOCS_ROOT) {
  const writes = [
    {
      update: {
        name: `${root}/reports/${reportId}`,
        fields: toFields({ ...pub, uid, kind, type: 'appraisal' }),
      },
      updateTransforms: [{ fieldPath: 'issuedAt', setToServerValue: 'REQUEST_TIME' }],
      currentDocument: { exists: false },
    },
  ];
  if (kind === 'trial') {
    writes.push({
      update: {
        name: `${root}/users/${uid}`,
        fields: toFields({ trialUsed: (Number(trialUsed) || 0) + 1, lastReportId: reportId }),
      },
      updateMask: { fieldPaths: ['trialUsed', 'lastReportId'] },
      currentDocument: { exists: true },
    });
  }
  return writes;
}

export async function registerCpf(uid, { hash, last2 }, idToken) {
  const result = await commit(buildRegisterCpfWrites(uid, { hash, last2 }), idToken);
  if (result.ok) return { ok: true };

  if (result.status === 0 || result.status === 401 || result.status >= 500) {
    return { ok: false, reason: 'error', message: commitError(result, 'Não foi possível verificar o CPF agora. Tente de novo em instantes.').message };
  }

  // Recusado pelas regras: ou esta conta já tem CPF, ou o CPF é de outra conta.
  try {
    const profile = await fetchUserProfile(uid, idToken);
    if (profile.cpfVerified) {
      return { ok: false, reason: 'already-verified', message: 'Esta conta já tem um CPF vinculado.' };
    }
  } catch { /* segue */ }
  return {
    ok: false,
    reason: 'cpf-in-use',
    message: 'CPF já cadastrado. Ele está vinculado a outra conta do Radar de Imóveis: entre com a conta Google usada no cadastro ou fale com o suporte.',
  };
}

/**
 * Registra um laudo emitido (o número fica verificável publicamente).
 *
 * - kind 'premium': só cria reports/{id} (as regras conferem o plano).
 * - kind 'trial':   cria reports/{id} E incrementa users/{uid}.trialUsed
 *                   no mesmo commit. As regras só aceitam se o CPF está
 *                   verificado, ainda há crédito e o incremento é +1.
 *
 * `pub` aparece na página de verificação: só o que já está impresso no laudo.
 * @returns {Promise<{ reportId: string, issuedAt: string }>}
 */
export async function issueReport(uid, { reportId, kind, trialUsed, pub = {} }, idToken) {
  const result = await commit(buildIssueReportWrites(uid, { reportId, kind, trialUsed, pub }), idToken);
  if (result.ok) {
    return { reportId, issuedAt: result.body?.commitTime || new Date().toISOString() };
  }
  throw commitError(
    result,
    kind === 'trial'
      ? 'Não foi possível usar o laudo gratuito. Os créditos podem ter sido usados em outro computador: feche e abra o painel para atualizar.'
      : 'Não foi possível registrar o laudo. Confira se o plano Premium está ativo.'
  );
}

// ── Backend de assinaturas ─────────────────────────────────────

/**
 * Pergunta ao backend qual é o plano atual deste usuário.
 *
 * Também é o gancho que resolve o caso do cliente que pagou ANTES de
 * fazer login: o webhook guardou a assinatura em mp_pending pelo e-mail,
 * e esta chamada "reivindica" essa pendência no primeiro login.
 *
 * Retorna { plan, planStatus, claimed } ou null se o backend não respondeu
 * (offline, ainda não publicado, etc.) — o chamador deve manter o cache.
 */
export async function claimPlan(idToken) {
  if (!BACKEND_ENABLED) return null;   // liberação ainda é manual
  try {
    const res = await fetch(ENDPOINTS.claimPlan, {
      method: 'POST',
      headers: { Authorization: `Bearer ${idToken}` },
    });
    if (!res.ok) {
      console.warn('[Radar] claimPlan HTTP', res.status);
      return null;
    }
    return await res.json();
  } catch (err) {
    console.warn('[Radar] claimPlan indisponível:', err?.message);
    return null;
  }
}

/**
 * Pede ao backend um link de checkout já vinculado ao uid deste usuário
 * (external_reference), o que faz a liberação ser automática e imune a
 * divergência de e-mail.
 *
 * Retorna a URL do checkout, ou o link estático do plano se o backend falhar.
 */
export async function createSubscriptionCheckout(idToken) {
  if (!BACKEND_ENABLED) return MERCADO_PAGO_FALLBACK_URL;
  try {
    const res = await fetch(ENDPOINTS.checkout, {
      method: 'POST',
      headers: { Authorization: `Bearer ${idToken}` },
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();
    if (data?.url) return data.url;
    throw new Error('resposta sem url');
  } catch (err) {
    console.warn('[Radar] checkout personalizado indisponível, usando link do plano:', err?.message);
    return MERCADO_PAGO_FALLBACK_URL;
  }
}
