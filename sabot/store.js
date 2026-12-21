// accès à la base du sabot
const config = require('./config');
const KEY = config.SUPABASE_KEY;

// réglages Telegram et prédiction en attente, protégés par SABOT_CLE
async function rpc(name, body) {
  const r = await fetch(`${config.SUPABASE_URL}/rest/v1/rpc/${name}`, {
    method: 'POST', headers: { apikey: KEY, 'content-type': 'application/json' },
    body: JSON.stringify({ cle: config.SABOT_CLE, ...body }), signal: AbortSignal.timeout(10000),
  });
  if (!r.ok) throw new Error('Supabase HTTP ' + r.status);
  return r.status === 204 ? null : r.json().catch(() => null);
}
const load = () => rpc('sabot_lire');
const keep = (champ, valeur) => rpc('sabot_ecrire', { champ, valeur });
module.exports = { load, keep };
