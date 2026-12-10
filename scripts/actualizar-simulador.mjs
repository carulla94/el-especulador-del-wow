/** Fetch the simulator's engine into public/sim/: a pinned copy of WoWSims Forever (MIT, https://github.com/wowsims/forever)
 * and the data the page needs to build its requests.
 *
 *   node scripts/actualizar-simulador.mjs [wowsims/pages-deploy commit]
 *
 * With no argument it fetches the version in public/sim/motor/version.json again. It needs the network and never runs
 * on deploy: its output is committed, so every deploy serves exactly the same engine. The spec bases
 * (public/sim/bases/) do not come from here: they are the WoWSims site's «Export → CLI» (see public/sim/LEEME.md). */
import fs from "node:fs";
import path from "node:path";
import {fileURLToPath} from "node:url";
import {writeDataVersion} from "./version-datos.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const target = path.join(root, "public/sim");
const versionPath = path.join(target, "motor/version.json");
const DEPLOY = "https://raw.githubusercontent.com/wowsims/pages-deploy";
const SOURCE = "https://raw.githubusercontent.com/wowsims/forever";

const previous = fs.existsSync(versionPath) ? JSON.parse(fs.readFileSync(versionPath, "utf8")) : {};
const deploy = process.argv[2] || previous.despliegue;
if (!/^[0-9a-f]{40}$/.test(deploy || "")) {
  console.error("Indica el commit completo (40 caracteres) de wowsims/pages-deploy que quieres usar.");
  process.exit(1);
}

async function download(url, binary = false) {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`${url}: HTTP ${response.status}`);
  return binary ? Buffer.from(await response.arrayBuffer()) : response.text();
}
const fromDeploy = (file, binary) => download(`${DEPLOY}/${deploy}/forever/${file}`, binary);
const {commit: source} = JSON.parse(await fromDeploy("version.json"));
const fromSource = file => download(`${SOURCE}/${source}/${file}`);
const json = async file => JSON.parse(await fromSource(file));

// The engine's enums (proto/common.proto), name to number, to read the tables generated in TypeScript.
const proto = await fromSource("proto/common.proto");
const enums = {};
for (const [, name, body] of proto.matchAll(/^enum (\w+) \{([\s\S]*?)^\}/gm)) {
  enums[name] = Object.fromEntries([...body.matchAll(/^\s*(\w+)\s*=\s*(\d+)/gm)].map(([, key, value]) => [key, Number(value)]));
}
function enumValue(type, name) {
  const value = enums[type]?.[name];
  if (value === undefined) throw new Error(`${type}.${name} no está en common.proto`);
  return value;
}

// What each class may wear: the tables the WoWSims site filters gear with (canEquipItem in ui/sim/proto/items.ts).
const capabilities = await fromSource("ui/sim/player/classes/capabilities_auto_gen.ts");
function classTable(name) {
  const body = capabilities.match(new RegExp(`export const ${name}[^=]*= \\{([\\s\\S]*?)\\n\\};`))?.[1];
  if (!body) throw new Error(`${name} no está en capabilities_auto_gen.ts`);
  return Object.fromEntries([...body.matchAll(/\[Class\.(\w+)\]: \[(.*)\],/g)].map(([, cls, list]) => [enumValue("Class", cls), list]));
}
const enumList = (list, type) => [...list.matchAll(new RegExp(`${type}\\.(\\w+)`, "g"))].map(([, name]) => enumValue(type, name));
const rules = {
  armor: Object.fromEntries(Object.entries(classTable("CLASS_ARMOR_TYPES")).map(([cls, list]) => [cls, Math.max(...enumList(list, "ArmorType"))])),
  weapons: Object.fromEntries(Object.entries(classTable("CLASS_WEAPON_TYPES")).map(([cls, list]) => [cls,
    [...list.matchAll(/weaponType: WeaponType\.(\w+), canUseTwoHand: (true|false)/g)].map(([, name, two]) => ({type: enumValue("WeaponType", name), twoHand: two === "true"}))])),
  ranged: Object.fromEntries(Object.entries(classTable("CLASS_RANGED_WEAPON_TYPES")).map(([cls, list]) => [cls, enumList(list, "RangedWeaponType")])),
  dualWield: enumList(capabilities.match(/SPEC_CAN_DUAL_WIELD = new Set<Spec>\(\[([\s\S]*?)\]\)/)?.[1] ?? "", "Spec"),
};

// The item database, cut down to what the engine reads (SimItem, SimEnchant: see sim/core/database_load.go) and what
// the page shows.
const db = JSON.parse(await fromDeploy("assets/database/db.json"));
const leftover = JSON.parse(await fromDeploy("assets/database/leftover_db.json"));
const ITEM_FIELDS = ["id", "name", "type", "armorType", "weaponType", "handType", "rangedWeaponType", "qualityModifier", "weaponSpeed",
  "setName", "setId", "scalingOptions", "itemEffects", "limitCategory", "unique", "pseudoStats", "classAllowlist", "spellSchool",
  "icon", "quality", "reqLvl"];
const ENCHANT_FIELDS = ["effectId", "name", "type", "stats", "enchantEffects", "enchantType", "extraTypes", "pseudoStats",
  "weaponDamage", "procKind", "spellId", "itemId", "icon", "quality"];
const pick = (object, fields) => Object.fromEntries(fields.filter(field => object[field] !== undefined).map(field => [field, object[field]]));
// Where an item comes from, only by kind (drop, raid, quest, soldBy, crafted, pvp, rep), which the gear picker shows and
// the search over the whole game filters by: a drop of difficulty 2 is a raid's (Molten Core, Blackwing Lair, Ahn'Qiraj,
// Naxxramas, Zul'Gurub), and so is the reward of a quest of a raid's zone (Ahn'Qiraj's tier sets come from its tokens);
// the only faction that may have it (faction, the engine's Faction enum), its own restriction or else that of the only
// vendors that sell it (a High Warlord's weapon is Horde's: the database marks the vendor, not the item); and whether its
// stats come from a random suffix («of the Bear»: randomSuffix), which the picker cannot choose.
const RAID_DIFFICULTY = 2;
const allItems = [...leftover.items, ...db.items];
const raidZones = new Set(allItems.flatMap(item => (item.sources ?? []).map(source => source.drop)
  .filter(drop => drop?.difficulty === RAID_DIFFICULTY).map(drop => drop.zoneId)));
const kindOf = (kind, detail) => (kind === "drop" && detail?.difficulty === RAID_DIFFICULTY) || (kind === "quest" && raidZones.has(detail?.zoneId)) ? "raid" : kind;
const items = new Map();
for (const item of allItems) {
  const sources = item.sources ?? [];
  const kinds = [...new Set(sources.flatMap(source => Object.entries(source).map(([kind, detail]) => kindOf(kind, detail))))];
  const factions = new Set(sources.flatMap(source => Object.values(source).map(detail => detail?.faction)).filter(Boolean));
  const anyone = sources.some(source => Object.entries(source).some(([kind, detail]) => kind !== "pvp" && !detail?.faction));
  const faction = item.factionRestriction || (factions.size === 1 && !anyone ? [...factions][0] : 0);
  items.set(item.id, {...pick(item, ITEM_FIELDS), ...(kinds.length ? {sources: kinds} : {}), ...(faction ? {faction} : {}),
    ...(item.randomSuffixOptions?.length ? {randomSuffix: true} : {})});
}
const data = {
  version: {deploy, source},
  items: [...items.values()].sort((a, b) => a.id - b.id),
  enchants: [...db.enchants, ...leftover.enchants].map(enchant => pick(enchant, ENCHANT_FIELDS)),
  randomSuffixes: db.randomSuffixes,
  randPropPoints: db.itemEffectRandPropPoints,
  consumables: db.consumables,
  spellEffects: db.spellEffects,
  encounters: db.encounters,
  rules,
};

// Rotations (and the warlock's pet and consumables) of the presets the site switches between by talent branch.
const variants = {
  warrior: {
    fury: {rotation: await json("ui/specs/warrior/dps/apls/fury.apl.json")},
    fury_2h: {rotation: await json("ui/specs/warrior/dps/apls/fury_2h.apl.json")},
    arms: {rotation: await json("ui/specs/warrior/dps/apls/arms.apl.json")},
  },
  mage: {
    arcane: {rotation: await json("ui/specs/mage/dps/apls/arcane.apl.json")},
    arcane_fire: {rotation: await json("ui/specs/mage/dps/apls/arcaneFireFill.apl.json")},
    fire: {rotation: await json("ui/specs/mage/dps/apls/deepFire.apl.json")},
    ffb: {rotation: await json("ui/specs/mage/dps/apls/ffb.apl.json")},
    frost: {rotation: await json("ui/specs/mage/dps/apls/frost.apl.json")},
  },
  rogue: {default: {rotation: await json("ui/specs/rogue/dps/apls/default.apl.json")}},
  warlock: {},
};
const warlockBuilds = [];
for (const name of ["aff_wrack", "demo_fire_brand", "demo_shadow_brand", "destro", "sm_ruin"]) {
  const {player} = await json(`ui/specs/warlock/dps/builds/${name}.build.json`);
  variants.warlock[name] = {rotation: player.rotation, warlock: player.warlock, consumables: player.consumables};
  warlockBuilds.push({name, talents: player.talentsString});
}

// The talent trees (ui/sim/talents/trees/), each talent in talent string order with where it sits and the talent it
// needs at full rank (prereq, its index in the same tree), and the talent builds each spec's page offers (its presets,
// and the warlock's builds), by base name: «¿Qué talentos me pongo?» starts its search from them.
const CLASS_KEYS = ["warrior", "paladin", "hunter", "rogue", "priest", "shaman", "mage", "warlock", "druid"];
const SPEC_PAGES = {warrior_dps: "warrior/dps", warrior_protection: "warrior/protection", paladin_protection: "paladin/protection",
  paladin_retribution: "paladin/retribution", hunter_dps: "hunter/dps", rogue_dps: "rogue/dps", priest_dps: "priest/dps",
  shaman_elemental: "shaman/elemental", shaman_enhancement: "shaman/enhancement", mage_dps: "mage/dps", warlock_dps: "warlock/dps",
  druid_balance: "druid/balance", druid_feralcat: "druid/feralcat", druid_feralbear: "druid/feralbear"};
const talents = {trees: {}, builds: {}};
for (const cls of CLASS_KEYS) {
  talents.trees[cls] = (await json(`ui/sim/talents/trees/${cls}.json`)).map(tree => {
    const at = location => tree.talents.findIndex(talent => talent.location.rowIdx === location.rowIdx && talent.location.colIdx === location.colIdx);
    return tree.talents.map(talent => ({name: talent.fancyName, spellId: talent.spellId, maxPoints: talent.maxPoints,
      row: talent.location.rowIdx, col: talent.location.colIdx, ...(talent.prereqLocation ? {prereq: at(talent.prereqLocation)} : {})}));
  });
}
// A preset is makePresetTalents('Name', … talentsString: '…') or {name: 'Name', data: … talentsString: '…'}: each
// string takes the last name written before it.
for (const [baseName, page] of Object.entries(SPEC_PAGES)) {
  const presets = await fromSource(`ui/specs/${page}/presets.ts`);
  const builds = baseName === "warlock_dps" ? [...warlockBuilds] : [];
  let from = 0;
  for (const match of presets.matchAll(/talentsString: '([0-9-]+)'/g)) {
    const before = presets.slice(from, match.index);
    const name = [...before.matchAll(/makePresetTalents\(\s*'([^']+)'|name: '([^']+)'/g)].pop();
    if (name) builds.push({name: name[1] ?? name[2], talents: match[1]});
    from = match.index + match[0].length;
  }
  talents.builds[baseName] = builds.filter((build, index) => builds.findIndex(other => other.talents === build.talents) === index);
}

fs.mkdirSync(path.join(target, "motor"), {recursive: true});
fs.writeFileSync(path.join(target, "motor/lib.wasm.gz"), await fromDeploy("lib.wasm.gz", true));
fs.writeFileSync(path.join(target, "motor/sim_worker.js"), await fromDeploy("sim_worker.js"));
fs.writeFileSync(path.join(target, "motor/LICENSE.txt"), await fromSource("LICENSE"));
fs.writeFileSync(path.join(target, "datos.json"), JSON.stringify(data));
fs.writeFileSync(path.join(target, "variantes.json"), JSON.stringify(variants));
fs.writeFileSync(path.join(target, "talentos.json"), JSON.stringify(talents));
fs.writeFileSync(versionPath, JSON.stringify({despliegue: deploy, fuente: source, fecha: new Date().toISOString().slice(0, 10)}, null, 2) + "\n");
writeDataVersion(root);
console.log(`Motor de WoWSims Forever ${source.slice(0, 8)} (despliegue ${deploy.slice(0, 8)}): ${data.items.length} objetos, ` +
  `${data.enchants.length} encantamientos, ${data.consumables.length} consumibles.`);
