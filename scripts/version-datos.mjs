/** The version of the simulator's data: public/sim/*.json and the spec bases (public/sim/bases/). The page asks for
 * those files with it (?v=) and the browser keeps each version for good, so it has to change whenever any of them does:
 * it is a hash of their content, kept as datos in public/sim/motor/version.json.
 *
 *   node scripts/version-datos.mjs
 *
 * scripts/actualizar-simulador.mjs and scripts/nombres-simulador.mjs write it themselves; after changing a base by hand,
 * run this. test/simulador.test.mjs checks that the version written is that of the files. */
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import {fileURLToPath} from "node:url";

const repository = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const DATA_FILES = ["datos.json", "variantes.json", "talentos.json", "nombres.json"];

export function dataVersion(root = repository) {
  const sim = path.join(root, "public/sim");
  const bases = fs.readdirSync(path.join(sim, "bases")).filter(name => name.endsWith(".json")).sort().map(name => `bases/${name}`);
  const hash = crypto.createHash("sha256");
  for (const file of [...DATA_FILES, ...bases]) {
    if (!fs.existsSync(path.join(sim, file))) continue;
    // With the line endings the repository keeps: a Windows checkout may have turned them into CRLF.
    hash.update(`${file}\n`).update(fs.readFileSync(path.join(sim, file), "utf8").replace(/\r\n/g, "\n"));
  }
  return hash.digest("hex").slice(0, 12);
}

export function writeDataVersion(root = repository) {
  const file = path.join(root, "public/sim/motor/version.json");
  const version = JSON.parse(fs.readFileSync(file, "utf8"));
  version.datos = dataVersion(root);
  fs.writeFileSync(file, JSON.stringify(version, null, 2) + "\n");
  return version.datos;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  console.log(`Versión de los datos del simulador: ${writeDataVersion()}.`);
}
