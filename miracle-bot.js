// miracle-bot.js — bouton « 🪄 Miracle bot » (v167) : panneau « Surveillance des canaux » de Fusion2 v7, repris à l'identique.
//
// Le module utilise le token du bot du site et l'ID administrateur du site. Il n'appelle jamais getUpdates (un seul lecteur par
// token) : bot.js lui transmet les publications de canal reçues, ainsi que les messages envoyés par le bot du site.
//
// Règle (un cycle indépendant par canal source) :
//   waiting   — on attend une PERTE (❌) ou un ✅3️⃣ / ✅4️⃣ sur une prédiction du canal ;
//   armed     — la PROCHAINE nouvelle prédiction « ⚜️ #NUMÉRO | COSTUME | ⏳ » du canal est retransmise UNE seule fois dans le canal d'envoi ;
//   verifying — aucune autre prédiction de ce canal n'est retransmise avant le résultat de celle qui a été envoyée ;
//               les modifications du message source mettent à jour le MÊME message du canal d'envoi (jamais un second message).
// Dès qu'une perte / ✅3️⃣ / ✅4️⃣ arme le canal, une annonce « SOYEZ PRÊT ! » (avec l'écart maximal observé et un conseil différent à
// chaque fois) est envoyée dans le canal d'envoi ; elle est supprimée dès que la prédiction est envoyée.
// Sécurité : une réservation d'envoi non confirmée est marquée « Envoi à vérifier » et n'est JAMAIS renvoyée automatiquement.
// Réglages préremplis : miracle-bot-config.cjs (canaux, activation automatique, textes), appliqués seulement si rien n'est enregistré.
'use strict';

const store = require('./store');
const db = require('./db');
const fmt = require('./formats');
const channelName = require('./channel-name');
let seed = {};
try { seed = require('./miracle-bot-config.cjs') || {}; } catch (_) { seed = {}; }

const DB_KEY = 'miracle_bot_state';
const STORE_KEY = 'miracleBot';
const STOP_RANKS = [3, 4];       // ✅3️⃣ / ✅4️⃣ : traités comme une perte (mode « pertes de suite »)
const DEFAULT_MAX_R = 4;         // rattrapages affichés dans le message (format ≥ 1)
const MAX_R_LIMIT = 4;          // rattrapages : 0 à 4 maximum
const SEND_MAX = 20;             // prédictions envoyées d'affilée après le déclenchement : 1 à 20
const COUNT_MAX = 10;            // chaque compteur : 0 (non utilisé) à 10
const RATTRAPAGE_MAX = 4;        // rattrapage déclencheur : 1 à 4 (maximum 4)
const RULE_KEYS = ['losses', 'r1', 'r2', 'r3', 'r4'];
const RULE_NAMES = { losses: 'Perte', r1: 'R1', r2: 'R2', r3: 'R3', r4: 'R4' };
const DEFAULT_RULE = { losses: 1, r1: 0, r2: 0, r3: 1, r4: 1 };   // dès la 1re perte, ✅3️⃣ ou ✅4️⃣ ; R1 et R2 non utilisés
const SOURCES_MAX = 20;
const HISTORY_MAX = 2000;
const RESULTS_MAX = 2000;
const VERIFY_TIMEOUT_MS = 30 * 60 * 1000;   // résultat d'une prédiction envoyée jamais reçu : le canal reprend la surveillance après 30 min
const READS_MAX = 60;            // journal « Lu » affiché sur la page
const STALE_SECONDS = 300;       // une prédiction vieille de plus de 5 min n'est jamais retransmise
const HIST_MAX = 600;            // résultats lus par canal, gardés pour l'analyse intelligente
const PROPOSALS_KEEP = 30;       // propositions traitées (acceptées / refusées) gardées en historique
const DEFAULT_AI = { enabled: true, onLoss: true, onRattrapage: 3, every: 20, minSamples: 8, margin: 5 };

const DEFAULT_MESSAGES = {
  STAKES: 6,
  MIN_GAPS: 3,           // nombre minimal d'écarts observés avant d'annoncer une durée
  MAX_GAP_KEEP: 10800,   // écarts > 3 h ignorés (pause de nuit, interruption du canal)
  DEFAULT_GAP: 600,      // secondes : durée annoncée quand le canal n'a encore aucun écart mesuré (0 = « très bientôt »)
  GAP_WINDOW: 7200,      // secondes : le calcul de l'écart de chaque canal ne garde que les 2 dernières heures (il « reprend » en continu toutes les 2 h)
  ANNONCE: '✨━━━━━━━━━━━━━━━✨\n🔔 SOYEZ PRÊTS ! 🔔\n✨━━━━━━━━━━━━━━━✨\n\n🎯 Une nouvelle prédiction arrive\n⏳ dans moins de {duree}\n\n{conseil}\n\n⚜️ Restez concentrés et disciplinés ⚜️',
  ANNONCE_SANS_DUREE: '✨━━━━━━━━━━━━━━━✨\n🔔 SOYEZ PRÊTS ! 🔔\n✨━━━━━━━━━━━━━━━✨\n\n🎯 Une nouvelle prédiction arrive\n⏳ très bientôt\n\n{conseil}\n\n⚜️ Restez concentrés et disciplinés ⚜️',
  CONSEILS: [
    '💰 Gérez votre mise en tenant compte de votre banque : {mises} mises max.',
    '💰 Adaptez votre mise à votre banque, {mises} mises max.',
    '💰 Préparez votre banque : prévoyez {mises} mises max, pas une de plus.',
    '💰 Misez avec prudence : votre banque doit couvrir {mises} mises max.',
    '💰 Calculez votre mise de départ pour que votre banque tienne sur {mises} mises max.',
    '💰 Ne dépassez pas {mises} mises max et restez dans les limites de votre banque.',
    '💰 Votre banque d’abord : répartissez-la sur {mises} mises max.',
    '💰 Fixez votre mise selon votre banque, avec {mises} mises max au total.',
    '💰 Gardez la tête froide : {mises} mises max, selon votre banque.',
    '💰 Avant de miser, vérifiez que votre banque supporte {mises} mises max.',
    '💰 Une bonne gestion de banque : {mises} mises max, jamais plus.',
    '💰 Restez disciplinés : misez selon votre banque, {mises} mises max.',
  ],
};
const MESSAGES = { ...DEFAULT_MESSAGES, ...(seed.MESSAGES || {}) };

// ── heures favorables ───────────────────────────────────────────────────────────────────────────────────────────────────
// Heure ivoirienne = UTC. Pertes comptées sur les prédictions publiées de 00h à 12h, seulement si le canal a été suivi
// sans coupure depuis 00h ; annonce à 12h10 (le temps des derniers résultats), au plus tard à l'heure de début.
const FAV_GAP_MS = 10 * 60 * 1000;   // coupure de lecture plus longue : la matinée n'est plus considérée comme complète
const FAV_TARGETS = ['source', 'destinations', 'both'];
const FAV_TEXT = '✨━━━━━━━━━━━━━━━✨\n🟢 HEURES FAVORABLES 🟢\n✨━━━━━━━━━━━━━━━✨\n\n🕑 Aujourd’hui de {debut}h00 à {fin}h00 (heure d’Abidjan), les prédictions de {canal} seront favorables.\n\n⚠️ Aucun gain n’est garanti : misez avec prudence.\n\n💰 N’oubliez pas de rester sur vos 6 mises.\n✍️ Sossou Kouamé Appolinaire';
// prudence : 2 h (tranches paires) sans aucune perte → alerte pour la tranche qui commence 2 h plus tard
const BLOCK_MS = 2 * 3600 * 1000;
const CAUTION_TEXTS = [
  "⚠️ PRUDENCE\n\nDe {debut}h à {fin}h, ce ne sera pas favorable pour {canal} : prudence dans vos mises.\n\n💰 N’oubliez pas de rester sur vos 6 mises.\n✍️ Sossou Kouamé Appolinaire",
  "🛑 ALERTE MISE\n\nPour {canal}, de {debut}h à {fin}h ce ne sera pas favorable : prudence dans vos mises.\n\n💰 N’oubliez pas de rester sur vos 6 mises.\n✍️ Sossou Kouamé Appolinaire",
  "🔶 ATTENTION\n\nDe {debut}h à {fin}h, les prédictions de {canal} ne seront pas favorables : prudence dans vos mises.\n\n💰 N’oubliez pas de rester sur vos 6 mises.\n✍️ Sossou Kouamé Appolinaire",
  "🚧 ZONE DE PRUDENCE\n\nConseil pour {canal} : de {debut}h à {fin}h, ce ne sera pas favorable. Prudence dans vos mises.\n\n💰 N’oubliez pas de rester sur vos 6 mises.\n✍️ Sossou Kouamé Appolinaire",
  "👀 RESTEZ VIGILANTS\n\nDe {debut}h à {fin}h, {canal} ne sera pas favorable : misez avec prudence.\n\n💰 N’oubliez pas de rester sur vos 6 mises.\n✍️ Sossou Kouamé Appolinaire",
  "⚠️ PRUDENCE\n\nPour {canal}, entre {debut}h et {fin}h, ce ne sera pas favorable : prudence dans vos mises.\n\n💰 N’oubliez pas de rester sur vos 6 mises.\n✍️ Sossou Kouamé Appolinaire"
];
// 2 pertes (✅ rattrapage ≥ 3 ou ❌) dans les 2 h : la période qui suit est annoncée favorable
const FAV_2H_TEXTS = [
  "🟢 HEURE FAVORABLE 🟢\n\n🕑 De {debut}h à {fin}h, les prédictions de {canal} seront favorables.\n\n⚠️ Aucun gain n’est garanti : misez avec prudence.\n\n💰 N’oubliez pas de rester sur vos 6 mises.\n✍️ Sossou Kouamé Appolinaire",
  "✅ BONNE PÉRIODE ✅\n\nPour {canal}, de {debut}h à {fin}h, ce sera favorable.\n\n⚠️ Aucun gain n’est garanti : restez prudents.\n\n💰 N’oubliez pas de rester sur vos 6 mises.\n✍️ Sossou Kouamé Appolinaire",
  "🟢 FAVORABLE 🟢\n\nDe {debut}h à {fin}h, {canal} sera favorable.\n\n⚠️ Aucun gain n’est garanti : gardez votre discipline.\n\n💰 N’oubliez pas de rester sur vos 6 mises.\n✍️ Sossou Kouamé Appolinaire",
  "🕑 HEURE FAVORABLE\n\nEntre {debut}h et {fin}h, les prédictions de {canal} seront favorables.\n\n⚠️ Aucun gain n’est garanti : misez avec prudence.\n\n💰 N’oubliez pas de rester sur vos 6 mises.\n✍️ Sossou Kouamé Appolinaire"
];
// rattrapages configurés PAR canal (id → 0 à 4) ; un canal absent prend le réglage général « Rattrapages du canal »
function normalizeBy(v) {
  const out = {};
  const put = (k, val) => { const key = String(k).trim(); const i = parseInt(val, 10); if (key && Number.isFinite(i)) out[key] = Math.max(0, Math.min(4, i)); };
  if (typeof v === 'string') v.split(/[,;\n]+/).forEach((part) => { const mt = part.match(/^\s*(\S+?)\s*[=:]\s*(\d)\s*$/); if (mt) put(mt[1], mt[2]); });
  else if (v && typeof v === 'object') Object.entries(v).forEach(([k, val]) => put(k, val));
  return out;
}
// canaux à ANALYSER seulement (heures favorables / prudence) : lus par le bot, sans aucune prédiction retransmise ; l'annonce part dans le canal lui-même
function normalizeWatch(v) {
  const list = Array.isArray(v) ? v : String(v == null ? '' : v).split(/[\s,;]+/);
  const out = [];
  for (const raw of list) { let t = String(raw == null ? '' : raw).trim(); if (!t) continue; t = t.replace(/^https?:\/\/t\.me\//i, '@'); if (!out.includes(t)) out.push(t); }
  return out.slice(0, 20);
}
const isChannelId = (id) => /^-100\d+$/.test(id) || /^@[A-Za-z][A-Za-z0-9_]{4,}$/.test(id);
function normalizeFav(f) {
  const x = f && typeof f === 'object' ? f : {};
  const n = (v, lo, hi, def) => { const i = parseInt(v, 10); return Number.isFinite(i) ? Math.max(lo, Math.min(hi, i)) : def; };
  const start = n(x.start, 13, 23, 14);
  const from = n(x.cautionFrom, 0, 22, 0);
  return { caution: x.caution !== false, cautionFrom: from, cautionTo: n(x.cautionTo, from + 2, 24, 24), enabled: x.enabled !== false, minLosses: n(x.minLosses, 1, 50, 3), rattrapage: n(x.rattrapage, 0, 4, 4), favLosses: n(x.favLosses, 1, 20, 2), favLossesLow: n(x.favLossesLow, 1, 20, 4), rattrapageBy: normalizeBy(x.rattrapageBy), watchChannels: normalizeWatch(x.watchChannels), start, end: n(x.end, start + 1, 24, Math.max(22, start + 1)), target: FAV_TARGETS.includes(x.target) ? x.target : 'both' };
}
const emptyWatch = () => ({ last: 0, since: {}, preds: {}, results: {}, done: {}, warned: {}, variant: 0, lastAlert: {} });
const dayOf = (ms) => new Date(ms).toISOString().slice(0, 10);
const midnightOf = (ms) => Date.parse(dayOf(ms) + 'T00:00:00Z');
function noteDaily(source, post, parsed) {
  const w = m.watch; const key = source + ':' + post.message_id;
  if (Number.isFinite(post.date) && post.date > 0 && !w.preds[key]) {
    w.preds[key] = post.date * 1000;
    const keys = Object.keys(w.preds); if (keys.length > 1500) delete w.preds[keys[0]];
  }
  const R = normalizeFav(m.fav).rattrapage;
  const lost = parsed.status === 'lost' || (parsed.status === 'won' && (parsed.rank || 0) > R);
  if (parsed.status === 'pending') return;
  const at = w.preds[key] || Date.now();   // l'heure de la PRÉDICTION compte, pas celle du résultat
  const bag = w.results[source] || (w.results[source] = {});
  bag[dayOf(at) + ':' + parsed.target] = { at, lost, x: parsed.status === 'lost' ? -1 : (parsed.rank || 0) };   // x : -1 = ❌, sinon rang du ✅ (sert à la prudence : rattrapage ≥ 3 = perte)
}
const resultsBetween = (id, from, to) => Object.values(m.watch.results[id] || {}).filter((r) => r.at >= from && r.at < to);
// preuve de lecture continue : une date « suivi depuis » par canal, remise à zéro après une coupure
function heartbeat(now) {
  const w = m.watch;
  if (!m.enabled || !siteToken() || !readerCheck()) return;
  const before = w.last; const cut = !before || now - before > FAV_GAP_MS;
  let changed = cut || Math.floor(now / 60000) !== Math.floor(before / 60000);
  const since = {};
  for (const id of analysisIds()) { since[id] = !cut && w.since[id] ? w.since[id] : now; if (since[id] === now) changed = true; }
  w.since = since; w.last = now;
  if (changed) {
    const old = now - 36 * 3600 * 1000;
    for (const d of Object.keys(w.done)) if (d < dayOf(old)) delete w.done[d];
    for (const bag of Object.values(w.results)) for (const k of Object.keys(bag)) if (bag[k].at < old) delete bag[k];
    for (const k of Object.keys(w.warned)) if (w.warned[k].at < old) delete w.warned[k];
    persist();
  }
}
const coveredToday = (id, now) => !!m.watch.since[id] && m.watch.since[id] <= midnightOf(now);
const lossesToday = (id, now) => resultsBetween(id, midnightOf(now), midnightOf(now) + 12 * 3600 * 1000).filter((r) => r.lost).length;
const analysisIds = () => [...new Set([...m.sources, ...normalizeFav(m.fav).watchChannels])];   // canaux surveillés + canaux analysés seulement
const chatsFor = (f, id) => [...new Set([...(f.target !== 'destinations' ? [id] : []), ...(f.target !== 'source' ? m.destinations : [])])];
const nameIn = (chat, id) => (chat === id || !m.channelTitles[id] ? 'ce canal' : '« ' + m.channelTitles[id] + ' »');
async function favorableTick(now = Date.now()) {
  const f = normalizeFav(m.fav); const d = new Date(now); const minutes = d.getUTCHours() * 60 + d.getUTCMinutes();
  if (!f.enabled || !m.enabled || minutes < 12 * 60 + 10 || minutes >= f.start * 60) return;
  const today = dayOf(now);
  for (const id of m.sources) {
    const done = m.watch.done[today] || (m.watch.done[today] = {});
    if (done[id] || !coveredToday(id, now) || lossesToday(id, now) < f.minLosses) continue;
    const chats = chatsFor(f, id);
    done[id] = { at: now, losses: lossesToday(id, now), failed: [] };
    persist(); await waitDb();   // réservé AVANT l'envoi : jamais deux annonces après un redémarrage
    for (const chat_id of chats) {
      const name = nameIn(chat_id, id);
      const text = String(MESSAGES.FAVORABLE || FAV_TEXT).split('{debut}').join(f.start).split('{fin}').join(f.end).split('{canal}').join(name);
      try { await call('sendMessage', { chat_id, text }); }
      catch (e) { done[id].failed.push(chat_id + ' : ' + e.message); }
    }
    persist();
  }
}
// Analyse de chaque canal toutes les 2 h, à l'HEURE PILE (00h, 02h, 04h… heure d'Abidjan = UTC), sur la tranche de 2 h qui vient de finir.
// On ne compte QUE les pertes du canal (❌). Le nombre de rattrapages RÉGLÉ pour ce canal décide :
//   • canal réglé sur 1 ou 2 rattrapages : 4 pertes ou plus dans la tranche → heure actuelle +1 à +3 annoncée FAVORABLE ;
//     moins de 4 pertes → annoncée NON favorable (prudence dans les mises) ;
//   • canal réglé sur 3 rattrapages ou plus : 2 pertes ou plus → FAVORABLE ; aucune perte → NON favorable ; une seule perte → pas d'annonce.
//   (aucun résultat lu dans la tranche, ou canal pas suivi pendant toute la tranche → pas d'annonce)
const CAUTION_LATE_MS = 30 * 60 * 1000;   // une analyse manquée (arrêt du site) n'est pas annoncée plus de 30 min après l'heure pile
const cautionLost = (r) => (r.x === undefined ? !!r.lost : r.x === -1);
const channelR = (f, id) => (Object.prototype.hasOwnProperty.call(f.rattrapageBy, id) ? f.rattrapageBy[id] : f.rattrapage);
async function cautionTick(now = Date.now()) {
  const f = normalizeFav(m.fav); if (!f.caution || !m.enabled) return;
  const end = Math.floor(now / BLOCK_MS) * BLOCK_MS; const start = end - BLOCK_MS;   // UTC = heure d'Abidjan
  const hour = new Date(start).getUTCHours();
  if (now - end > CAUTION_LATE_MS || hour < f.cautionFrom || hour + 2 > f.cautionTo) return;
  const current = new Date(end).getUTCHours();   // heure actuelle au moment de l'annonce
  const debut = (current + 1) % 24; const fin = (current + 3) % 24;
  for (const id of analysisIds()) {
    const key = id + ':' + start;
    if (m.watch.warned[key] || !(m.watch.since[id] <= start)) continue;
    const seen = resultsBetween(id, start, end);
    if (!seen.length) continue;   // aucun résultat lu = on ne conclut rien
    const losses = seen.filter(cautionLost).length;
    const rc = channelR(f, id); const need = rc >= 3 ? f.favLosses : f.favLossesLow;
    const kind = losses >= need ? 'favorable' : (rc < 3 ? 'prudence' : (losses === 0 ? 'prudence' : null));
    if (!kind) continue;
    const custom = kind === 'favorable' ? MESSAGES.FAVORABLE_2H : MESSAGES.PRUDENCE;
    const list = Array.isArray(custom) && custom.length ? custom : (kind === 'favorable' ? FAV_2H_TEXTS : CAUTION_TEXTS);
    const mark = m.watch.warned[key] = { at: now, debut, fin, kind, losses, rattrapage: rc, failed: [] };
    const chats = [id]; const first = m.watch.variant; m.watch.variant = (first + chats.length) % list.length;   // l'annonce part dans le canal concerné (celui qui est analysé), jamais ailleurs
    persist(); await waitDb();   // réservé AVANT l'envoi
    for (let i = 0; i < chats.length; i++) {
      const text = String(list[(first + i) % list.length]).split('{debut}').join(debut).split('{fin}').join(fin).split('{canal}').join(nameIn(chats[i], id));
      try { await sendAlert(chats[i], text); }
      catch (e) { mark.failed.push(chats[i] + ' : ' + e.message); }
    }
    persist();
  }
}
// détail du comptage d'une tranche de 2 h pour un canal : échantillons lus, pertes, seuil, verdict
function analyse(id, start, f = normalizeFav(m.fav)) {
  const samples = Object.entries(m.watch.results[id] || {}).filter(([, r]) => r.at >= start && r.at < start + BLOCK_MS)
    .map(([k, r]) => ({ target: Number(k.split(':')[1]), at: r.at, x: r.x, lost: cautionLost(r) })).sort((a, b) => a.at - b.at);
  const losses = samples.filter((s) => s.lost).length; const rc = channelR(f, id); const need = rc >= 3 ? f.favLosses : f.favLossesLow;
  const kind = !samples.length ? null : losses >= need ? 'favorable' : (rc < 3 || losses === 0 ? 'prudence' : null);
  return { id, start, samples, losses, need, rattrapage: rc, kind, complete: !!m.watch.since[id] && m.watch.since[id] <= start };
}
// envoie une alerte puis, seulement si l'envoi a réussi, efface l'alerte précédente du même canal
async function sendAlert(chat_id, text) {
  const r = await call('sendMessage', { chat_id, text });
  const last = m.watch.lastAlert || (m.watch.lastAlert = {}); const old = last[chat_id];
  if (old) (m.deletions = m.deletions || []).push({ chat_id, message_id: old, attempts: 0, next: 0, quiet: true });
  if (r && r.message_id) last[chat_id] = r.message_id;
  persist();
}
async function cautionTest() {
  return locked(async () => {
    const ids = analysisIds(); if (!ids.length) throw new Error('Aucun canal à analyser : renseigne les canaux puis enregistre.');
    const h = new Date().getUTCHours(); const failed = [];
    for (const id of ids) {
      const list = Array.isArray(MESSAGES.PRUDENCE) && MESSAGES.PRUDENCE.length ? MESSAGES.PRUDENCE : CAUTION_TEXTS;
      const text = '🧪 TEST\n\n' + String(list[0]).split('{debut}').join((h + 1) % 24).split('{fin}').join((h + 3) % 24).split('{canal}').join('ce canal');
      try { await sendAlert(id, text); } catch (e) { failed.push(`${id} (${e.message})`); }
    }
    if (failed.length) throw new Error('Test non envoyé dans : ' + failed.join(' ; '));
  });
}
// au démarrage : journal de lecture du site vidé, messages « 👁 » du chat privé supprimés (Telegram : moins de 48 h)
function clearJournal() {
  for (const d of [...(m.readMsgs || []), ...(m.logMsgs || [])]) (m.deletions = m.deletions || []).push({ chat_id: d.chat_id, message_id: d.message_id, attempts: 0, next: 0, quiet: true });
  m.reads = []; m.readMsgs = []; m.logMsgs = [];
}
const lastWarning = (id) => Object.entries(m.watch.warned).filter(([k]) => k.startsWith(id + ':')).map(([, v]) => v).sort((a, b) => b.at - a.at)[0] || null;
function favorableStatus(now = Date.now()) {
  return analysisIds().map((id) => ({ id, title: m.channelTitles[id] || '', losses: lossesToday(id, now), complete: coveredToday(id, now), since: m.watch.since[id] || null, done: (m.watch.done[dayOf(now)] || {})[id] || null, warning: lastWarning(id) }));
}

const initial = () => ({
  since: 0, reads: [], sources: [], destinations: [], format: 0, maxR: DEFAULT_MAX_R, rules: {}, ai: { ...DEFAULT_AI }, notify: { proposals: true, triggers: true, reads: false }, proposals: [], enabled: false, channels: {}, history: [], fav: normalizeFav(), watch: emptyWatch(),
  error: '', checked: null, deletions: [], lastConseil: undefined, autoStarted: false, channelTitles: {},
});
let m = initial();
let running = false;
let chain = Promise.resolve();   // une opération à la fois, dans l'ordre d'arrivée
function locked(fn) {
  const p = chain.then(async () => { running = true; try { return await fn(); } finally { running = false; } });
  chain = p.catch(() => {});
  return p;
}
let tokenProvider = () => '';
let readerCheck = () => true;   // le bot du site lit-il les canaux ?
const setReaderCheck = (fn) => { readerCheck = fn; };
let adminProvider = () => '';
const setTokenProvider = (fn) => { tokenProvider = fn; };
const setAdminId = (fn) => { adminProvider = fn; };
const siteToken = () => String(tokenProvider() || '');
const adminChat = () => { const id = String(adminProvider() || '').trim(); return /^\d{3,15}$/.test(id) ? id : ''; };

// ── lecture d'un message (format Fusion2) ───────────────────────────────────────────────────────────────────────────────
function parsePrediction(text) {
  if (typeof text !== 'string') return null;
  const clean = text.replace(/[\uFE0E\uFE0F]/g, '').replace(/N°\s*:\s*N\s*(?=\d)/g, '#').replace(/([#№])\s*[NＮ]\s*(?=\d)/giu, '$1');
  const match = clean.match(/^\s*(?:[⚜🔱🎯🔮]\s*)?[#№]\s*(\d+)\s*[|｜:\-–]\s*([♦♥❤♠♣])\s*[|｜:\-–]?\s*(.*?)\s*$/u);
  if (!match) return parseLoose(clean);
  const target = Number(match[1]);
  if (!Number.isSafeInteger(target) || target < 1) return null;
  const suffix = match[3];
  let status = 'pending'; let rank = null;
  if (suffix === '❌') status = 'lost';
  else if (/^✅(?:[0-9]\u20E3|R\+\d+|\d+)?$/u.test(suffix)) { status = 'won'; const n = suffix.match(/\d+/); rank = n ? Number(n[0]) : null; }
  else if (suffix !== '' && suffix !== '⏳') return null;
  return { target, suit: match[2].replace('❤', '♥'), status, rank };
}
// Lecture tolérante : canaux dont la présentation diffère (texte autour, autre ordre…). Il faut un numéro « #N », un costume et UN seul état.
function parseLoose(clean) {
  const num = clean.match(/[#№]\s*(\d{1,6})(?!\d)/u); const suit = clean.match(/[♦♥❤♠♣]/u);
  if (!num || !suit) return null;
  const win = /✅|✔|🟢/u.test(clean); const lose = /❌|✖|🔴|🚫/u.test(clean);
  if (win && lose) return null;
  const target = Number(num[1]); if (!Number.isSafeInteger(target) || target < 1) return null;
  let status = 'pending'; let rank = null;
  if (lose) status = 'lost';
  else if (win) { status = 'won'; const r = clean.match(/✅\s*([0-9])\u20E3|✅\s*R?\+?(\d)\b|(?:rattrapage|R)\s*\+?\s*(\d)\b/iu); const d = r && (r[1] || r[2] || r[3]); rank = d != null ? Number(d) : null; }
  return { target, suit: suit[0].replace('❤', '♥'), status, rank };
}
// ── réglages : règle de déclenchement de chaque canal surveillé, format et rattrapages du message ───────────────────────
const clampInt = (v, lo, hi, def) => { const n = parseInt(v, 10); return Number.isFinite(n) ? Math.max(lo, Math.min(hi, n)) : def; };
// Chaque canal surveillé a 5 compteurs : Perte (❌), R1 (✅1️⃣), R2 (✅2️⃣), R3 (✅3️⃣), R4 (✅4️⃣).
// 0 = non utilisé · N = quand ce résultat est trouvé N fois, la prochaine prédiction du canal est envoyée (1 = dès le premier).
function normalizeRule(r) {
  const x = r && typeof r === 'object' ? r : {};
  const send = clampInt(x.send, 1, SEND_MAX, 1);
  if (x.mode && !RULE_KEYS.slice(1).some((k) => x[k] !== undefined)) {   // ancienne règle (mode perte / rattrapage) : convertie
    const out = { losses: 0, r1: 0, r2: 0, r3: 0, r4: 0 };
    if (x.mode === 'rattrapage') { const R = clampInt(x.rattrapage, 1, 4, 2); out.losses = 1; for (let j = R; j <= 4; j++) out['r' + j] = 1; }
    else { const k = clampInt(x.losses, 1, COUNT_MAX, 1); out.losses = k; out.r3 = k; out.r4 = k; }
    return { ...out, send };
  }
  const out = { send }; for (const k of RULE_KEYS) out[k] = clampInt(x[k], 0, COUNT_MAX, DEFAULT_RULE[k]);
  return out;
}
const ruleOf = (id) => normalizeRule(m.rules && m.rules[id]);
const isStopRank = (r) => Number.isInteger(r) && r >= STOP_RANKS[0];   // ✅3️⃣ et au-delà = perte
const isLoss = (p) => p.status === 'lost' || (p.status === 'won' && isStopRank(p.rank));
// message envoyé / modifié dans les canaux d'envoi : format 0 = message du canal source tel quel ; sinon format du site (1 à 108).
// Au-delà du nombre de rattrapages réglé, un ✅ du canal source est affiché ❌.
function messageFor(format, maxR, parsed, rawText) {
  if (!format) return { text: rawText, parse_mode: null };
  let status = null; let rattrapage = 0;
  if (parsed.status === 'lost') { status = 'perdu'; rattrapage = maxR; }
  else if (parsed.status === 'won') {
    const r = parsed.rank || 0;
    if (r > maxR) { status = 'perdu'; rattrapage = maxR; } else { status = 'gagne'; rattrapage = r; }
  }
  const out = fmt.renderMessage(format, { gameNumber: parsed.target, suit: parsed.suit, maxR, status, rattrapage, strategy: 'Miracle bot' }, null, { noAnimate: true });
  return { text: out.text, parse_mode: out.parse_mode || null };
}
const sendPayload = (chat_id, msg, extra = {}) => ({ chat_id, text: msg.text, ...(msg.parse_mode ? { parse_mode: msg.parse_mode } : {}), ...extra });
const validChannel = (id) => /^-100\d+$/.test(id) || /^@[A-Za-z][A-Za-z0-9_]{4,}$/.test(id);
function sourceId(post, sources) {
  const chat = post.chat || {};
  return sources.find((id) => id === String(chat.id) || (id.startsWith('@') && chat.username && id.slice(1).toLowerCase() === String(chat.username).toLowerCase()));
}

// ── Telegram (token propre au module) ───────────────────────────────────────────────────────────────────────────────────
async function call(method, payload, token = siteToken()) {
  if (!token) throw new Error('Aucun token sur le site : enregistrez le token du bot dans les réglages du site.');
  if (payload && typeof payload.text === 'string') payload = { ...payload, text: await channelName.fill(payload.text, payload.chat_id, (id) => call('getChat', { chat_id: id }, token)) };
  let res;
  try {
    res = await fetch(`https://api.telegram.org/bot${token}/${method}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(payload), signal: AbortSignal.timeout(8000) });
  } catch (_) { throw new Error('Telegram ne répond pas. Envoi non confirmé ; aucun nouvel essai automatique.'); }
  let data;
  try { data = await res.json(); } catch (_) { throw new Error('Réponse Telegram invalide.'); }
  // jamais de corps brut, d'URL ni d'erreur réseau dans les messages : ils pourraient contenir le token
  if (method === 'editMessageText' && !data.ok && data.description === 'Bad Request: message is not modified') return {};
  if (!res.ok || !data.ok) {
    throw new Error(res.status === 401 ? 'Token Telegram du site refusé. Vérifiez-le dans les réglages du site.'
      : res.status === 403 ? 'Le bot ne peut pas publier dans le canal. Vérifiez ses droits administrateur.'
          : `Telegram a refusé la demande (${res.status}). Vérifiez le canal et les droits du bot.`);
  }
  return data.result;
}

// ── annonce « Soyez prêt » ──────────────────────────────────────────────────────────────────────────────────────────────
function formatDuration(seconds) {
  const minutes = Math.max(1, Math.ceil(seconds / 60));
  if (minutes < 60) return `${minutes} min`;
  const h = Math.floor(minutes / 60); const r = minutes % 60;
  return r ? `${h} h ${r} min` : `${h} h`;
}
// Écart entre prédictions : calculé SÉPARÉMENT pour chaque canal surveillé (jamais mélangé avec un autre canal) et uniquement
// sur les dernières GAP_WINDOW secondes (2 h) : les mesures plus anciennes sont oubliées, le calcul repart donc toutes les 2 h.
const gapWindowMs = () => Math.max(60, Number(MESSAGES.GAP_WINDOW) || 7200) * 1000;
function recentGaps(channel, now = Date.now()) {
  const limit = now - gapWindowMs();
  return ((channel && channel.gapLog) || []).filter((g) => g && g.at >= limit && g.s > 0);
}
// nombre minimal d'écarts avant d'annoncer le plus grand : propre à chaque canal (channel.minGaps, voir MIN_GAPS_BY_CHANNEL), sinon MIN_GAPS
const minGapsOf = (channel) => { const n = parseInt(channel && channel.minGaps, 10); return Number.isFinite(n) && n >= 1 ? Math.min(n, 50) : Math.max(1, Number(MESSAGES.MIN_GAPS) || 3); };
function maxGap(channel, minGaps = minGapsOf(channel), now = Date.now()) {
  const gaps = recentGaps(channel, now);
  return gaps.length >= minGaps ? Math.max(...gaps.map((g) => g.s)) : null;
}
function trackGap(channel, post, parsed, fresh) {
  if (!fresh || parsed.status !== 'pending') return;
  const t = Number.isFinite(post.date) && post.date > 0 ? post.date * 1000 : Date.now();
  if (channel.lastPredAt != null && t > channel.lastPredAt) {
    const gap = Math.round((t - channel.lastPredAt) / 1000);
    if (gap > 0 && gap <= Math.min(MESSAGES.MAX_GAP_KEEP, gapWindowMs() / 1000)) {
      channel.gapLog = recentGaps(channel); channel.gapLog.push({ at: t, s: gap });
      if (channel.gapLog.length > 200) channel.gapLog.splice(0, channel.gapLog.length - 200);
      channel.avgGap = Math.round(channel.gapLog.reduce((a, g) => a + g.s, 0) / channel.gapLog.length);   // écart moyen du canal, gardé après la remise à zéro
    }
  }
  if (channel.lastPredAt == null || t > channel.lastPredAt) channel.lastPredAt = t;
}
function pickConseil(count, last) {
  if (count <= 1) return 0;
  let i = Math.floor(Math.random() * count); if (i === last) i = (i + 1) % count; return i;
}
// Durée annoncée (« dans moins de … ») : toujours propre au canal. 1) assez d'écarts récents → le plus grand ; 2) au moins un écart récent ;
// 3) sinon l'écart moyen gardé du canal ; 4) à défaut, durée par défaut réglable (DEFAULT_GAP). null seulement si DEFAULT_GAP = 0.
function estimateGap(channel) {
  const strict = maxGap(channel);                       // assez d'écarts (minimum propre au canal) → le plus grand
  if (strict !== null) return strict;
  const avg = Number(channel && channel.avgGap);        // remise à zéro / pas assez d'écarts → l'écart MOYEN du canal « passe pour lui »
  if (Number.isFinite(avg) && avg > 0) return avg;
  const recent = recentGaps(channel);
  if (recent.length) return Math.max(...recent.map((g) => g.s));
  const def = Number(MESSAGES.DEFAULT_GAP);
  return Number.isFinite(def) && def > 0 ? def : null;
}
function announcementText(channel, conseilIndex) {
  const gap = estimateGap(channel);
  const list = Array.isArray(MESSAGES.CONSEILS) && MESSAGES.CONSEILS.length ? MESSAGES.CONSEILS : DEFAULT_MESSAGES.CONSEILS;
  const template = gap === null ? MESSAGES.ANNONCE_SANS_DUREE : MESSAGES.ANNONCE;
  return String(template).split('{conseil}').join(list[conseilIndex % list.length]).split('{duree}').join(gap === null ? '' : formatDuration(gap)).split('{mises}').join(String(MESSAGES.STAKES));
}
async function announce(channel) {
  const count = (Array.isArray(MESSAGES.CONSEILS) && MESSAGES.CONSEILS.length) || DEFAULT_MESSAGES.CONSEILS.length;
  const index = pickConseil(count, m.lastConseil); m.lastConseil = index;
  const a = channel.announce = { text: announcementText(channel, index), at: new Date().toISOString(), items: m.destinations.map((chatId) => ({ chatId, status: 'pending' })) };
  persist();
  for (const item of a.items) {
    try { const r = await call('sendMessage', { chat_id: item.chatId, text: a.text }); item.messageId = r.message_id; item.status = 'sent'; }
    catch (e) { item.status = 'uncertain'; item.error = e.message; m.error = 'Annonce non confirmée dans ' + item.chatId + ' : ' + e.message; }
    persist();
  }
}
// suppression de l'annonce (dans chaque canal d'envoi) dès que la prédiction est envoyée ; réessais espacés si Telegram refuse
function queueAnnouncementDeletion(channel) {
  const a = channel.announce;
  if (!a || !Array.isArray(a.items)) return;
  for (const item of a.items) {
    if (item.status !== 'sent' || !item.messageId) continue;
    (m.deletions = m.deletions || []).push({ chat_id: item.chatId, message_id: item.messageId, attempts: 0, next: 0 }); item.status = 'deleting';
  }
}
async function flushDeletions() {
  if (!m.deletions || !m.deletions.length) return;
  const keep = [];
  for (const d of m.deletions) {
    if (Date.now() < d.next) { keep.push(d); continue; }
    try { await call('deleteMessage', { chat_id: d.chat_id, message_id: d.message_id }); }
    catch (_) {
      d.attempts++; d.next = Date.now() + 10000;
      if (d.quiet) { if (d.attempts < 3) keep.push(d); }   // message du chat privé : quelques essais, sans alerte
      else if (d.attempts < 50) { keep.push(d); m.error = 'Suppression de l’annonce en attente : donnez au bot le droit « Supprimer les messages » dans le canal d’envoi.'; }
      else m.error = 'Annonce non supprimée après plusieurs essais : supprimez-la manuellement.';
    }
  }
  m.deletions = keep; persist();
}

// ── configuration intelligente : propose une nouvelle règle de déclenchement, JAMAIS appliquée sans validation de l'administrateur ──────
function normalizeAi(a) {
  const x = a && typeof a === 'object' ? a : {};
  return {
    enabled: x.enabled !== false,
    onLoss: x.onLoss !== false,
    onRattrapage: clampInt(x.onRattrapage, 0, RATTRAPAGE_MAX, DEFAULT_AI.onRattrapage),   // 0 = désactivé
    every: clampInt(x.every, 0, 200, DEFAULT_AI.every),                       // 0 = désactivé
    minSamples: clampInt(x.minSamples, 3, 100, DEFAULT_AI.minSamples),
    margin: clampInt(x.margin, 1, 50, DEFAULT_AI.margin),
  };
}
const aiOf = () => normalizeAi(m.ai);

// ── chat privé : signale à l'administrateur les configurations trouvées (déclencheur atteint / proposition intelligente) ──
function normalizeNotify(n) {
  const x = n && typeof n === 'object' ? n : {};
  return { proposals: x.proposals !== false, triggers: x.triggers !== false, reads: x.reads === true };
}
async function sendPrivate(text, extra = {}, onSent = null) {
  const chatId = adminChat(); if (!chatId || !siteToken()) return false;
  try { const r = await call('sendMessage', { chat_id: chatId, text, ...extra }); m.notifyError = ''; if (onSent) onSent(chatId, r); return true; }
  catch (e) { m.notifyError = 'Signalement à l’administrateur : ' + e.message + ' (ouvre la conversation avec le bot du site et envoie /start).'; return false; }
}
function notifyTrigger(source, label, reached) {
  const n = normalizeNotify(m.notify); if (!n.triggers) return;
  sendPrivate(`🎯 Configuration trouvée\n📡 ${channelLabel(source)}\n${label} → ${reached} atteint.\nDéclencheur atteint ; la prochaine prédiction de ce canal sera envoyée. Consulte la page Miracle bot pour vérifier l’envoi de l’annonce.`).catch(() => {});
}
function notifyProposal(p) {
  const n = normalizeNotify(m.notify); if (!n.proposals) return;
  const st = (x) => (x ? `${x.rate} % sur ${x.n} cas` : '—');
  sendPrivate(`💡 Nouvelle configuration proposée\n📡 ${channelLabel(p.source)}\nMotif : ${p.reason}\nActuelle : ${ruleText(p.current)} (${st(p.currentStats)})\nProposée : ${ruleText(p.proposed)} (${st(p.proposedStats)})\n\nRien ne change tant que tu n’as pas validé.`, { reply_markup: { inline_keyboard: [[{ text: '✅ Valider', callback_data: 'mb:a:' + p.id }, { text: '❌ Refuser', callback_data: 'mb:r:' + p.id }]] } }).catch(() => {});
}
// un résultat du canal source (✅ de rang N ou ❌), enregistré une seule fois
function recordResult(channel, post, parsed) {
  if (parsed.status === 'pending') return false;
  const key = post.message_id + ':' + parsed.status + ':' + parsed.rank;
  channel.hkeys = channel.hkeys || [];
  if (channel.hkeys.includes(key)) return false;
  channel.hkeys.push(key); if (channel.hkeys.length > 200) channel.hkeys.splice(0, channel.hkeys.length - 200);
  channel.hist = channel.hist || [];
  channel.hist.push(parsed.status === 'lost' ? -1 : (parsed.rank || 0));   // -1 = perte ❌, sinon rang du ✅ (0 = direct)
  if (channel.hist.length > HIST_MAX) channel.hist.splice(0, channel.hist.length - HIST_MAX);
  channel.sinceEval = (channel.sinceEval || 0) + 1;
  return true;
}
// type de résultat : 'losses' (❌), 'r1'..'r4' (✅ de rang 1 à 4) ; un ✅ direct (rang 0) ne compte pour aucun compteur
const kindOfOutcome = (o) => (o === -1 ? 'losses' : (o >= 1 && o <= 4 ? 'r' + o : null));
// rejoue l'historique du canal avec une règle : à chaque déclenchement, la prédiction suivante est « envoyée » et jugée
function simulateRule(hist, rule, maxR) {
  const rl = normalizeRule(rule); let counts = {}; let awaiting = false; let n = 0; let wins = 0;
  for (const o of hist) {
    if (awaiting) { n++; if (o !== -1 && o <= maxR) wins++; awaiting = false; }
    const kind = kindOfOutcome(o);
    if (!kind || !rl[kind]) continue;
    counts[kind] = (counts[kind] || 0) + 1;
    if (counts[kind] >= rl[kind]) { counts = {}; awaiting = true; }
  }
  return { n, wins, rate: n ? Math.round((wins / n) * 1000) / 10 : 0 };
}
const ruleKey = (r) => { const x = normalizeRule(r); return RULE_KEYS.map((k) => x[k]).join('-'); };
function ruleText(r) {
  const x = normalizeRule(r); const used = RULE_KEYS.filter((k) => x[k] > 0);
  return used.length ? used.map((k) => `${RULE_NAMES[k]} ×${x[k]}`).join(' · ') : 'aucun déclencheur';
}
function bestRuleFor(source, hist) {
  const ai = aiOf(); const maxR = m.format ? (m.maxR != null ? m.maxR : DEFAULT_MAX_R) : MAX_R_LIMIT;
  const cur = ruleOf(source); const curStats = simulateRule(hist, cur, maxR);
  const sets = [['losses'], ['losses', 'r4'], ['losses', 'r3', 'r4'], ['losses', 'r2', 'r3', 'r4'], ['r3', 'r4'], ['r4'], ['r1', 'r2', 'r3', 'r4', 'losses']];
  const cands = [];
  for (let k = 1; k <= 3; k++) for (const set of sets) { const c = { losses: 0, r1: 0, r2: 0, r3: 0, r4: 0 }; for (const key of set) c[key] = k; cands.push(c); }
  let best = null;
  for (const c of cands) {
    if (ruleKey(c) === ruleKey(cur)) continue;
    const st = simulateRule(hist, c, maxR);
    if (st.n < ai.minSamples) continue;
    if (!best || st.rate > best.stats.rate || (st.rate === best.stats.rate && st.n > best.stats.n)) best = { rule: normalizeRule(c), stats: st };
  }
  return { cur, curStats, best, maxR };
}
function smartAfterResult(source, channel, parsed, sentNow) {
  const ai = aiOf(); if (!ai.enabled) return;
  let reason = null;
  if (sentNow && ai.onLoss && (parsed.status === 'lost' || (parsed.status === 'won' && (parsed.rank || 0) > (m.format ? (m.maxR != null ? m.maxR : DEFAULT_MAX_R) : MAX_R_LIMIT)))) reason = 'perte sur une prédiction envoyée';
  else if (sentNow && ai.onRattrapage && parsed.status === 'won' && (parsed.rank || 0) >= ai.onRattrapage) reason = `rattrapage ${parsed.rank} sur une prédiction envoyée`;
  else if (ai.every && (channel.sinceEval || 0) >= ai.every) reason = `analyse périodique (${ai.every} résultats lus)`;
  if (reason) evaluateChannel(source, channel, reason);
}
function evaluateChannel(source, channel, reason) {
  channel.sinceEval = 0;
  const hist = channel.hist || []; const ai = aiOf();
  if (hist.length < ai.minSamples * 3) return null;
  const { cur, curStats, best } = bestRuleFor(source, hist);
  if (!best || best.stats.rate < curStats.rate + ai.margin) return null;   // pas d'amélioration nette : aucune proposition
  m.proposals = m.proposals || [];
  const pending = m.proposals.find((x) => x.source === source && x.status === 'pending');
  const rejected = m.proposals.find((x) => x.source === source && x.status === 'rejected' && x.ruleKey === ruleKey(best.rule) && hist.length - (x.histLen || 0) < 40);
  if (rejected) return null;   // refusée récemment : pas de nouvelle proposition identique avant 40 nouveaux résultats
  if (pending && pending.ruleKey === ruleKey(best.rule)) { pending.proposedStats = best.stats; pending.currentStats = curStats; pending.reason = reason; pending.at = new Date().toISOString(); persist(); return pending; }
  if (pending) { pending.status = 'replaced'; pending.decidedAt = new Date().toISOString(); }
  const proposal = { id: 'p' + Date.now().toString(36) + Math.random().toString(36).slice(2, 5), source, at: new Date().toISOString(), reason, status: 'pending', current: cur, proposed: best.rule, ruleKey: ruleKey(best.rule), currentStats: curStats, proposedStats: best.stats, histLen: hist.length };
  m.proposals.unshift(proposal);
  try { notifyProposal(proposal); } catch (_) { /* notification seulement */ }
  const keep = m.proposals.filter((x) => x.status === 'pending'); const done = m.proposals.filter((x) => x.status !== 'pending').slice(0, PROPOSALS_KEEP);
  m.proposals = [...keep, ...done].sort((a, b) => (a.at < b.at ? 1 : -1));
  persist(); return proposal;
}
// décision de l'administrateur : seule une acceptation applique la nouvelle règle
function applyDecision(input = {}) {
  const p = (m.proposals || []).find((x) => x.id === String(input.id) && x.status === 'pending');
  if (!p) throw new Error('Proposition introuvable ou déjà traitée.');
  if (input.decision === 'accept') {
    if (!m.sources.includes(p.source)) throw new Error('Ce canal n’est plus surveillé.');
    m.rules = m.rules || {}; m.rules[p.source] = normalizeRule({ ...p.proposed, send: ruleOf(p.source).send });
    if (m.channels[p.source]) m.channels[p.source].counts = {};
    p.status = 'accepted';
  } else if (input.decision === 'reject') p.status = 'rejected';
  else throw new Error('Décision invalide.');
  p.decidedAt = new Date().toISOString(); p.histLen = (m.channels[p.source] && m.channels[p.source].hist || []).length;
  persist(); return { decided: p.status, proposal: p };
}
const decideProposal = (input = {}) => locked(() => ({ decided: applyDecision(input).decided }));
const analyzeNow = () => locked(() => {   // bouton « Analyser maintenant » : même analyse, à la demande
  let found = 0;
  for (const id of m.sources) { const ch = m.channels[id]; if (ch && evaluateChannel(id, ch, 'analyse demandée par l’administrateur')) found++; }
  return { found };
});

// ── journal « Lu » : chaque message vérifié d'un canal surveillé ────────────────────────────────────────────────────────
// après chaque vérification de résultat : on efface du journal et du chat privé les anciens « Lu — pas de perte ni de R configuré trouvé »
function clearOldReads() {
  m.reads = (m.reads || []).filter((r) => r.found || !(r.result && r.result !== '⏳' && String(r.note || '').startsWith(NOTHING)));
  for (const d of m.readMsgs || []) (m.deletions = m.deletions || []).push({ chat_id: d.chat_id, message_id: d.message_id, attempts: 0, next: 0, quiet: true });
  m.readMsgs = [];
}
function logRead(source, post, parsed, note, found = false) {
  if (parsed && parsed.status !== 'pending') clearOldReads();
  const result = !parsed ? '' : parsed.status === 'lost' ? '❌' : parsed.status === 'won' ? '✅' + (parsed.rank != null ? parsed.rank : '') : '⏳';
  const entry = { source, messageId: post.message_id, target: parsed ? parsed.target : null, result, note, found, at: Date.now() };
  m.reads = [entry, ...(m.reads || []).filter((r) => r.source !== source || r.messageId !== post.message_id)].slice(0, READS_MAX);
  if (normalizeNotify(m.notify).reads && (!parsed || parsed.status !== 'pending')) {
    const nothing = !found && String(note || '').startsWith(NOTHING);
    sendPrivate(`👁 ${channelLabel(source)}\n${parsed ? '#' + parsed.target + ' ' + result : 'Message'} — ${note}`, {}, (chat_id, r) => { (nothing ? (m.readMsgs = m.readMsgs || []) : (m.logMsgs = m.logMsgs || [])).push({ chat_id, message_id: r.message_id }); persist(); }).catch(() => {});
  }
}
const NOTHING = 'Lu — pas de perte ni de R configuré trouvé';
const isStale = (post) => Number.isFinite(post.date) && post.date > 0 && Date.now() / 1000 - post.date > STALE_SECONDS;

// ── traitement d'une publication ────────────────────────────────────────────────────────────────────────────────────────
// modifie, sur le MÊME message de chaque canal d'envoi, le texte de la prédiction retransmise (résultat ajouté au message source)
async function retryEdits(record) {
  for (const t of record.targets || []) {
    if (!t.editNeeded || !t.messageId) continue;
    try { await call('editMessageText', sendPayload(t.chatId, { text: record.text, parse_mode: record.parseMode || null }, { message_id: t.messageId })); t.editNeeded = false; persist(); }
    catch (_) { m.error = 'Modification du résultat en attente.'; persist(); }
  }
}
async function processPost(post) {
  const source = sourceId(post, m.sources);
  if (!source) {   // canal analysé seulement (heures favorables / prudence) : on lit les résultats, aucun cycle ni retransmission
    const watched = sourceId(post, normalizeFav(m.fav).watchChannels);
    if (watched) {
      const wtext = post.text != null ? post.text : post.caption; const wp = parsePrediction(wtext);
      if (wp && Number.isInteger(post.message_id)) { noteDaily(watched, post, wp); if (post.chat && post.chat.title) m.channelTitles[watched] = String(post.chat.title).slice(0, 120); persist(); }
    }
    return;
  }
  const text = post.text != null ? post.text : post.caption;
  const parsed = parsePrediction(text);
  if (source) {   // diagnostic : le canal est bien lu ? ses messages sont-ils reconnus ?
    const ch0 = m.channels[source] || (m.channels[source] = { phase: 'waiting', lastMessageId: 0, lastTarget: null });
    ch0.seen = (ch0.seen || 0) + 1; ch0.lastSeenAt = Date.now();
    if (!parsed) { ch0.unreadable = (ch0.unreadable || 0) + 1; ch0.lastUnreadable = typeof text === 'string' ? text.slice(0, 80) : '(sans texte)'; }
    else ch0.unreadable = 0;
  }
  if (source && !parsed && Number.isInteger(post.message_id)) { logRead(source, post, null, NOTHING + ' (message sans numéro, costume ou état reconnu)'); persist(); }
  if (!source || !parsed || !Number.isInteger(post.message_id)) return;
  noteDaily(source, post, parsed);
  if (post.chat && post.chat.title) m.channelTitles[source] = String(post.chat.title).slice(0, 120);
  const channel = m.channels[source] || (m.channels[source] = { phase: 'waiting', lastMessageId: 0, lastTarget: null });
  if (channel.minGaps == null && seed.MIN_GAPS_BY_CHANNEL && seed.MIN_GAPS_BY_CHANNEL[source]) channel.minGaps = clampInt(seed.MIN_GAPS_BY_CHANNEL[source], 1, 50, MESSAGES.MIN_GAPS);
  const forwarded = m.history.find((h) => h.source === source && h.sourceMessageId === post.message_id);
  if (forwarded) {
    const next = messageFor(forwarded.format || 0, forwarded.maxR != null ? forwarded.maxR : DEFAULT_MAX_R, parsed, text);
    if (forwarded.text !== next.text) { forwarded.text = next.text; forwarded.parseMode = next.parse_mode; for (const t of forwarded.targets || []) if (t.messageId) t.editNeeded = true; persist(); }
  }
  if (forwarded) await retryEdits(forwarded);
  // prédiction vérifiée automatiquement (résultat connu et reporté sur le message) : on efface la mention « Envoi à vérifier » de l'historique
  if (forwarded && parsed.status !== 'pending' && !(forwarded.targets || []).some((t) => t.editNeeded)) {
    for (const t of forwarded.targets || []) if (t.messageId && t.status !== 'sent') { t.status = 'sent'; delete t.error; }
    if ((forwarded.targets || []).length && forwarded.targets.every((t) => t.status === 'sent')) {
      if (forwarded.status !== 'sent') { forwarded.status = 'sent'; if (m.error && m.error.startsWith('Envoi non confirmé')) m.error = ''; }
      persist();
    }
  }
  const fresh = post.message_id > channel.lastMessageId;
  if (fresh) channel.lastMessageId = post.message_id;
  trackGap(channel, post, parsed, fresh);
  const sentNow = !!m.history.find((h) => h.source === source && h.sourceMessageId === post.message_id);
  const recorded = recordResult(channel, post, parsed);
  if (recorded) { try { smartAfterResult(source, channel, parsed, sentNow); } catch (_) { /* analyse seulement */ } }
  if (!m.enabled) {
    if (parsed.status !== 'pending' && channel.phase === 'verifying' && post.message_id === channel.awaitingMessageId) { channel.phase = 'waiting'; channel.awaitingMessageId = null; }
    logRead(source, post, parsed, 'Lu — surveillance en pause, rien n’est compté'); persist(); return;
  }
  channel.results = channel.results || {};
  if (parsed.status !== 'pending') {
    const key = post.message_id + ':' + parsed.status + ':' + parsed.rank;
    if (channel.results[key]) { persist(); return; }
    channel.results[key] = true;
    const keys = Object.keys(channel.results); if (keys.length > RESULTS_MAX) delete channel.results[keys[0]];
  }
  if (parsed.status !== 'pending') {
    if (channel.phase === 'verifying') {
      const stale = channel.verifyingSince && Date.now() - channel.verifyingSince > VERIFY_TIMEOUT_MS;
      if (post.message_id !== channel.awaitingMessageId && !(post.message_id > channel.awaitingMessageId) && !stale) { logRead(source, post, parsed, 'Lu — ancien résultat, non compté'); persist(); return; }   // vieux résultat sans lien
      channel.awaitingMessageId = null;   // résultat attendu, ou plus récent / délai dépassé : le canal est libéré
      if (channel.remaining > 0) {   // série en cours : on attend la prédiction suivante, ce résultat ne compte pas
        channel.phase = 'armed'; channel.afterMessageId = channel.lastMessageId;
        channel.lastEvent = { at: Date.now(), text: `résultat reçu : encore ${channel.remaining} prédiction(s) à envoyer` };
        logRead(source, post, parsed, `Lu — série en cours : encore ${channel.remaining} prédiction(s)`); persist(); return;
      }
      channel.phase = 'waiting';
    }
    // règle propre à ce canal : compteurs Perte / R1 / R2 / R3 / R4 (0 = non utilisé ; N = N occurrences avant d'envoyer la prochaine prédiction)
    const rule = ruleOf(source);
    const kind = parsed.status === 'lost' ? 'losses' : (parsed.status === 'won' ? kindOfOutcome(parsed.rank || 0) : null);
    const label = '#' + parsed.target + ' ' + (parsed.status === 'lost' ? '❌' : '✅' + (parsed.rank != null ? parsed.rank : ''));
    let trigger = false; let note = '';
    if (kind && rule[kind] > 0 && channel.phase === 'waiting') {
      channel.counts = channel.counts || {};
      channel.counts[kind] = (channel.counts[kind] || 0) + 1;
      if (channel.counts[kind] >= rule[kind]) trigger = true;
      else note = `${RULE_NAMES[kind]} ${channel.counts[kind]}/${rule[kind]} : j’attends le suivant`;
    } else if (kind && !rule[kind]) note = `${RULE_NAMES[kind]} non utilisé (0)`;
    else if (!kind) note = 'résultat direct : rien à compter';
    const found = !!(kind && rule[kind] > 0);
    const name = kind === 'losses' ? 'Perte' : kind ? RULE_NAMES[kind] : '';
    logRead(source, post, parsed, !found ? NOTHING
      : trigger ? `Lu — ${name} trouvé : configuration atteinte, prochaine prédiction attendue`
        : channel.phase === 'waiting' ? `Lu — ${name} trouvé (${channel.counts[kind]}/${rule[kind]}) : on attend le suivant`
          : `Lu — ${name} trouvé, non compté : une prédiction est déjà attendue ou en vérification`, found);
    if (trigger && channel.phase === 'waiting') {
      const reached = `${RULE_NAMES[kind]} ×${rule[kind]}`;
      channel.phase = 'armed'; channel.remaining = rule.send; channel.counts = {}; channel.afterMessageId = channel.lastMessageId; channel.lastTarget = parsed.target;
      channel.lastEvent = { at: Date.now(), text: label + ' → configuration trouvée (' + reached + ') : annonce envoyée, en attente de la prédiction suivante' };
      persist();
      await announce(channel);
      notifyTrigger(source, label, reached);
    } else channel.lastEvent = { at: Date.now(), text: label + ' → ' + (note || 'canal en phase « ' + channel.phase + ' »') };
    persist(); return;
  }
  if (!m.history.some((h) => h.source === source && h.sourceMessageId === post.message_id)) logRead(source, post, parsed, 'Lu — résultat pas encore connu');
  if (isStale(post)) { persist(); return; }
  if (!fresh || channel.phase !== 'armed' || post.message_id <= channel.afterMessageId || parsed.target === channel.lastTarget) { persist(); return; }
  if (m.history.some((h) => h.source === source && h.sourceMessageId === post.message_id)) { persist(); return; }
  const out = messageFor(m.format || 0, m.maxR != null ? m.maxR : DEFAULT_MAX_R, parsed, text);
  const record = { source, sourceMessageId: post.message_id, target: parsed.target, text: out.text, parseMode: out.parse_mode, format: m.format || 0, maxR: m.maxR != null ? m.maxR : DEFAULT_MAX_R, destinations: [...m.destinations], status: 'pending', at: new Date().toISOString(), targets: m.destinations.map((chatId) => ({ chatId, status: 'pending', editNeeded: false })) };
  m.history.unshift(record); m.history = m.history.slice(0, HISTORY_MAX);
  channel.lastTarget = parsed.target; channel.afterMessageId = post.message_id; channel.phase = 'verifying'; channel.awaitingMessageId = post.message_id; channel.verifyingSince = Date.now();
  channel.remaining = Math.max(0, (channel.remaining || 1) - 1);
  logRead(source, post, parsed, 'Lu — prédiction retransmise', true);
  persist(); // réservation durable AVANT l'envoi : jamais de renvoi automatique après une incertitude réseau
  for (const t of record.targets) {
    try { const result = await call('sendMessage', sendPayload(t.chatId, out)); t.messageId = result.message_id; t.status = 'sent'; m.sentCount = (m.sentCount || 0) + 1; m.lastAt = Date.now(); }
    catch (e) { t.status = 'uncertain'; t.error = e.message; }
    persist();
  }
  record.status = record.targets.every((t) => t.status === 'sent') ? 'sent' : 'uncertain'; persist();
  if (record.status !== 'sent') m.error = 'Envoi non confirmé (« Envoi à vérifier ») : ' + record.targets.filter((t) => t.status !== 'sent').map((t) => t.chatId + ' : ' + t.error).join(' ; ') + ' Aucun renvoi automatique pour éviter un doublon.';
  queueAnnouncementDeletion(channel); persist();
  await flushDeletions();
}

// ── réception : publications transmises par le bot du site ──────────────────────────────────────────────────────────────
function onChannelPost(post) {
  if (!post || !post.chat || !(sourceId(post, m.sources) || sourceId(post, normalizeFav(m.fav).watchChannels))) return Promise.resolve();
  const at = post.edit_date || post.date;
  if (m.since && Number.isFinite(at) && at < m.since - 60) return Promise.resolve();   // antérieur à l'activation
  return locked(async () => {
    try { await processPost(post); m.checked = new Date().toISOString(); m.pollError = ''; }
    catch (e) { m.pollError = 'Erreur de traitement (' + post.chat.id + ') : ' + e.message; }
    persist();
  });
}
// message envoyé ou modifié par le bot du site lui-même (Telegram ne le lui renvoie pas)
function onOwnPost(chatId, text, messageId, edited = false) {
  if (typeof text !== 'string' || !Number.isInteger(messageId)) return Promise.resolve();
  const now = Math.floor(Date.now() / 1000);
  return onChannelPost({ chat: { id: chatId }, message_id: messageId, text, ...(edited ? { edit_date: now } : { date: now }) });
}
// boutons Valider / Refuser des propositions (messages envoyés à l'administrateur)
async function handleCallback(data) {
  const mt = String(data || '').match(/^mb:([ar]):(\S+)$/); if (!mt) return { answer: '' };
  try { const r = await locked(() => applyDecision({ id: mt[2], decision: mt[1] === 'a' ? 'accept' : 'reject' })); return { answer: r.decided === 'accepted' ? '✅ Configuration validée et utilisée.' : '❌ Proposition refusée.', done: true }; }
  catch (e) { return { answer: e.message.slice(0, 190) }; }
}

// entretien périodique : lecture de la base, résultats et suppressions en attente
async function monitorTick() {
  if (running) return;
  await locked(async () => {
    try {
      await loadSaved();
      if (dbDirty && loaded && db.ready) void scheduleDb();
      if (!siteToken()) return;
      if (loaded || !dbConfigured()) { heartbeat(Date.now()); await favorableTick(); await cautionTick(); }
      for (const record of m.history.filter((h) => (h.targets || []).some((t) => t.editNeeded && t.messageId))) await retryEdits(record);
      await flushDeletions();
    } catch (e) { m.pollError = e.message; }
  });
}

// ── vérification des droits du bot et des canaux ──
async function verifyMonitor() {
  const bot = await call('getMe', {}); const sources = [];
  for (const id of m.sources) {
    const chat = await call('getChat', { chat_id: id });
    if (chat.type !== 'channel') throw new Error('Chaque source doit être un canal Telegram.');
    const member = await call('getChatMember', { chat_id: chat.id, user_id: bot.id });
    if (!['administrator', 'creator'].includes(member.status)) throw new Error('Ajoutez le bot comme administrateur de chaque canal source.');
    sources.push(String(chat.id));
    if (String(chat.id) !== id && m.rules && m.rules[id] && !m.rules[String(chat.id)]) { m.rules[String(chat.id)] = m.rules[id]; delete m.rules[id]; } // canal saisi en @nom : la règle suit l'ID numérique
    if (chat.title) m.channelTitles[String(chat.id)] = String(chat.title).slice(0, 120);
  }
  const destinations = [];
  for (const id of m.destinations) {
    const destination = await call('getChat', { chat_id: id });
    if (destination.type !== 'channel' || sources.includes(String(destination.id))) throw new Error('Chaque canal d’envoi doit être un canal distinct des sources.');
    const member = await call('getChatMember', { chat_id: destination.id, user_id: bot.id });
    if (member.status !== 'creator' && !(member.status === 'administrator' && member.can_post_messages)) throw new Error(`Le bot doit pouvoir publier dans le canal d’envoi ${id}.`);
    destinations.push(String(destination.id));
    if (destination.title) m.channelTitles[String(destination.id)] = String(destination.title).slice(0, 120);
  }
  m.sources = [...new Set(sources)]; m.destinations = [...new Set(destinations)];
  persist();
}
// activation automatique après déploiement (une seule fois ; une pause manuelle est respectée)
async function autoStart() {
  if (!seed.AUTO_START || m.autoStarted || running) return;
  if (!loaded && dbConfigured()) return;   // jamais avant d'avoir relu la base (sinon les réglages enregistrés sont écrasés)
  if (m.enabled) { m.autoStarted = true; persist(); return; }
  if (!siteToken() || !m.sources.length || !m.destinations.length) return;
  await locked(async () => {
    try { await activate(); m.autoStarted = true; persist(); console.log('Miracle bot : surveillance activée automatiquement.'); }
    catch (e) { m.error = e.message; persist(); }
  });
}

// ── actions (routes du site) ────────────────────────────────────────────────────────────────────────────────────────────
function parseIds(value) {
  const list = Array.isArray(value) ? value : String(value == null ? '' : value).split(/[\s,;]+/);
  const out = [];
  for (const raw of list) { let t = String(raw == null ? '' : raw).trim(); if (!t) continue; t = t.replace(/^https?:\/\/t\.me\//i, '@'); if (!out.includes(t)) out.push(t); }
  return out;
}
async function configure(input = {}) {
  const out = await locked(async () => {
    await loadSaved();                 // la configuration enregistrée d'abord, la saisie ensuite
    const r = await configureLocked(input);
    if (!loaded) userEdited = true;    // base pas encore joignable : la saisie sera écrite à la reconnexion
    return r;
  });
  const ok = await waitDb();   // la base a-t-elle vraiment enregistré ?
  return { ...out, saved: ok === true, saveError: ok === true ? '' : (dbSave.error || 'enregistrement non confirmé par la base') };
}
async function configureLocked(input = {}) {
  const sources = input.sources !== undefined ? parseIds(input.sources) : m.sources;
  const destinations = input.destinations !== undefined || input.destination !== undefined ? parseIds(input.destinations !== undefined ? input.destinations : input.destination) : m.destinations;
  if (!sources.length || sources.length > SOURCES_MAX || sources.some((id) => !validChannel(id)) || !destinations.length || destinations.length > SOURCES_MAX || destinations.some((id) => !validChannel(id))) throw new Error('Utilisez entre 1 et 20 canaux à surveiller et entre 1 et 20 canaux d’envoi valides (-100… ou @nom).');
  if (destinations.some((id) => sources.includes(id))) throw new Error('Un canal d’envoi doit être différent des canaux surveillés.');
  let format = m.format || 0; let maxR = m.maxR != null ? m.maxR : DEFAULT_MAX_R;
  if (input.format !== undefined && input.format !== '') {
    const f = Number(input.format);
    if (!Number.isInteger(f) || f < 0 || f > fmt.FORMAT_COUNT) throw new Error(`Le format doit être un nombre entre 1 et ${fmt.FORMAT_COUNT} (0 = message du canal source tel quel).`);
    format = f;
  }
  if (input.maxR !== undefined && input.maxR !== '') {
    const r = Number(input.maxR);
    if (!Number.isInteger(r) || r < 0 || r > MAX_R_LIMIT) throw new Error(`Le nombre de rattrapages doit être un entier entre 0 et ${MAX_R_LIMIT}.`);
    maxR = r;
  }
  // règle de chaque canal surveillé : { id, losses, r1, r2, r3, r4 } — chaque valeur 0 (non utilisé) à 10
  const rules = {};
  const given = {};
  if (Array.isArray(input.rules)) { for (const r of input.rules) { if (r && r.id != null) given[String(r.id)] = r; } }
  else if (input.rules && typeof input.rules === 'object') { for (const [k, v] of Object.entries(input.rules)) given[String(k)] = v; }
  const ruleChanged = [];
  for (const id of sources) {
    if (given[id] !== undefined) {
      const g = given[id] || {};
      for (const k of RULE_KEYS) {
        if (g[k] !== undefined && g[k] !== '' && (!Number.isInteger(Number(g[k])) || Number(g[k]) < 0 || Number(g[k]) > COUNT_MAX)) throw new Error(`${RULE_NAMES[k]} : entier de 0 (non utilisé) à ${COUNT_MAX}.`);
      }
      if (g.send !== undefined && g.send !== '' && (!Number.isInteger(Number(g.send)) || Number(g.send) < 1 || Number(g.send) > SEND_MAX)) throw new Error(`Nombre de prédictions : entier de 1 à ${SEND_MAX}.`);
      const clean = {}; if (g.send !== undefined && g.send !== '') clean.send = Number(g.send);
      for (const k of RULE_KEYS) if (g[k] !== undefined && g[k] !== '') clean[k] = Number(g[k]);
      rules[id] = normalizeRule({ ...ruleOf(id), ...clean });
    } else rules[id] = ruleOf(id);
    if (ruleKey(rules[id]) !== ruleKey(ruleOf(id)) || rules[id].send !== ruleOf(id).send) ruleChanged.push(id);
  }
  let notify = normalizeNotify(m.notify);
  if (input.notify && typeof input.notify === 'object') notify = normalizeNotify({ ...notify, ...input.notify });
  let ai = m.ai || { ...DEFAULT_AI };
  if (input.ai && typeof input.ai === 'object') ai = normalizeAi({ ...ai, ...input.ai });
  if (input.fav && typeof input.fav === 'object') {
    if (input.fav.watchChannels !== undefined) {
      const w = normalizeWatch(input.fav.watchChannels);
      if (w.some((id) => !isChannelId(id))) throw new Error('Canaux à analyser : utilisez des identifiants -100… ou @nom (un par ligne, 20 au maximum).');
      if (w.some((id) => destinations.includes(id))) throw new Error('Un canal analysé ne peut pas être un canal d’envoi des prédictions : les messages se mélangeraient.');
    }
    m.fav = normalizeFav({ ...m.fav, ...input.fav });
  }
  const changed = destinations.join() !== m.destinations.join() || sources.join() !== m.sources.join();
  let paused = false;
  if (changed) {
    const wasEnabled = m.enabled;
    const keepChannels = {};   // canaux conservés : on garde leur historique de résultats (analyse intelligente) mais on repart en « attente »
    for (const id of sources) { const o = m.channels[id]; if (o) keepChannels[id] = { phase: 'waiting', lastMessageId: 0, lastTarget: null, hist: o.hist || [], hkeys: o.hkeys || [], gapLog: o.gapLog || [], lastPredAt: o.lastPredAt, seen: o.seen || 0, unreadable: 0 }; }
    const proposals = (m.proposals || []).filter((x) => sources.includes(x.source));
    m = { ...initial(), fav: m.fav, watch: m.watch, since: m.since, reads: (m.reads || []).filter((r) => sources.includes(r.source)), sources, destinations, format, maxR, rules, ai, notify, proposals, channels: keepChannels, history: m.history, channelTitles: m.channelTitles, sentCount: m.sentCount, lastAt: m.lastAt, autoStarted: true };
    persist();
    // Si la surveillance était active, on revérifie les nouveaux canaux et on la relance : plus besoin de tester puis réactiver à la main.
    if (wasEnabled) {
      try { await verifyMonitor(); m.enabled = true; m.error = ''; persist(); }
      catch (e) { m.error = e.message; persist(); paused = true; }
    } else paused = true;
  } else {
    m.format = format; m.maxR = maxR; m.rules = rules; m.ai = ai; m.notify = notify;
    for (const id of ruleChanged) if (m.channels[id]) { m.channels[id].counts = {}; m.channels[id].remaining = 0; if (m.channels[id].phase === 'armed') m.channels[id].phase = 'waiting'; } // règle modifiée : compteurs et série repartent à zéro
  }
  persist();
  // Enregistrer active aussi la surveillance dès que token, canaux surveillés et canaux d'envoi sont renseignés (avant : il fallait penser à cliquer sur « Activer »)
  if (!m.enabled && siteToken() && m.sources.length && m.destinations.length) {
    try { await activate(); paused = false; } catch (e) { m.error = e.message; persist(); paused = true; }
  }
  return { paused: !m.enabled };
}
// Activer = vérifier les canaux ; les messages antérieurs à l'activation sont ignorés
async function activate() {
  await verifyMonitor();
  for (const id of Object.keys(m.channels || {})) { const c = m.channels[id]; if (c && c.phase !== 'waiting') { c.phase = 'waiting'; c.awaitingMessageId = null; } if (c) c.remaining = 0; }
  m.since = Math.floor(Date.now() / 1000); m.enabled = true; m.error = ''; persist();
}
const start = () => locked(async () => { if (m.enabled) { await verifyMonitor(); return; } clearJournal(); await activate(); });
const stop = () => locked(() => { m.watch.since = {}; m.watch.last = 0; m.enabled = false; persist(); });
const ruleLabel = (id) => { const r = ruleOf(id); return RULE_KEYS.map((k) => `${RULE_NAMES[k]} ${r[k]}${r[k] ? '' : ' (non utilisé)'}`).join(' · ') + ` · Prédictions envoyées : ${r.send}`; };
const channelLabel = (id) => (m.channelTitles[id] ? `${m.channelTitles[id]} (${id})` : id);
function testText() {
  return ['⚜️ Miracle bot · droits et envoi confirmés (la réception reste à vérifier).' , m.enabled ? '🟢 Surveillance ACTIVE.' : '⏸️ Surveillance EN PAUSE : rien ne sera annoncé ni envoyé tant que tu n’as pas cliqué sur « Activer ».', '', 'ℹ️ Ce test confirme les droits et l’envoi, pas la réception. Publie un nouveau message dans chaque canal source après activation et vérifie le compteur « Lecture » sur le site.', '', '📡 Canaux surveillés :', ...m.sources.map((id) => `• ${channelLabel(id)}`), '', '📤 Canaux d’envoi des prédictions :', ...m.destinations.map((id) => `• ${channelLabel(id)}`), '', `🎨 Format : ${m.format ? m.format : 'message du canal tel quel'}${m.format ? ` · Rattrapages : ${m.maxR}` : ''}`, '', '🎯 Configuration de chaque canal surveillé (0 = non utilisé · 1 = dès le 1er trouvé · 2 = attend le 2e…) :', ...m.sources.map((id) => `• ${channelLabel(id)}\n   ${ruleLabel(id)}`), '', adminChat() ? '🔔 Les configurations trouvées sont signalées à l’administrateur du site.' : '🔕 Aucun ID administrateur sur le site : aucun signalement.'].join('\n');
}
const test = () => locked(async () => {
  await verifyMonitor();
  const text = testText(); const failed = [];
  for (const chat_id of m.destinations) { try { await call('sendMessage', { chat_id, text }); } catch (e) { failed.push(`${chat_id} (${e.message})`); } }
  if (failed.length) throw new Error('Message de test non envoyé dans : ' + failed.join(' ; '));
  if (adminChat()) { const ok = await sendPrivate('🔔 Miracle bot : les configurations trouvées te seront signalées ici.'); if (!ok) throw new Error(m.notifyError || 'Administrateur injoignable.'); }
});
const resetCycles = () => locked(() => { m.channels = {}; m.reads = []; m.error = ''; persist(); });
const config = () => ({ enabled: m.enabled, sources: [...m.sources], destinations: [...m.destinations] });
function setChannelTitle() { /* les titres sont lus par la vérification Telegram */ }

function previewOf() {
  if (!m.format) return null;
  try {
    const mr = m.maxR != null ? m.maxR : DEFAULT_MAX_R; const o = { maxR: mr, gameNumber: 1234, suit: '♦️' };
    return { pending: fmt.formatPreview(m.format, o), win: fmt.formatPreview(m.format, { ...o, status: 'gagné', rattrapage: Math.min(1, mr) }), loss: fmt.formatPreview(m.format, { ...o, status: 'perdu', rattrapage: mr }) };
  } catch (_) { return null; }
}
const PHASES = { waiting: 'En attente d’un résultat à compter', armed: 'Prochaine prédiction attendue', verifying: 'Vérification de la prédiction envoyée' };
function status() {
  return {
    ...config(), format: m.format || 0, maxR: m.maxR != null ? m.maxR : DEFAULT_MAX_R, formatCount: fmt.FORMAT_COUNT, preview: previewOf(),
    tokenSet: !!siteToken(), adminId: adminChat(), reads: (m.reads || []).map((r) => ({ ...r, title: m.channelTitles[r.source] || '' })), sentCount: m.sentCount || 0, lastAt: m.lastAt || null, lastError: m.pollError || m.error || null, checked: m.checked, running,
    channelTitles: m.channelTitles, destinationRows: m.destinations.map((id) => ({ id, title: m.channelTitles[id] || '' })),
    channels: m.sources.map((id) => {
      const ch = m.channels[id] || {}; const gap = maxGap(ch);
      const rule = ruleOf(id); const phase = ch.phase || 'waiting';
      let phaseLabel = PHASES[phase];
      if (phase === 'waiting') { const used = RULE_KEYS.filter((k) => rule[k] > 0); phaseLabel = used.length ? 'En attente : ' + used.map((k) => `${RULE_NAMES[k]} ${(ch.counts && ch.counts[k]) || 0}/${rule[k]}`).join(' · ') : 'Aucun déclencheur utilisé (tout est à 0)'; }
      if (phase !== 'waiting' && rule.send > 1) phaseLabel += ` — série : ${rule.send - (ch.remaining || 0)}/${rule.send} envoyée(s)`;
      return { id, title: m.channelTitles[id] || '', phase, phaseLabel, rule, counts: ch.counts || {}, maxGapSeconds: gap, maxGapLabel: gap === null ? '' : formatDuration(gap), gapCount: recentGaps(ch).length, gapWindowHours: gapWindowMs() / 3600000, seen: ch.seen || 0, lastEvent: ch.lastEvent || null, unreadable: ch.unreadable || 0, lastUnreadable: ch.lastUnreadable || '', lastSeenAt: ch.lastSeenAt || null, resultsKnown: (ch.hist || []).length };
    }),
    database: (() => { let st = {}; try { st = db.status(); } catch (_) { /* aucun */ } return { ready: !!db.ready, saveOk: dbSave.ok, saveAt: dbSave.at, saveError: dbSave.error, active: st.active || '', bases: (st.bases || []).map((b) => ({ nom: b.nom, etat: b.etat, url: b.url, erreur: b.erreur })) }; })(),
    fav: normalizeFav(m.fav), favorable: favorableStatus(),
    analysis: {
      live: analysisIds().map((id) => ({ ...analyse(id, Math.floor(Date.now() / BLOCK_MS) * BLOCK_MS), title: m.channelTitles[id] || '' })),
    },
    ai: aiOf(), notify: normalizeNotify(m.notify), notifyError: m.notifyError || '',
    proposals: (m.proposals || []).slice(0, 40).map((x) => ({ id: x.id, source: x.source, title: m.channelTitles[x.source] || '', at: x.at, decidedAt: x.decidedAt || null, reason: x.reason, status: x.status, current: x.current, proposed: x.proposed, currentLabel: ruleText(x.current), proposedLabel: ruleText(x.proposed), currentStats: x.currentStats, proposedStats: x.proposedStats })),
    proposalsPending: (m.proposals || []).filter((x) => x.status === 'pending').length,
    history: m.history.slice(0, 50).map((h) => ({ source: h.source, destinations: h.destinations || (h.destination ? [h.destination] : []), text: h.text, status: h.status, editNeeded: (h.targets || []).some((t) => t.editNeeded), at: h.at })),
  };
}

// ── sauvegarde (data.json + base) : le token n'est jamais renvoyé au navigateur ─────────────────────
let dbDirty = false;
// Enregistrement dans la base : AUCUN échec n'est plus ignoré (avant, une écriture refusée par la base — table inaccessible, droits manquants,
// base injoignable — était comptée comme réussie et les réglages se perdaient au redémarrage). Les écritures sont aussi mises en file :
// une seule à la fois, la plus récente gagne toujours (avant, deux écritures pouvaient arriver dans le désordre).
let dbSave = { ok: null, at: null, error: '' };
let dbWriting = null; let dbAgain = false;
function dbProblem() {
  try { const st = db.status(); const bad = (st.bases || []).filter((b) => b.etat !== 'ok').map((b) => `${b.nom} : ${b.etat}${b.erreur ? ' (' + String(b.erreur).slice(0, 90) + ')' : ''}`); return bad.length ? bad.join(' ; ') : (st.error || 'écriture refusée par la base'); }
  catch (_) { return 'base de données indisponible'; }
}
function scheduleDb() {
  if (!db.ready) { dbDirty = true; dbSave = { ok: false, at: Date.now(), error: 'Aucune base de données connectée : ' + dbProblem() }; return Promise.resolve(false); }
  if (dbWriting) { dbAgain = true; return dbWriting; }
  dbWriting = (async () => {
    try {
      do {
        dbAgain = false;
        const r = await db.setSetting(DB_KEY, JSON.stringify({ ...m }));
        if (r) { dbDirty = false; dbSave = { ok: true, at: Date.now(), error: '' }; }
        else { dbDirty = true; dbSave = { ok: false, at: Date.now(), error: dbProblem() }; }
      } while (dbAgain);
    } catch (e) { dbDirty = true; dbSave = { ok: false, at: Date.now(), error: e.message }; }
    finally { dbWriting = null; }
    return dbSave.ok === true;
  })();
  return dbWriting;
}
async function waitDb(ms = 8000) { const w = dbWriting || Promise.resolve(dbSave.ok === true); return Promise.race([w, new Promise((r) => setTimeout(() => r(null), ms))]); }
let loaded = false;       // vrai une fois la configuration de la base relue : rien n'est écrit en base avant
let userEdited = false;
function dbConfigured() { try { return !!db.status().configured; } catch (_) { return false; } }
async function loadSaved() {
  if (loaded || !db.ready) return;
  if (!userEdited) {
    const r = await db.readSetting(DB_KEY);
    if (!r.ok) return;   // lecture impossible : on réessaie, sans rien écraser
    if (r.value) { try { applySaved(JSON.parse(r.value)); } catch (_) { /* défauts */ } }
    applySeed();
  }
  clearJournal(); loaded = true; persist();
}
function persist() {
  const saved = { ...m };
  try { store.patch({ [STORE_KEY]: saved }); } catch (_) { /* suivi seulement */ }
  if (loaded) void scheduleDb();
}
function applySaved(saved) {
  if (!saved || typeof saved !== 'object') return;
  const next = { ...initial(), ...saved };
  if (saved.config && typeof saved.config === 'object') {   // ancienne forme (v164-166) : on reprend les canaux, en pause
    next.sources = parseIds(saved.config.sources).filter(validChannel); next.destinations = parseIds(saved.config.destination); next.enabled = false;
  }
  delete next.config; delete next.token; delete next.offset; delete next.primed;   // le token est celui du site
  next.reads = Array.isArray(next.reads) ? next.reads.slice(0, READS_MAX) : [];
  if (!Array.isArray(next.destinations)) next.destinations = [];
  if (next.destination) { if (!next.destinations.length) next.destinations = parseIds(next.destination); delete next.destination; } // ancienne forme : un seul canal d'envoi
  next.destinations = next.destinations.map(String);
  next.sources = Array.isArray(next.sources) ? next.sources.map(String) : [];
  next.history = Array.isArray(next.history) ? next.history.slice(0, HISTORY_MAX) : [];
  next.channels = next.channels && typeof next.channels === 'object' ? next.channels : {};
  next.channelTitles = next.channelTitles && typeof next.channelTitles === 'object' ? next.channelTitles : {};
  next.deletions = Array.isArray(next.deletions) ? next.deletions : [];
  next.format = Number.isInteger(next.format) && next.format >= 0 && next.format <= fmt.FORMAT_COUNT ? next.format : 0;
  next.maxR = Number.isInteger(next.maxR) && next.maxR >= 0 && next.maxR <= MAX_R_LIMIT ? next.maxR : DEFAULT_MAX_R;
  next.rules = next.rules && typeof next.rules === 'object' ? next.rules : {};
  next.ai = normalizeAi(next.ai);
  next.fav = normalizeFav(next.fav);
  next.watch = { ...emptyWatch(), ...(next.watch && typeof next.watch === 'object' ? next.watch : {}) };
  next.notify = normalizeNotify(next.notify);
  next.proposals = Array.isArray(next.proposals) ? next.proposals.filter((x) => x && x.id && x.source) : [];
  for (const h of next.history) {
    if (!h) continue;
    if (!Array.isArray(h.targets)) { h.targets = h.destination ? [{ chatId: h.destination, messageId: h.destinationMessageId, status: h.status === 'sent' ? 'sent' : 'uncertain', editNeeded: !!h.editNeeded }] : []; h.destinations = h.destination ? [h.destination] : []; }
    for (const t of h.targets) if (t.status === 'pending') t.status = 'uncertain';
    if (h.status === 'pending') h.status = 'uncertain';
  }
  for (const k of Object.keys(next.channels)) { const a = next.channels[k] && next.channels[k].announce; if (a && !Array.isArray(a.items)) delete next.channels[k].announce; } // ancienne annonce (un seul canal) : abandonnée // envoi interrompu par un redémarrage : jamais renvoyé
  m = next;
}
// Valeurs de miracle-bot-config.cjs : utilisées seulement si rien n'est encore enregistré.
function applySeed() {
  if (!seed || typeof seed !== 'object') return;
  if (!m.sources.length && Array.isArray(seed.SOURCES) && seed.SOURCES.length) m.sources = seed.SOURCES.map(String);
  const seedDest = Array.isArray(seed.DESTINATIONS) ? seed.DESTINATIONS : (seed.DESTINATION ? [seed.DESTINATION] : []);
  if (!m.destinations.length && seedDest.length) m.destinations = seedDest.map(String);
}
function restore() { try { const s = (store.read() || {})[STORE_KEY]; if (s) applySaved(s); } catch (_) { /* défauts */ } applySeed(); clearJournal(); startLoop(); }
async function restoreFromDb() {
  await locked(loadSaved);
  startLoop();
}
let timers = null;
function startLoop() {
  if (timers) return;
  timers = [setInterval(() => { void monitorTick(); }, 2000), setInterval(() => { void autoStart(); }, 30000), setTimeout(() => { void autoStart(); }, 3000)];
}

module.exports = { cautionTest, normalizeRule, decideProposal, analyzeNow, simulateRule, normalizeAi, monitorTick, onChannelPost, onOwnPost, handleCallback, setTokenProvider, setAdminId, setReaderCheck, parsePrediction, announcementText, configure, config, start, stop, test, resetCycles, status, setChannelTitle, persist, restore, restoreFromDb, startLoop };
