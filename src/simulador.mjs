/** Simulador de la hermandad (/simulador): pure helpers that turn a WoWSims Exporter text into requests for the WoWSims
 * Forever engine (MIT, https://wowsims.com/forever) and read what it answers. No DOM and no I/O: the page loads this file
 * as /simulador-core.js, a byte-for-byte copy made by scripts/prepare-downloads.mjs, and test/simulador.test.mjs imports
 * it from here.
 *
 * Requests are the engine's protojson (camelCase). Each one starts from its spec's base, the request the WoWSims site
 * itself sends for that spec's defaults (public/sim/bases/, its «Export → CLI»), and changes only what the character and
 * the situation say: race, talents, professions, gear, the rotation of the talent branch and the fight. The engine in the
 * browser has no item database (lib.wasm is built without with_db), so every request carries the data of what it uses
 * (player.database), built here the way the site builds it (Gear.toDatabase, addPartyBuffItems, addDebuffItems and
 * extendPlayerProtoWithMissingEffects in the WoWSims UI). */

export const MAX_LEVEL = 60;
export const SLOT_NAMES = Object.freeze(["Cabeza", "Cuello", "Hombros", "Espalda", "Pecho", "Muñecas", "Manos", "Cintura", "Piernas",
  "Pies", "Anillo 1", "Anillo 2", "Abalorio 1", "Abalorio 2", "Mano principal", "Mano secundaria", "A distancia"]);
export const SLOTS = 17;
const MAIN_HAND = 14, OFF_HAND = 15;
// Enum values of the engine's proto/common.proto.
const ITEM_TYPE = {finger: 11, trinket: 12, weapon: 13, ranged: 14};
const HAND = {main: 1, one: 2, off: 3, two: 4};
const WEAPON_TYPE = {offHand: 5, shield: 7};
const ITEM_TYPE_SLOTS = {1: [0], 2: [1], 3: [2], 4: [3], 5: [4], 6: [5], 7: [6], 8: [7], 9: [8], 10: [9], 11: [10, 11], 12: [12, 13], 14: [16]};
const SIM_ITEM_FIELDS = ["id", "name", "type", "armorType", "weaponType", "handType", "rangedWeaponType", "qualityModifier", "weaponSpeed",
  "setName", "setId", "scalingOptions", "itemEffects", "limitCategory", "unique", "pseudoStats", "classAllowlist", "spellSchool"];
const SIM_ENCHANT_FIELDS = ["effectId", "name", "type", "stats", "enchantEffects", "enchantType", "extraTypes", "pseudoStats",
  "weaponDamage", "procKind"];
// Items whose data the engine reads for a party buff or a raid debuff (PARTY_BUFF_ITEM_IDS and DEBUFF_ITEM_IDS in the UI).
const PARTY_BUFF_ITEMS = {darkspear: [12802]};
const DEBUFF_ITEMS = {armorShatter: [12798], punctureArmor: [13204, 13286, 9485]};
// The melee bases. The warrior's starts 25 yards away and charges in; the movement preset moves it from the first second,
// before it gets there, and it never attacks (46 DPS instead of about 975): in that fight melee start in range. The bear
// starts 25 yards away too.
const MELEE_BASES = new Set(["warrior_dps", "rogue_dps", "paladin_retribution", "shaman_enhancement", "druid_feralcat",
  "warrior_protection", "druid_feralbear", "paladin_protection"]);
// The raid boss of «Jefe de banda»: how hard it hits comes from this preset for every spec. The bear's base has it hit
// harder than the warrior's and the paladin's (7640 against 6260), so the three tanks would not face the same boss.
const RAID_TARGET = "Default/Raid Target";
const MELEE_RANGE = 5;

/** The classes by the exporter's class key; spec numbers are the engine's Spec enum. The trees are in talent string
 * order. A spec with no base (the healers) is not simmed yet. */
export const CLASSES = Object.freeze({
  warrior: {id: 1, name: "Guerrero", trees: ["Armas", "Furia", "Protección"], specs: {
    arms: {name: "Armas", base: "warrior_dps", spec: 16}, fury: {name: "Furia", base: "warrior_dps", spec: 16},
    protection: {name: "Protección", base: "warrior_protection", spec: 17, role: "tanque"}}},
  paladin: {id: 2, name: "Paladín", trees: ["Sagrado", "Protección", "Reprensión"], specs: {
    holy: {name: "Sagrado", role: "sanador"}, protection: {name: "Protección", base: "paladin_protection", spec: 8, role: "tanque"},
    retribution: {name: "Reprensión", base: "paladin_retribution", spec: 9}}},
  hunter: {id: 3, name: "Cazador", trees: ["Bestias", "Puntería", "Supervivencia"], specs: {
    beast_mastery: {name: "Bestias", base: "hunter_dps", spec: 5}, marksman: {name: "Puntería", base: "hunter_dps", spec: 5},
    survival: {name: "Supervivencia", base: "hunter_dps", spec: 5}}},
  rogue: {id: 4, name: "Pícaro", trees: ["Asesinato", "Combate", "Sutileza"], specs: {
    assassination: {name: "Asesinato", base: "rogue_dps", spec: 11}, combat: {name: "Combate", base: "rogue_dps", spec: 11},
    subtlety: {name: "Sutileza", base: "rogue_dps", spec: 11}}},
  priest: {id: 5, name: "Sacerdote", trees: ["Disciplina", "Sagrado", "Sombra"], specs: {
    holy_disc: {name: "Sagrado o Disciplina", role: "sanador"}, shadow: {name: "Sombra", base: "priest_dps", spec: 10}}},
  shaman: {id: 7, name: "Chamán", trees: ["Elemental", "Mejora", "Restauración"], specs: {
    elemental: {name: "Elemental", base: "shaman_elemental", spec: 12}, enhancement: {name: "Mejora", base: "shaman_enhancement", spec: 13},
    restoration: {name: "Restauración", role: "sanador"}}},
  mage: {id: 8, name: "Mago", trees: ["Arcano", "Fuego", "Escarcha"], specs: {
    arcane: {name: "Arcano", base: "mage_dps", spec: 6}, fire: {name: "Fuego", base: "mage_dps", spec: 6},
    frost: {name: "Escarcha", base: "mage_dps", spec: 6}}},
  warlock: {id: 9, name: "Brujo", trees: ["Aflicción", "Demonología", "Destrucción"], specs: {
    affliction: {name: "Aflicción", base: "warlock_dps", spec: 15}, demonology: {name: "Demonología", base: "warlock_dps", spec: 15},
    destruction: {name: "Destrucción", base: "warlock_dps", spec: 15}}},
  druid: {id: 11, name: "Druida", trees: ["Equilibrio", "Combate feral", "Restauración"], specs: {
    balance: {name: "Equilibrio", base: "druid_balance", spec: 1}, feral: {name: "Feral (gato)", base: "druid_feralcat", spec: 2},
    feral_bear: {name: "Feral (oso)", base: "druid_feralbear", spec: 3, role: "tanque"}, restoration: {name: "Restauración", role: "sanador"}}},
});
// The exporter's spec for each class by the tree with the most points (Flavors/Forever/Flavor.lua): first such tree wins.
const SPEC_BY_TREE = {warrior: ["arms", "fury", "protection"], paladin: ["holy", "protection", "retribution"],
  hunter: ["beast_mastery", "marksman", "survival"], rogue: ["assassination", "combat", "subtlety"],
  priest: ["holy_disc", "holy_disc", "shadow"], shaman: ["elemental", "enhancement", "restoration"], mage: ["arcane", "fire", "frost"],
  warlock: ["affliction", "demonology", "destruction"], druid: ["balance", "feral", "restoration"]};

const RACES = {human: ["RaceHuman", "Humano"], orc: ["RaceOrc", "Orco"], dwarf: ["RaceDwarf", "Enano"], nightelf: ["RaceNightElf", "Elfo de la noche"],
  undead: ["RaceUndead", "No-muerto"], scourge: ["RaceUndead", "No-muerto"], tauren: ["RaceTauren", "Tauren"], gnome: ["RaceGnome", "Gnomo"],
  troll: ["RaceTroll", "Trol"], bloodelf: ["RaceBloodElf", "Elfo de sangre"], highorderskyborne: ["RaceHighOrderSkyborne", "Skyborne (Alto Orden)"],
  windshaperskyborne: ["RaceWindshaperSkyborne", "Skyborne (Formavientos)"]};
const PROFESSIONS = {alchemy: ["Alchemy", "Alquimia"], blacksmithing: ["Blacksmithing", "Herrería"], enchanting: ["Enchanting", "Encantamiento"],
  engineering: ["Engineering", "Ingeniería"], herbalism: ["Herbalism", "Herboristería"], leatherworking: ["Leatherworking", "Peletería"],
  mining: ["Mining", "Minería"], skinning: ["Skinning", "Desuello"], tailoring: ["Tailoring", "Sastrería"]};
const RACE_NAMES = Object.fromEntries(Object.values(RACES));
const PROFESSION_NAMES = Object.fromEntries(Object.values(PROFESSIONS));
export function raceName(race) { return RACE_NAMES[race] ?? "Raza desconocida"; }
export function professionName(profession) { return PROFESSION_NAMES[profession] ?? profession; }

/** The fights the page offers. The bosses are the WoWSims preset encounters (the database's encounters); the packs are
 * copies of the base's raid target at a lower level, in a shorter fight, that hit a tank as hard as that boss between
 * them. Only a tank is hit: the other specs' bases name no tank. */
export const SITUATIONS = Object.freeze([
  {id: "jefe", name: "Jefe de banda", detail: "Un jefe de nivel 63 durante unos 3 minutos, sin moverte."},
  {id: "movimiento", name: "Jefe con movimiento", detail: "El mismo jefe, pero cada 10 segundos te mueves 5 metros.", preset: "Default/Movement",
    startInMelee: true},
  {id: "adds", name: "Jefe con adds", detail: "Cada pocos segundos sale un add que vive 20 segundos.", preset: "Default/Dynamic Adds"},
  {id: "mazmorra", name: "Grupo de mazmorra", detail: "4 enemigos de nivel 61 durante 40 segundos. Al tanque, entre todos, le pegan como un jefe.",
    targets: 4, level: 61, duration: 40},
  {id: "aoe", name: "Muchos enemigos", detail: "8 enemigos de nivel 60 durante 25 segundos. Al tanque, entre todos, le pegan como un jefe.",
    targets: 8, level: 60, duration: 25},
]);

const pick = (object, fields) => Object.fromEntries(fields.filter(field => object[field] !== undefined).map(field => [field, object[field]]));
const clone = value => JSON.parse(JSON.stringify(value));
const key = text => String(text ?? "").toLowerCase().replace(/[\s_\-()]/g, "");

/** Lookups over public/sim/datos.json (see scripts/actualizar-simulador.mjs). */
export function indexData(raw) {
  const enchantsByEffect = new Map();
  for (const enchant of raw.enchants) {
    if (!enchantsByEffect.has(enchant.effectId)) enchantsByEffect.set(enchant.effectId, []);
    enchantsByEffect.get(enchant.effectId).push(enchant);
  }
  return {
    raw, rules: raw.rules, version: raw.version, enchantsByEffect,
    items: new Map(raw.items.map(item => [item.id, item])),
    suffixes: new Map(raw.randomSuffixes.map(suffix => [suffix.id, suffix])),
    consumables: new Map(raw.consumables.map(consumable => [consumable.id, consumable])),
    spellEffects: new Map(raw.spellEffects.map(effect => [effect.id, effect])),
    encounters: new Map(raw.encounters.map(encounter => [encounter.path, encounter])),
  };
}

/** The slots an item may go in (getEligibleItemSlots in the UI): a one- or two-hander may go in either hand. */
export function eligibleSlots(item) {
  if (ITEM_TYPE_SLOTS[item.type]) return ITEM_TYPE_SLOTS[item.type];
  if (item.type !== ITEM_TYPE.weapon) return [];
  if (item.handType === HAND.main) return [MAIN_HAND];
  if (item.handType === HAND.off) return [OFF_HAND];
  return [MAIN_HAND, OFF_HAND];
}

/** Whether the class (and spec, for dual wield) may wear the item in the slot (canEquipItem in the UI). Protojson leaves
 * out zero values, so a missing enum is its Unknown (0). */
export function canEquip(item, classId, specId, slot, rules) {
  if (item.classAllowlist?.length && !item.classAllowlist.includes(classId)) return false;
  if (item.type === ITEM_TYPE.finger || item.type === ITEM_TYPE.trinket) return true;
  if (item.type === ITEM_TYPE.weapon) {
    const weapon = (rules.weapons[classId] ?? []).find(entry => entry.type === (item.weaponType ?? 0));
    if (!weapon) return false;
    const hand = item.handType ?? 0;
    const holdsOff = hand === HAND.off || (hand === HAND.one && slot === OFF_HAND);
    if (holdsOff && ![WEAPON_TYPE.shield, WEAPON_TYPE.offHand].includes(item.weaponType) && !rules.dualWield.includes(specId)) return false;
    if (hand === HAND.two && (!weapon.twoHand || slot === OFF_HAND)) return false;
    return true;
  }
  if (item.type === ITEM_TYPE.ranged) return (rules.ranged[classId] ?? []).includes(item.rangedWeaponType ?? 0);
  return (rules.armor[classId] ?? 0) >= (item.armorType ?? 0);
}

function itemSpec(raw) {
  const id = Number(raw?.id);
  if (!Number.isSafeInteger(id) || id <= 0) return null;
  const spec = {id};
  const enchant = Number(raw.enchant), suffix = Number(raw.randomSuffix ?? raw.random_suffix);
  if (Number.isSafeInteger(enchant) && enchant > 0) spec.enchant = enchant;
  if (Number.isSafeInteger(suffix) && suffix !== 0) spec.randomSuffix = suffix;
  return spec;
}

/** Puts each item in the first free slot it fits, in the export's order, as the site does (Database.lookupEquipmentSpec):
 * the export leaves empty slots as null, and the site's importer drops them before reading. */
export function slotGear(list, data) {
  const gear = Array(SLOTS).fill(null), unknown = [];
  for (const raw of Array.isArray(list) ? list : []) {
    const spec = itemSpec(raw);
    if (!spec) continue;
    const item = data.items.get(spec.id);
    if (!item) { unknown.push(spec.id); continue; }
    const slot = eligibleSlots(item).find(candidate => !gear[candidate]);
    if (slot !== undefined) gear[slot] = spec;
  }
  return {gear, unknown};
}

/** Talent points per tree of a talent string ("5532220115001321--5553" is 33, 0, 18). */
export function treePoints(talents) {
  const trees = String(talents ?? "").split("-").slice(0, 3).map(tree => [...tree].reduce((sum, digit) => sum + (Number(digit) || 0), 0));
  while (trees.length < 3) trees.push(0);
  return trees;
}

/** The character in the text WoWSims Exporter shows with /wse. Throws an Error with a message for the page. */
export function parseExport(text, data) {
  let json;
  try { json = JSON.parse(String(text ?? "").trim()); } catch {
    throw new Error("Eso no parece el texto del addon WoWSims Exporter. Copia todo lo que sale en su ventana: empieza por «{» y acaba por «}».");
  }
  if (!json || typeof json !== "object" || Array.isArray(json)) throw new Error("Eso no parece el texto del addon WoWSims Exporter.");
  if (!json.class && Array.isArray(json.items)) throw new Error("Esto es lo de las bolsas. Pégalo más abajo, en «¿Qué me pongo?», y aquí pega tu personaje (/wse).");
  const classKey = String(json.class ?? "").toLowerCase();
  const cls = CLASSES[classKey];
  if (!cls) throw new Error(`No reconozco la clase «${json.class ?? ""}».`);
  const warnings = [];
  if (json.flavor && json.flavor !== "forever") warnings.push(`El texto es de otra versión del juego («${json.flavor}»), no de WoW Forever: los números pueden no cuadrar.`);
  const level = Number(json.level) || MAX_LEVEL;
  if (level < MAX_LEVEL) warnings.push(`Tu personaje es de nivel ${level}: el simulador calcula siempre a nivel ${MAX_LEVEL}.`);
  const race = RACES[key(json.race)]?.[0] ?? null;
  if (!race) warnings.push(`No reconozco la raza «${json.race ?? ""}»: se usa la de los ajustes de WoWSims.`);
  const professions = (Array.isArray(json.professions) ? json.professions : [])
    .map(entry => ({profession: PROFESSIONS[key(entry?.name)]?.[0], level: Number(entry?.level) || 0}))
    .filter(entry => entry.profession).slice(0, 2);
  const talents = typeof json.talents === "string" ? json.talents.trim() : "";
  const points = treePoints(talents);
  let specKey = String(json.spec ?? "");
  if (!cls.specs[specKey]) {
    const best = points.indexOf(Math.max(...points));
    specKey = SPEC_BY_TREE[classKey][best];
  }
  const {gear, unknown} = slotGear(json.gear?.items, data);
  if (unknown.length) warnings.push(`${unknown.length === 1 ? "Un objeto no está" : `${unknown.length} objetos no están`} en la base de datos de WoWSims (${unknown.join(", ")}) y no cuentan.`);
  if (!gear.some(Boolean)) warnings.push("El texto no trae equipo: pon el personaje con su equipo y vuelve a copiarlo.");
  return {name: typeof json.name === "string" ? json.name : "", realm: typeof json.realm === "string" ? json.realm : "",
    classKey, classId: cls.id, className: cls.name, race, level, talents, points, specKey, professions, gear, warnings};
}

/** The items of the exporter's bag export («Batch: Export Bag Items»), in order, without repeats. */
export function parseBags(text) {
  let json;
  try { json = JSON.parse(String(text ?? "").trim()); } catch {
    throw new Error("Eso no parece la exportación de las bolsas del addon WoWSims Exporter.");
  }
  if (json?.class) throw new Error("Esto es tu personaje, no lo de las bolsas. En la ventana de /wse pulsa «Batch: Export Bag Items» y copia lo que sale.");
  const list = Array.isArray(json?.items) ? json.items : Array.isArray(json?.gear?.items) ? json.gear.items : null;
  if (!list) throw new Error("Eso no parece la exportación de las bolsas del addon WoWSims Exporter.");
  const seen = new Set(), items = [];
  for (const raw of list) {
    const spec = itemSpec(raw);
    if (!spec) continue;
    const id = `${spec.id}:${spec.enchant ?? 0}:${spec.randomSuffix ?? 0}`;
    if (!seen.has(id)) { seen.add(id); items.push(spec); }
  }
  return items;
}

/** The character with other talents. It keeps its spec unless the talents take it to another branch that sims with the
 * same base (a fury warrior given arms talents sims with the arms rotation): a tank stays a tank, a shadow priest a
 * shadow priest. */
export function withTalents(character, talents, data) {
  const points = treePoints(talents);
  const cls = CLASSES[character.classKey];
  const byTree = SPEC_BY_TREE[character.classKey][points.indexOf(Math.max(...points))];
  const specKey = cls.specs[byTree]?.base && cls.specs[byTree].base === cls.specs[character.specKey].base ? byTree : character.specKey;
  return {...character, talents, points, specKey};
}

/** What the character sims as: its spec, the base request and the rotation variant of its talent branch. */
export function specOf(character, data) {
  const cls = CLASSES[character.classKey];
  const spec = cls.specs[character.specKey];
  const [first, second, third] = character.points;
  let variant = null, variantName = "";
  if (spec.base === "warrior_dps") {
    const mainHand = character.gear[MAIN_HAND] && data.items.get(character.gear[MAIN_HAND].id);
    variant = character.specKey === "arms" ? "arms" : mainHand?.handType === HAND.two ? "fury_2h" : "fury";
    variantName = {arms: "Armas", fury: "Furia con dos armas", fury_2h: "Furia con arma de dos manos"}[variant];
  } else if (character.classKey === "mage") {
    // The Arcane preset keeps 13 points in Fire and Arcane Fire 16; FFB keeps 22 in Frost and Fire none below 20.
    variant = character.specKey === "arcane" ? (second >= 15 ? "arcane_fire" : "arcane")
      : character.specKey === "fire" ? (third >= 20 ? "ffb" : "fire") : "frost";
    variantName = {arcane: "Arcano", arcane_fire: "Arcano con Fuego", fire: "Fuego", ffb: "Descarga de fuego de escarcha", frost: "Escarcha"}[variant];
  } else if (character.classKey === "warlock") {
    variant = character.specKey === "affliction" ? (third >= 15 ? "sm_ruin" : "aff_wrack")
      : character.specKey === "demonology" ? "demo_fire_brand" : "destro";
    variantName = {aff_wrack: "Aflicción", sm_ruin: "Aflicción con Destrucción (SM/Ruina)", demo_fire_brand: "Demonología",
      destro: "Destrucción"}[variant];
  } else if (character.classKey === "rogue") {
    variant = "default";
  }
  return {classKey: character.classKey, key: character.specKey, name: spec.name, base: spec.base ?? null, specId: spec.spec ?? 0,
    role: spec.role ?? "daño", variant, variantName, first};
}

function enchantFor(effectId, item, data) {
  const options = data.enchantsByEffect.get(effectId) ?? [];
  return options.find(enchant => enchant.type === item?.type || enchant.extraTypes?.includes(item?.type)) ?? options[0] ?? null;
}

/** The data the engine needs for what the player wears and uses (player.database). */
export function buildDatabase(player, raid, data) {
  const items = [], itemIds = new Set(), enchants = [], enchantKeys = new Set(), suffixIds = new Set();
  const addItem = id => {
    const item = data.items.get(id);
    if (!item || itemIds.has(id)) return;
    itemIds.add(id);
    items.push(pick(item, SIM_ITEM_FIELDS));
  };
  for (const spec of [...(player.equipment?.items ?? []), ...(player.itemSwap?.items ?? [])]) {
    if (!spec?.id) continue;
    addItem(spec.id);
    if (spec.randomSuffix) suffixIds.add(spec.randomSuffix);
    if (!spec.enchant) continue;
    const enchant = enchantFor(spec.enchant, data.items.get(spec.id), data);
    const id = enchant && `${enchant.effectId}:${enchant.type}`;
    if (enchant && !enchantKeys.has(id)) { enchantKeys.add(id); enchants.push(pick(enchant, SIM_ENCHANT_FIELDS)); }
  }
  for (const party of raid.parties ?? []) for (const [buff, ids] of Object.entries(PARTY_BUFF_ITEMS)) if (party.buffs?.[buff]) ids.forEach(addItem);
  for (const [debuff, ids] of Object.entries(DEBUFF_ITEMS)) if (raid.debuffs?.[debuff]) ids.forEach(addItem);
  const {potions = [], conjuredItems = [], extraIds = [], elixirIds = [], ...single} = player.consumables ?? {};
  const consumables = [], spellEffects = [], effectIds = new Set();
  for (const id of new Set([...potions, ...conjuredItems, ...extraIds, ...elixirIds, ...Object.values(single).filter(value => typeof value === "number")])) {
    const consumable = data.consumables.get(id);
    if (!consumable) continue;
    consumables.push(consumable);
    for (const effectId of consumable.effectIds ?? []) {
      const effect = data.spellEffects.get(effectId);
      if (effect && !effectIds.has(effectId)) { effectIds.add(effectId); spellEffects.push(effect); }
    }
  }
  return {items, randomSuffixes: [...suffixIds].map(id => data.suffixes.get(id)).filter(Boolean), enchants,
    itemEffectRandPropPoints: data.raw.randPropPoints, consumables, spellEffects};
}

/** The fight of a situation, from the base's own encounter (the site's default raid target), whose blows are those of the
 * database's Raid Target. The packs share that boss's blows among them. */
export function buildEncounter(situation, base, data) {
  const encounter = clone(base);
  if (situation.preset) {
    const preset = data.encounters.get(situation.preset);
    if (!preset) throw new Error(`Falta el encuentro «${situation.preset}» en los datos del simulador.`);
    encounter.targets = preset.targets.map(entry => clone(entry.target));
    return encounter;
  }
  const raidTarget = data.encounters.get(RAID_TARGET)?.targets[0]?.target;
  const boss = {...clone(base.targets[0]), ...(raidTarget ? pick(raidTarget, ["minBaseDamage", "swingSpeed", "damageSpread"]) : {})};
  if (situation.targets) {
    const minBaseDamage = Math.round((boss.minBaseDamage ?? 0) / situation.targets);
    encounter.targets = Array.from({length: situation.targets}, (_, index) => ({...clone(boss), name: `Enemigo ${index + 1}`, level: situation.level, minBaseDamage}));
    encounter.duration = situation.duration;
    encounter.durationVariation = Math.round(situation.duration * 0.15);
  } else {
    encounter.targets = [boss, ...encounter.targets.slice(1)];
  }
  return encounter;
}

/** The request for a character in a situation. baseName is the base's file name (public/sim/bases/<baseName>.json).
 * gear replaces the character's gear (for «¿Qué me pongo?»). options: {buffs: false} without raid buffs and debuffs,
 * {consumables: false} without consumables. */
export function buildRequest({base, baseName = "", variant = null, character, situation, data, gear = character.gear, options = {},
  iterations = 3000, seed = 1}) {
  const request = clone(base);
  delete request.requestId;
  const player = request.raid.parties[0].players[0];
  if (character.race) player.race = character.race;
  if (character.talents) player.talentsString = character.talents;
  player.profession1 = character.professions[0]?.profession ?? "ProfessionUnknown";
  player.profession2 = character.professions[1]?.profession ?? "ProfessionUnknown";
  player.equipment = {items: gear.map(spec => spec ? {...spec} : {})};
  if (variant) for (const field of ["rotation", "warlock", "consumables"]) if (variant[field]) player[field] = clone(variant[field]);
  // A ring enchant needs Enchanting: the site sims a character without it without its ring enchants.
  if (player.profession1 !== "Enchanting" && player.profession2 !== "Enchanting") {
    for (const slot of [10, 11]) delete player.equipment.items[slot].enchant;
  }
  if (options.consumables === false) player.consumables = {};
  if (options.buffs === false) {
    request.raid.buffs = {};
    request.raid.debuffs = {};
    player.buffs = {};
    for (const party of request.raid.parties) party.buffs = {};
  }
  if (situation.startInMelee && MELEE_BASES.has(baseName) && !(player.distanceFromTarget <= MELEE_RANGE)) player.distanceFromTarget = MELEE_RANGE;
  request.encounter = buildEncounter(situation, request.encounter, data);
  request.simOptions = {iterations, randomSeed: String(seed), debugFirstIteration: false};
  player.database = buildDatabase(player, request.raid, data);
  return request;
}

// The player's distributions a result keeps, by our name: the engine's UnitMetrics field. tmi is WoWSims' Theck-Meloree
// index, the damage taken in the worst few seconds against the tank's health: the lower, the safer.
const DISTRIBUTIONS = {tps: "threat", dtps: "dtps", tmi: "tmi"};
const margin95 = (stdev, iterations) => 1.96 * stdev / Math.sqrt(iterations);

/** DPS of an engine answer (raidSimJson), with the half-width of its 95 % interval. metrics holds every distribution as
 * {avg, stdev}: dps, and the player's tps, dtps and tmi (they matter for a tank). rage is the rage gained per second,
 * without what went over the cap. */
export function readResult(answer) {
  let result;
  try { result = typeof answer === "string" ? JSON.parse(answer) : answer; } catch { return {error: "El motor devolvió algo que no se puede leer."}; }
  if (!result) return {error: "El motor no ha contestado."};
  if (result.error?.message) return {error: result.error.message};
  const dps = result.raidMetrics?.dps;
  if (!dps || !Number.isFinite(dps.avg)) return {error: "El motor no ha devuelto el daño."};
  const iterations = Math.max(1, Number(result.iterationsDone) || 1);
  const unit = result.raidMetrics.parties?.[0]?.players?.[0] ?? {};
  const metrics = {dps: {avg: dps.avg, stdev: dps.stdev ?? 0}};
  for (const [name, field] of Object.entries(DISTRIBUTIONS)) {
    if (Number.isFinite(unit[field]?.avg)) metrics[name] = {avg: unit[field].avg, stdev: unit[field].stdev ?? 0};
  }
  const seconds = Number(result.avgIterationDuration) || 0;
  const rage = (unit.resources ?? []).filter(resource => resource.type === "ResourceTypeRage" && resource.actualGain > 0)
    .reduce((sum, resource) => sum + resource.actualGain, 0);
  return {dps: dps.avg, stdev: dps.stdev ?? 0, iterations, margin: margin95(dps.stdev ?? 0, iterations), metrics,
    rage: seconds ? rage / iterations / seconds : 0};
}

/** Fights per engine request. One simulation goes to the engine as chunks of this size, so every worker takes part in
 * it. The size does not depend on the device: the same simulation gives the same number on any of them. */
export const CHUNK_ITERATIONS = 500;

/** The simOptions of each chunk of a simulation: its fights shared out as evenly as possible. The engine seeds fight i
 * of a request with the request's seed plus i, so each chunk's seed is where the chunks before it stopped: together
 * they fight exactly the fights of the whole simulation, none twice (seeds one apart would repeat all but one fight).
 * Two simulations with the same seed and fights get the same chunks, so comparing them still compares the same fights. */
export function splitRuns(simOptions, size = CHUNK_ITERATIONS) {
  const total = Math.max(1, Math.round(Number(simOptions.iterations) || 1));
  const count = Math.ceil(total / size);
  let seed = Number(simOptions.randomSeed) || 0;
  return Array.from({length: count}, (_, index) => {
    const iterations = Math.floor(total / count) + (index < total % count ? 1 : 0);
    seed += iterations;
    return {...simOptions, iterations, randomSeed: String(seed - iterations)};
  });
}

/** The chunks' results (readResult) as one: the mean and spread of all their fights together, and its 95 % margin. */
export function combineResults(parts) {
  const failed = parts.find(part => part.error);
  if (failed) return {error: failed.error};
  const iterations = parts.reduce((sum, part) => sum + part.iterations, 0);
  const mean = value => parts.reduce((sum, part) => sum + part.iterations * value(part), 0) / iterations;
  const metricsOf = part => part.metrics ?? {dps: {avg: part.dps, stdev: part.stdev}};
  const metrics = {};
  for (const name of Object.keys(metricsOf(parts[0]))) {
    if (!parts.every(part => metricsOf(part)[name])) continue;
    const avg = mean(part => metricsOf(part)[name].avg);
    const square = mean(part => metricsOf(part)[name].stdev ** 2 + metricsOf(part)[name].avg ** 2);
    metrics[name] = {avg, stdev: Math.sqrt(Math.max(0, square - avg ** 2))};
  }
  return {dps: metrics.dps.avg, stdev: metrics.dps.stdev, iterations, margin: margin95(metrics.dps.stdev, iterations), metrics,
    rage: mean(part => part.rage ?? 0)};
}

/** What «¿Qué me pongo?» can look after: damage for everyone; a tank also threat or staying alive (TMI, lower is better). */
export const GOALS = Object.freeze({
  dps: {name: "Daño", better: 1},
  tps: {name: "Amenaza", better: 1},
  tmi: {name: "Aguante", better: -1},
});

/** A result's value for a goal and the 95 % margin of that value; null when the result does not have it. */
export function goalValue(result, goal) {
  const metric = result.metrics?.[goal] ?? (goal === "dps" ? {avg: result.dps, stdev: result.stdev} : null);
  return metric ? {value: metric.avg, margin: margin95(metric.stdev, result.iterations)} : null;
}

/** The swaps to try for «¿Qué me pongo?»: each bag item in each slot the character may wear it in, with the gear it
 * leaves. A two-hander empties the off hand; nothing goes in the off hand while a two-hander is in the main hand, and a
 * unique item already worn in the other slot is not tried twice. */
export function gearSwaps(character, bagItems, specId, data) {
  const swaps = [];
  for (const spec of bagItems) {
    const item = data.items.get(spec.id);
    if (!item) continue;
    for (const slot of eligibleSlots(item)) {
      if (!canEquip(item, character.classId, specId, slot, data.rules)) continue;
      const current = character.gear[slot];
      if (current?.id === spec.id && (current.enchant ?? 0) === (spec.enchant ?? 0) && (current.randomSuffix ?? 0) === (spec.randomSuffix ?? 0)) continue;
      if ((item.unique || item.limitCategory) && character.gear.some((worn, other) => worn?.id === spec.id && other !== slot)) continue;
      const mainHand = character.gear[MAIN_HAND] && data.items.get(character.gear[MAIN_HAND].id);
      if (slot === OFF_HAND && mainHand?.handType === HAND.two) continue;
      const gear = [...character.gear];
      gear[slot] = spec;
      if (slot === MAIN_HAND && item.handType === HAND.two) gear[OFF_HAND] = null;
      swaps.push({slot, spec, replaces: current, gear, lostEnchant: Boolean(current?.enchant && !spec.enchant)});
    }
  }
  return swaps;
}

/** The best swap of each slot that gains, applied together: what «¿Qué me pongo?» proposes at the end. Rings, trinkets
 * and weapons are one group each, so one item never goes in two slots. */
export function bestGear(character, ranked) {
  const group = slot => slot === 10 || slot === 11 ? "anillos" : slot === 12 || slot === 13 ? "abalorios" : slot >= MAIN_HAND && slot <= OFF_HAND ? "armas" : String(slot);
  const gear = [...character.gear], used = new Set(), chosen = [];
  for (const swap of ranked) {
    if (!(swap.gain > 0)) continue;
    if (used.has(group(swap.slot)) && !["anillos", "abalorios"].includes(group(swap.slot))) continue;
    if (chosen.some(other => other.slot === swap.slot || (other.spec.id === swap.spec.id && other.spec.enchant === swap.spec.enchant))) continue;
    if (swap.slot === OFF_HAND && chosen.some(other => other.slot === MAIN_HAND && other.gear[OFF_HAND] === null)) continue;
    gear[swap.slot] = swap.spec;
    if (swap.gear[OFF_HAND] === null && swap.slot === MAIN_HAND) gear[OFF_HAND] = null;
    used.add(group(swap.slot));
    chosen.push(swap);
  }
  return {gear, chosen};
}

/** For «¿Qué me pongo?» over the whole game: the items to try in a slot of some gear, the first `perSlot` that
 * slotCandidates offers there (best first by rough worth) and `allowed` lets through, other than what is worn there. A
 * trinket slot tries three more: a trinket is mostly an effect, which the rough worth only guesses. */
export function gameCandidates(character, spec, data, {perSlot = 5, allowed = () => true} = {}) {
  return (gear, slot) => slotCandidates(character, slot, spec, data, gear)
    .filter(item => item.id !== gear[slot]?.id && allowed(item)).slice(0, perSlot + (slot === 12 || slot === 13 ? 3 : 0));
}

/** «¿Qué me pongo?» over the whole game, for a goal whose value is better higher (better 1) or lower (-1).
 * evaluate(gear, iterations, seed) sims the character in some gear and resolves to {value, margin} of its goal and, when
 * the search keeps a guard (a tank's threat or TMI), the guard's value, higher better: a result may lose at most
 * guardSlack (a fraction) of guardBase, by default the worn gear's. candidates(gear, slot) are the items to try in a slot
 * (gameCandidates).
 *
 * The worn gear is simmed first, with `confirm` fights from confirmSeed. Then rounds: every candidate in its slot, one at
 * a time, all on the same `screen` fights from screenSeed; then the best of each slot that gains, together (bestGear: one
 * item per slot, two different rings and trinkets), and the best one alone, both with `confirm` fights; the better of
 * the two stays if it gains more than the margin and keeps the guard. Each round tries every slot again on the gear the
 * last one left, so an item counts for what it adds next to the others: past the hit cap, more hit adds nothing. The
 * search stops when nothing gains, or after `rounds` rounds. options are the first round's tries, best first: what each
 * item does on its own against the worn gear. upgrades are the first `upgrades` items of them that gain (each once: a
 * ring may be tried in either finger), simmed again alone with `confirm` fights, best first, as long as they keep the
 * guard. An item that gave the very same fights as one of them in the same slot (the sim reads nothing that tells them
 * apart, like two engineering trinkets whose use it does not sim) is not simmed again: it goes in that one's twins. */
export async function searchGear({character, data, candidates, evaluate, better = 1, screen, confirm, screenSeed, confirmSeed, rounds = 3,
  guardSlack = null, guardBase = null, upgrades = 0, onPhase = () => {}}) {
  onPhase({phase: "worn", round: 0, count: 1});
  const worn = await evaluate(character.gear, confirm, confirmSeed);
  const from = guardBase ?? worn.guard;
  const floor = guardSlack === null ? -Infinity : from - Math.abs(from) * guardSlack;
  const guarded = result => guardSlack === null || result.guard >= floor;
  let gear = character.gear, result = worn, options = [], alone = [];
  const steps = [];
  for (let round = 1; round <= rounds; round++) {
    const swaps = [];
    for (let slot = 0; slot < SLOTS; slot++) {
      for (const item of candidates(gear, slot)) {
        const next = gearWith(gear, slot, item, data);
        swaps.push({slot, spec: next[slot], replaces: gear[slot], gear: next});
      }
    }
    if (!swaps.length) break;
    onPhase({phase: "screen", round, count: swaps.length + 1});
    const [here, ...tried] = await Promise.all([gear, ...swaps.map(swap => swap.gear)].map(next => evaluate(next, screen, screenSeed)));
    // What the guard would be after a swap: the confirmed one now, moved as much as the swap moved it on the screen.
    const ranked = swaps.map((swap, index) => ({...swap, gain: better * (tried[index].value - here.value),
      guard: (result.guard ?? 0) + (tried[index].guard ?? 0) - (here.guard ?? 0)})).sort((a, b) => b.gain - a.gain);
    if (round === 1) options = ranked;
    const gaining = ranked.filter(swap => swap.gain > 0 && guarded(swap));
    if (!gaining.length) break;
    const together = bestGear({...character, gear}, gaining);
    const attempts = [{gear: together.gear, swaps: together.chosen}];
    if (together.chosen.length > 1) attempts.push({gear: gaining[0].gear, swaps: [gaining[0]]});
    const picks = [];
    for (const swap of round === 1 && upgrades ? gaining : []) {
      const twin = picks.find(other => other.slot === swap.slot && other.gain === swap.gain);
      if (twin) twin.twins.push(swap.spec);
      else if (picks.length < upgrades && !picks.some(other => other.spec.id === swap.spec.id)) picks.push({...swap, twins: []});
    }
    onPhase({phase: "confirm", round, count: attempts.length + picks.length, upgrades: picks.length});
    const confirmed = await Promise.all([...attempts, ...picks].map(attempt => evaluate(attempt.gear, confirm, confirmSeed)));
    if (round === 1) {
      alone = picks.map((swap, index) => {
        const tried = confirmed[attempts.length + index];
        return {...swap, value: tried.value, gain: better * (tried.value - worn.value), guard: tried.guard, confirmed: true};
      }).filter(guarded).sort((a, b) => b.gain - a.gain);
    }
    let best = null;
    attempts.forEach((attempt, index) => {
      const gained = better * (confirmed[index].value - result.value);
      if (gained > result.margin && guarded(confirmed[index]) && (!best || gained > best.gained)) best = {...attempt, gained, result: confirmed[index]};
    });
    if (!best) break;
    steps.push({round, swaps: best.swaps, gained: best.gained});
    gear = best.gear;
    result = best.result;
  }
  return {worn, gear, value: result.value, margin: result.margin, guard: result.guard, steps, options, upgrades: alone};
}

// The engine's Stat enum (proto/common.proto) by the short names the gear picker shows, in the order it shows them.
const STAT_NAMES = [[0, "Fue"], [1, "Agi"], [2, "Agu"], [3, "Int"], [13, "Esp"], [14, "PA"], [15, "PA a distancia"], [16, "PA feral"],
  [17, "Golpe"], [18, "Crít."], [19, "Celeridad"], [20, "Pen. armadura"], [21, "Pericia"], [5, "Daño hechizos"], [4, "Sanación"],
  [6, "Daño arcano"], [7, "Daño fuego"], [8, "Daño escarcha"], [9, "Daño sagrado"], [10, "Daño naturaleza"], [11, "Daño sombras"],
  [12, "Pen. hechizos"], [31, "MP5"], [22, "Defensa"], [23, "Bloqueo"], [24, "Valor de bloqueo"], [25, "Esquivar"], [26, "Parada"],
  [28, "Armadura extra"]];
// About what each stat is worth to each kind of spec, against Strength or spell damage (near WoWSims' own stat weights),
// to put first in the picker what may suit the character: an item with none of them is not offered. It only orders the
// list; what an item is really worth comes out of a simulation.
const PHYSICAL_WORTH = {0: 1, 1: 1, 14: 0.5, 17: 1, 18: 1, 19: 1, 20: 0.3, 21: 1};
const SPELL_WORTH = {3: 0.3, 5: 1, 12: 0.5, 17: 1, 18: 0.8, 19: 1, 31: 0.5};
const TANK_WORTH = {...PHYSICAL_WORTH, 2: 1, 22: 1, 23: 0.3, 24: 0.4, 25: 1, 26: 1, 28: 0.1};
const STAT_WORTH = {
  warrior_dps: PHYSICAL_WORTH, rogue_dps: PHYSICAL_WORTH, paladin_retribution: {...PHYSICAL_WORTH, 5: 0.3, 9: 0.3},
  shaman_enhancement: PHYSICAL_WORTH, druid_feralcat: {...PHYSICAL_WORTH, 16: 0.5}, hunter_dps: {1: 1, 3: 0.1, 15: 0.5, 17: 1, 18: 1, 19: 1, 20: 0.3},
  mage_dps: {...SPELL_WORTH, 6: 1, 7: 1, 8: 1}, warlock_dps: {...SPELL_WORTH, 7: 1, 11: 1}, priest_dps: {...SPELL_WORTH, 11: 1},
  shaman_elemental: {...SPELL_WORTH, 7: 1, 8: 1, 10: 1}, druid_balance: {...SPELL_WORTH, 6: 1, 10: 1},
  warrior_protection: TANK_WORTH, paladin_protection: {...TANK_WORTH, 5: 0.3, 9: 0.3}, druid_feralbear: {...TANK_WORTH, 16: 0.5},
};
const CASTER_BASES = new Set(["mage_dps", "warlock_dps", "priest_dps", "shaman_elemental", "druid_balance"]);
// Gear a level 60 character may care for: what the picker offers, and what scripts/nombres-simulador.mjs names.
export const PICKER_MIN_LEVEL = 40;
// Legendaries in WoWSims' database that no one could ever get in the original game (Shard of the Defiler, unused, and
// the Ashbringer of game masters): with their stats they would head every weapon list.
const UNOBTAINABLE = new Set([17142, 13262]);
// The faction of each race (the engine's Faction enum: 1 Alliance, 2 Horde), for the gear only one faction may wear.
const RACE_FACTION = {RaceHuman: 1, RaceDwarf: 1, RaceNightElf: 1, RaceGnome: 1, RaceOrc: 2, RaceUndead: 2, RaceTauren: 2, RaceTroll: 2,
  RaceBloodElf: 2};

export const itemLevel = item => item.scalingOptions?.["0"]?.ilvl ?? 0;
const itemStats = item => item.scalingOptions?.["0"]?.stats ?? {};

/** The stats of an item as the picker shows them («Fue 18 · Agu 32»), without its plain armor. */
export function statLine(item) {
  const stats = itemStats(item);
  return STAT_NAMES.filter(([stat]) => stats[stat]).map(([stat, name]) => `${name} ${stats[stat]}`).join(" · ");
}

/** What the picker sorts by: the item's stats by their rough worth to the base, and a weapon's damage to whoever hits
 * with it. 0 when nothing in it suits the base. */
export function itemWorth(item, baseName) {
  const worth = STAT_WORTH[baseName] ?? {};
  let total = Object.entries(itemStats(item)).reduce((sum, [stat, value]) => sum + (worth[stat] ?? 0) * value, 0);
  const dps = item.scalingOptions?.["0"]?.unroundedDps ?? 0;
  if (dps && !CASTER_BASES.has(baseName)) total += 4 * dps;
  return total;
}

/** The items the character may put in a slot instead of what it wears there, best first for its base: green or better,
 * of item level 40 or more, that the class (and the faction of its race) may wear in that slot and that have something
 * for it. Nothing goes in the off hand while a two-hander is in the main hand, a unique item worn in another slot is not
 * offered again, and an item whose stats come from a random suffix is left out (the picker cannot choose the suffix), as
 * are the legendaries no one can get. */
export function slotCandidates(character, slot, spec, data, gear = character.gear) {
  const mainHand = gear[MAIN_HAND] && data.items.get(gear[MAIN_HAND].id);
  if (slot === OFF_HAND && mainHand?.handType === HAND.two) return [];
  const others = gear.filter((worn, index) => worn && index !== slot).map(worn => worn.id);
  const faction = RACE_FACTION[character.race];
  const candidates = [];
  for (const item of data.raw.items) {
    if ((item.quality ?? 0) < 2 || itemLevel(item) < PICKER_MIN_LEVEL || item.randomSuffix || UNOBTAINABLE.has(item.id) ||
      !eligibleSlots(item).includes(slot)) continue;
    if (item.faction && faction && item.faction !== faction) continue;
    if (!canEquip(item, character.classId, spec.specId, slot, data.rules)) continue;
    if ((item.unique || item.limitCategory) && others.includes(item.id)) continue;
    // A trinket is mostly its effect, which the rough worth cannot see: its item level stands in for it.
    const effect = item.itemEffects?.length ? (item.type === ITEM_TYPE.trinket ? itemLevel(item) / 2 : 1) : 0;
    const worth = itemWorth(item, spec.base) + effect;
    if (worth > 0) candidates.push({item, worth});
  }
  return candidates.sort((a, b) => b.worth - a.worth || itemLevel(b.item) - itemLevel(a.item)).map(entry => entry.item);
}

const fold = text => String(text ?? "").normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();

/** The candidates a search finds: every word in the item's Spanish or English name, its number, or a Wowhead link to it
 * (…/item=19019/…). names maps an item id to its Spanish name. */
export function searchItems(candidates, query, names = {}) {
  const text = String(query ?? "").trim();
  const id = Number(text.match(/item=(\d+)/)?.[1] ?? (/^\d+$/.test(text) ? text : NaN));
  if (Number.isSafeInteger(id)) return candidates.filter(item => item.id === id);
  const words = fold(text).split(/\s+/).filter(Boolean);
  if (!words.length) return candidates;
  return candidates.filter(item => {
    const name = `${fold(names[item.id])} ${fold(item.name)}`;
    return words.every(word => name.includes(word));
  });
}

/** Where an item may be got, by the groups the search over the whole game lets a player leave out. WoWSims gives most
 * items their sources (datos.json keeps their kinds, a raid's drops as raid); one without any counts as a raid's from
 * item level 66, the level of Molten Core, and as the world's below. A PvP reward is only PvP, though PvP vendors sell it. */
export const SOURCE_GROUPS = Object.freeze({mundo: ["drop"], banda: ["raid"], misiones: ["quest", "rep", "soldBy"], fabricado: ["crafted"], jcj: ["pvp"]});
const RAID_LEVEL = 66;
export function sourceGroups(item) {
  let kinds = item.sources ?? [itemLevel(item) >= RAID_LEVEL ? "raid" : "drop"];
  if (kinds.includes("pvp")) kinds = kinds.filter(kind => kind !== "soldBy");
  return Object.keys(SOURCE_GROUPS).filter(group => SOURCE_GROUPS[group].some(kind => kinds.includes(kind)));
}

/** The gear with an item in a slot (or the slot empty), as «Cambiar» leaves it: the item keeps the enchant of the one it
 * replaces when that enchant fits it, and a two-hander empties the off hand. */
export function gearWith(gear, slot, item, data) {
  const next = [...gear];
  if (!item) { next[slot] = null; return next; }
  const spec = {id: item.id};
  const enchant = gear[slot]?.enchant;
  if (enchant && (data.enchantsByEffect.get(enchant) ?? []).some(option => option.type === item.type || option.extraTypes?.includes(item.type))) spec.enchant = enchant;
  next[slot] = spec;
  if (slot === MAIN_HAND && item.handType === HAND.two) next[OFF_HAND] = null;
  return next;
}

// Talents. public/sim/talentos.json has each class's three trees, each talent in talent string order ({name, spellId,
// maxPoints, row, col, prereq: the index of the talent it needs at full rank}), and the builds of each spec's WoWSims
// page by base name. The rules are WoWSims' (ui/sim/talents/): a talent in row N needs 5 × N points in the rows above
// it, and a level 60 character has 51 points.
export const MAX_TALENT_POINTS = MAX_LEVEL - 9;
const POINTS_PER_ROW = 5;

/** The points of each talent ([tree][talent]) of a talent string, each within its talent's maximum. */
export function talentPoints(trees, talents) {
  const parts = String(talents ?? "").split("-");
  return trees.map((tree, index) => tree.map((talent, position) =>
    Math.min(talent.maxPoints, Math.max(0, Number((parts[index] ?? "").charAt(position)) || 0))));
}

/** The talent string of some points, without trailing zeros or dashes, as WoWSims writes it. */
export function talentString(points) {
  return points.map(tree => tree.join("").replace(/0+$/, "")).join("-").replace(/-+$/, "");
}

export const totalPoints = points => points.flat().reduce((sum, value) => sum + value, 0);
const withPoints = (points, tree, talent, change) =>
  points.map((spent, index) => index === tree ? spent.map((value, position) => position === talent ? value + change : value) : spent);

/** The talents ([tree][talent]) holding points the game would not allow (findBrokenTalents in the WoWSims UI): a row
 * counts only the points of the talents above it that are not broken, and a talent needs its prerequisite at full rank
 * and not broken. The engine still applies a broken talent. */
export function brokenTalents(trees, points) {
  return trees.map((tree, index) => {
    const spent = points[index];
    const broken = tree.map(() => false), decided = tree.map(() => false);
    let above = 0, row = 0, rowActive = 0;
    // A prerequisite sits in an earlier row or beside its talent, so it is decided against the same points above.
    const decide = position => {
      if (decided[position]) return broken[position];
      decided[position] = true;
      if (!spent[position]) return false;
      const talent = tree[position];
      broken[position] = above < talent.row * POINTS_PER_ROW ||
        (talent.prereq !== undefined && (decide(talent.prereq) || spent[talent.prereq] < tree[talent.prereq].maxPoints));
      return broken[position];
    };
    tree.forEach((talent, position) => {
      if (talent.row !== row) { above += rowActive; rowActive = 0; row = talent.row; }
      if (!decide(position)) rowActive += spent[position];
    });
    return broken;
  });
}

/** Whether a build could be spent in game: nothing broken, and no more points than a level 60 character has. */
export function validTalents(trees, points, max = MAX_TALENT_POINTS) {
  return totalPoints(points) <= max && brokenTalents(trees, points).every(tree => !tree.includes(true));
}

/** The talents of a valid build that may take one more point (add, whatever the points left) and those that may give
 * one back with the build still valid (remove), as {tree, talent}. */
export function talentSteps(trees, points) {
  const add = [], remove = [];
  trees.forEach((tree, index) => tree.forEach((talent, position) => {
    const spent = points[index][position];
    if (spent < talent.maxPoints && !brokenTalents(trees, withPoints(points, index, position, 1))[index][position]) add.push({tree: index, talent: position});
    if (spent > 0 && validTalents(trees, withPoints(points, index, position, -1), Infinity)) remove.push({tree: index, talent: position});
  }));
  return {add, remove};
}

export const talentKey = step => `${step.tree}:${step.talent}`;

/** Moves of points from one talent to another that leave a valid build, best first by their estimate: what a point of
 * the talent that takes them gains (gain, by talentKey) less what a point of the one that gives them loses (loss), times
 * the points moved, as many as fit. Points left unspent (below max) move at no loss (from: null). Only moves that may
 * gain. */
export function talentMoves(trees, points, gain, loss, max = MAX_TALENT_POINTS) {
  const {add, remove} = talentSteps(trees, points);
  const sources = [...remove, ...(totalPoints(points) < max ? [null] : [])];
  const moves = [];
  for (const to of add) {
    for (const from of sources) {
      if (from && talentKey(from) === talentKey(to)) continue;
      const each = (gain[talentKey(to)] ?? 0) - (from ? loss[talentKey(from)] ?? 0 : 0);
      if (!(each > 0)) continue;
      const room = trees[to.tree][to.talent].maxPoints - points[to.tree][to.talent];
      const spare = from ? points[from.tree][from.talent] : max - totalPoints(points);
      for (let count = Math.min(room, spare); count > 0; count--) {
        let next = withPoints(points, to.tree, to.talent, count);
        if (from) next = withPoints(next, from.tree, from.talent, -count);
        if (!validTalents(trees, next, max)) continue;
        moves.push({from, to, count, estimate: count * each, points: next});
        break;
      }
    }
  }
  return moves.sort((a, b) => b.estimate - a.estimate);
}

/** What changes from one build to another, talent by talent: [{tree, talent, from, to}]. */
export function talentChanges(trees, before, after) {
  const changes = [];
  trees.forEach((tree, index) => tree.forEach((talent, position) => {
    if (before[index][position] !== after[index][position]) changes.push({tree: index, talent: position, from: before[index][position], to: after[index][position]});
  }));
  return changes;
}

/** «¿Qué talentos me pongo?» for a goal whose value is better higher (better 1) or lower (-1). evaluate(talents,
 * iterations, seed) sims a build and resolves to {value, margin} of its goal and, when the search keeps a guard, the
 * guard's value (higher is better): a tank that looks for aguante keeps its threat, one that looks for threat its TMI.
 * A build may lose at most guardSlack (a fraction) of guardBase, by default the guard of the character's own build; with
 * no guardSlack there is no guard.
 *
 * First the builds to start from (builds: [{name, talents}], the character's own first), each with `confirm` fights
 * from confirmSeed; the best one within the guard is the start, but one ahead within the margin does not displace an
 * earlier one (the own build, then WoWSims' default). Then, from the start, rounds of moves: a point more and a point
 * less of every talent that may take or give one, all on the same `screen` fights from screenSeed, give each talent's
 * worth per point; the moves that suggests (talentMoves), the best `top` of those the guard would allow, are simmed
 * again with `confirm` fights; the best one is kept if it gains more than the margin and keeps the guard. The search
 * stops when no move does, or after `rounds` rounds. A talent whose point more or less changed nothing at all (the very
 * same fights: nothing in the sim reads it) is not simmed again. rotationOf(talents) names the rotation a build sims
 * with: a move that would change the start's is not tried. onPhase hears each phase ({phase: "builds" | "screen" |
 * "confirm", round, count}). maxPoints is the points a character has (51 at level 60). */
export async function searchTalents({trees, builds, evaluate, better = 1, screen, confirm, screenSeed, confirmSeed, rounds = 4, top = 4,
  guardSlack = null, guardBase = null, rotationOf = () => null, onPhase = () => {}, maxPoints = MAX_TALENT_POINTS}) {
  onPhase({phase: "builds", round: 0, count: builds.length});
  const tried = await Promise.all(builds.map(build => evaluate(build.talents, confirm, confirmSeed)));
  const known = builds.map((build, index) => ({...build, ...tried[index]}));
  const from = guardBase ?? known[0].guard;
  const floor = guardSlack === null ? -Infinity : from - Math.abs(from) * guardSlack;
  const guarded = result => guardSlack === null || result.guard >= floor;
  const start = known.reduce((best, build) => guarded(build) && better * (build.value - best.value) > best.margin ? build : best);
  const rotation = rotationOf(start.talents);
  let points = talentPoints(trees, start.talents);
  let result = start;
  const moves = [], inert = new Set(), free = new Set();
  for (let round = 1; round <= rounds; round++) {
    const {add, remove} = talentSteps(trees, points);
    const adds = add.filter(step => !inert.has(talentKey(step)));
    const removes = remove.filter(step => !free.has(talentKey(step)));
    onPhase({phase: "screen", round, count: 1 + adds.length + removes.length});
    const [here, ...others] = await Promise.all([points, ...adds.map(step => withPoints(points, step.tree, step.talent, 1)),
      ...removes.map(step => withPoints(points, step.tree, step.talent, -1))].map(build => evaluate(talentString(build), screen, screenSeed)));
    const gain = {}, loss = {}, guardGain = {}, guardLoss = {};
    const same = other => other.value === here.value && other.guard === here.guard;
    adds.forEach((step, index) => {
      const other = others[index];
      if (same(other)) inert.add(talentKey(step));
      gain[talentKey(step)] = better * (other.value - here.value);
      guardGain[talentKey(step)] = (other.guard ?? 0) - (here.guard ?? 0);
    });
    removes.forEach((step, index) => {
      const other = others[adds.length + index];
      if (same(other)) free.add(talentKey(step));
      loss[talentKey(step)] = better * (here.value - other.value);
      guardLoss[talentKey(step)] = (here.guard ?? 0) - (other.guard ?? 0);
    });
    for (const key of free) loss[key] = guardLoss[key] = 0;
    // What the guard would be after a move, from what each of its talents did to it on the screen.
    const guardAfter = move => ({guard: (result.guard ?? 0) + move.count * ((guardGain[talentKey(move.to)] ?? 0) - (move.from ? guardLoss[talentKey(move.from)] ?? 0 : 0))});
    const candidates = talentMoves(trees, points, gain, loss, maxPoints)
      .filter(move => rotationOf(talentString(move.points)) === rotation && guarded(guardAfter(move))).slice(0, top);
    if (!candidates.length) break;
    onPhase({phase: "confirm", round, count: candidates.length});
    const confirmed = await Promise.all(candidates.map(move => evaluate(talentString(move.points), confirm, confirmSeed)));
    let best = null;
    candidates.forEach((move, index) => {
      const gained = better * (confirmed[index].value - result.value);
      if (gained > result.margin && guarded(confirmed[index]) && (!best || gained > best.gain)) best = {...move, gain: gained, result: confirmed[index]};
    });
    if (!best) break;
    moves.push({from: best.from, to: best.to, count: best.count, gain: best.gain});
    points = best.points;
    result = best.result;
  }
  return {known, start, points, talents: talentString(points), value: result.value, margin: result.margin, guard: result.guard, moves};
}

/** «Simúlame todo»: the search over the gear, then the talent search on the gear it found, and both again while the
 * talents change, at most `cycles` times; a later gear search that changes nothing ends it too, as the talents were
 * already chosen for that gear. gearSearch(gear, talents, cycle) and talentSearch(gear, talents, cycle) run their search
 * from what they are given and resolve to its result (searchGear's, searchTalents'); talents go as talentString writes
 * them. Resolves to the gear and talents found and each search's result in order ({kind: "gear" | "talents", cycle,
 * search}). */
export async function searchAll({gear, talents, gearSearch, talentSearch, cycles = 2}) {
  const passes = [];
  for (let cycle = 1; cycle <= cycles; cycle++) {
    const found = await gearSearch(gear, talents, cycle);
    passes.push({kind: "gear", cycle, search: found});
    if (cycle > 1 && !found.steps.length) break;
    gear = found.gear;
    const chosen = await talentSearch(gear, talents, cycle);
    passes.push({kind: "talents", cycle, search: chosen});
    if (chosen.talents === talents) break;
    talents = chosen.talents;
  }
  return {gear, talents, passes};
}
