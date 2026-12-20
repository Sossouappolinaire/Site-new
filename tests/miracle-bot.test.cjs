'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
function harness({ failAnnouncement = false } = {}) {
  const source = '-1003329818758', destination = '-1005820015961';
  const calls = []; let updates = []; let id = 500;
  const state = { token: '123456:TEST_ONLY', enabled: true, primed: true, sources: [source], destinations: [destination], rules: { [source]: { losses: 1, r1: 1, r2: 1, r3: 1, r4: 1 } } };
  const context = {
    module: { exports: {} }, console, Date, Math, Number, JSON, Set, String, Object, Array, Promise, AbortSignal,
    setInterval: () => 1, setTimeout: () => 1,
    require: (name) => {
      if (name === './store') return { read: () => ({ miracleBot: state }), patch: () => {} };
      if (name === './db') return { ready: false };
      if (name === './formats') return { FORMAT_COUNT: 108 };
      if (name === './miracle-bot-config.cjs') return {};
      throw new Error('Unexpected dependency: ' + name);
    },
    fetch: async (url, options) => {
      const method = url.slice(url.lastIndexOf('/') + 1); const body = JSON.parse(options.body); calls.push({ method, body });
      let result = {};
      if (method === 'getUpdates') { result = updates; updates = []; }
      if (method === 'getWebhookInfo') result = { url: '' };
      if (method === 'getMe') result = { id: 123456 };
      if (method === 'getChat') result = { id: body.chat_id, type: 'channel', title: 'Test' };
      if (method === 'getChatMember') result = { status: 'administrator', can_post_messages: true };
      if (method === 'sendMessage') {
        if (failAnnouncement && body.text.includes('SOYEZ PRÊT')) return { ok: false, status: 403, json: async () => ({ ok: false }) };
        result = { message_id: ++id };
      }
      return { ok: true, status: 200, json: async () => ({ ok: true, result }) };
    }
  };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../miracle-bot.js'), 'utf8'), context);
  const bot = context.module.exports; bot.restore();
  let updateId = 0;
  return { bot, calls, source, destination,
    queue(text, messageId, edited = false) { updates.push({ update_id: ++updateId, [edited ? 'edited_channel_post' : 'channel_post']: { chat: { id: source, title: 'Source' }, message_id: messageId, text, date: Math.floor(Date.now()/1000) } }); }
  };
}
test('Reconnaît les deux présentations des captures, avec leurs rangs', () => {
  const { bot } = harness();
  for (const [text, target, status, rank] of [
    ['⚜️ #1333 | ❤️ | ✅0️⃣', 1333, 'won', 0],
    ['⚜️ #1307 | ♠️ | ✅2️⃣', 1307, 'won', 2],
    ['⚜️ #N1326 Игрок +² ⚜️\n⬜ Масть ❤️\n⬛ Результат ❌', 1326, 'lost', null],
    ['⚜️ #N1323 Игрок +² ⚜️\n⬜ Масть ♠️\n⬛ Результат ✅ 1️⃣', 1323, 'won', 1],
    ['⚜️ #N1335 Игрок +² ⚜️\n⬜ Масть ♠️\n⬛ Результат ⏳', 1335, 'pending', null]
  ]) { const p = bot.parsePrediction(text); assert.ok(p, text); assert.equal(p.target, target); assert.equal(p.status, status); assert.equal(p.rank, rank); }
  assert.equal(bot.parsePrediction('📊 RÉCAPITULATIF : GAIN 130 PERTE 6'), null);
});
test('Une perte annonce, la prédiction suivante est envoyée une seule fois et son résultat modifie le même message', async () => {
  const h = harness();
  h.queue('⚜️ #N1326 Игрок\nМасть ❤️\nРезультат ❌', 10, true); await h.bot.monitorTick();
  assert.equal(h.bot.status().channels[0].phase, 'armed');
  assert.equal(h.calls.filter(c => c.method === 'sendMessage' && c.body.text.includes('SOYEZ PRÊT')).length, 1);
  h.queue('⚜️ #N1330 Игрок\nМасть ♣️\nРезультат ⏳', 11); await h.bot.monitorTick();
  assert.equal(h.bot.status().sentCount, 1);
  assert.equal(h.calls.filter(c => c.method === 'deleteMessage').length, 1);
  h.queue('⚜️ #N1330 Игрок\nМасть ♣️\nРезультат ⏳', 11); await h.bot.monitorTick();
  assert.equal(h.bot.status().sentCount, 1);
  h.queue('⚜️ #N1330 Игрок\nМасть ♣️\nРезультат ✅0️⃣', 11, true); await h.bot.monitorTick();
  const edits = h.calls.filter(c => c.method === 'editMessageText'); assert.equal(edits.length, 1); assert.equal(edits[0].body.message_id, 502);
  assert.equal(h.bot.status().channels[0].phase, 'waiting');
});
test('Les erreurs des annonces restent visibles au contrôle suivant sans renvoi automatique', async () => {
  const h = harness({ failAnnouncement: true }); h.queue('⚜️ #N1326 Игрок\nМасть ❤️\nРезультат ❌', 10, true);
  await h.bot.monitorTick(); assert.match(h.bot.status().lastError, /Annonce non confirmée/);
  await h.bot.monitorTick(); assert.match(h.bot.status().lastError, /droits administrateur/);
  assert.equal(h.calls.filter(c => c.method === 'sendMessage').length, 1);
});
test('Activer une surveillance déjà active conserve les mises à jour en attente', async () => {
  const h = harness(); h.queue('⚜️ #1333 | ❤️ | ❌', 10, true);
  await h.bot.start(); assert.equal(h.calls.filter(c => c.method === 'getUpdates').length, 0);
  await h.bot.monitorTick(); assert.equal(h.bot.status().channels[0].phase, 'armed');
});
