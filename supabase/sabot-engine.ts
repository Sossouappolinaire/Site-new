// Moteur du Sabot Prédiction : compte, prédit, vérifie et envoie sur Telegram, même si le site est arrêté.
// Appelé toutes les 10 s par pg_cron. Inactif tant que le site n'a pas déposé le token du bot.
const env = (k: string) => Deno.env.get(k)!;
const KEY = env('SUPABASE_SERVICE_ROLE_KEY'), REST = env('SUPABASE_URL') + '/rest/v1/';
async function db(path: string, init: any = {}) {
  const r = await fetch(REST + path, { ...init, headers: { apikey: KEY, authorization: 'Bearer ' + KEY, 'content-type': 'application/json', ...(init.headers || {}) }, signal: AbortSignal.timeout(10000) });
  const t = await r.text();
  if (!r.ok) throw new Error('Base ' + r.status + ' ' + t.slice(0, 120));
  return t ? JSON.parse(t) : null;
}
const patch = (filter: string, body: any) => db('sabot_config?id=eq.1' + filter, { method: 'PATCH', headers: { prefer: 'return=representation' }, body: JSON.stringify(body) });

// ── flux 1xbet ──
const PATH = '/LiveFeed/GetChampZip?champ=2050671&lng=en&country=96&groupChamps=true';
const HOSTS = ['https://1xbet.cd/service-api', 'https://1xbet.com/service-api', 'https://ind.1xbet.com/service-api'];
const URLS = [...HOSTS.map((h) => h + PATH), `https://api.allorigins.win/raw?url=${encodeURIComponent(HOSTS[0] + PATH)}`, `https://corsproxy.io/?${encodeURIComponent(HOSTS[0] + PATH)}`];
const HEADERS = { accept: 'application/json', 'x-app-n': 'BETTING_APP', 'x-requested-with': 'XMLHttpRequest', 'x-svc-source': 'BETTING_APP', 'user-agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/124.0.0.0 Safari/537.36' };
async function feed(): Promise<any[]> {
  for (const url of URLS) {
    try {
      const d = await (await fetch(url, { headers: HEADERS, signal: AbortSignal.timeout(6000) })).json();
      if (Array.isArray(d?.Value?.G) && d.Value.G.length) return d.Value.G;
    } catch (_) { /* adresse suivante */ }
  }
  return [];
}
const SUIT = ['♠️', '♣️', '♦️', '❤️'];
const RANK: any = { 1: 'A', 11: 'J', 12: 'Q', 13: 'K', 14: 'A' };
function parse(g: any) {
  const S = g.SC?.S || [];
  const val = (k: string) => S.find((x: any) => x.Key === k)?.Value;
  const cards = (k: string) => { try { return JSON.parse(val(k) || '[]'); } catch { return []; } };
  const p = cards('P'), b = cards('B');
  return {
    number: parseInt(g.DI, 10),
    playerSuits: p.map((c: any) => SUIT[c.S]).filter(Boolean), bankerSuits: b.map((c: any) => SUIT[c.S]).filter(Boolean),
    player: p.map((c: any) => (RANK[c.R] || String(c.R)) + (SUIT[c.S] || '')),
    finished: !!g.F || g.SC?.CPS === 'Match finished' || ['Win1', 'Win2', 'Tie', 'Match finished'].includes(val('S')),
    complete: p.length > 0, dealing: p.length > 0 || b.length > 0,
  };
}

// ── comptage (identique au site) ──
const EMOS = ['0️⃣', '1️⃣', '2️⃣', '3️⃣', '4️⃣', '5️⃣'];
const SUITS = ['❤️', '♦️', '♣️', '♠️'];
const MAX = 1440;
const wrap = (n: number) => ((n - 1 + MAX) % MAX) + 1;
const dist = (a: number, b: number) => (b - a + MAX) % MAX;
const zero = () => ({ '❤️': 0, '♦️': 0, '♣️': 0, '♠️': 0 } as any);
const blank = (reason: string) => ({ out: zero(), absent: zero(), seen: new Set<number>(), last: 0, seenSuits: 0, history: [] as any[],
  side: { player: zero(), banker: zero() }, tests: 0, hits: 0, base: 0, missed: 0, reason });

export async function tick() {
  const now = Date.now();
  // verrou : jamais deux passages en même temps (pas de message en double)
  const got = await patch(`&token=not.is.null&or=(verrou.is.null,verrou.lt.${new Date(now).toISOString()})`, { verrou: new Date(now + 60000).toISOString() });
  if (!got?.length) return { inactif: true };
  const row = got[0];
  let tgError: string | null = null;
  try {
    const cfg = row.tg || {};
    const n = parseInt(cfg.maxR, 10), maxR = n >= 0 && n <= 5 ? n : 3;
    let S: any = blank('Démarrage du moteur'), prev = 0, since = 0;
    const e = row.etat;
    if (e?.S && now - e.at < 20 * 3600000) { S = { ...e.S, seen: new Set(e.S.seen) }; prev = e.prev; since = e.at; }
    let P: any = row.pred && now - row.pred.at < 20 * 3600000 ? row.pred : null;

    const raw = await feed();
    const rows = raw.filter((g) => g.I && Number(g.DI) > 0 && (g.SC?.S || []).some((x: any) => x.Key === 'P'))
      .map((g) => ({ id: g.I, numero: Number(g.DI), brut: { DI: g.DI, F: g.F, SC: g.SC }, maj: new Date(now).toISOString() }));
    if (rows.length) await db('sabot_jeux?on_conflict=id', { method: 'POST', headers: { prefer: 'resolution=merge-duplicates' }, body: JSON.stringify(rows) });

    const from = new Date(since ? since - 180000 : now - 86400000).toISOString(), stored: any[] = [];
    for (let offset = 0; offset < 3000; offset += 1000) {
      const page = await db(`sabot_jeux?select=brut&maj=gte.${from}&order=id.asc&limit=1000&offset=${offset}`);
      stored.push(...page.map((x: any) => parse(x.brut)));
      if (page.length < 1000) break;
    }
    const direct = raw.map(parse).filter((g) => g.number > 0).sort((a, b) => b.number - a.number);
    const live = direct.length ? direct : stored.slice(-6).reverse();

    async function telegram(method: string, body: any) {
      try {
        const r = await (await fetch(`https://api.telegram.org/bot${row.token}/${method}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(10000) })).json();
        if (!r.ok) throw new Error(r.description || 'Erreur Telegram');
        return r.result;
      } catch (err) { tgError = String((err as Error).message); return null; }
    }
    async function message(p: any, result: string, chat: string) {
      let text = `⚜️ #${p.game} | ${p.suit} | ${result}`;
      if (cfg.format && !/⚠️/.test(result)) {
        const k = result.startsWith('✅') ? '✅' + EMOS.findIndex((x) => result.includes(x)) : result;
        const tpl = cfg.tpl?.[p.suit]?.[k];
        if (tpl) text = tpl.split('987654').join(String(p.game));
      }
      if (text.includes('{CANAL}')) text = text.split('{CANAL}').join((await telegram('getChat', { chat_id: chat }))?.title || 'Canal');
      return text;
    }
    const record = (p: any, result: string, joueur: any) => db('sabot_predictions?on_conflict=id', { method: 'POST', headers: { prefer: 'resolution=merge-duplicates' },
      body: JSON.stringify([{ id: p.id, numero: p.game, costume: p.suit, resultat: result, joueur: joueur || null }]) });

    async function close(result: string, hit: boolean | null, player?: any) {
      if (P.msg) await telegram('editMessageText', { chat_id: P.msg.chat, message_id: P.msg.id, text: await message(P, result, P.msg.chat) });
      await record(P, result, player);
      if (hit !== null) {
        S.tests++; if (hit) S.hits++;
        S.history.unshift({ game: P.game, suit: P.suit, hit, result, player });
        S.history.length = Math.min(S.history.length, 20);
      }
      P = null;
    }
    async function verify(g: any) {
      if (!P) return;
      const offset = dist(P.game, g.number), max = P.max ?? 3;
      if (g.number < P.game && P.game - g.number < MAX - 10) return;
      if (offset > max || (offset > 0 && prev !== wrap(g.number - 1))) return close('⚠️ non vérifié', null);
      if (g.playerSuits.includes(P.suit)) await close('✅' + EMOS[offset], true, g.player);
      else if (offset === max) await close('❌', false, g.player);
    }
    async function count(g: any) {
      const cards = [...g.playerSuits, ...g.bankerSuits];
      if (S.last && S.last < 100 && g.number > S.last + 700) return;
      if (S.last && g.number < S.last - 100) S = blank('Nouveau sabot (automatique)');
      if (g.number <= S.last) return;
      const total = SUITS.reduce((t, s) => t + S.out[s], 0);
      if (total + cards.length > 260 && S.seen.size) { const last = S.last; S = blank('Nouveau sabot (automatique)'); S.last = last; }
      if (S.last) S.missed += g.number - S.last - 1;
      await verify(g);
      prev = g.number;
      cards.forEach((s) => S.out[s]++);
      g.playerSuits.forEach((s: string) => S.side.player[s]++);
      g.bankerSuits.forEach((s: string) => S.side.banker[s]++);
      SUITS.forEach((s) => S.absent[s] = g.playerSuits.includes(s) ? 0 : S.absent[s] + 1);
      S.seen.add(g.number); S.last = g.number;
      S.seenSuits += new Set(g.playerSuits).size;
    }
    const best = () => {
      const left: any = Object.fromEntries(SUITS.map((s) => [s, 78 - S.out[s]]));
      live.filter((g) => g.dealing && dist(S.last, g.number) > 0 && dist(S.last, g.number) < 100)
        .forEach((g) => [...g.playerSuits, ...g.bankerSuits].forEach((c) => left[c]--));
      const [a, b] = [...SUITS].sort((x, y) => left[y] - left[x]);
      return left[a] === left[b] ? null : a;
    };

    // commandes venues du site
    if (row.cmd === 'zero') { const last = S.last; S = blank('Remis à zéro à la main'); S.last = last; }
    if (row.cmd === 'annuler' && P) await close('⚠️ annulée', null);

    const done = (g: any) => g.finished && g.complete;
    for (const g of stored.filter(done)) await count(g);
    for (const g of direct.filter(done).sort((a, b) => dist(S.last, a.number) - dist(S.last, b.number))) await count(g);

    // validation immédiate dès que le costume est visible
    if (P) {
      const g = live.find((x) => { const o = dist(P.game, x.number); return o <= (P.max ?? 3) && x.playerSuits.includes(P.suit) && (o === 0 || prev === wrap(x.number - 1)); });
      if (g) await close('✅' + EMOS[dist(P.game, g.number)], true, g.player);
    }
    // nouvelle prédiction : uniquement avec le direct
    const suit = best();
    if (!P && S.last && suit && direct.length) {
      const ahead = live.filter((g) => g.dealing).map((g) => dist(S.last, g.number)).filter((d) => d < 100);
      P = { game: wrap(S.last + Math.max(0, ...ahead) + 1), suit, max: maxR, id: now, at: now };
      await record(P, '⏳', null);
      if (cfg.chat) {
        const sent = await telegram('sendMessage', { chat_id: cfg.chat, text: await message(P, '⏳', cfg.chat) });
        if (sent) P.msg = { chat: cfg.chat, id: sent.message_id };
      }
    }
    await patch('', { pred: P, etat: { S: { ...S, seen: [...S.seen] }, prev, at: now }, moteur: { at: now, erreur: tgError || (raw.length ? null : 'API 1xbet injoignable') } });
    if (row.cmd) await patch(`&cmd=eq.${row.cmd}`, { cmd: null });
    return { jeu: S.last, pred: P?.game ?? null, erreur: tgError };
  } finally {
    await patch('', { verrou: null });
  }
}
Deno.serve(async () => {
  try { return Response.json(await tick()); }
  catch (e) { console.error(e); return Response.json({ erreur: String(e) }, { status: 502 }); }
});
