# Loja online Mari Presentes

Loja para os clientes comprarem os produtos do catálogo: vitrine → produto → carrinho → checkout (dados, CEP e entrega) → pagamento no Mercado Pago (Checkout Pro pela API de Orders: Pix ou cartão) → acompanhamento do pedido.

Projeto separado do catálogo (`catalogo-mari3d`). A loja **lê** o catálogo publicado em `https://mari-presentes-63547.web.app` (produtos, preços, fotos e categorias) de hora em hora; não muda nada nele.

## Como está organizado

| Parte | O que faz |
|---|---|
| `public/index.html` | Vitrine com busca, categorias, Natal em destaque, janela do produto (opção, personalização, quantidade) e carrinho |
| `public/checkout.html` | Dados do cliente, CEP com endereço automático, escolha da entrega, resumo e botão de pagar |
| `public/pedido.html` | Status do pedido para o cliente (pagamento, produção, entrega); "Meus pedidos" deste aparelho |
| `public/config.json` | **Configurações da loja**: retirada, faixas do motoboy, frete fixo por região, embalagem, prazo de produção |
| `public/catalogo.json`, `public/fotos/` | Cópia do catálogo, gerada por `sync_catalogo.py` (não editar à mão) |
| `functions/` | Servidor: confere preços, calcula frete, cria o pedido, cria o pagamento no Mercado Pago, recebe o aviso de pagamento e atende o app de gestão |
| `firestore.rules` | Banco fechado: só o servidor lê e grava pedidos |
| `.github/workflows/loja.yml` | De hora em hora copia o catálogo e publica o site; a cada mudança no código publica as funções |

O preço cobrado **sempre** vem do catálogo, conferido no servidor. O carrinho fica só no aparelho do cliente.

## Passos para colocar no ar

1. **Conta de serviço do Firebase (projeto da loja)**
   Console do Firebase → engrenagem → Configurações do projeto → Contas de serviço → *Gerar nova chave privada*.
   No Google Cloud (IAM) dê a essa conta os papéis: *Firebase Admin*, *Cloud Functions Admin*, *Cloud Run Admin*, *Service Account User*, *Secret Manager Admin*, *Cloud Build Editor*, *Artifact Registry Administrator*.
   No GitHub: Settings → Secrets and variables → Actions → *New repository secret* `FIREBASE_SERVICE_ACCOUNT` com o conteúdo do arquivo .json.
2. **Segredos das funções** (Google Cloud → Secret Manager, no projeto da loja):
   - `MP_ACCESS_TOKEN` — Access Token do Mercado Pago (use o de teste primeiro)
   - `MELHOR_ENVIO_TOKEN` — token do Melhor Envio (escreva `nenhum` para desligar a cotação dos Correios)
   - `APP_KEY` — uma senha longa inventada por você, usada pelo app de gestão de pedidos
3. No GitHub: Settings → Secrets and variables → Actions → aba *Variables* → `FUNCOES_ATIVAS` = `sim`. Depois, Actions → *Atualizar e publicar a loja* → *Run workflow*.
4. **Aviso de pagamento (webhook) no Mercado Pago**: no painel da aplicação → *Webhooks* → *Configurar notificações*, nos modos Teste e Produção, URL `https://ID-DO-PROJETO.web.app/api/mp/webhook` e evento **Order (Mercado Pago)**. Mesmo sem o aviso, a página do pedido confere o pagamento direto no Mercado Pago enquanto o cliente espera.
5. Conferir e ajustar `public/config.json` (valores marcados como EXEMPLO).

## API

- `POST /api/frete` `{cep, itens}` → endereço e opções de entrega
- `POST /api/pedido` `{itens, cliente, entrega, origem}` → `{id, t, numero, pagarUrl}`
- `GET /api/pedido?id=&t=` → situação do pedido para o cliente
- `POST /api/pedido/pagar` `{id, t}` → novo link de pagamento
- `POST /api/mp/webhook` → aviso do Mercado Pago (evento Order; a order é sempre relida em `GET /v1/orders/{id}`)
- App de gestão (cabeçalho `X-App-Key`):
  - `GET /api/app/pedidos?desde=ISO` → pedidos pagos alterados desde a data
  - `POST /api/app/pedidos/{id}` `{importado, producao, rastreio}` → produção: `novo`, `em_producao`, `pronto`, `enviado`, `entregue`, `cancelado`

## Teste local das regras

```
cd functions && npm install && npm test
```
