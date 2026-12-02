# Radar de Imóveis 1.6 — Avaliação com base em transações efetivadas

Documento técnico da evolução do motor de avaliação. Público: quem mantém o código.

## 1. Estruturas de dados

### Imóvel (`properties` em `chrome.storage.local`)
Campos novos (todos opcionais, preservados por `normalizeProperty`):

| Campo | Tipo | Observação |
|---|---|---|
| `areaType` | `'' \| private \| built \| total \| land` | `''` = não informado. Terreno assume `land`. |
| `sale` | objeto \| ausente | Presente quando `status === 'sold'` (ou venda desfeita arquivada no histórico). |
| `sale.price` | número | Valor **efetivo**. 0 = sem valor confirmado. Nunca é preenchido com o anunciado. |
| `sale.date` | `AAAA-MM-DD` | Data da negociação. |
| `sale.source` | chave de `SALE_SOURCE_LABELS` | Corretor, imobiliária, contrato, escritura, financiamento, parceiro, parte, base pública, outra. |
| `sale.verification` | `documented \| identified \| pending` | Declarado pelo usuário; não é certificação da ferramenta. Padrão: `pending`. |
| `sale.lastAskingPrice` / `originalAskingPrice` | número | Base do fator oferta pareado. |
| `sale.paymentCondition`, `furnished`, `swap`, `separateGoods`, `notes`, `registeredAt` | — | Condições da negociação. |

**Natureza comercial** é derivada de `status` (campo já existente), por `commercialStatus()`:
`active`/`price_changed` → oferta · `sold` → venda efetivada · `removed`/`paused` → indisponível ·
`excluded` → desconsiderado · `unknown` → desconhecida. Sem status → oferta (igual ao `normalizeProperty`).
Anúncio removido **não** é venda.

### Avaliação (`appraisals`)
Novos campos: `engineVersion` (2), `mode`, `criteria`, `offerFactor {source, manualDiscountPct}`,
`excludedIds`, `adjustments {id: {factor, reason}}`, `strategy {targetClose, expectedDiscountPct, listingPrice}`,
`brokerCreci`, `referenceDate`, `subject.areaType`.

## 2. Migrações (retrocompatíveis, sem perda)
- Rodam em toda leitura (`normalizeProperty`), são idempotentes e não apagam campos.
- Item antigo com `status: 'sold'` ganha `sale` vazio → "venda sem valor confirmado", **pendente**, fora da base principal até o corretor informar o valor.
- Avaliação sem `engineVersion` é lida como modalidade "Só anunciados" com `depreciationRate` como fator oferta manual: **reproduz o valor calculado na 1.5** (teste em `tests/appraisal.test.js`). Ao salvar, passa a v2 com as mesmas configurações.
- Importação JSON: uma venda nunca é perdida por um backup mais antigo ou sem venda.
- O limite de 20 imóveis do plano gratuito não muda: registrar venda altera o mesmo registro (mesmo `id`).

## 3. Regras de negócio e hierarquia das evidências
1. Vendas efetivadas, comparáveis e documentadas
2. Vendas efetivadas, comparáveis, de fonte identificada
3. Ofertas atuais
4. Ofertas antigas (alerta "capturada há mais de 180 dias")

A hierarquia não substitui a similaridade: a seleção dos comparáveis é do avaliador, que pode excluir e reincluir.

**Motivos de exclusão** (`ISSUE_LABELS`): venda sem valor, pendente (salvo se incluída), sem data, data futura, fora do período, sem área, tipo de área diferente, indisponível, ajuste sem justificativa, exclusão manual.
**Alertas** (não excluem): tipo de área não informado, venda antiga (>180 d), vendido acima do anunciado, condição atípica, oferta antiga, valor homogeneizado.

## 4. Fórmulas
- Valor unitário = valor ÷ área (mesmo tipo de área).
- **Valor estimado = mediana do valor unitário tratado da amostra principal × área do avaliando** (sem área: mediana dos valores totais, com limitação declarada).
- Percentis: interpolação linear entre postos (Hyndman & Fan tipo 7 = PERCENTIL.INC), `report/lib.js#percentile`.
- Faixa de mercado observada = P25 e P75 × área. Não é intervalo de confiança.
- Dispersão = (P75 − P25) ÷ mediana; CV = desvio padrão amostral ÷ média.
- **Fator oferta** = vendido ÷ último anunciado; desconto (%) = 100 × (anunciado − vendido) ÷ anunciado. Exemplo: 350.000 → 320.000 = fator 0,9143, desconto 8,57%.
- Fator por segmento = mediana dos fatores pareados em tipo+cidade → tipo → base toda (primeiro nível com o mínimo de pares). Pendentes não entram. Diferença entre medianas de grupos **não** é usada como fator.
- **Preço estratégico** = fechamento pretendido ÷ (1 − margem esperada). A margem não altera o valor de mercado e nunca incide sobre vendas.
- Reformas da vistoria (com custo) são subtraídas do valor e da faixa.

## 5. Seleção da modalidade (Automática)
| Situação das vendas válidas | Resultado |
|---|---|
| ≥ mínimo (padrão 3) | **Só vendidos** (com alerta se dispersão > 30%) |
| 1 a mínimo−1, com fator oferta fundamentado | **Combinada** (vendas sem fator + ofertas × fator) |
| 1 a mínimo−1, sem fator | **Só anunciados**, vendas como referência complementar, limitação declarada |
| nenhuma | **Só anunciados**, limitação declarada |

Nunca há média automática entre valor das vendas e valor das ofertas.
Critérios (mínimo de vendas, período, dispersão, pares mínimos, incluir pendentes) são **regras internas configuráveis**, não exigências da ABNT.

Exemplo obrigatório (testado): avaliando 60 m²; ofertas 5.500/5.700/5.900; vendas 5.000…5.400 → **R$ 312.000** (vendas); R$ 342.000 só como referência dos preços pedidos; 40 anúncios adicionais não alteram o resultado.

## 6. Componentes
| Arquivo | Papel |
|---|---|
| `shared/property.js` | natureza comercial, `normalizeSale`, `registerSale`, `undoSale`, `pairedOfferFactor`, filtros de vendas, proteção na recaptura |
| `report/valuation-engine.js` | **novo** motor puro: evidências, estatísticas, suficiência, fator oferta, modalidades, estratégia, memória de cálculo, textos |
| `report/appraisal-lib.js` | modelo do laudo sobre o motor; leitura de avaliações antigas; deduplicação que prioriza a venda |
| `report/appraisal-pdf.js` | laudo v2 (só exibe dados do modelo) |
| `shared/csv.js` | **novo** CSV puro (colunas antigas preservadas) |
| `sidepanel/appraisal-panel.js` | painel em etapas; resumo usa `buildAppraisalModel` (= PDF) |
| `sidepanel/app.js` / `index.html` / `styles.css` | `+ Vendido`, diálogo Registrar venda, filtros, cards, tutorial |
| `service-worker.js` | recaptura/verificação não alteram imóvel vendido |
| `report/lib.js`, `client-pdf.js`, `report.js` | estatística de ofertas sem vendas; bloco "Quanto se pede × quanto se paga" |
| `report/selection-lib.js` | seleção para clientes só com imóveis disponíveis |

## 7. Decisões arquiteturais
- Sem banco paralelo: venda é um estado do mesmo imóvel (`status` + `sale`), reaproveitando conjuntos, filtros e deduplicação.
- Uma única função calcula tudo (`runValuation`); painel e PDF não recalculam.
- Dados continuam 100% locais; nada novo é enviado a servidores. O laudo não inclui link, portal, anunciante, endereço nem observações da venda.
- Correção monetária automática (IPCA/INCC) **não** foi implementada, por decisão de regra de negócio.

## 8. Testes
`npm test` → 202 testes (9 arquivos). Novos: `tests/valuation.test.js` (motor, resultados conhecidos), `tests/sales.test.js` (modelo, migração, recaptura, filtros, seleção, CSV); `tests/appraisal.test.js` reescrito (compatibilidade, privacidade, consistência PDF).
Verificado também no navegador com dados de demonstração: lista de vendidos, filtros, resumo da avaliação e laudo.

## 8.1 Fotos enviadas
- `shared/photos.js` (puro) + `sidepanel/photo-utils.js` (redução em canvas, galeria). Chave `propertyPhotos`: `{ id: [dataURL JPEG] }`, separada de `properties` para não regravar imagens a cada salvamento nem ser afetada pela recaptura.
- Capa (1ª foto) aplicada via `withPhotos()` em `getItems` dos painéis → aparece em cards, Seleção e Laudo. Só data URLs de imagem são aceitas.
- Limite: `PLAN_LIMITS.free.photosPerProperty = 1`, `premium = 5`. Fotos acima do limite já salvas não são apagadas se o plano mudar.
- Exclusão de imóvel remove as fotos (`persistItems`); duplicar copia; backup JSON v5 inclui `photos` e a importação mescla traduzindo ids.
- Manifest: `unlimitedStorage` (não gera aviso de permissão).

## 9. Limitações conhecidas
- Homogeneização é manual (fator + justificativa por comparável); não há tabela de fatores automática.
- A verificação "documentada" é declaração do usuário.
- A conformidade com COFECI 1.066/2007, Ato Normativo 001/2011 e NBR 14653 não é declarada; o laudo se apresenta como estudo de apoio, não PTAM.
- Não há armazenamento de PDFs emitidos: a memória preservada é a das configurações salvas da avaliação.
- Fotos enviadas ficam só neste navegador (como o resto da base); o backup JSON as inclui, o que deixa o arquivo maior.

## 10. Impacto em usuários existentes
- Imóveis "Vendido" antigos saem da mediana de preços pedidos dos conjuntos (antes eram misturados) e aparecem como "Valor não confirmado" até o valor ser informado.
- Avaliações salvas abrem com o mesmo valor de antes.
- O CSV ganha colunas no fim; planilhas que leem as 15 primeiras continuam funcionando.
