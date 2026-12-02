# Backend de assinaturas — Radar de Imóveis

Sistema autogerenciável:

- **Pagou, entra.** O webhook do Mercado Pago grava `premium` na hora.
- **Parou de pagar, sai.** O cliente cancelou ou pausou: fica Premium até o fim do período pago e depois cai para free. A cobrança não entrou (cartão recusado): cai para free depois de **5 dias** de tolerância (`GRACE_DAYS`). Estorno ou chargeback: cai na hora.
- **Você manda.** No painel admin, cada usuário tem **AUTO · PREMIUM · FREE**. PREMIUM e FREE fixam o plano e ignoram o pagamento até você voltar para AUTO.
- **Rede de segurança.** Todo dia às 04:00 (horário de Brasília), `reconcilePlans` consulta no Mercado Pago todas as assinaturas vinculadas e corrige quem estiver errado. Se um webhook se perder, o plano acerta em até 24 h.

## Modelo (`users/{uid}`)

| Campo | Quem grava | Papel |
|---|---|---|
| `plan` | só o backend | O **único** campo que a extensão e as regras leem. É sempre derivado dos campos abaixo. |
| `planOverride` | admin (via backend) | `premium` / `free` fixo; ausente = AUTO |
| `mpStatus`, `mpPreapprovalId`, `mpNextPaymentAt`, `mpPayerEmail` | webhook / conferência | Estado real da assinatura no MP |
| `planSource`, `planReason` | backend | Por que o plano está assim (o painel mostra em texto) |

A regra fica em `plan-rules.js` (funções puras, testadas em `tests/plan-automation.test.js`):

1. `planOverride`, se existir;
2. senão, a assinatura do MP;
3. sem nenhum dos dois, mantém o que está gravado. É o caso de quem você liberou à mão antes da automação ("Premium antigo"). Na próxima cobrança dessa pessoa no MP, ela passa a ser automática.

Quem já paga e abre outro checkout sem concluir, ou cancela uma assinatura velha, **não** perde a assinatura ativa (`shouldApplyMpEvent`).

## Fluxo

```
"Assinar Premium" na extensão
  └─ POST /api/checkout  → assinatura no MP com external_reference = uid
Cliente paga
  └─ MP → POST /mp/webhook → valida HMAC → consulta o MP → grava o plano
       ├─ acha a conta pelo uid; senão pelo e-mail (Google ou pagador)
       └─ não achou → mp_pending/{email}
Extensão abre / loga
  └─ POST /api/claim-plan → aplica mp_pending do e-mail dessa conta
Painel admin
  └─ POST /api/admin-plan → set-mode (auto/premium/free) · link-pending · refresh
Todo dia 04:00
  └─ reconcilePlans → reconsulta todas as assinaturas
```

O **checkout** lê valor, frequência e nome do plano `MP_PREAPPROVAL_PLAN_ID` no MP. Mudou o preço no painel do MP, o checkout muda junto, sem deploy. Ele não envia `preapproval_plan_id` direto porque, com esse campo, a API exige o cartão já tokenizado (`card_token_id`).

## Endpoints (via rewrites do Hosting)

| Endpoint | Uso |
|---|---|
| `POST https://radar-de-imoveis.web.app/mp/webhook` | Notificações do Mercado Pago |
| `POST https://radar-de-imoveis.web.app/api/claim-plan` | Extensão consulta/reivindica plano |
| `POST https://radar-de-imoveis.web.app/api/checkout` | Link de assinatura com uid |
| `POST https://radar-de-imoveis.web.app/api/admin-plan` | Painel admin (exige `role: 'admin'`) |

## Setup (uma vez)

1. **Plano Blaze** no Firebase (Console → ⚙️ → Uso e faturamento). O uso fica dentro da cota gratuita. Crie um **alerta de orçamento** (ex.: R$ 10).
2. **Mercado Pago** → Suas integrações → sua aplicação:
   - **Credenciais de produção:** copie o Access Token (`APP_USR-...`).
   - **Webhooks:** cadastre a URL `https://radar-de-imoveis.web.app/mp/webhook`. Marque os eventos **Planos e assinaturas** (`subscription_preapproval`, `subscription_authorized_payment`) e **Pagamentos** (`payment`). Copie a **assinatura secreta**.
3. **Segredos** (ficam no Secret Manager, nunca no git):
   ```bash
   firebase functions:secrets:set MP_ACCESS_TOKEN
   firebase functions:secrets:set MP_WEBHOOK_SECRET
   ```
4. **Deploy.** A ordem importa: o Hosting tem rewrites para as functions e falha se elas ainda não existirem.
   ```bash
   firebase deploy --only functions
   firebase deploy --only firestore:rules,hosting
   ```
5. **Conferir:**
   ```bash
   firebase functions:log --only mpWebhook
   ```
   Faça uma assinatura real de valor baixo (ou use o "Simular notificação" do painel do MP) e acompanhe. Respostas: `ok` (plano gravado), `pending` (sem conta correspondente), `no-op`.

A extensão já vem com `BACKEND_ENABLED = true`, a permissão do `radar-de-imoveis.web.app` no `manifest.json` e os rewrites no `firebase.json`. **Publique as functions antes de subir a versão nova na Chrome Web Store.**

## Operação

- **Cliente pagou e não liberou:** abra `/admin` no celular. Se aparecer em **Pagamentos sem conta vinculada**, digite o e-mail da conta Google dele e toque em **Vincular**. As próximas cobranças acham a conta sozinhas (`mpPayerEmail`).
- **Cortesia / parceiro:** PREMIUM fixo.
- **Bloquear alguém que paga** (fraude, acordo): FREE fixo. O painel avisa em laranja que ele tem assinatura ativa. Cancele também no MP para parar a cobrança.
- **Voltar ao normal:** AUTO.
- **Desligar a automação:** `BACKEND_ENABLED = false` em `firebase/config.js`. O painel volta a gravar `plan` direto.

## Coleções

| Coleção | Conteúdo |
|---|---|
| `mp_pending/{email}` | Pagamento sem conta correspondente. O admin lê; ninguém grava pelo cliente. |
| `mp_events` | Não é mais usada. O webhook reconsulta o MP a cada notificação, então processar duas vezes dá o mesmo resultado. |
