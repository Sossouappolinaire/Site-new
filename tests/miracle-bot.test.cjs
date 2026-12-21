'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const source = '-1003329818758', destination = '-1005820015961';
const wait = () => new Promise((r) => setImmediate(r));

function harness({ dbRow = null, readFails = false, local = null, clock = null } = {}) {
  class Clock extends Date { constructor(...a) { super(...(a.length ? a : [Clock.now()])); } static now() { return clock ? clock.t : Date.now(); } }
  const calls = []; const writes = []; let id = 500; const timers = [];
  const base = { enabled: true, sources: [source], destinations: [destination], rules: { [source]: { losses: 1, r1: 0, r2: 0, r3: 1, r4: 1 } } };
  const state = local === null ? base : local;
  const dbMock = {
    ready: true,
    status: () => ({ configured: true, bases: [] }),
    readSetting: async () => (readFails ? { ok: false } : { ok: true, value: dbRow }),
    setSetting: async (k, v) => { writes.push(JSON.parse(v)); return { rowCount: 1 }; },
  };
  const context = {
    module: { exports: {} }, console, Date: Clock, Math, Number, JSON, Set, String, Object, Array, Promise, AbortSignal,
    setInterval: (fn) => { timers.push(fn); return 1; }, setTimeout: (fn, ms) => { if (ms === 3000) timers.push(fn); return 1; },
    require: (name) => {
      if (name === './store') return { read: () => ({ miracleBot: state }), patch: () => {} };
      if (name === './db') return dbMock;
      if (name === './formats') return { FORMAT_COUNT: 108 };
      if (name === './miracle-bot-config.cjs') return { AUTO_START: true, SOURCES: [source], DESTINATIONS: [destination] };
      throw new Error('Unexpected dependency: ' + name);
    },
    fetch: async (url, options) => {
      const method = url.slice(url.lastIndexOf('/') + 1); const body = JSON.parse(options.body); calls.push({ method, body, url });
      let result = {};
      if (method === 'getMe') result = { id: 123456 };
      if (method === 'getChat') result = { id: body.chat_id, type: 'channel', title: 'Test' };
      if (method === 'getChatMember') result = { status: 'administrator', can_post_messages: true };
      if (method === 'sendMessage') result = { message_id: ++id };
      return { ok: true, status: 200, json: async () => ({ ok: true, result }) };
    },
  };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../miracle-bot.js'), 'utf8'), context);
  const bot = context.module.exports;
  bot.setTokenProvider(() => '123456:SITE'); bot.setAdminId(() => 777000);
  bot.restore();
  const post = (text, messageId, edited = false) => bot.onChannelPost({ chat: { id: source }, message_id: messageId, text, date: Math.floor(Date.now() / 1000), ...(edited ? { edit_date: Math.floor(Date.now() / 1000) } : {}) });
  return { bot, calls, writes, timers, post };
}

test('Rien n’est écrit en base avant la relecture : la configuration enregistrée est conservée', async () => {
  const saved = JSON.stringify({ enabled: false, autoStarted: true, sources: ['-1001111111111'], destinations: [destination], format: 7 });
  const h = harness({ dbRow: saved, local: {} });
  h.timers.forEach((f) => f()); await wait(); await wait();
  await h.bot.restoreFromDb();
  assert.ok(h.writes.every((w) => w.sources[0] === '-1001111111111' && w.format === 7), 'aucune valeur par défaut écrite');
  assert.deepEqual([...h.bot.status().sources], ['-1001111111111']);
  assert.equal(h.writes.at(-1).format, 7);
});
test('Lecture de la base impossible : rien n’est écrasé', async () => {
  const h = harness({ readFails: true });
  await h.bot.restoreFromDb();
  assert.equal(h.writes.length, 0);
});
test('Enregistrer écrit en base, avec le token du site et sans getUpdates', async () => {
  const h = harness();
  const r = await h.bot.configure({ sources: source, destinations: destination, format: '3' });
  assert.equal(r.saved, true);
  assert.equal(h.writes.at(-1).format, 3);
  assert.equal(h.writes.at(-1).token, undefined);
  assert.ok(h.calls.every((c) => c.url.includes('123456:SITE') && c.method !== 'getUpdates'));
});
test('Journal « Lu » puis cycle complet : perte, envoi unique, résultat', async () => {
  const h = harness();
  await h.bot.restoreFromDb();
  await h.post('⚜️ #100 | ♠️ | ✅0️⃣', 10);
  assert.equal(h.bot.status().reads[0].note, 'Lu — pas de perte ni de R configuré trouvé');
  await h.post('⚜️ #101 | ♠️ | ❌', 11);
  assert.match(h.bot.status().reads[0].note, /Perte trouvé/);
  await h.post('⚜️ #102 | ♣️ | ⏳', 12);
  assert.equal(h.bot.status().sentCount, 1);
  await h.post('⚜️ #102 | ♣️ | ✅0️⃣', 12, true);
  assert.equal(h.calls.filter((c) => c.method === 'editMessageText').length, 1);
  assert.equal(h.bot.status().channels[0].phase, 'waiting');
});
test('Les présentations #N sont toujours reconnues', () => {
  const { bot } = harness();
  const p = bot.parsePrediction('⚜️ #N1326 Игрок +² ⚜️\n⬜ Масть ❤️\n⬛ Результат ❌');
  assert.equal(p.target, 1326); assert.equal(p.status, 'lost');
});

async function morning(startAt) {
  const at = (hm, day = '22') => Date.parse(`2026-12-${day}T${hm}:00Z`);
  const clock = { t: startAt };
  const h = harness({ clock }); await h.bot.restoreFromDb();
  const run = async (until) => { while (clock.t < until) { clock.t = Math.min(until, clock.t + 5 * 60000); await h.bot.monitorTick(); } };
  await h.bot.monitorTick();
  for (let i = 0; i < 3; i++) {
    await run(at(`0${3 + i}:00`)); if (clock.t > at(`0${3 + i}:00`)) continue;
    await h.bot.onChannelPost({ chat: { id: source }, message_id: 20 + i, text: `⚜️ #${200 + i} | ♠️ | ❌`, date: clock.t / 1000, edit_date: clock.t / 1000 });
  }
  await run(at('12:30'));
  return { h, clock, run, sent: () => h.calls.filter((c) => c.method === 'sendMessage' && c.body.text.includes('HEURES FAVORABLES')) };
}
test('3 pertes entre 00h et 12h, suivi depuis la veille : une seule annonce par canal (observé + envoi par défaut), 14h à 22h', async () => {
  const r = await morning(Date.parse('2026-12-21T23:50:00Z'));
  assert.equal(r.sent().length, 2);
  assert.deepEqual(r.sent().map((c) => c.body.chat_id).sort(), [source, destination].sort());
  assert.match(r.sent()[0].body.text, /de 14h00 à 22h00/);
  await r.run(Date.parse('2026-12-22T13:55:00Z'));
  assert.equal(r.sent().length, 2);
});
test('Lecture commencée à 02h ou à 10h : aucune annonce', async () => {
  for (const hm of ['02:00', '10:00']) assert.equal((await morning(Date.parse(`2026-12-22T${hm}:00Z`))).sent().length, 0);
});

const second = '-1002222222222';
async function afternoon(startAt, lost = false) {
  const at = (hm) => Date.parse(`2026-12-22T${hm}:00Z`);
  const clock = { t: startAt };
  const h = harness({ clock, local: { enabled: true, sources: [source, second], destinations: [destination] } }); await h.bot.restoreFromDb();
  const run = async (until) => { while (clock.t < until) { clock.t = Math.min(until, clock.t + 5 * 60000); await h.bot.monitorTick(); } };
  await h.bot.monitorTick(); await run(at('13:00'));
  for (const id of [source, second]) await h.bot.onChannelPost({ chat: { id }, message_id: 50, text: `⚜️ #500 | ♠️ | ${lost ? '❌' : '✅0️⃣'}`, date: clock.t / 1000, edit_date: clock.t / 1000 });
  await run(at('14:40'));
  return h.calls.filter((c) => c.method === 'sendMessage' && c.body.text.includes('Sossou Kouamé'));
}
test('2 h sans perte : prudence de 15h à 17h (heure actuelle +1 à +3), message différent pour chaque canal, une seule fois', async () => {
  const sent = await afternoon(Date.parse('2026-12-22T11:00:00Z'));
  assert.equal(sent.length, 2);   // 1 annonce dans chaque canal concerné, rien dans le canal d'envoi
  assert.deepEqual(sent.map((c) => c.body.chat_id).sort(), [source, second].sort());
  for (const c of sent) { assert.match(c.body.text, /15h/); assert.match(c.body.text, /17h/); assert.match(c.body.text, /6 mises/); assert.match(c.body.text, /prudence/i); }
  assert.ok(new Set(sent.map((c) => c.body.text)).size >= 2);
});
test('Une perte dans la tranche, ou une tranche suivie en partie : pas d’alerte', async () => {
  assert.equal((await afternoon(Date.parse('2026-12-22T11:00:00Z'), true)).length, 0);
  assert.equal((await afternoon(Date.parse('2026-12-22T12:30:00Z'))).length, 0);
});

async function twoHours(texts, fav = null) {
  const at = (hm) => Date.parse(`2026-12-22T${hm}:00Z`);
  const clock = { t: at('11:00') };
  const h = harness({ clock, local: { enabled: true, sources: [source], destinations: [destination], ...(fav ? { fav } : {}) } }); await h.bot.restoreFromDb();
  const run = async (until) => { while (clock.t < until) { clock.t = Math.min(until, clock.t + 5 * 60000); await h.bot.monitorTick(); } };
  await h.bot.monitorTick(); await run(at('12:40'));
  for (let i = 0; i < texts.length; i++) await h.bot.onChannelPost({ chat: { id: source }, message_id: 70 + i, text: `⚜️ #${600 + i} | ♠️ | ${texts[i]}`, date: clock.t / 1000, edit_date: clock.t / 1000 });
  await run(at('14:40'));
  return h.calls.filter((c) => c.method === 'sendMessage' && c.body.text.includes('Sossou Kouamé'));
}
test('Canal réglé sur 3 rattrapages ou plus : 2 pertes (❌) dans les 2 h → heure +1 à +3 favorable', async () => {
  const sent = await twoHours(['❌', '❌', '✅0️⃣']);
  assert.equal(sent.length, 1);
  for (const c of sent) { assert.match(c.body.text, /15h/); assert.match(c.body.text, /17h/); assert.match(c.body.text, /favorable/i); assert.doesNotMatch(c.body.text, /pas favorable/i); }
});
test('Seules les pertes du canal comptent : un ✅ de rattrapage 3 n’est pas une perte', async () => {
  assert.equal((await twoHours(['❌', '✅3️⃣'])).length, 0);       // 1 perte : rien
  assert.equal((await twoHours(['✅3️⃣', '✅4️⃣'])).length, 1);    // 0 perte : prudence (dans le canal concerné)
});
test('Canal réglé sur 1 ou 2 rattrapages : 4 pertes ou plus en 2 h → favorable, moins de 4 → non favorable', async () => {
  const fav = { rattrapageBy: { [source]: 2 } };
  for (const texts of [['❌', '❌', '❌'], ['❌'], ['✅0️⃣']]) {
    const sent = await twoHours(texts, fav);
    assert.equal(sent.length, 1, texts.join(' '));
    for (const c of sent) { assert.match(c.body.text, /pas favorable/i); assert.match(c.body.text, /prudence/i); assert.match(c.body.text, /15h/); }
  }
  const ok = await twoHours(['❌', '❌', '❌', '❌', '✅0️⃣'], fav);
  assert.equal(ok.length, 1);
  for (const c of ok) { assert.match(c.body.text, /favorable/i); assert.doesNotMatch(c.body.text, /pas favorable/i); }
});
test('Analyse à l’heure pile : annoncée à 14h00, pas avant', async () => {
  const at = (hm) => Date.parse(`2026-12-22T${hm}:00Z`);
  const clock = { t: at('11:00') };
  const h = harness({ clock, local: { enabled: true, sources: [source], destinations: [destination] } }); await h.bot.restoreFromDb();
  const run = async (until) => { while (clock.t < until) { clock.t = Math.min(until, clock.t + 60000); await h.bot.monitorTick(); } };
  const n = () => h.calls.filter((c) => c.method === 'sendMessage' && c.body.text.includes('Sossou Kouamé')).length;
  await h.bot.monitorTick(); await run(at('12:40'));
  await h.bot.onChannelPost({ chat: { id: source }, message_id: 90, text: '⚜️ #700 | ♠️ | ✅0️⃣', date: clock.t / 1000, edit_date: clock.t / 1000 });
  await run(at('13:59')); assert.equal(n(), 0);
  await run(at('14:01')); assert.equal(n(), 1);
});

test('Canal analysé seulement : lu, annonce dans ce canal uniquement, aucune prédiction retransmise ni annonce « soyez prêts »', async () => {
  const watched = '-1004444444444';
  const at = (hm) => Date.parse(`2026-12-22T${hm}:00Z`);
  const clock = { t: at('11:00') };
  const h = harness({ clock, local: { enabled: true, sources: [source], destinations: [destination], fav: { watchChannels: [watched] } } }); await h.bot.restoreFromDb();
  const run = async (until) => { while (clock.t < until) { clock.t = Math.min(until, clock.t + 5 * 60000); await h.bot.monitorTick(); } };
  await h.bot.monitorTick(); await run(at('12:40'));
  const texts = ['❌', '❌', '✅0️⃣'];
  for (let i = 0; i < texts.length; i++) await h.bot.onChannelPost({ chat: { id: watched }, message_id: 10 + i, text: `⚜️ #${800 + i} | ♠️ | ${texts[i]}`, date: clock.t / 1000, edit_date: clock.t / 1000 });
  await h.bot.onChannelPost({ chat: { id: watched }, message_id: 20, text: '⚜️ #900 | ♥️ | ⏳', date: clock.t / 1000 });
  await run(at('14:05'));
  const sent = h.calls.filter((c) => c.method === 'sendMessage');
  assert.equal(sent.length, 1);
  assert.equal(sent[0].body.chat_id, watched);
  assert.match(sent[0].body.text, /15h/); assert.match(sent[0].body.text, /favorable/i);
  assert.equal(h.calls.filter((c) => c.body && c.body.chat_id === destination).length, 0);
});
