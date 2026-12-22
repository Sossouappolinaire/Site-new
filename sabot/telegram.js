const store = require('./store');
const formats = require('../formats');
// le token du bot est celui du site ; seuls le canal et le format sont gardés dans la base du sabot
const siteToken = () => String(require('../predictor').state.botToken || '');
let cfg = { chat: '', format: 0, maxR: 3 };
const EMOS = ['0️⃣', '1️⃣', '2️⃣', '3️⃣', '4️⃣', '5️⃣'];
const clampR = v => { const n = parseInt(v, 10); return n >= 0 && n <= 5 ? n : 3; };
const maxR = () => clampR(cfg.maxR);
let error = null, queue = Promise.resolve();

async function call(method, body) {
  const token = siteToken();
  if (!token) throw new Error('Aucun token sur le site : enregistrez-le dans Configuration');
  const r = await fetch(`https://api.telegram.org/bot${token}/${method}`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(10000),
  });
  const d = await r.json();
  if (!d.ok) throw new Error(d.description || 'Erreur Telegram');
  return d.result;
}
const ready = () => !!(siteToken() && cfg.chat);
// les moteurs envoient en texte simple : on retire les balises de mise en forme (formats 6, 7, 54, 80…)
const plain = ({ text, parse_mode }) => {
  if (parse_mode === 'HTML') return text.replace(/<[^>]+>/g, '').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&amp;/g, '&');
  if (parse_mode === 'Markdown') return text.replace(/[*_`]/g, '');
  return text;
};
// le moteur Supabase n'a pas les formats du site : on les prépare ici (987654 = numéro du jeu)
function templates(format, rattrapages) {
  if (!format) return null;
  const all = {};
  for (const suit of ['❤️', '♦️', '♣️', '♠️']) {
    const t = (status, rattrapage) => plain(formats.renderMessage(format, { gameNumber: 987654, suit, maxR: rattrapages, status, rattrapage }, null, { noAnimate: true }));
    all[suit] = { '⏳': t(null, -1), '❌': t('perdu', -1) };
    for (let r = 0; r <= 5; r++) all[suit]['✅' + r] = t('gagné', r);
  }
  return all;
}
async function upgrade(saved) {
  if (saved && saved.format && !saved.tpl) await store.keep('tg', { ...saved, tpl: templates(saved.format, clampR(saved.maxR)) });
}
async function save(chat, format, rattrapages) {
  const next = { chat: String(chat).trim(), format: Number(format) || 0, maxR: clampR(rattrapages) };
  if (!next.chat) throw new Error('ID du canal obligatoire');
  await call('sendMessage', { chat_id: next.chat, text: '🔔 Bot Sabot en direct activé.\nLes prédictions seront envoyées dans ce canal (vérification jusqu’à +' + next.maxR + ').' });
  next.tpl = templates(next.format, next.maxR);
  await store.keep('token', siteToken());
  await store.keep('tg', next);
  cfg = next; error = null;
}
const restore = saved => { if (saved) cfg = { chat: saved.chat || '', format: saved.format || 0, maxR: clampR(saved.maxR) }; };
module.exports = { maxR, restore, save, upgrade, token: siteToken, status: () => ({ ready: ready(), error: null }) };
