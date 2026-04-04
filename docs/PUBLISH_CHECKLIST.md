# Checklist de publicação — Radar de Imóveis

## Técnico
- [x] Manifest V3
- [x] Side panel configurado
- [x] Permissões mínimas (`storage`, `sidePanel`)
- [x] Ícones da extensão definidos
- [x] Sem dependência de backend
- [x] Sem script remoto
- [x] Dados mantidos localmente no navegador
- [x] Política de privacidade dentro do projeto
- [x] Estrutura preparada para GitHub Pages

## Conteúdo para a listagem
- [x] Descrição curta base em `docs/STORE_LISTING.md`
- [x] Descrição completa base em `docs/STORE_LISTING.md`
- [x] Assets da loja em `store-assets/`
- [ ] Revisar categoria e idioma da listagem
- [ ] Ativar o GitHub Pages e validar a URL da política

## Validação manual antes do upload
- [ ] Criar imóvel
- [ ] Editar imóvel
- [ ] Criar novo conjunto
- [ ] Selecionar conjunto existente
- [ ] Clicar no conjunto e abrir a análise comparável
- [ ] Verificar bloqueio de duplicidade por URL
- [ ] Testar abertura pelo ícone da extensão
- [ ] Confirmar tutorial “Como funciona”

## GitHub Pages
1. Subir todo o conteúdo na raiz do repositório
2. Ativar **Settings > Pages**
3. Escolher `main` + `/ (root)`
4. Validar:
   - https://devjoaovictor1984.github.io/radardeimoveis/
   - https://devjoaovictor1984.github.io/radardeimoveis/privacy-policy.html

## Empacotamento para a Chrome Web Store
1. Testar a pasta descompactada no Chrome
2. Confirmar funcionamento do side panel
3. Compactar a pasta da extensão em ZIP
4. Subir o ZIP no painel da Chrome Web Store
5. Preencher a aba de privacidade com base em `docs/PRIVACY_FORM_CWS.txt`

## Arquivos de apoio
- `README.md` → visão geral do projeto
- `index.html` → página inicial para GitHub Pages
- `privacy-policy.html` → política pública
- `docs/PRIVACY_FORM_CWS.txt` → respostas base do formulário de privacidade
- `store-assets/` → capturas e blocos promocionais da loja
