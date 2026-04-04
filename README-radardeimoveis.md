# Radar de Imóveis

Extensão para corretores de imóveis monitorarem anúncios, organizarem comparáveis por conjunto e analisarem faixa de preço com mediana, P25, P75, mínimo e máximo. A proposta é simples: transformar anúncios acompanhados no dia a dia em uma base comparável prática para follow up, avaliação, captação e leitura de mercado.

## Objetivo do projeto

O Radar de Imóveis foi criado para resolver um problema comum do corretor: acompanhar imóveis anunciados em diferentes momentos, guardar referências relevantes e comparar preços sem depender apenas de memória, prints soltos ou planilhas bagunçadas.

A extensão permite montar uma base própria de comparáveis, separada por conjunto, condomínio, tipologia ou agrupamento definido pelo usuário.

## O que a extensão faz hoje

Atualmente, o projeto já permite:

- cadastrar imóveis manualmente
- registrar link do anúncio, preço, data, status e observações
- organizar imóveis por **conjunto comparável**
- selecionar conjuntos já criados ou cadastrar novos
- editar imóveis já cadastrados
- evitar duplicidade básica por URL
- filtrar imóveis cadastrados
- abrir análise por conjunto clicando no nome do grupo
- visualizar os principais dados estatísticos do comparável:
  - mediana
  - P25
  - P75
  - mínimo
  - máximo
  - faixa de preço
  - quantidade de imóveis comparados
- destacar visualmente se o imóvel está abaixo, dentro ou acima da faixa do conjunto
- acessar um tutorial interno com explicação de uso da ferramenta
- usar a extensão em **Manifest V3**, com interface em **side panel**
- salvar os dados localmente com `chrome.storage`

## O que a extensão não é

O Radar de Imóveis não foi criado, neste momento, para ser:

- um CRM imobiliário completo
- um sistema jurídico de avaliação oficial
- um captador automático massivo
- uma plataforma de automação de atendimento
- um ERP imobiliário

O foco do projeto é claro: **monitorar anúncios e organizar comparáveis de mercado**.

## Como funciona a lógica de comparação

A qualidade da leitura depende diretamente da qualidade do conjunto comparável.

### Conjunto comparável

O campo **conjunto comparável** é o núcleo da extensão. Ele não deve ser usado apenas como nome genérico do condomínio. O ideal é que represente imóveis realmente comparáveis.

Exemplos melhores:

- Cond. Parque Cuiabá · 2Q
- Torre A · 68m² · planta final 03
- Condomínio X · 3 quartos · 82m²

Exemplos ruins:

- apartamento bom
- meu comparável
- condomínio X (quando há várias torres, metragens e plantas muito diferentes)

### Indicadores estatísticos

A análise por conjunto mostra:

- **Mediana:** valor central da amostra, menos sensível a extremos
- **P25:** faixa inferior da distribuição
- **P75:** faixa superior da distribuição
- **Mínimo:** menor preço do grupo
- **Máximo:** maior preço do grupo
- **Faixa:** amplitude de preços observada no comparável

### Leitura por cor

A extensão usa uma leitura visual simples:

- **verde:** abaixo da faixa esperada
- **amarelo:** dentro da média/faixa
- **vermelho:** acima da faixa
- **neutro:** base fraca ou dados insuficientes

## Estrutura atual do projeto

```text
radardeimoveis/
├── manifest.json
├── service-worker.js
├── privacy-policy.html
├── README.md
├── assets/
│   └── logo-jvv-footer.png
├── icons/
│   ├── icon-16.png
│   ├── icon-32.png
│   ├── icon-48.png
│   └── icon-128.png
├── sidepanel/
│   ├── index.html
│   ├── styles.css
│   └── app.js
└── docs/
    ├── CHANGELOG.md
    ├── PROJECT_STATE.md
    ├── PRIVACY.md
    ├── PRIVACY_FORM_CWS.txt
    ├── PUBLISH_CHECKLIST.md
    └── STORE_LISTING.md
```

## Tecnologias e base técnica

- **Chrome Extension - Manifest V3**
- **Side Panel API** para interface principal
- **Service Worker** para ciclo de vida da extensão
- **HTML, CSS e JavaScript puro**
- **chrome.storage** para persistência local dos dados

## Privacidade

A extensão foi desenhada para funcionar, neste momento, com foco em armazenamento local e uso direto pelo corretor.

O projeto inclui uma página de política de privacidade em:

- `privacy-policy.html`

Para publicação na Chrome Web Store, essa página deve ser publicada em URL pública. Neste repositório, a ideia é servir essa política via **GitHub Pages**.

Exemplo de URL esperada após publicação:

`https://devjoaovictor1984.github.io/radardeimoveis/privacy-policy.html`

## Como instalar localmente para testes

1. Baixe ou clone este repositório.
2. Acesse `chrome://extensions/` no Google Chrome.
3. Ative o **Modo do desenvolvedor**.
4. Clique em **Carregar sem compactação**.
5. Selecione a pasta raiz do projeto.
6. Abra o side panel da extensão e teste o fluxo.

## Como publicar a política no GitHub Pages

1. Suba este repositório no GitHub.
2. Vá em **Settings** do repositório.
3. Acesse **Pages**.
4. Em **Build and deployment**, selecione a branch principal e a pasta raiz.
5. Salve.
6. Aguarde o GitHub Pages publicar o site.
7. Confirme que a política abre em URL pública.

## Como preparar para a Chrome Web Store

Antes de publicar na loja, revise:

- nome final da extensão
- descrição curta
- descrição longa
- screenshots
- bloco promocional pequeno
- bloco promocional de letreiro
- política de privacidade publicada em URL pública
- justificativa das permissões
- verificação de que não há código remoto

## Permissões e conformidade

O projeto foi montado com foco em permissões mínimas e propósito único.

Permissões principais atualmente usadas:

- `storage`
- `sidePanel`

A extensão não deve depender de código remoto para passar com mais segurança pela revisão da Chrome Web Store.

## Fluxo de uso recomendado

1. Cadastre um imóvel.
2. Defina corretamente o conjunto comparável.
3. Preencha tipologia, padrão ou características relevantes.
4. Salve o imóvel.
5. Cadastre mais imóveis do mesmo comparável.
6. Clique no nome do conjunto para abrir a análise.
7. Use mediana, P25, P75, mínimo, máximo e faixa como apoio operacional.

## Limitações atuais

Nem tudo está resolvido ainda. Os principais pontos pendentes são:

- falta gestão avançada dos conjuntos comparáveis
- ainda não existe fusão/renomeação de grupos duplicados
- ainda não há análise por **preço por m²**
- ainda não há histórico robusto de alteração de preço
- a qualidade da análise depende muito da disciplina no cadastro

## Roadmap / próximas versões

Recursos planejados:

- preço por m²
- mediana por preço por m²
- gestão avançada de conjuntos
- renomear, unificar e excluir grupos
- filtros mais inteligentes
- histórico de alteração de preço
- score de comparabilidade
- dashboard mais completo
- melhoria da captura de dados
- análises mais defensáveis por tipologia e metragem

## Sobre a identidade do projeto

Rodapé interno da extensão:

**Criado pela: AGÊNCIA JVV**  
`https://joaovictorvieira.com.br`

## Observação importante

Se este repositório for publicado publicamente, revise antes qualquer arquivo temporário, material de teste ou conteúdo que não deva ir para produção.

Nunca suba chaves privadas, tokens, credenciais ou arquivos sensíveis.

## Licença

Licença ainda não definida.

---

Se você é corretor e quer uma forma mais prática de acompanhar anúncios e organizar comparáveis sem transformar isso em um sistema gigante e confuso, o Radar de Imóveis foi criado exatamente para isso.
