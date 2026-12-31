# Bora Correr IBR — site público (servidor grátis)

Site do desafio de corrida entre amigos da igreja, com link que qualquer um abre no celular, sem Muse:
logo IBR RUN, pódio 1º/2º/3º, ranking completo rumo à **meta travada de 1.825 km no ano pra todos**
(já correu X km · faltam Y km, com barra), **1 km = 1 ponto**, cadastro de corredor, conexão com o
Strava de cada um (conta grátis serve), sincronização das corridas (botão + automática 1x por dia)
e a regra da aposta só como texto: **R$ 200 por participante, prêmio 50% / 30% / 20%** no fim do ano.
O Client ID do Strava (**316467**) já vem preenchido; o Client Secret você cola uma vez na Área do organizador.

## Servidor grátis escolhido: Vercel (site) + Supabase (banco)

Por quê:
- **Vercel Hobby (grátis)**: o site fica no ar sem "dormir", com link `https://alguma-coisa.vercel.app`.
  Limites folgados pra um grupo de amigos (100 GB de tráfego/mês). É pra uso pessoal/não comercial — é o nosso caso, desafio entre amigos.
- **Supabase Free (grátis)**: banco Postgres de 500 MB que **não expira**. Guarda corredores, corridas e a configuração.
  Atenção: projeto grátis pausa após 1 semana sem uso — a sincronização diária do site mantém ele acordado.
- **Por que não só o Render grátis?** Ele também funciona (o arquivo `render.yaml` já está pronto), mas o site
  grátis do Render **dorme após 15 min sem visita** (o próximo a abrir espera ~1 min) e o banco grátis dele
  **expira em 30 dias** — ruim pra um desafio de um ano. Se um dia quiser, dá pra usar Render + o mesmo banco do Supabase.

Você vai criar 3 contas grátis (GitHub, Supabase, Vercel), sem cartão e sem programar. Leva uns 15 minutos.

---

## Passo a passo (só clicar e colar)

### 1) Banco grátis no Supabase
1. Entre em **supabase.com** → **Start your project** → entre com o Google/GitHub.
2. **New project**: nome `bora-correr-ibr`, crie uma senha do banco (guarde essa senha), região a mais perto (South America, se aparecer) → **Create new project**. Espere ~1 min.
3. No menu do projeto: **Connect** (ou Settings → Database) → copie a **Connection string** do tipo **URI** (a do *Transaction pooler*, porta 6543).
   Ela parece com: `postgresql://postgres.xxxx:SUA-SENHA@aws-0-...pooler.supabase.com:6543/postgres`
   Troque `SUA-SENHA` pela senha que você criou no passo 2. Guarde essa linha inteira — é o seu `DATABASE_URL`.

### 2) Código no GitHub
1. Entre em **github.com** → crie a conta (se ainda não tem).
2. **New repository**: nome `bora-correr-ibr`, deixe **Public** ou **Private** (tanto faz) → **Create repository**.
3. Na página do repositório: **uploading an existing file** → arraste **todos os arquivos e a pasta `public`** desta pasta
   (`bora-correr-ibr-site`) pra dentro → **Commit changes**.
   - Não suba nenhum arquivo com senha de verdade. O `.env.example` é só modelo, pode subir.

### 3) Publicar na Vercel
1. Entre em **vercel.com** → **Sign Up** → entre com o **GitHub**.
2. **Add New… → Project** → escolha o repositório `bora-correr-ibr` → **Import**.
3. Antes de clicar em Deploy, abra **Environment Variables** e adicione:
   - `DATABASE_URL` = a linha do Supabase do passo 1.3
   - `APP_SECRET` = invente uma frase bem longa e secreta (ex.: `bora-correr-ibr-2027-frase-so-minha-123456`)
   - `CHALLENGE_YEAR` = `2027`
4. **Deploy**. Em ~1 min aparece o link do site, tipo `https://bora-correr-ibr.vercel.app`. Esse é o link pra mandar no grupo.

### 4) Avisar o Strava qual é o site (uma vez)
1. Abra **strava.com/settings/api** logado na sua conta (a do aplicativo Bora Correr IBR, Client ID 316467).
2. Em **Authorization Callback Domain**, troque o que estiver lá pelo domínio do seu site, **sem** `https://` e sem barra:
   exemplo: `bora-correr-ibr.vercel.app` → salve (**Editar/Salvar**).
   - Sem isso, o Strava recusa a conexão dos corredores.

### 5) Ligar o Strava no site (uma vez)
1. Abra o link do seu site → aba **Regras** → **Área do organizador**.
2. Na primeira vez, **crie a senha do organizador** (mínimo 6 caracteres) e entre. Guarde essa senha.
3. O **Client ID 316467 já vem preenchido**. Cole o **Client Secret** (o Segredo do cliente da tela
   strava.com/settings/api, botão Mostrar) no campo dele → **Salvar conexão com o Strava**.
   - Não mande esse código no chat nem no grupo. Ele fica guardado só no servidor e nunca aparece na tela de novo.

### 6) Chamar a galera
Mande o link no grupo. Cada corredor:
1. Abre o link no celular → aba **Entrar** → **Sou novo — me cadastrar** (nome + PIN dele).
2. No espaço dele, toca em **Conectar meu Strava** → autoriza na tela do próprio Strava (conta grátis serve, ninguém paga nada e ninguém passa senha).
3. As corridas do ano somam sozinhas no ranking. Tem botão **Sincronizar agora** e sincronização automática 1x por dia.
   Quem correr sem Strava pode lançar os km manualmente no espaço dele.

> Lembrete do Strava: hoje o aplicativo aceita **10 atletas conectados**. Se passar de 10, é pedir a revisão do
> aplicativo lá em strava.com/settings/api (explicando que é desafio de corrida entre amigos da igreja com ranking anual).

---

## Se algo der errado
- **Site abre mas o cadastro some depois**: faltou o `DATABASE_URL` na Vercel (passo 3.3). Adicione e faça **Redeploy** (Deployments → ⋯ → Redeploy).
- **Strava recusa a conexão**: confira o passo 4 (Callback Domain = domínio do site, sem https) e se o Client Secret foi colado certo (passo 5).
- **Mudou o link do site**: repita o passo 4 com o domínio novo.

## Alternativa: Render
O `render.yaml` já está pronto: em **render.com** → **New → Blueprint** → conecte o repositório do GitHub →
informe o `DATABASE_URL` do Supabase quando pedir. Lembre que no grátis o site dorme após 15 min sem visita.

## Rodar no computador (teste)
```bash
npm install
npm start
# abra http://localhost:3000
```
Sem `DATABASE_URL`, os dados ficam só na memória (some ao fechar) — é só pra testar a cara do site.
