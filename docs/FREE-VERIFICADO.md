# Free verificado (CPF) e laudos numerados

## Regra de negócio

| Nível | Requisito | O que libera |
|---|---|---|
| Visitante | Só instalou | Captura, lista, prévias (como sempre) |
| Free verificado | Login Google + CPF válido e **único** | **3 laudos de avaliação completos na vida da conta**, PDF com marca d'água "Versão gratuita" |
| Premium | Assinatura | Tudo ilimitado, PDF sem marca d'água, com a marca do corretor |

- **1 CPF = 1 conta.** Criar outro Gmail não dá crédito novo: o CPF já está vinculado.
- **O crédito fica no servidor** (`users/{uid}.trialUsed` no Firestore). Desinstalar e reinstalar a extensão não devolve nada.
- **1 crédito = 1 imóvel avaliado.** Reemitir o laudo do mesmo imóvel (mesmo título, tipo, bairro, cidade, condomínio, área e quartos) não gasta outro crédito, mesmo trocando os comparáveis.
- **Todo laudo emitido (free ou Premium) recebe um número** `RI-XXXX-XXXX` e um QR code. Quem recebe confere em `https://radar-de-imoveis.web.app/v/RI-XXXX-XXXX`.
- O limite padrão é `PLAN_LIMITS.free.trialReports` (`firebase/config.js`) **e** `TRIAL_DEFAULT_LIMIT()` (`firestore.rules`). Os dois precisam bater: um teste confere.

## Como é imposto (sem Cloud Functions)

Tudo funciona no plano gratuito do Firebase (Spark). Quem garante a regra são as **regras do Firestore**, e não o código da extensão:

| Operação | Commit atômico | O que as regras exigem |
|---|---|---|
| Vincular CPF | cria `cpf_index/{sha256}` + grava `cpfHash` no usuário | conta sem CPF ainda; índice novo (se já existe = CPF de outra conta → recusa) |
| Emitir laudo grátis | cria `reports/{id}` (kind `trial`) + `trialUsed + 1` | CPF vinculado; `trialUsed < trialLimit`; incremento exatamente +1; o laudo e o +1 no mesmo commit |
| Emitir laudo Premium | cria `reports/{id}` (kind `premium`) | `plan == 'premium'` |
| Verificar laudo | `get reports/{id}` sem login | público só por número; `list` bloqueado |

O usuário **não consegue** mudar `plan`, `role`, `trialUsed`, `trialLimit` ou `cpfHash` por conta própria. A atualização de perfil agora é por lista de permissão (`email`, `displayName`, `lastSeenAt`).

### Limite honesto

A extensão roda no navegador. Alguém com conhecimento técnico pode modificar o código local e imprimir uma prévia. O que essa pessoa **não consegue** é gerar um número de laudo válido: o PDF "pirata" não passa na página de verificação. Por isso o número e o QR são o selo de autenticidade do produto.

O CPF é validado pelos dígitos verificadores. Isso não prova que o CPF pertence à pessoa: um CPF "gerado" passa. Se o abuso aparecer, o próximo passo é consultar uma API paga (ex.: Serpro Datavalid) numa Cloud Function.

## Deploy (uma vez)

```bash
firebase deploy --only firestore:rules,hosting
```

- `firestore:rules` publica as regras novas. **Sem isso, a verificação de CPF e a emissão falham** (as regras antigas recusam os campos novos).
- `hosting` publica a página de verificação `public/v/index.html` (rewrite `/v/**` em `firebase.json`).
- Não precisa do plano Blaze nem das Functions.

Ordem recomendada: **publicar as regras e o Hosting antes** de subir a versão nova da extensão na Chrome Web Store. A versão antiga continua funcionando com as regras novas: ela só escreve `email`, `displayName` e `lastSeenAt`.

## Testar as regras (emulador)

```bash
npm run test:rules
```

Requer **Java 11+** instalado (o emulador do Firestore roda em Java). Roda cerca de 30 cenários contra o emulador local, sem tocar no projeto real: CPF duplicado, contador forjado, quarto laudo, cortesia do admin, laudo em nome de outra conta etc.

## Operação (admin)

- **Cortesia:** no painel Admin do side panel, botão **+1 laudo** no usuário (grava `trialLimit`).
- **Cancelar um laudo:** no console do Firestore, em `reports/{id}`, adicionar `revoked: true` (boolean). A página de verificação passa a mostrar "Laudo cancelado".
- **Excluir usuário:** no painel Admin, botão **Excluir** no usuário. Apaga `users/{uid}` e `cpf_index/{hash}` no mesmo commit, liberando o CPF para outra conta. Os laudos emitidos ficam (continuam verificáveis). Não aparece para a sua própria conta nem para outros admins. Não apaga a conta no Firebase Authentication: se a pessoa entrar de novo, nasce um perfil Free sem CPF. Se houver assinatura ativa, cancele também no Mercado Pago.
- **Liberar um CPF à mão** (cliente trocou de conta Google): apagar `cpf_index/{hash}` **e** os campos `cpfHash`, `cpfLast2` e `cpfVerifiedAt` do usuário antigo. Para achar o hash, filtre `users` por `cpfHash`, ou peça o e-mail da conta antiga.
- **Pedido LGPD de exclusão:** a mesma operação acima, mais a exclusão dos `reports` da conta, se o titular pedir.

## Chrome Web Store: aba de privacidade

Com o login e o CPF, a declaração de dados precisa marcar:

- **Informações de identificação pessoal:** e-mail, nome e um identificador derivado do CPF (hash), usados para a conta e para evitar cadastro duplicado no plano gratuito.

Mantenha as três declarações de uso (não vende, não usa para outra finalidade, não usa para crédito). A política de privacidade (`privacy-policy.html`, seção 4-A) foi atualizada e **precisa ser publicada no GitHub Pages** antes de enviar a versão.

## Arquivos

| Arquivo | Papel |
|---|---|
| `shared/trial.js` | Validação e máscara de CPF, hash, número do laudo, identidade do imóvel, status do crédito |
| `firebase/api.js` | `fetchUserProfile`, `registerCpf`, `issueReport`, `adminSetTrialLimit` |
| `firestore.rules` | A regra de verdade |
| `sidepanel/app.js` | Aviso de créditos no topo, modal de CPF, emissão, "+1 laudo" no admin |
| `sidepanel/appraisal-panel.js` | Fluxo "Emitir laudo (usa 1 crédito)" e reemissão grátis do mesmo imóvel |
| `report/appraisal-pdf.js` | Número, QR e marca d'água |
| `report/qr.js`, `report/vendor/qrcode.js` | QR code em SVG (qrcode-generator 1.4.4, MIT, empacotado: sem código remoto) |
| `public/v/index.html` | Página pública de verificação |
| `tests/trial.test.js` | Testes unitários (vitest) |
| `tests-rules/rules.emulator.mjs` | Testes das regras no emulador |
