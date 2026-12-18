// miracle-bot.js — bouton « 🪄 Miracle bot » (demande admin, v164).
//
// Reprend UNIQUEMENT la partie « Surveillance des canaux » du projet Fusion2, avec le bot Telegram du site (aucun second token,
// aucun getUpdates : les publications arrivent par bot.js → channel_post / edited_channel_post).
//
// Règle (un cycle par canal source, indépendants les uns des autres) :
//   waiting   — on attend une PERTE (❌) ou un ✅3️⃣ / ✅4️⃣ sur une prédiction du canal ;
//   armed     — la PROCHAINE nouvelle prédiction « ⚜️ #NUMÉRO | COSTUME | ⏳ » du canal est retransmise UNE seule fois dans le canal d'envoi ;
//   verifying — aucune autre prédiction de ce canal n'est retransmise avant le résultat de celle qui a été envoyée ;
//               les modifications du message source mettent à jour le MÊME message du canal d'envoi (jamais un second message).
//   Après le résultat : retour à « waiting ». Une perte ou ✅3️⃣/✅4️⃣ prépare la suivante ; ✅0️⃣/✅1️⃣/✅2️⃣ ne déclenche rien.
//
// Format lu (celui de Fusion2) : « ⚜️ #1108 | ♦️ | ⏳ » (résultat : ❌ ou ✅0️⃣ … ✅4️⃣). Les autres messages du canal sont ignorés.
// Sécurité : une réservation d'envoi non confirmée est marquée « Envoi à vérifier » et n'est JAMAIS renvoyée automatiquement (pas de doublon).
// Les envois passent par sendMessageUnguarded : le texte est retransmis tel quel (ni format, ni retard, ni filtre d'un autre bouton).
'use strict';

const store = require('./store');
const db = require('./db');

const DB_KEY = 'miracle_bot_state';
const STORE_KEY = 'miracleBot';
const STOP_RANKS = [3, 4];       // résultats ✅3️⃣ / ✅4️⃣ : traités comme une perte (prépare la prédiction suivante)
const SOURCES_MAX = 20;
const HISTORY_MAX = 300;
const RESULTS_MAX = 300;
const SEND_MAX_MS = 20000;

const panel = {
  enabled: false, sources: [], destination: '',
  channels: {},   // source → { phase, lastMessageId, lastTarget, afterMessageId, awaitingMessageId, results }
  history: [],    // { source, sourceMessageId, target, text, destination, destinationMessageId, status, at, editNeeded }
  channelTitles: {}, sentCount: 0, lastAt: null, lastError: null,
};

let sender = null;
const setSender = (fn) => { sender = typeof fn === 'function' ? fn : null; };
const bot = () => (sender ? sender() : null);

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

const validChannel = (id) => /^-100\d+$/.test(id) || /^@[A-Za-z][A-Za-z0-9_]{4,}$/.test(id);
function parseIds(value) {
  const list = Array.isArray(value) ? value : String(value == null ? '' : value).split(/[\s,;]+/);
  const out = [];
  for (const raw of list) {
    let t = String(raw == null ? '' : raw).trim();
    if (!t) continue;
    t = t.replace(/^https?:\/\/t\.me\//i, '@');
    if (!out.includes(t)) out.push(t);
  }
  return out;
}
function sourceOf(chat) {
  if (!chat) return null;
  return panel.sources.find((id) => id === String(chat.id) || (id.startsWith('@') && chat.username && id.slice(1).toLowerCase() === String(chat.username).toLowerCase())) || null;
}
const withTimeout = (p, ms) => Promise.race([p, new Promise((_, rej) => setTimeout(() => rej(new Error('délai dépassé')), ms))]);

// ── traitement d'une publication (un à la fois : file d'attente) ────────────────────────────────────────────────────────
let queue = Promise.resolve();
function onPost(m, opts) {
  if (!m || !m.chat) return;
  const source = sourceOf(m.chat);
  if (!source) return;
  if (m.chat.title) panel.channelTitles[source] = String(m.chat.title).slice(0, 120);
  queue = queue.then(() => processPost(m, source)).catch((e) => { panel.lastError = e.message; persist(); });
  return queue;
}

async function editDestination(rec) {
  const b = bot();
  if (!b) throw new Error('Aucun token Telegram configuré');
  try { await withTimeout(b.editMessageText(rec.text, { chat_id: rec.destination, message_id: rec.destinationMessageId }), SEND_MAX_MS); }
  catch (e) { if (/not modified/i.test(String(e && e.message))) return; throw e; }
}

async function processPost(m, source) {
  const text = m.text || m.caption;
  const parsed = parsePrediction(text);
  if (!parsed || !Number.isInteger(m.message_id)) return;
  const ch = panel.channels[source] || (panel.channels[source] = { phase: 'waiting', lastMessageId: 0, lastTarget: null });
  const forwarded = panel.history.find((h) => h.source === source && h.sourceMessageId === m.message_id);
  if (forwarded && forwarded.text !== text) { forwarded.text = text; forwarded.editNeeded = !!forwarded.destinationMessageId; }
  if (forwarded && forwarded.editNeeded) {
    try { await editDestination(forwarded); forwarded.editNeeded = false; panel.lastError = null; }
    catch (e) { panel.lastError = 'Modification du résultat en attente : ' + e.message; }
  }
  const fresh = m.message_id > ch.lastMessageId;
  if (fresh) ch.lastMessageId = m.message_id;
  if (!panel.enabled) {
    if (parsed.status !== 'pending' && ch.phase === 'verifying' && m.message_id === ch.awaitingMessageId) { ch.phase = 'waiting'; ch.awaitingMessageId = null; }
    persist(); return;
  }
  ch.results = ch.results || {};
  if (parsed.status !== 'pending') {
    const key = `${m.message_id}:${parsed.status}:${parsed.rank}`;
    if (ch.results[key]) { persist(); return; }
    ch.results[key] = true;
    const keys = Object.keys(ch.results);
    if (keys.length > RESULTS_MAX) delete ch.results[keys[0]];
    if (ch.phase === 'verifying') {
      if (m.message_id !== ch.awaitingMessageId) { persist(); return; }
      ch.phase = 'waiting'; ch.awaitingMessageId = null;
    }
    const trigger = parsed.status === 'lost' || (parsed.status === 'won' && STOP_RANKS.includes(parsed.rank));
    if (trigger && ch.phase === 'waiting') { ch.phase = 'armed'; ch.afterMessageId = ch.lastMessageId; ch.lastTarget = parsed.target; }
    persist(); return;
  }
  // prédiction en cours : retransmise une seule fois, seulement si le canal est « armé » et que le message est nouveau
  if (!fresh || ch.phase !== 'armed' || m.message_id <= ch.afterMessageId || parsed.target === ch.lastTarget) { persist(); return; }
  if (panel.history.some((h) => h.source === source && h.sourceMessageId === m.message_id)) { persist(); return; }
  const b = bot();
  if (!b) { panel.lastError = 'Aucun token Telegram configuré'; persist(); return; }
  const rec = { source, sourceMessageId: m.message_id, target: parsed.target, text, destination: panel.destination, status: 'pending', at: new Date().toISOString(), editNeeded: false };
  panel.history.unshift(rec); panel.history = panel.history.slice(0, HISTORY_MAX);
  ch.lastTarget = parsed.target; ch.afterMessageId = m.message_id; ch.phase = 'verifying'; ch.awaitingMessageId = m.message_id;
  persist(); // réservation durable AVANT l'envoi : jamais de renvoi automatique après une incertitude réseau
  try {
    const send = b.sendMessageUnguarded ? b.sendMessageUnguarded.bind(b) : b.sendMessage.bind(b);
    const res = await withTimeout(send(rec.destination, text), SEND_MAX_MS);
    if (!res || !res.message_id) throw new Error('envoi non confirmé');
    rec.destinationMessageId = res.message_id; rec.status = 'sent';
    panel.sentCount += 1; panel.lastAt = Date.now(); panel.lastError = null;
  } catch (e) {
    rec.status = 'uncertain';
    panel.lastError = 'Envoi non confirmé (« Envoi à vérifier ») : aucun renvoi automatique pour éviter un doublon.';
  }
  persist();
}

// appelé à chaque passage du bot : réessaie les modifications de résultat non confirmées (même message, jamais un nouvel envoi)
async function tick() {
  try {
    for (const rec of panel.history.filter((h) => h.editNeeded && h.destinationMessageId)) {
      try { await editDestination(rec); rec.editNeeded = false; panel.lastError = null; persist(); }
      catch (e) { panel.lastError = 'Modification du résultat en attente : ' + e.message; }
    }
  } catch (_) { /* suivi seulement */ }
}

// ── réglages ────────────────────────────────────────────────────────────────────────────────────────────────────────────
function configure(patch = {}) {
  let sources = panel.sources; let destination = panel.destination;
  if (patch.sources !== undefined) sources = parseIds(patch.sources);
  if (patch.destination !== undefined) destination = String(patch.destination || '').trim().replace(/^https?:\/\/t\.me\//i, '@');
  const wantEnabled = patch.enabled !== undefined ? !!patch.enabled : panel.enabled;
  if (wantEnabled || sources.length || destination) {
    if (!sources.length || sources.length > SOURCES_MAX || sources.some((id) => !validChannel(id)) || !validChannel(destination)) {
      throw new Error(`Renseigne entre 1 et ${SOURCES_MAX} canaux à surveiller et un canal d’envoi valides (-100… ou @nom).`);
    }
    if (sources.includes(destination)) throw new Error('Le canal d’envoi doit être différent des canaux surveillés.');
  }
  const changed = sources.join() !== panel.sources.join() || destination !== panel.destination;
  panel.sources = sources; panel.destination = destination;
  if (changed) panel.channels = {};   // nouveaux canaux : tous les cycles repartent de « en attente »
  panel.enabled = wantEnabled;
  persist();
  return config_();
}
const config_ = () => ({ enabled: panel.enabled, sources: [...panel.sources], destination: panel.destination });
function setChannelTitle(id, title) { const k = String(id == null ? '' : id).trim(); if (!k || !title) return; panel.channelTitles[k] = String(title).slice(0, 120); persist(); }

async function test() {
  const b = bot();
  if (!b) return { ok: false, error: 'Aucun token Telegram configuré' };
  if (!panel.destination) return { ok: false, error: 'Renseigne d’abord le canal d’envoi' };
  try {
    const send = b.sendMessageUnguarded ? b.sendMessageUnguarded.bind(b) : b.sendMessage.bind(b);
    await withTimeout(send(panel.destination, '⚜️ Miracle bot · connexion au canal confirmée.'), SEND_MAX_MS);
    return { ok: true };
  } catch (e) { panel.lastError = e.message; return { ok: false, error: e.message }; }
}
function resetCycles() { panel.channels = {}; panel.lastError = null; persist(); }

const PHASES = { waiting: 'En attente d’une perte ou ✅3️⃣/✅4️⃣', armed: 'Prochaine prédiction attendue', verifying: 'Vérification de la prédiction envoyée' };
function status() {
  return {
    ...config_(), sentCount: panel.sentCount, lastAt: panel.lastAt, lastError: panel.lastError, tokenSet: !!bot(),
    channelTitles: panel.channelTitles,
    channels: panel.sources.map((id) => ({ id, title: panel.channelTitles[id] || '', phase: (panel.channels[id] || {}).phase || 'waiting', phaseLabel: PHASES[(panel.channels[id] || {}).phase || 'waiting'] })),
    history: panel.history.slice(0, 50).map((h) => ({ source: h.source, destination: h.destination, text: h.text, status: h.status, editNeeded: !!h.editNeeded, at: h.at })),
  };
}

// ── sauvegarde (data.json + base) ───────────────────────────────────────────────────────────────────────────────────────
let dbDirty = false;
function persist() {
  const saved = { config: config_(), channels: panel.channels, history: panel.history, channelTitles: panel.channelTitles, sentCount: panel.sentCount, lastAt: panel.lastAt };
  try { store.patch({ [STORE_KEY]: saved }); } catch (_) {}
  if (db.ready) db.setSetting(DB_KEY, JSON.stringify(saved)).then(() => { dbDirty = false; }).catch((e) => { panel.lastError = e.message; dbDirty = true; });
  else dbDirty = true;
}
function applySaved(saved) {
  if (!saved || typeof saved !== 'object') return;
  const c = saved.config || {};
  panel.enabled = c.enabled === true;
  panel.sources = parseIds(c.sources).filter(validChannel).slice(0, SOURCES_MAX);
  panel.destination = typeof c.destination === 'string' ? c.destination : '';
  panel.channels = saved.channels && typeof saved.channels === 'object' ? saved.channels : {};
  panel.channelTitles = saved.channelTitles && typeof saved.channelTitles === 'object' ? saved.channelTitles : {};
  panel.history = Array.isArray(saved.history) ? saved.history.slice(0, HISTORY_MAX) : [];
  for (const h of panel.history) if (h && h.status === 'pending') h.status = 'uncertain'; // envoi interrompu par un redémarrage : jamais renvoyé
  panel.sentCount = Number(saved.sentCount) || 0; panel.lastAt = saved.lastAt || null;
}
function restore() { try { const s = (store.read() || {})[STORE_KEY]; if (s) applySaved(s); } catch (_) {} }
async function restoreFromDb() {
  if (!db.ready) return;
  if (dbDirty) { persist(); return; }
  try { const raw = await db.getSetting(DB_KEY); if (raw) { applySaved(JSON.parse(raw)); persist(); } else persist(); } catch (_) { persist(); }
}

module.exports = { panel, parsePrediction, setSender, onPost, tick, configure, config: config_, test, resetCycles, status, setChannelTitle, persist, restore, restoreFromDb };
