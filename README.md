# Radar de Imóveis

Extensão Chrome em **Manifest V3** criada para corretores de imóveis que precisam **monitorar anúncios, organizar comparáveis e analisar faixa de preço** sem depender de CRM pesado, planilhas dispersas ou memória solta.

## Visão geral

O **Radar de Imóveis** foi pensado como uma ferramenta objetiva de apoio comercial e analítico.

Ele permite registrar imóveis manualmente, agrupar anúncios por **conjunto comparável** e abrir uma leitura estatística simples daquele grupo para apoiar:

- follow up
- captação
- avaliação comercial
- monitoramento de mercado
- comparação entre ofertas semelhantes

O foco do projeto não é virar um CRM completo. O foco é ser uma ferramenta prática de **base comparável local**, rápida de usar e fácil de manter.

## O que a extensão faz hoje

### Cadastro e organização
- cadastro manual de imóveis
- edição de imóveis já cadastrados
- exclusão de registros
- controle de status
- bloqueio básico de duplicidade por URL normalizada
- organização por **conjunto comparável**
- catálogo persistente de conjuntos
- seleção de conjunto existente por dropdown
- criação de novo conjunto no próprio formulário

### Análise comparável
- botão/chip do conjunto no card do imóvel
- abertura da análise do grupo ao clicar no conjunto
- mediana por conjunto
- P25 por conjunto
- P75 por conjunto
- mínimo
- máximo
- faixa de preço
- contagem de itens comparados
- alertas visuais por cor para leitura rápida da posição do imóvel na faixa

### Experiência de uso
- side panel em Manifest V3
- interface enxuta para uso no Chrome
- tutorial interno **Como funciona**
- filtros e busca
- paginação
- cards compactos com detalhe expandido
- identidade visual pronta para publicação
- ícones da extensão gerados nos tamanhos exigidos

## O que a extensão não é neste momento

O projeto **não** é, por enquanto:

- CRM completo
- sistema de funil de leads
- automação pesada de portais
- scraper massivo
- plataforma de laudo técnico oficial
- sistema de gestão imobiliária completa

Essa delimitação é proposital. Ajuda a manter o produto simples, útil e coerente com a proposta da Chrome Web Store.

## Conceito central: conjunto comparável

O ponto mais importante da extensão é o **conjunto comparável**.

A análise só faz sentido quando o usuário agrupa imóveis realmente parecidos. Em muitos casos, não basta colocar apenas o nome genérico do condomínio. O ideal é que o conjunto represente imóveis comparáveis de verdade, considerando critérios como:

- condomínio
- torre
- tipologia
- faixa de metragem
- planta
- padrão do imóvel

Quanto melhor a definição do conjunto, melhor a mediana e melhor a leitura da faixa.

## O que significam os dados da análise

### Mediana
É o valor central da amostra. Costuma ser mais resistente a distorções do que uma média simples.

### P25
É o primeiro quartil. Ajuda a visualizar a faixa inferior da base comparável.

### P75
É o terceiro quartil. Ajuda a visualizar a faixa superior da base comparável.

### Mínimo
Menor valor registrado dentro daquele conjunto.

### Máximo
Maior valor registrado dentro daquele conjunto.

### Faixa
É a leitura da amplitude observada dentro da base cadastrada para aquele grupo.

## Leitura visual por cores

A interface usa tags para facilitar a leitura rápida:

- **verde**: abaixo da faixa observada
- **amarelo**: dentro da faixa / região média
- **vermelho**: acima da faixa observada
- **neutro**: base fraca ou amostra pequena

Essas cores servem como apoio visual. Elas não substituem julgamento comercial nem avaliação técnica.

## Estrutura do projeto

```text
radardeimoveis/
├── manifest.json
├── service-worker.js
├── privacy-policy.html
├── index.html
├── README.md
├── .gitignore
├── icons/
├── sidepanel/
│   ├── index.html
│   ├── app.js
│   └── styles.css
├── assets/
│   └── logo-jvv-footer.png
├── docs/
│   ├── CHANGELOG.md
│   ├── PROJECT_STATE.md
│   ├── PRIVACY.md
│   ├── PRIVACY_FORM_CWS.txt
│   ├── PUBLISH_CHECKLIST.md
│   └── STORE_LISTING.md
└── store-assets/
    ├── screenshot-1-1280x800.png
    ├── screenshot-2-1280x800.png
    ├── promo-small-440x280.png
    └── promo-marquee-1400x560.png
```

## Tecnologias e base técnica

- **Chrome Extension Manifest V3**
- **Side Panel API**
- **chrome.storage.local**
- HTML, CSS e JavaScript puro
- sem backend obrigatório
- sem login
- sem sincronização externa
- sem código remoto

## Instalação local para teste

1. Abra `chrome://extensions`
2. Ative **Modo do desenvolvedor**
3. Clique em **Carregar sem compactação**
4. Selecione a pasta do projeto
5. Abra a extensão no Chrome
6. Teste cadastro, edição, grupos e leitura comparável

## Repositório oficial

Repositório:
https://github.com/devjoaovictor1984/radardeimoveis

## GitHub Pages

Este projeto já está preparado para hospedar a política de privacidade no GitHub Pages.

### URL pública prevista da política
https://devjoaovictor1984.github.io/radardeimoveis/privacy-policy.html

### URL raiz prevista do projeto no Pages
https://devjoaovictor1984.github.io/radardeimoveis/

Para publicar no GitHub Pages:

1. Suba o conteúdo deste projeto na raiz do repositório `radardeimoveis`
2. No GitHub, abra **Settings > Pages**
3. Em **Build and deployment**, escolha:
   - **Source**: Deploy from a branch
   - **Branch**: `main`
   - **Folder**: `/ (root)`
4. Salve
5. Aguarde a publicação
6. Confirme se a política abre corretamente na URL acima

## Publicação na Chrome Web Store

Antes de enviar a extensão:

1. revise o `manifest.json`
2. valide os ícones
3. teste a extensão carregada sem compactação
4. use os materiais de `store-assets/`
5. use o conteúdo de `docs/STORE_LISTING.md`
6. use o formulário de `docs/PRIVACY_FORM_CWS.txt`
7. confirme se a política pública já está funcionando em:
   - `https://devjoaovictor1984.github.io/radardeimoveis/privacy-policy.html`

## Privacidade

A política de privacidade deste projeto está em dois lugares:

- arquivo fonte no repositório: `privacy-policy.html`
- documentação resumida: `docs/PRIVACY.md`

Na versão atual da extensão:

- os dados ficam localmente no navegador
- não há criação de conta
- não há login
- não há envio automático da base para servidor externo
- não há venda ou compartilhamento automático de dados com terceiros

## Limitações atuais

Hoje ainda existem limitações importantes:

- ainda não há gestão avançada de conjuntos para renomear, fundir ou limpar duplicados
- ainda não há preço por m²
- a qualidade da análise depende fortemente da disciplina do cadastro
- a base estatística é local e depende do uso correto pelo próprio corretor

## Roadmap previsto

Próximos passos mais coerentes para o produto:

1. gestão de conjuntos
   - renomear
   - mesclar
   - excluir
2. preço por m²
3. comparável mais refinado por tipologia e metragem
4. dashboard com leitura mais forte de desvios
5. histórico mais sólido de preço
6. captura assistida de dados sem ampliar permissões além do necessário

## Branding

Rodapé interno da extensão:
- **Criado pela: AGÊNCIA JVV**
- link: `https://joaovictorvieira.com.br`

## Observação final

A presença da política dentro do repositório ajuda na manutenção, mas **não substitui** a necessidade de a política estar publicada em URL pública para a Chrome Web Store.

Enquanto o GitHub Pages não estiver ativo e funcional, a submissão ainda fica incompleta.
