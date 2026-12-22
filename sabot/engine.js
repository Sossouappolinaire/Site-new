// Moteur du Sabot Prédiction : compte, prédit, vérifie et envoie sur Telegram, même si le site est arrêté.
// Copie côté site de supabase/sabot-engine.ts : le site prédit, Supabase prend le relais s'il s'arrête.
const KEY = process.env.SABOT_SERVICE_KEY, REST = require('./config').SUPABASE_URL + '/rest/v1/';
// bail du site : tant qu'il le renouvelle, le moteur Supabase voit le verrou pris et ne fait rien
const BAIL = 45000;
let mine = null;
async function db(path, init = {}) {
    const r = await fetch(REST + path, { ...init, headers: { apikey: KEY, authorization: 'Bearer ' + KEY, 'content-type': 'application/json', ...(init.headers || {}) }, signal: AbortSignal.timeout(10000) });
    const t = await r.text();
    if (!r.ok)
        throw new Error('Base ' + r.status + ' ' + t.slice(0, 120));
    return t ? JSON.parse(t) : null;
}
const patch = (filter, body) => db('sabot_config?id=eq.1' + filter, { method: 'PATCH', headers: { prefer: 'return=representation' }, body: JSON.stringify(body) });
// ── flux 1xbet ──
const PATH = '/LiveFeed/GetChampZip?champ=2050671&lng=en&country=96&groupChamps=true';
const HOSTS = ['https://1xbet.cd/service-api', 'https://1xbet.com/service-api', 'https://ind.1xbet.com/service-api'];
const URLS = [...HOSTS.map((h) => h + PATH), `https://api.allorigins.win/raw?url=${encodeURIComponent(HOSTS[0] + PATH)}`, `https://corsproxy.io/?${encodeURIComponent(HOSTS[0] + PATH)}`];
const HEADERS = { accept: 'application/json', 'x-app-n': 'BETTING_APP', 'x-requested-with': 'XMLHttpRequest', 'x-svc-source': 'BETTING_APP', 'user-agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/124.0.0.0 Safari/537.36' };
async function feed() {
    for (const url of URLS) {
        try {
            const d = await (await fetch(url, { headers: HEADERS, signal: AbortSignal.timeout(6000) })).json();
            if (Array.isArray(d?.Value?.G) && d.Value.G.length)
                return d.Value.G;
        }
        catch (_) { /* adresse suivante */ }
    }
    return [];
}
const SUIT = ['♠️', '♣️', '♦️', '❤️'];
const RANK = { 1: 'A', 11: 'J', 12: 'Q', 13: 'K', 14: 'A' };
function parse(g) {
    const S = g.SC?.S || [];
    const val = (k) => S.find((x) => x.Key === k)?.Value;
    const cards = (k) => { try {
        return JSON.parse(val(k) || '[]');
    }
    catch {
        return [];
    } };
    const p = cards('P'), b = cards('B');
    return {
        number: parseInt(g.DI, 10),
        playerSuits: p.map((c) => SUIT[c.S]).filter(Boolean), bankerSuits: b.map((c) => SUIT[c.S]).filter(Boolean),
        player: p.map((c) => (RANK[c.R] || String(c.R)) + (SUIT[c.S] || '')),
        finished: !!g.F || g.SC?.CPS === 'Match finished' || ['Win1', 'Win2', 'Tie', 'Match finished'].includes(val('S')),
        complete: p.length > 0, dealing: p.length > 0 || b.length > 0,
    };
}
// ── comptage (identique au site) ──
const EMOS = ['0️⃣', '1️⃣', '2️⃣', '3️⃣', '4️⃣', '5️⃣'];
const SUITS = ['❤️', '♦️', '♣️', '♠️'];
const MAX = 1440;
const wrap = (n) => ((n - 1 + MAX) % MAX) + 1;
const dist = (a, b) => (b - a + MAX) % MAX;
const zero = () => ({ '❤️': 0, '♦️': 0, '♣️': 0, '♠️': 0 });
const blank = (reason) => ({ out: zero(), absent: zero(), seen: new Set(), last: 0, seenSuits: 0, history: [],
    side: { player: zero(), banker: zero() }, tests: 0, hits: 0, base: 0, missed: 0, reason });
async function tick() {
    const now = Date.now();
    // verrou : jamais deux passages en même temps (pas de message en double)
    const got = await patch(`&token=not.is.null&or=(verrou.is.null,verrou.lt.${new Date(now).toISOString()}${mine ? ',verrou.eq.' + mine : ''})`, { verrou: new Date(now + 120000).toISOString() });
    if (!got?.length)
        return { inactif: true };
    const row = got[0];
    let tgError = null, ok = false;
    try {
        const cfg = row.tg || {};
        const n = parseInt(cfg.maxR, 10), maxR = n >= 0 && n <= 5 ? n : 3;
        let S = blank('Démarrage du moteur'), prev = 0, since = 0;
        const e = row.etat;
        if (e?.S && now - e.at < 20 * 3600000) {
            S = { ...e.S, seen: new Set(e.S.seen) };
            prev = e.prev;
            since = e.at;
        }
        let P = row.pred && now - row.pred.at < 20 * 3600000 ? row.pred : null;
        const raw = await feed();
        const rows = raw.filter((g) => g.I && Number(g.DI) > 0 && (g.SC?.S || []).some((x) => x.Key === 'P'))
            .map((g) => ({ id: g.I, numero: Number(g.DI), brut: { DI: g.DI, F: g.F, SC: g.SC }, maj: new Date(now).toISOString() }));
        if (rows.length)
            await db('sabot_jeux?on_conflict=id', { method: 'POST', headers: { prefer: 'resolution=merge-duplicates' }, body: JSON.stringify(rows) });
        const from = new Date(since ? since - 180000 : now - 86400000).toISOString(), stored = [];
        for (let offset = 0; offset < 3000; offset += 1000) {
            const page = await db(`sabot_jeux?select=brut&maj=gte.${from}&order=id.asc&limit=1000&offset=${offset}`);
            stored.push(...page.map((x) => parse(x.brut)));
            if (page.length < 1000)
                break;
        }
        const direct = raw.map(parse).filter((g) => g.number > 0).sort((a, b) => b.number - a.number);
        const live = direct.length ? direct : stored.slice(-6).reverse();
        async function telegram(method, body) {
            try {
                const r = await (await fetch(`https://api.telegram.org/bot${row.token}/${method}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(10000) })).json();
                if (!r.ok)
                    throw new Error(r.description || 'Erreur Telegram');
                return r.result;
            }
            catch (err) {
                tgError = String(err.message);
                return null;
            }
        }
        async function message(p, result, chat) {
            let text = `⚜️ #${p.game} | ${p.suit} | ${result}`;
            if (cfg.format && !/⚠️/.test(result)) {
                const k = result.startsWith('✅') ? '✅' + EMOS.findIndex((x) => result.includes(x)) : result;
                const tpl = cfg.tpl?.[p.suit]?.[k];
                if (tpl)
                    text = tpl.split('987654').join(String(p.game));
            }
            if (text.includes('{CANAL}'))
                text = text.split('{CANAL}').join((await telegram('getChat', { chat_id: chat }))?.title || 'Canal');
            return text;
        }
        const record = (p, result, joueur) => db('sabot_predictions?on_conflict=id', { method: 'POST', headers: { prefer: 'resolution=merge-duplicates' },
            body: JSON.stringify([{ id: p.id, numero: p.game, costume: p.suit, resultat: result, joueur: joueur || null }]) });
        async function close(result, hit, player) {
            if (P.msg)
                await telegram('editMessageText', { chat_id: P.msg.chat, message_id: P.msg.id, text: await message(P, result, P.msg.chat) });
            await record(P, result, player);
            if (hit !== null) {
                S.tests++;
                if (hit)
                    S.hits++;
                S.history.unshift({ game: P.game, suit: P.suit, hit, result, player });
                S.history.length = Math.min(S.history.length, 20);
            }
            P = null;
        }
        async function verify(g) {
            if (!P)
                return;
            const offset = dist(P.game, g.number), max = P.max ?? 3;
            if (g.number < P.game && P.game - g.number < MAX - 10)
                return;
            if (offset > max || (offset > 0 && prev !== wrap(g.number - 1)))
                return close('⚠️ non vérifié', null);
            if (g.playerSuits.includes(P.suit))
                await close('✅' + EMOS[offset], true, g.player);
            else if (offset === max)
                await close('❌', false, g.player);
        }
        async function count(g) {
            const cards = [...g.playerSuits, ...g.bankerSuits];
            if (S.last && S.last < 100 && g.number > S.last + 700)
                return;
            if (S.last && g.number < S.last - 100)
                S = blank('Nouveau sabot (automatique)');
            if (g.number <= S.last)
                return;
            const total = SUITS.reduce((t, s) => t + S.out[s], 0);
            if (total + cards.length > 260 && S.seen.size) {
                const last = S.last;
                S = blank('Nouveau sabot (automatique)');
                S.last = last;
            }
            if (S.last)
                S.missed += g.number - S.last - 1;
            await verify(g);
            prev = g.number;
            cards.forEach((s) => S.out[s]++);
            g.playerSuits.forEach((s) => S.side.player[s]++);
            g.bankerSuits.forEach((s) => S.side.banker[s]++);
            SUITS.forEach((s) => S.absent[s] = g.playerSuits.includes(s) ? 0 : S.absent[s] + 1);
            S.seen.add(g.number);
            S.last = g.number;
            S.seenSuits += new Set(g.playerSuits).size;
        }
        const best = () => {
            const left = Object.fromEntries(SUITS.map((s) => [s, 78 - S.out[s]]));
            live.filter((g) => g.dealing && dist(S.last, g.number) > 0 && dist(S.last, g.number) < 100)
                .forEach((g) => [...g.playerSuits, ...g.bankerSuits].forEach((c) => left[c]--));
            const [a, b] = [...SUITS].sort((x, y) => left[y] - left[x]);
            return left[a] === left[b] ? null : a;
        };
        // commandes venues du site
        if (row.cmd === 'zero') {
            const last = S.last;
            S = blank('Remis à zéro à la main');
            S.last = last;
        }
        if (row.cmd === 'annuler' && P)
            await close('⚠️ annulée', null);
        const done = (g) => g.finished && g.complete;
        for (const g of stored.filter(done))
            await count(g);
        for (const g of direct.filter(done).sort((a, b) => dist(S.last, a.number) - dist(S.last, b.number)))
            await count(g);
        // validation immédiate dès que le costume est visible
        if (P) {
            const g = live.find((x) => { const o = dist(P.game, x.number); return o <= (P.max ?? 3) && x.playerSuits.includes(P.suit) && (o === 0 || prev === wrap(x.number - 1)); });
            if (g)
                await close('✅' + EMOS[dist(P.game, g.number)], true, g.player);
        }
        // nouvelle prédiction : uniquement avec le direct
        const suit = best();
        if (!P && S.last && suit && direct.length) {
            const ahead = live.filter((g) => g.dealing).map((g) => dist(S.last, g.number)).filter((d) => d < 100);
            P = { game: wrap(S.last + Math.max(0, ...ahead) + 1), suit, max: maxR, id: now, at: now };
            await record(P, '⏳', null);
            if (cfg.chat) {
                const sent = await telegram('sendMessage', { chat_id: cfg.chat, text: await message(P, '⏳', cfg.chat) });
                if (sent)
                    P.msg = { chat: cfg.chat, id: sent.message_id };
            }
        }
        await patch('', { pred: P, etat: { S: { ...S, seen: [...S.seen] }, prev, at: now }, moteur: { at: now, erreur: tgError || (raw.length ? null : 'API 1xbet injoignable') } });
        if (row.cmd)
            await patch(`&cmd=eq.${row.cmd}`, { cmd: null });
        ok = raw.length > 0;
        return { jeu: S.last, pred: P?.game ?? null, erreur: tgError };
    }
    finally {
        // flux lu : le site garde la main ; sinon il la rend tout de suite à Supabase
        mine = ok ? new Date(Date.now() + BAIL).toISOString() : null;
        await patch('', { verrou: mine });
    }
}
module.exports = { tick };
