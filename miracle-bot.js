// miracle-bot.js — bouton « 🪄 Miracle bot » (v167) : panneau « Surveillance des canaux » de Fusion2 v7, repris à l'identique.
//
// Le module possède SON PROPRE token (de préférence un bot dédié créé avec BotFather) et lit lui-même les canaux avec
// getUpdates (channel_post + edited_channel_post), exactement comme le fichier Fusion2. Il ne dépend donc ni du bot principal
// du site, ni de ses droits, ni de sa lecture des messages.
//
// Règle (un cycle indépendant par canal source) :
//   waiting   — on attend une PERTE (❌) ou un ✅3️⃣ / ✅4️⃣ sur une prédiction du canal ;
//   armed     — la PROCHAINE nouvelle prédiction « ⚜️ #NUMÉRO | COSTUME | ⏳ » du canal est retransmise UNE seule fois dans le canal d'envoi ;
//   verifying — aucune autre prédiction de ce canal n'est retransmise avant le résultat de celle qui a été envoyée ;
//               les modifications du message source mettent à jour le MÊME message du canal d'envoi (jamais un second message).
// Dès qu'une perte / ✅3️⃣ / ✅4️⃣ arme le canal, une annonce « SOYEZ PRÊT ! » (avec l'écart maximal observé et un conseil différent à
// chaque fois) est envoyée dans le canal d'envoi ; elle est supprimée dès que la prédiction est envoyée.
// Sécurité : une réservation d'envoi non confirmée est marquée « Envoi à vérifier » et n'est JAMAIS renvoyée automatiquement.
// Réglages préremplis : miracle-bot-config.cjs (token, canaux, activation automatique, textes), appliqués seulement si rien n'est enregistré.
'use strict';

const store = require('./store');
const db = require('./db');
const fmt = require('./formats');
let seed = {};
try { seed = require('./miracle-bot-config.cjs') || {}; } catch (_) { seed = {}; }

const DB_KEY = 'miracle_bot_state';
const STORE_KEY = 'miracleBot';
const STOP_RANKS = [3, 4];       // ✅3️⃣ / ✅4️⃣ : traités comme une perte (mode « pertes de suite »)
const DEFAULT_MAX_R = 4;         // rattrapages affichés dans le message (format ≥ 1)
const MAX_R_LIMIT = 4;          // rattrapages : 0 à 4 maximum
const COUNT_MAX = 10;            // chaque compteur : 0 (non utilisé) à 10
const RATTRAPAGE_MAX = 4;        // rattrapage déclencheur : 1 à 4 (maximum 4)
const RULE_KEYS = ['losses', 'r1', 'r2', 'r3', 'r4'];
const RULE_NAMES = { losses: 'Perte', r1: 'R1', r2: 'R2', r3: 'R3', r4: 'R4' };
const DEFAULT_RULE = { losses: 1, r1: 0, r2: 0, r3: 1, r4: 1 };   // dès la 1re perte, ✅3️⃣ ou ✅4️⃣ ; R1 et R2 non utilisés
const SOURCES_MAX = 20;
const HISTORY_MAX = 2000;
const RESULTS_MAX = 2000;
const VERIFY_TIMEOUT_MS = 30 * 60 * 1000;   // résultat d'une prédiction envoyée jamais reçu : le canal reprend la surveillance après 30 min
const UPDATE_TYPES = ['channel_post', 'edited_channel_post', 'message', 'callback_query'];
const HIST_MAX = 600;            // résultats lus par canal, gardés pour l'analyse intelligente
const PROPOSALS_KEEP = 30;       // propositions traitées (acceptées / refusées) gardées en historique
const DEFAULT_AI = { enabled: true, onLoss: true, onRattrapage: 3, every: 20, minSamples: 8, margin: 5 };

const DEFAULT_MESSAGES = {
  STAKES: 5,
  MIN_GAPS: 3,           // nombre minimal d'écarts observés avant d'annoncer une durée
  MAX_GAP_KEEP: 10800,   // écarts > 3 h ignorés (pause de nuit, interruption du canal)
  GAP_WINDOW: 7200,      // secondes : le calcul de l'écart de chaque canal ne garde que les 2 dernières heures (il « reprend » en continu toutes les 2 h)
  ANNONCE: '⚠️ SOYEZ PRÊT !\nUne nouvelle prédiction arrive dans moins de {duree}.\n{conseil}',
  ANNONCE_SANS_DUREE: '⚠️ SOYEZ PRÊT !\nUne nouvelle prédiction arrive très bientôt.\n{conseil}',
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

const initial = () => ({
  token: '', sources: [], destinations: [], format: 0, maxR: DEFAULT_MAX_R, rules: {}, ai: { ...DEFAULT_AI }, notify: { chatId: '', proposals: true, triggers: true }, proposals: [], enabled: false, offset: 0, primed: false, channels: {}, history: [],
  error: '', checked: null, deletions: [], lastConseil: undefined, autoStarted: false, channelTitles: {},
});
let m = initial();
let running = false;       // un contrôle / une action à la fois (comme Fusion2 : 409 si occupé)

// ── lecture d'un message (format Fusion2) ───────────────────────────────────────────────────────────────────────────────
function parsePrediction(text) {
  if (typeof text !== 'string') return null;
  const clean = text.replace(/[\uFE0E\uFE0F]/g, '').replace(/([#№])\s*[NＮ]\s*(?=\d)/giu, '$1');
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
  if (x.mode && !RULE_KEYS.slice(1).some((k) => x[k] !== undefined)) {   // ancienne règle (mode perte / rattrapage) : convertie
    const out = { losses: 0, r1: 0, r2: 0, r3: 0, r4: 0 };
    if (x.mode === 'rattrapage') { const R = clampInt(x.rattrapage, 1, 4, 2); out.losses = 1; for (let j = R; j <= 4; j++) out['r' + j] = 1; }
    else { const k = clampInt(x.losses, 1, COUNT_MAX, 1); out.losses = k; out.r3 = k; out.r4 = k; }
    return out;
  }
  const out = {}; for (const k of RULE_KEYS) out[k] = clampInt(x[k], 0, COUNT_MAX, DEFAULT_RULE[k]);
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
async function call(method, payload, token = m.token) {
  if (!token) throw new Error('Ajoutez le token Telegram du bot de surveillance.');
  let res;
  try {
    res = await fetch(`https://api.telegram.org/bot${token}/${method}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(payload), signal: AbortSignal.timeout(8000) });
  } catch (_) { throw new Error('Telegram ne répond pas. Envoi non confirmé ; aucun nouvel essai automatique.'); }
  let data;
  try { data = await res.json(); } catch (_) { throw new Error('Réponse Telegram invalide.'); }
  // jamais de corps brut, d'URL ni d'erreur réseau dans les messages : ils pourraient contenir le token
  if (method === 'editMessageText' && !data.ok && data.description === 'Bad Request: message is not modified') return {};
  if (!res.ok || !data.ok) {
    throw new Error(res.status === 401 ? 'Token Telegram refusé. Saisissez-le à nouveau.'
      : res.status === 409 ? 'Token déjà utilisé par une autre lecture (autre application, autre bouton ou webhook). Utilisez un bot dédié à Miracle bot.'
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
function maxGap(channel, minGaps = MESSAGES.MIN_GAPS, now = Date.now()) {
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
    }
  }
  if (channel.lastPredAt == null || t > channel.lastPredAt) channel.lastPredAt = t;
}
function pickConseil(count, last) {
  if (count <= 1) return 0;
  let i = Math.floor(Math.random() * count); if (i === last) i = (i + 1) % count; return i;
}
function announcementText(channel, conseilIndex) {
  const gap = maxGap(channel);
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
      if (d.attempts < 50) { keep.push(d); m.error = 'Suppression de l’annonce en attente : donnez au bot le droit « Supprimer les messages » dans le canal d’envoi.'; }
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
  const id = String(x.chatId == null ? '' : x.chatId).trim();
  return { chatId: /^\d{3,15}$/.test(id) ? id : '', proposals: x.proposals !== false, triggers: x.triggers !== false };
}
async function sendPrivate(text, extra = {}) {
  const n = normalizeNotify(m.notify); if (!n.chatId || !m.token) return false;
  try { await call('sendMessage', { chat_id: n.chatId, text, ...extra }); m.notifyError = ''; return true; }
  catch (e) { m.notifyError = 'Chat privé : ' + e.message + ' (ouvre la conversation avec le bot et envoie /start).'; return false; }
}
function notifyTrigger(source, label, reached) {
  const n = normalizeNotify(m.notify); if (!n.chatId || !n.triggers) return;
  sendPrivate(`🎯 Configuration trouvée\n📡 ${channelLabel(source)}\n${label} → ${reached} atteint.\nDéclencheur atteint ; la prochaine prédiction de ce canal sera envoyée. Consulte la page Miracle bot pour vérifier l’envoi de l’annonce.`).catch(() => {});
}
function notifyProposal(p) {
  const n = normalizeNotify(m.notify); if (!n.chatId || !n.proposals) return;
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
    m.rules = m.rules || {}; m.rules[p.source] = normalizeRule(p.proposed);
    if (m.channels[p.source]) m.channels[p.source].counts = {};
    p.status = 'accepted';
  } else if (input.decision === 'reject') p.status = 'rejected';
  else throw new Error('Décision invalide.');
  p.decidedAt = new Date().toISOString(); p.histLen = (m.channels[p.source] && m.channels[p.source].hist || []).length;
  persist(); return { decided: p.status, proposal: p };
}
async function decideProposal(input = {}) { await busy(); const r = applyDecision(input); return { decided: r.decided }; }
async function analyzeNow() {   // bouton « Analyser maintenant » : même analyse, à la demande
  await busy(); let found = 0;
  for (const id of m.sources) { const ch = m.channels[id]; if (ch && evaluateChannel(id, ch, 'analyse demandée par l’administrateur')) found++; }
  return { found };
}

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
  const text = post.text != null ? post.text : post.caption;
  const parsed = parsePrediction(text);
  if (source) {   // diagnostic : le canal est bien lu ? ses messages sont-ils reconnus ?
    const ch0 = m.channels[source] || (m.channels[source] = { phase: 'waiting', lastMessageId: 0, lastTarget: null });
    ch0.seen = (ch0.seen || 0) + 1; ch0.lastSeenAt = Date.now();
    if (!parsed) { ch0.unreadable = (ch0.unreadable || 0) + 1; ch0.lastUnreadable = typeof text === 'string' ? text.slice(0, 80) : '(sans texte)'; }
    else ch0.unreadable = 0;
  }
  if (!source || !parsed || !Number.isInteger(post.message_id)) return;
  if (post.chat && post.chat.title) m.channelTitles[source] = String(post.chat.title).slice(0, 120);
  const channel = m.channels[source] || (m.channels[source] = { phase: 'waiting', lastMessageId: 0, lastTarget: null });
  const forwarded = m.history.find((h) => h.source === source && h.sourceMessageId === post.message_id);
  if (forwarded) {
    const next = messageFor(forwarded.format || 0, forwarded.maxR != null ? forwarded.maxR : DEFAULT_MAX_R, parsed, text);
    if (forwarded.text !== next.text) { forwarded.text = next.text; forwarded.parseMode = next.parse_mode; for (const t of forwarded.targets || []) if (t.messageId) t.editNeeded = true; persist(); }
  }
  if (forwarded) await retryEdits(forwarded);
  const fresh = post.message_id > channel.lastMessageId;
  if (fresh) channel.lastMessageId = post.message_id;
  trackGap(channel, post, parsed, fresh);
  const sentNow = !!m.history.find((h) => h.source === source && h.sourceMessageId === post.message_id);
  const recorded = recordResult(channel, post, parsed);
  if (recorded) { try { smartAfterResult(source, channel, parsed, sentNow); } catch (_) { /* analyse seulement */ } }
  if (!m.enabled) {
    if (parsed.status !== 'pending' && channel.phase === 'verifying' && post.message_id === channel.awaitingMessageId) { channel.phase = 'waiting'; channel.awaitingMessageId = null; }
    persist(); return;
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
      if (post.message_id !== channel.awaitingMessageId && !(post.message_id > channel.awaitingMessageId) && !stale) { persist(); return; }   // vieux résultat sans lien
      channel.phase = 'waiting'; channel.awaitingMessageId = null;   // résultat attendu, ou plus récent / délai dépassé : le canal est libéré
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
    if (trigger && channel.phase === 'waiting') {
      const reached = `${RULE_NAMES[kind]} ×${rule[kind]}`;
      channel.phase = 'armed'; channel.counts = {}; channel.afterMessageId = channel.lastMessageId; channel.lastTarget = parsed.target;
      channel.lastEvent = { at: Date.now(), text: label + ' → configuration trouvée (' + reached + ') : annonce envoyée, en attente de la prédiction suivante' };
      persist();
      await announce(channel);
      notifyTrigger(source, label, reached);
    } else channel.lastEvent = { at: Date.now(), text: label + ' → ' + (note || 'canal en phase « ' + channel.phase + ' »') };
    persist(); return;
  }
  if (!fresh || channel.phase !== 'armed' || post.message_id <= channel.afterMessageId || parsed.target === channel.lastTarget) { persist(); return; }
  if (m.history.some((h) => h.source === source && h.sourceMessageId === post.message_id)) { persist(); return; }
  const out = messageFor(m.format || 0, m.maxR != null ? m.maxR : DEFAULT_MAX_R, parsed, text);
  const record = { source, sourceMessageId: post.message_id, target: parsed.target, text: out.text, parseMode: out.parse_mode, format: m.format || 0, maxR: m.maxR != null ? m.maxR : DEFAULT_MAX_R, destinations: [...m.destinations], status: 'pending', at: new Date().toISOString(), targets: m.destinations.map((chatId) => ({ chatId, status: 'pending', editNeeded: false })) };
  m.history.unshift(record); m.history = m.history.slice(0, HISTORY_MAX);
  channel.lastTarget = parsed.target; channel.afterMessageId = post.message_id; channel.phase = 'verifying'; channel.awaitingMessageId = post.message_id; channel.verifyingSince = Date.now();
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

// chat privé avec le bot : /start ou /id donne l'ID Telegram à copier dans la page ; les boutons Valider / Refuser appliquent la décision
async function handlePrivateUpdate(update) {
  const n = normalizeNotify(m.notify);
  const cb = update.callback_query;
  if (cb) {
    const from = String(cb.from && cb.from.id); const data = String(cb.data || '');
    if (!n.chatId || from !== n.chatId) { await call('answerCallbackQuery', { callback_query_id: cb.id, text: 'Action réservée à l’administrateur.' }).catch(() => {}); return; }
    const mt = data.match(/^mb:([ar]):(\S+)$/); if (!mt) { await call('answerCallbackQuery', { callback_query_id: cb.id }).catch(() => {}); return; }
    let answer;
    try { const r = applyDecision({ id: mt[2], decision: mt[1] === 'a' ? 'accept' : 'reject' }); answer = r.decided === 'accepted' ? '✅ Configuration validée et utilisée.' : '❌ Proposition refusée.'; }
    catch (e) { answer = e.message; }
    await call('answerCallbackQuery', { callback_query_id: cb.id, text: answer.slice(0, 190) }).catch(() => {});
    if (cb.message) {
      await call('editMessageReplyMarkup', { chat_id: cb.message.chat.id, message_id: cb.message.message_id, reply_markup: { inline_keyboard: [] } }).catch(() => {});
      await call('sendMessage', { chat_id: cb.message.chat.id, text: answer }).catch(() => {});
    }
    return;
  }
  const msg = update.message;
  if (!msg || !msg.chat || msg.chat.type !== 'private') return;
  const text = String(msg.text || '').trim();
  if (/^\/(start|id)\b/i.test(text)) {
    await call('sendMessage', { chat_id: msg.chat.id, text: `⚜️ Miracle bot\nTon ID Telegram : ${msg.from && msg.from.id}\nColle-le dans le champ « Chat privé » de la page Miracle bot, puis enregistre : les configurations trouvées te seront signalées ici.` }).catch(() => {});
  }
}

function trackOnly(post, parsed) {
  const source = sourceId(post, m.sources); if (!source || !Number.isInteger(post.message_id)) return;
  const channel = m.channels[source] || (m.channels[source] = { phase: 'waiting', lastMessageId: 0, lastTarget: null });
  const fresh = post.message_id > channel.lastMessageId; if (fresh) channel.lastMessageId = post.message_id;
  trackGap(channel, post, parsed, fresh);
}

async function pollMonitor() {
  if (!m.token || !m.primed) return;
  const updates = await call('getUpdates', { offset: m.offset, limit: 100, timeout: 0, allowed_updates: UPDATE_TYPES });
  const keyOf = (p) => String(p.chat && p.chat.id) + ':' + p.message_id;
  const resolved = new Set(updates.flatMap((u) => { const p = u.channel_post || u.edited_channel_post; const r = p && parsePrediction(p.text != null ? p.text : p.caption); return p && r && r.status !== 'pending' ? [keyOf(p)] : []; }));
  for (const update of updates) {
    if (update.callback_query || update.message) { try { await handlePrivateUpdate(update); } catch (_) { /* chat privé : sans effet sur la surveillance */ } m.offset = update.update_id + 1; persist(); continue; }
    let post = update.channel_post || update.edited_channel_post;
    // ne retransmet pas une prédiction dont le résultat est déjà dans le même lot de mises à jour
    const r = post && parsePrediction(post.text != null ? post.text : post.caption);
    if (r && r.status === 'pending' && resolved.has(keyOf(post))) { trackOnly(post, r); post = null; }
    try { if (post) await processPost(post); }
    catch (e) { m.error = 'Erreur de traitement (' + (post && post.chat ? post.chat.id : '?') + ') : ' + e.message; }   // les autres canaux continuent d'être traités
    finally { m.offset = update.update_id + 1; persist(); }
  }
  for (const record of m.history.filter((h) => (h.targets || []).some((t) => t.editNeeded && t.messageId))) await retryEdits(record);
  await flushDeletions();
  m.checked = new Date().toISOString(); persist();
}

async function monitorTick() {
  if (running) return; running = true;
  try { await pollMonitor(); m.pollError = ''; persist(); }
  catch (e) { m.pollError = e.message; persist(); }
  finally { running = false; }
}

// ── vérification (webhook, droits du bot, canaux) puis « amorçage » : les anciens messages en file ne sont jamais rejoués ──
async function verifyMonitor() {
  const hook = await call('getWebhookInfo', {});
  if (hook.url) throw new Error('Ce token utilise un webhook. Utilisez un bot dédié à Miracle bot.');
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
  if (!m.primed) {
    while (true) {
      const updates = await call('getUpdates', { offset: m.offset, limit: 100, timeout: 0, allowed_updates: UPDATE_TYPES });
      if (!updates.length) break; m.offset = updates[updates.length - 1].update_id + 1; persist();
    }
    m.primed = true; persist();
  }
}
// activation automatique après déploiement (une seule fois ; une pause manuelle est respectée)
async function autoStart() {
  if (!seed.AUTO_START || m.autoStarted) return;
  if (m.enabled) { m.autoStarted = true; persist(); return; }
  if (!m.token || !m.sources.length || !m.destinations.length || running) return;
  running = true;
  try { await activate(); m.autoStarted = true; persist(); console.log('Miracle bot : surveillance activée automatiquement.'); }
  catch (e) { m.error = e.message; persist(); }
  finally { running = false; }
}

// ── actions (routes du site) ────────────────────────────────────────────────────────────────────────────────────────────
// Les actions (enregistrer, tester, activer…) attendent la fin du contrôle en cours (lecture des canaux toutes les 2 s) au lieu d'échouer :
// avant, « Contrôle en cours » bloquait souvent l'enregistrement des canaux, car la lecture occupe le verrou presque en permanence.
async function busy() {
  const t0 = Date.now();
  while (running) {
    if (Date.now() - t0 > 20000) { const e = new Error('Contrôle Telegram trop long. Réessayez dans quelques secondes.'); e.status = 409; throw e; }
    await new Promise((r) => setTimeout(r, 100));
  }
}
function parseIds(value) {
  const list = Array.isArray(value) ? value : String(value == null ? '' : value).split(/[\s,;]+/);
  const out = [];
  for (const raw of list) { let t = String(raw == null ? '' : raw).trim(); if (!t) continue; t = t.replace(/^https?:\/\/t\.me\//i, '@'); if (!out.includes(t)) out.push(t); }
  return out;
}
async function configure(input = {}) {
  await busy();
  running = true;   // la lecture des canaux est suspendue pendant l'enregistrement
  try { return await configureLocked(input); } finally { running = false; }
}
async function configureLocked(input = {}) {
  const sources = input.sources !== undefined ? parseIds(input.sources) : m.sources;
  const destinations = input.destinations !== undefined || input.destination !== undefined ? parseIds(input.destinations !== undefined ? input.destinations : input.destination) : m.destinations;
  if (!sources.length || sources.length > SOURCES_MAX || sources.some((id) => !validChannel(id)) || !destinations.length || destinations.length > SOURCES_MAX || destinations.some((id) => !validChannel(id))) throw new Error('Utilisez entre 1 et 20 canaux à surveiller et entre 1 et 20 canaux d’envoi valides (-100… ou @nom).');
  if (destinations.some((id) => sources.includes(id))) throw new Error('Un canal d’envoi doit être différent des canaux surveillés.');
  let token = m.token;
  if (input.token !== undefined && input.token !== '') {
    if (typeof input.token !== 'string' || !/^\d+:[A-Za-z0-9_-]+$/.test(input.token.trim())) throw new Error('Token Telegram invalide.');
    token = input.token.trim();
  }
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
      const clean = {}; for (const k of RULE_KEYS) if (g[k] !== undefined && g[k] !== '') clean[k] = Number(g[k]);
      rules[id] = normalizeRule({ ...ruleOf(id), ...clean });
    } else rules[id] = ruleOf(id);
    if (ruleKey(rules[id]) !== ruleKey(ruleOf(id))) ruleChanged.push(id);
  }
  let notify = normalizeNotify(m.notify);
  if (input.notify && typeof input.notify === 'object') {
    const raw = String(input.notify.chatId == null ? notify.chatId : input.notify.chatId).trim();
    if (raw && !/^\d{3,15}$/.test(raw)) throw new Error('L’ID du chat privé est un nombre (ton ID Telegram) : envoie /start au bot pour le connaître.');
    notify = normalizeNotify({ ...notify, ...input.notify });
  }
  let ai = m.ai || { ...DEFAULT_AI };
  if (input.ai && typeof input.ai === 'object') ai = normalizeAi({ ...ai, ...input.ai });
  const changed = token !== m.token || destinations.join() !== m.destinations.join() || sources.join() !== m.sources.join();
  let paused = false;
  if (changed) {
    const wasEnabled = m.enabled;
    const keepChannels = {};   // canaux conservés : on garde leur historique de résultats (analyse intelligente) mais on repart en « attente »
    if (token === m.token) for (const id of sources) { const o = m.channels[id]; if (o) keepChannels[id] = { phase: 'waiting', lastMessageId: 0, lastTarget: null, hist: o.hist || [], hkeys: o.hkeys || [], gapLog: o.gapLog || [], lastPredAt: o.lastPredAt, seen: o.seen || 0, unreadable: 0 }; }
    const proposals = (m.proposals || []).filter((x) => sources.includes(x.source));
    m = { ...initial(), token, sources, destinations, format, maxR, rules, ai, notify, proposals, channels: keepChannels, history: m.history, channelTitles: m.channelTitles, sentCount: m.sentCount, lastAt: m.lastAt, autoStarted: true };
    persist();
    // Si la surveillance était active, on revérifie les nouveaux canaux et on la relance : plus besoin de tester puis réactiver à la main.
    if (wasEnabled) {
      try { await verifyMonitor(); m.enabled = true; m.error = ''; persist(); }
      catch (e) { m.error = e.message; persist(); paused = true; }
    } else paused = true;
  } else {
    m.format = format; m.maxR = maxR; m.rules = rules; m.ai = ai; m.notify = notify;
    for (const id of ruleChanged) if (m.channels[id]) m.channels[id].counts = {}; // règle modifiée : les compteurs repartent à zéro
  }
  persist();
  // Enregistrer active aussi la surveillance dès que token, canaux surveillés et canaux d'envoi sont renseignés (avant : il fallait penser à cliquer sur « Activer »)
  if (!m.enabled && m.token && m.sources.length && m.destinations.length) {
    try { await activate(); paused = false; } catch (e) { m.error = e.message; persist(); paused = true; }
  }
  return { paused: !m.enabled };
}
// Activer = vérifier les canaux puis ignorer tout ce qui est arrivé avant (aucune annonce / prédiction sur d'anciens résultats)
async function activate() {
  m.primed = false;
  await verifyMonitor();
  for (const id of Object.keys(m.channels || {})) { const c = m.channels[id]; if (c && c.phase !== 'waiting') { c.phase = 'waiting'; c.awaitingMessageId = null; } }
  m.enabled = true; m.error = ''; persist();
}
async function start() { await busy(); running = true; try { if (m.enabled && m.primed) { await verifyMonitor(); return; } await activate(); } finally { running = false; } }
async function stop() { await busy(); m.enabled = false; persist(); }
const ruleLabel = (id) => { const r = ruleOf(id); return RULE_KEYS.map((k) => `${RULE_NAMES[k]} ${r[k]}${r[k] ? '' : ' (non utilisé)'}`).join(' · '); };
const channelLabel = (id) => (m.channelTitles[id] ? `${m.channelTitles[id]} (${id})` : id);
function testText() {
  return ['⚜️ Miracle bot · droits et envoi confirmés (la réception reste à vérifier).' , m.enabled ? '🟢 Surveillance ACTIVE.' : '⏸️ Surveillance EN PAUSE : rien ne sera annoncé ni envoyé tant que tu n’as pas cliqué sur « Activer ».', '', 'ℹ️ Ce test confirme les droits et l’envoi, pas la réception. Publie un nouveau message dans chaque canal source après activation et vérifie le compteur « Lecture » sur le site.', '', '📡 Canaux surveillés :', ...m.sources.map((id) => `• ${channelLabel(id)}`), '', '📤 Canaux d’envoi des prédictions :', ...m.destinations.map((id) => `• ${channelLabel(id)}`), '', `🎨 Format : ${m.format ? m.format : 'message du canal tel quel'}${m.format ? ` · Rattrapages : ${m.maxR}` : ''}`, '', '🎯 Configuration de chaque canal surveillé (0 = non utilisé · 1 = dès le 1er trouvé · 2 = attend le 2e…) :', ...m.sources.map((id) => `• ${channelLabel(id)}\n   ${ruleLabel(id)}`), '', m.notify && m.notify.chatId ? '🔔 Chat privé : les configurations trouvées te seront signalées ici.' : '🔕 Chat privé non renseigné : aucune notification privée.'].join('\n');
}
async function test() {
  await busy(); running = true;
  try {
    await verifyMonitor();
    const text = testText(); const failed = [];
    for (const chat_id of m.destinations) { try { await call('sendMessage', { chat_id, text }); } catch (e) { failed.push(`${chat_id} (${e.message})`); } }
    if (failed.length) throw new Error('Message de test non envoyé dans : ' + failed.join(' ; '));
    const nf = normalizeNotify(m.notify);
    if (nf.chatId) { const ok = await sendPrivate('🔔 Chat privé confirmé : les configurations trouvées te seront signalées ici.'); if (!ok) throw new Error(m.notifyError || 'Chat privé injoignable.'); }
  } finally { running = false; }
}
async function resetCycles() { await busy(); m.channels = {}; m.error = ''; persist(); }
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
    tokenSet: !!m.token, sentCount: m.sentCount || 0, lastAt: m.lastAt || null, lastError: m.pollError || m.error || null, checked: m.checked, running,
    channelTitles: m.channelTitles, destinationRows: m.destinations.map((id) => ({ id, title: m.channelTitles[id] || '' })),
    channels: m.sources.map((id) => {
      const ch = m.channels[id] || {}; const gap = maxGap(ch);
      const rule = ruleOf(id); const phase = ch.phase || 'waiting';
      let phaseLabel = PHASES[phase];
      if (phase === 'waiting') { const used = RULE_KEYS.filter((k) => rule[k] > 0); phaseLabel = used.length ? 'En attente : ' + used.map((k) => `${RULE_NAMES[k]} ${(ch.counts && ch.counts[k]) || 0}/${rule[k]}`).join(' · ') : 'Aucun déclencheur utilisé (tout est à 0)'; }
      return { id, title: m.channelTitles[id] || '', phase, phaseLabel, rule, counts: ch.counts || {}, maxGapSeconds: gap, maxGapLabel: gap === null ? '' : formatDuration(gap), gapCount: recentGaps(ch).length, gapWindowHours: gapWindowMs() / 3600000, seen: ch.seen || 0, lastEvent: ch.lastEvent || null, unreadable: ch.unreadable || 0, lastUnreadable: ch.lastUnreadable || '', lastSeenAt: ch.lastSeenAt || null, resultsKnown: (ch.hist || []).length };
    }),
    ai: aiOf(), notify: normalizeNotify(m.notify), notifyError: m.notifyError || '',
    proposals: (m.proposals || []).slice(0, 40).map((x) => ({ id: x.id, source: x.source, title: m.channelTitles[x.source] || '', at: x.at, decidedAt: x.decidedAt || null, reason: x.reason, status: x.status, current: x.current, proposed: x.proposed, currentLabel: ruleText(x.current), proposedLabel: ruleText(x.proposed), currentStats: x.currentStats, proposedStats: x.proposedStats })),
    proposalsPending: (m.proposals || []).filter((x) => x.status === 'pending').length,
    history: m.history.slice(0, 50).map((h) => ({ source: h.source, destinations: h.destinations || (h.destination ? [h.destination] : []), text: h.text, status: h.status, editNeeded: (h.targets || []).some((t) => t.editNeeded), at: h.at })),
  };
}

// ── sauvegarde (data.json + base) : le token n'est jamais renvoyé au navigateur ─────────────────────
let dbDirty = false;
function persist() {
  const saved = { ...m };
  try { store.patch({ [STORE_KEY]: saved }); } catch (_) { /* suivi seulement */ }
  if (db.ready) db.setSetting(DB_KEY, JSON.stringify(saved)).then(() => { dbDirty = false; }).catch(() => { dbDirty = true; });
  else dbDirty = true;
}
function applySaved(saved) {
  if (!saved || typeof saved !== 'object') return;
  const next = { ...initial(), ...saved };
  if (saved.config && typeof saved.config === 'object') {   // ancienne forme (v164-166) : on reprend les canaux, en pause
    next.sources = parseIds(saved.config.sources).filter(validChannel); next.destinations = parseIds(saved.config.destination); next.enabled = false;
  }
  delete next.config;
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
  if (!m.token && seed.TOKEN) m.token = String(seed.TOKEN);
  if (!m.sources.length && Array.isArray(seed.SOURCES) && seed.SOURCES.length) m.sources = seed.SOURCES.map(String);
  const seedDest = Array.isArray(seed.DESTINATIONS) ? seed.DESTINATIONS : (seed.DESTINATION ? [seed.DESTINATION] : []);
  if (!m.destinations.length && seedDest.length) m.destinations = seedDest.map(String);
}
function restore() { try { const s = (store.read() || {})[STORE_KEY]; if (s) applySaved(s); } catch (_) { /* défauts */ } applySeed(); startLoop(); }
async function restoreFromDb() {
  if (db.ready) {
    if (dbDirty) { persist(); }
    else { try { const raw = await db.getSetting(DB_KEY); if (raw) applySaved(JSON.parse(raw)); } catch (_) { /* défauts */ } applySeed(); persist(); }
  }
  startLoop();
}
let timers = null;
function startLoop() {
  if (timers) return;
  timers = [setInterval(() => { void monitorTick(); }, 2000), setInterval(() => { void autoStart(); }, 30000), setTimeout(() => { void autoStart(); }, 3000)];
}

module.exports = { normalizeRule, decideProposal, analyzeNow, simulateRule, normalizeAi, monitorTick, parsePrediction, announcementText, configure, config, start, stop, test, resetCycles, status, setChannelTitle, persist, restore, restoreFromDb, startLoop };
