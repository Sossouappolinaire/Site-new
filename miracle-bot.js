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
const MAX_R_LIMIT = 9;
const LOSSES_MAX = 10;           // pertes de suite : 1 à 10
const RATTRAPAGE_MAX = 9;        // rattrapage déclencheur : 1 à 9
const DEFAULT_RULE = { mode: 'perte', losses: 1, rattrapage: 2 };   // 1 perte de suite = comportement des versions précédentes
const SOURCES_MAX = 20;
const HISTORY_MAX = 2000;
const RESULTS_MAX = 2000;

const DEFAULT_MESSAGES = {
  STAKES: 5,
  MIN_GAPS: 3,           // nombre minimal d'écarts observés avant d'annoncer une durée
  MAX_GAP_KEEP: 10800,   // écarts > 3 h ignorés (pause de nuit, interruption du canal)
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
  token: '', sources: [], destinations: [], format: 0, maxR: DEFAULT_MAX_R, rules: {}, enabled: false, offset: 0, primed: false, channels: {}, history: [],
  error: '', checked: null, deletions: [], lastConseil: undefined, autoStarted: false, channelTitles: {},
});
let m = initial();
let running = false;       // un contrôle / une action à la fois (comme Fusion2 : 409 si occupé)

// ── lecture d'un message (format Fusion2) ───────────────────────────────────────────────────────────────────────────────
function parsePrediction(text) {
  if (typeof text !== 'string') return null;
  const clean = text.replace(/\uFE0F/g, '');
  const match = clean.match(/^\s*⚜\s*#\s*(\d+)\s*\|\s*([♦♥❤♠♣])\s*\|\s*(.*?)\s*$/u);
  if (!match) return null;
  const target = Number(match[1]);
  if (!Number.isSafeInteger(target) || target < 1) return null;
  const suffix = match[3];
  let status = 'pending'; let rank = null;
  if (suffix === '❌') status = 'lost';
  else if (/^✅(?:[0-9]\u20E3|R\+\d+|\d+)?$/u.test(suffix)) { status = 'won'; const n = suffix.match(/\d+/); rank = n ? Number(n[0]) : null; }
  else if (suffix !== '' && suffix !== '⏳') return null;
  return { target, suit: match[2].replace('❤', '♥'), status, rank };
}
// ── réglages : règle de déclenchement de chaque canal surveillé, format et rattrapages du message ───────────────────────
const clampInt = (v, lo, hi, def) => { const n = parseInt(v, 10); return Number.isFinite(n) ? Math.max(lo, Math.min(hi, n)) : def; };
function normalizeRule(r) {
  const x = r && typeof r === 'object' ? r : {};
  return {
    mode: x.mode === 'rattrapage' ? 'rattrapage' : 'perte',
    losses: clampInt(x.losses, 1, LOSSES_MAX, DEFAULT_RULE.losses),
    rattrapage: clampInt(x.rattrapage, 1, RATTRAPAGE_MAX, DEFAULT_RULE.rattrapage),
  };
}
const ruleOf = (id) => normalizeRule(m.rules && m.rules[id]);
const isLoss = (p) => p.status === 'lost' || (p.status === 'won' && STOP_RANKS.includes(p.rank));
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
function maxGap(channel, minGaps = MESSAGES.MIN_GAPS) {
  const gaps = channel && channel.gaps;
  return gaps && gaps.length >= minGaps ? Math.max(...gaps) : null;
}
function trackGap(channel, post, parsed, fresh) {
  if (!fresh || parsed.status !== 'pending') return;
  const t = Number.isFinite(post.date) ? post.date * 1000 : Date.now();
  if (channel.lastPredAt != null && t > channel.lastPredAt) {
    const gap = Math.round((t - channel.lastPredAt) / 1000);
    if (gap > 0 && gap <= MESSAGES.MAX_GAP_KEEP) {
      channel.gaps = channel.gaps || []; channel.gaps.push(gap);
      if (channel.gaps.length > 200) channel.gaps.splice(0, channel.gaps.length - 200);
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
    catch (_) { item.status = 'uncertain'; }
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
      if (post.message_id !== channel.awaitingMessageId) { persist(); return; }
      channel.phase = 'waiting'; channel.awaitingMessageId = null;
    }
    // règle propre à ce canal : N pertes de suite (❌ ou ✅3️⃣/✅4️⃣, un ✅0️⃣/1️⃣/2️⃣ remet le compte à zéro) OU rattrapage R atteint (✅ de rang ≥ R, ou ❌)
    const rule = ruleOf(source);
    let trigger = false;
    if (rule.mode === 'rattrapage') trigger = parsed.status === 'lost' || (parsed.status === 'won' && (parsed.rank || 0) >= rule.rattrapage);
    else if (channel.phase === 'waiting') { channel.lossCount = isLoss(parsed) ? (channel.lossCount || 0) + 1 : 0; trigger = channel.lossCount >= rule.losses; }
    if (trigger && channel.phase === 'waiting') {
      channel.phase = 'armed'; channel.lossCount = 0; channel.afterMessageId = channel.lastMessageId; channel.lastTarget = parsed.target; persist();
      await announce(channel);
    }
    persist(); return;
  }
  if (!fresh || channel.phase !== 'armed' || post.message_id <= channel.afterMessageId || parsed.target === channel.lastTarget) { persist(); return; }
  if (m.history.some((h) => h.source === source && h.sourceMessageId === post.message_id)) { persist(); return; }
  const out = messageFor(m.format || 0, m.maxR != null ? m.maxR : DEFAULT_MAX_R, parsed, text);
  const record = { source, sourceMessageId: post.message_id, target: parsed.target, text: out.text, parseMode: out.parse_mode, format: m.format || 0, maxR: m.maxR != null ? m.maxR : DEFAULT_MAX_R, destinations: [...m.destinations], status: 'pending', at: new Date().toISOString(), targets: m.destinations.map((chatId) => ({ chatId, status: 'pending', editNeeded: false })) };
  m.history.unshift(record); m.history = m.history.slice(0, HISTORY_MAX);
  channel.lastTarget = parsed.target; channel.afterMessageId = post.message_id; channel.phase = 'verifying'; channel.awaitingMessageId = post.message_id;
  persist(); // réservation durable AVANT l'envoi : jamais de renvoi automatique après une incertitude réseau
  for (const t of record.targets) {
    try { const result = await call('sendMessage', sendPayload(t.chatId, out)); t.messageId = result.message_id; t.status = 'sent'; m.sentCount = (m.sentCount || 0) + 1; m.lastAt = Date.now(); }
    catch (_) { t.status = 'uncertain'; }
    persist();
  }
  record.status = record.targets.every((t) => t.status === 'sent') ? 'sent' : 'uncertain'; persist();
  if (record.status !== 'sent') m.error = 'Envoi non confirmé dans au moins un canal (« Envoi à vérifier ») : aucun renvoi automatique pour éviter un doublon.';
  queueAnnouncementDeletion(channel); persist();
  await flushDeletions();
}

async function pollMonitor() {
  if (!m.token || !m.primed) return;
  const updates = await call('getUpdates', { offset: m.offset, limit: 100, timeout: 0, allowed_updates: ['channel_post', 'edited_channel_post'] });
  const keyOf = (p) => String(p.chat && p.chat.id) + ':' + p.message_id;
  const resolved = new Set(updates.flatMap((u) => { const p = u.channel_post || u.edited_channel_post; const r = p && parsePrediction(p.text != null ? p.text : p.caption); return p && r && r.status !== 'pending' ? [keyOf(p)] : []; }));
  for (const update of updates) {
    let post = update.channel_post || update.edited_channel_post;
    // ne retransmet pas une prédiction dont le résultat est déjà dans le même lot de mises à jour
    const r = post && parsePrediction(post.text != null ? post.text : post.caption);
    if (r && r.status === 'pending' && resolved.has(keyOf(post))) post = null;
    try { if (post) await processPost(post); }
    finally { m.offset = update.update_id + 1; persist(); }
  }
  for (const record of m.history.filter((h) => (h.targets || []).some((t) => t.editNeeded && t.messageId))) await retryEdits(record);
  await flushDeletions();
  m.checked = new Date().toISOString(); persist();
}

async function monitorTick() {
  if (running) return; running = true;
  try { m.error = ''; await pollMonitor(); }
  catch (e) { m.error = e.message; persist(); }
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
      const updates = await call('getUpdates', { offset: m.offset, limit: 100, timeout: 0, allowed_updates: ['channel_post', 'edited_channel_post'] });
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
  try { await verifyMonitor(); m.enabled = true; m.error = ''; m.autoStarted = true; persist(); console.log('Miracle bot : surveillance activée automatiquement.'); }
  catch (e) { m.error = e.message; persist(); }
  finally { running = false; }
}

// ── actions (routes du site) ────────────────────────────────────────────────────────────────────────────────────────────
function busy() { if (running) { const e = new Error('Contrôle en cours. Réessayez dans quelques secondes.'); e.status = 409; throw e; } }
function parseIds(value) {
  const list = Array.isArray(value) ? value : String(value == null ? '' : value).split(/[\s,;]+/);
  const out = [];
  for (const raw of list) { let t = String(raw == null ? '' : raw).trim(); if (!t) continue; t = t.replace(/^https?:\/\/t\.me\//i, '@'); if (!out.includes(t)) out.push(t); }
  return out;
}
function configure(input = {}) {
  busy();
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
  // règle de chaque canal surveillé : { id, mode: 'perte' | 'rattrapage', losses: 1-10, rattrapage: 1-9 }
  const rules = {};
  const given = {};
  if (Array.isArray(input.rules)) { for (const r of input.rules) { if (r && r.id != null) given[String(r.id)] = r; } }
  else if (input.rules && typeof input.rules === 'object') { for (const [k, v] of Object.entries(input.rules)) given[String(k)] = v; }
  const ruleChanged = [];
  for (const id of sources) {
    if (given[id] !== undefined) {
      const g = given[id];
      if (g && g.mode !== undefined && g.mode !== 'perte' && g.mode !== 'rattrapage') throw new Error('Le déclencheur d’un canal est « pertes de suite » ou « rattrapage atteint ».');
      if (g && g.losses !== undefined && g.losses !== '' && (!Number.isInteger(Number(g.losses)) || Number(g.losses) < 1 || Number(g.losses) > LOSSES_MAX)) throw new Error(`Le nombre de pertes de suite doit être un entier entre 1 et ${LOSSES_MAX}.`);
      if (g && g.rattrapage !== undefined && g.rattrapage !== '' && (!Number.isInteger(Number(g.rattrapage)) || Number(g.rattrapage) < 1 || Number(g.rattrapage) > RATTRAPAGE_MAX)) throw new Error(`Le rattrapage déclencheur doit être un entier entre 1 et ${RATTRAPAGE_MAX}.`);
      rules[id] = normalizeRule({ ...ruleOf(id), ...g });
    } else rules[id] = ruleOf(id);
    if (JSON.stringify(rules[id]) !== JSON.stringify(ruleOf(id))) ruleChanged.push(id);
  }
  const changed = token !== m.token || destinations.join() !== m.destinations.join() || sources.join() !== m.sources.join();
  if (changed) m = { ...initial(), token, sources, destinations, format, maxR, rules, history: m.history, channelTitles: m.channelTitles, sentCount: m.sentCount, lastAt: m.lastAt, autoStarted: true }; // nouveaux canaux / token : pause, à tester puis réactiver
  else {
    m.format = format; m.maxR = maxR; m.rules = rules;
    for (const id of ruleChanged) if (m.channels[id]) m.channels[id].lossCount = 0; // règle modifiée : le compte de pertes repart à zéro
  }
  persist();
  return { paused: changed };
}
async function start() { busy(); running = true; try { await verifyMonitor(); m.enabled = true; m.error = ''; persist(); } finally { running = false; } }
function stop() { busy(); m.enabled = false; persist(); }
const ruleLabel = (id) => { const r = ruleOf(id); return r.mode === 'rattrapage' ? `après un rattrapage ${r.rattrapage} ou plus (ou une perte)` : r.losses === 1 ? 'après 1 perte' : `après ${r.losses} pertes de suite`; };
const channelLabel = (id) => (m.channelTitles[id] ? `${m.channelTitles[id]} (${id})` : id);
function testText() {
  return ['⚜️ Miracle bot · connexion confirmée.', '', '📡 Canaux surveillés :', ...m.sources.map((id) => `• ${channelLabel(id)}`), '', '📤 Canaux d’envoi des prédictions :', ...m.destinations.map((id) => `• ${channelLabel(id)}`), '', `🎨 Format : ${m.format ? m.format : 'message du canal tel quel'}${m.format ? ` · Rattrapages : ${m.maxR}` : ''}`, '', '🎯 Déclencheur de chaque canal surveillé :', ...m.sources.map((id) => `• ${channelLabel(id)} — ${ruleLabel(id)}`)].join('\n');
}
async function test() {
  busy(); running = true;
  try {
    await verifyMonitor();
    const text = testText(); const failed = [];
    for (const chat_id of m.destinations) { try { await call('sendMessage', { chat_id, text }); } catch (e) { failed.push(`${chat_id} (${e.message})`); } }
    if (failed.length) throw new Error('Message de test non envoyé dans : ' + failed.join(' ; '));
  } finally { running = false; }
}
function resetCycles() { busy(); m.channels = {}; m.error = ''; persist(); }
const config = () => ({ enabled: m.enabled, sources: [...m.sources], destinations: [...m.destinations] });
function setChannelTitle() { /* les titres sont lus par la vérification Telegram */ }

function previewOf() {
  if (!m.format) return null;
  try {
    const mr = m.maxR != null ? m.maxR : DEFAULT_MAX_R; const o = { maxR: mr, gameNumber: 1234, suit: '♦️' };
    return { pending: fmt.formatPreview(m.format, o), win: fmt.formatPreview(m.format, { ...o, status: 'gagné', rattrapage: Math.min(1, mr) }), loss: fmt.formatPreview(m.format, { ...o, status: 'perdu', rattrapage: mr }) };
  } catch (_) { return null; }
}
const PHASES = { waiting: 'En attente d’une perte ou ✅3️⃣/✅4️⃣', armed: 'Prochaine prédiction attendue', verifying: 'Vérification de la prédiction envoyée' };
function status() {
  return {
    ...config(), format: m.format || 0, maxR: m.maxR != null ? m.maxR : DEFAULT_MAX_R, formatCount: fmt.FORMAT_COUNT, preview: previewOf(),
    tokenSet: !!m.token, sentCount: m.sentCount || 0, lastAt: m.lastAt || null, lastError: m.error || null, checked: m.checked, running,
    channelTitles: m.channelTitles, destinationRows: m.destinations.map((id) => ({ id, title: m.channelTitles[id] || '' })),
    channels: m.sources.map((id) => {
      const ch = m.channels[id] || {}; const gap = maxGap(ch);
      const rule = ruleOf(id); const phase = ch.phase || 'waiting';
      let phaseLabel = PHASES[phase];
      if (phase === 'waiting') phaseLabel = rule.mode === 'rattrapage' ? `En attente d’un rattrapage ${rule.rattrapage} ou plus (ou d’une perte)` : rule.losses === 1 ? PHASES.waiting : `En attente de ${rule.losses} pertes de suite (${Math.min(ch.lossCount || 0, rule.losses)}/${rule.losses})`;
      return { id, title: m.channelTitles[id] || '', phase, phaseLabel, rule, lossCount: ch.lossCount || 0, maxGapSeconds: gap, maxGapLabel: gap === null ? '' : formatDuration(gap) };
    }),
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

module.exports = { monitorTick, parsePrediction, announcementText, configure, config, start, stop, test, resetCycles, status, setChannelTitle, persist, restore, restoreFromDb, startLoop };
