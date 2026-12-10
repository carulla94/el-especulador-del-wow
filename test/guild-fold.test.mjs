/** One market per faction. WoW Forever no longer tells the addon its realm, so one auction house reached the panel under
 * several names (CAMWOWEU4Realm4PvP, CAMWOWEU4Realm6PvP, the fallback «Forever»). Each faction now gets one canonical
 * market (GuildStore.settle), uploads under any other name of the faction are stored under it (foldUpload), what was
 * stored under the other names before moves into it in bounded runs (GuildStore.foldRun), and every read resolves a name
 * to it. The oracle: the same uploads, sent under mixed names to the previous code (541f9d1, kept as
 * test/fixtures/fold/guild-541f9d1.mjs) and then to this one, read the same through every read route as when they are
 * sent under the canonical name to this code from the start.
 * New symbols of src/guild.mjs are only used inside the tests (G.*), so on the previous code each test fails on its own. */
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import crypto from "node:crypto";
import {DatabaseSync} from "node:sqlite";
import * as G from "../src/guild.mjs";
import * as Old from "./fixtures/fold/guild-541f9d1.mjs";
import {DAY0} from "../src/especular.mjs";

const DAY = 86400;
const T0 = 2530;                                   // 2026-12-05, after the launch guard
const at = (d, hour = 12, minute = 0) => DAY0 + d * DAY + hour * 3600 + minute * 60;
const R4 = "CAMWOWEU4Realm4PvP-Alliance", R6 = "CAMWOWEU4Realm6PvP-Alliance", FV = "Forever-Alliance", TYPO = "CAMWOWEU4Realm04PvP-Alliance";
const HF = "Forever-Horde", HO = "Otro reino-Horde", H4 = "CAMWOWEU4Realm4PvP-Horde";
const copy = value => JSON.parse(JSON.stringify(value));
const iso = seconds => new Date(seconds * 1000).toISOString();
const DATA = ["guild_obs_day", "guild_obs_point", "guild_deposits", "guild_day_agg", "guild_items", "guild_item_vendor", "guild_member_markets",
  "guild_observer_markets", "guild_observers"];
const MARKET_TABLES = ["guild_obs_day", "guild_obs_point", "guild_deposits", "guild_day_agg", "guild_items", "guild_item_vendor", "guild_member_markets",
  "guild_observer_markets", "guild_summary_cache", "guild_timing_cache"];

/** Cloudflare's SqlStorage on node:sqlite (as in guild.test.mjs): rowsWritten counts table rows only, or with billed
 * each row with its index entries, as Cloudflare bills it (the primary key's and every other index of the table). */
const INDEXED = {guild_obs_day: 3, guild_obs_point: 3, guild_day_agg: 3, guild_item_vendor: 3, guild_uploads: 3, guild_observers: 3, guild_keys: 2,
  guild_members: 2};
function sqliteContext({billed = false} = {}) {
  const db = new DatabaseSync(":memory:"), queries = [];
  const sql = {exec(query, ...bindings) {
    queries.push(query);
    const statement = db.prepare(query), write = /^\s*(?:INSERT|UPDATE|DELETE|REPLACE)\b/i.test(query);
    let rows = [], rowsWritten = 0;
    if (statement.columns().length) { rows = statement.all(...bindings); if (write) rowsWritten = rows.length; }
    else { const result = statement.run(...bindings); if (write) rowsWritten = Number(result.changes); }
    if (billed) rowsWritten *= INDEXED[(query.match(/^\s*(?:INSERT(?:\s+OR\s+\w+)?\s+INTO|UPDATE|DELETE\s+FROM|REPLACE\s+INTO)\s+(\w+)/i) ?? [])[1]] ?? 2;
    return {rowsWritten, toArray: () => rows, [Symbol.iterator]: () => rows[Symbol.iterator]()};
  }};
  return {db, queries, ctx: {storage: {sql, transactionSync(callback) {
    db.exec("BEGIN IMMEDIATE");
    try { const result = callback(); db.exec("COMMIT"); return result; } catch (error) { db.exec("ROLLBACK"); throw error; }
  }}}};
}
function dump(db, {only = null, skip = ["guild_rate_limits", "guild_write_budget"]} = {}) {
  const names = db.prepare("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name").all().map(r => r.name)
    .filter(name => (only ? only.includes(name) : true) && !skip.includes(name));
  return Object.fromEntries(names.map(name => {
    const columns = db.prepare(`PRAGMA table_info("${name}")`).all().map((_, i) => i + 1).join(",");
    return [name, db.prepare(`SELECT * FROM "${name}" ORDER BY ${columns}`).all().map(r => ({...r}))];
  }));
}
const tokenHash = id => crypto.createHash("sha256").update("fold-test-key-" + id).digest("hex");
/** Members 1..n with one key each, written as the admin routes write them. */
function seed(db, n) {
  for (let id = 1; id <= n; id++) {
    db.prepare("INSERT INTO guild_members(id,label,label_key,role,created_at,created_by) VALUES (?,?,?,'member',0,'owner')").run(id, `Cuenta ${id}`, `cuenta ${id}`);
    db.prepare("INSERT INTO guild_keys(id,member_id,token_hash,created_at) VALUES (?,?,?,0)").run(id, id, tokenHash(id));
  }
}
/** A GuildMarket (of this code or of 541f9d1) on a database, driven with internal requests like the worker sends. */
function room(base = sqliteContext(), {Market = G.GuildMarket, env = {}} = {}) {
  const market = new Market(base.ctx, env);
  let clock = at(T0) * 1000;
  market.now = () => clock;
  const send = (path, init) => market.fetch(new Request("https://guild.internal" + path, init));
  return {...base, market, env,
    at(seconds) { clock = seconds * 1000; return this; },
    get nowSec() { return Math.floor(clock / 1000); },
    async post(path, member, body) {
      const response = await send(path, {method: "POST", headers: {"Content-Type": "application/json", "X-Member-Hash": tokenHash(member)},
        body: typeof body === "string" ? body : JSON.stringify(body)});
      return {status: response.status, body: await response.json()};
    },
    sync(member, body) { return this.post("/api/guild/sync", member, body); },
    async get(path, actor = {kind: "owner"}) {
      const response = await send(path, {headers: {"X-Guild-Actor": JSON.stringify(actor)}});
      const bytes = new Uint8Array(await response.arrayBuffer());
      const text = new TextDecoder("utf-8", {ignoreBOM: true}).decode(bytes);
      return {status: response.status, cache: response.headers.get("X-Guild-Cache"), disposition: response.headers.get("Content-Disposition"),
        body: response.headers.get("Content-Type")?.includes("json") ? JSON.parse(text) : text};
    },
    me() { return this.get("/api/guild/me"); },
    async folded() {
      // Requests until no fold is pending (each one moves a bounded run); returns how many it took.
      for (let n = 1; n <= 50; n++) if (((await this.me()).body.folds ?? []).every(f => f.finishedAt !== null)) return n;
      throw new Error("the fold did not finish");
    }
  };
}

// ---- The uploads. Item names, categories and vendor prices as the addon sends them; codes are made up.
const META = {2772: {name: "Mineral de hierro", cat: "metal", vendor: 500}, 2589: {name: "Paño de lino", cat: "tela", vendor: 13},
  13463: {name: "Sueñoflor", cat: "hierba", vendor: 0}, 13928: {name: "Pargo rojo", cat: "comida", vendor: 4}, 774: {name: "Malaquita", cat: "gema", vendor: 7},
  300001: {name: "Extra uno", cat: "otro", vendor: 3}, 300002: {name: "Extra dos", cat: "otro", vendor: 3}};
const meta = id => META[id] ?? {name: "Objeto " + id, cat: "otro", vendor: 1};
/** Days from..to of one series: lo grows by one a day. */
const days = (lo, from, to, {spread = 40, qty = 300, scans = 2, src = "o"} = {}) =>
  Array.from({length: to - from + 1}, (_, i) => [from + i, lo + i, lo + i + spread, lo + i + spread / 2, qty + i, scans, src]);
const points = (lo, d, hours, {qty = 50, qty5 = 10} = {}) => hours.map((h, i) => [at(d, h), lo + i, qty + i, qty5]);
/** One market of a schema-2 body: self {obs, aliases, items} and mates [{obs, items}], items [{id, days, points, sold}];
 * as: per item, what this uploader's addon says of it ({name, vendor}). */
function market(name, {cut = null, ids, deposits = [], self = null, mates = [], as = {}}) {
  const series = o => o.items.map(s => ({days: [], points: [], ...s}));
  return {market: name, cut, items: ids.map(id => ({id, ...meta(id), ...as[id]})), deposits,
    observers: [...(self ? [{...self, self: true, items: series(self)}] : []), ...mates.map(m => ({...m, self: false, items: series(m)}))]};
}
const relay = (...markets) => ({schema: 2, addon: "0.6.0", markets});
const legacy = (name, {cut = null, items, deposits = []}) =>
  ({schema: 1, addon: "0.3.0", markets: [{market: name, cut, deposits, items: items.map(x => ({...meta(x.id), days: [], points: [], ...x}))}]});
/** The same body with every Alliance market under the canonical name (one market per body here). */
const relabel = body => { const out = copy(body); for (const m of out.markets) if (m.market.endsWith("-Alliance")) m.market = R4; return out; };
const ANA = {obs: "a1000001", aliases: ["a1000002"]}, BEA = {obs: "a2000001"};
const X = "b0000001", Y = "b0000002", Z = "b0000003", W = "b0000004";
const fishBody = {schema: 1, source: "ForeverFishing", sessions: [{start: at(T0 - 1, 20), end: at(T0 - 1, 20) + 1920, seconds: 1800, casts: 100, catches: 92,
  zones: {"Azshara: Bahía de Bitter": {"13422": 60, "6359": 30}}}]};

/** Before the change: three uploaders, under Realm6, Realm4 and «Forever» (a new PC). The same relayed mates seen by two
 * of them under two names (overlapping days, the same scan moment), where each name wins some of the merge; one
 * uploader's own days under both names (an own scan beats an Auctionator import); deposits, vendor prices, names and
 * cuts that differ per name; one upload with two names of the faction; and Horde, which has no realm of that shape. */
const BEFORE = [
  {t: at(T0 - 3, 9), member: 1, body: relay(market(R6, {cut: 500, ids: [2772, 2589, 13463], deposits: [[2772, 3, 60], [2589, 1, 5]],
    self: {...ANA, items: [{id: 2772, days: days(100, T0 - 20, T0 - 3), points: points(105, T0 - 3, [7, 8]), sold: [[at(T0 - 3, 8), 1800, 4]]},
      {id: 2589, days: days(20, T0 - 8, T0 - 3)}]},
    mates: [{obs: X, items: [{id: 2772, days: days(110, T0 - 10, T0 - 3), points: [[at(T0 - 3, 6), 108, 50, 10]], sold: [[at(T0 - 3, 6), 1200, 3]]},
      {id: 2589, days: days(22, T0 - 5, T0 - 3)}]},
    {obs: Y, items: [{id: 13463, days: days(300, T0 - 6, T0 - 3), points: points(310, T0 - 4, [20])}]},
    {obs: W, items: [{id: 2589, days: days(21, T0 - 3, T0 - 3), points: [[at(T0 - 3, 8), 21, 30, 5]]}]}]}))},
  {t: at(T0 - 3, 11), member: 2, body: relay(market(R4, {cut: 450, ids: [2772, 2589], deposits: [[2772, 3, 65]], as: {2589: {name: "Lino", vendor: 15}},
    self: {...BEA, items: [{id: 2772, days: days(95, T0 - 12, T0 - 3, {spread: 50}), points: points(99, T0 - 3, [10])}, {id: 2589, days: days(25, T0 - 9, T0 - 4)}]},
    // Against Realm6's copy: the lower lo, the higher hi, the larger qty or the later last come from either name.
    mates: [{obs: X, items: [{id: 2772, days: [[T0 - 7, 112, 142, 127, 290, 3, "o"], [T0 - 6, 120, 170, 140, 290, 3, "o"], [T0 - 5, 115, 160, 130, 310, 1, "o"],
      [T0 - 4, 118, 150, 130, 290, 3, "o"], [T0 - 3, 117, 157, 137, 307, 2, "o"]], points: [[at(T0 - 3, 6), 109, 45, 12]]}]},
      {obs: W, items: [{id: 2589, days: days(24, T0 - 4, T0 - 4), points: [[at(T0 - 4, 20), 24, 30, 5]]}]}]}))},
  {t: at(T0 - 3, 12), member: 3, body: legacy(R4, {items: [{id: 2772, vendor: 510, days: [[T0 - 3, 91, 131, 111, 200, 1, "o"]]}]})},
  {t: at(T0 - 2, 10), member: 3, body: legacy(FV, {deposits: [[300001, 1, 10], [2772, 3, 70]], items: [
    {id: 2772, vendor: 520, days: days(90, T0 - 6, T0 - 2), points: [[at(T0 - 2, 9), 92, 40, 8]]},
    {id: 300001, days: days(1000, T0 - 4, T0 - 2), points: [[at(T0 - 2, 9), 1001, 3, 1]]}]})},
  // Two names in one upload (the file holds the old name and the new one), each with its own items.
  {t: at(T0 - 2, 15), member: 1, body: relay(
    market(R6, {cut: 520, ids: [13928], self: {...ANA, items: [{id: 13928, days: days(40, T0 - 4, T0 - 2), points: points(41, T0 - 2, [14])}]},
      mates: [{obs: X, items: [{id: 13928, days: days(42, T0 - 3, T0 - 2)}]}]}),
    market(R4, {cut: 530, ids: [774, 2772], deposits: [[774, 2, 30], [2772, 3, 62]], as: {2772: {vendor: 505}},
      self: {...ANA, items: [{id: 774, days: days(700, T0 - 5, T0 - 2), points: points(705, T0 - 2, [14])},
        {id: 2772, days: days(80, T0 - 25, T0 - 18, {src: "a"})}]}})),
  relabelled: relay(market(R4, {cut: 530, ids: [774, 2772, 13928], deposits: [[774, 2, 30], [2772, 3, 62]], as: {2772: {vendor: 505}},
    self: {...ANA, items: [{id: 774, days: days(700, T0 - 5, T0 - 2), points: points(705, T0 - 2, [14])}, {id: 2772, days: days(80, T0 - 25, T0 - 18, {src: "a"})},
      {id: 13928, days: days(40, T0 - 4, T0 - 2), points: points(41, T0 - 2, [14])}]},
    mates: [{obs: X, items: [{id: 13928, days: days(42, T0 - 3, T0 - 2)}]}]}))},
  {t: at(T0 - 2, 16), member: 2, body: legacy(HF, {items: [{id: 2589, days: days(30, T0 - 3, T0 - 2)}]})}
];
/** After the change, still under mixed names: «Forever» again, Realm6 with a new mate, and a typo of the realm. */
const AFTER = [
  // Vendor price 0 is unknown: it keeps the one the fold chose for this member (the one sent under «Forever», later).
  {t: at(T0, 9), member: 3, body: legacy(FV, {cut: 480, deposits: [[300001, 1, 11]], items: [
    {id: 2772, vendor: 0, days: days(91, T0 - 1, T0), points: [[at(T0, 8), 93, 41, 9]]}, {id: 300001, days: days(1002, T0 - 1, T0)}]})},
  {t: at(T0, 10), member: 1, body: relay(market(R6, {ids: [2772, 2589],
    self: {...ANA, items: [{id: 2772, days: days(104, T0 - 1, T0), points: points(103, T0, [8, 9]), sold: [[at(T0, 9), 3600, 7]]}]},
    mates: [{obs: X, items: [{id: 2772, days: [[T0, 111, 150, 120, 320, 1, "o"]], points: [[at(T0, 7), 109, 55, 11]]}]},
      {obs: Z, items: [{id: 2589, days: days(24, T0 - 2, T0), points: points(26, T0, [9])}]}]}))},
  {t: at(T0, 11), member: 2, body: relay(market(TYPO, {cut: 450, ids: [2589, 2772], as: {2589: {name: "Lino", vendor: 15}},
    self: {...BEA, items: [{id: 2589, days: days(23, T0 - 1, T0), points: points(27, T0, [10])}]},
    mates: [{obs: X, items: [{id: 2772, days: [[T0, 111, 150, 120, 320, 1, "o"]], points: [[at(T0, 7), 109, 55, 11]]}]}]}))}
];
const ITEMS = [2772, 2589, 13463, 13928, 774, 300001];

/** Every read route of the panel for the guild's markets, as the owner sees them (the summary and «Cuándo vender»
 * without computedAt, which is when the cache was filled). */
async function reads(r, name = R4) {
  const q = encodeURIComponent(name), out = {};
  const me = (await r.me()).body;
  out.me = {markets: me.markets.map(({aliases, ...m}) => m), T: me.T};
  const strip = ({computedAt, ...rest}) => rest;
  const summary = await r.get("/api/guild/market?market=" + q);
  assert.equal(summary.status, 200, JSON.stringify(summary.body));
  out.market = strip(summary.body);
  for (const id of ITEMS) out["item " + id] = (await r.get(`/api/guild/item?market=${q}&id=${id}`)).body;
  out.timing = strip((await r.get("/api/guild/timing?market=" + q)).body);
  out.csv = (await r.get("/api/guild/export.csv?market=" + q)).body;
  out.daily = (await r.get(`/api/guild/export.csv?market=${q}&kind=daily&days=180`)).body;
  out.fishing = (await r.get("/api/guild/fishing")).body;
  out.horde = strip((await r.get("/api/guild/market?market=" + encodeURIComponent(HF))).body);
  return out;
}
/** The previous code with mixed names, this code opening that database (the fold), and this code again with mixed
 * names; and the oracle: this code from the start with every upload under the canonical name. Options: cap, runs of at
 * most that many rows called directly (else the requests run them); during, the uploads after the change arrive after
 * the first run, while the fold is still pending; after, other uploads after the change; finish: false leaves the fold
 * pending after them (with during); extra: more uploads before the change. */
async function scenario(t, {cap = null, during = false, after = AFTER, finish = true, extra = []} = {}) {
  const A = sqliteContext(), B = sqliteContext();
  t.after(() => { A.db.close(); B.db.close(); });
  const old = room(A, {Market: Old.GuildMarket}), oracle = room(B);
  seed(A.db, 4); seed(B.db, 4);
  for (const step of [...BEFORE, ...extra]) {
    const a = await old.at(step.t).sync(step.member, step.body);
    assert.equal(a.status, 200, JSON.stringify(a.body));
    const b = await oracle.at(step.t).sync(step.member, step.relabelled ?? relabel(step.body));
    assert.equal(b.status, 200, JSON.stringify(b.body));
  }
  const before = dump(A.db);
  const r = room(A).at(at(T0 - 1, 12)), store = r.market.store;
  let runs = 0;
  const run = () => { if (store.foldRun(r.nowSec, {cap})) runs++; return store.foldState().pending.size > 0; };
  if (cap) {
    r.market.fold = () => {};
    store.transaction(() => store.settle(r.nowSec));
    if (during) run();
    else while (run()) if (runs > 500) throw new Error("the fold did not finish");
  } else runs = await r.folded();
  oracle.at(at(T0 - 1, 12));
  await oracle.me();
  const answers = [];
  for (const step of after) {
    const a = await r.at(step.t).sync(step.member, step.body);
    assert.equal(a.status, 200, JSON.stringify(a.body));
    answers.push(a.body);
    const b = await oracle.at(step.t).sync(step.member, relabel(step.body));
    assert.equal(b.status, 200, JSON.stringify(b.body));
  }
  if (cap && finish) {
    while (run()) if (runs > 500) throw new Error("the fold did not finish");
    delete r.market.fold;
  }
  for (const x of [r, oracle]) {
    x.at(at(T0 - 1, 21));
    assert.equal((await x.post("/api/guild/fishing", 3, fishBody)).status, 200);
    x.at(at(T0, 18));
  }
  return {A, B, r, oracle, before, runs, answers};
}
/** The oracle's check: every read route answers the same, nothing is left under the old names, and the stored rows are
 * the oracle's except what GuildStore.foldItem documents: when and by whom a merged row was last written, and the scans
 * and last of a relayed mate's day (an upload does not rewrite a mate's day that only adds scans, so they depend on
 * which copy came first; no read uses them). */
async function sameAsOracle({A, B, r, oracle}) {
  const mixed = await reads(r), canonical = await reads(oracle);
  for (const key of Object.keys(canonical)) assert.deepEqual(mixed[key], canonical[key], key);
  for (const name of MARKET_TABLES) assert.equal(A.db.prepare(`SELECT count(*) AS n FROM ${name} WHERE market IN (?,?,?)`).get(R6, FV, TYPO).n, 0, name);
  const a = dump(A.db, {only: DATA}), b = dump(B.db, {only: DATA});
  const without = (rows, columns) => rows.map(row => Object.fromEntries(Object.entries(row).filter(([key]) => !columns(row).includes(key))));
  const skip = {guild_obs_day: row => ["updated_at", "uploaded_by", ...(row.member_id >= G.RELAYED_SLOT_BASE ? ["scans", "last"] : [])],
    guild_obs_point: () => ["uploaded_by"], guild_deposits: () => ["updated_at"]};
  for (const name of DATA) assert.deepEqual(without(a[name], skip[name] ?? (() => [])), without(b[name], skip[name] ?? (() => [])), name);
}

// ---------------------------------------------------------------------------------------------------------------
test("the fixture of the previous code is 541f9d1's src/guild.mjs with only its import paths changed", () => {
  const text = fs.readFileSync(new URL("./fixtures/fold/guild-541f9d1.mjs", import.meta.url), "utf8")
    .replace('from "../../../src/especular.mjs";', 'from "./especular.mjs";').replace('from "../../../src/timing.mjs";', 'from "./timing.mjs";')
    .replace('from "../../../src/fishing.mjs";', 'from "./fishing.mjs";');
  assert.equal(crypto.createHash("sha256").update(text).digest("hex"), "b733b620d91ebd5452ac9e3140c34031a9d90ee4de32c8dfc6abd4afc3d25ce2");
  assert.equal(typeof G.foldUpload, "function", "this code folds the names of a market");
});

test("oracle: mixed names on the previous code, then this code, read like every upload under the canonical name", async t => {
  const world = await scenario(t), {r, before, answers} = world;
  // The previous code kept three Alliance markets and the Horde one.
  assert.deepEqual([...new Set(before.guild_member_markets.map(row => row.market))].sort(), [R6, R4, FV, HF].sort());
  await sameAsOracle(world);
  // One market per faction, with the names folded into it.
  const me = (await r.me()).body;
  assert.deepEqual(me.markets.map(m => [m.market, m.aliases ?? []]), [[R4, [R6, FV]], [HF, []]]);
  assert.deepEqual(me.folds.map(f => [f.from, f.to, f.startedAt, f.finishedAt, f.dropped]),
    [[R6, R4, iso(at(T0 - 1, 12)), iso(at(T0 - 1, 12)), []], [FV, R4, iso(at(T0 - 1, 12)), iso(at(T0 - 1, 12)), []]]);
  // The record counts every row of the old name that ended in the canonical market (moved or merged into a twin).
  const counts = Object.fromEntries([R6, FV].map(name => [name, Object.fromEntries(MARKET_TABLES.slice(0, 8)
    .map(table => [table, before[table].filter(row => row.market === name).length]).filter(([, n]) => n > 0))]));
  for (const f of me.folds) {
    const {guild_day_agg: aggregates, ...moved} = counts[f.from];
    assert.ok(aggregates > 0, "the old name's aggregates are recomputed, not moved");
    assert.deepEqual(f.rows, moved, f.from);
  }
  // The answers of the uploads still sent under other names keep the name sent (the uploader finds its entry by it) and
  // say where they were stored.
  assert.deepEqual(answers.map(a => a.markets.map(m => [m.market, m.storedIn])), [[[FV, R4]], [[R6, R4]], [[TYPO, R4]]]);
  assert.deepEqual(answers.map(a => a.estado.mercados.map(m => m.market)), [[R4], [R4], [R4]]);
  assert.equal(r.db.prepare("SELECT value FROM guild_meta WHERE key='canonical:Alliance'").get().value, R4, "the typo did not move it");
  assert.equal(r.db.prepare("SELECT count(*) AS n FROM guild_meta WHERE key='canonical:Horde'").get().n, 0, "Horde has no realm of that shape");
});

test("the fold moves in bounded runs: many small runs, or uploads while it is pending, end exactly as one run", async t => {
  const once = await scenario(t), small = await scenario(t, {cap: 1});
  assert.equal(once.runs, 1, "this history fits one run");
  assert.equal(small.runs, 6, "one item per run (the run that moves the last item of a name also finishes it)");
  assert.deepEqual(dump(small.A.db), dump(once.A.db), "every table, the fold records included");
  // Uploads under the old names while the fold is pending are stored in the canonical market and meet the rows still
  // moving with the same merges. (Here the «Forever» uploader sends its vendor price again: GuildStore.foldItem keeps
  // the vendor price of the name a member uploaded to last, and the pending upload counts as the canonical market's.)
  const after = copy(AFTER);
  after[0].body.markets[0].items[0].vendor = 520;
  const pending = await scenario(t, {cap: 1, during: true, after});
  assert.equal(pending.runs, 6);
  await sameAsOracle(pending);
});

test("while a fold is pending the canonical market already counts the old names' members, persons and cuts", async t => {
  // A fourth uploader who only ever used «Forever»; later, while the fold is pending, it uploads under «Forever» again
  // with a day 30 days back: its first upload was 31 days before, so the day is kept, as under the canonical name.
  const extra = [{t: at(T0 - 2, 17), member: 4, body: legacy(FV, {cut: 600, items: [{id: 2772, days: days(95, T0 - 3, T0 - 2), points: [[at(T0 - 2, 16), 96, 20, 4]]}]})}];
  const late = legacy(FV, {cut: 600, items: [{id: 2772, days: days(96, T0 - 30, T0)}]});
  const world = await scenario(t, {cap: 1, during: true, after: [], finish: false, extra});
  const {r, oracle} = world, store = r.market.store;
  r.at(at(T0, 8));
  oracle.at(at(T0, 8));
  // Mid-fold: Realm6 and «Forever» still hold rows, but they are no market of their own.
  const pending = [...store.foldState().pending.keys()];
  assert.ok(pending.length > 0 && r.db.prepare("SELECT count(*) AS n FROM guild_member_markets WHERE market IN (?,?)").get(R6, FV).n > 0);
  const me = (await r.me()).body, truth = (await oracle.me()).body;
  assert.deepEqual(me.markets.map(({aliases, ...m}) => m), truth.markets, "items, members, persons and the last upload, counted once");
  assert.deepEqual(me.folds.filter(f => f.finishedAt === null).map(f => f.from), pending);
  const summary = (await r.get("/api/guild/market?market=" + encodeURIComponent(R6))).body, expected = (await oracle.get("/api/guild/market?market=" + encodeURIComponent(R4))).body;
  assert.deepEqual([summary.market, summary.freshness, summary.cutBp, summary.cutMembers], [R4, expected.freshness, expected.cutBp, expected.cutMembers]);
  assert.deepEqual([summary.freshness.contributors, summary.cutMembers], [4, 3], "the member who only used «Forever» counts, and its cut (the new PC reported none)");
  // An item already moved while its old name is not finished: the detail shows the points of a mate (Realm6) and of a
  // member («Forever») seen only under that name.
  for (const [name, id] of [[R6, 13463], [FV, 2772]]) {
    while (r.db.prepare("SELECT count(*) AS n FROM guild_items WHERE market=? AND item_id=?").get(name, id).n) store.foldRun(r.nowSec, {cap: 1});
    assert.ok(store.foldState().pending.has(name));
    const detail = (await r.get(`/api/guild/item?market=${encodeURIComponent(R4)}&id=${id}`)).body;
    assert.ok(detail.points.length > 0);
    assert.deepEqual(detail, (await oracle.get(`/api/guild/item?market=${encodeURIComponent(R4)}&id=${id}`)).body, name);
  }
  assert.equal((await r.at(at(T0, 9)).sync(4, late)).status, 200);
  assert.equal((await oracle.at(at(T0, 9)).sync(4, relabel(late))).status, 200);
  delete r.market.fold;
  await r.folded();
  await sameAsOracle({...world, r: r.at(at(T0, 18)), oracle: oracle.at(at(T0, 18))});
  assert.equal(r.db.prepare("SELECT count(*) AS n FROM guild_obs_day WHERE member_id=4 AND day=?").get(T0 - 30).n, 1);
});

test("the fold uses at most half of the day's write budget and goes on the next UTC day", async t => {
  const A = sqliteContext({billed: true});
  t.after(() => A.db.close());
  const old = room(A, {Market: Old.GuildMarket});
  seed(A.db, 3);
  for (const step of BEFORE) assert.equal((await old.at(step.t).sync(step.member, step.body)).status, 200);
  // A longer history under Realm6: 60 more items with 10 days each, some 1300 rows to move.
  assert.equal((await old.at(at(T0 - 2, 18)).sync(1, legacy(R6, {items: Array.from({length: 60}, (_, i) => ({id: 700000 + i, cat: "otro",
    days: days(50 + i, T0 - 11, T0 - 2)}))}))).status, 200);
  const budget = 1000, r = room(A, {env: {GUILD_WRITE_ROWS_PER_DAY: String(budget)}}).at(at(T0 - 1, 1));
  const today = () => A.db.prepare("SELECT written FROM guild_write_budget WHERE day=?").get(Math.floor(r.nowSec / DAY))?.written ?? 0;
  await r.me();
  const first = today(), pending = () => (A.db.prepare("SELECT count(*) AS n FROM guild_obs_day WHERE market IN (?,?)").get(R6, FV).n);
  // Rows as Cloudflare bills them; the day's counter row is one more.
  assert.ok(first <= budget * G.LIMITS.foldShare + 1 && first > budget * G.LIMITS.foldShare / 2, `${first} rows: it stops before the item that would pass half of the budget`);
  const left = pending();
  assert.ok(left > 0, "the rest waits");
  for (let i = 0; i < 3; i++) await r.at(r.nowSec + 600).me();
  assert.equal(pending(), left, "not one more row today");
  // An upload still has the other half.
  const upload = await r.sync(2, relay(market(R4, {ids: [2589], self: {...BEA, items: [{id: 2589, days: days(26, T0 - 1, T0 - 1)}]}})));
  assert.equal(upload.status, 200, JSON.stringify(upload.body));
  for (let d = 1; d < 30 && pending(); d++) await r.at(at(T0 - 1 + d, 1)).me();
  assert.equal(pending(), 0, "it finished on later days");
  assert.ok((await r.me()).body.folds.every(f => f.finishedAt !== null));
});

test("a fold run never writes past its room: it stops before an item that does not fit, unless that item alone is bigger", async t => {
  const A = sqliteContext({billed: true});
  t.after(() => A.db.close());
  const old = room(A, {Market: Old.GuildMarket});
  seed(A.db, 3);
  for (const step of BEFORE) assert.equal((await old.at(step.t).sync(step.member, step.body)).status, 200);
  // 40 items of 1 to 40 days under Realm6, so items of every size meet the end of a run.
  assert.equal((await old.at(at(T0 - 2, 18)).sync(1, legacy(R6, {items: Array.from({length: 40}, (_, i) => ({id: 700000 + i, cat: "otro",
    days: days(50 + i, T0 - 2 - i, T0 - 2)}))}))).status, 200);
  const r = room(A).at(at(T0 - 1, 1)), store = r.market.store, cap = 300, runs = [];
  r.market.fold = () => {};
  store.transaction(() => store.settle(r.nowSec));
  while (store.foldState().pending.size) {
    const before = store.unsaved, result = store.foldRun(r.nowSec, {cap});
    runs.push({rows: store.unsaved - before, items: result.items});
    assert.ok(runs.length < 500);
  }
  assert.ok(runs.length > 5 && runs.some(run => run.items > 1));
  for (const run of runs) assert.ok(run.rows <= cap || run.items === 1, JSON.stringify(run));
  // Only an item bigger than a run by itself passes the room, and alone.
  const big = runs.filter(run => run.rows > cap);
  assert.ok(big.every(run => run.items === 1));
});

/** Two items bigger than half of a budget of 1000 rows (as billed), uploaded under `name` before the uploads of BEFORE
 * (so the name each member uploaded to last is BEFORE's): 700100 seen by members 1 to 3 (30 days and 100 points each,
 * some 1350 rows: more than the whole budget) and 700200 by members 1 and 2 (30 days and 60 points each, some 750). */
const BIG_ITEMS = [700100, 700200];
const hourly = n => Array.from({length: n}, (_, h) => h);
const bigUploads = name => [1, 2, 3].map(member => ({t: at(T0 - 3, 8, member), member, body: legacy(name, {items: [
  {id: 700100, cat: "otro", days: days(50 + member, T0 - 32, T0 - 3), points: points(60 + member, T0 - 7, hourly(100))},
  ...(member < 3 ? [{id: 700200, cat: "otro", days: days(70 + member, T0 - 32, T0 - 3), points: points(80 + member, T0 - 6, hourly(60))}] : [])]})}));

test("a fold run passes its room only with its first item: within what is left of the half, or as a day's first write", async t => {
  const A = sqliteContext({billed: true});
  t.after(() => A.db.close());
  const old = room(A, {Market: Old.GuildMarket});
  seed(A.db, 3);
  // The canonical market (Realm4) holds one small item; «Forever» the two big ones.
  const steps = [...bigUploads(FV), {t: at(T0 - 3, 11), member: 2, body: legacy(R4, {items: [{id: 2589, days: days(25, T0 - 4, T0 - 3)}]})}];
  for (const step of steps) assert.equal((await old.at(step.t).sync(step.member, step.body)).status, 200);
  const r = room(A).at(at(T0 - 1, 12)), store = r.market.store;
  r.market.fold = () => {};
  store.transaction(() => store.settle(r.nowSec));
  const slots = JSON.stringify(store.foldSlots(FV)), [first, second] = BIG_ITEMS.map(id => store.foldCost(FV, id, slots));
  assert.ok(first > 1000 && second > 500 && second < 1000, `${first} and ${second} rows`);
  // One run on day d, at noon, with `written` rows already written that UTC day (0: none, not even the day's counter),
  // a budget whose half is `half` and runs of `cap` rows.
  const run = (d, written, half, cap = G.LIMITS.foldRowsPerRun) => {
    const nowSec = at(d, 12);
    if (written) A.db.prepare("INSERT OR REPLACE INTO guild_write_budget(day,written) VALUES (?,?)").run(Math.floor(nowSec / DAY), written);
    store.unsaved = 0;
    const result = store.foldRun(nowSec, {budget: 2 * half, cap});
    return {items: result.items, rows: store.unsaved, next: store.nextFoldItem(FV)};
  };
  // Bigger than a run (300 rows) but within what is left of the half: it moves alone, at any hour.
  const moved = run(T0, 100, first + 200, 300);
  assert.deepEqual([moved.items, moved.next], [1, 700200], "the first item passes the cap");
  assert.ok(moved.rows > 300 && moved.rows <= first, `${moved.rows} rows`);
  // Bigger than what is left of the half: it waits, even with a whole run of room (the previous code moved it past the
  // half), and that day nothing more is read.
  assert.deepEqual(run(T0 + 1, 200, second + 100, 300), {items: 0, rows: 0, next: 700200}, "it never passes what is left of the half");
  const queries = r.queries.length;
  assert.deepEqual(store.foldRun(at(T0 + 1, 13), {budget: 2 * (second + 100), cap: 300}), {items: 0, finished: []});
  assert.equal(r.queries.length, queries, "idle until the next UTC day: nothing is read");
  // Bigger than the whole half (a budget under 10000 rows: its half is less than a run): only as the first write of a
  // UTC day, alone and whatever it costs (the previous code never moved it, so the fold never ended).
  assert.deepEqual(run(T0 + 2, 1, 500), {items: 0, rows: 0, next: 700200}, "not once the day has a write");
  const last = run(T0 + 3, 0, 500);
  assert.deepEqual([last.items, last.next], [1, null]);
  assert.ok(last.rows > 500, `${last.rows} rows: the item, past the half`);
  assert.equal(store.foldState().pending.size, 0, "the run that moves the last item finishes the name");
});

test("with a small daily budget an item bigger than the fold's half moves alone in a day's first request, so the fold always ends", async t => {
  const A = sqliteContext({billed: true}), B = sqliteContext({billed: true});
  t.after(() => { A.db.close(); B.db.close(); });
  const old = room(A, {Market: Old.GuildMarket}), oracle = room(B);
  seed(A.db, 3); seed(B.db, 3);
  for (const step of [...bigUploads(R6), ...BEFORE]) {
    assert.equal((await old.at(step.t).sync(step.member, step.body)).status, 200);
    assert.equal((await oracle.at(step.t).sync(step.member, step.relabelled ?? relabel(step.body))).status, 200);
  }
  const budget = 1000, half = budget * G.LIMITS.foldShare, r = room(A, {env: {GUILD_WRITE_ROWS_PER_DAY: String(budget)}});
  const counter = () => A.db.prepare("SELECT written FROM guild_write_budget WHERE day=?").get(Math.floor(r.nowSec / DAY))?.written ?? 0;
  const left = () => A.db.prepare("SELECT count(*) AS n FROM guild_items WHERE market IN (?,?)").get(R6, FV).n;
  const moved = () => BIG_ITEMS.filter(id => A.db.prepare("SELECT 1 FROM guild_items WHERE market=? AND item_id=?").get(R4, id));
  // A day's requests: the first one at 00:00 UTC, two more and, at noon, an upload to the canonical market.
  const log = [];
  for (let d = 0; d < 12 && left() > 0; d++) {
    const day = {d, requests: []};
    log.push(day);
    for (const hour of [1, 3, 12, 20]) {
      r.at(at(T0 - 1 + d, hour));
      const items = left(), before = counter(), big = moved();
      let refused = false;
      if (hour === 12) {
        const body = relay(market(R4, {ids: [2589], self: {...BEA, items: [{id: 2589, days: days(26 + d, T0 - 1 + d, T0 - 1 + d)}]}}));
        const answer = await r.sync(2, body);
        refused = answer.status === 429;
        if (!refused) {
          assert.equal(answer.status, 200, `day ${d}: ${JSON.stringify(answer.body)}`);
          assert.equal((await oracle.at(r.nowSec).sync(2, body)).status, 200);
        }
      } else await r.me();
      day.requests.push({hour, items: items - left(), after: counter(), rows: counter() - before, big: moved().filter(id => !big.includes(id)), refused});
    }
  }
  assert.equal(left(), 0, `the fold ended within ${log.length} days`);
  assert.ok((await r.me()).body.folds.every(f => f.finishedAt !== null));
  // Each big item moved alone, as the first request of its day, and nothing else of the fold moved that day.
  const bigDays = log.filter(day => day.requests.some(request => request.big.length));
  assert.deepEqual(bigDays.map(day => day.requests.map(request => request.big)), [[[700100], [], [], []], [[700200], [], [], []]]);
  for (const day of bigDays) {
    assert.ok(day.requests[0].rows > half + 1 && day.requests[0].items === 1, JSON.stringify(day));
    assert.ok(day.requests.slice(1).every(request => request.items === 0), `day ${day.d}: alone`);
  }
  // That day the uploads keep what the item leaves: nothing after 700100 (more than the budget), the rest after 700200.
  assert.deepEqual(bigDays.map(day => day.requests[2].refused), [true, false]);
  // Every other day the fold kept to its half: a request that moved items left the day's counter at most at the half,
  // give or take the rows that close a name and clear the caches, and every upload was stored.
  for (const day of log.filter(day => !bigDays.includes(day))) {
    for (const request of day.requests) {
      assert.equal(request.refused, false, `day ${day.d}: the upload has its half`);
      if (request.items && request.hour !== 12) assert.ok(request.after <= half + 40, `day ${day.d}: ${request.after} rows`);
    }
  }
  // And it reads as if every upload had come under the canonical name.
  for (const x of [r, oracle]) x.at(at(T0 + 12, 18));
  const mixed = await reads(r), canonical = await reads(oracle);
  for (const key of Object.keys(canonical)) assert.deepEqual(mixed[key], canonical[key], key);
});

test("the fold is idempotent: opening the database again, more requests or a failed run change nothing twice", async t => {
  const {A, r} = await scenario(t, {after: []});
  const done = dump(A.db, {skip: ["guild_rate_limits", "guild_write_budget", "guild_summary_cache", "guild_timing_cache"]});
  const again = room(A).at(at(T0, 18));
  for (let i = 0; i < 3; i++) await again.me();
  assert.equal(again.market.store.foldRun(again.nowSec), null, "nothing pending");
  again.market.store.transaction(() => again.market.store.settle(again.nowSec, [R6, FV, TYPO, HF]));
  assert.deepEqual(dump(A.db, {skip: ["guild_rate_limits", "guild_write_budget", "guild_summary_cache", "guild_timing_cache"]}), done);

  // A run that fails halfway is undone entirely and the next request does it again from the rows still left.
  const B = sqliteContext();
  t.after(() => B.db.close());
  const old = room(B, {Market: Old.GuildMarket});
  seed(B.db, 3);
  for (const step of BEFORE) assert.equal((await old.at(step.t).sync(step.member, step.body)).status, 200);
  const before = dump(B.db, {only: DATA}), broken = room(B).at(at(T0 - 1, 12)), store = broken.market.store;
  const share = store.shareVendor.bind(store), error = console.error;
  let calls = 0;
  store.shareVendor = (...args) => { if (++calls === 3) throw new Error("se corta"); return share(...args); };
  console.error = () => {};
  try { assert.equal((await broken.me()).status, 200, "a failed run never stops the panel"); } finally { console.error = error; }
  assert.deepEqual(dump(B.db, {only: DATA}), before, "nothing moved");
  // The choice of the canonical market commits on its own, before the first run.
  assert.deepEqual(B.db.prepare("SELECT key,value FROM guild_meta WHERE key LIKE 'fold:%' OR key LIKE 'canonical:%' ORDER BY key").all()
    .map(row => [row.key, row.key.startsWith("fold:") ? JSON.parse(row.value).rows : row.value]),
  [["canonical:Alliance", R4], ["fold:" + R6, {}], ["fold:" + FV, {}]]);
  await broken.folded();
  assert.deepEqual(dump(B.db, {only: DATA}), dump(A.db, {only: DATA}));
});

test("the canonical market is chosen once: a smaller name later, even a typo, is folded into it", async t => {
  const r = room().at(at(T0, 9));
  t.after(() => r.db.close());
  seed(r.db, 3);
  // A fresh panel whose first upload is Realm6: that is the guild's market from then on.
  const first = await r.sync(1, relay(market(R6, {ids: [2772], self: {...ANA, items: [{id: 2772, days: days(100, T0 - 2, T0)}]}})));
  assert.deepEqual(first.body.markets.map(m => [m.market, m.storedIn]), [[R6, undefined]]);
  for (const [member, name] of [[2, R4], [3, TYPO], [3, FV]]) {
    const answer = await r.at(r.nowSec + 60).sync(member, legacy(name, {items: [{id: 2772, days: days(99 + member, T0 - 1, T0)}]}));
    assert.deepEqual(answer.body.markets.map(m => [m.market, m.storedIn]), [[name, R6]]);
  }
  assert.equal(r.db.prepare("SELECT value FROM guild_meta WHERE key='canonical:Alliance'").get().value, R6);
  assert.deepEqual(r.db.prepare("SELECT DISTINCT market FROM guild_obs_day").all().map(row => row.market), [R6]);
  assert.deepEqual((await r.me()).body.markets.map(m => [m.market, m.contributors]), [[R6, 3]]);
  assert.deepEqual((await r.me()).body.folds, [], "nothing was ever stored under another name");
  // Older code put back for a while writes under the smaller Realm4: this code keeps Realm6 and folds Realm4 into it.
  const back = room({db: r.db, ctx: r.ctx}, {Market: Old.GuildMarket}).at(at(T0, 12));
  assert.equal((await back.sync(2, legacy(R4, {items: [{id: 2772, days: days(97, T0, T0)}]}))).status, 200);
  const later = room({db: r.db, ctx: r.ctx}).at(at(T0, 13));
  await later.folded();
  assert.equal(r.db.prepare("SELECT value FROM guild_meta WHERE key='canonical:Alliance'").get().value, R6);
  assert.deepEqual((await later.me()).body.markets.map(m => [m.market, m.aliases]), [[R6, [R4]]]);
  assert.deepEqual(r.db.prepare("SELECT DISTINCT market FROM guild_obs_day").all().map(row => row.market), [R6]);
  // One upload with two names on a fresh panel: the smaller one of the shape of a realm, «Forever» never.
  const s = room().at(at(T0, 9));
  t.after(() => s.db.close());
  seed(s.db, 1);
  const both = await s.sync(1, relay(market(FV, {ids: [2589], self: {...ANA, items: [{id: 2589, days: days(20, T0 - 1, T0)}]}}),
    market(R6, {ids: [2772], self: {...ANA, items: [{id: 2772, days: days(100, T0 - 1, T0)}]}}),
    market(R4, {ids: [2772], self: {...ANA, items: [{id: 2772, days: days(98, T0 - 2, T0 - 1)}]}})));
  assert.deepEqual(both.body.markets.map(m => [m.market, m.storedIn, m.items]), [[FV, R4, 2], [R6, R4, 2], [R4, undefined, 2]],
    "one entry per name sent, each with the counts of the market they were stored in together");
  assert.deepEqual(s.db.prepare("SELECT day,lo FROM guild_obs_day WHERE item_id=2772 ORDER BY day").all().map(row => [row.day, row.lo]),
    [[T0 - 2, 98], [T0 - 1, 99], [T0, 101]], "the days of both names merged like one market");
  assert.equal(G.candidateMarket("CAMWOW0-Alliance"), false, "the addon's shape: region, number, Realm and number");
  assert.deepEqual([R4, R6, TYPO, H4, FV, HO, "camwoweu4realm4pvp-Alliance"].map(G.candidateMarket), [true, true, true, true, false, false, false]);
});

test("factions are never mixed, and a faction without a realm of that shape keeps its markets until one comes", async t => {
  const A = sqliteContext();
  t.after(() => A.db.close());
  const old = room(A, {Market: Old.GuildMarket});
  seed(A.db, 3);
  for (const step of BEFORE) assert.equal((await old.at(step.t).sync(step.member, step.body)).status, 200);
  assert.equal((await old.at(at(T0 - 2, 17)).sync(3, legacy(HO, {items: [{id: 2589, days: days(31, T0 - 3, T0 - 2)}]}))).status, 200);
  const horde = () => dump(A.db, {only: DATA.slice(0, 8)});
  const hordeRows = () => Object.fromEntries(Object.entries(horde()).map(([name, rows]) => [name, rows.filter(row => row.market?.endsWith("-Horde"))]));
  const before = hordeRows();
  const r = room(A).at(at(T0 - 1, 12));
  await r.folded();
  assert.deepEqual(hordeRows(), before, "the Alliance fold leaves every Horde row where it was");
  assert.deepEqual((await r.me()).body.markets.map(m => m.market).sort(), [R4, HF, HO].sort());
  // An upload under one Horde name stays there; ?market= of a faction without a canonical market is itself.
  const answer = await r.at(at(T0 - 1, 13)).sync(2, legacy(HF, {items: [{id: 2589, days: days(32, T0 - 1, T0 - 1)}]}));
  assert.deepEqual(answer.body.markets.map(m => [m.market, m.storedIn]), [[HF, undefined]]);
  assert.equal((await r.get("/api/guild/market?market=" + encodeURIComponent(HO))).body.market, HO);
  // The first Horde realm of that shape: both Horde markets fold into it; Alliance is not touched.
  const alliance = dump(A.db, {only: DATA.slice(0, 8)});
  const first = await r.at(at(T0, 9)).sync(1, legacy(H4, {items: [{id: 2589, days: days(33, T0, T0)}]}));
  assert.deepEqual(first.body.markets.map(m => [m.market, m.storedIn]), [[H4, undefined]]);
  await r.folded();
  assert.deepEqual((await r.me()).body.markets.map(m => [m.market, m.aliases ?? []]), [[H4, [HF, HO]], [R4, [R6, FV]]]);
  const now = dump(A.db, {only: DATA.slice(0, 8)});
  for (const [name, rows] of Object.entries(alliance)) {
    const mine = list => list.filter(row => !row.market?.endsWith("-Horde"));
    assert.deepEqual(mine(now[name]), mine(rows), name);
  }
  assert.deepEqual(A.db.prepare("SELECT DISTINCT market FROM guild_obs_day ORDER BY market").all().map(row => row.market), [R4, H4]);
});

test("?market= with any name of a faction opens its canonical market: summary, item, «Cuándo vender» and exports", async t => {
  const {r} = await scenario(t, {after: []});
  r.at(at(T0, 18));
  const canonical = await reads(r, R4);
  for (const name of [R6, FV, TYPO, "Cualquier cosa-Alliance"]) {
    const other = await reads(r, name);
    for (const key of Object.keys(canonical)) assert.deepEqual(other[key], canonical[key], `${name}: ${key}`);
    const file = await r.get(`/api/guild/export.csv?market=${encodeURIComponent(name)}&kind=daily`);
    assert.match(file.disposition, /filename="Hermandad_CAMWOWEU4Realm4PvP-Alliance_diario_/);
  }
  assert.equal((await r.get("/api/guild/market?market=" + encodeURIComponent(R6))).body.market, R4);
  assert.equal((await r.get(`/api/guild/item?market=${encodeURIComponent(FV)}&id=300001`)).body.market, R4);
  assert.equal((await r.get("/api/guild/timing?market=" + encodeURIComponent(FV))).body.market, R4);
  assert.equal((await r.get("/api/guild/market?market=" + encodeURIComponent("Nadie-Horde"))).status, 404, "a faction without a canonical market");
});

test("the item cap: the canonical market's items keep their slots and the old name's extras take what is left, in arrival order", async t => {
  const A = sqliteContext();
  t.after(() => A.db.close());
  const old = room(A, {Market: Old.GuildMarket});
  seed(A.db, 3);
  const extras = (from, n) => Array.from({length: n}, (_, i) => ({id: from + i, cat: "otro", days: days(500, T0 - 2, T0 - 2)}));
  // Realm6 first: 10 extras of its own and 5 that Realm4 also has; then Realm4 with 130 extras; then 5 more under Realm6
  // and a watchlist item, which always fits.
  assert.equal((await old.at(at(T0 - 3, 9)).sync(1, legacy(R6, {items: [...extras(500000, 10), ...extras(400000, 5)]}))).status, 200);
  assert.equal((await old.at(at(T0 - 3, 10)).sync(2, legacy(R4, {items: extras(400000, 130)}))).status, 200);
  assert.equal((await old.at(at(T0 - 2, 9)).sync(1, legacy(R6, {items: [...extras(500010, 5), {id: 2772, days: days(100, T0 - 2, T0 - 2)}]}))).status, 200);
  const r = room(A).at(at(T0 - 1, 12));
  await r.folded();
  const watchlist = Object.values(G.WATCHLIST).flat().length;
  const ids = r.db.prepare("SELECT item_id,watch FROM guild_items WHERE market=? ORDER BY item_id").all(R4).map(row => [row.item_id, row.watch]);
  const kept = ids.filter(([, watch]) => watch === 0).map(([id]) => id);
  assert.equal(kept.length, G.LIMITS.itemsPerMarket - watchlist, "139 extras, the cap");
  assert.deepEqual(kept, [...Array.from({length: 130}, (_, i) => 400000 + i), ...Array.from({length: 9}, (_, i) => 500000 + i)]);
  assert.deepEqual(ids.filter(([, watch]) => watch === 1).map(([id]) => id), [2772]);
  const fold = (await r.me()).body.folds[0];
  assert.deepEqual([fold.from, fold.dropped], [R6, [500009, 500010, 500011, 500012, 500013, 500014]]);
  assert.equal(fold.rows.dropped, 4 * 6, "each one's day, its aggregate, its vendor price and its item row");
  for (const table of ["guild_items", "guild_obs_day", "guild_item_vendor", "guild_day_agg"]) {
    assert.equal(r.db.prepare(`SELECT count(*) AS n FROM ${table} WHERE item_id BETWEEN 500009 AND 500014 OR market=?`).get(R6).n, 0, table);
  }
  // The same files on a fresh copy fold to the same market: the result does not depend on how the runs are cut.
  const B = sqliteContext();
  t.after(() => B.db.close());
  const again = room(B, {Market: Old.GuildMarket});
  seed(B.db, 3);
  assert.equal((await again.at(at(T0 - 3, 9)).sync(1, legacy(R6, {items: [...extras(500000, 10), ...extras(400000, 5)]}))).status, 200);
  assert.equal((await again.at(at(T0 - 3, 10)).sync(2, legacy(R4, {items: extras(400000, 130)}))).status, 200);
  assert.equal((await again.at(at(T0 - 2, 9)).sync(1, legacy(R6, {items: [...extras(500010, 5), {id: 2772, days: days(100, T0 - 2, T0 - 2)}]}))).status, 200);
  const s = room(B).at(at(T0 - 1, 12)), store = s.market.store;
  s.market.fold = () => {};
  store.transaction(() => store.settle(s.nowSec));
  while (store.foldState().pending.size) store.foldRun(s.nowSec, {cap: 7});
  assert.deepEqual(dump(B.db, {only: DATA}), dump(A.db, {only: DATA}));
  // An upload after the fold finds the market full, as before.
  const late = await r.at(at(T0, 9)).sync(3, legacy(R6, {items: extras(600000, 1)}));
  assert.deepEqual(late.body.markets[0].skippedItems, [600000]);
});

test("each slot keeps its newest 400 points of an item across the names, as after an upload", async t => {
  const A = sqliteContext(), B = sqliteContext();
  t.after(() => { A.db.close(); B.db.close(); });
  const old = room(A, {Market: Old.GuildMarket}), oracle = room(B);
  seed(A.db, 1); seed(B.db, 1);
  // Four uploads of 120 points of one item, 30 minutes apart, alternating Realm6 and Realm4: 480 points in all.
  const batch = k => Array.from({length: 120}, (_, i) => [at(T0 - 6, 0) + (k * 120 + i) * 1800, 100 + (i % 7), 10, 2]);
  for (let k = 0; k < 4; k++) {
    const t = at(T0 - 6, 0) + (k * 120 + 119) * 1800 + 60, name = k % 2 ? R4 : R6;
    const body = legacy(name, {items: [{id: 2772, days: days(100, T0 - 6, Math.floor((t - DAY0) / DAY)), points: batch(k)}]});
    assert.equal((await old.at(t).sync(1, body)).status, 200);
    assert.equal((await oracle.at(t).sync(1, relabel(body))).status, 200);
  }
  const r = room(A).at(at(T0, 18));
  await r.folded();
  const points = db => db.prepare("SELECT market,member_id,item_id,t,lo,qty,qty5,dt,sold FROM guild_obs_point ORDER BY t").all().map(row => ({...row}));
  assert.equal(points(B.db).length, G.LIMITS.pointsKept);
  assert.deepEqual(points(A.db), points(B.db));
});

test("a purge while a fold is pending also removes the member's rows still under the old names", async t => {
  const {A, r} = await scenario(t, {cap: 1, during: true, after: [], finish: false});
  const store = r.market.store;
  assert.ok(store.foldState().pending.size > 0);
  const own = () => A.db.prepare("SELECT count(*) AS n FROM guild_obs_day WHERE member_id=1").get().n
    + A.db.prepare("SELECT count(*) AS n FROM guild_obs_point WHERE member_id=1").get().n
    + A.db.prepare("SELECT count(*) AS n FROM guild_obs_day WHERE uploaded_by=1 AND member_id>=?").get(G.RELAYED_SLOT_BASE).n;
  assert.ok(A.db.prepare("SELECT count(*) AS n FROM guild_obs_day WHERE member_id=1 AND market=?").get(R6).n > 0, "Realm6 still holds rows of member 1");
  r.market.fold = () => {};
  const purge = await r.at(at(T0 - 1, 13)).market.fetch(new Request("https://guild.internal/api/guild/members/revoke", {method: "POST",
    headers: {"Content-Type": "application/json", "X-Guild-Actor": JSON.stringify({kind: "owner"})}, body: JSON.stringify({memberId: 1, purge: true})}));
  assert.equal(purge.status, 200, await purge.clone().text());
  assert.equal(own(), 0, "every name");
  delete r.market.fold;
  await r.folded();
  assert.equal(own(), 0);
  assert.deepEqual((await r.me()).body.markets.map(m => m.market), [HF, R4]);
  const summary = (await r.get("/api/guild/market?market=" + encodeURIComponent(R4))).body;
  assert.ok(summary.items.every(e => e.price?.member !== "Cuenta 1"));
});

// ---------------------------------------------------------------------------------------------------------------
// While a fold is pending (bounded runs keep it pending for days at real sizes), an old name's items are partly moved:
// purges, a mate's code bound to a member and uploads of items still under the old name meet both halves.

/** Two panels on the same uploads: A takes them under their own names on the previous code, then this code opens it and
 * settles the canonical market, but only the test moves anything (move); B takes them under the canonical name. */
async function pendingPair(t, steps, {members = 4, when = at(T0 - 1, 12)} = {}) {
  const A = sqliteContext(), B = sqliteContext();
  t.after(() => { A.db.close(); B.db.close(); });
  const old = room(A, {Market: Old.GuildMarket}), oracle = room(B);
  seed(A.db, members); seed(B.db, members);
  for (const step of steps) {
    const a = await old.at(step.t).sync(step.member, step.body);
    assert.equal(a.status, 200, JSON.stringify(a.body));
    const b = await oracle.at(step.t).sync(step.member, relabel(step.body));
    assert.equal(b.status, 200, JSON.stringify(b.body));
  }
  const r = room(A).at(when), store = r.market.store;
  r.market.fold = () => {};
  store.transaction(() => store.settle(r.nowSec));
  oracle.at(when);
  return {A, B, r, oracle, store,
    /** Runs of one item until these items have left the name, which is still pending afterwards. */
    move(name, ids) {
      const left = () => ids.some(id => A.db.prepare("SELECT count(*) AS n FROM guild_items WHERE market=? AND item_id=?").get(name, id).n > 0);
      while (left()) store.foldRun(r.nowSec, {cap: 1});
      assert.ok(store.foldState().pending.has(name), name + " is still pending");
    },
    /** The same request to both panels at the same moment. */
    async both(seconds, call) { return [await call(r.at(seconds)), await call(oracle.at(seconds))]; },
    async finish() { delete r.market.fold; await r.folded(); }
  };
}
const revoke = (x, memberId) => x.market.fetch(new Request("https://guild.internal/api/guild/members/revoke", {method: "POST",
  headers: {"Content-Type": "application/json", "X-Guild-Actor": JSON.stringify({kind: "owner"})}, body: JSON.stringify({memberId, purge: true})}));

test("a purge while a fold is pending also reaches what already moved, and keeps the sightings of the other mates", async t => {
  // Member 2 and member 3 only ever uploaded under «Forever»; each relays a mate nobody else sees.
  const world = await pendingPair(t, [
    {t: at(T0 - 4, 9), member: 1, body: legacy(R4, {cut: 500, items: [{id: 2772, days: days(100, T0 - 6, T0 - 4), points: points(100, T0 - 4, [8])}]})},
    {t: at(T0 - 4, 10), member: 2, body: relay(market(FV, {cut: 450, ids: [2589, 2772, 13463], deposits: [[2589, 3, 40]], as: {2589: {name: "Lino"}},
      self: {...BEA, items: [{id: 2589, days: days(20, T0 - 6, T0 - 4), points: points(20, T0 - 4, [9])}, {id: 2772, days: days(150, T0 - 6, T0 - 4)},
        {id: 13463, days: days(300, T0 - 6, T0 - 4)}]},
      mates: [{obs: X, items: [{id: 2589, days: days(30, T0 - 6, T0 - 4), points: points(30, T0 - 4, [7])}, {id: 2772, days: days(160, T0 - 6, T0 - 4)}]}]}))},
    {t: at(T0 - 4, 11), member: 3, body: relay(market(FV, {cut: 520, ids: [2589],
      mates: [{obs: Y, items: [{id: 2589, days: days(25, T0 - 6, T0 - 4), points: points(25, T0 - 4, [6])}]}]}))}]);
  const {A, r, move, both, finish} = world;
  move(FV, [2589, 2772]);
  const mine = () => A.db.prepare("SELECT count(*) AS n FROM guild_obs_day WHERE member_id=2 OR uploaded_by=2").get().n
    + A.db.prepare("SELECT count(*) AS n FROM guild_obs_point WHERE member_id=2 OR uploaded_by=2").get().n
    + A.db.prepare("SELECT count(*) AS n FROM guild_deposits WHERE member_id=2").get().n + A.db.prepare("SELECT count(*) AS n FROM guild_item_vendor WHERE member_id=2").get().n
    + A.db.prepare("SELECT count(*) AS n FROM guild_items WHERE name_by=2").get().n;
  assert.ok(A.db.prepare("SELECT count(*) AS n FROM guild_obs_day WHERE member_id=2 AND market=?").get(R4).n > 0, "some of member 2's rows already moved");
  for (const status of (await both(at(T0 - 1, 13), x => revoke(x, 2))).map(response => response.status)) assert.equal(status, 200);
  assert.equal(mine(), 0, "nothing of member 2 is left under any name");
  assert.deepEqual(A.db.prepare("SELECT o.hash FROM guild_observer_markets om JOIN guild_observers o ON o.slot=om.slot").all().map(row => row.hash), [Y],
    "the mate member 3 relays keeps its sighting, though its rows already moved");
  // The next day (retention runs with the first upload) the mate comes again: it keeps its slot.
  for (const answer of await both(at(T0, 9), x => x.sync(3, relay(market(FV, {ids: [2589], mates: [{obs: Y, items: [{id: 2589, days: days(28, T0, T0)}]}]}))))) {
    assert.equal(answer.status, 200, JSON.stringify(answer.body));
  }
  await finish();
  await sameAsOracle({...world, r: r.at(at(T0, 18)), oracle: world.oracle.at(at(T0, 18))});
});

test("a mate's code bound to a member while a fold is pending counts as that member in the days that already moved", async t => {
  // Z is relayed only under «Forever»; later, while the fold is pending, member 4 uploads with Z as one of its own
  // characters, in an upload that does not touch those days.
  const world = await pendingPair(t, [
    {t: at(T0 - 4, 9), member: 1, body: legacy(R4, {items: [{id: 2772, days: days(100, T0 - 6, T0 - 4)}]})},
    {t: at(T0 - 4, 10), member: 3, body: relay(market(FV, {ids: [2772, 13463], self: {obs: "a3000001", items: [{id: 13463, days: days(300, T0 - 6, T0 - 4)}]},
      mates: [{obs: Z, items: [{id: 2772, days: days(400, T0 - 6, T0 - 4)}]}]}))},
    {t: at(T0 - 4, 11), member: 4, body: legacy(R4, {items: [{id: 2772, days: days(150, T0 - 6, T0 - 4)}]})}]);
  const {r, move, both, finish} = world;
  move(FV, [2772]);
  for (const answer of await both(at(T0, 9), x => x.sync(4, relay(market(FV, {ids: [774], self: {obs: "a4000001", aliases: [Z],
    items: [{id: 774, days: days(700, T0, T0)}]}}))))) assert.equal(answer.status, 200, JSON.stringify(answer.body));
  const members = x => x.db.prepare("SELECT day,members FROM guild_day_agg WHERE market=? AND item_id=2772 ORDER BY day").all(R4).map(row => [row.day, row.members]);
  assert.deepEqual(members(r), members(world.oracle), "Z's days are member 4's, not a mate's");
  await finish();
  await sameAsOracle({...world, r: r.at(at(T0, 18)), oracle: world.oracle.at(at(T0, 18))});
});

test("an upload while a fold is pending keeps the deposit, vendor price and points of an item still under the old name", async t => {
  const world = await pendingPair(t, [
    {t: at(T0 - 4, 9), member: 1, body: legacy(R4, {items: [{id: 2772, days: days(100, T0 - 6, T0 - 4)}]})},
    {t: at(T0 - 4, 10), member: 3, body: legacy(FV, {items: [{id: 774, days: days(700, T0 - 6, T0 - 4)}, {id: 13463, days: days(300, T0 - 6, T0 - 4)}]})}]);
  const {r, both, finish} = world;
  // Malachite has not moved yet; the uploader sends its deposit, its vendor price and a scan of today, without a day.
  const answers = await both(at(T0, 9), x => x.sync(3, legacy(FV, {deposits: [[774, 3, 777]], items: [{id: 774, vendor: 4321, points: [[at(T0, 8), 650, 5, 1]]}]})));
  const counts = answer => [answer.status, answer.body.markets[0].items, answer.body.markets[0].points, answer.body.markets[0].deposits];
  assert.deepEqual(counts(answers[0]), counts(answers[1]));
  assert.deepEqual(counts(answers[0]), [200, 1, 1, 1]);
  await finish();
  await sameAsOracle({...world, r: r.at(at(T0, 18)), oracle: world.oracle.at(at(T0, 18))});
});

test("while a fold is pending every read already shows the old names' history, as the fold will leave it", async t => {
  // Realm6 holds the older history, Realm4 (canonical) the newer days, «Forever» items nobody else has; no item has the
  // same day under two names, so the pending reads must be exactly the oracle's (a day under two names is aggregated
  // together only when its item moves).
  const world = await pendingPair(t, [
    {t: at(T0 - 10, 9), member: 1, body: legacy(R6, {deposits: [[2772, 3, 60]], items: [{id: 2772, days: days(100, T0 - 20, T0 - 10), points: points(105, T0 - 10, [7, 8])},
      {id: 2589, days: days(20, T0 - 20, T0 - 10)}, {id: 300001, days: days(1000, T0 - 15, T0 - 10), points: points(1001, T0 - 10, [9])}]})},
    {t: at(T0 - 10, 10), member: 3, body: relay(market(R6, {ids: [2772], self: {obs: "a3000001", items: [{id: 2772, days: days(104, T0 - 18, T0 - 10)}]},
      mates: [{obs: X, items: [{id: 2772, days: days(110, T0 - 12, T0 - 10), points: points(111, T0 - 10, [6])}]}]}))},
    {t: at(T0 - 2, 9), member: 2, body: legacy(R4, {deposits: [[2772, 3, 65]], items: [{id: 2772, days: days(95, T0 - 9, T0 - 2), points: points(99, T0 - 2, [8])},
      {id: 2589, days: days(25, T0 - 9, T0 - 2)}]})},
    {t: at(T0 - 2, 10), member: 4, body: legacy(FV, {items: [{id: 13463, days: days(300, T0 - 6, T0 - 2)}, {id: 774, days: days(700, T0 - 6, T0 - 2),
      points: points(705, T0 - 2, [9])}]})}], {when: at(T0 - 1, 12)});
  const {r, oracle, store, finish} = world;
  assert.deepEqual([...store.foldState().pending.keys()].sort(), [R6, FV].sort());
  assert.equal(r.db.prepare("SELECT count(*) AS n FROM guild_obs_day WHERE market=?").get(R4).n, 16, "nothing moved yet");
  r.at(at(T0 - 1, 18)); oracle.at(at(T0 - 1, 18));
  const mixed = await reads(r), canonical = await reads(oracle);
  for (const key of Object.keys(canonical)) assert.deepEqual(mixed[key], canonical[key], key);
  assert.equal(mixed.market.items.find(e => e.id === 2772).n, canonical.market.items.find(e => e.id === 2772).n);
  assert.ok(mixed.market.items.find(e => e.id === 300001), "an item only Realm6 holds");
  await finish();
  await sameAsOracle({...world, r: r.at(at(T0, 18)), oracle: oracle.at(at(T0, 18))});
});

test("while a fold is pending the market lists the items the item cap will keep, no more", async t => {
  const extras = (from, n) => Array.from({length: n}, (_, i) => ({id: from + i, cat: "otro", days: days(500, T0 - 2, T0 - 2)}));
  const world = await pendingPair(t, [
    {t: at(T0 - 3, 9), member: 1, body: legacy(R6, {items: [...extras(500000, 10), ...extras(400000, 5)]})},
    {t: at(T0 - 3, 10), member: 2, body: legacy(R4, {items: extras(400000, 130)})},
    {t: at(T0 - 2, 9), member: 1, body: legacy(R6, {items: [...extras(500010, 5), {id: 2772, days: days(100, T0 - 2, T0 - 2)}]})}]);
  const {r, finish} = world;
  r.at(at(T0 - 1, 18));
  const ids = async () => (await r.get("/api/guild/market?market=" + encodeURIComponent(R4))).body.items.map(e => e.id).sort((x, y) => x - y);
  const pending = await ids(), listed = (await r.me()).body.markets.find(m => m.market === R4).items;
  await finish();
  r.at(at(T0 - 1, 19));
  assert.deepEqual(pending, await ids());
  assert.equal(pending.length, 140);
  assert.equal(listed, 140);
});

test("foldUpload: names of one faction become one market, the canonical name's part first; series merge like the store", () => {
  const upload = G.validateUpload(relay(
    market(FV, {cut: null, ids: [2772, 300001], as: {2772: {vendor: 0}, 300001: {name: "", cat: "otro"}}, deposits: [[2772, 3, 70]],
      self: {obs: "a1000003", items: [{id: 2772, days: [[T0 - 1, 90, 130, 100, 50, 1, "o"]], points: [[at(T0, 8), 95, 4, 1]]}, {id: 300001, days: days(5, T0, T0)}]},
      mates: [{obs: X, items: [{id: 2772, days: [[T0, 105, 140, 120, 300, 1, "o"]], points: [[at(T0, 7), 104, 30, 6]], sold: [[at(T0, 7), 900, 2]]}]}]}),
    market(R4, {cut: 450, ids: [2772, 300001], as: {300001: {name: "Extra uno", cat: "tela"}}, deposits: [[2772, 3, 65]],
      self: {...ANA, items: [{id: 2772, days: [[T0 - 1, 95, 125, 110, 60, 2, "o"], [T0, 100, 120, 110, 70, 1, "a"]], points: [[at(T0, 8), 97, 9, 3]]}]},
      mates: [{obs: X, items: [{id: 2772, days: [[T0, 106, 150, 121, 290, 2, "o"]], points: [[at(T0, 7), 104, 40, 5]]}]}]}),
    market(HF, {ids: [2589], self: {...ANA, items: [{id: 2589, days: days(20, T0, T0)}]}})), {today: T0, nowSec: at(T0, 12)});
  const folded = G.foldUpload(upload, name => name.endsWith("-Alliance") ? R4 : name);
  assert.deepEqual(folded.markets.map(m => [m.market, m.labels]), [[R4, [R4, FV]], [HF, [HF]]]);
  const [m] = folded.markets;
  assert.equal(m.cut, 450);
  assert.deepEqual(m.items, [{id: 2772, name: "Mineral de hierro", cat: "metal", vendor: 500}, {id: 300001, name: "Extra uno", cat: "tela", vendor: 3}]);
  assert.deepEqual(m.deposits, [{id: 2772, dur: 3, copper: 65}]);
  assert.deepEqual(m.observers.map(o => [o.obs, o.self, o.aliases]), [[ANA.obs, true, [...ANA.aliases, "a1000003"]], [X, false, []]]);
  assert.deepEqual(m.observers[0].items.find(s => s.id === 2772).days, [{d: T0 - 1, lo: 90, hi: 130, last: 110, qty: 60, scans: 2, src: "o"},
    {d: T0, lo: 100, hi: 120, last: 110, qty: 70, scans: 1, src: "a"}]);
  assert.deepEqual(m.observers[0].items.find(s => s.id === 2772).points, [{t: at(T0, 8), lo: 95, qty: 9, qty5: 1, dt: null, sold: null}]);
  assert.deepEqual(m.observers[1].items[0].days, [{d: T0, lo: 105, hi: 150, last: 121, qty: 300, scans: 2, src: "o"}]);
  assert.deepEqual(m.observers[1].items[0].points, [{t: at(T0, 7), lo: 104, qty: 40, qty5: 6, dt: 900, sold: 2}]);
  // One name alone is only relabelled.
  assert.deepEqual(G.foldUpload(upload, name => name).markets.map(x => [x.market, x.labels]), [[FV, [FV]], [R4, [R4]], [HF, [HF]]]);
});

test("GET /api/guild/me: one market per faction; the fold records only for whoever administers, never a name of a person", async t => {
  const {A, r} = await scenario(t, {after: []});
  r.at(at(T0, 18));
  const owner = (await r.me()).body;
  assert.deepEqual(owner.markets.map(m => m.market), [HF, R4], "the newest upload first, as before");
  assert.equal(owner.folds.length, 2);
  const text = JSON.stringify(owner.folds);
  for (const label of A.db.prepare("SELECT label FROM guild_members").all().map(row => row.label)) assert.ok(!text.includes(label));
  for (const code of [ANA.obs, ...ANA.aliases, BEA.obs, X, Y, W]) assert.ok(!text.includes(code));
  assert.ok(!JSON.stringify(A.db.prepare("SELECT value FROM guild_meta WHERE key LIKE 'fold:%'").all()).match(/Cuenta|a1000|b0000/));
  const member = (await r.get("/api/guild/me", {kind: "member", memberId: 2, keyId: 2})).body;
  assert.deepEqual([member.markets, member.folds, member.writesToday], [owner.markets, undefined, undefined]);
  const viewer = room(A, {env: {GUILD_VIEW_PIN: "1234"}}).at(at(T0, 18));
  const seen = (await viewer.get("/api/guild/me", {kind: "viewer", pin: true})).body;
  assert.deepEqual([seen.markets, seen.folds], [owner.markets, undefined]);
});

// ---------------------------------------------------------------------------------------------------------------
// The uploaders already on the members' PCs (pc_sync/hermandad.py accepted_progress, 0.6.0) find the answer's entry of
// each market by the name they sent, to learn which mates and items the panel skipped and send them again later. The
// shared fixture holds this code's real answers to uploads under old names; pc_sync/test_hermandad.py feeds them to the
// uploader. Both copies are the same bytes.
const UPLOADER = "fixtures/fold/sync-fold.json";
async function uploaderAnswers(t) {
  const watch = Object.values(G.WATCHLIST).flat().slice(0, 10), out = {};
  const ten = (obs, lo) => ({obs, items: watch.map(id => ({id, days: days(lo, T0 - 13, T0)}))});
  const one = {schema: 1, addon: "0.3.0", markets: [{market: R4, cut: null, deposits: [], items: [{...meta(2770), id: 2770, days: days(100, T0 - 2, T0), points: []}]}]};
  const cases = [
    // CUOTA: a small write budget (1000 rows, 750 for mates): the second mate of «Forever» does not fit today.
    ["cuota", {GUILD_WRITE_ROWS_PER_DAY: "1000"}, [], relay(market(FV, {ids: watch, self: {obs: "a2000001", items: [{id: watch[0], days: days(60, T0 - 1, T0)}]},
      mates: [ten(X, 50), ten(Y, 55)]}))],
    // The item cap: the market already holds its 139 extras; one more arrives under «Forever».
    ["cap", {}, [legacy(R4, {items: Array.from({length: 139}, (_, i) => ({id: 900001 + i, days: days(100, T0 - 1, T0)}))})],
      relay(market(FV, {ids: [950000], self: {obs: "a2000001", items: [{id: 950000, days: days(7, T0 - 5, T0)}]}}))],
    // Two names in one upload, stored together: only the name a skipped mate came under lists it.
    ["two names", {GUILD_WRITE_ROWS_PER_DAY: "1000"}, [], relay(market(FV, {ids: watch, self: {obs: "a2000001", items: [{id: watch[0], days: days(60, T0 - 1, T0)}]},
      mates: [ten(X, 50), ten(Y, 55)]}), market(R4, {ids: [watch[1]], mates: [{obs: W, items: [{id: watch[1], days: days(70, T0, T0)}]}]}))]
  ];
  for (const [name, env, before, posted] of cases) {
    const r = room(sqliteContext(), {env}).at(at(T0, 9));
    t.after(() => r.db.close());
    seed(r.db, 2);
    for (const body of [one, ...before]) assert.equal((await r.sync(1, body)).status, 200);
    const answer = await r.at(at(T0, 10)).sync(2, posted);
    assert.equal(answer.status, 200, JSON.stringify(answer.body));
    out[name] = {posted, markets: answer.body.markets};
  }
  return out;
}

test("the sync answer keeps the name each market was sent with, so the uploaders on the PCs still learn what was skipped", async t => {
  const shared = fs.readFileSync(new URL("../pc_sync/" + UPLOADER, import.meta.url));
  assert.deepEqual(fs.readFileSync(new URL("./" + UPLOADER, import.meta.url)), shared, "both copies are the same bytes");
  const fixture = JSON.parse(shared.toString("utf8")), answers = await uploaderAnswers(t);
  assert.deepEqual(answers, fixture.cases);
  const [cuota] = answers.cuota.markets, [cap] = answers.cap.markets, [forever, realm4] = answers["two names"].markets;
  assert.deepEqual([cuota.market, cuota.storedIn, cuota.skippedObservers], [FV, R4, [{obs: Y, reason: "CUOTA"}]]);
  assert.deepEqual([cap.market, cap.storedIn, cap.skippedItems], [FV, R4, [950000]]);
  assert.deepEqual([forever.market, forever.storedIn, forever.skippedObservers], [FV, R4, [{obs: Y, reason: "CUOTA"}]]);
  assert.deepEqual([realm4.market, realm4.storedIn, realm4.skippedObservers], [R4, undefined, []], "the mate sent under Realm4 was stored");
  assert.deepEqual([forever.observers, forever.days], [realm4.observers, realm4.days], "the counts of the market they were stored in together");
});
