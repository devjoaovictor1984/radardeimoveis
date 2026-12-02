# Backend de assinaturas: Cloudflare Worker

Este é o backend **em produção**: `https://radar-imoveis-api.eu-joaovictorvieira.workers.dev`.

O Firebase continua no plano **Spark**. A criação da conta de faturamento (Blaze) falhou com `OR_BACR2_59`. O Worker grava no Firestore pela API REST com a conta de serviço do projeto; esse acesso ignora as regras, como o Admin SDK.

A regra de negócio é a mesma de `functions/` (ver `functions/README.md`):
- `functions/plan-rules.js` (regras puras) e `functions/mp.js` (API do Mercado Pago) são importados daqui;
- `functions/index.js` fica como alternativa caso um dia o Blaze seja ativado.

| Rota | Uso |
|---|---|
| `POST /mp/webhook` | Notificações do Mercado Pago. App "Radar de Imoveis" (6293455434120500) na conta grupo vieira, eventos Planos e assinaturas + Pagamentos |
| `POST /api/claim-plan` | Extensão |
| `POST /api/checkout` | Extensão: link de assinatura com o uid |
| `POST /api/admin-plan` | Painel admin: AUTO / PREMIUM / FREE / Vincular |
| cron `0 7 * * *` | Conferência diária, 04:00 em Brasília |

## Comandos (dentro de `worker/`)

```bash
npx wrangler deploy                       # publica
npx wrangler secret list                  # confere os segredos
npx wrangler secret put MP_ACCESS_TOKEN   # troca um segredo (rode no PowerShell; ele pede o valor)
```

Logs: Cloudflare → Workers & Pages → radar-imoveis-api → Logs (observability ligado). `wrangler tail` não conectou nesta máquina (DNS).

## Segredos

| Nome | Origem |
|---|---|
| `MP_ACCESS_TOKEN` | MP → app Radar de Imoveis → Credenciais de produção |
| `MP_WEBHOOK_SECRET` | MP → app Radar de Imoveis → Webhooks → Assinatura secreta |
| `FIREBASE_SERVICE_ACCOUNT` | Firebase → Configurações → Contas de serviço → Gerar nova chave privada. O JSON foi enviado e apagado do disco. |

Se a chave de serviço vazar: revogue em Google Cloud → IAM → Contas de serviço → firebase-adminsdk → Chaves, gere outra e rode `secret put` de novo.

## Mudou o endereço do Worker?

Atualize em quatro lugares:
- `firebase/config.js` (`FUNCTIONS_BASE`);
- `manifest.json` (`host_permissions`);
- `public/admin/index.html` (`ADMIN_PLAN_URL`);
- a URL do webhook no Mercado Pago.

## Testes

`tests/worker.test.js`: token do Firebase, codificação do Firestore, concorrência otimista, admin e pendências.
