/** The simulator's pure helpers (src/simulador.mjs) against the committed engine data (public/sim/), and its routes in
 * the Worker. The engine itself (lib.wasm) is not run here: its answers are WoWSims' own. */
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import {fileURLToPath} from "node:url";
import * as S from "../src/simulador.mjs";
import worker from "../src/worker.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const readJson = file => JSON.parse(fs.readFileSync(path.join(root, file), "utf8"));
const data = S.indexData(readJson("public/sim/datos.json"));
const variants = readJson("public/sim/variantes.json");
const base = name => readJson(`public/sim/bases/${name}.json`);
const jefe = S.SITUATIONS.find(situation => situation.id === "jefe");

/** The exporter's text for a base's own character, with empty slots as the exporter writes them (null). */
function exportOf(baseName, changes = {}) {
  const player = base(baseName).raid.parties[0].players[0];
  return JSON.stringify({class: Object.keys(S.CLASSES).find(key => `Class${key[0].toUpperCase()}${key.slice(1)}` === player.class),
    race: player.race.replace(/^Race/, ""), level: 60, talents: player.talentsString, flavor: "forever", name: "Prueba",
    professions: [player.profession1, player.profession2].filter(name => name && name !== "ProfessionUnknown").map(name => ({name, level: 300})),
    gear: {items: player.equipment.items.map(item => item.id ? item : null)}, ...changes});
}

test("every spec with a base has its base file, and every variant the specs pick exists", () => {
  for (const cls of Object.values(S.CLASSES)) {
    for (const spec of Object.values(cls.specs)) {
      if (!spec.base) { assert.equal(spec.role, "sanador"); continue; }
      const request = base(spec.base);
      assert.ok(request.raid.parties[0].players.slice(1).every(player => Object.keys(player).length === 0), "the player sims alone");
      assert.ok(request.raid.parties[0].players[0].rotation, `${spec.base} has a rotation`);
      assert.equal(request.raid.parties[0].players[0].database, undefined, "bases carry no database: the page builds it");
    }
  }
  for (const [cls, names] of Object.entries({warrior: ["fury", "fury_2h", "arms"], mage: ["arcane", "arcane_fire", "fire", "ffb", "frost"],
    rogue: ["default"], warlock: ["aff_wrack", "demo_fire_brand", "demo_shadow_brand", "destro", "sm_ruin"]})) {
    for (const name of names) assert.equal(variants[cls][name].rotation.type, "TypeAPL", `${cls}/${name}`);
  }
});

test("an export is read with its gear in the right slots, even with empty slots in between", () => {
  const character = S.parseExport(exportOf("warrior_dps"), data);
  assert.equal(character.classKey, "warrior");
  assert.equal(character.className, "Guerrero");
  assert.equal(character.race, "RaceOrc");
  assert.deepEqual(character.professions.map(entry => entry.profession), ["Engineering", "Blacksmithing"]);
  assert.deepEqual(character.warnings, []);
  const player = base("warrior_dps").raid.parties[0].players[0];
  assert.deepEqual(character.gear.map(spec => spec?.id ?? 0), player.equipment.items.map(item => item.id ?? 0));
  // A hunter with no off hand: the ranged weapon after the gap stays a ranged weapon.
  const hunter = JSON.parse(exportOf("hunter_dps"));
  hunter.gear.items[15] = null;
  const read = S.parseExport(JSON.stringify(hunter), data);
  assert.equal(read.gear[15], null);
  assert.equal(read.gear[16]?.id, base("hunter_dps").raid.parties[0].players[0].equipment.items[16].id);
});

test("the export's random suffix and enchant are kept, unknown items are left out with a warning", () => {
  const text = JSON.parse(exportOf("rogue_dps"));
  text.gear.items[0] = {id: 99999999, enchant: 5};
  text.gear.items[4] = {id: text.gear.items[4].id, enchant: 1891, random_suffix: 12718};
  const character = S.parseExport(JSON.stringify(text), data);
  assert.equal(character.gear[0], null);
  assert.deepEqual(character.gear[4], {id: text.gear.items[4].id, enchant: 1891, randomSuffix: 12718});
  assert.match(character.warnings.join(" "), /99999999/);
});

test("bad pastes say what to do", () => {
  assert.throws(() => S.parseExport("hola", data), /WoWSims Exporter/);
  assert.throws(() => S.parseExport('{"items":[{"id":647}]}', data), /bolsas/);
  assert.throws(() => S.parseExport('{"class":"deathknight"}', data), /No reconozco la clase/);
  assert.throws(() => S.parseBags(exportOf("mage_dps")), /tu personaje/);
  assert.match(S.parseExport(exportOf("mage_dps", {level: 52, flavor: "classic"}), data).warnings.join(" "), /nivel 52.*|otra versión/);
});

test("talent points per tree and the spec and rotation they pick", () => {
  assert.deepEqual(S.treePoints("5532220115001321--5553"), [33, 0, 18]);
  assert.deepEqual(S.treePoints(""), [0, 0, 0]);
  const specOf = (baseName, changes) => S.specOf(S.parseExport(exportOf(baseName, changes), data), data);
  assert.equal(specOf("warrior_dps").variant, "fury");
  assert.equal(specOf("warrior_dps", {spec: "arms"}).variant, "arms");
  const twoHanded = JSON.parse(exportOf("warrior_dps"));
  twoHanded.gear.items[14] = {id: 647};
  twoHanded.gear.items[15] = null;
  assert.equal(S.specOf(S.parseExport(JSON.stringify(twoHanded), data), data).variant, "fury_2h");
  assert.equal(specOf("mage_dps", {talents: "050205223101311531-5500003-003"}).variant, "arcane");
  assert.equal(specOf("mage_dps", {talents: "050205203100311531-525000012001-003"}).variant, "arcane_fire");
  assert.equal(specOf("mage_dps", {talents: "-5550000123011303-2035010311013002"}).variant, "ffb");
  assert.equal(specOf("mage_dps", {talents: "0502052001001-55500001230133031-003"}).variant, "fire");
  assert.equal(specOf("mage_dps", {talents: "203205-5-053500011121331251"}).variant, "frost");
  assert.equal(specOf("warlock_dps", {talents: "2550002013520105--0550205003"}).variant, "sm_ruin");
  assert.equal(specOf("warlock_dps", {talents: "2550002013--0050355103101351"}).variant, "destro");
  const healer = specOf("priest_dps", {spec: "holy_disc"});
  assert.equal(healer.base, null);
  assert.equal(healer.role, "sanador");
});

test("the three tanks sim with their own base and rotation, and in the packs and on the move they are hit like by the boss", () => {
  const specOf = (baseName, changes) => S.specOf(S.parseExport(exportOf(baseName, changes), data), data);
  const warrior = specOf("warrior_protection");
  assert.deepEqual([warrior.key, warrior.base, warrior.specId, warrior.role, warrior.variant], ["protection", "warrior_protection", 17, "tanque", null]);
  const bear = specOf("druid_feralbear", {spec: "feral_bear"});
  assert.deepEqual([bear.base, bear.specId, bear.role, bear.variant], ["druid_feralbear", 3, "tanque", null]);
  assert.equal(specOf("druid_feralbear").base, "druid_feralcat", "a feral druid the exporter does not call a bear sims as a cat");
  const paladin = specOf("paladin_protection");
  assert.deepEqual([paladin.base, paladin.specId, paladin.role], ["paladin_protection", 8, "tanque"]);
  for (const name of ["warrior_protection", "druid_feralbear", "paladin_protection"]) {
    assert.deepEqual(base(name).raid.tanks, [{type: "Player"}], `${name} is the raid's tank`);
    assert.ok(base(name).raid.parties[0].players[0].healingModel.hps > 0, `${name} is healed`);
  }
  const character = S.parseExport(exportOf("druid_feralbear", {spec: "feral_bear"}), data);
  const fight = id => S.buildRequest({base: base("druid_feralbear"), baseName: "druid_feralbear", character, data,
    situation: S.SITUATIONS.find(situation => situation.id === id)});
  // The bear's page has its boss hit for 7640; here every tank faces the Raid Target preset's 6260, split among the pack.
  assert.equal(base("druid_feralbear").encounter.targets[0].minBaseDamage, 7640);
  assert.equal(fight("jefe").encounter.targets[0].minBaseDamage, 6260);
  assert.ok(fight("mazmorra").encounter.targets.every(target => target.minBaseDamage === 1565));
  assert.ok(fight("aoe").encounter.targets.every(target => target.minBaseDamage === 783));
  // The bear charges in from 25 yards like the fury warrior: in the movement fight it starts in range.
  assert.equal(fight("jefe").raid.parties[0].players[0].distanceFromTarget, 25);
  assert.equal(fight("movimiento").raid.parties[0].players[0].distanceFromTarget, 5);
  assert.equal(fight("jefe").raid.parties[0].players[0].rotation.type, base("druid_feralbear").raid.parties[0].players[0].rotation.type);
});

test("who may wear what follows WoWSims' class tables", () => {
  const plate = data.raw.items.find(item => item.type === 5 && item.armorType === 4);
  const twoHandSword = data.items.get(647);
  const shield = data.raw.items.find(item => item.type === 13 && item.weaponType === 7);
  const oneHandSword = data.raw.items.find(item => item.type === 13 && item.weaponType === 9 && item.handType === 2);
  const wand = data.raw.items.find(item => item.type === 14 && item.rangedWeaponType === 5);
  const rules = data.rules;
  assert.equal(S.canEquip(plate, 1, 16, 4, rules), true, "warrior wears plate");
  assert.equal(S.canEquip(plate, 8, 6, 4, rules), false, "mage does not");
  assert.equal(S.canEquip(twoHandSword, 4, 11, 14, rules), false, "rogue has no two-handers");
  assert.equal(S.canEquip(twoHandSword, 2, 9, 14, rules), true, "paladin has");
  assert.equal(S.canEquip(twoHandSword, 1, 16, 15, rules), false, "no two-hander in the off hand");
  assert.equal(S.canEquip(oneHandSword, 2, 9, 15, rules), false, "paladin does not dual wield");
  assert.equal(S.canEquip(oneHandSword, 1, 16, 15, rules), true, "warrior does");
  assert.equal(S.canEquip(shield, 2, 9, 15, rules), true, "paladin uses a shield");
  assert.equal(S.canEquip(wand, 5, 10, 16, rules), true, "priest uses a wand");
  assert.equal(S.canEquip(wand, 1, 16, 16, rules), false, "warrior does not");
});

test("a request carries the data of what the player wears and uses, as the site builds it", () => {
  const character = S.parseExport(exportOf("warrior_dps"), data);
  const request = S.buildRequest({base: base("warrior_dps"), baseName: "warrior_dps", variant: variants.warrior.fury, character, situation: jefe,
    data, iterations: 500, seed: 3});
  const player = request.raid.parties[0].players[0];
  assert.deepEqual(request.simOptions, {iterations: 500, randomSeed: "3", debugFirstIteration: false});
  assert.equal(player.rotation.type, "TypeAPL");
  const worn = new Set(character.gear.filter(Boolean).map(spec => spec.id));
  assert.deepEqual(new Set(player.database.items.map(item => item.id)), worn);
  for (const item of player.database.items) for (const field of ["icon", "quality", "reqLvl"]) assert.equal(item[field], undefined, field);
  const enchants = new Set(player.equipment.items.filter(item => item.enchant).map(item => item.enchant));
  assert.deepEqual(new Set(player.database.enchants.map(enchant => enchant.effectId)), enchants);
  const consumableIds = new Set(player.database.consumables.map(consumable => consumable.id));
  for (const id of player.consumables.potions) if (data.consumables.has(id)) assert.ok(consumableIds.has(id), `potion ${id}`);
  const effectIds = new Set(player.database.spellEffects.map(effect => effect.id));
  for (const consumable of player.database.consumables) for (const id of consumable.effectIds ?? []) if (data.spellEffects.has(id)) assert.ok(effectIds.has(id));
  assert.equal(player.database.itemEffectRandPropPoints.length, data.raw.randPropPoints.length);
});

test("ring enchants need Enchanting, and buffs and consumables can be left out", () => {
  const text = JSON.parse(exportOf("warrior_dps"));
  text.gear.items[10] = {...text.gear.items[10], enchant: 2928};
  const character = S.parseExport(JSON.stringify(text), data);
  const request = S.buildRequest({base: base("warrior_dps"), character, situation: jefe, data, options: {buffs: false, consumables: false}});
  const player = request.raid.parties[0].players[0];
  assert.equal(player.equipment.items[10].enchant, undefined);
  assert.deepEqual(player.consumables, {});
  assert.deepEqual(request.raid.buffs, {});
  assert.deepEqual(request.raid.debuffs, {});
  const enchanter = S.parseExport(JSON.stringify({...text, professions: [{name: "Enchanting", level: 300}]}), data);
  assert.equal(S.buildRequest({base: base("warrior_dps"), character: enchanter, situation: jefe, data}).raid.parties[0].players[0]
    .equipment.items[10].enchant, 2928);
});

test("each situation is its fight: presets for the bosses, lower copies of the raid target for the packs", () => {
  const character = S.parseExport(exportOf("warrior_dps"), data);
  const fight = id => S.buildRequest({base: base("warrior_dps"), baseName: "warrior_dps", character, data,
    situation: S.SITUATIONS.find(situation => situation.id === id)});
  assert.deepEqual(fight("jefe").encounter, base("warrior_dps").encounter);
  assert.deepEqual(fight("movimiento").encounter.targets.map(target => target.id), [31147]);
  assert.deepEqual(fight("adds").encounter.targets.map(target => target.id), [99999, 99998]);
  const dungeon = fight("mazmorra").encounter;
  assert.equal(dungeon.targets.length, 4);
  assert.ok(dungeon.targets.every(target => target.level === 61 && target.id === 31146 && target.minBaseDamage === 1565));
  assert.equal(dungeon.duration, 40);
  assert.equal(fight("aoe").encounter.targets.length, 8);
  // The warrior charges in from 25 yards; in the movement fight it starts in range, elsewhere where the site puts it.
  assert.equal(fight("jefe").raid.parties[0].players[0].distanceFromTarget, 25);
  assert.equal(fight("movimiento").raid.parties[0].players[0].distanceFromTarget, 5);
  const hunter = S.parseExport(exportOf("hunter_dps"), data);
  const ranged = S.buildRequest({base: base("hunter_dps"), baseName: "hunter_dps", character: hunter, data,
    situation: S.SITUATIONS.find(situation => situation.id === "movimiento")});
  assert.equal(ranged.raid.parties[0].players[0].distanceFromTarget, base("hunter_dps").raid.parties[0].players[0].distanceFromTarget);
});

test("the engine's answer is read with its 95 % margin", () => {
  const read = S.readResult(JSON.stringify({raidMetrics: {dps: {avg: 1000, stdev: 50}}, iterationsDone: 2500}));
  assert.equal(read.dps, 1000);
  assert.ok(Math.abs(read.margin - 1.96 * 50 / 50) < 1e-9);
  assert.equal(S.readResult(JSON.stringify({error: {message: "boom"}})).error, "boom");
  assert.match(S.readResult("{nope").error, /no se puede leer/);
  assert.match(S.readResult("{}").error, /daño/);
});

test("a tank's answer gives threat, damage taken, TMI and usable rage per second, and «¿Qué me pongo?» can look after each", () => {
  const answer = {iterationsDone: 400, avgIterationDuration: 180, raidMetrics: {dps: {avg: 575, stdev: 30}, parties: [{players: [{
    threat: {avg: 1890, stdev: 95}, dtps: {avg: 840, stdev: 72}, tmi: {avg: 30, stdev: 8},
    resources: [{type: "ResourceTypeRage", gain: 900000, actualGain: 720000}, {type: "ResourceTypeRage", gain: 36000, actualGain: 36000},
      {type: "ResourceTypeRage", gain: -500000, actualGain: -500000}, {type: "ResourceTypeHealth", gain: -9000000, actualGain: -8000000}]}]}]}};
  const read = S.readResult(JSON.stringify(answer));
  assert.deepEqual(read.metrics, {dps: {avg: 575, stdev: 30}, tps: {avg: 1890, stdev: 95}, dtps: {avg: 840, stdev: 72}, tmi: {avg: 30, stdev: 8}});
  assert.equal(read.rage, (720000 + 36000) / 400 / 180, "usable rage gained, per fight and second; spending and health do not count");
  assert.deepEqual(S.goalValue(read, "tps"), {value: 1890, margin: 1.96 * 95 / 20});
  assert.deepEqual(S.goalValue(read, "dps"), {value: 575, margin: 1.96 * 30 / 20});
  assert.equal(S.goalValue({dps: 900, stdev: 40, iterations: 100}, "tmi"), null);
  assert.equal(S.GOALS.tmi.better, -1, "less TMI is better");
  assert.equal(S.GOALS.tps.better, 1);
  // Two chunks put together: every metric and the rage, weighted by their fights.
  const other = S.readResult(JSON.stringify({...answer, iterationsDone: 100, raidMetrics: {...answer.raidMetrics, parties: [{players: [{
    ...answer.raidMetrics.parties[0].players[0], threat: {avg: 1990, stdev: 95}, resources: []}]}]}}));
  const both = S.combineResults([read, other]);
  assert.equal(both.iterations, 500);
  assert.ok(Math.abs(both.metrics.tps.avg - (400 * 1890 + 100 * 1990) / 500) < 1e-9);
  assert.ok(Math.abs(both.metrics.dtps.avg - 840) < 1e-9);
  assert.ok(Math.abs(both.rage - 400 * read.rage / 500) < 1e-12);
});

test("a simulation goes in chunks of a fixed size with seeds of their own, and their results add up as one", () => {
  const chunks = S.splitRuns({iterations: 3000, randomSeed: "20261209", debugFirstIteration: false});
  assert.deepEqual(chunks.map(chunk => chunk.iterations), [500, 500, 500, 500, 500, 500]);
  assert.deepEqual(chunks.map(chunk => chunk.randomSeed), ["20261209", "20261210", "20261211", "20261212", "20261213", "20261214"]);
  assert.equal(chunks[5].debugFirstIteration, false);
  assert.deepEqual(S.splitRuns({iterations: 1001, randomSeed: "7"}).map(chunk => chunk.iterations), [334, 334, 333]);
  assert.deepEqual(S.splitRuns({iterations: 20, randomSeed: "5"}), [{iterations: 20, randomSeed: "5"}]);
  // Two chunks of known fights: together, the mean and spread of all ten fights.
  const describe = values => {
    const mean = values.reduce((sum, value) => sum + value, 0) / values.length;
    return {dps: mean, stdev: Math.sqrt(values.reduce((sum, value) => sum + (value - mean) ** 2, 0) / values.length), iterations: values.length};
  };
  const fights = [[900, 1000, 1100, 1000], [1200, 800, 1000, 1000, 1050, 950]];
  const whole = describe(fights.flat());
  const combined = S.combineResults(fights.map(describe));
  assert.equal(combined.iterations, 10);
  assert.ok(Math.abs(combined.dps - whole.dps) < 1e-9);
  assert.ok(Math.abs(combined.stdev - whole.stdev) < 1e-9);
  assert.ok(Math.abs(combined.margin - 1.96 * whole.stdev / Math.sqrt(10)) < 1e-9);
  assert.equal(S.combineResults([...fights.map(describe), {error: "boom"}]).error, "boom");
});

test("the bag export is read without repeats", () => {
  assert.deepEqual(S.parseBags('{"items":[{"id":647,"enchant":1900},{"id":647,"enchant":1900},null,{"id":19107},{"id":0}]}'),
    [{id: 647, enchant: 1900}, {id: 19107}]);
  assert.throws(() => S.parseBags("[]"), /bolsas/);
});

test("swaps put each bag item where the character may wear it", () => {
  const character = S.parseExport(exportOf("warrior_dps"), data);
  const worn = character.gear;
  const ring = worn[10];
  const swaps = S.gearSwaps(character, [{id: 647, enchant: 1900}, ring, {id: 19107}], 16, data);
  const destiny = swaps.filter(swap => swap.spec.id === 647);
  assert.deepEqual(destiny.map(swap => swap.slot), [14], "a two-hander only in the main hand");
  assert.equal(destiny[0].gear[15], null, "and it empties the off hand");
  assert.ok(!swaps.some(swap => swap.spec.id === ring.id && swap.slot === 10), "the same ring in the same slot is not a swap");
  const plate = data.raw.items.find(item => item.type === 5 && item.armorType === 4);
  assert.deepEqual(S.gearSwaps(S.parseExport(exportOf("mage_dps"), data), [{id: plate.id}], 6, data), [], "a mage is offered no plate");
});

test("the best gear takes the best gain of each slot and never one item twice", () => {
  const character = S.parseExport(exportOf("warrior_dps"), data);
  const swap = (slot, id, gain) => ({slot, spec: {id}, gain, gear: Object.assign([...character.gear], {[slot]: {id}})});
  const {gear, chosen} = S.bestGear(character, [swap(0, 1, 30), swap(0, 2, 20), swap(10, 3, 15), swap(11, 3, 14), swap(11, 4, 10), swap(4, 5, -2)]);
  assert.deepEqual(chosen.map(entry => [entry.slot, entry.spec.id]), [[0, 1], [10, 3], [11, 4]]);
  assert.equal(gear[0].id, 1);
  assert.equal(gear[4].id, character.gear[4].id);
});

const env = {ASSETS: {async fetch(request) {
  const url = new URL(request.url);
  return new Response("asset:" + url.pathname + url.search, {status: 200, headers: {"Content-Type": "text/plain"}});
}}};

test("the simulator is public, allows WebAssembly and keeps versioned engine files", async () => {
  const page = await worker.fetch(new Request("https://especulador.test/simulador"), env);
  assert.equal(page.status, 200);
  assert.equal(await page.text(), "asset:/simulador.html");
  assert.match(page.headers.get("Content-Security-Policy"), /script-src 'self' 'wasm-unsafe-eval';/);
  assert.equal(page.headers.get("Cache-Control"), "private, no-store");
  const engine = await worker.fetch(new Request("https://especulador.test/sim/motor/lib.wasm.gz?v=abc"), env);
  assert.equal(await engine.text(), "asset:/sim/motor/lib.wasm.gz", "the version query does not reach the assets");
  assert.equal(engine.headers.get("Cache-Control"), "private, max-age=31536000, immutable");
  const version = await worker.fetch(new Request("https://especulador.test/sim/motor/version.json?v=abc"), env);
  assert.equal(version.headers.get("Cache-Control"), "private, no-store", "the version file is never kept");
  const base = await worker.fetch(new Request("https://especulador.test/sim/bases/warrior_dps.json"), env);
  assert.equal(base.headers.get("Cache-Control"), "private, no-store", "an unversioned file is not kept");
  const panel = await worker.fetch(new Request("https://especulador.test/hermandad"), env);
  assert.match(panel.headers.get("Content-Security-Policy"), /script-src 'self';/, "the panel keeps its CSP without WebAssembly");
});

test("only the engine's own files are served from /sim/", async () => {
  for (const pathname of ["/sim/../wrangler.jsonc", "/sim/bases/../datos.json.bak", "/sim/motor/otro.js", "/sim/bases/Warrior.json"]) {
    const response = await worker.fetch(new Request("https://especulador.test" + pathname), env);
    assert.notEqual(await response.text(), "asset:" + pathname, pathname);
  }
});
