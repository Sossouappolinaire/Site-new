// mêmes réglages du flux 1xbet que le projet Site-new
module.exports = {
  // clé privée du site : garde le dépôt GitHub en « Private »
  SABOT_CLE: '597d657e503fbc0f72b7e0800186a1b46f733642ccff15f3',
  // Supabase (clé publique, lecture seule)
  SUPABASE_URL: 'https://hvjgqaxejqnvgvefjhnj.supabase.co',
  SUPABASE_KEY: 'sb_publishable_65fqWs6C2pi_ToCuTxnqZg_V9OyUA3v',
  CHAMP_ID: '2050671',
  API_HOSTS: [
    'https://1xbet.cd/service-api',
    'https://1xbet.com/service-api',
    'https://ind.1xbet.com/service-api',
  ],
  PROXIES: [
    (u) => `https://api.allorigins.win/raw?url=${encodeURIComponent(u)}`,
    (u) => `https://corsproxy.io/?${encodeURIComponent(u)}`,
    (u) => `https://thingproxy.freeboard.io/fetch/${u}`,
  ],
};
