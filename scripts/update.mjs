// 每天运行一次：抓榜单 → 和之前对比 → 找出冒头的应用 → 写成网页要读的数据
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DATA = path.join(ROOT, 'data');
const HISTORY = path.join(DATA, 'history');
const DAYS = path.join(DATA, 'days');
const BASE = process.env.ITUNES_BASE || 'https://itunes.apple.com';
const PAUSE = Number(process.env.PAUSE_MS || 1500);        // 两次榜单请求之间的间隔
const LOOKUP_PAUSE = Number(process.env.LOOKUP_PAUSE_MS || 3500); // 查应用详情要更慢，苹果限制约每分钟 20 次
const DAY_MS = 86400000;

const cfg = JSON.parse(await fs.readFile(path.join(ROOT, 'config.json'), 'utf8'));
const R = cfg.rules;
const sleep = ms => new Promise(r => setTimeout(r, ms));
const today = process.env.TODAY || new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai' }).format(new Date());
const dayNo = d => Math.round(Date.parse(d + 'T00:00:00Z') / DAY_MS);
const list = x => (x == null ? [] : Array.isArray(x) ? x : [x]);

async function getJSON(url, tries = 3) {
  for (let i = 1; ; i++) {
    try {
      const res = await fetch(url, {
        headers: { 'User-Agent': 'maotou-chart-monitor (personal use, once a day)' },
        signal: AbortSignal.timeout(20000),
      });
      if (!res.ok) throw new Error('HTTP ' + res.status);
      return await res.json();
    } catch (e) {
      if (i >= tries) throw e;
      await sleep(PAUSE * 4 * i);
    }
  }
}

// ---------- 1. 抓今天的榜单 ----------
const TYPES = { free: 'topfreeapplications', paid: 'toppaidapplications', gross: 'topgrossingapplications' };
const TYPE_NAME = { free: '免费榜', paid: '付费榜', gross: '畅销榜' };
const MIN = { free: 50, paid: 20, gross: 10 }; // 少于这个数，当作没抓到
const charts = {};   // "us-6007-free" -> [应用 id，按名次排]
const grossing = {}; // 畅销榜只用来打“已经在赚钱”的标记，不参与对比
const apps = new Map();
const missing = [];

function readEntry(e, cc) {
  const id = e.id?.attributes?.['im:id'];
  if (!id) return null;
  if (!apps.has(id)) {
    const link = list(e.link).find(l => l.attributes?.type === 'text/html')?.attributes?.href || e.id.label || '';
    apps.set(id, {
      id, cc,
      name: e['im:name']?.label || '',
      dev: e['im:artist']?.label || '',
      icon: list(e['im:image']).at(-1)?.label || '',
      price: Number(e['im:price']?.attributes?.amount) > 0 ? e['im:price'].label : '',
      url: link.split('?')[0],
      released: (e['im:releaseDate']?.label || '').slice(0, 10),
      desc: e.summary?.label || '',
    });
  }
  return id;
}

for (const cc of Object.keys(cfg.regions)) {
  for (const g of Object.keys(cfg.genres)) {
    for (const [type, feed] of Object.entries(TYPES)) {
      const key = `${cc}-${g}-${type}`;
      try {
        const j = await getJSON(`${BASE}/${cc}/rss/${feed}/limit=200/genre=${g}/json`);
        const ids = [...new Set(list(j.feed?.entry).map(e => readEntry(e, cc)).filter(Boolean))];
        if (ids.length < MIN[type]) throw new Error(`只有 ${ids.length} 条`);
        (type === 'gross' ? grossing : charts)[key] = ids;
      } catch (e) {
        missing.push(key);
        console.log(`没抓到 ${cfg.regions[cc]}${cfg.genres[g]}${TYPE_NAME[type]}：${e.message}`);
        if (missing.length >= 6 && !Object.keys(charts).length) {
          console.error('一开始就连续 6 个榜单都抓不到，先停下。多半是苹果的接口没让 GitHub 访问，或者接口已经停用。');
          process.exit(1);
        }
      }
      await sleep(PAUSE);
    }
  }
}
const total = Object.keys(cfg.regions).length * Object.keys(cfg.genres).length * 3;
const okCount = total - missing.length;
const freeOk = Object.keys(charts).filter(k => k.endsWith('-free')).length;
console.log(`抓到 ${okCount} / ${total} 个榜单，共 ${apps.size} 个应用`);
if (freeOk < total / 9) {
  console.error('抓到的榜单太少，今天的数据不保存。可能是苹果的接口临时出错、限制了访问，或者已经停用。');
  process.exit(1);
}
// 每个应用在畅销榜上的最好名次
const earning = new Map();
for (const [key, ids] of Object.entries(grossing)) {
  const [cc, g] = key.split('-');
  ids.slice(0, R.earningRank).forEach((id, i) => {
    if (!earning.has(id) || earning.get(id).rank > i + 1) earning.set(id, { cc, g, rank: i + 1 });
  });
}

// ---------- 2. 读以前的榜单 ----------
await fs.mkdir(HISTORY, { recursive: true });
await fs.mkdir(DAYS, { recursive: true });
const isDay = f => /^\d{4}-\d{2}-\d{2}\.json$/.test(f);
const pastDates = (await fs.readdir(HISTORY)).filter(isDay).map(f => f.slice(0, 10)).filter(d => d < today).sort().reverse();
const past = []; // 从近到远
for (const d of pastDates.slice(0, 30)) {
  past.push(JSON.parse(await fs.readFile(path.join(HISTORY, d + '.json'), 'utf8')));
}
const rankIn = (snap, key, id) => {
  const i = snap?.charts[key]?.indexOf(id) ?? -1;
  return i < 0 ? null : i + 1;
};
// 每个榜单各找各的对比日：某天漏抓时，自动用再前一天的（最多往前 7 天）
const baseOf = {}, spreadBaseOf = {};
for (const key of Object.keys(charts)) {
  const usable = past.filter(s => s.charts[key] && dayNo(today) - dayNo(s.date) <= 7);
  baseOf[key] = usable[0] || null;
  spreadBaseOf[key] = usable.find(s => dayNo(today) - dayNo(s.date) >= R.spreadDays) || usable.at(-1) || null;
}
const dateCount = {};
for (const s of Object.values(baseOf)) if (s) dateCount[s.date] = (dateCount[s.date] || 0) + 1;
const baseline = Object.entries(dateCount).sort((a, b) => b[1] - a[1])[0]?.[0] || null;

// ---------- 3. 找信号 ----------
const bigRe = new RegExp('(^|[^a-z])(' + cfg.bigDevelopers.map(s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|') + ')([^a-z]|$)', 'i');
const excludeRe = cfg.excludeKeywords.length ? new RegExp(`(^|[^a-z])(${cfg.excludeKeywords.join('|')})([^a-z]|$)`, 'i') : null;
const ageOf = a => (a.released ? dayNo(today) - dayNo(a.released) : null);

const found = new Map(); // "应用 id-榜单类型" -> 信号
for (const [key, ids] of Object.entries(charts)) {
  const [cc, g, type] = key.split('-');
  const { topRank, climb } = R[type];
  const base = baseOf[key], sBase = spreadBaseOf[key];
  ids.forEach((id, i) => {
    const rank = i + 1;
    if (rank > topRank * 2) return;
    const a = apps.get(id);
    if (excludeRe?.test(a.name)) return;
    const f = found.get(`${id}-${type}`) || { id, type, hits: [], places: [], spread: new Set() };
    f.places.push({ cc, g, rank });
    if (base) {
      const prev = rankIn(base, key, id);
      const seenBefore = past.some(s => rankIn(s, key, id));
      if (prev == null && rank <= topRank) {
        // 前几天刚在榜、只是昨天掉出去的，不算冒头
        const recently = past.some(s => dayNo(today) - dayNo(s.date) <= 4 && rankIn(s, key, id));
        if (!recently) f.hits.push({ cc, g, rank, prev: null, type: seenBefore ? 'back' : 'new' });
      } else if (prev != null && prev - rank >= climb) {
        f.hits.push({ cc, g, rank, prev, type: 'up' });
      }
    }
    if (sBase && rank <= topRank) {
      const p = rankIn(sBase, key, id);
      if (p == null || p - rank >= climb) f.spread.add(cc);
    }
    found.set(`${id}-${type}`, f);
  });
}

const hitScore = (h, top) => (h.type === 'up' ? 2 + Math.min(h.prev - h.rank, 150) / 50 : h.type === 'new' ? 3.5 : 2)
  + Math.max(0, top - h.rank) / top * 2.5;

const movers = [], fresh = [];
for (const f of found.values()) {
  const { id, type } = f, top = R[type].topRank;
  const a = apps.get(id);
  const age = ageOf(a);
  const isNew = age != null && age <= R.newAppDays;
  // 付费榜门槛低：只在一个小地区有动静的，不算冒头
  if (type === 'paid' && new Set(f.hits.map(h => h.cc)).size < 2 && !f.hits.some(h => cfg.paidMainRegions.includes(h.cc))) f.hits = [];
  f.hits.sort((x, y) => hitScore(y, top) - hitScore(x, top));
  f.places.sort((x, y) => x.rank - y.rank);
  const spread = f.spread.size >= R.spreadRegions ? [...f.spread] : [];
  const item = {
    id, type, name: a.name, dev: a.dev, price: type === 'paid' ? a.price : '', earning: earning.get(id) || null, icon: a.icon, url: a.url, desc: a.desc, cc: a.cc,
    released: a.released, age, isNew, big: bigRe.test(a.dev),
    genre: (f.hits[0] || f.places[0]).g,
    hits: f.hits, spread, places: f.places,
  };
  if (f.hits.length || spread.length) {
    item.score = f.hits.reduce((s, h) => s + hitScore(h, top), 0) + spread.length * 2 + (isNew ? (age <= 30 ? 6 : 4) : 0) + (item.earning ? 3 : 0) - (item.big ? 100 : 0);
    movers.push(item);
  } else if (isNew && !item.big) {
    item.score = f.places.reduce((s, p) => s + (top * 2 + 1 - p.rank) / top, 0) + (age <= 30 ? 2 : 0) + (item.earning ? 2 : 0);
    fresh.push(item);
  }
}
const byScore = (a, b) => b.score - a.score;
// 每种榜、每个领域都留位置，免得游戏把另外两类挤掉
const pick = (arr, per) => ['free', 'paid'].flatMap(t => Object.keys(cfg.genres)
  .flatMap(g => arr.filter(x => x.type === t && x.genre === g).sort(byScore).slice(0, per[t]))).sort(byScore);
const keepMovers = pick(movers, { free: 40, paid: 25 });
const keepFresh = pick(fresh, { free: 25, paid: 15 });
const all = [...keepMovers, ...keepFresh];

// ---------- 4. 补充应用信息：中文介绍、国区有没有、评分数、开发者有几个应用 ----------
const chunk = (arr, n) => Array.from({ length: Math.ceil(arr.length / n) }, (_, i) => arr.slice(i * n, i * n + n));
async function lookup(ids, cc, extra = '') {
  const out = [];
  let okAll = true;
  for (const part of chunk(ids, extra ? 10 : 50)) {
    try {
      out.push(...((await getJSON(`${BASE}/lookup?id=${part.join(',')}&country=${cc}${extra}`)).results || []));
    } catch (e) {
      okAll = false;
      console.log(`应用详情没查到（${cc}）：${e.message}`);
    }
    await sleep(LOOKUP_PAUSE);
  }
  return { out, okAll };
}
const ids = [...new Set(all.map(x => x.id))];
const cn = await lookup(ids, 'cn');
const us = await lookup(ids, 'us');
const cnMap = new Map(cn.out.map(x => [String(x.trackId), x]));
const usMap = new Map(us.out.map(x => [String(x.trackId), x]));
const ownMap = new Map();
const rest = {};
for (const x of all) if (!cnMap.has(x.id) && !usMap.has(x.id)) (rest[x.cc] ||= []).push(x.id);
for (const [cc, part] of Object.entries(rest)) {
  for (const x of (await lookup(part, cc)).out) ownMap.set(String(x.trackId), x);
}
const artistOf = x => (cnMap.get(x.id) || usMap.get(x.id) || ownMap.get(x.id))?.artistId;
const devApps = new Map();
const byStore = {}; // 用应用所在的商店去数开发者的应用，免得少数
for (const x of all) {
  const artist = artistOf(x);
  if (artist && !x.big) (byStore[usMap.has(x.id) ? 'us' : x.cc] ||= new Set()).add(artist);
}
for (const [cc, set] of Object.entries(byStore)) {
  const { out } = await lookup([...set], cc, '&entity=software&limit=50');
  const count = new Map();
  for (const s of out) if (s.wrapperType === 'software') count.set(s.artistId, (count.get(s.artistId) || 0) + 1);
  for (const [k, v] of count) devApps.set(k, Math.max(v, devApps.get(k) || 0));
}

const tidy = s => (s || '').replace(/\s+/g, ' ').trim().slice(0, 400);
for (const x of all) {
  const c = cnMap.get(x.id), u = usMap.get(x.id), o = ownMap.get(x.id);
  x.desc = tidy(c?.description || u?.description || o?.description || x.desc);
  if (c) {
    x.name = c.trackName || x.name;
    if (c.trackViewUrl) x.url = c.trackViewUrl.split('?')[0]; // 国区有的，直接给国区链接
  }
  if (x.type === 'paid') {
    const p = [[c, '中国大陆'], [u, '美国'], [o, cfg.regions[x.cc]]].find(([v]) => v?.price > 0 && v.formattedPrice);
    x.price = p ? `${p[0].formattedPrice}（${p[1]}）` : x.price ? `${x.price}（${cfg.regions[x.cc]}）` : '';
  }
  x.inCN = c || x.places.some(p => p.cc === 'cn') ? true : cn.okAll ? false : null;
  const best = [[u, '美国'], [c, '中国大陆'], [o, cfg.regions[x.cc]]].filter(([v]) => v?.userRatingCount != null)
    .sort((a, b) => b[0].userRatingCount - a[0].userRatingCount)[0];
  x.ratings = best ? { region: best[1], count: best[0].userRatingCount, avg: Math.round((best[0].averageUserRating || 0) * 10) / 10 } : null;
  x.devApps = devApps.get(artistOf(x)) ?? null;
  x.small = !x.big && x.devApps != null && x.devApps <= R.smallTeamMaxApps && (x.ratings?.count ?? 0) < R.smallTeamMaxRatings;
  if (x.small && x.score > 0) x.score += 3;
  // 主要地区最近 14 天的名次走势
  const lead = x.hits[0] || x.places.find(p => x.spread.includes(p.cc)) || x.places[0];
  const key = `${lead.cc}-${lead.g}-${x.type}`;
  x.trend = { cc: lead.cc, g: lead.g, ranks: [...past.filter(s => s.charts[key] && dayNo(today) - dayNo(s.date) <= 13)
    .map(s => [s.date, rankIn(s, key, x.id)]).reverse(), [today, charts[key].indexOf(x.id) + 1]] };
  x.places = x.places.slice(0, 12);
  x.score = Math.round(x.score * 10) / 10;
  delete x.cc;
}

// ---------- 5. 保存 ----------
const day = {
  date: today, baseline, regions: cfg.regions, genres: cfg.genres, rules: R,
  coverage: { ok: okCount, total, missing },
  movers: keepMovers.sort(byScore), fresh: keepFresh.sort(byScore),
};
await fs.writeFile(path.join(HISTORY, today + '.json'), JSON.stringify({ date: today, charts }));
await fs.writeFile(path.join(DAYS, today + '.json'), JSON.stringify(day));

const cutoff = dayNo(today) - cfg.keepDays;
for (const dir of [HISTORY, DAYS]) {
  for (const f of (await fs.readdir(dir)).filter(isDay)) {
    if (dayNo(f.slice(0, 10)) < cutoff) await fs.unlink(path.join(dir, f));
  }
}
const dates = (await fs.readdir(DAYS)).filter(isDay).map(f => f.slice(0, 10)).sort().reverse();
await fs.writeFile(path.join(DATA, 'index.json'), JSON.stringify(dates));

// ---------- 6. 给“盯住它”用的名次记录 ----------
// 凡是在网页上出现过的应用，都记下最近 30 天在每个榜的名次：0 是不在榜，-1 是那天没抓到这个榜
const TRACK = path.join(DAYS, 'track.json'); // 放在 days 里，部署时会一起发布
const want = new Set();
try { for (const id of Object.keys(JSON.parse(await fs.readFile(TRACK, 'utf8')).ranks)) want.add(id); } catch { /* 第一次还没有 */ }
for (const d of dates) {
  const x = JSON.parse(await fs.readFile(path.join(DAYS, d + '.json'), 'utf8'));
  for (const a of [...x.movers, ...x.fresh]) want.add(a.id);
}
const trackDates = (await fs.readdir(HISTORY)).filter(isDay).map(f => f.slice(0, 10)).filter(d => d <= today).sort().slice(-30);
const snaps = [];
for (const d of trackDates) snaps.push(JSON.parse(await fs.readFile(path.join(HISTORY, d + '.json'), 'utf8')));
const ranks = {};
snaps.forEach((s, i) => {
  for (const [key, list_] of Object.entries(s.charts)) {
    list_.forEach((id, r) => {
      if (want.has(id)) ((ranks[id] ||= {})[key] ||= Array(snaps.length).fill(0))[i] = r + 1;
    });
  }
});
for (const byChart of Object.values(ranks)) {
  for (const [key, arr] of Object.entries(byChart)) snaps.forEach((s, i) => { if (!s.charts[key]) arr[i] = -1; });
}
await fs.writeFile(TRACK, JSON.stringify({ dates: trackDates, ranks }));
const n = (arr, t) => arr.filter(x => x.type === t).length;
console.log(`完成：冒头 免费 ${n(keepMovers, 'free')} 付费 ${n(keepMovers, 'paid')}，榜上新应用 免费 ${n(keepFresh, 'free')} 付费 ${n(keepFresh, 'paid')}，对比日期 ${baseline || '无（第一天）'}`);
