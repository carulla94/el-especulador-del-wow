# Motor del simulador

La página `/simulador` no simula nada por su cuenta: usa el motor de [WoWSims Forever](https://github.com/wowsims/forever)
(licencia MIT, ver `motor/LICENSE.txt`), el mismo que corre en <https://wowsims.com/forever>, dentro del navegador de cada
uno. Aquí está una copia fija de ese motor y los datos que la página necesita para pedirle simulaciones. Nada de esta
carpeta se edita a mano.

| Archivo | Qué es | De dónde sale |
| --- | --- | --- |
| `motor/lib.wasm.gz`, `motor/sim_worker.js` | El motor (Go compilado a WebAssembly) y su worker, tal cual los publica WoWSims | `scripts/actualizar-simulador.mjs` |
| `motor/version.json` | Qué versión es: commit de `wowsims/pages-deploy` (`despliegue`) y de `wowsims/forever` (`fuente`), y la de los datos (`datos`: un resumen de los `.json` de aquí y de `bases/`) | `scripts/actualizar-simulador.mjs`, `scripts/nombres-simulador.mjs` o `scripts/version-datos.mjs` |
| `datos.json` | Objetos, encantamientos, sufijos, consumibles, encuentros y qué puede llevar cada clase, recortados a lo que lee el motor y a lo que enseña «Cambiar» (de dónde sale cada objeto, si es de una facción, si sus estadísticas son al azar) | `scripts/actualizar-simulador.mjs` |
| `variantes.json` | Rotaciones de WoWSims por rama de talentos (guerrero, mago, pícaro) y las builds del brujo (rotación, demonio y consumibles) | `scripts/actualizar-simulador.mjs` |
| `talentos.json` | Los tres árboles de talentos de cada clase y las configuraciones de talentos que propone la página de cada especialización en WoWSims | `scripts/actualizar-simulador.mjs` |
| `nombres.json` | Los nombres en español de objetos, talentos y encantamientos, como los da Wowhead para WoW Forever (`null` si Wowhead no lo tiene traducido) | `scripts/nombres-simulador.mjs` |
| `bases/*.json` | Lo que la web de WoWSims le pide al motor con los ajustes por defecto de cada especialización de daño y de tanque | A mano, desde la web de WoWSims (abajo) |

## Actualizar el motor

```text
node scripts/actualizar-simulador.mjs <commit de wowsims/pages-deploy>
```

El commit sale de <https://github.com/wowsims/pages-deploy/commits/main/forever>. Sin argumento vuelve a bajar la versión de
`motor/version.json`. Después `node scripts/nombres-simulador.mjs`, que pide a Wowhead solo los nombres que falten (la
primera vez fueron unos 7000, en unos minutos). Luego: `npm test`, probar `/simulador` con `npm run dev` y subir los
archivos que cambien. La página pide los archivos del motor con su versión (`?v=`) y los datos con la suya además, y el
navegador guarda cada versión para siempre: así nunca mezcla versiones ni se queda con datos viejos. Los dos scripts
apuntan la versión de los datos; si cambias a mano una base, ejecuta `node scripts/version-datos.mjs` (si no, `npm test`
te lo recuerda).

## Actualizar las bases

Cada base es la exportación «CLI» de la web de WoWSims para una especialización, con sus ajustes por defecto: rotación ya
construida, buffs, debuffs, consumibles y opciones de la clase. Para rehacer una (por ejemplo tras actualizar el motor, si
WoWSims cambia sus ajustes por defecto):

1. Abre la especialización en la web, por ejemplo <https://wowsims.com/forever/warrior/dps/>, y pulsa **Restore Defaults** si
   la has tocado antes.
2. **Export → CLI**, copia el texto.
3. Quita `requestId` y `raid.parties[0].players[0].database`, y guárdalo sin espacios como `bases/<archivo>.json` (el nombre
   que usa `CLASSES` en `src/simulador.mjs`).

Las once bases de daño son: `druid_balance`, `druid_feralcat`, `hunter_dps`, `mage_dps`, `paladin_retribution`, `priest_dps`,
`rogue_dps`, `shaman_elemental`, `shaman_enhancement`, `warlock_dps` y `warrior_dps`. Las tres de tanque son `druid_feralbear`,
`paladin_protection` y `warrior_protection` (páginas `druid/feralbear`, `paladin/protection` y `warrior/protection`): traen el
tanque de la banda (`raid.tanks`) y la sanación que recibe (`healingModel`). Los sanadores aún no tienen.

El jefe de «Jefe de banda» pega siempre lo del encuentro `Default/Raid Target` de `datos.json`, aunque la base traiga otra
cosa: la del oso trae 7640 por golpe y las del guerrero y el paladín 6260. Así los tres tanques se miden contra el mismo jefe.
