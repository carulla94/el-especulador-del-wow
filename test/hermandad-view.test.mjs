/** The guild panel (public/hermandad.*): its pure builders (money as g/s/c, charts, CSV, filters, banners, the flip
 * calculator), the static page contract (CSP-safe, ids, 12 px minimum, theme tokens), how the worker serves it, and
 * the builders against the real GuildMarket answers (worker -> Durable Object -> node:sqlite). */
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {fileURLToPath} from "node:url";
import {execFileSync} from "node:child_process";
import crypto from "node:crypto";
import {DatabaseSync} from "node:sqlite";
import * as E from "../src/especular.mjs";
import worker, {Portfolio} from "../src/worker.mjs";
import {GuildMarket, GuildStore, goldCell, pctCell, textCell, WATCHLIST} from "../src/guild.mjs";
import * as H from "../public/hermandad.js";
import {buildTiming} from "../src/timing.mjs";

H.setEspecular(E);
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = name => fs.readFileSync(path.join(root, name), "utf8");
const BASE = "https://especulador.test";
const PASSWORD = "test-only-owner-password-47-strong";
const MARKET = "Grito de Guerra-Alliance";
// Response.text() drops a leading BOM; the CSV exports must keep it.
const bytesText = async response => new TextDecoder("utf-8", {ignoreBOM: true}).decode(await response.arrayBuffer());
const at = (d, hour = 12, minute = 0) => E.DAY0 + d * 86400 + hour * 3600 + minute * 60;
function rng(seed) {
  return () => { seed |= 0; seed = seed + 0x6D2B79F5 | 0; let x = Math.imul(seed ^ seed >>> 15, 1 | seed); x = x + Math.imul(x ^ x >>> 7, 61 | x) ^ x; return ((x ^ x >>> 14) >>> 0) / 4294967296; };
}
const svgText = node => H.toSVGString(node);
const fontSizes = markup => [...markup.matchAll(/font-size="([\d.]+)"/g)].map(m => Number(m[1]));

// ---- money --------------------------------------------------------------------------------------------------
test("formatGSC writes integer copper as WoW gold, silver and copper", () => {
  const cases = [[0, "0c"], [7, "7c"], [100, "1s"], [105, "1s 5c"], [8216, "82s 16c"], [10000, "1g"], [10001, "1g 1c"],
    [123456, "12g 34s 56c"], [99990000, "9999g"], [100000000, "10.000g"], [1234567890, "123.456g 78s 90c"], [-56, "−56c"], [-123456, "−12g 34s 56c"]];
  for (const [copper, text] of cases) assert.equal(H.formatGSC(copper), text, String(copper));
  for (const bad of [null, undefined, NaN, 1.5, "12", Infinity, 2 ** 60]) assert.equal(H.formatGSC(bad), "—");
  assert.equal(H.formatGSC(null, ""), "");
  assert.deepEqual(H.gscParts(8216), {negative: false, parts: [{value: "82", unit: "s"}, {value: "16", unit: "c"}]});
  assert.equal(H.gscParts(0.5), null);
});

test("parseGSC reads what players type and round-trips every formatted amount", () => {
  const cases = [["12g 34s 56c", 123456], ["12G 34S 56C", 123456], ["1o 20p", 12000], ["12 g 3 s", 120300], ["75s", 7500], ["3c", 3],
    ["150s", 15000], ["1,25", 12500], ["1.5", 15000], ["100", 1000000], ["0", 0], ["0,0001", 1], ["  2g  ", 20000],
    // Spanish thousands, as the panel itself writes gold: a point before exactly three digits groups thousands.
    ["1.000", 10000000], ["1.000g", 10000000], ["10.000g", 100000000], ["12.345g 67s 89c", 123456789], ["2.500g 30s", 25003000],
    ["1.000,5", 10005000], ["1.000.000", 10000000000], ["0.500", 5000], ["1.2500", 12500], ["1.25", 12500]];
  for (const [text, copper] of cases) assert.equal(H.parseGSC(text), copper, text);
  for (const bad of ["", "   ", null, undefined, "12x", "1g 2g", "g", "-5", "1,23456", "1g 20", "1.234.5", "12.34.567", "1,000.5", "5 %", "1g20s"]) {
    assert.equal(H.parseGSC(bad), null, String(bad));
  }
  const random = rng(42);
  for (const copper of [0, 1, 99, 9999, 10000, 99999999, 100000000, 999999999, 1000000000, 123456789012]) {
    assert.equal(H.parseGSC(H.formatGSC(copper)), copper, H.formatGSC(copper));
  }
  for (let i = 0; i < 5000; i++) {
    const copper = Math.floor(random() * 1e9);
    assert.equal(H.parseGSC(H.formatGSC(copper)), copper, H.formatGSC(copper));
  }
});

test("the calculator reads a Spanish budget of 1.000 as a thousand gold, like 1000g", () => {
  const detail = {item: {vendor: 0}, baseline: {Rs: 20000, Q: 400}, budget: 0};
  const inputs = budget => ({units: "40", buy: "1g", resale: "2g", cut: "5", deposit: "", budget});
  const reference = H.calculatorFlip(detail, inputs("1000g"));
  assert.equal(reference.result.capBudget, 2500000, "25 % of 1000 gold");
  for (const budget of ["1.000", "1.000g", "1000"]) assert.deepEqual(H.calculatorFlip(detail, inputs(budget)), reference, budget);
  assert.deepEqual(H.calculatorFlip(detail, inputs(H.formatGSC(100000000))).opts.budget, 100000000, "the panel's own 10.000g");
  // Units take the same thousands point as the limit in their own message ("entre 1 y 10.000").
  const many = units => H.calculatorFlip(detail, {...inputs("1000g"), units});
  assert.deepEqual(many("1.000"), many("1000"));
  assert.deepEqual(many("10.000"), many("10000"));
  for (const bad of ["10.001", "1.00", "0.500", "100.000", "1,000"]) assert.match(many(bad).error ?? "", /^Unidades/, bad);
});

test("percentages, units, days and times use the shared rounding and Spanish forms", () => {
  for (const bp of [-12345, -1234, -55, -5, -4, 0, 4, 5, 55, 300, 1234, 99999]) assert.equal(H.formatPct(bp), E.texts.signedPct(bp) + " %");
  assert.equal(H.formatPct(-1234), "-12,3 %");
  assert.equal(H.formatPct(null), "—");
  assert.equal(H.formatUnits(1234), "1234 ud.");
  assert.equal(H.formatUnits(12345), "12.345 ud.");
  assert.equal(H.formatUnits(null), "—");
  assert.equal(H.dayLabel(E.LAUNCH), "mié 4 nov");
  assert.equal(H.dayLabel(E.LAUNCH + E.GUARD_DAYS), "mié 18 nov");
  assert.equal(H.dayLabel(2556, {weekday: false, year: true}), "31 dic 2026");
  assert.equal(H.dayLabel(2557), "vie 1 ene");
  for (let d = 2490; d < 2600; d++) assert.equal(H.dayLabel(d).split(" ")[0], ["lun", "mar", "mié", "jue", "vie", "sáb", "dom"][E.weekdayOf(d)]);
  const now = Date.parse("2026-12-01T19:30:00Z");
  const ago = s => new Date(now - s * 1000).toISOString();
  assert.deepEqual([0, 59, 60, 3599, 3600, 7200, 86399, 86400, 172800].map(s => H.relativeTime(ago(s), now)),
    ["hace un momento", "hace un momento", "hace 1 min", "hace 59 min", "hace 1 h", "hace 2 h", "hace 23 h", "hace 1 día", "hace 2 días"]);
  assert.equal(H.relativeTime(new Date(now + 60000).toISOString(), now), "hace un momento");
  assert.equal(H.relativeTime(null, now), null);
  assert.equal(H.formatWhen("2026-12-01T18:05:00Z", now, "Europe/Madrid"), "hoy 19:05");
  assert.equal(H.formatWhen("2026-11-30T21:40:00Z", now, "Europe/Madrid"), "ayer 22:40");
  assert.equal(H.formatWhen("2026-11-03T20:40:00Z", now, "Europe/Madrid"), "3 nov 21:40");
  assert.equal(H.formatWhen(null, now), "—");
});

test("the freshness strip reads like '4 miembros · último envío hace 2 h · día 12 desde el lanzamiento'", () => {
  const now = Date.parse("2026-11-15T20:00:00Z");
  const two = new Date(now - 2 * 3600 * 1000).toISOString();
  assert.equal(H.freshnessLine({contributors: 4, lastUploadAt: two}, 12, now), "4 miembros · último envío hace 2 h · día 12 desde el lanzamiento");
  assert.equal(H.freshnessLine({contributors: 1, lastUploadAt: two}, 1, now), "1 miembro · último envío hace 2 h · día 1 desde el lanzamiento");
  assert.equal(H.freshnessLine({contributors: 0, lastUploadAt: null}, 0, now), "ningún envío en 14 días · el lanzamiento es mañana");
  assert.equal(H.freshnessLine(null, -2, now), "ningún envío en 14 días · faltan 3 días para el lanzamiento");
});

// ---- charts -------------------------------------------------------------------------------------------------
test("sparklinePath: empty, one point, gaps, flat and 60 points", () => {
  assert.deepEqual(H.sparklinePath([]), {d: "", points: [], last: null, min: null, max: null});
  assert.equal(H.sparklinePath([null, null]).d, "");
  assert.equal(H.sparklinePath(undefined).d, "");
  const one = H.sparklinePath([500], {width: 96, height: 24});
  assert.equal(one.d, "M48 12l0 0", "a lone value is a dot in the middle");
  const flat = H.sparklinePath([7, 7, 7], {width: 96, height: 24});
  assert.ok(flat.points.every(p => p.y === 12));
  const gaps = H.sparklinePath([1, 2, null, 4, 5, null, null, 8]);
  assert.equal((gaps.d.match(/M/g) || []).length, 3, "each run of values starts a new segment");
  assert.ok(gaps.d.endsWith("l0 0"), "the isolated last value is drawn as a dot");
  const random = rng(7), values = Array.from({length: 60}, () => 1000 + Math.floor(random() * 9000));
  const geo = H.sparklinePath(values, {width: 300, height: 40, pad: 3});
  assert.equal(geo.points.length, 60);
  assert.equal(geo.points[0].x, 3);
  assert.equal(geo.points[59].x, 297);
  for (let i = 1; i < 60; i++) assert.ok(geo.points[i].x > geo.points[i - 1].x);
  assert.ok(geo.points.every(p => p.y >= 3 && p.y <= 37));
  const lowest = geo.points.find(p => p.v === geo.min), highest = geo.points.find(p => p.v === geo.max);
  assert.equal(lowest.y, 37);
  assert.equal(highest.y, 3);
  assert.doesNotMatch(geo.d, /NaN|Infinity/);
  const markup = svgText(H.sparklineSVG([100, 200, null, 300]));
  assert.match(markup, /^<svg class="spark"/);
  assert.match(markup, /aria-label="28 días: entre 1s y 3s"/);
  assert.match(svgText(H.sparklineSVG([null])), /sin datos/);
});

function days60(T, {gapAt = null, dumpAt = null} = {}) {
  const out = [], random = rng(3);
  for (let d = T - 59; d <= T; d++) {
    if (d === gapAt) continue;
    const v = 10000 + Math.floor((random() - 0.5) * 600);
    const lo = d === dumpAt ? 6000 : v - 150, hi = v + 250;
    out.push({d, v, lo, hi, qty: 300, obs: 3, members: ["Ana", "Bruno", "Carla"]});
  }
  return out;
}

test("bandChartSVG draws the low-high band, the day value, normal and chollo lines and dump dots", () => {
  assert.equal(H.bandChartSVG({days: [], from: 1, to: 60}), null);
  const T = 2530, days = days60(T, {gapAt: T - 20, dumpAt: T - 5});
  const chart = H.bandChartSVG({days, from: T - 59, to: T, N: 10000, dumpLine: 8000, markers: [T - 5, T - 20], price: 6100, width: 640, height: 260});
  const markup = svgText(chart.node);
  assert.doesNotMatch(markup, /NaN|Infinity|undefined/);
  assert.equal((markup.match(/<path d="M[^"]*Z" fill="#c98500" fill-opacity="0.18">/g) || []).length, 2, "the gap splits the band in two");
  const line = /class="value-line" d="([^"]+)"/.exec(markup)[1];
  assert.equal((line.match(/M/g) || []).length, 2, "and the value line too");
  assert.match(markup, /class="normal-line"/);
  assert.match(markup, /class="dump-line"[^>]*stroke-dasharray="6 4"/);
  assert.equal((markup.match(/<circle cx="[\d.]+" cy="[\d.]+" r="4.5"/g) || []).length, 1, "a marker only on a day with data");
  assert.match(markup, /class="today-price"/);
  assert.ok(fontSizes(markup).length > 0 && fontSizes(markup).every(size => size >= 12));
  for (const [, label] of markup.matchAll(/<text[^>]*>([^<]+)<\/text>/g)) assert.match(label, /^(?:−?(?:[\d.]+g)?(?: ?\d+s)?(?: ?\d+c)?|\d{1,2} [a-z]{3})$/, label);
  const {x0, x1, y0, y1, x, y} = chart.layout;
  assert.equal(x(T - 59), x0);
  assert.equal(x(T), x1);
  assert.ok(y(6000) > y(10000) && y(10000) > y0 && y(6000) < y1);
  assert.match(markup, /aria-label="Precio diario de 7 oct a 5 dic: 59 días con datos, normal 1g\."/);
  const narrow = svgText(H.bandChartSVG({days, from: T - 59, to: T, width: 340, height: 220}).node);
  assert.ok((narrow.match(/class="x-labels"/g) || []).length === 1);
  assert.ok([...narrow.matchAll(/<text x="[\d.]+" y="214">/g)].length <= 5, "fewer date labels on a phone");
  const single = H.bandChartSVG({days: [{d: T, v: 100, lo: 90, hi: 110}], from: T - 59, to: T});
  assert.match(svgText(single.node), /<rect x="[\d.]+" y="[\d.]+" width="4"/);
  assert.equal(H.niceTicks(0, 10000, 4).join(), "0,2000,4000,6000,8000,10000");
  assert.equal(H.niceTicks(1000, 1900, 4).join(), "1000,1200,1400,1600,1800");
  assert.deepEqual(H.niceTicks(NaN, 1), []);
});

test("dumpDays marks the days at or below the chollo line of their own 14-day baseline", () => {
  const T = 2540, series = {};
  for (let d = T - 40; d <= T; d++) series[d] = {v: 10000, lo: 9900, hi: 10100};
  series[T - 3] = {v: 9800, lo: 7000, hi: 10100};
  series[T - 1] = {v: 9900, lo: 8400, hi: 10100};
  const marks = H.dumpDays(series, T - 30, T);
  assert.deepEqual(marks, [T - 3]);
  const line = E.assess(E.baseline(series, T - 1, {cloud: true}), 1, T - 1).dumpLine;
  assert.deepEqual(H.dumpDays({...series, [T - 1]: {v: 9900, lo: line, hi: 10100}}, T - 1, T - 1), [T - 1], "exactly on the line counts");
  assert.deepEqual(H.dumpDays({...series, [T - 1]: {v: 9900, lo: line + 1, hi: 10100}}, T - 1, T - 1), []);
  const a = E.assess(E.baseline(series, T - 3, {cloud: true}), 7000, T - 3);
  assert.ok(7000 <= a.dumpLine && 8400 > E.assess(E.baseline(series, T - 1, {cloud: true}), 8400, T - 1).dumpLine);
  assert.deepEqual(H.dumpDays({}, 1, 10), []);
});

test("weekdayBars stays hidden until the pattern qualifies and then draws seven bars", () => {
  const hidden = H.weekdayBars({shown: false, e: [0, 0, 0, 0, 0, 0, 0], missingWeeks: 2, text: "Faltan 2 semanas de datos para buscar patrones por día de la semana."});
  assert.deepEqual([hidden.shown, hidden.node, hidden.bars], [false, null, []]);
  assert.match(hidden.text, /^Faltan 2 semanas/);
  assert.equal(H.weekdayBars(null).shown, false);
  const w = {shown: true, e: [-70, -1470, 10, 0, 60, -60, 80], counts: [8, 8, 8, 7, 8, 8, 8], cheapest: 1, dearest: 6, text: "Patrón probable: el martes…"};
  const shown = H.weekdayBars(w, {width: 420, height: 160});
  assert.equal(shown.shown, true);
  assert.equal(shown.bars.length, 7);
  assert.deepEqual(shown.bars.map(b => b.short), ["lun", "mar", "mié", "jue", "vie", "sáb", "dom"]);
  const markup = svgText(shown.node);
  assert.match(markup, /width="420" height="160"/, "drawn at its real size, so text stays 12 px");
  assert.ok(fontSizes(markup).every(size => size >= 12));
  assert.equal((markup.match(/<path /g) || []).length, 6, "a zero bar is a flat mark, not a path");
  assert.equal((markup.match(/fill="#3987e5"/g) || []).length, 3, "cheaper days below the line in blue");
  assert.equal((markup.match(/fill="#e66767"/g) || []).length, 3);
  const labels = [...markup.matchAll(/<text x="[\d.]+" y="([\d.]+)">([^<]+)<\/text>/g)].map(m => [Number(m[1]), m[2]]);
  const values = labels.filter(([, t]) => /%$/.test(t));
  assert.deepEqual(values.map(([, t]) => t), ["-14,7 %", "+0,8 %"], "only the cheapest and dearest are labelled");
  for (const [yy] of values) assert.ok(yy < 160 - 20, "value labels never reach the weekday names");
  assert.match(markup, /<path d="[^"]+" fill="#3987e5"><title>martes: -14,7 % frente a su semana · 8 semanas<\/title>/, "the cheap day is blue");
  assert.match(markup, /<path d="[^"]+" fill="#e66767"><title>domingo: \+0,8 %/, "a dearer day is red");
});

// ---- CSV ----------------------------------------------------------------------------------------------------
test("csvRows writes Spanish Excel CSV with the same cells as the server", () => {
  const text = H.csvRows([{label: "Objeto", kind: "text", value: r => r.name}, {label: "Valor (oro)", kind: "gold", value: r => r.v},
    {label: "Δ7d (%)", kind: "pct", value: r => r.d}, {label: "ID", kind: "int", value: r => r.id}],
  [{name: "Paño rúnico", v: 12345, d: -1234, id: 14047}, {name: '=HYPERLINK("x");b', v: null, d: null, id: null}, {name: "-5", v: 10000, d: 50, id: 1}]);
  assert.ok(text.startsWith("\uFEFFObjeto;Valor (oro);Δ7d (%);ID\r\n"));
  assert.ok(text.endsWith("\r\n"));
  assert.deepEqual(text.slice(1).split("\r\n"), ["Objeto;Valor (oro);Δ7d (%);ID", "Paño rúnico;1,2345;-12,34;14047", `"'=HYPERLINK(""x"");b";;;`, "'-5;1;0,5;1", ""]);
  const random = rng(11);
  for (let i = 0; i < 3000; i++) {
    const n = Math.floor((random() - 0.5) * 2e9);
    assert.equal(H.csvGold(n), goldCell(n));
    assert.equal(H.csvPct(n % 100000), pctCell(n % 100000));
  }
  for (const value of [null, undefined, "", "a;b", 'a"b', "a\nb", "=1+1", "+1", "-1", "@SUM", "\tx", "\rx", "normal", 12, "Ñandú"]) {
    assert.equal(H.csvText(value), textCell(value), String(value));
  }
  assert.equal(H.csvGold(1.5), "");
});

// ---- table filters, banners and empty states --------------------------------------------------------------------
const ITEMS = [
  {id: 3, name: "Paño rúnico", cat: "tela", N: 12000, d7: -500, price: {lo: 9000}, conf: "ALTA", verdict: "CHOLLO", members: 3, n: 14},
  {id: 1, name: "Mineral de cobre", cat: "metal", N: 2500, d7: null, price: null, conf: "MEDIA", verdict: "SIN_PRECIO", members: 2, n: 12},
  {id: 2, name: "Ópalo grande", cat: "gema", N: null, d7: 300, price: {lo: 70000}, conf: null, verdict: "SIN_DATOS", members: 1, n: 3},
  {id: 4, name: "Frasco de los titanes", cat: "frasco", N: 900000, d7: 900, price: {lo: 1300000}, conf: "BAJA", verdict: "CARO", members: 3, n: 9}];
test("filterItems, sortItems and groupByCategory", () => {
  assert.deepEqual(H.filterItems(ITEMS, {q: "paño"}).map(e => e.id), [3]);
  assert.deepEqual(H.filterItems(ITEMS, {q: "ÓPALO"}).map(e => e.id), [2]);
  assert.deepEqual(H.filterItems(ITEMS, {q: "4"}).map(e => e.id), [4], "an exact ID matches");
  assert.deepEqual(H.filterItems(ITEMS, {cat: "metal"}).map(e => e.id), [1]);
  assert.deepEqual(H.filterItems(ITEMS, {show: "chollos"}).map(e => e.id), [3]);
  assert.deepEqual(H.filterItems(ITEMS, {show: "caros"}).map(e => e.id), [4]);
  assert.deepEqual(H.filterItems(ITEMS, {show: "precio"}).map(e => e.id), [3, 2, 4]);
  assert.deepEqual(H.filterItems(ITEMS, {conf: "media"}).map(e => e.id), [3, 1]);
  assert.deepEqual(H.filterItems(ITEMS, {conf: "alta"}).map(e => e.id), [3]);
  assert.deepEqual(H.sortItems(ITEMS, {key: "d7", dir: "asc"}).map(e => e.id), [3, 2, 4, 1], "unknown values go last");
  assert.deepEqual(H.sortItems(ITEMS, {key: "d7", dir: "desc"}).map(e => e.id), [4, 2, 3, 1], "in both directions");
  assert.deepEqual(H.sortItems(ITEMS, {key: "hoy", dir: "desc"}).map(e => e.id), [4, 2, 3, 1]);
  assert.deepEqual(H.sortItems(ITEMS, {key: "name"}).map(e => e.id), [4, 1, 2, 3], "Spanish collation puts Ó with O");
  assert.deepEqual(H.sortItems(ITEMS, {key: "conf", dir: "desc"}).map(e => e.id), [3, 1, 4, 2]);
  assert.deepEqual(H.sortItems(ITEMS, {key: "verdict"}).map(e => e.id), [3, 4, 1, 2]);
  assert.deepEqual(H.sortItems(ITEMS, {key: ""}).map(e => e.id), [3, 1, 2, 4], "no key keeps the server order");
  assert.deepEqual(H.sortItems(ITEMS, {key: "members", dir: "desc"}).map(e => e.id), [3, 4, 1, 2], "ties keep the ID order in both directions");
  assert.deepEqual(H.sortItems(ITEMS, {key: "members", dir: "asc"}).map(e => e.id), [2, 1, 3, 4]);
  assert.deepEqual(H.sortItems([...ITEMS].reverse(), {key: "members", dir: "desc"}).map(e => e.id), [3, 4, 1, 2], "whatever the input order");
  assert.deepEqual(H.groupByCategory(ITEMS).map(g => g.cat), ["metal", "gema", "tela", "frasco"]);
  assert.deepEqual(H.CATEGORY_ORDER, E.CATEGORIES);
});

const item = (over = {}) => ({id: 1, n: 14, N: 10000, status: "OK", trend: "estable", trendBp: 0, price: {lo: 9000}, ...over});
test("marketBanners and cholloEmptyText explain the launch, learning and a falling market", () => {
  assert.deepEqual(H.marketBanners({phase: "antes", banner: "WoW Forever abre el 4 de noviembre: todavía no hay precios de la hermandad.", items: []}).map(b => b.kind), ["before"]);
  const launch = H.marketBanners({phase: "proteccion", banner: E.texts.GUARD, items: [item({n: 6, N: null, status: "SIN_DATOS", trend: null}), item({n: 4, N: null, status: "SIN_DATOS", trend: null})]});
  assert.deepEqual(launch.map(b => [b.kind, b.title, b.text]), [
    ["guard", "Protección de lanzamiento", "Sin compras especulativas hasta el 18-nov."],
    ["learning", "Aprendiendo precios", "6 de 7 días con datos. Hasta tener 7 no hay precio normal, chollos ni balances."]]);
  const falling = [item({trend: "bajando", trendBp: -1500}), item({trend: "bajando", trendBp: -1200}), item({trend: "bajando", trendBp: -1100}),
    ...Array.from({length: 6}, () => item())];
  const banners = H.marketBanners({phase: "normal", banner: null, items: falling});
  assert.deepEqual(banners.map(b => b.kind), ["falling"]);
  assert.equal(banners[0].text, "3 de 9 objetos con precio normal han caído más de un 10 % en una semana (mediana -12 %). Vende pronto lo que farmees; no compres para revender.");
  assert.deepEqual(H.marketBanners({phase: "normal", items: [...falling, item()]}), [], "under a third does not call the whole market falling");
  assert.deepEqual(H.marketBanners({phase: "normal", items: falling.slice(0, 2)}), [], "nor do two items");
  assert.deepEqual(H.marketBanners({phase: "normal", items: [item({trend: "subiendo"}), item({trend: "subiendo"}), item({trend: "subiendo"}), item()]}).map(b => b.kind), ["rising"]);
  assert.deepEqual(H.marketBanners({phase: "normal", items: [item({n: 5, N: null, status: "SIN_DATOS", trend: null}), item()]}), [], "learning only while no item has a normal price");
  assert.match(H.cholloEmptyText({phase: "proteccion", items: []}), /^Protección de lanzamiento: hasta el 18 de noviembre/);
  assert.match(H.cholloEmptyText({phase: "normal", items: [item({n: 5, N: null, status: "SIN_DATOS"})]}), /^Aprendiendo precios: hacen falta 7 días con datos \(de momento 5 días\)\.$/);
  assert.match(H.cholloEmptyText({phase: "normal", items: [item({price: null})]}), /^Hoy todavía nadie ha escaneado/);
  assert.match(H.cholloEmptyText({phase: "normal", items: falling}), /^El mercado está bajando/);
  assert.match(H.cholloEmptyText({phase: "normal", items: [item()]}), /^Hoy nadie de la hermandad ha visto/);
  assert.match(H.cholloEmptyText({phase: "normal", items: []}), /^Todavía no hay objetos/);
});

// ---- flip calculator ------------------------------------------------------------------------------------------
test("calculatorFlip runs especular.flip on typed amounts (worked example of the vectors)", () => {
  const detail = {item: {vendor: 0}, baseline: {Rs: 10000, Q: 400}};
  const inputs = {units: "100", buy: "60s", resale: "1g", cut: "5", deposit: "50c", budget: "200g"};
  const {result, opts} = H.calculatorFlip(detail, inputs);
  assert.deepEqual(opts, {cutBp: 500, D: 50, vendor: 0, budget: 2000000});
  assert.deepEqual(result, E.flip({Rs: 10000, Q: 400}, [[6000, 100]], opts));
  // 83 units: the per-item budget (25 % of 200g = 50g) buys 83 at 60s; cost 498000 + 83 lost deposits of 50c.
  assert.deepEqual([result.netUnit, result.maxBuy, result.capLiq, result.capBudget, result.units, result.cost, result.profit, result.avgIn, result.breakEven],
    [9499, 8216, 100, 500000, 83, 498000, 286267, 6050, 6370]);
  assert.equal(H.calculatorFlip(detail, {...inputs, cut: "15"}).result.maxBuy, 7346);
  assert.equal(H.calculatorFlip(detail, {...inputs, cut: "5,5"}).opts.cutBp, 550);
  const resale = H.calculatorFlip(detail, {...inputs, resale: "1g 50s"}).result;
  assert.deepEqual([resale.Rs, resale.netUnit, resale.maxBuy], [15000, 14249, 12346], "the typed resale replaces the guild's");
  assert.equal(H.calculatorFlip(detail, {...inputs, units: "5000", budget: "100000g"}).result.units, 100, "up to 10.000 units, then the liquidity cap");
  const estimated = H.calculatorFlip({item: {vendor: 2000}, baseline: {Rs: 10000}}, {...inputs, deposit: ""}).result;
  assert.deepEqual([estimated.D, estimated.depositEstimated], [1200, true]);
  assert.equal(E.texts.flip(result, H.formatGSC), "Compra 83× a 82s 16c como máximo; no revendas por debajo de 63s 70c; objetivo 1g; ganancia ≈ 28g 62s 67c tras la comisión y un depósito perdido");
  const errors = [[{units: "0"}, /^Unidades/], [{units: "1,5"}, /^Unidades/], [{units: "10001"}, /^Unidades/], [{buy: ""}, /^Precio de compra/],
    [{buy: "1x"}, /^Precio de compra/], [{resale: "0"}, /^Precio de reventa/], [{cut: "100"}, /^Comisión/], [{cut: "-1"}, /^Comisión/],
    [{deposit: "abc"}, /^Depósito/], [{budget: "0"}, /^Presupuesto/]];
  for (const [change, message] of errors) assert.match(H.calculatorFlip(detail, {...inputs, ...change}).error, message, JSON.stringify(change));
});

// ---- static page contract ---------------------------------------------------------------------------------------
// ---- Qué compensa -----------------------------------------------------------------------------------------------
const marketOf = (items, extra = {}) => ({phase: "normal", cutBp: 500, budget: E.BUDGET, items, ...extra});
const stock = (id, fields = {}) => ({id, name: `Objeto ${id}`, cat: "metal", vendor: 0, deposit: {D: 0}, verdict: "NORMAL", trend: "estable", ...fields});
const today = (lo, qty5 = 50) => ({lo, qty5});

test("the gathering and smelting tables are the addon's, and the watchlist prices all of them", () => {
  const lua = read("addon/OroHermandad/Data.lua");
  const pairs = text => [...text.matchAll(/\{(\d+),\s*([\d.]+)\}/g)].map(m => [Number(m[1]), Number(m[2])]);
  const between = (from, to) => { const start = lua.indexOf(from); return lua.slice(start, lua.indexOf(to, start)); };
  const nodes = (prof, next) => [...between(`  ${prof} = {`, next).matchAll(/\{key = "(\w+)",\s*skill = (\d+),(?:\s*note = "([^"]*)",)?\s*level = \{(\d+), (\d+)\},(\s*rare = true,)?\s*items = \{(.*?)\},\s*zones = "([^"]*)"\}/gs)]
    .map(m => ({prof, key: m[1], skill: Number(m[2]), ...(m[3] ? {note: m[3]} : {}), level: [Number(m[4]), Number(m[5])], ...(m[6] ? {rare: true} : {}), items: pairs(m[7]), zones: m[8]}));
  const cloth = [...between("Data.CLOTH = {", "Fundición").matchAll(/\{item = (\d+),\s*minLevel = (\d+),\s*maxLevel = (\d+),\s*mobs = "([^"]*)"\}/g)]
    .map(m => ({prof: "cloth", key: m[1], skill: 1, level: [Number(m[2]), Number(m[3])], items: [[Number(m[1]), 1]], zones: m[4]}));
  const parsed = [...nodes("mining", "  herbalism = {"), ...nodes("herbalism", "  skinning = {"), ...nodes("skinning", "Data.CLOTH = {"), ...cloth];
  assert.equal(parsed.length, 47);
  assert.deepEqual(parsed, [...H.GATHER]);
  const smelt = [...between("Data.SMELT = {", "-- Barra").matchAll(/\{product = (\d+),\s*qty = (\d+),\s*skill = (\d+),\s*reagents = \{((?:\{\d+, \d+\}(?:, )?)+)\}\}/g)]
    .map(m => ({product: Number(m[1]), qty: Number(m[2]), skill: Number(m[3]), reagents: pairs(m[4])}));
  assert.equal(smelt.length, 10);
  assert.deepEqual(smelt, [...H.SMELT]);
  for (const [id, {buy}] of Object.entries(H.VENDOR_ITEMS)) assert.match(lua, new RegExp(`\\[${id}\\] = ${buy},`));
  const watched = new Set(Object.values(WATCHLIST).flat());
  for (const node of H.GATHER) for (const [id] of node.items) assert.ok(watched.has(id), `${node.key}: ${id}`);
  for (const recipe of H.SMELT) for (const id of [recipe.product, ...recipe.reagents.map(r => r[0])]) assert.ok(watched.has(id) || H.VENDOR_ITEMS[id], `${recipe.product}: ${id}`);
});

test("salePrice is the prudent resale, then today's lowest, then the last three days", () => {
  assert.deepEqual(H.salePrice(stock(1, {Rs: 900, price: today(700)})), {price: 900, source: "prudente"});
  assert.deepEqual(H.salePrice(stock(1, {price: today(700), spark: [1, 2]})), {price: 700, source: "hoy"});
  assert.deepEqual(H.salePrice(stock(1, {spark: [500, 400, null, null]})), {price: 400, source: "reciente"});
  assert.equal(H.salePrice(stock(1, {spark: [500, null, null, null]})), null, "four days ago is too old");
  assert.equal(H.salePrice(undefined), null);
});

test("buyPrice is today's lowest, then the last three days, never the resale", () => {
  assert.deepEqual(H.buyPrice(stock(1, {Rs: 900, price: today(700, 12)})), {price: 700, source: "hoy", qty5: 12});
  assert.deepEqual(H.buyPrice(stock(1, {Rs: 900, spark: [500, 400, null]})), {price: 400, source: "reciente", qty5: null});
  assert.equal(H.buyPrice(stock(1, {Rs: 900, spark: [500, null, null, null]})), null, "four days ago is too old");
  assert.equal(H.buyPrice(undefined), null);
});

test("farmRows values every material of a node after the cut, like the addon's routes", () => {
  const items = [stock(3858, {name: "Mineral de mitril", Rs: 10000, conf: "ALTA", confLabel: "Fiable", d7: -120, Q: 300}), stock(7912, {name: "Piedra sólida", Rs: 1000}),
    stock(2770, {name: "Mineral de cobre", price: today(100)}), stock(2835, {name: "Piedra basta", price: today(1000)}),
    stock(13468, {name: "Loto negro", Rs: 3000000}), stock(14047, {name: "Paño rúnico", Rs: 5000}), stock(13463, {name: "Hojasueño", Rs: 20000})];
  const {rows, unpriced} = H.farmRows(marketOf(items));
  assert.deepEqual(rows.map(r => r.key), ["dreamfoil", "mithril", "copper"], "best first; rare nodes and cloth stay out");
  const mithril = rows[1];
  assert.equal(mithril.value, 2 * 9500 + 380, "2 × 95 % of 1g and 0,4 × 95 % of 10s");
  assert.deepEqual(mithril.parts.map(p => [p.id, p.net, p.value]), [[3858, 9500, 19000], [7912, 950, 380]]);
  assert.equal(mithril.unpricedParts, 3);
  assert.equal(mithril.source, "prudente");
  assert.equal(mithril.per, "veta");
  assert.equal(mithril.label, "Minería");
  assert.equal(rows[2].value, 2 * 95 + 427, "0,45 × 950 keeps its exact thousandths and rounds down at the end");
  assert.equal(rows[2].source, "hoy");
  assert.equal(unpriced, H.GATHER.filter(n => n.prof !== "cloth" && !n.rare).length - 3);
  assert.equal(H.partsText(mithril), "2 × Mineral de mitril");
  assert.equal(H.partsText(mithril, {all: true}), "2 × Mineral de mitril · 0,4 × Piedra sólida");
  assert.deepEqual(H.farmRows(marketOf(items), {skill: 174}).rows.map(r => r.key), ["copper"]);
  assert.deepEqual(H.farmRows(marketOf(items), {prof: "herbalism", rare: true}).rows.map(r => r.key), ["blacklotus", "dreamfoil"]);
  assert.deepEqual(H.farmRows(marketOf(items), {prof: "cloth"}).rows.map(r => [r.key, r.value, r.per]), [["14047", 4750, "unidad"]]);
  assert.equal(H.farmRows(marketOf(items, {cutBp: 0}), {prof: "cloth"}).rows[0].value, 5000, "the learned cut counts");
});

test("resaleRows only says buy for a chollo that pays, and the budget limits it", () => {
  const chollo = stock(1, {name: "Chollo", verdict: "CHOLLO", Rs: 10000, Q: 400, price: today(5000, 100)});
  const cheap = stock(2, {name: "Barato, bajada", verdict: "BAJADA", Rs: 10000, Q: 400, price: today(5000, 100)});
  const near = stock(3, {name: "Cerca", Rs: 10000, Q: 400, price: today(8700, 100)}), far = stock(4, {name: "Lejos", Rs: 10000, Q: 400, price: today(12000, 100)});
  const silent = stock(5, {name: "Sin precio hoy", Rs: 10000}), learning = stock(6, {name: "Aprendiendo", price: today(100)});
  const rows = H.resaleRows(marketOf([far, silent, near, cheap, chollo, learning]));
  assert.deepEqual(rows.map(r => r.id), [1, 2, 3, 4, 5], "to buy first, then the nearest to paying, and no resale means no row");
  assert.deepEqual(rows.map(r => r.buy), [true, false, false, false, false]);
  const expected = E.flip({Rs: 10000, Q: 400}, null, {cutBp: 500, D: 0, vendor: 0, budget: E.BUDGET, p: 5000, q5: 100});
  assert.deepEqual(rows[0].flip, expected);
  assert.equal(rows[0].flip.units, 50, "25 % of a 100g budget at 50s");
  assert.equal(H.resaleRows(marketOf([chollo]), {budget: 10000000})[0].flip.units, 100, "1.000g: then what is on sale limits it");
  assert.equal(rows[0].gapBp, E.idiv(5000 * 10000, expected.maxBuy) - 10000);
  assert.ok(rows[2].gapBp > 0 && rows[3].gapBp > rows[2].gapBp);
  assert.equal(rows[4].gapBp, null);
  assert.equal(H.resaleRows(marketOf([stock(1, {verdict: "PROTECCION", Rs: 10000, Q: 400, price: today(5000, 100)})], {phase: "proteccion"}))[0].buy, false);
});

test("smeltRows buys the reagents today and sells the bar under the rules of a purchase to resell", () => {
  const mithril = () => [stock(3858, {name: "Mineral de mitril", price: today(1000)}), stock(3860, {name: "Lingote de mitril", Rs: 2000, Q: 400, deposit: {D: 100}})];
  const [row] = H.smeltRows(marketOf(mithril())).rows;
  assert.equal(row.unitCost, 1000);
  const f = E.flip({Rs: 2000, Q: 400}, [[1000, 50]], {cutBp: 500, D: 100, vendor: 0, budget: E.BUDGET});
  assert.deepEqual(row.flip, f);
  assert.deepEqual([f.netUnit, f.risk, f.units, f.profit, f.accept], [1899, 100, 50, 39950, true]);
  assert.deepEqual([row.unitProfit, row.marginBp, row.pays, row.label], [799, 7263, true, "Compensa"]);
  const lose = H.smeltRows(marketOf([stock(3858, {price: today(3000)}), stock(3860, {Rs: 2000, Q: 400, deposit: {D: 100}})])).rows[0];
  assert.deepEqual([lose.unitProfit, lose.pays, lose.label], [-1201, false, "No compensa"]);
  assert.equal(H.smeltRows(marketOf(mithril(), {phase: "proteccion"})).rows[0].label, "Orientativo", "no buying advice during the launch guard");
  const falling = [stock(3858, {price: today(1000)}), stock(3860, {Rs: 2000, Q: 400, deposit: {D: 100}, trend: "bajando"})];
  assert.deepEqual([H.smeltRows(marketOf(falling)).rows[0].pays, H.smeltRows(marketOf(falling)).rows[0].label], [false, "Mercado bajando"]);
  const early = [stock(3858, {price: today(1000)}), stock(3860, {price: today(2000)})];
  assert.deepEqual([H.smeltRows(marketOf(early)).rows[0].source, H.smeltRows(marketOf(early)).rows[0].label], ["hoy", "Orientativo"], "without a normal price it never pays");
  // Coal comes from the merchant, unless the auction house is cheaper; two bars per craft share the cost, rounded up.
  const steel = H.smeltRows(marketOf([stock(3575, {name: "Lingote de hierro", price: today(1500, 8)}), stock(3859, {name: "Lingote de acero", Rs: 4000, Q: 800})])).rows[0];
  assert.deepEqual(steel.parts.map(p => [p.name, p.unit, p.fromVendor]), [["Lingote de hierro", 1500, false], ["Carbón", 500, true]]);
  assert.equal(steel.unitCost, 2000);
  assert.equal(steel.flip.units, 8, "what is on sale near the lowest limits the batch; the merchant does not");
  const cheapCoal = H.smeltRows(marketOf([stock(3575, {price: today(1500)}), stock(3857, {price: today(300)}), stock(3859, {Rs: 4000})])).rows[0];
  assert.deepEqual(cheapCoal.parts[1].unit, 300);
  const bronze = H.smeltRows(marketOf([stock(2840, {price: today(101)}), stock(3576, {price: today(200)}), stock(2841, {Rs: 1000})])).rows[0];
  assert.deepEqual([bronze.qty, bronze.unitCost], [2, 151]);
  assert.equal(steel.parts[1].source, "mercader");
  const missing = H.smeltRows(marketOf([stock(3860, {Rs: 2000})]));
  assert.deepEqual([missing.rows.length, missing.unpriced], [0, H.SMELT.length], "a reagent without a recent price hides the recipe");
  // Before anyone scans today a reagent costs its price of the last days, and the recipe is only a guide.
  const morning = H.smeltRows(marketOf([stock(3858, {spark: [900, 1000, null]}), stock(3860, {Rs: 2000, Q: 400, deposit: {D: 100}})])).rows[0];
  assert.deepEqual([morning.unitCost, morning.parts[0].source, morning.stale, morning.pays, morning.label], [1000, "reciente", true, false, "Orientativo"]);
  assert.equal(morning.unitProfit, 799, "the same sum as with today's price");
  assert.equal(row.stale, false);
  const old = H.smeltRows(marketOf([stock(3858, {spark: [1000, null, null, null]}), stock(3860, {Rs: 2000})]));
  assert.deepEqual([old.rows.length, old.unpriced], [0, H.SMELT.length], "four days ago is too old");
});

test("bestCards answers the three questions and never calls a launch price good news", () => {
  const items = [stock(13463, {name: "Hojasueño", Rs: 20000}), stock(14047, {name: "Paño rúnico", verdict: "CHOLLO", Rs: 10000, Q: 400, price: today(5000, 100)}),
    stock(3858, {name: "Mineral de mitril", price: today(1000)}), stock(3860, {name: "Lingote de mitril", Rs: 2000, Q: 400, deposit: {D: 100}})];
  const answer = (summary, filters) => H.bestCards(summary, H.farmRows(summary, filters), H.resaleRows(summary), H.smeltRows(summary));
  const [farm, resale, smelt] = answer(marketOf(items));
  assert.deepEqual([farm.key, farm.name, farm.id, farm.amount, farm.per, farm.good], ["farm", "Hojasueño", 13463, 38000, "por planta", false]);
  assert.match(farm.note, /^Herboristería · con reventa prudente/);
  assert.deepEqual([resale.name, resale.good], ["Paño rúnico", true]);
  assert.match(resale.note, /^Compra 50× a /);
  assert.deepEqual([smelt.name, smelt.amount, smelt.good], ["Lingote de mitril", 799, true]);
  assert.match(smelt.note, /^Lote de 50: ganas ≈ 3g 99s 50c$/);
  const guard = answer(marketOf([items[0], stock(14047, {name: "Paño rúnico", verdict: "PROTECCION", Rs: 10000, Q: 400, price: today(5000, 100)}), items[2], items[3]], {phase: "proteccion"}));
  assert.deepEqual([guard[1].name, guard[1].good, guard[1].amount], ["Hoy, nada", false, null]);
  assert.match(guard[1].note, /^Protección de lanzamiento/);
  assert.deepEqual([guard[2].name, guard[2].good, guard[2].amount], ["Lingote de mitril", false, 799]);
  assert.match(guard[2].note, /^Orientativo/);
  const morning = answer(marketOf([items[0], stock(3858, {name: "Mineral de mitril", spark: [1000]}), items[3]]));
  assert.deepEqual([morning[2].name, morning[2].good, morning[2].amount], ["Lingote de mitril", false, 799]);
  assert.match(morning[2].note, /^Orientativo: hoy aún no se han escaneado los materiales/);
  const weak = answer(marketOf([stock(1, {name: "Flojo", verdict: "CHOLLO", Rs: 10000, Q: 400, price: today(8000, 1)})]));
  assert.match(weak[1].note, /^Hay chollos, pero ninguno compensa/);
  const empty = answer(marketOf([]));
  assert.deepEqual(empty.map(c => [c.name, c.id, c.amount]), [["Sin datos", null, null], ["Hoy, nada", null, null], ["Hoy, nada", null, null]]);
  const html = read("public/hermandad.html");
  for (const card of empty) assert.match(html, new RegExp(`id="${card.target.slice(1)}"`));
});

test("marketMapSVG places each item by price and variation over the rule's own areas", () => {
  // The areas are the real lines of especular.assess: 20 % below (25 % above) or 2,5 times the variation.
  for (const sBp of [300, 800, 1200, 2000, 2500]) {
    const a = E.assess({n: 14, N: 100000, sBp, trend: "estable", conf: "ALTA", fresh: true}, 100000, 2600);
    assert.ok(Math.abs((a.dumpLine - 100000) / 10 + Math.max(2000, 2.5 * sBp)) <= 1, `chollo line at ${sBp}`);
    assert.ok(Math.abs((a.spikeLine - 100000) / 10 - Math.max(2500, 2.5 * sBp)) <= 1, `caro line at ${sBp}`);
  }
  const point = (id, dBp, sBp, verdict = "NORMAL", name = `Objeto ${id}`) => ({id, name, dBp, sBp, verdict});
  const chart = H.marketMapSVG({items: [point(1, -3000, 500, "CHOLLO", "Paño <rúnico>"), point(2, 4000, 900, "CARO"), point(3, 200, 700), point(4, -500, 1500), point(5, 20000, 90000), {id: 6, name: "Sin precio", dBp: null, sBp: 400, verdict: "SIN_PRECIO"}], width: 720, height: 380});
  const markup = svgText(chart.node);
  assert.doesNotMatch(markup, /NaN|undefined|Infinity/);
  assert.match(markup, /Paño &lt;rúnico&gt;/, "names are escaped");
  assert.ok(fontSizes(markup).every(size => size >= 12));
  assert.equal(chart.layout.points.length, 5, "without a price today there is nothing to place");
  assert.deepEqual(chart.layout.points.map(p => p.e.id), [1, 4, 3, 2, 5], "keyboard order is left to right");
  assert.equal((markup.match(/<g class="good">.*?<\/g>/)[0].match(/<circle/g) ?? []).length, 1);
  assert.equal((markup.match(/<g class="up">.*?<\/g>/)[0].match(/<rect/g) ?? []).length, 1, "caro has its own shape, not only its own colour");
  assert.equal((markup.match(/<g class="rest">.*?<\/g>/)[0].match(/<circle/g) ?? []).length, 3);
  const off = chart.layout.points.find(p => p.e.id === 5);
  assert.deepEqual([off.x, off.y], [chart.layout.x1, chart.layout.y0], "values beyond the axes stay on the chart");
  const zones = markup.match(/class="zone-good" points="([^"]+)"/)[1].split(" ");
  assert.equal(zones.length, 5);
  assert.equal(H.marketMapSVG({items: [point(1, null, 500)]}), null);
  const narrow = svgText(H.marketMapSVG({items: Array.from({length: 40}, (_, i) => point(i + 1, -2500 - i * 50, 400 + i * 10, "CHOLLO")), width: 320, height: 300}).node);
  assert.ok((narrow.match(/<g class="labels"[^>]*>.*?<\/g>/)[0].match(/<text/g) ?? []).length <= 3, "few labels on a phone");
  assert.doesNotMatch(narrow, /NaN/);
});

test("the page is CSP-safe: one module script, no inline code, no external requests, no HTML injection", () => {
  const html = read("public/hermandad.html"), js = read("public/hermandad.js"), css = read("public/hermandad.css");
  assert.deepEqual([...html.matchAll(/<script\b[^>]*>/g)].map(m => m[0]), ['<script type="module" src="/hermandad.js">']);
  assert.doesNotMatch(html, /<script[^>]*>[^<]+<\/script>/, "no inline script");
  assert.doesNotMatch(html, /\son[a-z]+=/i, "no inline event handler");
  assert.doesNotMatch(html, /style="/);
  const external = [...html.matchAll(/(?:href|src)="(https?:[^"]+)"/g)].map(m => m[1]);
  assert.deepEqual(external, [H.RELEASES_URL, H.UPLOADER_URL], "the only external URLs are the two release links, the addon first (links, not requests)");
  assert.match(html, /href="https:\/\/github\.com\/carulla94\/el-especulador-del-wow\/releases\/latest\/download\/OroHermandad\.zip" rel="noopener noreferrer"/);
  assert.match(html, /href="https:\/\/github\.com\/carulla94\/el-especulador-del-wow\/releases\/latest\/download\/Subidor_Windows\.zip" rel="noopener noreferrer"/);
  assert.match(html, /href="\/api\/guild\/download\/sincronizador" download/);
  assert.doesNotMatch(css, /@import|url\((?!["']?data:)/);
  const code = js.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
  assert.doesNotMatch(code, /innerHTML|outerHTML|insertAdjacentHTML|document\.write|\beval\(|new Function/);
  assert.deepEqual([...js.matchAll(/import\(\s*["']([^"']+)["']\s*\)/g)].map(m => m[1]), ["./cartera.js", "./especular.js"], "the portfolio tab loads apart, only for the owner");
  assert.doesNotMatch(js, /^\s*import\s/m, "no static import: the builders load in Node without the generated copy");
  for (const [, url] of js.matchAll(/request\(\s*[`"']([^`"'$]+)/g)) assert.match(url, /^\/api\/guild\//);
  assert.doesNotMatch(js, /fetch\(\s*["'`]https?:/);
});

test("every element the page script looks up exists in the HTML", () => {
  const html = read("public/hermandad.html"), js = read("public/hermandad.js");
  const ids = new Set([...html.matchAll(/\sid="([^"]+)"/g)].map(m => m[1]));
  const wanted = new Set([...js.matchAll(/\$\("#([A-Za-z0-9_-]+)/g), ...js.matchAll(/getElementById\("([^"]+)"\)/g)].map(m => m[1]));
  wanted.delete("calc"); wanted.delete("calc-result");         // built by the script inside the item detail
  assert.ok(wanted.size > 40);
  for (const id of wanted) assert.ok(ids.has(id), `#${id} is missing from hermandad.html`);
  assert.equal(new Set([...html.matchAll(/\sid="([^"]+)"/g)].map(m => m[1])).size, [...html.matchAll(/\sid="([^"]+)"/g)].length, "ids are unique");
  for (const screen of ["loading", "login", "fatal", "hoy", "mercado", "compensa", "pesca", "balance", "cartera", "miembros", "unirse"]) assert.match(html, new RegExp(`id="screen-${screen}" data-screen`));
  assert.match(html, /<a href="#compensa" data-tab="compensa">/);
  assert.match(html, /<a href="#pesca" data-tab="pesca">/);
  const headers = [...html.matchAll(/<th scope="col"(?: data-sort="(\w+)")?/g)].filter((m, i) => i < 11).map(m => m[1] ?? null);
  assert.deepEqual(headers, ["name", "hoy", "N", "d1", "d7", "range", null, "Q", "members", "conf", "verdict"]);
  for (const key of headers.filter(Boolean)) assert.ok(H.SORTS[key], key);
  assert.match(js, /colspan: "11"/, "category rows span every column");
});

test("no text is smaller than 12 px and the theme tokens are those of styles.css", () => {
  const css = read("public/hermandad.css");
  const sizes = [...css.matchAll(/font-size:\s*([\d.]+)(px|em|rem)/g)];
  assert.ok(sizes.length > 20);
  for (const [, value, unit] of sizes) assert.ok(unit === "px" && Number(value) >= 12, `font-size ${value}${unit}`);
  assert.doesNotMatch(css, /font:\s*[^;]*\b(?:[0-9]|1[01])px/);
  const tokens = text => Object.fromEntries([...text.matchAll(/--([a-z0-9-]+):([^;}]+)/g)].map(m => [m[1], m[2].trim()]));
  const app = read("public/styles.css").split("\n").map(line => line.match(/^:root\{([^}]*)\}/)?.[1]).filter(Boolean).at(-1);
  const theirs = tokens(app), ours = tokens(css.match(/:root\{([^}]*)\}/)[1]);
  for (const name of ["bg", "surface", "surface-2", "border", "text", "muted", "gold", "gold-bright", "blue", "green", "red", "radius"]) assert.equal(ours[name], theirs[name], name);
  for (const [name, value] of Object.entries({"chart-price": H.CHART.price, "chart-good": H.CHART.good, "chart-down": H.CHART.down, "chart-up": H.CHART.up})) assert.equal(ours[name], value, name);
  assert.equal(H.CHART.surface, ours.surface);
});

test("the owner app links the panel, and the Pages edition never does", () => {
  const index = read("public/index.html");
  assert.match(index, /<a class="nav-button" href="\/hermandad"><span aria-hidden="true">⚑<\/span> Hermandad<\/a>/);
  assert.match(read("scripts/build-pages.mjs"), /\.replace\('href="\/hermandad"', 'href="#hermandad-en-la-nube" data-pages-guild hidden'\)/);
});

// ---- how the worker and the build serve it ----------------------------------------------------------------------
function sqliteContext() {
  const db = new DatabaseSync(":memory:");
  const sql = {exec(query, ...bindings) {
    const statement = db.prepare(query);
    const rows = statement.columns().length ? statement.all(...bindings) : (statement.run(...bindings), []);
    return {toArray: () => rows, [Symbol.iterator]: () => rows[Symbol.iterator]()};
  }};
  return {db, ctx: {storage: {sql, transactionSync(callback) {
    db.exec("BEGIN IMMEDIATE");
    try { const result = callback(); db.exec("COMMIT"); return result; } catch (error) { db.exec("ROLLBACK"); throw error; }
  }}}};
}
function fixture(t, {configured = true, T = 2526} = {}) {
  const P = sqliteContext(), G = sqliteContext(), assets = [];
  t.after(() => { P.db.close(); G.db.close(); });
  const env = {OWNER_PASSWORD: configured ? PASSWORD : undefined, SESSION_SECRET: "test-only-independent-session-secret-99",
    ASSETS: {async fetch(request) { const p = new URL(request.url).pathname; assets.push(p); return new Response("asset:" + p, {headers: {"Content-Type": "text/plain"}}); }}};
  const portfolio = new Portfolio(P.ctx, env), market = new GuildMarket(G.ctx, env);
  let clock = at(T, 20, 30) * 1000;
  market.now = () => clock;
  env.PORTFOLIO = {idFromName: n => n, get: () => ({fetch: r => portfolio.fetch(r)})};
  env.GUILD = {idFromName: n => n, get: () => ({fetch: r => market.fetch(r)})};
  return {env, assets, gdb: G.db, get nowSec() { return Math.floor(clock / 1000); },
    call(p, {method = "GET", data, cookie, csrf, token} = {}) {
      const h = new Headers();
      if (cookie) h.set("Cookie", cookie);
      if (csrf) h.set("X-CSRF-Token", csrf);
      if (token) h.set("Authorization", "Bearer " + token);
      if (data !== undefined) { h.set("Content-Type", "application/json"); h.set("Origin", BASE); }
      return worker.fetch(new Request(BASE + p, {method, headers: h, ...(data !== undefined ? {body: typeof data === "string" ? data : JSON.stringify(data)} : {})}), env);
    },
    async owner() {
      const login = await this.call("/api/login", {method: "POST", data: {password: PASSWORD}});
      const cookie = login.headers.get("Set-Cookie").split(";")[0];
      return {cookie, csrf: (await (await this.call("/api/guild/me", {cookie})).json()).csrf};
    },
    async key(owner, label) {
      const {member} = await (await this.call("/api/guild/members", {method: "POST", data: {label}, ...owner})).json();
      return (await (await this.call("/api/guild/keys", {method: "POST", data: {memberId: member.id}, ...owner})).json()).key;
    }};
}

test("the worker serves the panel, its module and the rules without a session, and nothing else", async t => {
  for (const configured of [true, false]) {
    const f = fixture(t, {configured});
    for (const [p, asset] of [["/hermandad", "/hermandad.html"], ["/hermandad.html", "/hermandad.html"], ["/hermandad.js", "/hermandad.js"],
      ["/hermandad.css", "/hermandad.css"], ["/especular.js", "/especular.js"]]) {
      const response = await f.call(p);
      assert.equal(response.status, 200, p);
      assert.equal(await response.text(), "asset:" + asset);
      assert.match(response.headers.get("Content-Security-Policy"), /script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'/);
      assert.equal(response.headers.get("X-Frame-Options"), "DENY");
    }
    for (const p of ["/hermandad/", "/especular.mjs", "/guild.mjs", "/src/especular.mjs", "/hermandad.json"]) {
      const response = await f.call(p);
      assert.equal(response.status, 302, p);
      assert.ok(!f.assets.includes(p), p);
    }
    const post = await f.call("/hermandad", {method: "POST", data: {}});
    assert.equal(post.status, 302, "only GET is public: anything else goes to the owner login");
    assert.equal(post.headers.get("Location"), BASE + "/login");
  }
});

test("the build copies src/especular.mjs byte for byte to public/especular.js, a standalone module", t => {
  const work = fs.mkdtempSync(path.join(os.tmpdir(), "hermandad-build-"));
  t.after(() => fs.rmSync(work, {recursive: true, force: true}));
  for (const file of ["scripts/prepare-downloads.mjs", "src/especular.mjs", "src/simulador.mjs", ...["sincronizar.py", "SINCRONIZAR.cmd", "LEEME.md", "hermandad.py", "HERMANDAD.cmd"].map(n => "pc_sync/" + n),
    ...fs.readdirSync(path.join(root, "addon/EspeculadorBridge")).map(n => "addon/EspeculadorBridge/" + n)]) {
    fs.mkdirSync(path.dirname(path.join(work, file)), {recursive: true});
    fs.copyFileSync(path.join(root, file), path.join(work, file));
  }
  fs.mkdirSync(path.join(work, "public"));
  execFileSync(process.execPath, ["scripts/prepare-downloads.mjs"], {cwd: work, stdio: "pipe"});
  const copy = fs.readFileSync(path.join(work, "public/especular.js"));
  assert.ok(copy.equals(fs.readFileSync(path.join(root, "src/especular.mjs"))));
  assert.doesNotMatch(copy.toString("utf8"), /^\s*import\s|\bimport\(|\brequire\(/m, "the rules import nothing, so the copy runs alone in the browser");
  assert.match(read(".gitignore"), /^public\/especular\.js$/m, "the generated copy is never committed");
  // The simulator's logic is copied the same way, for the same reasons.
  const simulator = fs.readFileSync(path.join(work, "public/simulador-core.js"));
  assert.ok(simulator.equals(fs.readFileSync(path.join(root, "src/simulador.mjs"))));
  assert.doesNotMatch(simulator.toString("utf8"), /^\s*import\s|\bimport\(|\brequire\(/m);
  assert.match(read(".gitignore"), /^public\/simulador-core\.js$/m);
});

// ---- against the real GuildMarket ------------------------------------------------------------------------------------
const WATCH = [[14047, "tela", "Paño rúnico", 12000], [2589, "tela", "Paño de lino", 600], [10620, "metal", "Mineral de torio", 28000],
  [13463, "hierba", "Hojasueño", 18000], [13510, "frasco", "Frasco de los titanes", 900000], [7076, "elemental", "Esencia de tierra", 30000]];
/** 3 members x 28 days (2499..T) of the items above; today one member sees Paño rúnico at 62 % of normal. falling:
 * the last 10 days lose 3 % a day. */
function body(member, T, {falling = false, start = E.LAUNCH} = {}) {
  const random = rng(member * 97 + 1);
  const items = WATCH.map(([id, cat, name, base]) => {
    const days = [], points = [];
    for (let d = start; d <= T; d++) {
      if (d !== T && random() > 0.85) continue;
      let v = base * (1 + (random() - 0.5) * 0.04);
      if (falling && d >= T - 9) v *= Math.pow(0.97, d - (T - 10));
      let lo = Math.round(v * 0.98), hi = Math.round(v * 1.05);
      if (!falling && d === T && id === 14047 && member === 0) lo = Math.round(base * 0.62);
      days.push([d, lo, Math.max(lo, hi), lo, 300 + member, 2, "o"]);
      if (d >= T - 13) points.push([at(d, 19, 10 + member), lo, 300 + member, 40]);
    }
    return {id, name, cat, vendor: Math.round(base / 40), days, points};
  });
  return {schema: 1, addon: "0.3.0", markets: [{market: MARKET, cut: member === 0 ? 500 : null, items, deposits: member === 0 ? [[14047, 3, 180]] : []}]};
}
async function seeded(t, T, options) {
  const f = fixture(t, {T}), owner = await f.owner();
  for (const [i, label] of ["Ana", "Bruno", "Carla"].entries()) {
    const response = await f.call("/api/guild/sync", {method: "POST", token: await f.key(owner, label), data: body(i, T, options)});
    assert.equal(response.status, 200, await response.clone().text());
  }
  const summary = await (await f.call("/api/guild/market?market=" + encodeURIComponent(MARKET), {cookie: owner.cookie})).json();
  return {f, owner, summary};
}

test("against the real market: CSV of the view and of one item equal the server exports; the calculator defaults equal its flip", async t => {
  const T = 2526, {f, owner, summary} = await seeded(t, T);
  assert.deepEqual(summary.chollos, [14047]);
  const csv = await bytesText(await f.call(`/api/guild/export.csv?market=${encodeURIComponent(MARKET)}&kind=summary`, {cookie: owner.cookie}));
  assert.ok(csv.startsWith("\uFEFFObjeto;ID;"));
  assert.equal(H.csvRows(H.SUMMARY_COLUMNS, summary.items), csv, "'Esta vista' with no filter is the server's summary CSV");
  assert.equal(H.csvRows(H.SUMMARY_COLUMNS, summary.items), GuildStore.prototype.csvSummary.call(null, summary));
  const detail = await (await f.call(`/api/guild/item?market=${encodeURIComponent(MARKET)}&id=14047`, {cookie: owner.cookie})).json();
  const daily = await bytesText(await f.call(`/api/guild/export.csv?market=${encodeURIComponent(MARKET)}&kind=daily&days=60`, {cookie: owner.cookie}));
  const serverRows = daily.slice(1).split("\r\n").filter((line, i) => i === 0 || line.split(";")[3] === "14047");
  assert.equal(H.csvRows(H.dailyColumns(detail.item, summary.launchDay), detail.days), "\uFEFF" + serverRows.join("\r\n") + "\r\n");
  // The calculator starts from today's lowest price, its qty within 5 %, the prudent resale, the learned cut and deposit.
  const deposit = detail.deposits.find(x => x.duration === detail.flip.duration).D;
  const defaults = {units: String(detail.price.qty5 >= 1 ? detail.price.qty5 : 1), buy: H.formatGSC(detail.price.lo), resale: H.formatGSC(detail.baseline.Rs),
    cut: String(detail.cutBp / 100), deposit: deposit === null ? "" : H.formatGSC(deposit), budget: H.formatGSC(detail.budget)};
  const {result} = H.calculatorFlip(detail, defaults);
  for (const key of ["units", "cost", "profit", "maxBuy", "breakEven", "netUnit", "risk", "D", "capLiq", "capBudget", "accept", "reason", "depositEstimated"]) {
    assert.deepEqual(result[key], detail.flip[key], key);
  }
  assert.equal(result.accept, true);
  const series = Object.fromEntries(detail.days.map(x => [x.d, x]));
  assert.ok(H.dumpDays(series, T - 59, T).includes(T), "today's dump is marked on the chart");
  const chart = H.bandChartSVG({days: detail.days, from: T - 59, to: T, N: detail.baseline.N, dumpLine: detail.assess.dumpLine, markers: [T], price: detail.price.lo});
  assert.doesNotMatch(svgText(chart.node), /NaN|undefined/);
  assert.equal(H.weekdayBars(detail.weekday).shown, false);
  assert.match(H.weekdayBars(detail.weekday).text, /^Faltan \d semanas? de datos/);
  for (const e of summary.items) assert.doesNotMatch(svgText(H.sparklineSVG(e.spark)), /NaN/);
  assert.equal(H.freshnessLine(summary.freshness, summary.dayOfLaunch, f.nowSec * 1000), "3 personas aportan (3 suben) · último envío hace un momento · día 28 desde el lanzamiento");
});

test("against the real market: 'Qué compensa' works from the summary alone and agrees with its chollo and its item", async t => {
  const T = 2526, {f, owner, summary} = await seeded(t, T);
  const chollo = summary.items.find(e => e.id === 14047);
  const rows = H.resaleRows(summary);
  assert.equal(rows[0].id, 14047);
  assert.equal(rows[0].buy, true);
  assert.equal(rows.filter(r => r.buy).length, 1);
  for (const key of ["units", "cost", "profit", "maxBuy", "breakEven", "netUnit", "risk", "D", "capLiq", "capBudget", "accept", "reason", "depositEstimated"]) {
    assert.deepEqual(rows[0].flip[key], chollo.flip[key], key);
  }
  // The detail's flip uses the same inputs for any verdict, so every row matches its item.
  const other = rows.find(r => r.id === 13463);
  const detail = await (await f.call(`/api/guild/item?market=${encodeURIComponent(MARKET)}&id=13463`, {cookie: owner.cookie})).json();
  for (const key of ["units", "cost", "profit", "maxBuy", "breakEven", "accept", "reason"]) assert.deepEqual(other.flip[key], detail.flip[key], key);
  const farm = H.farmRows(summary);
  assert.deepEqual(farm.rows.map(r => r.key).sort(), ["dreamfoil", "richthorium", "thorium"]);
  const dreamfoil = farm.rows.find(r => r.key === "dreamfoil"), item = summary.items.find(e => e.id === 13463);
  assert.equal(dreamfoil.value, 2 * E.idiv(item.Rs * (10000 - summary.cutBp), 10000));
  assert.deepEqual(H.farmRows(summary, {prof: "cloth"}).rows.map(r => r.key).sort(), ["14047", "2589"]);
  assert.deepEqual(H.smeltRows(summary).rows, [], "this market has no bars");
  const map = H.marketMapSVG({items: summary.items});
  assert.equal(map.layout.points.length, summary.items.length);
  assert.doesNotMatch(svgText(map.node), /NaN|undefined/);
  const [cardFarm, cardResale, cardSmelt] = H.bestCards(summary, farm, rows, H.smeltRows(summary));
  assert.equal(cardFarm.amount, farm.rows[0].value);
  assert.equal(cardResale.id, 14047);
  assert.equal(cardSmelt.id, null);
  const launch = (await seeded(t, 2505)).summary;
  assert.deepEqual(H.resaleRows(launch), [], "no normal price, no resale");
  assert.equal(H.marketMapSVG({items: launch.items}), null);
  assert.equal(H.farmRows(launch).rows.find(r => r.key === "dreamfoil").source, "hoy");
});

test("against the real market: launch week says 'Aprendiendo precios'; a falling market shows its banner and no chollos", async t => {
  const launch = (await seeded(t, 2505)).summary;
  assert.equal(launch.phase, "proteccion");
  assert.ok(launch.items.every(e => e.verdict === "SIN_DATOS"));
  assert.deepEqual(H.marketBanners(launch).map(b => b.kind), ["guard", "learning"]);
  assert.match(H.marketBanners(launch)[1].text, /^6 de 7 días con datos/);
  assert.match(H.cholloEmptyText(launch), /^Protección de lanzamiento/);
  const falling = (await seeded(t, 2526, {falling: true})).summary;
  assert.deepEqual(falling.chollos, []);
  assert.ok(falling.items.every(e => e.verdict === "INESTABLE"));
  const banners = H.marketBanners(falling);
  assert.deepEqual(banners.map(b => b.kind), ["falling"]);
  assert.match(banners[0].text, /^6 de 6 objetos con precio normal han caído más de un 10 % en una semana/);
  assert.match(H.cholloEmptyText(falling), /^El mercado está bajando/);
});

// ---- Cuándo vender ------------------------------------------------------------------------------------------
/** Two weeks of scans of two items: Sunday evenings 12 % above the week's level, Tuesday mornings 8 % below. */
function sellingWeeks(T = 2530) {
  const points = [];
  for (const [id, base] of [[13759, 4000], [13760, 1500]]) {
    for (let d = T - 13; d <= T; d++) {
      const wd = E.weekdayOf(d);
      for (const [hour, person] of [[9, 1], [13, 2], [17, 1], [21, 2]]) {
        let lo = base;
        if (wd === 6 && hour === 21) lo = Math.round(base * 1.12);
        if (wd === 1 && hour === 9) lo = Math.round(base * 0.92);
        points.push({item_id: id, person, t: at(d, hour), lo, qty: wd === 6 && hour === 21 ? 20 : 60});
      }
    }
  }
  return buildTiming({points, T});
}

test("timingPattern weighs every item the same and keeps cells, times of day and weekdays apart", () => {
  const timing = sellingWeeks(), pattern = H.timingPattern(timing);
  assert.equal(pattern.items, 2);
  assert.equal(pattern.points, 2 * 14 * 4);
  assert.equal(pattern.cells.length, 42);
  const sundayNight = pattern.cells[6 * 6 + 5], tuesdayMorning = pattern.cells[1 * 6 + 2], empty = pattern.cells[0];
  assert.deepEqual([sundayNight.wd, sundayNight.block, sundayNight.n, sundayNight.days, sundayNight.items, sundayNight.usable], [6, 5, 4, 2, 2, true]);
  assert.equal(sundayNight.value, 1200);
  assert.ok(sundayNight.qty < -5000, "fewer units on sale then");
  assert.equal(tuesdayMorning.value, -800);
  assert.deepEqual([empty.n, empty.value, empty.usable], [0, null, false]);
  // Only one of the two items: the same shape.
  const one = H.timingPattern(timing, [13760]);
  assert.equal(one.items, 1);
  assert.equal(one.cells[6 * 6 + 5].value, 1200);
  assert.equal(H.timingPattern(timing, [1]).points, 0);
  // Times of day: the evening block has the Sunday spike spread over seven weekdays.
  assert.ok(pattern.blocks[5].value > 0 && pattern.blocks[2].value < 0);
  assert.deepEqual(pattern.weekdays.map(d => d.n), [0, 0, 0, 0, 0, 0, 0], "no day values in this timing");
});

test("timingSummary names the best and worst moment, and says so when there is too little or no difference", () => {
  const advice = H.timingSummary(H.timingPattern(sellingWeeks()));
  assert.equal(advice.level, "claro");
  assert.equal(advice.title, "Cuándo se paga más");
  assert.deepEqual([advice.best.wd, advice.best.block, advice.worst.wd, advice.worst.block], [6, 5, 1, 2]);
  assert.equal(advice.lines[0], "Mejor momento para poner a la venta: el domingo de 20 a 24 h. Su precio más bajo suele estar un 12 % por encima de su nivel de esa semana (4 escaneos de 2 días).");
  assert.equal(advice.lines[1], "El peor: el martes de 8 a 12 h (-8 %).");
  // Nothing scanned.
  const none = H.timingSummary(H.timingPattern({items: []}));
  assert.equal(none.level, "sin-datos");
  assert.equal(none.lines[0], "Escanea la subasta con Oro de Hermandad (botón «Escanear», addon 0.6.0 o posterior) a distintas horas y días: con cada escaneo que se sube, aquí aparece cuándo se paga más y cuándo se vende más.");
  // Flat prices: a pattern of nothing.
  const points = [];
  for (let d = 2530 - 13; d <= 2530; d++) for (const hour of [9, 13, 17, 21]) points.push({item_id: 1, person: 1, t: at(d, hour), lo: 1000, qty: 5});
  const flat = H.timingSummary(H.timingPattern(buildTiming({points, T: 2530})));
  assert.equal(flat.level, "plano");
  assert.equal(flat.best, null);
  assert.match(flat.lines.at(-1), /^Vende cuando te venga bien/);
  // Two days of scans: too few.
  const few = H.timingSummary(H.timingPattern(buildTiming({points: points.slice(-8), T: 2530})));
  assert.equal(few.level, "pocos");
  assert.match(few.lines[0], /^Aún hay pocos escaneos/);
});

test("timingSummary reads the weekday profile from the day values when there are no hours to compare", () => {
  const days = [];
  for (let d = 2530 - 40; d < 2530; d++) days.push({item_id: 5, day: d, v: E.weekdayOf(d) === 5 ? 1100 : 1000});
  const advice = H.timingSummary(H.timingPattern(buildTiming({days, T: 2530})));
  assert.equal(advice.level, "claro");
  assert.equal(advice.best, null, "no cell to point at");
  assert.equal(advice.lines.at(-1), "Por días, con el precio de cada día: mejor el sábado (+10 %), peor el lunes (0 %).");
});

test("the heatmap draws 42 cells, fills only what has enough scans and rings the best one", () => {
  const pattern = H.timingPattern(sellingWeeks()), advice = H.timingSummary(pattern);
  const {node, cells} = H.timingHeatmapSVG(pattern, {best: advice.best});
  assert.equal(cells.length, 42);
  const markup = svgText(node);
  assert.equal((markup.match(/<rect /g) ?? []).length, 42);
  assert.equal((markup.match(/stroke-width="2"/g) ?? []).length, 1, "one ring");
  assert.match(markup, /<title>domingo de 20 a 24 h: \+12 % frente a su semana · 4 escaneos de 2 días · menos unidades a la venta que de costumbre/);
  assert.match(markup, /<title>lunes de 0 a 4 h: nadie ha escaneado a esa hora<\/title>/);
  assert.ok(fontSizes(markup).every(size => size >= 12));
  assert.ok(!/NaN|undefined/.test(markup));
  assert.match(markup, new RegExp(`fill="${H.CHART.price}"`));
  assert.match(markup, new RegExp(`fill="${H.CHART.down}"`));
});

// ---- Ventas (addon 0.6.0): the advice rule C11, the «Precio / Ventas» switch and its texts -------------------------
const v06 = name => JSON.parse(fs.readFileSync(new URL("./fixtures/v06/" + name, import.meta.url), "utf8"));
const ADVICE = v06("timing-advice.json"), TIMING2 = v06("timing-v2.json");

test("the panel's 0.6.0 fixtures are byte copies of the shared ones", () => {
  const sha = name => crypto.createHash("sha256").update(fs.readFileSync(new URL("./fixtures/v06/" + name, import.meta.url))).digest("hex");
  assert.equal(sha("timing-advice.json"), "62b1870351a68d3552e6687ec98147ffab42590762471f49f1908e3d2f5191fc");
  assert.equal(sha("timing-v2.json"), "baf20ede58ace9f768148efe8534f12abcae1cae49ccb939c2c231ef0392a8d9");
});

test("timingAdvice is contract C11: every case of timing-advice.json, as the addon's Timing.Advice", () => {
  assert.deepEqual({...H.SALES_RULE}, ADVICE.sales);
  assert.deepEqual({...H.PRICE_RULE}, ADVICE.price);
  assert.equal(ADVICE.cases.length, 12);
  for (const c of ADVICE.cases) {
    const got = H.timingAdvice(c.blocks);
    assert.deepEqual([got.salesOK, got.best, got.reason, got.hint], [c.salesOK, c.best, c.reason, c.hint], c.note);
    got.rateIdx.forEach((x, i) => {
      if (c.rateIdx[i] === null) assert.equal(x, null, `${c.note}: block ${i}`);
      else assert.ok(Math.abs(x - c.rateIdx[i]) <= 1e-4, `${c.note}: block ${i} ${x} vs ${c.rateIdx[i]}`);
    });
  }
  const evening = H.timingAdvice(ADVICE.cases[0].blocks), whale = H.timingAdvice(ADVICE.cases[1].blocks);
  assert.equal(whale.best, evening.best, "one buyer of 400 units does not move the advice");
  assert.equal(H.adviceText(evening), "Mejor franja: 20-24 h (más ventas). Pon o iguala el precio hacia las 19-20 h, con 2 h (u 8 h si no vas a volver).");
  assert.equal(H.adviceText(H.timingAdvice(ADVICE.cases.at(-1).blocks)), "Mejor franja: 0-4 h (más ventas). Pon o iguala el precio hacia las 23-0 h, con 2 h (u 8 h si no vas a volver).");
  assert.match(H.adviceText(H.timingAdvice(ADVICE.cases[8].blocks)), /^Mejor franja: 8-12 h \(mejor precio\)\./);
  assert.match(H.adviceText(H.timingAdvice(ADVICE.cases[6].blocks)), /^Mejor franja: 8-12 h \(precio más alto\)\./);
  assert.equal(H.adviceText(H.timingAdvice(ADVICE.cases[10].blocks)), null);
  assert.deepEqual([H.formatRate(1.6), H.formatRate(0.84), H.formatRate(1), H.formatRate(null)], ["×1,6", "×0,8", "×1,0", "—"]);
  assert.deepEqual([H.formatHours(0), H.formatHours(1800), H.formatHours(50400), H.formatHours(5000)], ["0 h", "0,5 h", "14 h", "1,5 h"]);
});

test("item blocks add up the weekday cells, and the whale and the doubled purchase of timing-v2.json do not move the advice", () => {
  const sales = H.timingSales(TIMING2.expected, [2772]);
  const blocks = H.itemBlocks(TIMING2.expected.items.find(i => i.id === 2772));
  const cells = TIMING2.expected.items.find(i => i.id === 2772).cells;
  for (let b = 0; b < 6; b++) {
    const mine = cells.filter(c => c[0] % 6 === b);
    assert.equal(blocks[b].n, mine.reduce((sum, c) => sum + c[8], 0));
    assert.equal(blocks[b].days, mine.reduce((sum, c) => sum + c[9], 0), "different weekdays are different days");
    assert.equal(blocks[b].u, mine.reduce((sum, c) => sum + c[6], 0));
    assert.equal(blocks[b].mu, Math.max(0, ...mine.map(c => c[10])));
  }
  // Summer: middles on Sunday 02:00 and 03:00 and Monday 00:30 and 02:00 (CEST), all in block 00-04. Spanish dates split
  // them into one day per weekday cell, so the block has 2 days, as the addon's Timing counts the same samples (by
  // dayIndex the Monday cell would have 2 and the block 3).
  const summer = H.itemBlocks(TIMING2.expected.items.find(i => i.id === 2589));
  assert.deepEqual([summer[0].n, summer[0].days, summer[0].u], [4, 2, 24]);
  assert.deepEqual(TIMING2.expected.items.find(i => i.id === 2589).cells.map(c => [c[0], c[9]]), [[0, 1], [36, 1]]);
  assert.deepEqual(blocks[2].u, 400, "the 400-unit whale of the morning…");
  assert.equal(sales.advice.salesOK[2], false, "…is its block's largest sample, left out");
  assert.deepEqual([sales.advice.best, sales.advice.reason, sales.advice.hint], [5, "ventas", [19, 20]]);
  assert.deepEqual(sales.advice, H.timingAdvice(blocks));
  // Without the whale and the mate's 390-unit copy of it, and without any of the mate's doubled samples: the same best.
  const noWhale = buildTiming({...TIMING2.input, points: TIMING2.input.points.filter(p => p.person !== 3 && !(p.person === 1000000001 && p.sold === 390))});
  const noDoubles = buildTiming({...TIMING2.input, points: TIMING2.input.points.filter(p => !(p.person === 1000000001 && Number.isInteger(p.dt)))});
  for (const timing of [noWhale, noDoubles]) assert.equal(H.timingSales(timing, [2772]).advice.best, 5);
  // A group needs two items with a sales pattern in a block; with one, the group's price pattern speaks.
  const all = H.timingSales(TIMING2.expected, null);
  assert.equal(all.any, true);
  assert.ok(all.blocks.every(b => b.rateIdx === null));
  assert.equal(all.advice.reason, "precio-alto");
});

test("a group's sales: the items' indexes weighted by their trimmed seconds, cells as the index of the usual rate", () => {
  // Two items selling three times faster in the evening (20-24 h) than in the morning and the afternoon, on 3 days of
  // the same weekday: one-hour samples whose middles fall at 8:30, 13:30, 16:30 and 21:30.
  const points = [];
  const T = 2530;
  for (const [id, scale] of [[13759, 1], [13760, 4]]) {
    for (let d = T - 20; d <= T; d += 7) for (const [hour, units] of [[9, 3], [14, 3], [17, 3], [22, 9]]) {
      points.push({item_id: id, person: 1, t: at(d, hour), lo: 100, qty: 10, dt: 3600, sold: units * scale});
    }
  }
  const timing = buildTiming({points, T});
  const one = H.timingSales(timing, [13760]), both = H.timingSales(timing, [13759, 13760]);
  assert.deepEqual([one.advice.best, one.advice.reason], [5, "ventas"]);
  assert.deepEqual([both.advice.best, both.advice.reason, both.advice.hint], [5, "ventas", [19, 20]]);
  assert.ok(Math.abs(both.blocks[5].rateIdx - one.advice.rateIdx[5]) < 1e-9, "same shape: the weighted mean is the same index");
  assert.equal(both.blocks[5].items, 2);
  const evening = both.cells.filter(c => c.block === 5 && c.usable);
  assert.ok(evening.length > 0 && evening.every(c => c.value > 1.5 && c.items === 2));
  assert.deepEqual(H.salesLines(both), [H.adviceText(both.advice)]);
  // The heatmap in sales mode: only usable cells are filled, an eighth row has the blocks of any day (what the advice
  // reads) and its best block gets the one ring.
  const {node} = H.timingHeatmapSVG(H.timingPattern(timing, [13759, 13760]), {sales: both});
  const markup = svgText(node);
  assert.equal((markup.match(/<rect /g) ?? []).length, 48);
  assert.equal((markup.match(/stroke-width="2"/g) ?? []).length, 1);
  assert.match(markup, />todos<\/text>/);
  assert.match(markup, /<title>Cualquier día de 20 a 24 h: se vende ×\d,\d de lo normal · \d+ mediciones · \d+(,5)? h medidas<\/title>/);
  assert.match(markup, /se vende ×\d,\d de lo normal · \d+ mediciones de \d+ días · \d+(,5)? h medidas/);
  assert.match(markup, /nadie ha medido ventas a esa hora/);
  assert.match(markup, new RegExp(`fill="${H.CHART.good}"`));
  assert.ok(!/NaN|undefined|Infinity/.test(markup));
  assert.ok(fontSizes(markup).every(size => size >= 12));
});

test("without a sales pattern: «ningún envío trae ventas» when no cell has a second measured, «aún pocas ventas» otherwise", () => {
  const plain = H.timingSales(sellingWeeks(), null);
  assert.equal(plain.any, false);
  assert.deepEqual(H.salesLines(plain).at(-1), H.NO_SALES_YET);
  assert.equal(H.NO_SALES_YET, "Ningún envío trae ventas todavía: quien tiene el subidor tiene que actualizar el addon y el subidor a la 0.6.0.");
  const few = H.timingSales(TIMING2.expected, [13446]);
  assert.deepEqual(H.salesLines(few), [H.FEW_SALES]);
  assert.equal(H.FEW_SALES, "Aún pocas ventas medidas: el addon las calcula entre dos escaneos completos de la misma persona separados de 30 min a 2 h.");
  // An older cached answer (cuando-vender-1, six-column cells) reads as no sales, without errors.
  const old = {items: [{id: 1, n: 3, cells: [[5, 3, 2, 300, 0, 0]], wd: []}]};
  assert.deepEqual(H.timingSales(old, null).any, false);
  assert.equal(H.timingSales(old, [1]).advice.reason, "pocos");
  // The card: a sales pattern names the block and the posting hint.
  const card = H.fishCards({rows: []}, {rows: []}, {rows: []}, {...H.timingSummary(null), sales: H.timingSales(TIMING2.expected, [2772])}).at(-1);
  assert.deepEqual([card.key, card.good, card.name], ["sell", true, "De 20 a 24 h"]);
  assert.equal(card.note, "Se vende más (×1,9): pon o iguala el precio hacia las 19-20 h.");
});

test("the panel says the addon scans by itself: no «Auctionator» in the join cards, timing and fish texts but «Auctionator es opcional»", () => {
  const html = read("public/hermandad.html"), js = read("public/hermandad.js");
  const join = html.slice(html.indexOf('id="screen-unirse"'), html.indexOf('class="card privacy"'));
  assert.match(join, /Auctionator es opcional\./);
  assert.doesNotMatch(join.replace(/Auctionator es opcional/g, ""), /Auctionator/);
  assert.doesNotMatch(join, /Necesitas también Auctionator/);
  assert.match(join, /Abre la subasta y pulsa «Escanear» en Oro de Hermandad \(0\.6\.0 o posterior\), o deja que lo haga solo cada vez que la abres\./);
  assert.match(join, /como mucho un escaneo cada 30 minutos, nunca en combate ni en mazmorras/);
  const sell = html.slice(html.indexOf('id="sell-section"'), html.indexOf('id="mine-section"'));
  assert.doesNotMatch(sell, /Auctionator/);
  assert.match(sell, /«Ventas» es una estimación de lo que desaparece entre dos escaneos de la misma persona: hacen falta 3 mediciones en 2 días distintos por franja y la compra más grande de cada franja no cuenta\. De noche suele haber pocos datos\./);
  assert.match(sell, /<button id="sell-mode-precio"[^>]*aria-pressed="true">Precio<\/button>/);
  assert.match(sell, /<button id="sell-mode-ventas"[^>]*aria-pressed="false">Ventas<\/button>/);
  const timingCode = js.slice(js.indexOf("// ---- Cuándo vender"), js.indexOf("// ---- Pesca: qué pescar"));
  const fishText = js.match(/\$\("#fish-missing"\)\.textContent = "([^"]+)"/)[1];
  const renderSell = js.slice(js.indexOf("function renderSell()"), js.indexOf("function renderZones("));
  for (const [where, text] of [["timing builders", timingCode], ["fish text", fishText], ["renderSell", renderSell], ["sales texts", [H.SCAN_MORE, H.NO_SALES_YET, H.FEW_SALES].join(" ")]]) {
    assert.doesNotMatch(text, /Auctionator/, where);
  }
  assert.match(fishText, /se apunta el pescado en cada escaneo de la subasta/);
});

test("the Descargas card: Windows uploader from the latest release, «Desbloquear» first, then the console version", () => {
  const html = read("public/hermandad.html");
  const card = html.slice(html.indexOf("Sube los precios desde tu PC"), html.indexOf("Juega y escanea"));
  const order = ["Subidor para Windows (recomendado, no necesita instalar nada)", H.UPLOADER_URL,
    "Clic derecho en el zip → Propiedades → marca «Desbloquear» → Aceptar.", "Extrae la carpeta.",
    "Abre «Abrir subidor.cmd» y pega tu clave (la primera vez te ofrece un acceso directo en el escritorio).",
    "Para actualizar: cierra el subidor y extrae la carpeta nueva encima de la anterior; tu clave se conserva.",
    "Versión de consola, para quien ya tiene Python (Sincronizador_PC.zip)", "/api/guild/download/sincronizador"];
  let at = -1;
  for (const text of order) { const next = card.indexOf(text); assert.ok(next > at, text); at = next; }
  assert.match(card, /<ol class="download-steps">\s*<li>Clic derecho/);
  assert.ok(html.indexOf(H.RELEASES_URL) < html.indexOf(H.UPLOADER_URL), "the addon link stays first");
  assert.equal(H.UPLOADER_URL, "https://github.com/carulla94/el-especulador-del-wow/releases/latest/download/Subidor_Windows.zip");
});

// ---- Pesca
const fishAt = (y, m, d) => Math.floor((Date.UTC(y, m - 1, d, 12) / 1000 - E.DAY0) / 86400);
const priced = (id, price, fields = {}) => stock(id, {cat: "comida", Rs: price, price: today(price), spark: [], ...fields});

test("the fishing tables only use watched items or merchant goods, and Data.FISHING_IDS is what 0.5.0 added", () => {
  const lua = read("addon/OroHermandad/Data.lua");
  const start = lua.indexOf("Data.FISHING_IDS = {") + "Data.FISHING_IDS = {".length;
  const localOnly = lua.slice(start, lua.indexOf("}", start)).match(/\d+/g).map(Number);
  assert.equal(localOnly.length, 47);
  assert.match(lua, /^Data\.LOCAL_ONLY = \{\}\r?$/m, "since 0.5.1 the addon shares the fish too");
  const watched = new Set(Object.values(WATCHLIST).flat());
  assert.equal(watched.size, 161);
  for (const id of localOnly) assert.ok(watched.has(id), `${id} is watched`);
  const local = new Set(localOnly);
  for (const fish of H.FISH) assert.ok(local.has(fish.id), `raw fish ${fish.id} is new in 0.5.0`);
  for (const recipe of H.FISH_RECIPES) {
    assert.ok(local.has(recipe.product) || [13928, 13931, 5634].includes(recipe.product), `product ${recipe.product}`);
    for (const [id, n] of recipe.reagents) {
      assert.ok(Number.isInteger(n) && n >= 1);
      assert.ok(watched.has(id) || Number.isInteger(H.FISH_VENDOR[id]?.buy), `${recipe.product}: reagent ${id}`);
    }
  }
  const ids = new Set(H.FISH.map(f => f.id));
  for (const place of [...H.FISH_ZONES, ...H.FISH_POOLS]) {
    assert.ok(place.skill >= 1 && place.clean >= place.skill, place.key);
    const total = place.catches.reduce((sum, [, pct]) => sum + pct, 0);
    assert.ok(total > 0 && total <= 100.5, `${place.key}: ${total} %`);
    for (const [id] of place.catches) assert.ok(ids.has(id) || H.FISH_VENDOR[id]?.sell, `${place.key}: ${id} has a price somewhere`);
  }
  assert.equal(new Set(H.FISH_ZONES.map(z => z.key)).size, H.FISH_ZONES.length, "unique zone keys");
});

test("fishWorth takes the best of selling raw, the merchant, cooking and distilling, within the player's skills", () => {
  // Stonescale Eel (13422) -> Stonescale Oil (13423, + Leaded Vial) -> Elixir of Superior Defense (13445: 2 oils + Sungrass + Crystal Vial).
  const s = marketOf([priced(13422, 1000), priced(13423, 4000), priced(13445, 30000), priced(8838, 600, {cat: "hierba", Rs: null})]);
  const any = H.fishWorth(s)(13422);
  assert.equal(any.best.kind, "alchemy");
  // Elixir after the cut 28 500, less Sungrass 600 and a Crystal Vial 2 500 at the merchant, for 2 oils: 12 700 an oil;
  // less the Leaded Vial (200): 12 500 an eel.
  assert.equal(any.best.value, 12500);
  assert.equal(any.best.label, "Destilarlo: Objeto 13423 y después Objeto 13445");
  assert.deepEqual(any.options.map(o => o.kind), ["alchemy", "subasta", "mercader"]);
  assert.equal(any.options.find(o => o.kind === "subasta").value, 950, "raw after the cut");
  assert.equal(any.options.find(o => o.kind === "mercader").value, 10, "the merchant's price from the tables");
  const noElixir = H.fishWorth(s, {alchemy: 260})(13422);
  assert.equal(noElixir.best.value, 3800 - 200, "only the oil: sold at the market");
  assert.equal(noElixir.best.label, "Destilarlo: Objeto 13423");
  const noAlchemy = H.fishWorth(s, {alchemy: 100})(13422);
  assert.equal(noAlchemy.best.kind, "subasta");
  assert.equal(noAlchemy.options.find(o => !o.ok).value, 3600, "what the oil would give, locked");
  // A reagent nobody has a price for leaves the recipe out instead of guessing.
  const noHerb = H.fishWorth(marketOf([priced(13422, 1000), priced(13423, 4000), priced(13445, 30000)]))(13422);
  assert.equal(noHerb.best.value, 3600);
});

test("catchValue leaves out what does not bite this season and gives its share to the other fish, not to the junk", () => {
  const worth = id => ({name: `Pez ${id}`, best: {value: {1: 100, 2: 1000}[id] ?? 0, kind: "subasta"}});
  // 13756 (Summer Bass) only bites in summer.
  const catches = [[1, 60], [13756, 30]];
  const summer = H.catchValue(catches, id => id === 13756 ? {name: "Lubina", best: {value: 500, kind: "subasta"}} : worth(id), "verano");
  assert.equal(summer.value, 60 + 150);
  const winter = H.catchValue(catches, worth, "invierno");
  assert.equal(winter.parts.length, 1);
  assert.equal(winter.parts[0].pct, 90, "the bass's 30 % goes to the other fish; the 10 % of junk stays");
  assert.equal(winter.value, 90);
  assert.equal(H.catchValue([[3, 50], [1, 40]], id => id === 3 ? {name: "x", best: null} : worth(id), "verano").pct, 44.4, "share of the catch with a price");
  assert.equal(H.fishSeason(fishAt(2026, 11, 18)), "invierno");
  assert.equal(H.fishSeason(fishAt(2027, 7, 1)), "verano");
  assert.equal(H.fishSeason(fishAt(2027, 3, 31)), "invierno");
  assert.equal(H.fishSeason(fishAt(2027, 4, 1)), "verano");
});

test("fishZones, fishPools and fishUses rank what you can fish, and fishCards answers the four questions", () => {
  const items = [priced(13422, 2000), priced(13888, 900), priced(13933, 2500), priced(13889, 400), priced(13759, 800), priced(13755, 1000),
    priced(4603, 120), priced(6359, 90), priced(6358, 60), priced(13758, 150), priced(6362, 80), priced(8365, 70), priced(6308, 30), priced(6289, 10), priced(6291, 5)];
  const s = marketOf(items, {T: fishAt(2026, 11, 18)});
  const zones = H.fishZones(s, {fishing: 300, rate: 150});
  assert.equal(zones.season, "invierno");
  assert.ok(zones.rows.length > 10 && zones.rows.every(z => z.skill <= 300));
  assert.ok(!zones.rows.some(z => z.clean === 425), "425 zones need more than 300 to cast");
  assert.equal(zones.rows[0].key, "azshara");
  for (const z of zones.rows) assert.equal(z.perHour, z.value * 150);
  for (let i = 1; i < zones.rows.length; i++) assert.ok(zones.rows[i - 1].value >= zones.rows[i].value);
  assert.ok(H.fishZones(s, {fishing: 50}).rows.every(z => z.skill <= 50));
  assert.ok(H.fishZones(s).rows.some(z => z.clean === 425), "no skill: every zone");
  const pools = H.fishPools(s, {fishing: 300});
  assert.equal(pools.rows[0].key, "anguila");
  assert.equal(pools.rows[0].perPool, pools.rows[0].value * H.POOL_CATCHES);
  const uses = H.fishUses(s, {cooking: 300});
  const lobster = uses.rows.find(r => r.id === 13888);
  assert.equal(lobster.best.kind, "cooking", "Lobster Stew pays more than the raw lobster");
  assert.equal(lobster.best.value, 2375 - 25, "the stew after the cut less the spring water");
  assert.equal(lobster.market.value, 855);
  const cards = H.fishCards(zones, pools, uses, H.timingSummary(null), {rate: 150});
  assert.deepEqual(cards.map(c => c.key), ["zone", "pool", "use", "sell"]);
  assert.equal(cards[0].name, "Azshara");
  assert.match(cards[0].note, /a 150 capturas por hora/);
  assert.equal(cards[2].good, true);
  assert.equal(cards[3].good, false);
  assert.equal(cards[3].name, "Aún no hay escaneos de estos objetos");
  // Without fish prices only the merchant's prices count, and nothing is called a good use.
  const bare = marketOf([], {T: fishAt(2026, 11, 18)});
  const bareUses = H.fishUses(bare);
  assert.ok(bareUses.rows.every(r => r.best.kind === "mercader"));
  assert.equal(H.fishCards(H.fishZones(bare), H.fishPools(bare), bareUses, H.timingSummary(null))[2].name, "Véndelo crudo");
});

test("fishGroups covers every fish, what is cooked or distilled from them and the whole market", () => {
  const groups = H.fishGroups();
  assert.deepEqual(groups.map(g => g.key), ["pesca", "crudo", "cocinado", "aceites", "todo"]);
  assert.equal(groups[4].ids, null);
  const all = new Set(groups[0].ids);
  for (const g of groups.slice(1, 4)) for (const id of g.ids) assert.ok(all.has(id));
  assert.equal(groups[1].ids.length, H.FISH.length);
  assert.ok(groups[3].ids.includes(13445) && groups[3].ids.includes(6370));
});

test("your fishing sessions: places by zone, Spanish times and spans, and your real pace", () => {
  assert.equal(H.fishingZoneOf("Feralas: Costa de Sardor"), "Feralas");
  assert.equal(H.fishingZoneOf("Azshara"), "Azshara");
  for (const place of ["?", "", " : x", null]) assert.equal(H.fishingZoneOf(place), "Sin lugar");
  assert.deepEqual([59, 60, 2940, 7200, 8220, null].map(H.formatSpan), ["menos de 1 min", "1 min", "49 min", "2 h", "2 h 17 min", "menos de 1 min"]);
  const utc = (y, m, d, h, min) => Date.UTC(y, m - 1, d, h, min) / 1000;
  assert.equal(H.sessionWhen(utc(2026, 11, 17, 19, 20)), "mar 17 nov, 20:20", "Spain's clock, an hour ahead of UTC in November");
  assert.equal(H.sessionWhen(utc(2026, 11, 17, 23, 5)), "mié 18 nov, 00:05", "past midnight in Spain it is already the next day");
  assert.equal(H.sessionWhen(utc(2027, 7, 1, 18, 0)), "jue 1 jul, 20:00", "two hours ahead in summer");
  assert.equal(H.fishingRate([]), null);
  assert.equal(H.fishingRate([{seconds: 1700, catches: 90}]), null, "less than half an hour with the rod tells nothing");
  assert.deepEqual(H.fishingRate([{seconds: 1800, catches: 90}, {seconds: 1800, catches: 110}, {seconds: 0, catches: 5}, {seconds: 60}]),
    {rate: 200, catches: 200, seconds: 3600, sessions: 2});
});

test("fishingSessionRows values each session with today's prices and fishingPlaces says what really bites where", () => {
  const values = {1: 100, 3: 500}, raws = {1: 80, 3: 50};
  const worth = id => ({name: `Pez ${id}`, best: values[id] ? {value: values[id], kind: "cocina"} : null});
  const raw = id => ({name: `Pez ${id}`, best: raws[id] ? {value: raws[id], kind: "subasta"} : null});
  const fishing = {sessions: [
    {start: 1000, end: 1400, seconds: 300, catches: 4, zones: {"Azshara: Bahía": {"1": 4}}},
    {start: 5000, end: 7000, seconds: 1800, catches: 30, member: "Ana", zones: {"Feralas: Costa": {"1": 20, "2": 5}, "Feralas: Isla": {"3": 2}, "?": {"1": 3}}}
  ], guild: {zones: {"Feralas: Costa": {"1": 80, "2": 20}, "Feralas: Isla": {"3": 10}, "Azshara": {"3": 5}, "?": {"1": 7}, "Vacía": {}}}};
  const [newest, short] = H.fishingSessionRows(fishing, worth, raw);
  assert.deepEqual(newest, {start: 5000, end: 7000, seconds: 1800, catches: 30, perHourCatches: 60, value: 23 * 100 + 2 * 500, raw: 23 * 80 + 2 * 50,
    perHour: 6600, rawPerHour: 3880, unpriced: 5, member: "Ana", zones: [{zone: "Feralas", catches: 27}, {zone: "Sin lugar", catches: 3}]});
  assert.deepEqual([short.start, short.value, short.perHour, short.rawPerHour, short.perHourCatches, short.member], [1000, 400, null, null, null, null],
    "under ten minutes with the rod: only its total");
  assert.deepEqual(H.fishingSessionRows(null, worth, raw), []);
  const places = H.fishingPlaces(fishing, worth, 150);
  assert.deepEqual(places.map(p => [p.zone, p.catches, p.value, p.perHour, p.pct, p.few]),
    [["Feralas", 110, Math.floor(13000 / 110), Math.floor(13000 / 110) * 150, 81.8, false], ["Azshara", 5, 500, 75000, 100, true], ["Sin lugar", 7, 100, 15000, 100, true]],
    "zones with enough catches first, the rest by value");
  assert.deepEqual(places[0].parts.map(p => [p.id, p.n, p.pct, p.value]), [[1, 80, 72.7, 100], [3, 10, 9.1, 500], [2, 20, 18.2, null]]);
  assert.deepEqual(places[0].places, [{place: "Costa", catches: 100}, {place: "Isla", catches: 10}]);
  assert.deepEqual(places[2].places, [{place: "sin lugar", catches: 7}]);
  assert.equal(H.fishingPlaces(fishing, worth)[0].perHour, Math.floor(13000 / 110) * H.CATCHES_PER_HOUR, "the table's pace without yours");
  assert.deepEqual(H.fishingPlaces({}, worth), []);
});

test("the view link: the page reads ?ver=, sends it as X-Guild-View and hides what needs a session", () => {
  const js = read("public/hermandad.js"), html = read("public/hermandad.html");
  assert.ok(H.VIEW_TOKEN.test("A".repeat(43)) && !H.VIEW_TOKEN.test("A".repeat(42)) && !H.VIEW_TOKEN.test("A".repeat(42) + "="));
  assert.match(js, /new URLSearchParams\(win\.location\.search\)\.get\("ver"\)/);
  assert.match(js, /options\.headers\["X-Guild-View"\] = viewToken/);
  assert.match(js, /\$\("#tab-hermandad"\)\.hidden = !!me\.viewer/);
  assert.match(js, /if \(view === "hermandad" && state\.me\?\.viewer\) view = "hoy"/);
  assert.match(html, /<a href="#hermandad" data-tab="hermandad" id="tab-hermandad">/);
  assert.match(html, /<section id="view-link-card" class="card view-link" hidden/);
  assert.match(js, /\/hermandad\?ver=\$\{token\}/);
  assert.match(html, /<p id="view-link-open" class="muted" hidden>/);
});

test("the access code: the login screen asks for 4 digits when the server has a code, and keeps looking with it", () => {
  const js = read("public/hermandad.js"), html = read("public/hermandad.html");
  // The 401 and /me say whether there is a code; /me says whether this device is looking with it.
  assert.match(js, /pinView = !!error\.body\?\.pin; pinSession = false;/);
  assert.match(js, /pinView = !!me\.pinView; pinSession = !!me\.viaPin;/);
  assert.match(js, /throw new PanelError\([^\n]*, response\.status, body\)/);
  // Asked only to who is not already looking with it; «Seguir viendo» for who is.
  assert.match(js, /const askPin = pinView && !pinSession;\s+\$\("#pin-form"\)\.hidden = !askPin;/);
  assert.match(js, /\$\("#login-view"\)\.hidden = !\(\(viewToken && !viewDead\) \|\| pinSession\)/);
  assert.match(js, /await request\("\/api\/guild\/pin", \{code\}\)/);
  assert.match(js, /if \(!\/\^\[0-9\]\{4\}\$\/\.test\(code\)\)/);
  assert.match(js, /\$\("#view-link-open"\)\.hidden = !state\.me\.pinView/);
  assert.match(html, /<form id="pin-form" autocomplete="off" novalidate hidden>/);
  assert.match(html, /<input id="pin-code" name="code" type="password" inputmode="numeric" pattern="\[0-9\]\{4\}" maxlength="4"/);
  assert.ok(!/openView|GUILD_PUBLIC_VIEW/.test(js + html), "nothing of the panel open to everyone is left");
});

// ---- «Cuándo vender» as its own tab, and «Qué farmear» by profession ------------------------------------------------
test("timingSlots reads the pattern by time of day and by weekday and marks the best and the worst of each", () => {
  const pattern = H.timingPattern(sellingWeeks()), slots = H.timingSlots(pattern);
  assert.equal(slots.unit, "bp");
  assert.deepEqual(slots.hours.map(r => r.label), H.BLOCK_LABELS);
  assert.deepEqual(slots.days.map(r => r.label), ["lunes", "martes", "miércoles", "jueves", "viernes", "sábado", "domingo"]);
  assert.deepEqual(slots.hours.filter(r => r.best).map(r => r.label), ["20–24 h"]);
  assert.deepEqual(slots.hours.filter(r => r.worst).map(r => r.label), ["8–12 h"]);
  for (const r of slots.hours.filter(r => !r.usable)) assert.deepEqual([r.value, r.text, r.best], [null, "—", false], "nobody scans at night here");
  for (const r of [...slots.hours, ...slots.days].filter(r => r.usable)) assert.match(r.text, /^(?:[+-][\d,]+|0) %$/);
  assert.ok(slots.days.filter(r => r.best).length <= 1 && slots.days.filter(r => r.worst).length <= 1);
  // Sales: the six blocks as times the usual rate, and no weekdays.
  const sales = {blocks: H.BLOCK_LABELS.map((_, block) => ({block, rateIdx: block === 5 ? 1.9 : block === 0 ? null : 0.8, n: block === 0 ? 0 : 6}))};
  const sold = H.timingSlots(pattern, sales);
  assert.deepEqual([sold.unit, sold.days], ["rate", null]);
  assert.deepEqual(sold.hours.map(r => r.text), ["—", "×0,8", "×0,8", "×0,8", "×0,8", "×1,9"]);
  assert.deepEqual(sold.hours.map(r => r.best), [false, false, false, false, false, true]);
  // Nothing to compare: nothing is marked.
  const flat = H.timingSlots({blocks: [{block: 0, value: 100, usable: true, n: 9}], weekdays: []});
  assert.ok(flat.hours.every(r => !r.best && !r.worst));
  assert.deepEqual(H.timingSlots(null).hours, []);
});

test("sellAnswers puts the best moment first, then when to post, then the worst", () => {
  const pattern = H.timingPattern(sellingWeeks()), advice = H.timingSummary(pattern);
  const answers = H.sellAnswers(advice);
  assert.deepEqual(answers.map(a => [a.key, a.name, a.tone]), [["best", "Domingo, 20–24 h", "good"], ["worst", "Martes, 8–12 h", "bad"]]);
  assert.equal(answers[0].note, "Se paga un 12 % por encima de lo normal de esa semana.");
  assert.equal(answers[1].note, "Se paga un 8 % por debajo de lo normal de esa semana.");
  const post = H.sellAnswers({...advice, sales: {advice: {best: 5, reason: "ventas", hint: [19, 20]}}});
  assert.deepEqual(post.map(a => a.key), ["best", "post", "worst"]);
  assert.deepEqual([post[1].label, post[1].name, post[1].tone], ["Cuándo se vende más", "De 20 a 24 h", null]);
  assert.equal(post[1].note, "Pon o iguala el precio hacia las 19-20 h, con 2 h (u 8 h si no vas a volver).");
  const only = H.sellAnswers({best: null, worst: null, sales: {advice: {best: 3, reason: "precio-alto", hint: [11, 12]}}});
  assert.deepEqual(only.map(a => [a.label, a.tone]), [["La franja con mejor precio", "good"]]);
  assert.deepEqual(H.sellAnswers({best: null, worst: null, sales: {advice: {best: null, reason: "pocos", hint: null}}}), []);
  assert.deepEqual(H.sellAnswers(null), []);
});

test("sellGroups offers the whole market, every category of the summary and the fishing groups", () => {
  const groups = H.sellGroups(marketOf([stock(1, {cat: "hierba", catLabel: "Hierba"}), stock(2), stock(3, {cat: "hierba", catLabel: "Hierba"})]));
  assert.deepEqual([groups.market.key, groups.market.ids], ["todo", null]);
  assert.deepEqual(groups.cats, [{key: "cat:metal", label: "metal", ids: [2]}, {key: "cat:hierba", label: "Hierba", ids: [1, 3]}]);
  assert.deepEqual(groups.fish.map(g => g.key), ["pesca", "crudo", "cocinado", "aceites"]);
  assert.deepEqual(H.sellGroups(null).cats, []);
});

test("the heatmap grows taller cells when asked and keeps its 42 cells and its one ring", () => {
  const pattern = H.timingPattern(sellingWeeks()), advice = H.timingSummary(pattern);
  const small = svgText(H.timingHeatmapSVG(pattern, {best: advice.best}).node);
  const tall = svgText(H.timingHeatmapSVG(pattern, {best: advice.best, cellH: 40, width: 720}).node);
  assert.match(small, /viewBox="0 0 440 236"/);
  assert.match(tall, /viewBox="0 0 720 306"/);
  for (const markup of [small, tall]) {
    assert.equal((markup.match(/<rect /g) ?? []).length, 42);
    assert.equal((markup.match(/stroke-width="2"/g) ?? []).length, 1);
    assert.ok(!/NaN|undefined/.test(markup));
  }
});

test("«Cuándo vender» is its own tab and «Qué farmear» has one column per profession", () => {
  const html = read("public/hermandad.html"), js = read("public/hermandad.js"), css = read("public/hermandad.css");
  assert.match(html, /<a href="#vender" data-tab="vender">Cuándo vender<\/a>/);
  assert.match(html, /id="screen-vender" data-screen/);
  const tabs = [...html.matchAll(/data-tab="(\w+)"/g)].map(m => m[1]);
  assert.deepEqual(tabs, ["hoy", "mercado", "compensa", "vender", "pesca", "balance", "cartera", "hermandad"]);
  assert.match(js, /const VIEWS = \["hoy", "mercado", "compensa", "vender", "pesca", "balance", "cartera", "hermandad"\];/);
  const vender = html.slice(html.indexOf('id="screen-vender"'), html.indexOf('id="screen-pesca"'));
  for (const id of ["sell-group", "sell-answer", "sell-holder", "sell-hours", "sell-days", "sell-table"]) assert.match(vender, new RegExp(`id="${id}"`), id);
  const pesca = html.slice(html.indexOf('id="screen-pesca"'), html.indexOf('id="screen-balance"'));
  assert.doesNotMatch(pesca, /id="sell-/, "the heatmap left the fishing tab");
  const profs = [...html.matchAll(/<section class="prof" data-prof="(\w+)"/g)].map(m => m[1]);
  assert.deepEqual(profs, ["mining", "herbalism", "skinning", "cloth"]);
  assert.deepEqual(profs, Object.keys(H.PROFESSIONS));
  for (const prof of profs) assert.match(html, new RegExp(`<h3 id="farm-h-${prof}">${H.PROFESSIONS[prof].label}</h3>`));
  assert.deepEqual([...html.matchAll(/data-skill="(\w+)"/g)].map(m => m[1]), ["mining", "herbalism", "skinning"], "cloth needs no skill");
  // A phone gets the page without sideways scroll: the wide table drops columns instead of asking for 1080 px.
  const phone = css.slice(css.indexOf("@media(max-width:760px)"));
  assert.match(phone, /\.market-table\{min-width:0\}/);
  assert.match(phone, /\.market-table th:nth-child\(4\)[^{]*\{display:none\}/);
});

test("the market picker opens the saved market, or the one its old name went into, else the first", () => {
  const markets = [{market: "Forever-Horde", items: 3}, {market: "CAMWOWEU4Realm4PvP-Alliance", items: 161,
    aliases: ["CAMWOWEU4Realm6PvP-Alliance", "Forever-Alliance"]}];
  assert.equal(H.pickMarket(markets, "CAMWOWEU4Realm4PvP-Alliance"), "CAMWOWEU4Realm4PvP-Alliance");
  assert.equal(H.pickMarket(markets, "Forever-Alliance"), "CAMWOWEU4Realm4PvP-Alliance", "a choice saved under an old name");
  assert.equal(H.pickMarket(markets, "CAMWOWEU4Realm6PvP-Alliance"), "CAMWOWEU4Realm4PvP-Alliance");
  assert.equal(H.pickMarket(markets, "Forever-Horde"), "Forever-Horde");
  assert.equal(H.pickMarket(markets, null), "Forever-Horde", "nothing saved: the first one");
  assert.equal(H.pickMarket(markets, "Otro reino-Alliance"), "Forever-Horde");
  assert.equal(H.pickMarket([], "Forever-Alliance"), null);
  assert.equal(H.pickMarket(undefined, "Forever-Alliance"), null);
  // The page uses it when it starts and on every poll, so a market folded while the page is open moves to the new one.
  const source = fs.readFileSync(new URL("../public/hermandad.js", import.meta.url), "utf8");
  assert.match(source, /state\.market = pickMarket\(me\.markets, saved\);/);
  assert.match(source, /const next = pickMarket\(me\.markets, state\.market\);/);
});
