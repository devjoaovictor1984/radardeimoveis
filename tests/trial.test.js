/**
 * Free verificado (CPF) e laudos numerados — shared/trial.js,
 * report/qr.js e a edição numerada do PDF do laudo.
 */
import { describe, it, expect } from 'vitest';
import {
  TRIAL_REPORTS,
  cleanCpf,
  isValidCpf,
  formatCpfInput,
  maskedCpf,
  cpfHash,
  newReportId,
  normalizeReportId,
  REPORT_ID_PATTERN,
  subjectFingerprint,
  issuedMatches,
  trialStatus,
} from '../shared/trial.js';
import { qrSvg } from '../report/qr.js';
import { buildAppraisalDocument } from '../report/appraisal-pdf.js';
import { buildAppraisalModel } from '../report/appraisal-lib.js';

// CPFs válidos de exemplo (gerados pelo algoritmo, não pertencem a ninguém conhecido)
const VALID = ['529.982.247-25', '111.444.777-35', '39053344705'];

describe('isValidCpf', () => {
  it('aceita CPFs com dígitos verificadores corretos, com ou sem máscara', () => {
    for (const cpf of VALID) expect(isValidCpf(cpf)).toBe(true);
  });

  it('rejeita dígito verificador errado', () => {
    expect(isValidCpf('529.982.247-24')).toBe(false);
    expect(isValidCpf('111.444.777-36')).toBe(false);
  });

  it('rejeita sequências repetidas e tamanhos errados', () => {
    expect(isValidCpf('111.111.111-11')).toBe(false);
    expect(isValidCpf('000.000.000-00')).toBe(false);
    expect(isValidCpf('5299822472')).toBe(false);
    expect(isValidCpf('')).toBe(false);
    expect(isValidCpf(null)).toBe(false);
  });
});

describe('máscaras', () => {
  it('formatCpfInput mascara progressivamente', () => {
    expect(formatCpfInput('529')).toBe('529');
    expect(formatCpfInput('5299')).toBe('529.9');
    expect(formatCpfInput('5299822')).toBe('529.982.2');
    expect(formatCpfInput('52998224725999')).toBe('529.982.247-25');
  });

  it('maskedCpf só mostra os 2 últimos dígitos', () => {
    expect(maskedCpf('25')).toBe('•••.•••.•••-25');
    expect(maskedCpf('')).toBe('•••.•••.•••-••');
  });

  it('cleanCpf tira tudo que não é dígito', () => {
    expect(cleanCpf(' 529.982.247-25 ')).toBe('52998224725');
  });
});

describe('cpfHash', () => {
  it('é determinístico, hex de 64 e igual com ou sem máscara', async () => {
    const a = await cpfHash('529.982.247-25');
    const b = await cpfHash('52998224725');
    expect(a).toMatch(/^[0-9a-f]{64}$/);
    expect(a).toBe(b);
  });

  it('CPFs diferentes geram hashes diferentes e não contém o CPF', async () => {
    const a = await cpfHash(VALID[0]);
    const b = await cpfHash(VALID[1]);
    expect(a).not.toBe(b);
    expect(a).not.toContain('52998224725');
  });

  it('recusa CPF inválido (nunca grava lixo no índice)', async () => {
    await expect(cpfHash('123')).rejects.toThrow('CPF inválido');
  });
});

describe('número do laudo', () => {
  it('newReportId segue o formato aceito pelas regras do Firestore', () => {
    for (let i = 0; i < 200; i += 1) expect(newReportId()).toMatch(REPORT_ID_PATTERN);
  });

  it('não usa caracteres ambíguos (0, O, 1, I, L)', () => {
    const bodies = Array.from({ length: 300 }, () => newReportId().slice(3)).join('');
    expect(bodies).not.toMatch(/[01OIL]/);
  });

  it('normalizeReportId aceita digitação livre', () => {
    expect(normalizeReportId('ri7k3p9qxa')).toBe('RI-7K3P-9QXA');
    expect(normalizeReportId(' RI-7K3P-9QXA ')).toBe('RI-7K3P-9QXA');
    expect(normalizeReportId('7K3P 9QXA')).toBe('RI-7K3P-9QXA');
    expect(normalizeReportId('RI-0000-0000')).toBe('');
    expect(normalizeReportId('abc')).toBe('');
  });

  it('o padrão do JS é o mesmo das regras e da página de verificação', async () => {
    const fs = await import('node:fs');
    const rules = fs.readFileSync(new URL('../firestore.rules', import.meta.url), 'utf8');
    const page = fs.readFileSync(new URL('../public/v/index.html', import.meta.url), 'utf8');
    const source = REPORT_ID_PATTERN.source;
    expect(rules).toContain(`'${source}'`);
    expect(page).toContain(`/${source}/`);
  });

  it('o limite padrão das regras bate com PLAN_LIMITS.free.trialReports', async () => {
    const fs = await import('node:fs');
    const rules = fs.readFileSync(new URL('../firestore.rules', import.meta.url), 'utf8');
    expect(rules).toMatch(new RegExp(`TRIAL_DEFAULT_LIMIT\\(\\) \\{ return ${TRIAL_REPORTS}; \\}`));
  });
});

describe('subjectFingerprint / issuedMatches', () => {
  const subject = { label: 'Apto Centro', propertyType: 'apartment', neighborhood: 'Centro', city: 'Campinas', area: 72.4, bedrooms: 2 };

  it('ignora caixa, acentos e espaços extras', () => {
    const other = { ...subject, label: '  apto   centro ', city: 'CAMPINAS', neighborhood: 'centro' };
    expect(subjectFingerprint(other)).toBe(subjectFingerprint(subject));
  });

  it('muda quando o imóvel muda', () => {
    expect(subjectFingerprint({ ...subject, area: 90 })).not.toBe(subjectFingerprint(subject));
    expect(subjectFingerprint({ ...subject, neighborhood: 'Cambuí' })).not.toBe(subjectFingerprint(subject));
  });

  it('reemitir o mesmo imóvel não gasta crédito; outro imóvel gasta', () => {
    const issued = { reportId: 'RI-7K3P-9QXA', kind: 'trial', fingerprint: subjectFingerprint(subject) };
    expect(issuedMatches(issued, { ...subject })).toBe(true);
    expect(issuedMatches(issued, { ...subject, label: 'Casa Taquaral' })).toBe(false);
    expect(issuedMatches(null, subject)).toBe(false);
  });
});

describe('trialStatus', () => {
  it('premium ignora créditos', () => {
    expect(trialStatus({ uid: 'u', plan: 'premium' }).status).toBe('premium');
  });

  it('sem login → needs-login; sem CPF → needs-cpf', () => {
    expect(trialStatus({ plan: 'free' }).status).toBe('needs-login');
    expect(trialStatus({ uid: 'u', plan: 'free' }).status).toBe('needs-cpf');
  });

  it('conta créditos restantes e esgota no limite', () => {
    expect(trialStatus({ uid: 'u', plan: 'free', cpfVerified: true, trialUsed: 1 })).toMatchObject({
      status: 'trial', remaining: TRIAL_REPORTS - 1, limit: TRIAL_REPORTS,
    });
    expect(trialStatus({ uid: 'u', plan: 'free', cpfVerified: true, trialUsed: TRIAL_REPORTS }).status).toBe('exhausted');
  });

  it('respeita cortesia do admin (trialLimit)', () => {
    const t = trialStatus({ uid: 'u', plan: 'free', cpfVerified: true, trialUsed: 3, trialLimit: 5 });
    expect(t).toMatchObject({ status: 'trial', remaining: 2, limit: 5 });
  });
});

describe('qrSvg', () => {
  it('gera um SVG para a URL de verificação', () => {
    const svg = qrSvg('https://radar-de-imoveis.web.app/v/RI-7K3P-9QXA');
    expect(svg.startsWith('<svg')).toBe(true);
    expect(svg).toContain('<path');
  });
});

describe('PDF do laudo com número de verificação', () => {
  const items = [
    { id: 'a', price: 300000, area: 60, propertyType: 'apartment', city: 'Campinas', neighborhood: 'Centro', title: 'A' },
    { id: 'b', price: 330000, area: 65, propertyType: 'apartment', city: 'Campinas', neighborhood: 'Centro', title: 'B' },
    { id: 'c', price: 360000, area: 70, propertyType: 'apartment', city: 'Campinas', neighborhood: 'Centro', title: 'C' },
    { id: 'd', price: 390000, area: 75, propertyType: 'apartment', city: 'Campinas', neighborhood: 'Centro', title: 'D' },
  ];
  const appraisal = {
    itemIds: items.map((i) => i.id),
    subject: { label: 'Apto', propertyType: 'apartment', city: 'Campinas', neighborhood: 'Centro', area: 68 },
  };
  const edition = (kind) => ({
    kind, reportId: 'RI-7K3P-9QXA', issuedAt: '2026-12-02T12:00:00Z', verifyUrl: 'https://radar-de-imoveis.web.app/v/RI-7K3P-9QXA',
  });

  it('trial: completo, numerado, com QR e marca d\'água', () => {
    const model = buildAppraisalModel({ appraisal, items, plan: 'premium' });
    const html = buildAppraisalDocument({ model, edition: edition('trial') });
    expect(model.cards).toHaveLength(4);
    expect(html).toContain('RI-7K3P-9QXA');
    expect(html).toContain('class="watermark"');
    expect(html).toContain('edition-trial');
    expect(html).toContain('<svg');
    expect(html).toContain('data-radar-action="print"');
  });

  it('premium: numerado, sem marca d\'água', () => {
    const model = buildAppraisalModel({ appraisal, items, plan: 'premium' });
    const html = buildAppraisalDocument({ model, edition: edition('premium') });
    expect(html).toContain('RI-7K3P-9QXA');
    expect(html).not.toContain('class="watermark"');
  });

  it('prévia free: sem número, sem impressão (mesmo se receber edition)', () => {
    const model = buildAppraisalModel({ appraisal, items, plan: 'free' });
    const html = buildAppraisalDocument({ model, edition: edition('trial') });
    expect(html).not.toContain('class="verify"');
    expect(html).not.toContain('class="watermark"');
    expect(html).toContain('print-locked');
  });
});
