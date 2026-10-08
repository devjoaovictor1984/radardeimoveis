/**
 * Testes de firebase/api.js
 *
 * fetchUserPlan é a função mais crítica: um bug aqui faz o plano premium
 * ser sobrescrito com 'free' após token expirar.
 *
 * Como api.js importa config.js (que não existe em ambiente Node),
 * usamos vi.mock para substituir a dependência.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

// ── Mock do config.js ─────────────────────────────────────────
vi.mock('../firebase/config.js', () => ({
  FIREBASE_CONFIG: {
    apiKey:    'FAKE_KEY',
    projectId: 'fake-project',
  },
}));

// Importar depois do mock
const { fetchUserPlan, fetchUserRole } = await import('../firebase/api.js');

// ── Helper: simular fetch global ──────────────────────────────
function mockFetch(status, body) {
  global.fetch = vi.fn().mockResolvedValue({
    ok:     status >= 200 && status < 300,
    status,
    json:   () => Promise.resolve(body),
  });
}

beforeEach(() => {
  vi.restoreAllMocks();
});

// ══════════════════════════════════════════════════════════════
//  fetchUserPlan
// ══════════════════════════════════════════════════════════════
describe('fetchUserPlan', () => {
  it('retorna "free" quando documento não existe (404)', async () => {
    mockFetch(404, {});
    const plan = await fetchUserPlan('uid123', 'token');
    expect(plan).toBe('free');
  });

  it('retorna o plano do campo plan.stringValue', async () => {
    mockFetch(200, { fields: { plan: { stringValue: 'premium' } } });
    const plan = await fetchUserPlan('uid123', 'token');
    expect(plan).toBe('premium');
  });

  it('retorna "free" se campo plan ausente no documento', async () => {
    mockFetch(200, { fields: {} });
    const plan = await fetchUserPlan('uid123', 'token');
    expect(plan).toBe('free');
  });

  it('LANÇA ERRO em 401 (token expirado) — não retorna "free"', async () => {
    mockFetch(401, { error: { message: 'UNAUTHENTICATED' } });
    await expect(fetchUserPlan('uid123', 'token-expirado')).rejects.toThrow('UNAUTHENTICATED');
  });

  it('LANÇA ERRO em 403 (permissão negada)', async () => {
    mockFetch(403, { error: { message: 'PERMISSION_DENIED' } });
    await expect(fetchUserPlan('uid123', 'token')).rejects.toThrow('PERMISSION_DENIED');
  });

  it('LANÇA ERRO em 500 (erro servidor)', async () => {
    mockFetch(500, { error: { message: 'INTERNAL' } });
    await expect(fetchUserPlan('uid123', 'token')).rejects.toThrow('INTERNAL');
  });

  it('mensagem de erro genérica quando body não tem error.message', async () => {
    mockFetch(503, {});
    await expect(fetchUserPlan('uid123', 'token')).rejects.toThrow('Firestore HTTP 503');
  });
});

// ══════════════════════════════════════════════════════════════
//  fetchUserRole
// ══════════════════════════════════════════════════════════════
describe('fetchUserRole', () => {
  it('retorna role do campo role.stringValue', async () => {
    mockFetch(200, { fields: { role: { stringValue: 'admin' } } });
    const role = await fetchUserRole('uid123', 'token');
    expect(role).toBe('admin');
  });

  it('retorna "" se campo role ausente', async () => {
    mockFetch(200, { fields: {} });
    const role = await fetchUserRole('uid123', 'token');
    expect(role).toBe('');
  });

  it('retorna "" em qualquer erro HTTP (silencioso)', async () => {
    mockFetch(401, {});
    const role = await fetchUserRole('uid123', 'token');
    expect(role).toBe('');
  });
});
