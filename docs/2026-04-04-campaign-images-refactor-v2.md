# Patch — refatoração das imagens de campanha v2

## Causa real
O upload estava salvando o arquivo corretamente no disco, mas a interface pública e a prévia do formulário estavam inconsistentes.

### Problemas encontrados
1. O valor salvo em `cover_image` geralmente fica assim:
   - `campaigns/arquivo.webp`
   Isso é um caminho interno, não uma URL pública pronta.

2. A rota pública `campaign.asset` não estava registrada no `routes/web.php`,
   embora o model `Campaign` já estivesse preparado para usá-la.

3. Algumas views ainda usavam o valor cru de `cover_image` em vez de `coverImageUrl()`.

4. A prévia do formulário do lojista usava `cover_image` como se fosse `src` válido,
   então ao editar uma campanha a imagem quebrava no preview.

## O que este patch faz
- registra a rota `campaign.asset`
- corrige a prévia do formulário do lojista
- separa no form:
  - `coverImageValue` = valor cru salvo no banco
  - `coverImage` = URL resolvida para exibição
- faz a página pública da campanha usar `coverImageUrl()`
- faz a página do cupom do usuário usar `coverImageUrl()`
- adiciona normalização de caminho no JS da prévia

## Resultado esperado
- ao editar campanha, a imagem existente deve aparecer na prévia
- após salvar upload, a imagem deve aparecer na home
- após salvar upload, a imagem deve aparecer na página da campanha
- após salvar upload, a imagem deve aparecer na página do cupom do usuário
