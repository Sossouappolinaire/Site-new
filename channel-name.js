// channel-name.js — remplace {CANAL} par le nom du canal au moment exact de l'envoi à Telegram
'use strict';
const TOKEN = '{CANAL}';
const names = new Map();
async function fill(text, chatId, getChat) {
  if (typeof text !== 'string' || !text.includes(TOKEN)) return text;
  const key = String(chatId);
  let hit = names.get(key);
  if (!hit || Date.now() - hit.at > 3600000) {
    let title = '';
    try { const c = await getChat(chatId); title = (c && (c.title || c.username)) || ''; } catch (_) { /* nom indisponible */ }
    hit = { title, at: title ? Date.now() : 0 };
    names.set(key, hit);
  }
  return text.split(TOKEN).join(hit.title || 'Canal');
}
module.exports = { TOKEN, fill };
