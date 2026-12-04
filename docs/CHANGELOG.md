## Próxima — v1.7.2 · Cancelar laudo, gráfico novo e "saiu do ar" (não publicada)
- **gráfico do conjunto refeito** (`shared/group-chart.js` + `sidepanel/group-chart-view.js`): no lugar das linhas emaranhadas, (1) "Onde está cada imóvel" — R$/m² de cada imóvel em faixas Anúncios / Vendidos / Fora do ar, com mediana e faixa central (P25–P75) dos anúncios, anúncios repetidos viram um ponto, toque mostra o imóvel e o link; (2) "Quem mexeu no preço" — primeiro preço → atual, % e dias no ar; (3) mediana do m² mês a mês quando há 3+ meses de histórico; tabela acessível; cores validadas (azul / verde-água / anel cinza)
- **Verificar detecta anúncio que saiu do ar** (`shared/verify.js`): antes, portal que redireciona para a busca contava como "erro" e o imóvel seguia na mediana. Agora: página diz que saiu ou redirecionou para fora do anúncio → **Saiu do ar** na hora; mesma URL sem anúncio → "a confirmar", vira Saiu do ar só na 2ª verificação seguida; captcha/login/layout desconhecido → não muda nada; anúncio que volta ao ar volta a Ativo
- **preço lido dos dados estruturados da página** (schema.org `offers.price`): OLX, VivaReal, Zap e Chaves na Mão mudaram o layout e os seletores antigos não achavam mais o preço (verificação dava "erro" em quase tudo); OLX nem reconhecia a página como anúncio (risco de marcar "saiu do ar" um anúncio no ar). Seletores antigos ficam como reserva; Imovelweb segue pelos seletores. Testado em anúncios reais dos 5 portais (03/12/2026)
- oferta marcada como `SoldOut`/`Discontinued`/`OutOfStock` no schema conta como página de anúncio indisponível
- erro da verificação agora guarda o motivo (preço não encontrado / página não respondeu / demorou / captcha); passe o mouse em "⚠ N erros" para ver; corrigido "saiuram" → "saíram"
- nada é excluído automaticamente: "Saiu do ar" já fica fora da mediana; no fim da verificação, **Revisar** (e o botão **🧹 N fora do ar** no card do conjunto) lista cada um com **Vendido / Excluir / Manter** e "Excluir todos"
- status `removed` agora aparece como **"Saiu do ar"** no painel e no guia
- testes: 303 → 323 (`tests/group-chart.test.js`, `tests/verify.test.js`); corrigido teste de `daysSince` que falhava à noite (usava data UTC)
- **admin: "Laudos emitidos"** — busca pelo número (RI-XXXX-XXXX) e mostra imóvel, valor, profissional, conta, plano e data; botão **Cancelar laudo** (motivo opcional) e **Reativar laudo**
- cancelar não apaga: `reports/{id}.revoked = true` + `revokedAt`; a verificação pública (`/v/`) mostra "Laudo cancelado" com a data; reativar volta a "Laudo autêntico" e remove `revokedAt`
- o motivo fica em `report_notes/{id}`, só admin lê (o laudo em `reports/` é público); crédito gratuito usado não volta
- extensão: ao gerar de novo um laudo cujo número foi cancelado, emite um número novo em vez de reaproveitar o cancelado
- regras: update de `reports` pelo admin só em `revoked`/`revokedAt`; nova coleção `report_notes` (**precisa publicar**: `firebase deploy --only firestore:rules`)
- **o próprio emissor cancela o laudo dele**: no painel de avaliação, "Laudo RI-… emitido em … · Cancelar laudo" (motivo opcional, sem volta); reativar continua só com o admin; o admin vê "Cancelado pelo próprio emissor"; crédito gratuito não volta
- regras: emissor só muda `revoked` false→true (+ `revokedAt` = hora do servidor) no laudo com `uid` dele, e só grava a nota no mesmo commit do cancelamento
- `tests-rules`: 55 cenários no emulador (inclui exclusão de usuário e cancelamento pelo admin e pelo emissor), todos ok

## 2026-12-03 — v1.7.1 · Excluir usuário, backup completo e guia de uso
- **admin: botão Excluir** no usuário — apaga `users/{uid}` e libera o CPF (`cpf_index/{hash}`) no mesmo commit; laudos emitidos continuam verificáveis; não aparece para a própria conta nem para outros admins (regras do Firestore impõem o mesmo); avisa se há assinatura ativa no Mercado Pago
- regras: `allow delete` em `users` só para admin, nunca a própria conta nem outro admin (**publicado em 2026-12-03**)
- mensagem ao vincular CPF de outra conta: **"CPF já cadastrado."**
- **backup JSON completo (v6)**: além de imóveis, conjuntos e fotos, leva **Seleções salvas, Avaliações salvas e a marca**; a importação mescla (nada é apagado, o mesmo documento fica com o `updatedAt` mais recente, ids de imóveis traduzidos quando casam por link) e a marca só entra se o navegador ainda não tiver uma (`shared/backup.js`)
- link **"Como usar esta ferramenta ↗"** abaixo do nome no painel → guia interativo `https://radar-de-imoveis.web.app/como-usar/` (`public/como-usar/index.html`, no Hosting): objetivo, quando usar, passo a passo, como preencher, dicas e Free × Premium de cada ferramenta, mais a seção de dados e backup
- testes: 292 → 303 (`tests/backup.test.js`); `tests-rules` ganhou os cenários de exclusão (requer Java)

## 2026-12-02 — v1.7.0 · Free verificado (CPF) e laudos numerados
- **Free verificado**: login Google + CPF válido e único libera **3 laudos de avaliação completos** (todos os comparáveis, PDF com marca d'água "Versão gratuita"); 1 CPF = 1 conta
- crédito guardado no Firestore e imposto pelas **regras do Firestore** (sem Cloud Functions): desinstalar/reinstalar não devolve crédito; contador só sobe +1 junto com a criação do laudo
- CPF nunca sai do navegador: só o hash SHA-256 e os 2 últimos dígitos; modal com consentimento LGPD
- reemitir o laudo do **mesmo imóvel** não gasta outro crédito
- **laudos numerados** (RI-XXXX-XXXX) com **QR code** e página pública de verificação `/v/` no Hosting; Premium também recebe número
- aviso de créditos no topo do painel e no passo de emissão; botão "Emitir laudo (usa 1 crédito)" com confirmação
- admin: CPF verificado e laudos usados por usuário, botão **+1 laudo** (cortesia)
- regras: atualização do próprio perfil passa a ser por lista de permissão (email, displayName, lastSeenAt); criação do usuário não aceita campos extras
- política de privacidade atualizada (login, CPF, laudos verificáveis)
- testes: 222 → 247 (`tests/trial.test.js`) + `npm run test:rules` (emulador, requer Java)
- ver `docs/FREE-VERIFICADO.md`
- **Premium automático (Mercado Pago)**: pagou → premium na hora (webhook); cancelou/pausou → premium até o fim do período pago; cobrança não entrou → free após 5 dias; estorno → free na hora
- conferência diária (`reconcilePlans`, 04:00) reconsulta todas as assinaturas no MP: webhook perdido se corrige em até 24 h
- admin (extensão e `/admin`): controle **AUTO · PREMIUM · FREE** por usuário; o manual vence o pagamento até voltar para AUTO; status em texto ("Pago no MP · próxima cobrança…")
- `/admin`: lista de **pagamentos sem conta vinculada** com botão Vincular
- checkout corrigido (não exige mais `card_token_id`); preço lido do plano no MP
- webhook sem deduplicação por chave (perdia "autorizada → cancelada" da mesma assinatura)
- `BACKEND_ENABLED = true`, permissão `radar-de-imoveis.web.app` no manifest, rewrites no `firebase.json`; **requer as functions publicadas** (plano Blaze), ver `functions/README.md`
- testes: 247 → 278 (`tests/plan-automation.test.js`) → 289 (`tests/worker.test.js`)
- backend no **Cloudflare Worker** (`worker/`), Firebase segue no Spark; ver `worker/README.md`
- login com Google abre a tela **"Escolha uma conta"** (qualquer conta, não só a do perfil do Chrome); cai no login antigo se a tela falhar. Cliente Web OAuth com redirect `https://bclmnbflflgjhhhflcafdchjdmkdimmm.chromiumapp.org/`
- "Ser Premium" sem login agora pede o login com Google primeiro e abre o checkout já vinculado à conta (não depende mais do e-mail do Mercado Pago)

## 2026-11-28 — v1.6.1 · Depreciação dos anúncios na avaliação
- campo **Depreciação dos anúncios (%)** em destaque no passo 2 da avaliação: reduz só os preços anunciados (preço e R$/m² × (1 − %)); vendas efetivadas nunca são depreciadas
- cards de anúncio (painel e laudo): **valor e R$/m² depreciados em destaque**, anunciado em letra pequena embaixo
- resumo e laudo: **mediana depreciada em destaque** e mediana normal pequena embaixo; com vendas suficientes, os anúncios depreciados aparecem como referência complementar
- preço estratégico de anúncio: sem vendas pareadas, a margem padrão passa a ser a própria depreciação informada
- **capa do laudo**: destaque para quem recebe ("Preparado para") e quem elaborou ("Elaborado por", com CRECI e empresa), com o volume do trabalho — imóveis analisados, vendas efetivadas, anúncios, comparáveis no cálculo final, bairros pesquisados — e data de referência, período dos dados, metodologia e emissão
- testes: 213 → 222 (`tests/depreciation.test.js` e capa do laudo)

## 2026-11-27 — v1.6.0 · Imóveis vendidos como base da avaliação
- **Imóveis vendidos**: botão `+ Vendido` (reaproveita o cadastro manual, sem exigir link) e ação `✓$ Registrar venda` nos cards de anúncios capturados — valor efetivo, data, fonte, situação (documentada / fonte identificada / pendente), condição de pagamento, mobília, permuta, bens à parte e observações
- registrar venda preserva preço inicial, histórico de preços, último anunciado, captura, fotos, características e link; recaptura e verificação automática **não sobrescrevem** a venda; "Desfazer venda" guarda a venda no histórico
- filtro rápido **Todos | Anunciados | Vendidos** com cores (azul anunciado, verde vendido, amarelo pendente, cinza indisponível); filtros de vendas por período (30/90/180 dias, 12 meses, personalizado), verificação e fonte; ordenação "Vendas recentes"; filtro de R$/m²
- **novo motor de avaliação** (`report/valuation-engine.js`): modalidades Automática (recomendada), Só vendidos, Só anunciados e Combinada; estatísticas separadas de vendas e ofertas; suficiência amostral com regras internas configuráveis; fator oferta pareado por segmento (vendido ÷ último anunciado), nunca aplicado a vendas; equivalência de tipos de área; exclusão/reinclusão de comparáveis; ajustes de homogeneização só com justificativa
- **laudo** reescrito: valor de mercado estimado, faixa de mercado observada (P25–P75, não é intervalo de confiança), referência dos preços pedidos, preço estratégico de anúncio (fechamento ÷ (1 − margem)), estatísticas separadas, comparáveis vendidos × em oferta, fatores aplicados, memória de cálculo, alertas, limitações, CRECI e data de referência; texto metodológico conforme a modalidade; não se declara PTAM
- painel de avaliação reorganizado em etapas (progressive disclosure) com resumo ao vivo calculado pela mesma função do PDF
- conjuntos e estudo de mercado: vendas **saem** da mediana de preços pedidos e ganham bloco próprio "Quanto se pede × quanto se paga"
- seleção para clientes mostra só imóveis disponíveis (vendidos/retirados ficam fora)
- CSV: 9 colunas novas no fim (natureza, valor anunciado, valor vendido, data, fonte, verificação, valor unitário, fator oferta, tipo de área); as 15 antigas mantêm a ordem
- migração automática e idempotente: "Vendido" antigo vira venda **sem valor confirmado** (não presume o último anunciado); avaliações antigas abrem como "Só anunciados" com a depreciação como fator manual — mesmo valor de antes
- visual: cabeçalho fixo, controles segmentados, foco acessível, cards com cor por natureza
- **fotos dos imóveis**: galeria no cadastro (`+ Anúncio`, `+ Vendido`, Editar) e no diálogo Registrar venda; fotos reduzidas para JPEG ≤1024 px, primeira = capa nos cards, Seleção para Cliente e Laudo; gratuito 1 foto (capa) por imóvel, Premium até 5; ficam em chave própria (`propertyPhotos`), entram no backup JSON e saem junto quando o imóvel é excluído; permissão `unlimitedStorage` (sem aviso ao usuário) para não esbarrar nos 10 MB
- corrigido: a recaptura de um anúncio já salvo trocava o `id` do imóvel — o comparável sumia de avaliações e seleções salvas ("excluído da base")
- corrigido: `formatCurrency(null)` exibia "R$ 0"
- testes: 143 → 202 (motor, vendas, migração, CSV, laudo); ver `docs/AVALIACAO-VENDAS.md`

## 2026-10-27 — v1.5.0
- novo **Laudo de avaliação**: cadastro do imóvel avaliado (foto, área, quartos, valor pretendido), escolha dos comparáveis e página do proprietário com valor sugerido (mediana do R$/m² × área − depreciação)
- faixa sugerida (com os mesmos descontos) e faixa dos anúncios; valor pretendido classificado pela faixa sugerida
- apontamentos da vistoria (com custo = desconto no valor; sem custo = ponto de atenção) e campo de observações importantes
- comparáveis sem área: aviso no painel/laudo e campo para informar o m² direto no painel
- plano gratuito: prévia com 3 comparáveis e sem salvar PDF
- corrigido: rua com número (ImovelWeb) era lida como bairro/cidade e aparecia no PDF do cliente

## 2026-04-07 — v1.0.9
- adicionado capturador da listagem do ZAP Imóveis
- incluído botão `Salvar no Radar` nos cards do ZAP
- captura padronizada com link, título, preço, localização e detalhes disponíveis no card
- mantido o mesmo fluxo do side panel já usado por OLX, Viva Real e Chaves na Mão

# Changelog — Radar de Imóveis

## 1.0.6
- refatoração do pacote para subida em repositório GitHub
- inclusão de `index.html` para GitHub Pages
- atualização da política de privacidade para URL do GitHub Pages
- README reescrito com documentação mais completa
- inclusão da pasta `store-assets/` com materiais da Chrome Web Store
- atualização dos documentos de privacidade, checklist e store listing

## 1.0.5 - Política de privacidade embutida no projeto
- adicionado o arquivo `privacy-policy.html` na raiz do projeto para facilitar hospedagem em domínio próprio
- adicionado `docs/PRIVACY_FORM_CWS.txt` com o texto pronto para o formulário da Chrome Web Store
- documentação de publicação atualizada para apontar explicitamente para o arquivo HTML da política
- versionamento ajustado para refletir a build com política incluída no pacote

## 1.0.4 - Troca de ícones para publicação
- substituídos os ícones da extensão (16, 32, 48 e 128) por novo ícone fornecido pelo usuário
- mantida a logo da AGÊNCIA JVV apenas no rodapé interno da interface
- versionamento ajustado para refletir nova build pronta para teste/publicação

## 1.0.3
- tutorial refeito em cards empilhados, com número acima, título e descrição mais legíveis
- tutorial expandido para explicar mediana, P25, P75, mínimo, máximo e faixa
- remoção do bloco visual de exportar/importar JSON e apagar tudo da interface principal
- bind de import/export tornado opcional no JavaScript para evitar erro quando os elementos não estiverem na tela

# Changelog — Radar de Imóveis

## 2026-04-04 — v1.0.2

### Alterado
- Adicionado botão **Como funciona** ao lado de **+ Novo imóvel**.
- Criado painel/tutorial interno com explicação item por item do fluxo da extensão.
- Reforçada a explicação operacional sobre conjunto comparável, leitura de amostra e interpretação das cores.
- As tags de comparação foram recalibradas para leitura visual mais útil:
  - **verde** = abaixo da faixa
  - **amarelo** = na média
  - **vermelho** = acima da faixa
  - **neutro** = base fraca / pouca amostra
- O box de comparativo agora recebe cor de fundo e borda conforme a leitura do preço.
- A lista interna dos imóveis do conjunto também passou a mostrar tag colorida e borda lateral conforme a classificação.

### Motivo
- Faltava um guia rápido dentro do produto.
- A leitura anterior estava funcional, mas visualmente fraca para decisão rápida do corretor.
- A nova convenção de cores facilita a interpretação operacional sem obrigar o usuário a ler todo o texto de apoio.

### Impacto
- Uso mais intuitivo para primeiro acesso.
- Melhor leitura visual dos anúncios fora da faixa.
- Menos atrito para publicação e onboarding inicial.

## 2026-04-04 — v1.0.1

### Corrigido
- Grupos com apenas **1 imóvel** agora também aparecem na área de análise. Antes, grupos novos sumiam porque a renderização exigia pelo menos 2 itens.

### Alterado
- O nome do **conjunto comparável** nos cards virou botão clicável.
- Ao clicar no conjunto do card, a interface rola para a área de análise do grupo correspondente.
- A seção de conjuntos passou a manter um **grupo selecionado** com destaque visual.
- Adicionado painel de detalhe do grupo com:
  - mediana
  - P25
  - P75
  - mínimo
  - máximo
  - faixa de preço
  - lista dos imóveis daquele conjunto
  - atalho para editar ou abrir o anúncio original
- O box de comparativo dentro do card agora também aparece para grupos com 1 item, mas com aviso de amostra insuficiente.

### Motivo
- O conjunto não pode ser apenas um campo de cadastro. Ele precisa virar ponto de navegação e leitura estatística.
- Um grupo novo, com 1 único imóvel, continua sendo útil para rastreamento, mesmo sem base madura para inferência forte.

### Impacto
- Fluxo mais coerente para corretor: salvar -> localizar grupo -> abrir análise.
- Menos sensação de “cadastrei e sumiu”.
- Base comparável mais auditável por conjunto.

## 2026-04-04 — v1.0.0

### Alterado
- Removido o texto de cabeçalho com marca de build local.
- Adicionado rodapé de produção com logo e link da **AGÊNCIA JVV**.
- Ícones da extensão refeitos a partir da logo oficial.
- Manifest atualizado para `1.0.0` com `homepage_url` e `default_icon`.
- Service worker reforçado para configurar side panel no startup e inicializar também o catálogo de conjuntos.
- Cadastro passou a bloquear duplicidade óbvia por URL normalizada.
- Incluída documentação de publicação e privacidade.

### Motivo
- O pacote precisava deixar de parecer build de teste.
- A publicação exige identidade visual consistente, versão estável e documentação mínima.
- Duplicidade por link é ruído operacional e degrada a base comparável.

### Impacto
- Pacote mais limpo para distribuição.
- Menos risco de base poluída por registros repetidos.
- Material interno pronto para continuidade e preparação da listagem.

### Risco ainda aberto
- Ainda não existe gestão dedicada do catálogo de conjuntos.
- A leitura estatística continua por preço total, não por preço/m².

## 2026-04-06 · v1.0.7
- Adicionado capturador na listagem do Viva Real (`content/vivareal.js`).
- Botão `Salvar no Radar` agora aparece nos cards do Viva Real e envia o imóvel para revisão no side panel.
- Captura inicial inclui link, título, preço, localização, rua, tipologia e sugestão de conjunto quando houver padrão reconhecível no texto.

## 2026-04-07 · v1.0.8
- Adicionado capturador na listagem do Chaves na Mão (`content/chavesnamao.js`).
- Botão `Salvar no Radar` agora aparece nos cards do Chaves na Mão e envia o imóvel para revisão no side panel.
- Captura inicial inclui link, título, preço, localização, área, quartos, banheiros, vagas e informação de condomínio quando ela estiver visível no card.

