// Sabot Prédiction : module autonome, avec sa propre base Supabase (voir config.js)
const fs = require('fs'), path = require('path');
const api = require('./api'), store = require('./store');
const tg = require('./telegram');
const maxOf = p => p.max ?? 3;
// Un seul moteur prédit à la fois : celui du site (engine.js) quand il tourne, sinon celui de Supabase en relais.
// Sans la variable SABOT_SERVICE_KEY, le site ne fait qu'afficher et Supabase prédit seul.
if (process.env.SABOT_SERVICE_KEY) {
  const engine = require('./engine');
  (async function run() {
    try { await engine.tick(); } catch (e) { console.error('Moteur sabot du site :', e.message); }
    setTimeout(run, 5000);
  })();
}
const SUITS = ['❤️', '♦️', '♣️', '♠️'];
const zero = () => ({ '❤️': 0, '♦️': 0, '♣️': 0, '♠️': 0 });
let S = { out: zero(), absent: zero(), seen: [], last: 0, seenSuits: 0, history: [], side: { player: zero(), banker: zero() }, tests: 0, hits: 0, missed: 0, reason: 'En attente du moteur' };
let P = null, live = [], error = null, updated = null, sentToken = '';

// le moteur a besoin du token du bot du site pour envoyer sur Telegram
async function shareToken() {
  const token = tg.token();
  if (token === sentToken) return;
  await store.keep('token', token);
  sentToken = token;
}

async function refresh() {
  try {
    await shareToken();
    const d = await store.load();
    tg.restore(d.tg);
    await tg.upgrade(d.tg);
    if (d.etat && d.etat.S) S = d.etat.S;
    P = d.pred || null;
    updated = d.moteur ? d.moteur.at : null;
    error = d.moteur && d.moteur.erreur;
    if (updated && Date.now() - updated > 90000) error = 'Moteur Supabase arrêté';
    try { live = await api.fetchGames(); } catch (_) { live = []; }
  } catch (e) { error = e.message; }
  setTimeout(refresh, 3000);
}
refresh();

function state() {
  const rem = SUITS.map(s => ({ suit: s, left: 78 - S.out[s] })), total = rem.reduce((n, r) => n + r.left, 0);
  const counted = S.seen.length, sorted = [...rem].sort((a, b) => b.left - a.left);
  return { tie: counted > 0 && sorted[0].left === sorted[1].left, imports: 0, side: S.side, error, updated, total, reason: S.reason, missed: S.missed, counted,
    suits: rem.map(r => ({ ...r, p: 100 * r.left / total, absent: S.absent[r.suit] })),
    maxR: tg.maxR(), pred: P && { game: P.game, suit: P.suit, max: maxOf(P) }, tests: S.tests, hits: S.hits,
    random: counted ? 1 - Math.pow(1 - S.seenSuits / (4 * counted), tg.maxR() + 1) : 0, telegram: tg.status(), history: S.history, games: live.slice(0, 6) };
}

// Routes montées par le site principal sous /sabot (Express retire ce préfixe de req.url)
module.exports = (req, res) => {
  if (req.url === '/healthz') return res.end('ok');
  if (req.url === '/api/state') { res.setHeader('content-type', 'application/json'); return res.end(JSON.stringify(state())); }
  if (req.url === '/api/reset' && req.method === 'POST') {
    return store.keep('cmd', 'zero').then(() => res.end('ok'), e => { res.statusCode = 502; res.end(e.message); });
  }
  if (req.url === '/api/telegram' && req.method === 'POST') {
    let body = '';
    req.on('data', c => { body += c; if (body.length > 2000) req.destroy(); });
    return req.on('end', async () => {
      try {
        const d = JSON.parse(body);
        await tg.save(d.chat, d.format, d.maxR);
        await store.keep('cmd', 'annuler'); // le moteur refait une prédiction dans le nouveau canal
        res.end('Enregistré : message envoyé dans le canal');
      } catch (e) { res.statusCode = 400; res.end(e.message); }
    });
  }
  res.setHeader('content-type', 'text/html; charset=utf-8');
  res.end(fs.readFileSync(path.join(__dirname, 'index.html')));
};
