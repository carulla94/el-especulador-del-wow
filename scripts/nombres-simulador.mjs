/** The simulator's Spanish names (public/sim/nombres.json): its items, talents and enchants as Wowhead names them for WoW
 * Forever in Spanish, read from Wowhead's tooltips (https://nether.wowhead.com/forever/es/tooltip/...). WoWSims' data,
 * public/sim/datos.json and public/sim/talentos.json, only has English names.
 *
 *   node scripts/nombres-simulador.mjs
 *
 * Run it after scripts/actualizar-simulador.mjs. Names already in the file are kept, so it only asks for the new ones.
 * Wowhead writes in brackets the English name of what it has not translated («[Destiny]»): those, and what Wowhead does
 * not know, stay as null, so the page shows WoWSims' English name and the script does not ask again. The items are the
 * gear a level 60 character may care for: green or better, of item level 40 or more. It needs the network and never
 * runs on deploy: its output is committed, with the new version of the simulator's data (scripts/version-datos.mjs). */
import fs from "node:fs";
import path from "node:path";
import {fileURLToPath} from "node:url";
import {writeDataVersion} from "./version-datos.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const target = path.join(root, "public/sim/nombres.json");
const readJson = file => JSON.parse(fs.readFileSync(path.join(root, file), "utf8"));
const data = readJson("public/sim/datos.json");
const talents = readJson("public/sim/talentos.json");
const previous = fs.existsSync(target) ? JSON.parse(fs.readFileSync(target, "utf8")) : {};
const GROUPS = ["objetos", "talentos", "encantamientos"];
const untranslated = name => name === null || /^\[.*\]$/.test(name);
const names = Object.fromEntries(GROUPS.map(group => [group,
  Object.fromEntries(Object.entries(previous[group] ?? {}).map(([id, name]) => [id, untranslated(name) ? null : name]))]));

const itemLevel = item => item.scalingOptions?.["0"]?.ilvl ?? 0;
const wanted = [
  ...data.items.filter(item => item.type >= 1 && item.type <= 14 && (item.quality ?? 0) >= 2 && itemLevel(item) >= 40)
    .map(item => ["objetos", "item", item.id]),
  ...Object.values(talents.trees).flat(2).map(talent => ["talentos", "spell", talent.spellId]),
  ...data.enchants.filter(enchant => enchant.spellId).map(enchant => ["encantamientos", "spell", enchant.spellId]),
].filter(([group, , id], index, all) => !(id in names[group]) && all.findIndex(other => other[0] === group && other[2] === id) === index);

/** The Spanish name, null when Wowhead has none, undefined when it could not be asked (it is asked again next time). */
async function nameOf(kind, id) {
  for (let attempt = 1; attempt <= 4; attempt++) {
    try {
      const response = await fetch(`https://nether.wowhead.com/forever/es/tooltip/${kind}/${id}`,
        {headers: {"User-Agent": "Mozilla/5.0 (compatible; simulador de la hermandad)"}});
      if (response.status === 404) return null;
      if (response.ok) {
        const {name} = await response.json();
        return name && !untranslated(name) ? name : null;
      }
    } catch { /* the network failed: try again */ }
    await new Promise(resolve => setTimeout(resolve, 1500 * attempt));
  }
  return undefined;
}

const queue = [...wanted];
let done = 0, failed = 0;
await Promise.all(Array.from({length: 4}, async () => {
  while (queue.length) {
    const [group, kind, id] = queue.shift();
    const name = await nameOf(kind, id);
    if (name === undefined) failed++; else names[group][id] = name;
    if (++done % 500 === 0) console.log(`${done} de ${wanted.length}…`);
  }
}));
const byId = object => Object.fromEntries(Object.entries(object).sort(([a], [b]) => Number(a) - Number(b)));
fs.writeFileSync(target, JSON.stringify({fuente: "Wowhead, WoW Forever en español", ...Object.fromEntries(GROUPS.map(group => [group, byId(names[group])]))}));
writeDataVersion(root);
const count = group => Object.values(names[group]).filter(Boolean).length;
console.log(`Nombres en español: ${GROUPS.map(group => `${count(group)} ${group}`).join(", ")}. Pedidos ahora: ${wanted.length}` +
  `${failed ? `; ${failed} no se han podido pedir (se pedirán la próxima vez)` : ""}.`);
