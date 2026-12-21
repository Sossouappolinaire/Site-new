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
test('3 pertes entre 00h et 12h, suivi depuis la veille : une seule annonce, 14h à 22h', async () => {
  const r = await morning(Date.parse('2026-12-21T23:50:00Z'));
  assert.equal(r.sent().length, 1);
  assert.equal(r.sent()[0].body.chat_id, source);
  assert.match(r.sent()[0].body.text, /de 14h00 à 22h00/);
  await r.run(Date.parse('2026-12-22T13:55:00Z'));
  assert.equal(r.sent().length, 1);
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
test('2 h sans perte : prudence de 16h à 18h, message différent pour chaque canal, une seule fois', async () => {
  const sent = await afternoon(Date.parse('2026-12-22T11:00:00Z'));
  assert.equal(sent.length, 2);
  for (const c of sent) { assert.match(c.body.text, /16h/); assert.match(c.body.text, /18h/); assert.match(c.body.text, /6 mises/); }
  assert.notEqual(sent[0].body.text, sent[1].body.text);
});
test('Une perte dans la tranche, ou une tranche suivie en partie : pas d’alerte', async () => {
  assert.equal((await afternoon(Date.parse('2026-12-22T11:00:00Z'), true)).length, 0);
  assert.equal((await afternoon(Date.parse('2026-12-22T12:30:00Z'))).length, 0);
});
