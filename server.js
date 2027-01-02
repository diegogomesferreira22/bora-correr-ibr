// Bora Correr IBR — site público (Vercel/Render + Postgres grátis)
// Meta travada: 1825 km no ano pra todos. 1 km = 1 ponto.
const express = require('express');
const crypto = require('crypto');
const path = require('path');

const app = express();
// 1mb: foto da semana vai em base64 (rota aceita até 600 mil caracteres);
// com 200kb o Express recusava a foto do celular antes de chegar na rota.
app.use(express.json({ limit: '1mb' }));
app.use((err, req, res, next) => {
  if (err && err.type === 'entity.too.large')
    return res.status(413).json({ erro: 'Foto muito grande. Escolhe outra foto.' });
  if (err && err.type === 'entity.parse.failed')
    return res.status(400).json({ erro: 'Não consegui ler o envio. Tenta de novo.' });
  next(err);
});
app.use(express.urlencoded({ extended: false }));
app.use(express.static(path.join(__dirname, 'public')));

const META_KM = 1825;
const META_PEDAL_KM = 5475; // pedal: meta própria, sem prêmio/R$200
const CLIENT_ID_PADRAO = '316467';
// Segundo aplicativo Strava (conta do Pedro): cada app aceita 10 atletas,
// então novos participantes conectam pelo app 2 quando ele está configurado.
const CLIENT_ID2_PADRAO = '317774';
const APP_SECRET = process.env.APP_SECRET || 'troque-esta-frase-no-servidor-bora-correr-ibr';
const ANO_PADRAO = parseInt(process.env.CHALLENGE_YEAR || '2027', 10);

// ---------- Banco: Postgres (DATABASE_URL) ou memória (só teste local) ----------
let pool = null;
if (process.env.DATABASE_URL) {
  const { Pool } = require('pg');
  pool = new Pool({ connectionString: process.env.DATABASE_URL, ssl: { rejectUnauthorized: false }, max: 3 });
}
let estado = null;
function estadoInicial() {
  return {
    participantes: [], // {id,nome,pinHash,criadoEm,strava:{app:1|2,athleteId,accessToken,refreshToken,expiresAt}|null,ultimaSync}
    corridas: [],      // atividades {id,participanteId,modalidade:'corrida'|'pedal',fonte,stravaId,km,data,titulo} (antigas sem modalidade = corrida)
    config: { clientId: CLIENT_ID_PADRAO, clientSecret: '', clientId2: CLIENT_ID2_PADRAO, clientSecret2: '', ano: ANO_PADRAO, adminHash: '' },
  };
}
async function carregar() {
  if (pool) {
    await pool.query('CREATE TABLE IF NOT EXISTS app_state (id INT PRIMARY KEY, data JSONB NOT NULL)');
    const r = await pool.query('SELECT data FROM app_state WHERE id=1');
    estado = r.rows.length ? r.rows[0].data : estadoInicial();
    if (!r.rows.length) await salvar();
  } else {
    estado = estadoInicial();
    console.warn('[AVISO] Sem DATABASE_URL: dados ficam só na memória e somem ao reiniciar. Configure o Postgres grátis (veja o README).');
  }
  estado.config = Object.assign(estadoInicial().config, estado.config || {});
  return estado;
}
async function salvar() {
  if (!pool) return;
  await pool.query(
    'INSERT INTO app_state(id,data) VALUES(1,$1) ON CONFLICT(id) DO UPDATE SET data=$1',
    [JSON.stringify(estado)]
  );
}

// ---------- Utilidades ----------
const id = () => crypto.randomUUID();
function hashSenha(senha) {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(String(senha), salt, 64).toString('hex');
  return salt + ':' + hash;
}
function confereSenha(senha, guardado) {
  if (!guardado || !guardado.includes(':')) return false;
  const [salt, hash] = guardado.split(':');
  const teste = crypto.scryptSync(String(senha), salt, 64).toString('hex');
  return crypto.timingSafeEqual(Buffer.from(hash), Buffer.from(teste));
}
function assinar(valor) {
  return valor + '.' + crypto.createHmac('sha256', APP_SECRET).update(valor).digest('hex');
}
function lerAssinado(token) {
  if (!token || !token.includes('.')) return null;
  const valor = token.slice(0, token.lastIndexOf('.'));
  return assinar(valor) === token ? valor : null;
}
function cookie(req, nome) {
  const bruto = req.headers.cookie || '';
  for (const parte of bruto.split(';')) {
    const [k, ...v] = parte.trim().split('=');
    if (k === nome) return decodeURIComponent(v.join('='));
  }
  return null;
}
function porCookie(res, nome, valor, dias = 180) {
  res.setHeader('Set-Cookie', `${nome}=${encodeURIComponent(valor)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${dias * 86400}${process.env.NODE_ENV === 'production' ? '; Secure' : ''}`);
}
const arred = (n) => Math.round(n * 10) / 10;
// Melhor pace = menor tempo por km numa corrida de pelo menos 1 km com
// tempo registrado (mesmo critério dos "Melhores paces da semana").
// Sem corrida com tempo, retorna null e a pessoa fica atrás no desempate.
function melhorPaceSegKm(corridas) {
  const comPace = corridas.filter((c) => c.km >= 1 && c.tempoSeg > 0);
  return comPace.length ? Math.min(...comPace.map((c) => c.tempoSeg / c.km)) : null;
}
// Empate de km: fica na frente quem tem o melhor pace; sem pace, atrás
// de quem tem; persistindo o empate, ordem alfabética.
function desempatePace(a, b) {
  const pa = a.melhorPaceSegKm == null ? Infinity : a.melhorPaceSegKm;
  const pb = b.melhorPaceSegKm == null ? Infinity : b.melhorPaceSegKm;
  return pa - pb || a.nome.localeCompare(b.nome);
}

const modalidadeDe = (c) => (c.modalidade === 'pedal' ? 'pedal' : 'corrida');
const atividadesDe = (st, pid, modalidade) =>
  st.corridas.filter((c) => c.participanteId === pid && modalidadeDe(c) === modalidade);
function rankingDe(st, modalidade = 'corrida') {
  const metaKm = modalidade === 'pedal' ? META_PEDAL_KM : META_KM;
  return st.participantes.map((p) => {
    const corridas = atividadesDe(st, p.id, modalidade);
    const km = arred(corridas.reduce((s, c) => s + c.km, 0));
    const hoje = new Date().toISOString().slice(0, 10);
    const seteDias = new Date(Date.now() - 6 * 864e5).toISOString().slice(0, 10);
    return {
      id: p.id, nome: p.nome, foto: p.foto||'', km, pontos: km,
      faltamKm: arred(Math.max(0, metaKm - km)),
      percentual: Math.min(100, arred((km / metaKm) * 100)),
      corridas: corridas.length, atividades: corridas.length, modalidade,
      kmCorrida: arred(atividadesDe(st, p.id, 'corrida').reduce((s2, c) => s2 + c.km, 0)),
      kmPedal: arred(atividadesDe(st, p.id, 'pedal').reduce((s2, c) => s2 + c.km, 0)),
      melhorPaceSegKm: melhorPaceSegKm(corridas),
      kmHoje: arred(corridas.filter((c) => c.data === hoje).reduce((s, c) => s + c.km, 0)),
      km7dias: arred(corridas.filter((c) => c.data >= seteDias && c.data <= hoje).reduce((s, c) => s + c.km, 0)),
      stravaConectado: !!p.strava, stravaApp: p.strava ? (p.strava.app === 2 ? 2 : 1) : null, ultimaSync: p.ultimaSync || null,
      sequenciaDias: (() => { const dias = new Set(corridas.map((c) => c.data)); let n = 0; let d = new Date();
        if (!dias.has(d.toISOString().slice(0, 10))) d = new Date(Date.now() - 864e5);
        while (dias.has(d.toISOString().slice(0, 10))) { n++; d = new Date(d.getTime() - 864e5); } return n; })(),
    };
  }).sort((a, b) => b.km - a.km || desempatePace(a, b));
}
function paceSemanaDe(st, modalidade = 'corrida') {
  const hoje = new Date().toISOString().slice(0, 10);
  const seteDias = new Date(Date.now() - 6 * 864e5).toISOString().slice(0, 10);
  return st.participantes.map((p) => {
    const corridas = atividadesDe(st, p.id, modalidade).filter((c) => c.data >= seteDias && c.data <= hoje && c.km >= 1 && c.tempoSeg > 0);
    if (!corridas.length) return null;
    const melhor = corridas.reduce((m, c) => (c.tempoSeg / c.km < m.tempoSeg / m.km ? c : m));
    return { nome: p.nome, foto: p.foto || '', paceSegKm: Math.round(melhor.tempoSeg / melhor.km), km: melhor.km, data: melhor.data };
  }).filter(Boolean).sort((a, b) => a.paceSegKm - b.paceSegKm);
}

function semanaAtual() { const d = new Date(); const jan1 = new Date(d.getFullYear(), 0, 1);
  return d.getFullYear() + '-S' + Math.ceil((((d - jan1) / 864e5) + jan1.getDay() + 1) / 7); }
function desafioMesDe(st, modalidade = 'corrida') {
  const mes = new Date().toISOString().slice(0, 7);
  return st.participantes.map((p) => {
    const corridas = atividadesDe(st, p.id, modalidade).filter((c) => c.data.slice(0, 7) === mes);
    return { nome: p.nome, foto: p.foto || '',
      km: arred(corridas.reduce((s, c) => s + c.km, 0)),
      melhorPaceSegKm: melhorPaceSegKm(corridas) };
  }).sort((a, b) => b.km - a.km || desempatePace(a, b));
}
function fotosSemanaDe(st) {
  const sem = semanaAtual();
  return (st.fotosSemana || []).filter((f) => f.semana === sem).map((f) => {
    const autor = st.participantes.find((p) => p.id === f.participanteId);
    // Dados da última corrida do autor viajam junto com a foto (snapshot
    // guardado no upload). Foto antiga, sem snapshot: usa a última corrida
    // atual do autor, pra galeria/Stories não pegarem a corrida de quem vê.
    const ultima = f.corrida || atividadesDe(st, f.participanteId, 'corrida')
      .sort((a, b) => String(b.inicio || b.data).localeCompare(String(a.inicio || a.data)))[0] || null;
    return { id: f.id, autor: autor ? autor.nome : '', foto: f.foto, legenda: f.legenda || '',
      votos: (f.votos || []).length, comDados: !!f.comDados,
      corrida: ultima ? { km: ultima.km, tempoSeg: ultima.tempoSeg || 0, data: ultima.data, titulo: ultima.titulo || '', rota: ultima.rota || '' } : null };
  }).sort((a, b) => b.votos - a.votos);
}

function eu(req, st) {
  const pid = lerAssinado(cookie(req, 'corredor'));
  return pid ? st.participantes.find((p) => p.id === pid) : null;
}
const ehAdmin = (req) => lerAssinado(cookie(req, 'organizador')) === 'admin';

// ---------- API pública ----------
app.get('/api/estado', async (req, res) => {
  const st = await carregar();
  const ranking = rankingDe(st);
  const rankingPedal = rankingDe(st, 'pedal');
  const totalPremio = ranking.length * 200;
  res.json({
    metaKm: META_KM, ano: st.config.ano, ranking, paceSemana: paceSemanaDe(st),
    desafioMes: desafioMesDe(st), mesAtual: new Date().toISOString().slice(0, 7),
    equipe: { km: arred(ranking.reduce((s2, p) => s2 + p.km, 0)), metaKm: ranking.length * META_KM,
      percentual: ranking.length ? Math.min(100, arred((ranking.reduce((s2, p) => s2 + p.km, 0) / (ranking.length * META_KM)) * 100)) : 0 },
    fotosSemana: fotosSemanaDe(st),
    // Área Pedal: ranking/meta próprios, SEM prêmio, sem R$200, sem aposta.
    pedal: { metaKm: META_PEDAL_KM, ranking: rankingPedal, paceSemana: paceSemanaDe(st, 'pedal'),
      desafioMes: desafioMesDe(st, 'pedal'),
      equipe: { km: arred(rankingPedal.reduce((s2, p) => s2 + p.km, 0)), metaKm: rankingPedal.length * META_PEDAL_KM,
        percentual: rankingPedal.length ? Math.min(100, arred((rankingPedal.reduce((s2, p) => s2 + p.km, 0) / (rankingPedal.length * META_PEDAL_KM)) * 100)) : 0 } },
    premio: { porPessoa: 200, total: totalPremio, primeiro: totalPremio * 0.5, segundo: totalPremio * 0.3, terceiro: totalPremio * 0.2 },
    stravaPronto: appStravaConfigurado(st, 1) || appStravaConfigurado(st, 2),
    bancoPermanente: !!pool,
  });
});

app.post('/api/cadastro', async (req, res) => {
  const st = await carregar();
  const nome = String(req.body.nome || '').trim().slice(0, 60);
  const pin = String(req.body.pin || '');
  if (nome.length < 2) return res.status(400).json({ erro: 'Escreve seu nome.' });
  if (pin.length < 4) return res.status(400).json({ erro: 'Cria um PIN/senha com pelo menos 4 números ou letras.' });
  if (st.participantes.some((p) => p.nome.toLowerCase() === nome.toLowerCase()))
    return res.status(400).json({ erro: 'Já tem um corredor com esse nome. Se é você, entra com seu PIN.' });
  const p = { id: id(), nome, pinHash: hashSenha(pin), criadoEm: new Date().toISOString(), strava: null, ultimaSync: null };
  st.participantes.push(p); await salvar();
  porCookie(res, 'corredor', assinar(p.id));
  res.json({ ok: true, nome: p.nome });
});

app.post('/api/entrar', async (req, res) => {
  const st = await carregar();
  const nome = String(req.body.nome || '').trim().toLowerCase();
  const p = st.participantes.find((x) => x.nome.toLowerCase() === nome);
  if (!p || !confereSenha(req.body.pin || '', p.pinHash))
    return res.status(401).json({ erro: 'Nome ou PIN não confere.' });
  porCookie(res, 'corredor', assinar(p.id));
  res.json({ ok: true, nome: p.nome });
});

app.post('/api/sair', (req, res) => { porCookie(res, 'corredor', '', 0); res.json({ ok: true }); });

app.get('/api/eu', async (req, res) => {
  const st = await carregar();
  const p = eu(req, st);
  if (!p) return res.json({ logado: false });
  const ordenar = (lista) => lista.sort((a, b) => String(b.inicio || b.data).localeCompare(String(a.inicio || a.data))).slice(0, 30);
  res.json({ logado: true, nome: p.nome, foto: p.foto||'', stravaConectado: !!p.strava, ultimaSync: p.ultimaSync,
    corridas: ordenar(atividadesDe(st, p.id, 'corrida')), pedais: ordenar(atividadesDe(st, p.id, 'pedal')) });
});

app.post('/api/foto', async (req, res) => {
  const st = await carregar(); const p = eu(req, st);
  if (!p) return res.status(401).json({ erro: 'Entra primeiro.' });
  const foto = String(req.body.foto || '');
  if (foto && (!foto.startsWith('data:image/') || foto.length > 400000))
    return res.status(400).json({ erro: 'Foto muito grande. Escolhe outra.' });
  p.foto = foto; await salvar(); res.json({ ok: true });
});

// Lançamento manual (pra quem correu sem Strava)

app.post('/api/foto-semana', async (req, res) => {
  const st = await carregar(); const p = eu(req, st);
  if (!p) return res.status(401).json({ erro: 'Entra primeiro.' });
  const foto = String(req.body.foto || '');
  if (!foto.startsWith('data:image/') || foto.length > 600000) return res.status(400).json({ erro: 'Foto muito grande. Escolhe outra.' });
  st.fotosSemana = st.fotosSemana || [];
  const sem = semanaAtual();
  // Snapshot da última corrida do autor: os dados sobem junto com a foto
  // e não mudam depois, mesmo se ele correr de novo.
  const ultima = atividadesDe(st, p.id, 'corrida')
    .sort((a, b) => String(b.inicio || b.data).localeCompare(String(a.inicio || a.data)))[0] || null;
  st.fotosSemana.push({ id: id(), participanteId: p.id, semana: sem, foto,
    legenda: String(req.body.legenda || '').slice(0, 80), votos: [],
    comDados: !!req.body.comDados,
    corrida: ultima ? { km: ultima.km, tempoSeg: ultima.tempoSeg || 0, data: ultima.data, titulo: ultima.titulo || '', rota: ultima.rota || '' } : null });
  await salvar(); res.json({ ok: true });
});
app.post('/api/votar-foto/:id', async (req, res) => {
  const st = await carregar(); const p = eu(req, st);
  if (!p) return res.status(401).json({ erro: 'Entra primeiro pra votar.' });
  const sem = semanaAtual();
  for (const f of (st.fotosSemana || []).filter((x) => x.semana === sem)) f.votos = (f.votos || []).filter((v) => v !== p.id);
  const alvo = (st.fotosSemana || []).find((f) => f.id === req.params.id && f.semana === sem);
  if (!alvo) return res.status(404).json({ erro: 'Foto não encontrada.' });
  alvo.votos.push(p.id); await salvar(); res.json({ ok: true });
});


app.post('/api/apagar-foto/:id', async (req, res) => {
  const st = await carregar(); const p = eu(req, st);
  if (!p) return res.status(401).json({ erro: 'Entra primeiro.' });
  st.fotosSemana = (st.fotosSemana || []).filter((f) => !(f.id === req.params.id && (f.participanteId === p.id || ehAdmin(req))));
  await salvar(); res.json({ ok: true });
});

app.post('/api/corrida-manual', async (req, res) => {
  const st = await carregar();
  const p = eu(req, st);
  if (!p) return res.status(401).json({ erro: 'Entra primeiro.' });
  const km = parseFloat(String(req.body.km).replace(',', '.'));
  const data = String(req.body.data || new Date().toISOString().slice(0, 10));
  if (!(km > 0 && km <= 1825)) return res.status(400).json({ erro: 'Quilômetros inválidos.' });
  if (!/^\d{4}-\d{2}-\d{2}$/.test(data) || parseInt(data.slice(0, 4), 10) !== st.config.ano)
    return res.status(400).json({ erro: `A data tem que ser do ano do desafio (${st.config.ano}).` });
  const tempoSeg = Math.max(0, Math.min(86400, parseInt(req.body.tempoSeg, 10) || 0));
  const modalidade = req.body.modalidade === 'pedal' ? 'pedal' : 'corrida';
  st.corridas.push({ id: id(), participanteId: p.id, modalidade, fonte: 'manual', stravaId: null, km: arred(km), tempoSeg, data, titulo: modalidade === 'pedal' ? 'Pedal manual' : 'Corrida manual' });
  await salvar(); res.json({ ok: true });
});

app.delete('/api/corrida/:id', async (req, res) => {
  const st = await carregar();
  const p = eu(req, st);
  if (!p) return res.status(401).json({ erro: 'Entra primeiro.' });
  st.corridas = st.corridas.filter((c) => !(c.id === req.params.id && c.participanteId === p.id && c.fonte === 'manual'));
  await salvar(); res.json({ ok: true });
});

// ---------- Strava (2 aplicativos: 10 atletas em cada um) ----------
// Quem já conectou fica no app gravado em p.strava.app (cadastro antigo,
// sem o campo, é do app 1). Conexão nova usa o app 2 se ele estiver
// configurado (ID + segredo); senão, usa o app 1 como antes.
function credenciaisStrava(st, app) {
  if (app === 2) return { app: 2, clientId: st.config.clientId2 || CLIENT_ID2_PADRAO,
    clientSecret: process.env.STRAVA_CLIENT_SECRET_2 || st.config.clientSecret2 || '' };
  return { app: 1, clientId: st.config.clientId || CLIENT_ID_PADRAO,
    clientSecret: process.env.STRAVA_CLIENT_SECRET || st.config.clientSecret || '' };
}
function appStravaConfigurado(st, app) {
  const c = credenciaisStrava(st, app);
  return !!(c.clientId && c.clientSecret);
}
function appDoParticipante(p) { return p && p.strava && p.strava.app === 2 ? 2 : 1; }
function escolherAppParaConectar(st, p) {
  if (p.strava) return appDoParticipante(p); // reconexão mantém o app dele
  return appStravaConfigurado(st, 2) ? 2 : 1; // novo: app 2 se configurado
}
function baseUrl(req) {
  if (process.env.PUBLIC_URL) return process.env.PUBLIC_URL.replace(/\/$/, '');
  const proto = req.headers['x-forwarded-proto'] || req.protocol;
  return `${proto}://${req.headers.host}`;
}
app.get('/auth/strava', async (req, res) => {
  const st = await carregar();
  const p = eu(req, st);
  if (!p) return res.redirect('/?erro=entra-primeiro');
  const cred = credenciaisStrava(st, escolherAppParaConectar(st, p));
  if (!cred.clientSecret) return res.redirect('/?erro=strava-nao-configurado');
  const params = new URLSearchParams({
    client_id: cred.clientId,
    redirect_uri: `${baseUrl(req)}/auth/strava/callback`,
    response_type: 'code', approval_prompt: 'auto',
    scope: 'read,activity:read_all', state: assinar(p.id + ':' + cred.app),
  });
  res.redirect('https://www.strava.com/oauth/authorize?' + params);
});

app.get('/auth/strava/callback', async (req, res) => {
  const st = await carregar();
  // state = "idDoParticipante:app" assinado (formato antigo, só o id, = app 1)
  const estadoState = lerAssinado(req.query.state || '') || '';
  const [pid, appState] = estadoState.split(':');
  const cred = credenciaisStrava(st, appState === '2' ? 2 : 1);
  const p = pid && st.participantes.find((x) => x.id === pid);
  if (!p || !req.query.code) return res.redirect('/?erro=strava-cancelado');
  try {
    const r = await fetch('https://www.strava.com/oauth/token', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ client_id: cred.clientId, client_secret: cred.clientSecret, code: req.query.code, grant_type: 'authorization_code' }),
    });
    const dados = await r.json();
    if (!r.ok || !dados.access_token) throw new Error('token');
    p.strava = { app: cred.app, athleteId: dados.athlete && dados.athlete.id, accessToken: dados.access_token, refreshToken: dados.refresh_token, expiresAt: dados.expires_at };
    await salvar();
    await sincronizar(st, p);
    try { await calcularResumoAnterior(st, p); } catch (e) { /* resumo tenta de novo ao abrir o espaço */ }
    await salvar();
    porCookie(res, 'corredor', assinar(p.id));
    res.redirect('/?strava=conectado');
  } catch (e) { res.redirect('/?erro=strava-falhou'); }
});

async function tokenValido(st, p) {
  if (!p.strava) return null;
  if (p.strava.expiresAt > Date.now() / 1000 + 60) return p.strava.accessToken;
  const cred = credenciaisStrava(st, appDoParticipante(p)); // refresh com a credencial do app dele
  const r = await fetch('https://www.strava.com/oauth/token', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ client_id: cred.clientId, client_secret: cred.clientSecret, refresh_token: p.strava.refreshToken, grant_type: 'refresh_token' }),
  });
  const dados = await r.json();
  if (!r.ok || !dados.access_token) throw new Error('refresh');
  p.strava.accessToken = dados.access_token;
  p.strava.refreshToken = dados.refresh_token;
  p.strava.expiresAt = dados.expires_at;
  return p.strava.accessToken;
}

// Desconecta revogando no Strava (libera a vaga no app dele) e limpa o
// cadastro, mantendo participante e corridas já somadas.
async function desconectarStrava(st, p) {
  if (!p || !p.strava) return;
  try {
    const token = await tokenValido(st, p).catch(() => p.strava.accessToken);
    await fetch('https://www.strava.com/oauth/deauthorize', {
      method: 'POST', headers: { Authorization: 'Bearer ' + token },
    });
  } catch (e) { /* mesmo se o Strava falhar, limpa aqui */ }
  p.strava = null; p.resumoAnterior = null;
}

const TIPOS_CORRIDA = ['Run', 'TrailRun', 'VirtualRun', 'Walk', 'Hike'];
const TIPOS_PEDAL = ['Ride','VirtualRide','EBikeRide','MountainBikeRide','GravelRide','EMountainBikeRide'];
async function sincronizar(st, p) {
  const token = await tokenValido(st, p);
  if (!token) return { novas: 0 };
  const depois = Math.floor(new Date(`${st.config.ano}-01-01T00:00:00Z`).getTime() / 1000);
  const antes = Math.floor(new Date(`${st.config.ano + 1}-01-01T00:00:00Z`).getTime() / 1000);
  let novas = 0;
  for (let pagina = 1; pagina <= 10; pagina++) {
    const r = await fetch(`https://www.strava.com/api/v3/athlete/activities?after=${depois}&before=${antes}&per_page=100&page=${pagina}`,
      { headers: { Authorization: 'Bearer ' + token } });
    if (!r.ok) throw new Error('atividades ' + r.status);
    const atividades = await r.json();
    if (!atividades.length) break;
    for (const a of atividades) {
      const tipo = a.sport_type || a.type;
      const modalidade = TIPOS_PEDAL.includes(tipo) ? 'pedal' : TIPOS_CORRIDA.includes(tipo) ? 'corrida' : null;
      if (!modalidade) continue;
      const existente = st.corridas.find((c) => c.stravaId === a.id);
      const registro = {
        id: existente ? existente.id : id(), participanteId: p.id, modalidade, fonte: 'strava', stravaId: a.id,
        km: arred(a.distance / 1000), tempoSeg: a.moving_time || a.elapsed_time || 0, data: String(a.start_date_local || a.start_date).slice(0, 10),
        titulo: a.name || (modalidade === 'pedal' ? 'Pedal' : 'Corrida'), rota: (a.map && a.map.summary_polyline) || '',
        inicio: a.start_date_local || a.start_date || '',
      };
      if (existente) Object.assign(existente, registro);
      else { st.corridas.push(registro); novas++; }
    }
    if (atividades.length < 100) break;
  }
  p.ultimaSync = new Date().toISOString();
  return { novas };
}


// Resumo do ano anterior (ex.: "Seu 2026"): busca no Strava UMA vez e guarda
// no cadastro do corredor. Antes buscava ao vivo a cada abertura da tela, sem
// guardar nada: se o Strava falhasse/limitasse (429), a tela ficava em branco
// sem aviso — foi o que aconteceu com quem entrou depois (Felipe, 01/01/2027).
async function calcularResumoAnterior(st, p) {
  const ano = st.config.ano - 1;
  const token = await tokenValido(st, p);
  const depois = Math.floor(new Date(`${ano}-01-01T00:00:00Z`).getTime() / 1000);
  const antes = Math.floor(new Date(`${ano + 1}-01-01T00:00:00Z`).getTime() / 1000);
  let km = 0, corridas = 0, maiorKm = 0, tempoSeg = 0, melhorPaceSegKm = null;
  const meses = Array(12).fill(0);
  for (let pagina = 1; pagina <= 20; pagina++) {
    const r = await fetch(`https://www.strava.com/api/v3/athlete/activities?after=${depois}&before=${antes}&per_page=100&page=${pagina}`,
      { headers: { Authorization: 'Bearer ' + token } });
    if (!r.ok) throw new Error('atividades ' + r.status);
    const atividades = await r.json();
    if (!atividades.length) break;
    for (const a of atividades) {
      if (!TIPOS_CORRIDA.includes(a.sport_type || a.type)) continue;
      const k = a.distance / 1000, t = a.moving_time || a.elapsed_time || 0;
      km += k; corridas++; tempoSeg += t; maiorKm = Math.max(maiorKm, k);
      const mes = parseInt(String(a.start_date_local || a.start_date).slice(5, 7), 10) - 1;
      if (mes >= 0 && mes < 12) meses[mes] += k;
      if (k >= 1 && t > 0) { const pace = t / k; if (!melhorPaceSegKm || pace < melhorPaceSegKm) melhorPaceSegKm = pace; }
    }
    if (atividades.length < 100) break;
  }
  const melhorMes = meses.indexOf(Math.max(...meses));
  p.resumoAnterior = { ano, km: arred(km), corridas, maiorKm: arred(maiorKm),
    tempoSeg, melhorPaceSegKm: melhorPaceSegKm ? Math.round(melhorPaceSegKm) : null,
    melhorMes: km > 0 ? melhorMes + 1 : null, melhorMesKm: arred(Math.max(...meses)),
    atualizadoEm: new Date().toISOString() };
  return p.resumoAnterior;
}
function resumoGuardadoValido(st, p) {
  const r = p.resumoAnterior;
  if (!r || r.ano !== st.config.ano - 1) return null;
  // Ano já fechado: com corridas, vale pra sempre. Zerado pode ser permissão
  // negada no Strava, então só vale por 1 hora e tenta de novo depois.
  if (r.corridas > 0) return r;
  return (Date.now() - new Date(r.atualizadoEm).getTime() < 3600e3) ? r : null;
}

app.get('/api/resumo-ano-anterior', async (req, res) => {
  const st = await carregar();
  const p = eu(req, st);
  if (!p) return res.status(401).json({ erro: 'Entra primeiro.' });
  if (!p.strava) return res.json({ conectado: false });
  const guardado = resumoGuardadoValido(st, p);
  if (guardado && req.query.atualizar !== '1') return res.json({ conectado: true, ...guardado });
  try {
    const resumo = await calcularResumoAnterior(st, p);
    await salvar();
    res.json({ conectado: true, ...resumo });
  } catch (e) {
    // Strava falhou/limitou: devolve o guardado antigo se tiver; senão avisa
    // (a tela mostra o aviso com botão de tentar de novo, não fica em branco).
    if (p.resumoAnterior && p.resumoAnterior.ano === st.config.ano - 1)
      return res.json({ conectado: true, ...p.resumoAnterior });
    res.status(502).json({ erro: 'O Strava não respondeu agora. Tenta de novo em alguns minutos.' });
  }
});

app.post('/api/sincronizar', async (req, res) => {
  const st = await carregar();
  const p = eu(req, st);
  if (!p || !p.strava) return res.status(400).json({ erro: 'Conecta seu Strava primeiro.' });
  try { const r = await sincronizar(st, p);
    if (!resumoGuardadoValido(st, p)) { try { await calcularResumoAnterior(st, p); } catch (e) {} }
    await salvar(); res.json({ ok: true, novas: r.novas }); }
  catch (e) { res.status(502).json({ erro: 'O Strava não respondeu agora. Tenta de novo em instantes.' }); }
});

app.post('/api/desconectar-strava', async (req, res) => {
  const st = await carregar();
  const p = eu(req, st);
  if (!p) return res.status(401).json({ erro: 'Entra primeiro.' });
  await desconectarStrava(st, p); await salvar(); res.json({ ok: true });
});

// Sincronização de todos (cron diário da Vercel ou botão do organizador)
app.get('/api/cron/sincronizar-todos', async (req, res) => {
  if (process.env.CRON_SECRET && req.headers.authorization !== 'Bearer ' + process.env.CRON_SECRET && !ehAdmin(req))
    return res.status(401).json({ erro: 'não autorizado' });
  const st = await carregar();
  let ok = 0, falhas = 0;
  for (const p of st.participantes.filter((x) => x.strava)) {
    try { await sincronizar(st, p); ok++; } catch (e) { falhas++; }
  }
  await salvar();
  res.json({ ok: true, sincronizados: ok, falhas });
});

// ---------- Organizador ----------
app.get('/api/organizador/estado', async (req, res) => {
  const st = await carregar();
  res.json({
    precisaCriarSenha: !st.config.adminHash && !process.env.ADMIN_PASSWORD,
    logado: ehAdmin(req),
    clientId: st.config.clientId || CLIENT_ID_PADRAO,
    segredoSalvo: appStravaConfigurado(st, 1),
    clientId2: st.config.clientId2 || CLIENT_ID2_PADRAO,
    segredo2Salvo: appStravaConfigurado(st, 2),
    conectadosApp1: st.participantes.filter((p) => p.strava && appDoParticipante(p) === 1).length,
    conectadosApp2: st.participantes.filter((p) => p.strava && appDoParticipante(p) === 2).length,
    ano: st.config.ano,
    participantes: ehAdmin(req) ? rankingDe(st) : [],
  });
});
app.post('/api/organizador/entrar', async (req, res) => {
  const st = await carregar();
  const senha = String(req.body.senha || '');
  if (!st.config.adminHash && !process.env.ADMIN_PASSWORD) {
    if (senha.length < 6) return res.status(400).json({ erro: 'Cria uma senha do organizador com pelo menos 6 caracteres.' });
    st.config.adminHash = hashSenha(senha); await salvar();
  } else if (process.env.ADMIN_PASSWORD ? senha !== process.env.ADMIN_PASSWORD : !confereSenha(senha, st.config.adminHash)) {
    return res.status(401).json({ erro: 'Senha do organizador não confere.' });
  }
  porCookie(res, 'organizador', assinar('admin'), 30);
  res.json({ ok: true });
});
app.post('/api/organizador/config', async (req, res) => {
  if (!ehAdmin(req)) return res.status(401).json({ erro: 'Entra como organizador primeiro.' });
  const st = await carregar();
  if (req.body.clientId) st.config.clientId = String(req.body.clientId).trim();
  if (req.body.clientSecret) st.config.clientSecret = String(req.body.clientSecret).trim();
  if (req.body.clientId2) st.config.clientId2 = String(req.body.clientId2).trim();
  if (req.body.clientSecret2) st.config.clientSecret2 = String(req.body.clientSecret2).trim();
  if (req.body.ano) st.config.ano = parseInt(req.body.ano, 10) || st.config.ano;
  await salvar();
  res.json({ ok: true, segredoSalvo: appStravaConfigurado(st, 1), segredo2Salvo: appStravaConfigurado(st, 2) });
});
app.post('/api/organizador/remover/:id', async (req, res) => {
  if (!ehAdmin(req)) return res.status(401).json({ erro: 'Entra como organizador primeiro.' });
  const st = await carregar();
  st.participantes = st.participantes.filter((p) => p.id !== req.params.id);
  st.corridas = st.corridas.filter((c) => c.participanteId !== req.params.id);
  await salvar(); res.json({ ok: true });
});
app.post('/api/organizador/desconectar-strava/:id', async (req, res) => {
  if (!ehAdmin(req)) return res.status(401).json({ erro: 'Entra como organizador primeiro.' });
  const st = await carregar();
  const p = st.participantes.find((x) => x.id === req.params.id);
  if (p && p.strava) { await desconectarStrava(st, p); await salvar(); }
  res.json({ ok: true });
});
app.get('/api/organizador/exportar.csv', async (req, res) => {
  if (!ehAdmin(req)) return res.status(401).send('Entra como organizador primeiro.');
  const st = await carregar();
  const linhas = ['posicao;nome;km_corrida;pontos;faltam_km;corridas;km_pedal'];
  rankingDe(st).forEach((r, i) => linhas.push(`${i + 1};${r.nome};${r.km};${r.pontos};${r.faltamKm};${r.corridas};${r.kmPedal}`));
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', 'attachment; filename="bora-correr-ibr.csv"');
  res.send('\ufeff' + linhas.join('\n'));
});

app.get('/saude', (req, res) => res.json({ ok: true }));

if (require.main === module) {
  const porta = process.env.PORT || 3000;
  app.listen(porta, () => console.log('Bora Correr IBR em http://localhost:' + porta));
}
module.exports = app;
