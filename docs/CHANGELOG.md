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

