/**
 * Firebase REST API — sem SDK.
 * Usa chrome.identity para Google Auth + Firestore REST para plano do usuário.
 */
import { FIREBASE_CONFIG, ENDPOINTS, MERCADO_PAGO_FALLBACK_URL, BACKEND_ENABLED } from './config.js';

const { apiKey, projectId } = FIREBASE_CONFIG;
const IDENTITY = `https://identitytoolkit.googleapis.com/v1/accounts`;
const FIRESTORE = `https://firestore.googleapis.com/v1/projects/${projectId}/databases/(default)/documents`;

// ── Auth ──────────────────────────────────────────────────────

/**
 * Inicia login com Google via chrome.identity + Firebase Identity Toolkit.
 * Retorna { idToken, localId (uid), email, displayName }.
 */
export async function signInWithGoogle() {
  const googleToken = await _getGoogleToken();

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
