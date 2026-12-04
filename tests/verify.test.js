import { describe, it, expect } from 'vitest';
import { classifyVerification, samePage } from '../shared/verify.js';

const URL_AD = 'https://sp.olx.com.br/imoveis/apartamento-3-quartos-123456';

describe('samePage', () => {
  it('ignora query, barra final e www', () => {
    expect(samePage('https://www.zapimoveis.com.br/imovel/x/', 'https://zapimoveis.com.br/imovel/x?utm=1')).toBe(true);
  });
  it('caminho diferente é outra página', () => {
    expect(samePage(URL_AD, 'https://sp.olx.com.br/imoveis/estado-sp')).toBe(false);
  });
});

describe('classifyVerification', () => {
  const ad = { isIndividual: true, price: 610000 };

  it('anúncio no ar com preço', () => {
    expect(classifyVerification({ originalUrl: URL_AD, finalUrl: URL_AD, scan: ad })).toMatchObject({ outcome: 'price', price: 610000 });
  });

  it('anúncio no ar mesmo se o portal trocou o slug do link', () => {
    const r = classifyVerification({ originalUrl: URL_AD, finalUrl: 'https://www.olx.com.br/imoveis/apto-novo-slug-123456', scan: ad });
    expect(r.outcome).toBe('price');
  });

  it('página diz que o anúncio saiu: removido na hora', () => {
    const r = classifyVerification({ originalUrl: URL_AD, finalUrl: URL_AD, scan: { isRemoved: true, isIndividual: false } });
    expect(r).toMatchObject({ outcome: 'removed', reason: 'pagina-indisponivel' });
  });

  it('redirecionou para a busca: removido na hora', () => {
    const r = classifyVerification({ originalUrl: URL_AD, finalUrl: 'https://sp.olx.com.br/imoveis/estado-sp', scan: { isIndividual: false, price: 0 } });
    expect(r).toMatchObject({ outcome: 'removed', reason: 'redirecionado' });
  });

  it('mesma URL sem anúncio: suspeito na 1ª vez, removido na 2ª', () => {
    const scan = { isIndividual: false, price: 0 };
    expect(classifyVerification({ originalUrl: URL_AD, finalUrl: URL_AD, scan, prevMisses: 0 }).outcome).toBe('suspect');
    expect(classifyVerification({ originalUrl: URL_AD, finalUrl: URL_AD, scan, prevMisses: 1 })).toMatchObject({ outcome: 'removed', reason: 'nao-encontrado-2x' });
  });

  it('captcha ou bloqueio não muda nada', () => {
    expect(classifyVerification({ originalUrl: URL_AD, finalUrl: URL_AD, scan: { isBlocked: true, isIndividual: false }, prevMisses: 5 }).outcome).toBe('error');
    expect(classifyVerification({ originalUrl: URL_AD, finalUrl: 'https://conta.olx.com.br/login?next=x', scan: null }).outcome).toBe('error');
  });

  it('página do anúncio sem preço (layout mudou) é erro, não remoção', () => {
    expect(classifyVerification({ originalUrl: URL_AD, finalUrl: URL_AD, scan: { isIndividual: true, price: 0 } }).outcome).toBe('error');
    expect(classifyVerification({ originalUrl: URL_AD, finalUrl: 'https://sp.olx.com.br/outro-123', scan: { isIndividual: true, price: 0 } }).outcome).toBe('error');
  });

  it('sem resposta da página e sem redirecionamento é erro', () => {
    expect(classifyVerification({ originalUrl: URL_AD, finalUrl: URL_AD, scan: null }).outcome).toBe('error');
  });
});
