# Brinde PDV

PDV para bar: **vendas rápidas no celular** (balcão e comandas) e **gestão pelo computador**, com **Pix via Mercado Pago**.

- `backend/Pdv.Api` — ASP.NET Core 9 (minimal APIs), EF Core (SQLite em dev, PostgreSQL/Supabase em produção), JWT com login por PIN
- `frontend` — Angular 20 (standalone, signals, zoneless), sem biblioteca de UI

## Rodando em desenvolvimento

Pré-requisitos: .NET 9 SDK e Node 22.

```bash
# API em http://localhost:5080 (cria pdv.db com dados iniciais)
cd backend/Pdv.Api && dotnet run --launch-profile http

# Frontend em http://localhost:4200 (faz proxy de /api para a API)
cd frontend && npm install && npx ng serve
```

Usuários iniciais: **Administrador** (PIN `1234`) e **Caixa** (PIN `0000`). Troque os PINs em Gestão → Usuários.

Para ver no celular na mesma rede: `npx ng serve --host 0.0.0.0` e abra `http://IP-DO-COMPUTADOR:4200`.

## Telas

| Celular (PDV) `/pdv` | Computador (Gestão) `/gestao` — só admin |
|---|---|
| Catálogo com busca, categorias e destaques | Visão geral: faturamento, ticket médio, vendas por hora/dia, formas de pagamento, mais vendidos, estoque baixo — filtro por data **e horário** de início e fim (ex.: turno 18:00 até 03:00 do dia seguinte) |
| Pedido com observações por item | Vendas: filtro por período e status, detalhes e cancelamento |
| Cobrar na hora ou abrir comanda | Produtos (preço, estoque, destaque, imagem) |
| Comandas abertas, adicionar itens, desconto (admin) | Categorias e usuários |
| Pagamento: Pix (QR Code), dinheiro com troco, crédito, débito, e pagamento dividido | Configurações do Mercado Pago |

No computador, o PDV mostra o carrinho fixo ao lado do catálogo.

## Pix com Mercado Pago

Sem access token a API roda em **modo simulado**: gera um QR Code de teste e mostra o botão "Simular pagamento aprovado".

Para cobranças reais, configure no servidor (variáveis de ambiente ou `appsettings`):

```bash
MercadoPago__AccessToken=APP_USR-...          # credencial de produção (ou de teste)
MercadoPago__NotificationUrl=https://seu-dominio/api/webhooks/mercadopago
MercadoPago__WebhookSecret=...                # assinatura secreta do webhook
```

Fluxo: `POST /v1/payments` com `payment_method_id=pix` → o app mostra o QR e o copia-e-cola → a confirmação chega pelo webhook (assinatura `x-signature` validada) **e** por consulta a cada 3 s, então funciona mesmo sem URL pública. A API nunca confia no corpo do webhook: sempre consulta o status no Mercado Pago. A venda só fecha (e baixa o estoque) quando o valor é quitado.

## Comprovante não fiscal

Depois do pagamento, **Imprimir comprovante** abre o comprovante no formato de bobina térmica (58 ou 80 mm) e chama a janela de impressão do aparelho: escolha a impressora térmica (USB, Bluetooth ou rede) ou "Salvar como PDF". Também dá para imprimir na comanda (uma **conferência de conta** enquanto ela está aberta) e no detalhe da venda em Gestão → Vendas. Nome, CNPJ, endereço, telefone, rodapé e largura da bobina ficam em **Gestão → Configurações → Comprovante**.

**Na maquininha:** com uma Point configurada, **Na maquininha** envia o comprovante para a impressora da Point Smart pela API de Terminals (`POST /terminals/v1/actions`, tipo `print`), em 32 colunas e sem acentos. Em Configurações → Comprovante há chaves para **mostrar ou esconder** a impressão na impressora/PDF e na maquininha (esta vem desligada) e para imprimir na maquininha **automaticamente** quando o pagamento é aprovado. Na Smart 1 e 2, o Mercado Pago só libera a impressão personalizada depois de um pedido ao **suporte do Mercado Pago**.

O comprovante **não é documento fiscal**. Para cupom fiscal é preciso emitir NFC-e (certificado digital, CSC da SEFAZ e dados fiscais dos produtos), o que ainda não está no sistema. A Point também pode imprimir o comprovante do cartão: `MercadoPago__PointPrintOnTerminal=seller_ticket`.

## Maquininha Point (Smart 2)

Crédito e débito podem ser enviados direto para a maquininha do Mercado Pago pela **API de Orders** (`POST /v1/orders` com `type: "point"`). O cliente só aproxima, insere ou passa o cartão, e o PDV recebe a aprovação sozinho (por webhook e consultando a cada 3 s).

1. Crie no Mercado Pago uma aplicação de **Pagamentos presenciais → Mercado Pago Point** e coloque o Access Token de produção dela em `MercadoPago__PointAccessToken` (e a assinatura do webhook dela em `MercadoPago__PointWebhookSecret`). O Pix continua com a credencial do Checkout Transparente em `MercadoPago__AccessToken`. Se `MercadoPago__PointAccessToken` ficar vazio, a maquininha usa a mesma credencial do Pix.
2. Entre na maquininha com a **mesma conta** do Mercado Pago (ela precisa estar vinculada a uma loja e um caixa).
3. Em **Gestão → Configurações → Maquininha Point**: atualize a lista, clique em **Ativar modo PDV** e em **Usar no PDV**.
4. No painel do Mercado Pago, na aplicação Point, em Webhooks, marque o evento **Order (Mercado Pago)** na mesma URL `/api/webhooks/mercadopago`.

No pagamento, Crédito/Débito ganham a opção **Na maquininha** (envia o valor) ou **Só registrar** (maquininha avulsa). A cobrança pode ser cancelada pelo PDV, o motivo de recusa aparece para o caixa, e o **estorno** da venda devolve o valor no cartão pelo Mercado Pago. A bandeira e o final do cartão ficam gravados no pagamento.

**Duas APIs da Point:** em Configurações dá para escolher entre a **nova (Orders)**, recomendada, e a **antiga (Payment Intents)**, que o Mercado Pago marca como descontinuada mas que algumas maquininhas ainda usam. A escolha vale para as próximas cobranças; cada cobrança continua sendo consultada, cancelada e estornada pela API em que foi criada. Na antiga, o cancelamento pelo PDV só funciona antes de a cobrança aparecer na tela da maquininha.

**Valor avulso:** no modo PDV a maquininha não aceita valores digitados nela. Para cobrar um valor livre (couvert, taxa, diversos), use **Valor avulso** na tela de venda: digite o valor como na maquininha (1500 = R$ 15,00) e escolha **Cobrar** (vai direto ao pagamento) ou **Ao pedido** (junta aos outros itens ou à comanda). O valor entra no faturamento e no estorno, fora do estoque e das promoções, e aparece como "Valores avulsos" nos mais vendidos.

Opcionais: `MercadoPago__PointPrintOnTerminal` (`no_ticket` ou `seller_ticket`) e `MercadoPago__PointExpirationMinutes` (0 = padrão do Mercado Pago, 15 min). Sem access token, aparece uma **maquininha simulada** com botões para aprovar ou recusar.

## Produção: Hostinger + Supabase + API

```
Celular / PC ──► Hostinger (site Angular, estático)
                     │  chamadas /api
                     ▼
                 API C# (servidor Coolify, Docker) ──► Supabase (PostgreSQL)
                     ▲
        Mercado Pago (webhook do Pix)
```

A hospedagem compartilhada da Hostinger não roda .NET, por isso a API fica em um serviço à parte.

### 1. Banco no Supabase
1. Crie o projeto escolhendo a região **South America (São Paulo)**.
2. Em **Connect → Connection string**, copie a do **Session pooler** (a conexão direta só funciona com IPv6).
3. Pronto: a API cria as tabelas sozinha ao iniciar (migrations), no schema `pdv`. Fora do schema `public`, as tabelas não ficam expostas pela API REST automática do Supabase.

### 2. API no Coolify
1. **DNS:** crie um registro **A** para o subdomínio da API (ex.: `api.seudominio.com.br`) apontando para o IP do servidor Coolify. Se o domínio está na Hostinger, isso fica em *Domínios → Zona DNS*.
2. No Coolify: **+ New Resource → Public Repository** (ou *Private Repository (with GitHub App)* se o repositório for privado) com `https://github.com/olucaspascoal/PedidosPDV`, branch `main`.
3. Em **Build Pack** escolha **Dockerfile** e configure:
   - **Base Directory:** `/backend`
   - **Dockerfile Location:** `/Dockerfile`
   - **Ports Exposes:** `8080`
   - **Domains:** `https://api.seudominio.com.br` (o Coolify emite o certificado HTTPS)
4. Em **Environment Variables**, cadastre as de [`backend/.env.example`](backend/.env.example): `ConnectionStrings__Default`, `Jwt__Key`, `Cors__Origins`, `Seed__AdminPin` e as do Mercado Pago. Não marque como *Build Variable*, elas só são usadas na execução.
5. **Deploy.** Nos logs deve aparecer `Banco: PostgreSQL` e a criação das tabelas. Teste `https://api.seudominio.com.br/api/health`.
6. Opcional: ative **Auto Deploy** (webhook do GitHub) para publicar a cada push na `main`.

O container tem `HEALTHCHECK` em `/api/health`, que o Coolify usa para saber se a API subiu.

### 3. Site na Hostinger
```bash
cd frontend && npm run build:hostinger
```
1. Edite `frontend/dist/hostinger/browser/config.js` e coloque o endereço da API em `apiUrl`.
2. Envie **todo o conteúdo** de `frontend/dist/hostinger/browser/` para o `public_html` (Gerenciador de Arquivos ou FTP), incluindo o `.htaccess`, que faz as rotas do Angular funcionarem ao recarregar a página.
3. Coloque o domínio do site em `Cors__Origins` na API.

Para trocar a API depois, basta editar o `config.js` no `public_html`, sem recompilar.

### 4. Mercado Pago
`MercadoPago__AccessToken` com a credencial de produção, `MercadoPago__NotificationUrl=https://api.seudominio.com.br/api/webhooks/mercadopago` e, no painel do Mercado Pago, cadastre essa mesma URL no webhook (evento **Pagamentos**) e copie a assinatura secreta para `MercadoPago__WebhookSecret`.

### Migrations
Ao mudar as entidades, gere uma nova migration (o `dotnet-ef` está no manifesto de ferramentas do `backend`):
```bash
cd backend && dotnet tool restore && dotnet ef migrations add NomeDaMudanca --project Pdv.Api/Pdv.Api.csproj --output-dir Data/Migrations
```
Em desenvolvimento (SQLite), o banco continua sendo criado com `EnsureCreated`; apague o `pdv.db` quando o modelo mudar.

### Tudo em um servidor só (alternativa)
`npm run build` gera o site em `backend/Pdv.Api/wwwroot`, e a API passa a servir o site e a `/api` no mesmo endereço (não precisa de CORS nem de `config.js`).

No Coolify, use o [`Dockerfile`](Dockerfile) da raiz, que compila o Angular e a API num container só: **Base Directory** `/` e **Dockerfile Location** `/Dockerfile` (o resto igual ao passo 2). É assim que a produção atual roda, em `https://pdv-api.pascoal.tech`.

## Observações

- O disco do projeto é exFAT: o macOS cria arquivos `._*`, que já estão excluídos do build (.csproj, tsconfig e .gitignore).
- O lock de pagamentos é em memória: rode **uma** instância da API (suficiente para um bar).
