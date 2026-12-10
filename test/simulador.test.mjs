/** The simulator's pure helpers (src/simulador.mjs) against the committed engine data (public/sim/), and its routes in
 * the Worker. The engine itself (lib.wasm) is not run here: its answers are WoWSims' own. */
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import {fileURLToPath} from "node:url";
import * as S from "../src/simulador.mjs";
import worker from "../src/worker.mjs";
import {dataVersion} from "../scripts/version-datos.mjs";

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

test("the data's version is that of the files: a browser that kept the old ones asks for the new", () => {
  // The page asks for public/sim/*.json and the bases with it, and the browser keeps each version for good.
  assert.equal(readJson("public/sim/motor/version.json").datos, dataVersion(root),
    "Has cambiado datos del simulador sin su versión: ejecuta node scripts/version-datos.mjs");
});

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

test("a simulation goes in chunks of a fixed size that share out its fights, and their results add up as one", () => {
  const chunks = S.splitRuns({iterations: 3000, randomSeed: "20261209", debugFirstIteration: false});
  assert.deepEqual(chunks.map(chunk => chunk.iterations), [500, 500, 500, 500, 500, 500]);
  // The engine seeds fight i with the seed plus i: each chunk starts where the one before stopped.
  assert.deepEqual(chunks.map(chunk => chunk.randomSeed), ["20261209", "20261709", "20262209", "20262709", "20263209", "20263709"]);
  assert.equal(chunks[5].debugFirstIteration, false);
  assert.deepEqual(S.splitRuns({iterations: 1001, randomSeed: "7"}).map(chunk => [chunk.iterations, chunk.randomSeed]),
    [[334, "7"], [334, "341"], [333, "675"]]);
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

test("«Cambiar» offers what the character may wear in the slot, best first, and finds any of it by name, number or link", () => {
  const warrior = S.parseExport(exportOf("warrior_dps"), data);
  const fury = S.specOf(warrior, data);
  const head = S.slotCandidates(warrior, 0, fury, data);
  assert.ok(head.length > 50);
  assert.ok(head.every(item => item.type === 1 && (item.quality ?? 0) >= 2 && S.itemLevel(item) >= S.PICKER_MIN_LEVEL && !item.randomSuffix));
  assert.ok(head.every(item => S.itemWorth(item, "warrior_dps") > 0 || item.itemEffects?.length),
    "a warrior is offered nothing without Strength, Agility, hit or the like, or an effect");
  assert.ok(S.itemWorth(head[0], "warrior_dps") >= S.itemWorth(head.at(-1), "warrior_dps"), "best first");
  assert.ok(!S.slotCandidates(S.parseExport(exportOf("mage_dps"), data), 4, S.specOf(S.parseExport(exportOf("mage_dps"), data), data), data)
    .some(item => item.armorType > 1), "a mage is offered cloth only");
  // An orc is offered no Alliance piece (a Grand Marshal's weapon, sold only by Alliance vendors), a night elf no Horde
  // piece; and the same unique ring is not offered for the other finger.
  const mainHands = S.slotCandidates(warrior, 14, fury, data).map(item => item.name);
  assert.ok(mainHands.includes("High Warlord's Battle Axe") && !mainHands.includes("Grand Marshal's Sunderer"));
  const nightElf = S.slotCandidates({...warrior, race: "RaceNightElf"}, 14, fury, data).map(item => item.name);
  assert.ok(nightElf.includes("Grand Marshal's Sunderer") && !nightElf.includes("High Warlord's Battle Axe"));
  assert.ok(!S.slotCandidates(warrior, 11, fury, data).some(item => item.id === warrior.gear[10].id && data.items.get(item.id).unique));
  // A two-hander in the main hand leaves nothing for the off hand.
  const twoHanded = {...warrior, gear: S.gearWith(warrior.gear, 14, data.items.get(647), data)};
  assert.equal(twoHanded.gear[15], null);
  assert.deepEqual(S.slotCandidates(twoHanded, 15, fury, data), []);
  const lionheart = data.items.get(12640);
  assert.deepEqual(S.searchItems(head, "corazon de LEON", {12640: "Yelmo corazón de león"}), [lionheart], "Spanish, without accents or case");
  assert.deepEqual(S.searchItems(head, "lionheart helm"), [lionheart], "English");
  assert.deepEqual(S.searchItems(head, "12640"), [lionheart]);
  assert.deepEqual(S.searchItems(head, "https://www.wowhead.com/forever/es/item=12640/yelmo-corazon-de-leon"), [lionheart]);
  assert.equal(S.searchItems(head, "").length, head.length);
  assert.equal(S.statLine(lionheart), "Fue 18 · Golpe 20 · Crít. 28");
});

test("where a piece comes from, by the groups the search over the whole game lets a player leave out", () => {
  assert.deepEqual(S.sourceGroups(data.items.get(18821)), ["banda"], "Quick Strike Ring drops in Molten Core");
  const conqueror = data.raw.items.find(item => item.name === "Conqueror's Spaulders");
  assert.deepEqual(S.sourceGroups(conqueror), ["banda"], "a quest of Ahn'Qiraj's tokens is a raid's");
  assert.deepEqual(S.sourceGroups(data.items.get(12640)), ["fabricado"]);
  assert.deepEqual(S.sourceGroups(data.items.get(11815)), ["mundo"], "Hand of Justice drops in a dungeon");
  assert.deepEqual(S.sourceGroups(data.items.get(18831)), ["jcj"], "a High Warlord's weapon: PvP, though a vendor sells it");
  // With no source known: a raid's from item level 66 (Molten Core's), the world's below.
  assert.deepEqual(S.sourceGroups({scalingOptions: {0: {ilvl: 70}}}), ["banda"]);
  assert.deepEqual(S.sourceGroups({scalingOptions: {0: {ilvl: 59}}}), ["mundo"]);
  const warrior = S.parseExport(exportOf("warrior_dps"), data);
  const candidates = S.gameCandidates(warrior, S.specOf(warrior, data), data, {perSlot: 2, allowed: item => S.sourceGroups(item).includes("fabricado")});
  const heads = candidates(warrior.gear, 0);
  assert.equal(heads.length, 2);
  assert.ok(heads.every(item => item.id !== warrior.gear[0].id && item.sources?.includes("crafted")), "not what is worn, and only what is allowed");
  assert.ok(candidates(warrior.gear, 12).length > 2, "a trinket slot tries more: a trinket is mostly an effect");
});

/** A made-up world of two slots for the search over the whole game: each point of Strength is worth 1, each of hit 1.5
 * up to a cap of 40, and the guard loses 1 for each point of Strength. Nothing is worn. */
function hitWorld() {
  const items = new Map([[1, {id: 1, str: 20}], [2, {id: 2, hit: 40}], [3, {id: 3, hit: 40}], [4, {id: 4, str: 25}]]);
  const world = {items, enchantsByEffect: new Map()};
  const pools = {0: [1, 2], 1: [3, 4]};
  const candidates = (gear, slot) => (pools[slot] ?? []).filter(id => id !== gear[slot]?.id).map(id => items.get(id));
  const worn = {gear: Array(S.SLOTS).fill(null)};
  const evaluate = async gear => {
    const worn = gear.filter(Boolean).map(spec => items.get(spec.id));
    const strength = worn.reduce((sum, item) => sum + (item.str ?? 0), 0), hit = worn.reduce((sum, item) => sum + (item.hit ?? 0), 0);
    return {value: strength + 1.5 * Math.min(hit, 40), margin: 0.5, guard: 100 - strength};
  };
  return {character: worn, data: world, candidates, evaluate, screen: 10, confirm: 40, screenSeed: 1, confirmSeed: 2};
}

test("the search over the whole game combines the best of each slot and tries again on what it left: past the hit cap, hit adds nothing", async () => {
  const options = hitWorld();
  const found = await S.searchGear(options);
  // Round 1: both hit pieces gain 60 alone, but together only 60 (the cap); round 2 trades the neck's hit for Strength.
  assert.deepEqual([found.gear[0].id, found.gear[1].id, found.value], [2, 4, 85]);
  assert.deepEqual(found.steps.map(step => [step.round, step.swaps.map(swap => swap.spec.id), step.gained]), [[1, [2, 3], 60], [2, [4], 25]]);
  assert.deepEqual(found.options.map(swap => [swap.spec.id, swap.gain]), [[2, 60], [3, 60], [4, 25], [1, 20]], "each piece alone against the worn gear");
  // A guard that loses 1 for each point of Strength, at most 20 % of 100: the 25-Strength neck never goes in.
  const guarded = await S.searchGear({...options, guardSlack: 0.2});
  assert.deepEqual([guarded.gear[0].id, guarded.gear[1].id, guarded.value, guarded.guard], [1, 3, 80, 80]);
  assert.deepEqual(found.upgrades, [], "no piece is confirmed alone unless asked");
});

test("the pieces that gain most on their own are confirmed alone, each once, within the guard, which may be another's", async () => {
  const options = hitWorld();
  const asked = [];
  const evaluate = async (gear, iterations, seed) => {
    asked.push(`${gear.map(spec => spec?.id ?? 0).slice(0, 2).join("+")}:${iterations}:${seed}`);
    return options.evaluate(gear);
  };
  // The first hit piece may also go in the second slot, like a ring in either finger: it is confirmed once. A fifth piece
  // does what it does in the first slot: the same fights, so it is its twin.
  options.data.items.set(5, {id: 5, hit: 40});
  const candidates = (gear, slot) => [...options.candidates(gear, slot), ...(slot === 0 && gear[0]?.id !== 5 ? [options.data.items.get(5)] : []),
    ...(slot === 1 && gear[1]?.id !== 2 ? [options.data.items.get(2)] : [])];
  const found = await S.searchGear({...options, evaluate, candidates, upgrades: 3});
  assert.deepEqual(found.upgrades.map(swap => [swap.spec.id, swap.slot, swap.gain, swap.confirmed, swap.twins.map(spec => spec.id)]),
    [[2, 0, 60, true, [5]], [3, 1, 60, true, [2]], [4, 1, 25, true, []]]);
  for (const piece of ["2+0", "0+3", "0+4"]) assert.ok(asked.includes(`${piece}:40:2`), `${piece} is confirmed with the confirming fights`);
  for (const piece of ["1+0", "0+2", "5+0"]) assert.ok(!asked.includes(`${piece}:40:2`), `${piece}: only the best three, each once, and no twin`);
  // Within a guard of 20 % of what is worn, the 25-Strength neck is not an upgrade; of 20 % of 90, it is (75 ≥ 72).
  const guarded = await S.searchGear({...options, upgrades: 4, guardSlack: 0.2});
  assert.deepEqual(guarded.upgrades.map(swap => swap.spec.id), [2, 3, 1]);
  const loose = await S.searchGear({...options, guardSlack: 0.2, guardBase: 90});
  assert.deepEqual([loose.gear[0].id, loose.gear[1].id, loose.value], [2, 4, 85]);
});

test("a piece put on keeps the enchant of the one it replaces when it fits", () => {
  const warrior = S.parseExport(exportOf("warrior_dps"), data);
  const head = warrior.gear[0];
  assert.ok(head.enchant, "the base's head is enchanted");
  const other = S.slotCandidates(warrior, 0, S.specOf(warrior, data), data).find(item => item.id !== head.id);
  assert.deepEqual(S.gearWith(warrior.gear, 0, other, data)[0], {id: other.id, enchant: head.enchant});
  const ring = S.slotCandidates(warrior, 10, S.specOf(warrior, data), data).find(item => item.id !== warrior.gear[10].id);
  assert.deepEqual(S.gearWith(warrior.gear, 0, ring, data)[0], {id: ring.id}, "a head enchant does not go on a ring");
  assert.equal(S.gearWith(warrior.gear, 0, null, data)[0], null);
  assert.deepEqual(S.gearWith(warrior.gear, 0, other, data).slice(1), warrior.gear.slice(1));
});

test("other talents keep the spec unless they take it to a branch with the same base", () => {
  const fury = S.parseExport(exportOf("warrior_dps"), data);
  const arms = S.withTalents(fury, "30303213132215201-55050000002-2", data);
  assert.deepEqual([arms.specKey, S.specOf(arms, data).variant, arms.points.join("/")], ["arms", "arms", "32/17/2"]);
  const prot = S.parseExport(exportOf("warrior_protection"), data);
  assert.equal(S.withTalents(prot, "30303213002-050530045122100231", data).specKey, "protection", "a tank stays a tank");
  const bear = S.parseExport(exportOf("druid_feralbear", {spec: "feral_bear"}), data);
  assert.equal(S.withTalents(bear, "050021-53200032123012125001-055", data).specKey, "feral_bear");
});

const talentData = readJson("public/sim/talentos.json");

test("every class has its three trees and every WoWSims build is one the game allows", () => {
  for (const [classKey, cls] of Object.entries(S.CLASSES)) {
    const trees = talentData.trees[classKey];
    assert.equal(trees.length, 3, classKey);
    for (const tree of trees) {
      // Row by row, left to right, as the talent string reads them; a prerequisite comes before or beside its talent.
      tree.forEach((talent, index) => {
        if (index) assert.ok(talent.row > tree[index - 1].row || (talent.row === tree[index - 1].row && talent.col > tree[index - 1].col), `${classKey} ${talent.name}`);
        if (talent.prereq !== undefined) assert.ok(tree[talent.prereq] && tree[talent.prereq].row <= talent.row, `${classKey} ${talent.name}`);
      });
    }
    for (const spec of Object.values(cls.specs).filter(spec => spec.base)) {
      for (const build of [{name: "base", talents: base(spec.base).raid.parties[0].players[0].talentsString}, ...talentData.builds[spec.base]]) {
        const points = S.talentPoints(trees, build.talents);
        assert.ok(S.validTalents(trees, points), `${spec.base} ${build.name}`);
        assert.equal(S.talentString(points), build.talents.split("-").map(part => part.replace(/0+$/, "")).join("-").replace(/-+$/, ""));
      }
    }
  }
  assert.deepEqual(talentData.builds.warrior_protection.map(build => build.name), ["Offensive", "Balanced"]);
});

// A small tree of the shape the game uses: three rows (10 points above row 3), a prerequisite beside its talent's row.
const smallTrees = [[
  {name: "A", maxPoints: 5, row: 0, col: 0}, {name: "B", maxPoints: 5, row: 0, col: 1},
  {name: "C", maxPoints: 5, row: 1, col: 0}, {name: "D", maxPoints: 1, row: 1, col: 1},
  {name: "E", maxPoints: 2, row: 2, col: 1, prereq: 3},
]];

test("a talent needs five points per row above it and its prerequisite at full rank", () => {
  const points = text => S.talentPoints(smallTrees, text);
  assert.ok(S.validTalents(smallTrees, points("52312")));
  assert.deepEqual(S.brokenTalents(smallTrees, points("40300")), [[false, false, true, false, false]], "row 2 needs 5 above");
  assert.deepEqual(S.brokenTalents(smallTrees, points("52302")), [[false, false, false, false, true]], "E needs D");
  // Broken talents unlock nothing: 10 points above E, but C and D are short of row 2, so E is too.
  assert.deepEqual(S.brokenTalents(smallTrees, points("40512")), [[false, false, true, true, true]]);
  assert.ok(!S.validTalents(smallTrees, points("52312"), 12), "no more points than the cap");
  const {add, remove} = S.talentSteps(smallTrees, points("50300"));
  assert.deepEqual(add.map(step => smallTrees[0][step.talent].name), ["B", "C", "D"], "A is full, E needs 10 above and D");
  assert.deepEqual(remove.map(step => smallTrees[0][step.talent].name), ["C"], "a point of A would leave C short");
  assert.deepEqual(S.talentChanges(smallTrees, points("50300"), points("40310")), [{tree: 0, talent: 0, from: 5, to: 4}, {tree: 0, talent: 3, from: 0, to: 1}]);
});

test("moves take points from what they are worth least to what they are worth most, as many as fit", () => {
  const points = S.talentPoints(smallTrees, "5531");
  const moves = S.talentMoves(smallTrees, points, {"0:4": 4}, {"0:0": 1, "0:1": 0, "0:2": 3}, 14);
  // E gains 4 a point and takes 2: from B (loses nothing), A (1 a point) or C (3 a point). D would leave E without its
  // prerequisite.
  assert.deepEqual(moves.map(move => [move.from && smallTrees[0][move.from.talent].name, smallTrees[0][move.to.talent].name, move.count, move.estimate]),
    [["B", "E", 2, 8], ["A", "E", 2, 6], ["C", "E", 2, 2]]);
  assert.equal(S.talentString(moves[0].points), "53312");
  // Points left unspent move at no loss, so before those of A (1 a point).
  const spare = S.talentMoves(smallTrees, S.talentPoints(smallTrees, "5"), {"0:1": 2}, {"0:0": 1});
  assert.deepEqual(spare.map(move => [move.from?.talent ?? null, move.count, move.estimate]), [[null, 5, 10], [0, 5, 5]]);
});

test("the talent search starts from the best build and moves points while they gain, within the guard", async () => {
  // A made-up sim of a 12-point character: each point of A is worth 1, of B 2, of C 5, D nothing, E 10; the guard
  // falls 3 for each point of E.
  const worth = [1, 2, 5, 0, 10];
  const asked = [];
  const evaluate = async (talents, iterations, seed) => {
    asked.push({iterations, seed});
    const points = S.talentPoints(smallTrees, talents)[0];
    return {value: points.reduce((sum, value, index) => sum + value * worth[index], 0), margin: 0.5, guard: 100 - 3 * points[4]};
  };
  const builds = [{name: "own", talents: "552"}, {name: "preset", talents: "50511"}];
  const options = {trees: smallTrees, builds, evaluate, screen: 10, confirm: 40, screenSeed: 1, confirmSeed: 2, maxPoints: 12};
  const found = await S.searchTalents(options);
  assert.equal(found.start.name, "preset", "the preset (5 + 25 + 10 = 40) beats the own build (5 + 10 + 10 = 25)");
  // A point of C (5) goes to E (10); then every move would lose.
  assert.deepEqual([found.talents, found.value, found.moves.map(move => [move.from.talent, move.to.talent, move.count])], ["50412", 45, [[2, 4, 1]]]);
  assert.deepEqual(new Set(asked.map(entry => `${entry.iterations}:${entry.seed}`)), new Set(["40:2", "10:1"]));
  // With a guard of 5 % of the own build's 100, E may not take its second point (100 - 6 = 94).
  const guarded = await S.searchTalents({...options, guardSlack: 0.05});
  assert.deepEqual([guarded.talents, guarded.guard], ["50511", 97]);
  // The guard may be taken from another value: of 5 % of 98, E may (94 ≥ 93.1); of 5 % of 110, no build or move keeps it.
  assert.equal((await S.searchTalents({...options, guardSlack: 0.05, guardBase: 98})).talents, "50412");
  assert.equal((await S.searchTalents({...options, guardSlack: 0.05, guardBase: 110})).talents, "552");
  // Moves keep the rotation of the build they start from, not that of the own build: here the preset's.
  const inC = talents => S.talentPoints(smallTrees, talents)[0][2];
  assert.equal((await S.searchTalents({...options, rotationOf: talents => inC(talents) >= 4 ? "C" : "other"})).talents, "50412");
  assert.equal((await S.searchTalents({...options, rotationOf: talents => inC(talents) === 5 ? "C" : "other"})).talents, "50511",
    "a move that changes the start's rotation is not tried");
});

test("«Simúlame todo» searches the gear, then the talents on it, and both again while the talents change", async () => {
  // Made-up searches: the gear search puts on one piece more each time, up to two; the talent search goes from "a" to "b"
  // (and from "b" to "c" when asked to keep going).
  const run = async ({keepGoing = false, cycles} = {}) => {
    const calls = [];
    const gearSearch = async (gear, talents, cycle) => {
      calls.push(`gear ${cycle}: ${gear.length} with ${talents}`);
      return gear.length < 2 ? {gear: [...gear, cycle], steps: [{}]} : {gear, steps: []};
    };
    const talentSearch = async (gear, talents, cycle) => {
      calls.push(`talents ${cycle}: ${gear.length} with ${talents}`);
      return {talents: talents === "a" || keepGoing ? String.fromCharCode(talents.charCodeAt(0) + 1) : talents};
    };
    const found = await S.searchAll({gear: [], talents: "a", gearSearch, talentSearch, cycles});
    return {...found, calls, kinds: found.passes.map(pass => `${pass.kind} ${pass.cycle}`)};
  };
  const twice = await run();
  assert.deepEqual(twice.calls, ["gear 1: 0 with a", "talents 1: 1 with a", "gear 2: 1 with b", "talents 2: 2 with b"]);
  assert.deepEqual([twice.gear, twice.talents], [[1, 2], "b"], "the second talent search keeps them: it ends");
  const capped = await run({keepGoing: true});
  assert.deepEqual([capped.kinds, capped.talents], [["gear 1", "talents 1", "gear 2", "talents 2"], "c"], "at most two cycles");
  const one = await run({cycles: 1});
  assert.deepEqual([one.kinds, one.gear, one.talents], [["gear 1", "talents 1"], [1], "b"]);
  // When the second gear search changes nothing, the talents were already chosen for that gear.
  const full = await (async () => {
    const passes = [];
    const found = await S.searchAll({gear: [1, 2], talents: "a", cycles: 3,
      gearSearch: async gear => { passes.push("gear"); return {gear, steps: []}; },
      talentSearch: async () => { passes.push("talents"); return {talents: "b"}; }});
    return {passes, talents: found.talents};
  })();
  assert.deepEqual(full, {passes: ["gear", "talents", "gear"], talents: "b"});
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
