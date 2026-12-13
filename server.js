const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');

const PORT = 8080;
const ROOT = process.cwd();
const BROWSER_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36';

/* Upstream public sources (no keys). Parsed results are cached server-side. */
const SRC = {
  binanceSpotInfo:  { url: 'https://api.binance.com/api/v3/exchangeInfo',   ttl: 3600_000 },
  binanceSpotPrice: { url: 'https://api.binance.com/api/v3/ticker/price',   ttl: 5_000 },
  binanceFutInfo:   { url: 'https://fapi.binance.com/fapi/v1/exchangeInfo', ttl: 3600_000 },
  binanceFutPrice:  { url: 'https://fapi.binance.com/fapi/v1/ticker/price', ttl: 5_000 },
  bigoneSpot:       { url: 'https://api.big.one/api/v3/asset_pairs/tickers', ttl: 5_000 },
  bigoneFut:        { url: 'https://api.big.one/api/contract/v2/instruments', ttl: 5_000 },
  // Bybit V5 public market data (no key).
  bybitSpotTicker:  { url: 'https://api.bybit.com/v5/market/tickers?category=spot',   ttl: 5_000 },
  bybitFutTicker:   { url: 'https://api.bybit.com/v5/market/tickers?category=linear', ttl: 5_000 },
  // Token-identity metadata (used to reject same-ticker / different-token pairs).
  binanceProducts:  { url: 'https://www.binance.com/bapi/asset/v2/public/asset-service/product/get-products', ttl: 3600_000 },
  binanceAssets:    { url: 'https://www.binance.com/bapi/asset/v2/public/asset/asset/get-all-asset',          ttl: 3600_000 },
  bigoneAssets:     { url: 'https://api.big.one/api/v3/assets',               ttl: 3600_000 },
  bigoneFutSymbols: { url: 'https://api.big.one/api/contract/v2/symbols',     ttl: 3600_000 },
  coingeckoCoins:   { url: 'https://api.coingecko.com/api/v3/coins/list',     ttl: 24 * 3600_000 },
};

const memo = new Map();     // key -> { t, val }
const inflight = new Map(); // key -> Promise (shared by concurrent callers)

async function getJsonCached(key, opts = {}) {
  const def = SRC[key];
  const now = Date.now();
  const m = memo.get(key);
  if (m && now - m.t < def.ttl) return m.val;
  if (inflight.has(key)) return inflight.get(key);

  const p = (async () => {
    let lastErr = null;
    // Bybit occasionally drops the first connection; one retry keeps a blip
    // from failing the whole page. Other upstreams keep a single attempt.
    const attempts = key.startsWith('bybit') ? 2 : 1;
    for (let a = 0; a < attempts; a++) {
      try {
        const res = await fetch(def.url, {
          headers: { 'User-Agent': BROWSER_UA, Accept: 'application/json' },
          signal: AbortSignal.timeout(20_000),
        });
        if (!res.ok) throw new Error(`${def.url} -> HTTP ${res.status}`);
        const text = await res.text();
        let val;
        try { val = JSON.parse(text); }
        catch { throw new Error('Invalid JSON from ' + def.url); }
        memo.set(key, { t: now, val });
        return val;
      } catch (e) {
        lastErr = e;
        if (a < attempts - 1) await new Promise(r => setTimeout(r, 500));
      }
    }
    if (!opts.soft) throw lastErr;
    if (m) {
      console.warn(`[token] ${key} refresh failed, using stale cache: ${lastErr.message}`);
      return m.val;
    }
    console.warn(`[token] ${key} unavailable: ${lastErr.message}`);
    return null;
  })();

  inflight.set(key, p);
  try { return await p; } finally { inflight.delete(key); }
}

/* ---------- token identity: same ticker must be the same asset ---------- */
function normToken(x) {
  return String(x || '').toLowerCase().replace(/[^a-z0-9]/g, '');
}

// Normalized names that refer to the same asset even though the wording differs.
const TOKEN_ALIAS_GROUPS = [
  ['bnb', 'binancecoin'],
  ['xrp', 'ripple'],
  ['paxg', 'paxgold', 'paxosgold'],
  ['avnt', 'avantis', 'veranta'],
  ['luna', 'terra'],
  ['lunc', 'terraclassic', 'lunaclassic', 'terralunaclassic', 'terraclassicwormhole', 'lunawormhole'],
  ['sand', 'thesandbox'],
  ['vtho', 'vethor', 'vethortoken'],
  ['xec', 'ecash'],
  ['ckb', 'nervos', 'nervosnetwork'],
  ['icp', 'internetcomputer'],
  ['pol', 'polygonecosystemtoken', 'maticnetwork', 'polygon', 'polexmatic'],
  ['frax', 'fraxfinance', 'fxs', 'fraxshare', 'legacyfraxdollar', 'fraxprevfxs'],
  ['xaut', 'tethergold', 'goldtether'],
  ['ssv', 'ssvtoken', 'ssvnetwork'],
  ['gas', 'neogas'],
  ['theta', 'thetatoken', 'thetanetwork'],
  ['0x', '0xprotocol', 'zrx'],
  ['gmt', 'stepn', 'greenmetaversetoken'],
  ['eigen', 'eigenlayer', 'eigencloud', 'eigencloudpreveigenlayer'],
  ['usd1', 'worldlibertyfinancialusd'],
  ['home', 'defiapp'],
  ['simonscat', '1000simonscat'],
];
const TOKEN_ALIAS_OF = new Map();
TOKEN_ALIAS_GROUPS.forEach((group, i) => group.forEach(n => TOKEN_ALIAS_OF.set(normToken(n), i)));

function tokenNameMatches(a, b) {
  if (!a || !b) return false;
  if (String(a).trim().toLowerCase() === String(b).trim().toLowerCase()) return true;
  const na = normToken(a), nb = normToken(b);
  if (!na || !nb) return false;
  if (na === nb) return true;
  // "Aave" vs "Aave Token", "Hedera" vs "Hedera Hashgraph", "ORDI" vs "Ordinals", ...
  if (na.length >= 3 && nb.length >= 3 && (na.startsWith(nb) || nb.startsWith(na))) return true;
  const ga = TOKEN_ALIAS_OF.get(na), gb = TOKEN_ALIAS_OF.get(nb);
  return ga !== undefined && ga === gb;
}

let tokenMetaCache = { t: 0, val: null };
let tokenMetaInflight = null;

// Names + CoinGecko symbol list, refreshed at most every 5 min (upstreams cached 1h/24h).
async function getTokenMeta() {
  const now = Date.now();
  if (tokenMetaCache.val && now - tokenMetaCache.t < 5 * 60_000) return tokenMetaCache.val;
  if (tokenMetaInflight) return tokenMetaInflight;

  tokenMetaInflight = (async () => {
    const [all, products, boAssets, boFutSymbols, cgList] = await Promise.all([
      getJsonCached('binanceAssets',    { soft: true }),
      getJsonCached('binanceProducts',  { soft: true }),
      getJsonCached('bigoneAssets',     { soft: true }),
      getJsonCached('bigoneFutSymbols', { soft: true }),
      getJsonCached('coingeckoCoins',   { soft: true }),
    ]);

    // Binance: skip delisted assets and codes that were renamed to a different asset.
    const binance = new Map();
    for (const a of ((all && all.data) || [])) {
      if (!a.assetCode || !a.assetName) continue;
      if (a.delisted === true) continue;
      if (a.newAssetCode && String(a.newAssetCode).toUpperCase() !== String(a.assetCode).toUpperCase()) continue;
      binance.set(String(a.assetCode).toUpperCase(), a.assetName);
    }
    for (const x of ((products && products.data) || [])) {
      if (x.b && x.an) binance.set(String(x.b).toUpperCase(), x.an);
    }

    const bigoneSpot = new Map();
    for (const a of ((boAssets && boAssets.data) || [])) {
      if (a.symbol && a.name) bigoneSpot.set(String(a.symbol).toUpperCase(), a.name);
    }

    const bigoneFutures = new Map();
    for (const x of (Array.isArray(boFutSymbols) ? boFutSymbols : [])) {
      if (x.baseCurrency && x.baseName) bigoneFutures.set(String(x.baseCurrency).toUpperCase(), x.baseName);
    }
    for (const [sym, name] of bigoneSpot) {
      if (!bigoneFutures.has(sym)) bigoneFutures.set(sym, name);
    }

    const cg = new Map(); // lowercase symbol -> [{ id, name, symbol }]
    for (const c of (Array.isArray(cgList) ? cgList : [])) {
      const s = String(c.symbol || '').toLowerCase();
      if (!s) continue;
      if (!cg.has(s)) cg.set(s, []);
      cg.get(s).push(c);
    }

    const meta = { binance, bigoneSpot, bigoneFutures, cg };
    tokenMetaCache = { t: now, val: meta };
    return meta;
  })().finally(() => { tokenMetaInflight = null; });

  return tokenMetaInflight;
}

function verifyToken(base, bnName, boName, cg) {
  if (bnName && boName && tokenNameMatches(bnName, boName)) {
    return { ok: true, how: 'name' };
  }
  if (!bnName && !boName) {
    return { ok: false, reason: 'no token name available' };
  }
  const candidates = cg.get(String(base).toLowerCase()) || [];
  if (!bnName) {
    const m = candidates.filter(c => tokenNameMatches(c.name, boName));
    if (m.length === 1) return { ok: true, how: 'coingecko' };
    return { ok: false, reason: 'Binance token name unavailable; could not verify' };
  }
  if (!boName) {
    const m = candidates.filter(c => tokenNameMatches(c.name, bnName));
    if (m.length === 1) return { ok: true, how: 'coingecko' };
    return { ok: false, reason: 'BigONE token name unavailable; could not verify' };
  }
  return { ok: false, reason: 'different token names' };
}

/* Bybit's public market API exposes only tickers, not token names. Match the
   symbol against CoinGecko and require the coin name to agree with the token
   name already verified on Binance/BigONE. */
const TOKEN_CODE_PREFIXES = ['1000', '10000', '1000000', '1m'];

/* Name lookup that also tries the unprefixed code: futures use 1000PEPE while
   the asset registries key the name under PEPE. */
function tokenNameForBase(map, base) {
  const upper = String(base || '').toUpperCase();
  if (map.has(upper)) return map.get(upper);
  const lower = upper.toLowerCase();
  for (const p of TOKEN_CODE_PREFIXES) {
    if (lower.startsWith(p) && lower.length > p.length) {
      const v = lower.slice(p.length).toUpperCase();
      if (map.has(v)) return map.get(v);
    }
  }
  return '';
}

function cgCandidatesForBase(base, cg) {
  const lower = String(base || '').toLowerCase();
  const variants = new Set([lower]);
  for (const p of TOKEN_CODE_PREFIXES) {
    if (lower.startsWith(p) && lower.length > p.length) variants.add(lower.slice(p.length));
  }
  const out = new Map();
  for (const v of variants) {
    for (const c of (cg.get(v) || [])) out.set(c.id, c);
  }
  return [...out.values()];
}

function verifyBybitToken(base, bnName, boName, cg) {
  const candidates = cgCandidatesForBase(base, cg);
  if (!candidates.length) {
    return { ok: false, reason: 'no CoinGecko entry for the Bybit symbol' };
  }
  const hit = candidates.find(c =>
    (bnName && tokenNameMatches(c.name, bnName)) ||
    (boName && tokenNameMatches(c.name, boName))
  );
  if (hit) return { ok: true, how: 'coingecko', name: hit.name };
  // No Binance/BigONE name to bridge from (e.g. Binance+Bybit selection with a
  // missing Binance name): accept only a unique CoinGecko symbol match.
  if (!bnName && !boName && candidates.length === 1) {
    return { ok: true, how: 'coingecko-unique', name: candidates[0].name };
  }
  return { ok: false, reason: 'Bybit listing could not be matched to the same token' };
}

/* Bybit instruments list (paginated, cached 1h). Used to keep only Trading
   USDT spot pairs and USDT LinearPerpetual futures — dated LinearFutures
   (e.g. BTCUSDT-01JAN27) and PERP-suffixed symbols are excluded this way. */
const bybitInstrCache = {
  spot:    { t: 0, val: null, promise: null },
  futures: { t: 0, val: null, promise: null },
};

async function getBybitInstruments(category) {
  const key = category === 'spot' ? 'spot' : 'futures';
  const st = bybitInstrCache[key];
  if (st.val && Date.now() - st.t < 3600_000) return st.val;
  if (st.promise) return st.promise;

  st.promise = (async () => {
    const out = [];
    let cursor = '';
    for (let page = 0; page < 10; page++) {
      const url = `https://api.bybit.com/v5/market/instruments-info?category=${category}&limit=1000` +
        (cursor ? `&cursor=${encodeURIComponent(cursor)}` : '');
      let j = null, lastErr = null;
      for (let a = 0; a < 2 && !j; a++) {
        try { j = await fetchJsonDirect(url, 20_000); }
        catch (e) { lastErr = e; if (a === 0) await new Promise(r => setTimeout(r, 600)); }
      }
      if (!j) throw lastErr || new Error('Bybit instruments fetch failed: ' + url);
      if (j.retCode !== 0) throw new Error(`Bybit instruments-info (${category}) retCode=${j.retCode} ${j.retMsg || ''}`);
      const list = (j.result && j.result.list) || [];
      out.push(...list);
      cursor = (j.result && j.result.nextPageCursor) || '';
      if (!cursor || !list.length) break;
    }
    st.val = out;
    st.t = Date.now();
    return out;
  })().finally(() => { st.promise = null; });

  return st.promise;
}

/* ---------- build per-exchange maps: key "BASE-USDT" -> { price, ... } ---------- */
function binanceSpotMap(info, tick) {
  const px = new Map();
  for (const t of (tick || [])) { const p = parseFloat(t.price); if (t.symbol && p > 0) px.set(t.symbol, p); }
  const map = new Map();
  for (const s of (info.symbols || [])) {
    if (s.status !== 'TRADING' || s.quoteAsset !== 'USDT') continue;
    const p = px.get(s.symbol);
    if (!(p > 0)) continue;
    const key = String(s.baseAsset).toUpperCase() + '-USDT';
    if (!map.has(key)) map.set(key, { price: p, symbol: s.symbol });
  }
  return map;
}

function bigoneSpotMap(j) {
  const map = new Map();
  for (const it of (j.data || [])) {
    const rawName = String(it.asset_pair_name || '');
    const key = rawName.toUpperCase();
    if (!key.endsWith('-USDT')) continue;
    const p = parseFloat(it.close);
    if (p > 0) {
      map.set(key, {
        price: p,
        rawName,
        volume: parseFloat(it.volume) || 0,
      });
    }
  }
  return map;
}

function binanceFuturesMap(info, tick) {
  const px = new Map();
  for (const t of (tick || [])) { const p = parseFloat(t.price); if (t.symbol && p > 0) px.set(t.symbol, p); }
  const map = new Map();
  for (const s of (info.symbols || [])) {
    // Crypto USDⓈ-M perpetuals only (drop SETTLING, TradFi stock perps, quarterlies)
    if (s.quoteAsset !== 'USDT' || s.status !== 'TRADING' || s.contractType !== 'PERPETUAL') continue;
    if (!String(s.symbol).endsWith('USDT')) continue;
    const p = px.get(s.symbol);
    if (!(p > 0)) continue;
    const key = String(s.symbol).slice(0, -4) + '-USDT';
    if (!map.has(key)) map.set(key, { price: p, symbol: s.symbol });
  }
  return map;
}

function bigoneFuturesMap(arr) {
  const list = Array.isArray(arr) ? arr : (arr.data || []);
  const map = new Map();
  for (const it of list) {
    const sym = String(it.symbol || '').toUpperCase();
    if (!sym.endsWith('USDT')) continue;          // USDT-M only (skip BTCUSD coin-M)
    const p = parseFloat(it.latestPrice);
    if (!(p > 0)) continue;
    map.set(sym.slice(0, -4) + '-USDT', {
      price: p,
      volume: parseFloat(it.volume24h) || 0,
    });
  }
  return map;
}

function bybitSpotMap(tickers, instruments) {
  const allowed = new Set();
  for (const s of (instruments || [])) {
    if (s.status === 'Trading' && s.quoteCoin === 'USDT') allowed.add(String(s.symbol).toUpperCase());
  }
  const map = new Map();
  for (const it of (((tickers && tickers.result) || {}).list || [])) {
    const sym = String(it.symbol || '').toUpperCase();
    if (!sym.endsWith('USDT')) continue;
    if (allowed.size && !allowed.has(sym)) continue;
    const p = parseFloat(it.lastPrice);
    if (!(p > 0)) continue;
    map.set(sym.slice(0, -4) + '-USDT', {
      price: p,
      symbol: sym,
      volume: parseFloat(it.turnover24h) || 0,
    });
  }
  return map;
}

function bybitFuturesMap(tickers, instruments) {
  const allowed = new Set();
  for (const s of (instruments || [])) {
    // LinearPerpetual only: drops dated LinearFutures such as BTCUSDT-01JAN27.
    if (s.status === 'Trading' && s.quoteCoin === 'USDT' && s.contractType === 'LinearPerpetual') {
      allowed.add(String(s.symbol).toUpperCase());
    }
  }
  const map = new Map();
  for (const it of (((tickers && tickers.result) || {}).list || [])) {
    const sym = String(it.symbol || '').toUpperCase();
    if (!sym.endsWith('USDT')) continue;
    if (allowed.size && !allowed.has(sym)) continue;
    const p = parseFloat(it.lastPrice);
    if (!(p > 0)) continue;
    map.set(sym.slice(0, -4) + '-USDT', {
      price: p,
      symbol: sym,
      volume: parseFloat(it.turnover24h) || 0,
    });
  }
  return map;
}

/* ---------- market activity: only pairs with a recent trade ---------- */
const ACTIVITY_WINDOW_MS = 5 * 60_000;
const ACTIVITY_TTL_MS = 60_000;
const ACTIVITY_CONCURRENCY = 16;

/* Activity results are cached per exchange selection (e.g. "bo,bn" vs
   "bo,bn,by") so switching the compared exchanges never mixes snapshots. */
const activityStates = new Map();
function activityStateFor(market, sig) {
  const key = market + '|' + sig;
  if (!activityStates.has(key)) {
    activityStates.set(key, { map: new Map(), available: false, checking: false, lastFullCheck: 0, unknown: 0, lastError: null });
  }
  return activityStates.get(key);
}

/* Exchange selection: 'bo' BigONE, 'bn' Binance, 'by' Bybit. At least two
   exchanges are required; anything invalid falls back to all three. */
const EXCHANGE_CODES = ['bo', 'bn', 'by'];
const EXCHANGE_ALIASES = { bo: 'bo', bn: 'bn', by: 'by', bigone: 'bo', binance: 'bn', bybit: 'by' };

function parseExchanges(raw) {
  if (!raw) return [...EXCHANGE_CODES];
  const wanted = new Set();
  for (const part of String(raw).toLowerCase().split(/[^a-z]+/)) {
    const code = EXCHANGE_ALIASES[part];
    if (code) wanted.add(code);
  }
  const sel = EXCHANGE_CODES.filter(c => wanted.has(c));
  return sel.length >= 2 ? sel : [...EXCHANGE_CODES];
}

function selectionSig(sel) { return sel.join(','); }

/* If the Bybit feed is down, drop it from the effective selection and flag
   bybitAvailable=false instead of emptying the page. */
function effectiveSelection(requested, bybitFeedAvailable) {
  const eff = requested.filter(c => c !== 'by' || bybitFeedAvailable);
  return eff.length ? eff : requested;
}

async function fetchJsonDirect(url, timeoutMs = 12_000) {
  const res = await fetch(url, {
    headers: { 'User-Agent': BROWSER_UA, Accept: 'application/json' },
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!res.ok) throw new Error(`${url} -> HTTP ${res.status}`);
  const text = await res.text();
  return JSON.parse(text);
}

async function binanceLastTradeMs(symbol, market) {
  const base = market === 'spot'
    ? 'https://api.binance.com/api/v3'
    : 'https://fapi.binance.com/fapi/v1';
  const j = await fetchJsonDirect(`${base}/aggTrades?symbol=${encodeURIComponent(symbol)}&limit=1`);
  const t = Array.isArray(j) && j.length ? Number(j[0].T) : NaN;
  return Number.isFinite(t) ? t : null;
}

async function bigoneSpotLastTradeMs(rawName) {
  const j = await fetchJsonDirect('https://api.big.one/api/v3/asset_pairs/' + encodeURIComponent(rawName) + '/trades');
  const arr = (j && j.data) || [];
  let max = null;
  for (const t of arr) {
    const ms = Date.parse(t.created_at || t.inserted_at || '');
    if (Number.isFinite(ms) && (max === null || ms > max)) max = ms;
  }
  return max;
}

async function bybitLastTradeMs(symbol, market) {
  const category = market === 'spot' ? 'spot' : 'linear';
  const j = await fetchJsonDirect(
    `https://api.bybit.com/v5/market/recent-trade?category=${category}&symbol=${encodeURIComponent(symbol)}&limit=1`
  );
  const list = (j && j.result && j.result.list) || [];
  let max = null;
  for (const t of list) {
    const ms = Number(t.time);
    if (Number.isFinite(ms) && (max === null || ms > max)) max = ms;
  }
  return max;
}

async function runPool(items, limit, worker) {
  let i = 0;
  const runners = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (true) {
      const idx = i++;
      if (idx >= items.length) return;
      await worker(items[idx], idx);
    }
  });
  await Promise.all(runners);
}

async function refreshActivity(market, sig, maps) {
  const pairs = [];
  const primary = maps.bo || maps.bn || maps.by;
  if (primary) {
    for (const pair of primary.keys()) {
      const b = maps.bn ? maps.bn.get(pair) : null;
      const g = maps.bo ? maps.bo.get(pair) : null;
      const y = maps.by ? maps.by.get(pair) : null;
      if ((!maps.bn || (b && b.price > 0)) && (!maps.bo || (g && g.price > 0)) && (!maps.by || (y && y.price > 0))) {
        pairs.push({ pair, b, g, y });
      }
    }
  }

  const now = Date.now();
  const cutoff = now - ACTIVITY_WINDOW_MS;
  const winMin = Math.round(ACTIVITY_WINDOW_MS / 60_000);
  const results = new Map();
  let unknown = 0;

  await runPool(pairs, ACTIVITY_CONCURRENCY, async ({ pair, b, g, y }) => {
    try {
      if (market === 'spot') {
        // A zero 24h volume already proves there was no trade; skip the calls.
        if (g && !(g.volume > 0)) {
          results.set(pair, {
            active: false, binanceLast: null, bigoneLast: null, bybitLast: null,
            bigoneVolume: g.volume, bybitVolume: y ? y.volume : 0, reason: 'BigONE 24h volume is zero', checkedAt: now,
          });
          return;
        }
        if (y && !(y.volume > 0)) {
          results.set(pair, {
            active: false, binanceLast: null, bigoneLast: null, bybitLast: null,
            bigoneVolume: g.volume, bybitVolume: y.volume, reason: 'Bybit 24h turnover is zero', checkedAt: now,
          });
          return;
        }
        const [bnLast, boLast, byLast] = await Promise.all([
          b ? binanceLastTradeMs(b.symbol, 'spot') : Promise.resolve(null),
          g ? bigoneSpotLastTradeMs(g.rawName) : Promise.resolve(null),
          y ? bybitLastTradeMs(y.symbol, 'spot') : Promise.resolve(null),
        ]);
        const active = (!b || (bnLast !== null && bnLast >= cutoff)) &&
          (!g || (boLast !== null && boLast >= cutoff)) &&
          (!y || (byLast !== null && byLast >= cutoff));
        let reason = null;
        if (!active) {
          const bad = [];
          if (b) {
            if (bnLast === null) bad.push('no Binance trade found');
            else if (bnLast < cutoff) bad.push('no Binance trade in the last ' + winMin + ' min');
          }
          if (g) {
            if (boLast === null) bad.push('no BigONE trade found');
            else if (boLast < cutoff) bad.push('no BigONE trade in the last ' + winMin + ' min');
          }
          if (y) {
            if (byLast === null) bad.push('no Bybit trade found');
            else if (byLast < cutoff) bad.push('no Bybit trade in the last ' + winMin + ' min');
          }
          reason = bad.join('; ') || 'no recent trade';
        }
        results.set(pair, {
          active, binanceLast: bnLast, bigoneLast: boLast, bybitLast: byLast,
          bigoneVolume: g ? g.volume : 0, bybitVolume: y ? y.volume : 0, reason, checkedAt: now,
        });
      } else {
        if (g && !(g.volume > 0)) {
          results.set(pair, {
            active: false, binanceLast: null, bigoneLast: null, bybitLast: null,
            bigoneVolume: g.volume, bybitVolume: y ? y.volume : 0, reason: 'BigONE 24h volume is zero', checkedAt: now,
          });
          return;
        }
        if (y && !(y.volume > 0)) {
          results.set(pair, {
            active: false, binanceLast: null, bigoneLast: null, bybitLast: null,
            bigoneVolume: g.volume, bybitVolume: y.volume, reason: 'Bybit 24h turnover is zero', checkedAt: now,
          });
          return;
        }
        const [bnLast, byLast] = await Promise.all([
          b ? binanceLastTradeMs(b.symbol, 'futures') : Promise.resolve(null),
          y ? bybitLastTradeMs(y.symbol, 'futures') : Promise.resolve(null),
        ]);
        const active = (!b || (bnLast !== null && bnLast >= cutoff)) && (!y || (byLast !== null && byLast >= cutoff));
        let reason = null;
        if (!active) {
          const bad = [];
          if (b) {
            if (bnLast === null) bad.push('no Binance trade found');
            else if (bnLast < cutoff) bad.push('no Binance trade in the last ' + winMin + ' min');
          }
          if (y) {
            if (byLast === null) bad.push('no Bybit trade found');
            else if (byLast < cutoff) bad.push('no Bybit trade in the last ' + winMin + ' min');
          }
          reason = bad.join('; ') || 'no recent trade';
        }
        results.set(pair, {
          active, binanceLast: bnLast, bigoneLast: null, bybitLast: byLast,
          bigoneVolume: g ? g.volume : 0, bybitVolume: y ? y.volume : 0,
          reason,
          checkedAt: now,
        });
      }
    } catch (e) {
      unknown++;
      const prev = activityStateFor(market, sig).map.get(pair);
      if (prev) {
        results.set(pair, { ...prev, unknown: true, reason: prev.reason || 'activity check failed; keeping previous status' });
      } else {
        // Fail open on a transient error: do not hide a pair we could not check.
        results.set(pair, {
          active: true, binanceLast: null, bigoneLast: null, bybitLast: null,
          bigoneVolume: g ? g.volume : 0, bybitVolume: y ? y.volume : 0, reason: 'activity check failed; pair kept for now', checkedAt: now, unknown: true,
        });
      }
    }
  });

  const st = activityStateFor(market, sig);
  st.map = results;
  st.available = true;
  st.unknown = unknown;
  st.lastFullCheck = Date.now();
  st.lastError = null;
}

function maybeRefreshActivity(market, sig, maps) {
  const st = activityStateFor(market, sig);
  if (st.promise) return st.promise;
  // Very large selections (e.g. Binance+Bybit futures, ~400 pairs) would hammer
  // the exchanges every minute; refresh those every 3 min instead.
  const ttl = st.map.size > 250 ? 180_000 : ACTIVITY_TTL_MS;
  if (st.available && Date.now() - st.lastFullCheck < ttl) return Promise.resolve();

  st.checking = true;
  st.promise = refreshActivity(market, sig, maps)
    .catch(e => {
      st.lastError = String(e && e.message ? e.message : e);
      console.warn(`[activity] ${market} refresh failed: ${st.lastError}`);
      // Retry sooner than the normal TTL after a hard failure.
      st.lastFullCheck = Date.now() - ACTIVITY_TTL_MS + 60_000;
    })
    .finally(() => { st.checking = false; st.promise = null; });
  return st.promise;
}

function combine(market, bmap, gmap, ymap, tokenMeta, requested) {
  const names = market === 'spot' ? tokenMeta.bigoneSpot : tokenMeta.bigoneFutures;
  const bybitFeedAvailable = !!ymap && ymap.size > 0;
  const eff = effectiveSelection(requested, bybitFeedAvailable);
  const sel = new Set(eff);
  const sig = selectionSig(eff);
  const maps = {
    bo: sel.has('bo') ? gmap : null,
    bn: sel.has('bn') ? bmap : null,
    by: sel.has('by') ? ymap : null,
  };
  // Binance<->BigONE name bridge is only needed when both are selected.
  const canVerifyBNBO = !(sel.has('bn') && sel.has('bo')) || (tokenMeta.binance.size > 0 && names.size > 0);
  // Bybit names come only from CoinGecko; if that feed is down we cannot bridge
  // the symbol, so we flag it instead of rejecting every pair.
  const canVerifyBybit = !sel.has('by') || (bybitFeedAvailable && tokenMeta.cg.size > 0);
  const canVerify = canVerifyBNBO;

  const shared = [];
  const tokenExcluded = [];
  const primary = maps.bo || maps.bn || maps.by;
  for (const pair of (primary ? primary.keys() : [])) {
    const bo = maps.bo ? maps.bo.get(pair) : null;
    const bn = maps.bn ? maps.bn.get(pair) : null;
    const by = maps.by ? maps.by.get(pair) : null;
    if ((maps.bo && !(bo && bo.price > 0)) || (maps.bn && !(bn && bn.price > 0)) || (maps.by && !(by && by.price > 0))) continue;

    if (!canVerify) {
      // Metadata outage: keep the app usable, but flag the check as unavailable.
      shared.push({ pair, bn, bo, by });
      continue;
    }

    const base = pair.slice(0, -5); // strip "-USDT"
    const bnName = sel.has('bn') ? tokenNameForBase(tokenMeta.binance, base) : '';
    const boName = sel.has('bo') ? tokenNameForBase(names, base) : '';
    if (sel.has('bn') && sel.has('bo')) {
      const check = verifyToken(base, bnName, boName, tokenMeta.cg);
      if (!check.ok) {
        tokenExcluded.push({
          pair,
          binanceName: bnName || null,
          bigoneName: boName || null,
          bybitName: null,
          reason: check.reason,
        });
        continue;
      }
    }
    if (sel.has('by') && canVerifyBybit) {
      const byCheck = verifyBybitToken(base, bnName, boName, tokenMeta.cg);
      if (!byCheck.ok) {
        tokenExcluded.push({
          pair,
          binanceName: bnName || null,
          bigoneName: boName || null,
          bybitName: null,
          reason: 'Bybit: ' + byCheck.reason,
        });
        continue;
      }
    }
    shared.push({ pair, bn, bo, by });
  }

  // Kick off / reuse the background trade-activity check for the token-verified set.
  const verified = {
    bo: sel.has('bo') ? new Map() : null,
    bn: sel.has('bn') ? new Map() : null,
    by: sel.has('by') ? new Map() : null,
  };
  for (const row of shared) {
    if (verified.bo) verified.bo.set(row.pair, row.bo);
    if (verified.bn) verified.bn.set(row.pair, row.bn);
    if (verified.by) verified.by.set(row.pair, row.by);
  }
  maybeRefreshActivity(market, sig, verified);

  const st = activityStateFor(market, sig);
  const activityExcluded = [];
  const active = [];
  let unknownPairs = 0;

  for (const row of shared) {
    const act = st.map.get(row.pair);
    if (!act) {
      // First load: activity status not known yet. Do not blank the table.
      unknownPairs++;
      active.push(row);
      continue;
    }
    if (act.unknown) unknownPairs++;
    if (act.active) {
      active.push(row);
    } else {
      activityExcluded.push({
        pair: row.pair,
        binanceLast: act.binanceLast ? new Date(act.binanceLast).toISOString() : null,
        bigoneLast: act.bigoneLast ? new Date(act.bigoneLast).toISOString() : null,
        bybitLast: act.bybitLast ? new Date(act.bybitLast).toISOString() : null,
        reason: act.reason,
      });
    }
  }

  active.sort((a, b) => a.pair.localeCompare(b.pair));
  const tokenCheck = canVerify
    ? {
        available: true,
        bybitAvailable: canVerifyBybit,
        exchanges: eff,
        checked: shared.length + tokenExcluded.length,
        verified: shared.length,
        rejected: tokenExcluded.length,
        excluded: tokenExcluded,
      }
    : {
        available: false,
        bybitAvailable: canVerifyBybit,
        exchanges: eff,
        reason: 'Token identity metadata unavailable from Binance or BigONE',
      };

  let activityNote = null;
  if (market === 'futures') {
    const parts = [];
    if (sel.has('bn')) parts.push('Binance last trade ≤' + Math.round(ACTIVITY_WINDOW_MS / 60_000) + ' min');
    if (sel.has('by')) parts.push('Bybit last trade ≤' + Math.round(ACTIVITY_WINDOW_MS / 60_000) + ' min');
    if (sel.has('bo')) parts.push('BigONE 24h volume > 0 (its futures trade history is not public)');
    activityNote = parts.length ? parts.join('; ') + '.' : null;
  }

  const activityCheck = {
    available: st.available,
    checking: st.checking,
    exchanges: eff,
    windowMinutes: Math.round(ACTIVITY_WINDOW_MS / 60_000),
    checked: st.map.size,
    active: active.length,
    inactive: activityExcluded.length,
    unknown: unknownPairs,
    lastCheck: st.lastFullCheck ? new Date(st.lastFullCheck).toISOString() : null,
    note: activityNote,
    excluded: activityExcluded,
  };

  return {
    market,
    generatedAt: new Date().toISOString(),
    binancePairs: bmap.size,
    bigonePairs: gmap.size,
    bybitPairs: bybitFeedAvailable ? ymap.size : 0,
    bybitAvailable: bybitFeedAvailable,
    exchanges: eff,
    requestedExchanges: requested,
    sharedCount: active.length,
    tokenCheck,
    activityCheck,
    shared: active.map(row => ({
      pair: row.pair,
      bn: row.bn ? row.bn.price : null,
      bo: row.bo ? row.bo.price : null,
      by: row.by ? row.by.price : null,
    })),
  };
}

/* ---------- combined (pre-matched) results, cached 5s per selection ---------- */
const combinedCache = new Map();

async function getCombined(market, requested) {
  requested = parseExchanges((requested || []).join(','));
  const cacheKey = market + '|' + selectionSig(requested);
  const c = combinedCache.get(cacheKey);
  const now = Date.now();
  if (c && c.d && now - c.t < 5_000) return c.d;

  let bmap, gmap, ymap = null, meta, result;
  if (market === 'spot') {
    const [info, price, big, m, byTick, byInstr] = await Promise.all([
      getJsonCached('binanceSpotInfo'),
      getJsonCached('binanceSpotPrice'),
      getJsonCached('bigoneSpot'),
      getTokenMeta(),
      getJsonCached('bybitSpotTicker').catch(e => { console.warn('[bybit] spot tickers unavailable: ' + e.message); return null; }),
      getBybitInstruments('spot').catch(e => { console.warn('[bybit] spot instruments unavailable: ' + e.message); return null; }),
    ]);
    bmap = binanceSpotMap(info, price);
    gmap = bigoneSpotMap(big);
    meta = m;
    if (byTick && byInstr) {
      ymap = bybitSpotMap(byTick, byInstr);
      if (!ymap.size) { console.warn('[bybit] spot map empty; treating Bybit as unavailable'); ymap = null; }
    }
  } else {
    const [info, price, big, m, byTick, byInstr] = await Promise.all([
      getJsonCached('binanceFutInfo'),
      getJsonCached('binanceFutPrice'),
      getJsonCached('bigoneFut'),
      getTokenMeta(),
      getJsonCached('bybitFutTicker').catch(e => { console.warn('[bybit] futures tickers unavailable: ' + e.message); return null; }),
      getBybitInstruments('linear').catch(e => { console.warn('[bybit] linear instruments unavailable: ' + e.message); return null; }),
    ]);
    bmap = binanceFuturesMap(info, price);
    gmap = bigoneFuturesMap(big);
    meta = m;
    if (byTick && byInstr) {
      ymap = bybitFuturesMap(byTick, byInstr);
      if (!ymap.size) { console.warn('[bybit] futures map empty; treating Bybit as unavailable'); ymap = null; }
    }
  }

  // On a cold start, wait briefly for the first activity snapshot so the first
  // page load already hides idle pairs. Large selections (Binance+Bybit
  // futures has ~400 pairs) get a longer cap.
  const eff = effectiveSelection(requested, !!ymap);
  const effSig = selectionSig(eff);
  const effMaps = {
    bo: eff.includes('bo') ? gmap : null,
    bn: eff.includes('bn') ? bmap : null,
    by: eff.includes('by') ? ymap : null,
  };
  if (!activityStateFor(market, effSig).available) {
    const primarySize = Math.max(0, ...Object.values(effMaps).filter(Boolean).map(m => m.size));
    const coldWaitMs = Math.min(35_000, Math.max(15_000, primarySize * 80));
    await Promise.race([
      maybeRefreshActivity(market, effSig, effMaps),
      new Promise(resolve => setTimeout(resolve, coldWaitMs)),
    ]);
  }

  result = combine(market, bmap, gmap, ymap, meta, requested);
  combinedCache.set(cacheKey, { t: now, d: result });
  return result;
}

/* ---------- http ---------- */
function sendJson(res, code, obj) {
  res.writeHead(code, {
    'Content-Type': 'application/json; charset=utf-8',
    'Access-Control-Allow-Origin': '*',
    'Cache-Control': 'no-store',
  });
  res.end(JSON.stringify(obj));
}

const COMBINED = { '/api/combined/spot': 'spot', '/api/combined/futures': 'futures' };

const server = http.createServer(async (req, res) => {
  const u = new URL(req.url, 'http://localhost');

  if (COMBINED[u.pathname]) {
    try {
      sendJson(res, 200, await getCombined(COMBINED[u.pathname], parseExchanges(u.searchParams.get('ex'))));
    } catch (e) {
      sendJson(res, 502, { error: String(e && e.message ? e.message : e) });
    }
    return;
  }

  if (u.pathname === '/api/health') {
    sendJson(res, 200, { ok: true, time: new Date().toISOString() });
    return;
  }

  // static
  const rel = u.pathname === '/' ? 'index.html' : u.pathname.replace(/^\/+/, '');
  const file = path.join(ROOT, rel);
  if (!file.startsWith(ROOT)) {
    res.writeHead(403, { 'Content-Type': 'text/plain' });
    return res.end('forbidden');
  }
  fs.readFile(file, (err, data) => {
    if (err) {
      res.writeHead(404, { 'Content-Type': 'text/plain' });
      return res.end('not found');
    }
    const ext = path.extname(file).toLowerCase();
    const types = {
      '.html': 'text/html; charset=utf-8',
      '.js': 'text/javascript; charset=utf-8',
      '.css': 'text/css; charset=utf-8',
      '.json': 'application/json; charset=utf-8',
    };
    res.writeHead(200, { 'Content-Type': types[ext] || 'text/plain; charset=utf-8' });
    res.end(data);
  });
});

server.listen(PORT, () => {
  console.log(`Serving http://localhost:${PORT}/  (Ctrl+C to stop)`);
  console.log('Combined JSON:', Object.keys(COMBINED).join(', '));

  // Warm upstream caches and the first activity snapshot in the background so
  // the first page load is already filtered instead of showing idle pairs.
  Promise.allSettled([getCombined('spot'), getCombined('futures')]).then(([s, f]) => {
    for (const [name, r] of [['spot', s], ['futures', f]]) {
      if (r.status === 'fulfilled') {
        console.log(`[prewarm] ${name}: ${r.value.sharedCount} active shared pairs (${r.value.activityCheck.inactive} idle hidden)`);
      } else {
        console.warn(`[prewarm] ${name} failed: ${r.reason && r.reason.message ? r.reason.message : r.reason}`);
      }
    }
  });
});
