/** The committed engine (public/sim/motor/) runs the requests src/simulador.mjs builds, for every spec and situation.
 * WoWSims' worker script runs here as it runs in the browser, in a context that stands in for a web worker: the test
 * plays the page's part of the protocol (wasmModuleRequest, ready, setID, raidSimJson). Few iterations: this checks that
 * the engine accepts what the page sends and answers with plausible numbers, not the numbers themselves. */
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import zlib from "node:zlib";
import {fileURLToPath} from "node:url";
import * as S from "../src/simulador.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const readJson = file => JSON.parse(fs.readFileSync(path.join(root, file), "utf8"));
const data = S.indexData(readJson("public/sim/datos.json"));
const variants = readJson("public/sim/variantes.json");

async function startEngine() {
  const listeners = [];
  let answer = null;
  const context = {console: {log() {}, info() {}, warn() {}, error: console.error}, crypto: globalThis.crypto, performance, TextEncoder, TextDecoder,
    setTimeout, clearTimeout, setInterval, clearInterval, queueMicrotask, WebAssembly, fetch: async () => { throw new Error("no network"); },
    addEventListener: (type, listener) => { if (type === "message") listeners.push(listener); }, removeEventListener() {},
    postMessage: message => answer?.(message)};
  context.globalThis = context;
  context.self = context;
  vm.createContext(context);
  const send = message => { for (const listener of [...listeners]) listener({data: message}); };
  const module = await WebAssembly.compile(zlib.gunzipSync(fs.readFileSync(path.join(root, "public/sim/motor/lib.wasm.gz"))));
  const ready = new Promise(resolve => {
    answer = message => {
      if (message?.msg === "wasmModuleRequest") send({msg: "wasmModule", module});
      else if (message?.msg === "ready") send({msg: "setID", id: "prueba"});
      else if (message?.msg === "idConfirm") resolve();
    };
  });
  vm.runInContext(fs.readFileSync(path.join(root, "public/sim/motor/sim_worker.js"), "utf8"), context, {filename: "sim_worker.js"});
  await ready;
  let count = 0;
  return request => new Promise(resolve => {
    const id = `prueba-${++count}`;
    answer = message => { if (message?.id === id) resolve(message.error ? {error: message.error} : S.readResult(message.outputData)); };
    send({msg: "raidSimJson", id, inputData: JSON.stringify(request)});
  });
}

/** The exporter's text for a base's own character. */
function exportOf(baseName) {
  const player = readJson(`public/sim/bases/${baseName}.json`).raid.parties[0].players[0];
  return JSON.stringify({class: Object.keys(S.CLASSES).find(key => `Class${key[0].toUpperCase()}${key.slice(1)}` === player.class),
    race: player.race.replace(/^Race/, ""), level: 60, talents: player.talentsString, flavor: "forever",
    professions: [player.profession1, player.profession2].filter(name => name && name !== "ProfessionUnknown").map(name => ({name, level: 300})),
    gear: {items: player.equipment.items.map(item => item.id ? item : null)}});
}

const BASES = [...new Set(Object.values(S.CLASSES).flatMap(cls => Object.values(cls.specs).map(spec => spec.base)).filter(Boolean))];

test("the engine sims every spec in every situation from what the page builds", async () => {
  const sim = await startEngine();
  for (const baseName of BASES) {
    const base = readJson(`public/sim/bases/${baseName}.json`);
    const character = S.parseExport(exportOf(baseName), data);
    const spec = S.specOf(character, data);
    const variant = spec.variant ? variants[character.classKey][spec.variant] : null;
    let bossDtps = 0;
    for (const situation of S.SITUATIONS) {
      const result = await sim(S.buildRequest({base, baseName, variant, character, situation, data, iterations: 20, seed: 5}));
      assert.equal(result.error, undefined, `${baseName} / ${situation.id}: ${result.error}`);
      // Every default character deals hundreds of DPS; the warrior's 46 in the movement fight was a stuck charge.
      assert.ok(result.dps > 300 && result.dps < 20000, `${baseName} / ${situation.id}: ${result.dps}`);
      if (!base.raid.tanks?.length) continue;
      // A tank holds threat and is hit; a pack hits it about as hard as the boss (as 4 or 8 bosses, it died every time).
      const {tps, dtps, tmi} = result.metrics;
      assert.ok(tps.avg > 1000 && dtps.avg > 100 && tmi.avg > 0, `${baseName} / ${situation.id}: ${JSON.stringify(result.metrics)}`);
      if (situation.id === "jefe") bossDtps = dtps.avg;
      if (situation.targets) assert.ok(dtps.avg < 2 * bossDtps, `${baseName} / ${situation.id}: ${dtps.avg} against ${bossDtps}`);
    }
  }
});

test("a simulation in chunks fights the very fights of one run", async () => {
  const sim = await startEngine();
  const base = readJson("public/sim/bases/warrior_dps.json");
  const character = S.parseExport(exportOf("warrior_dps"), data);
  const request = S.buildRequest({base, baseName: "warrior_dps", variant: variants.warrior.fury, character, situation: S.SITUATIONS[0], data, iterations: 300, seed: 3});
  const whole = await sim(request);
  const parts = [];
  for (const simOptions of S.splitRuns(request.simOptions, 100)) parts.push(await sim({...request, simOptions}));
  const split = S.combineResults(parts);
  assert.equal(split.iterations, 300);
  // Chunks seeded one apart would fight almost the same 100 fights three times: the same mean, by chance, and less spread.
  assert.ok(Math.abs(split.dps - whole.dps) < 1e-6 * whole.dps, `${split.dps} against ${whole.dps}`);
  assert.ok(Math.abs(split.stdev / whole.stdev - 1) < 0.01, `${split.stdev} against ${whole.stdev}`);
});

test("a point less in a talent the sim reads changes the fights, and a point more in one it never reads leaves them the same", async () => {
  // «¿Qué talentos me pongo?» weighs each talent by these differences, and does not sim again one that changed nothing.
  const sim = await startEngine();
  const base = readJson("public/sim/bases/warrior_dps.json");
  const character = S.parseExport(exportOf("warrior_dps"), data);
  const trees = readJson("public/sim/talentos.json").trees.warrior;
  const changed = (name, change) => {
    const tree = trees.findIndex(talents => talents.some(talent => talent.name === name));
    const points = S.talentPoints(trees, character.talents);
    points[tree][trees[tree].findIndex(talent => talent.name === name)] += change;
    return S.talentString(points);
  };
  const run = talents => sim(S.buildRequest({base, baseName: "warrior_dps", variant: variants.warrior.fury, character: {...character, talents},
    situation: S.SITUATIONS[0], data, iterations: 50, seed: 7}));
  const now = await run(character.talents);
  assert.ok((await run(changed("Cruelty", -1))).dps < now.dps, "a point of Cruelty is crit");
  // Iron Will resists stuns and charms: nothing in a boss fight. 52 points: the engine does not count them.
  assert.equal((await run(changed("Iron Will", 1))).dps, now.dps);
});

test("without buffs and consumables the same character deals less", async () => {
  const sim = await startEngine();
  const base = readJson("public/sim/bases/warrior_dps.json");
  const character = S.parseExport(exportOf("warrior_dps"), data);
  const jefe = S.SITUATIONS[0];
  const full = await sim(S.buildRequest({base, baseName: "warrior_dps", variant: variants.warrior.fury, character, situation: jefe, data, iterations: 200, seed: 9}));
  const bare = await sim(S.buildRequest({base, baseName: "warrior_dps", variant: variants.warrior.fury, character, situation: jefe, data, iterations: 200, seed: 9,
    options: {buffs: false, consumables: false}}));
  assert.ok(bare.dps < full.dps * 0.85, `${bare.dps} against ${full.dps}`);
});
