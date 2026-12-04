/**
 * Testes de comportamento das regras do Firestore (firestore.rules)
 * contra o EMULADOR — não toca no projeto real.
 *
 *   npm run test:rules
 *
 * Requer Java 11+ instalado (o emulador do Firestore roda em Java).
 * Usa exatamente as mesmas escritas que a extensão envia
 * (buildRegisterCpfWrites / buildIssueReportWrites de firebase/api.js).
 */
import assert from 'node:assert/strict';
import { buildRegisterCpfWrites, buildIssueReportWrites, buildDeleteUserWrites, buildRevokeReportWrites, toFields } from '../firebase/api.js';
import { cpfHash, newReportId } from '../shared/trial.js';

const PROJECT = process.env.GCLOUD_PROJECT || 'demo-radar';
const HOST = process.env.FIRESTORE_EMULATOR_HOST || '127.0.0.1:8080';
const ROOT = `projects/${PROJECT}/databases/(default)/documents`;
const BASE = `http://${HOST}/v1/${ROOT}`;

// O emulador aceita JWT sem assinatura; "owner" ignora as regras (admin SDK).
function tokenFor(uid) {
  if (uid === 'owner') return 'owner';
  const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
  const now = Math.floor(Date.now() / 1000);
  return `${b64({ alg: 'none', kid: 'fake' })}.${b64({
    iss: `https://securetoken.google.com/${PROJECT}`, aud: PROJECT, sub: uid, user_id: uid,
    iat: now, exp: now + 3600, auth_time: now, firebase: { sign_in_provider: 'google.com' },
  })}.`;
}

async function call(method, path, uid, body) {
  const headers = { 'Content-Type': 'application/json' };
  if (uid) headers.Authorization = `Bearer ${tokenFor(uid)}`;
  const res = await fetch(`${BASE}${path}`, { method, headers, body: body ? JSON.stringify(body) : undefined });
  return { status: res.status, body: await res.json().catch(() => ({})) };
}
const commit = (uid, writes) => call('POST', ':commit', uid, { writes });
const createUser = (uid, extra = {}) => call('PATCH', `/users/${uid}`, uid, {
  fields: toFields({ email: `${uid}@x.com`, displayName: uid, plan: 'free', createdAt: 'x', lastSeenAt: 'x', ...extra }),
});
const patchUser = (uid, actor, fields) => call(
  'PATCH', `/users/${uid}?${Object.keys(fields).map((k) => `updateMask.fieldPaths=${k}`).join('&')}`,
  actor, { fields: toFields(fields) },
);
const issue = (uid, kind, trialUsed, pub = { city: 'Campinas' }, reportId = newReportId()) =>
  commit(uid, buildIssueReportWrites(uid, { reportId, kind, trialUsed, pub }, ROOT)).then((r) => ({ ...r, reportId }));

let passed = 0;
async function test(name, fn) {
  try {
    await fn();
    passed += 1;
    console.log(`  ✓ ${name}`);
  } catch (err) {
    console.error(`  ✗ ${name}\n    ${err.message}`);
    process.exitCode = 1;
  }
}
const ok = (r) => assert.ok(r.status === 200, `esperava 200, veio ${r.status}: ${JSON.stringify(r.body?.error?.message || r.body)}`);
const denied = (r) => assert.ok(r.status === 403 || r.status === 400 || r.status === 409, `esperava recusa, veio ${r.status}`);

await fetch(`http://${HOST}/emulator/v1/projects/${PROJECT}/databases/(default)/documents`, { method: 'DELETE' });

const CPF_A = await cpfHash('529.982.247-25');
const CPF_B = await cpfHash('111.444.777-35');

console.log('users');
await test('cria o próprio documento como free', async () => ok(await createUser('alice')));
await test('não cria documento já com créditos/CPF', async () => denied(await createUser('mallory', { trialUsed: -50 })));
await test('não cria documento premium', async () => denied(await createUser('eve', { plan: 'premium' })));
await test('atualiza perfil (displayName)', async () => ok(await patchUser('alice', 'alice', { displayName: 'Alice' })));
await test('não muda o próprio plano', async () => denied(await patchUser('alice', 'alice', { plan: 'premium' })));
await test('não mexe direto em trialUsed', async () => denied(await patchUser('alice', 'alice', { trialUsed: 0 })));
await test('não dá cortesia a si mesmo (trialLimit)', async () => denied(await patchUser('alice', 'alice', { trialLimit: 99 })));

console.log('CPF');
await test('sem CPF não emite laudo trial', async () => denied(await issue('alice', 'trial', 0)));
await test('vincula CPF', async () => ok(await commit('alice', buildRegisterCpfWrites('alice', { hash: CPF_A, last2: '25' }, ROOT))));
await test('não troca de CPF depois', async () => denied(await commit('alice', buildRegisterCpfWrites('alice', { hash: CPF_B, last2: '35' }, ROOT))));
await createUser('bob');
await test('outra conta NÃO usa o mesmo CPF', async () => denied(await commit('bob', buildRegisterCpfWrites('bob', { hash: CPF_A, last2: '25' }, ROOT))));
await test('cpf_index não é legível pelo cliente', async () => denied(await call('GET', `/cpf_index/${CPF_A}`, 'alice')));
await test('não grava cpfHash sem criar o índice', async () => denied(await patchUser('bob', 'bob', { cpfHash: CPF_B, cpfLast2: '35' })));
await test('não cria índice apontando para outra conta', async () => denied(await commit('bob', [
  { update: { name: `${ROOT}/cpf_index/${CPF_B}`, fields: toFields({ uid: 'alice' }) }, currentDocument: { exists: false } },
])));

console.log('laudos gratuitos');
let firstId = '';
await test('1º laudo trial', async () => { const r = await issue('alice', 'trial', 0); ok(r); firstId = r.reportId; });
await test('contador mentido (pular de 1 para 5) é recusado', async () => denied(await issue('alice', 'trial', 4)));
await test('contador repetido (gastar o mesmo +1 de novo) é recusado', async () => denied(await issue('alice', 'trial', 0)));
await test('2º laudo trial', async () => ok(await issue('alice', 'trial', 1)));
await test('3º laudo trial', async () => ok(await issue('alice', 'trial', 2)));
await test('4º laudo trial é recusado (limite 3)', async () => denied(await issue('alice', 'trial', 3)));
await test('laudo trial sem incrementar o usuário é recusado', async () => denied(await commit('alice', [
  buildIssueReportWrites('alice', { reportId: newReportId(), kind: 'trial', trialUsed: 3, pub: {} }, ROOT)[0],
])));
await test('laudo com campo extra é recusado', async () => denied(await issue('alice', 'trial', 3, { secret: 'x' })));
await test('admin dá +1 laudo (cortesia)', async () => ok(await patchUser('alice', 'owner', { trialLimit: 4 })));
await test('4º laudo trial com cortesia', async () => ok(await issue('alice', 'trial', 3)));
await test('5º laudo trial é recusado', async () => denied(await issue('alice', 'trial', 4)));

console.log('premium e verificação');
await test('free não emite laudo premium', async () => denied(await issue('bob', 'premium', 0)));
await test('não emite laudo em nome de outra conta', async () => denied(await commit('bob',
  buildIssueReportWrites('alice', { reportId: newReportId(), kind: 'premium', pub: {} }, ROOT))));
await patchUser('bob', 'owner', { plan: 'premium' });
await test('premium emite sem gastar crédito', async () => ok(await issue('bob', 'premium', 0)));
await test('qualquer pessoa verifica um laudo pelo número', async () => ok(await call('GET', `/reports/${firstId}`, null)));
await test('ninguém lista os laudos', async () => denied(await call('GET', '/reports', 'alice')));
await test('dono não altera o laudo depois de emitido', async () => denied(await call(
  'PATCH', `/reports/${firstId}?updateMask.fieldPaths=value`, 'alice', { fields: toFields({ value: 1 }) })));

console.log('excluir usuário (admin)');
await createUser('carol');
await patchUser('carol', 'owner', { role: 'admin' });
await createUser('dave');
await commit('dave', buildRegisterCpfWrites('dave', { hash: CPF_B, last2: '35' }, ROOT));
await test('usuário comum não exclui ninguém', async () => denied(await commit('bob', buildDeleteUserWrites('dave', CPF_B, ROOT))));
await test('usuário não exclui a si mesmo', async () => denied(await commit('dave', buildDeleteUserWrites('dave', CPF_B, ROOT))));
await test('admin não exclui a própria conta', async () => denied(await commit('carol', buildDeleteUserWrites('carol', '', ROOT))));
await test('admin exclui usuário e libera o CPF', async () => ok(await commit('carol', buildDeleteUserWrites('dave', CPF_B, ROOT))));
await test('CPF liberado vale para outra conta', async () => ok(await commit('bob', buildRegisterCpfWrites('bob', { hash: CPF_B, last2: '35' }, ROOT))));
await createUser('erin');
await patchUser('erin', 'owner', { role: 'admin' });
await test('admin não exclui outro admin', async () => denied(await commit('carol', buildDeleteUserWrites('erin', '', ROOT))));

console.log('cancelar laudo (admin)');
await test('dono não cancela com a nota em nome de outro', async () => denied(await commit('alice', buildRevokeReportWrites(firstId, { revoked: true, adminUid: 'carol' }, ROOT))));
await test('usuário não lê o motivo do cancelamento', async () => denied(await call('GET', `/report_notes/${firstId}`, 'alice')));
await test('admin cancela o laudo com motivo', async () => ok(await commit('carol', buildRevokeReportWrites(firstId, { revoked: true, reason: 'área errada', adminUid: 'carol' }, ROOT))));
await test('verificação pública vê o cancelamento', async () => {
  const r = await call('GET', `/reports/${firstId}`, null);
  ok(r);
  assert.equal(r.body.fields.revoked.booleanValue, true);
  assert.ok(r.body.fields.revokedAt?.timestampValue, 'sem revokedAt');
  assert.ok(!r.body.fields.reason, 'motivo vazou para o laudo público');
});
await test('admin lê o motivo', async () => ok(await call('GET', `/report_notes/${firstId}`, 'carol')));
await test('admin não altera o valor do laudo', async () => denied(await call(
  'PATCH', `/reports/${firstId}?updateMask.fieldPaths=value`, 'carol', { fields: toFields({ value: 1 }) })));
await test('admin reativa o laudo', async () => {
  ok(await commit('carol', buildRevokeReportWrites(firstId, { revoked: false, adminUid: 'carol' }, ROOT)));
  const r = await call('GET', `/reports/${firstId}`, null);
  assert.equal(r.body.fields.revoked.booleanValue, false);
  assert.ok(!r.body.fields.revokedAt, 'revokedAt deveria sair ao reativar');
});
await test('cancelar número inexistente é recusado', async () => {
  const r = await commit('carol', buildRevokeReportWrites('RI-2222-2222', { revoked: true }, ROOT));
  assert.ok(r.status !== 200, `esperava recusa, veio ${r.status}`);
});

console.log('cancelar laudo (emissor)');
const own = { reportId: 'RI-3333-3333' };
ok(await call('PATCH', `/reports/${own.reportId}`, 'owner', { fields: toFields({ uid: 'alice', kind: 'premium', type: 'appraisal', city: 'Campinas' }) }));
await test('outra conta não cancela o laudo da alice', async () => denied(await commit('bob', buildRevokeReportWrites(own.reportId, { revoked: true, adminUid: 'bob' }, ROOT))));
await test('outra conta não grava nota no laudo da alice', async () => denied(await call(
  'PATCH', `/report_notes/${own.reportId}`, 'bob', { fields: toFields({ action: 'revoked', by: 'bob' }) })));
await test('emissor não grava nota sem cancelar junto', async () => denied(await call(
  'PATCH', `/report_notes/${own.reportId}`, 'alice', { fields: toFields({ action: 'revoked', by: 'alice' }) })));
await test('emissor não altera o valor ao cancelar', async () => denied(await call(
  'PATCH', `/reports/${own.reportId}?updateMask.fieldPaths=value&updateMask.fieldPaths=revoked`, 'alice',
  { fields: toFields({ value: 1, revoked: true }) })));
await test('emissor cancela o próprio laudo com motivo', async () => {
  ok(await commit('alice', buildRevokeReportWrites(own.reportId, { revoked: true, reason: 'errei a área', adminUid: 'alice' }, ROOT)));
  const r = await call('GET', `/reports/${own.reportId}`, null);
  assert.equal(r.body.fields.revoked.booleanValue, true);
});
await test('emissor não lê a nota', async () => denied(await call('GET', `/report_notes/${own.reportId}`, 'alice')));
await test('admin vê que foi o emissor', async () => {
  const r = await call('GET', `/report_notes/${own.reportId}`, 'carol');
  ok(r);
  assert.equal(r.body.fields.by.stringValue, 'alice');
});
await test('emissor não reativa', async () => denied(await commit('alice', buildRevokeReportWrites(own.reportId, { revoked: false, adminUid: 'alice' }, ROOT))));
await test('emissor não troca a nota de um laudo já cancelado', async () => denied(await commit('alice', buildRevokeReportWrites(own.reportId, { revoked: true, reason: 'x', adminUid: 'alice' }, ROOT))));
await test('admin reativa o que o emissor cancelou', async () => ok(await commit('carol', buildRevokeReportWrites(own.reportId, { revoked: false, adminUid: 'carol' }, ROOT))));

console.log(`\n${passed} cenários ok${process.exitCode ? ' — HÁ FALHAS' : ''}`);
