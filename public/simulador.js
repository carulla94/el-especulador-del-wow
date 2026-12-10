/** Simulador de la hermandad (/simulador): the page. The logic lives in /simulador-core.js (a byte-for-byte copy of
 * src/simulador.mjs); here are the engine's web workers and the DOM.
 *
 * The engine is WoWSims Forever's own worker (public/sim/motor/), driven with the messages the WoWSims site sends it:
 * the page compiles lib.wasm once, hands the module to each worker when it asks (wasmModuleRequest), names it (setID) and
 * then sends raidSimJson requests, one at a time per worker. Each simulation goes as chunks (S.splitRuns) that all the
 * workers share, and its result is put back together (S.combineResults); a simulation asked for again is not run again.
 * The pasted texts and item names only reach the DOM through textContent. Every /sim/ file is fetched with the engine
 * version as its query, so the browser may keep it.
 *
 * What the page sims is the character as read with the changes tried on it: other pieces («Cambiar», in step 1) and
 * other talents (from step 4). Steps 2, 3 and 4 sim it, and step 2 also sims the character as read, to compare. */
import * as S from "/simulador-core.js";

const $ = selector => document.querySelector(selector);
const STORAGE_KEY = "simulador.v1";
const SEED = 20261209;
// «¿Qué me pongo?» and «¿Qué talentos me pongo?» confirm with other fights than those of their first pass, which chose
// what to confirm. The engine seeds fight i with the seed plus i: a million on, the two passes never share a fight.
const CONFIRM_SEED = SEED + 1_000_000;
const GEAR_ITERATIONS = 1500, GEAR_CONFIRM_ITERATIONS = 5000, GEAR_CONFIRM_TOP = 6;
// «¿Qué talentos me pongo?» (S.searchTalents): fights per build in its first pass and when it confirms, by goal (TMI is
// noisier than damage or threat), and how far it goes.
const TALENT_SCREEN = {dps: 500, tps: 500, tmi: 1000}, TALENT_CONFIRM = {dps: 2000, tps: 2000, tmi: 4000};
const TALENT_ROUNDS = 4, TALENT_CONFIRM_TOP = 4;
// «¿Qué me pongo?» in the whole game (S.searchGear): items tried per slot (S.gameCandidates adds three for trinkets),
// fights per try and when it confirms, by goal, and how many rounds.
const GAME_PER_SLOT = 5, GAME_ROUNDS = 3;
const GAME_SCREEN = {dps: 500, tps: 500, tmi: 1000}, GAME_CONFIRM = {dps: 3000, tps: 3000, tmi: 4000};
// A tank's searches keep the other half of tanking (their guard): looking for aguante it may lose at most 3 % of its
// threat, looking for threat its TMI may rise at most 5 %. Without it, aguante dropped Shield Slam: less threat, so less
// rage spent, so more Shield Block.
const TANK_GUARD = {tmi: {metric: "tps", sign: 1, slack: 0.03}, tps: {metric: "tmi", sign: -1, slack: 0.05}};
// The names of WoWSims' builds (public/sim/talentos.json) in Spanish; any other keeps its own.
const BUILD_NAMES = {"Fury": "Furia", "Fury Dragonkin/Giant": "Furia contra dragonantes y gigantes", "Arms": "Armas", "Fury 2H": "Furia a dos manos",
  "Offensive": "Ofensiva", "Balanced": "Equilibrada", "Bear": "Oso", "Cat": "Gato", "Hybrid": "Híbrida", "Arcane": "Arcano",
  "Arcane Fire": "Arcano con Fuego", "FFB": "Descarga de fuego de escarcha", "Fire": "Fuego", "Mana Tide": "Marea de maná",
  aff_wrack: "Aflicción", demo_fire_brand: "Demonología (fuego)", demo_shadow_brand: "Demonología (sombras)", destro: "Destrucción",
  sm_ruin: "Aflicción con Destrucción (SM/Ruina)"};
// How many pieces «Cambiar» lists before a search narrows them down.
const PICKER_SHOWN = 40;
const ITEM_URL = "https://www.wowhead.com/forever/es/item=";
const SPELL_URL = "https://www.wowhead.com/forever/es/spell=";
const SOURCE_NAMES = {drop: "botín", raid: "banda", quest: "misión", soldBy: "vendedor", crafted: "fabricado", pvp: "JcJ", rep: "reputación"};
const ROLE_PLURAL = {sanador: "sanadores", tanque: "tanques"};
const decimal0 = new Intl.NumberFormat("es-ES", {maximumFractionDigits: 0});
const decimal1 = new Intl.NumberFormat("es-ES", {minimumFractionDigits: 1, maximumFractionDigits: 1});
const signed0 = new Intl.NumberFormat("es-ES", {maximumFractionDigits: 0, signDisplay: "exceptZero"});
const signed1 = new Intl.NumberFormat("es-ES", {minimumFractionDigits: 1, maximumFractionDigits: 1, signDisplay: "exceptZero"});
const percent1 = new Intl.NumberFormat("es-ES", {style: "percent", minimumFractionDigits: 1, maximumFractionDigits: 1, signDisplay: "exceptZero"});

// How each goal (S.GOALS) is worded: the summary, the unit after a change, when nothing helps, and decimals.
const GOAL_WORDS = {
  dps: {summary: (from, to) => `puedes pasar de ${from} a ${to} DPS`, unit: "DPS", none: "te sube el daño", digits: 0, measured: "el daño"},
  tps: {summary: (from, to) => `puedes pasar de ${from} a ${to} de amenaza por segundo`, unit: "de amenaza", none: "te sube la amenaza", digits: 0,
    measured: "la amenaza"},
  tmi: {summary: (from, to) => `puedes bajar tu peligro (TMI) de ${from} a ${to}`, unit: "de TMI", none: "te hace aguantar más", digits: 1,
    measured: "el aguante"},
};

const state = {version: null, data: null, variants: null, talents: null, names: {objetos: {}, talentos: {}, encantamientos: {}},
  bases: new Map(), character: null, changes: {gear: null, talents: null}, spec: null, engine: null, busy: false, loading: null,
  healing: 0, picking: null, results: new Map()};

function remember(key, value) {
  try {
    const all = JSON.parse(localStorage.getItem(STORAGE_KEY) || "{}");
    all[key] = value;
    localStorage.setItem(STORAGE_KEY, JSON.stringify(all));
  } catch { /* private mode or blocked storage: the page works without it */ }
}
function recall(key) {
  try { return JSON.parse(localStorage.getItem(STORAGE_KEY) || "{}")[key]; } catch { return undefined; }
}

function el(tag, attributes = {}, ...children) {
  const node = document.createElement(tag);
  for (const [name, value] of Object.entries(attributes)) {
    if (name === "class") node.className = value;
    else if (name === "text") node.textContent = value;
    else node.setAttribute(name, value);
  }
  for (const child of children) if (child !== null && child !== undefined) node.append(child);
  return node;
}

// The engine's files go with the engine's version; the data (public/sim/*.json and the bases) also with theirs, which
// changes whenever any of them does (scripts/version-datos.mjs).
const versioned = path => `${path}?v=${state.version.fuente}`;
async function fetchJson(path) {
  const response = await fetch(`${path}?v=${state.version.fuente}.${state.version.datos ?? ""}`);
  if (!response.ok) throw new Error(`No se ha podido cargar ${path} (HTTP ${response.status}).`);
  return response.json();
}
async function getBase(name) {
  if (!state.bases.has(name)) state.bases.set(name, fetchJson(`/sim/bases/${name}.json`));
  return state.bases.get(name);
}

/** WoWSims Forever's workers: as many as the device can spare (up to 6, up to 3 on a phone), each with its own engine. */
class Engine {
  constructor() {
    const cores = navigator.hardwareConcurrency || 2;
    const phone = window.matchMedia?.("(pointer: coarse)").matches;
    this.size = Math.max(1, Math.min(phone ? 3 : 6, cores - 1));
    this.workers = [];
    this.queue = [];
    this.count = 0;
    this.module = null;
    this.ready = null;
  }
  start(onStatus) {
    this.ready ??= (async () => {
      onStatus?.("Descargando el motor de simulación (6 MB, solo la primera vez)…");
      const response = await fetch(versioned("/sim/motor/lib.wasm.gz"));
      if (!response.ok) throw new Error(`No se ha podido descargar el motor (HTTP ${response.status}).`);
      const raw = new Uint8Array(await response.arrayBuffer());
      // Inflated here unless a server already undid the gzip on the way (then it starts as WebAssembly, not as gzip).
      const bytes = raw[0] === 0x1f && raw[1] === 0x8b
        ? await new Response(new Blob([raw]).stream().pipeThrough(new DecompressionStream("gzip"))).arrayBuffer() : raw;
      onStatus?.("Preparando el motor…");
      this.module = await WebAssembly.compile(bytes);
      this.workers = await Promise.all(Array.from({length: this.size}, (_, index) => this.spawn(index)));
    })();
    this.ready.catch(() => { this.ready = null; });
    return this.ready;
  }
  spawn(index) {
    return new Promise((resolve, reject) => {
      const worker = new Worker(versioned("/sim/motor/sim_worker.js"));
      const entry = {worker, job: null, index};
      worker.addEventListener("message", ({data}) => {
        if (data?.msg === "wasmModuleRequest") worker.postMessage({msg: "wasmModule", module: this.module});
        else if (data?.msg === "ready") worker.postMessage({msg: "setID", id: `hilo-${index}`});
        else if (data?.msg === "idConfirm") resolve(entry);
        else if (entry.job && data?.id === entry.job.id) this.finish(entry, data);
      });
      worker.addEventListener("error", event => {
        const error = new Error(event.message || "El motor de simulación ha fallado.");
        if (entry.job) { entry.job.reject(error); entry.job = null; }
        reject(error);
      });
    });
  }
  finish(entry, data) {
    const job = entry.job;
    entry.job = null;
    if (data.error) job.reject(new Error(data.error)); else job.resolve(data.outputData);
    // A panic stops the worker's Go runtime: every later request to it would fail, so it is replaced.
    if (data.stopped) {
      entry.worker.terminate();
      const position = this.workers.indexOf(entry);
      this.spawn(entry.index).then(fresh => { this.workers[position] = fresh; this.pump(); }, () => {});
      this.workers[position] = {worker: null, job: {id: null}, index: entry.index};
    }
    this.pump();
  }
  async run(request) {
    await this.start();
    return new Promise((resolve, reject) => {
      this.queue.push({id: `sim-${++this.count}`, input: JSON.stringify(request), resolve, reject});
      this.pump();
    });
  }
  pump() {
    for (const entry of this.workers) {
      if (entry.job || !entry.worker || !this.queue.length) continue;
      entry.job = this.queue.shift();
      entry.worker.postMessage({msg: "raidSimJson", id: entry.job.id, inputData: entry.job.input});
    }
  }
}

// Buttons that run something, or that change what is simmed, wait while a simulation runs (the class needs-idle).
function setBusy(busy) {
  state.busy = busy;
  for (const node of document.querySelectorAll("#read, #example, #run, #gear-run, #talents-run, .needs-idle")) node.disabled = busy;
}
function progress(prefix, done, total, text) {
  const box = $(`#${prefix}-progress`);
  box.hidden = false;
  const value = total ? Math.round(100 * Math.min(1, done / total)) : 0;
  box.querySelector(".progress-bar span").style.width = `${value}%`;
  box.querySelector(".progress-bar").setAttribute("aria-valuenow", String(value));
  box.querySelector(".progress-text").textContent = text;
}

// Names in Spanish, as Wowhead gives them for WoW Forever (public/sim/nombres.json); WoWSims' English name otherwise.
const itemName = item => state.names.objetos[item.id] ?? item.name;
const talentName = talent => state.names.talentos[talent.spellId] ?? talent.name;
function itemNode(spec, className = "gear-item") {
  const item = spec && state.data.items.get(spec.id);
  if (!item) return el("span", {class: `${className} empty-slot`, text: spec ? `Objeto ${spec.id}` : "Vacío"});
  return el("span", {class: className}, el("a", {class: `item q${item.quality ?? 1}`, href: ITEM_URL + item.id, target: "_blank", rel: "noopener noreferrer", text: itemName(item)}));
}
function enchantName(spec) {
  if (!spec?.enchant) return "";
  const enchant = state.data.enchantsByEffect.get(spec.enchant)?.[0];
  return enchant ? state.names.encantamientos[enchant.spellId] ?? enchant.name : `Encantamiento ${spec.enchant}`;
}

/** The character as the page sims it: as read, with the pieces and talents being tried. */
function current() {
  const {character, changes} = state;
  const worn = changes.gear ? {...character, gear: changes.gear} : character;
  return changes.talents ? S.withTalents(worn, changes.talents, state.data) : worn;
}
const hasChanges = () => Boolean(state.changes.gear || state.changes.talents);
const sameSpec = (a, b) => (a?.id ?? 0) === (b?.id ?? 0) && (a?.enchant ?? 0) === (b?.enchant ?? 0) && (a?.randomSuffix ?? 0) === (b?.randomSuffix ?? 0);
const sameTalents = (a, b) => {
  const trees = state.talents?.trees[state.character.classKey];
  return trees ? S.talentString(S.talentPoints(trees, a)) === S.talentString(S.talentPoints(trees, b)) : a === b;
};

/** Tries other pieces or talents. What is the same as the character as read stops being a change. What steps 2 and 3
 * showed was for the character before the change, so it goes, unless the change comes from step 3's own results. */
function setChanges({gear, talents}, {keepGear = false} = {}) {
  if (gear !== undefined) state.changes.gear = gear.every((spec, slot) => sameSpec(spec, state.character.gear[slot])) ? null : gear;
  if (talents !== undefined) state.changes.talents = sameTalents(talents, state.character.talents) ? null : talents;
  remember("changes", state.changes);
  $("#results").hidden = true;
  if (!keepGear) $("#gear-results").hidden = true;
  renderCharacter();
}

/** The character, its spec and the rotation variant its talents pick, as the requests take them. */
function target(character) {
  const spec = S.specOf(character, state.data);
  return {character, spec, variant: spec.variant ? state.variants[character.classKey]?.[spec.variant] ?? null : null};
}

function renderCharacter() {
  const {character} = state;
  const now = current();
  const spec = state.spec = S.specOf(now, state.data);
  const cls = S.CLASSES[character.classKey];
  $("#character").hidden = false;
  $("#character-title").textContent = `${character.name ? character.name + " · " : ""}${cls.name} · ${spec.name}`;
  const professions = character.professions.map(entry => S.professionName(entry.profession));
  const talents = state.changes.talents ? `talentos ${now.points.join("/")} en prueba (los tuyos: ${character.points.join("/")})` : `talentos ${character.points.join("/")}`;
  $("#character-sub").textContent = [S.raceName(character.race), talents, professions.length ? professions.join(" y ") : "sin profesiones"].join(" · ");
  $("#character-rotation").textContent = !spec.base ? "" : spec.variantName
    ? `Se simula con la rotación «${spec.variantName}» de WoWSims.` : `Se simula con la rotación de WoWSims para ${spec.name}.`;
  $("#character-warnings").replaceChildren(...character.warnings.map(text => el("li", {text})));
  const unsupported = $("#character-unsupported");
  unsupported.hidden = Boolean(spec.base);
  unsupported.textContent = spec.base ? "" : `Los ${ROLE_PLURAL[spec.role] ?? spec.role} aún no se pueden simular aquí: de momento solo las ramas de daño y los tanques. Si tienes una segunda especialización de daño, actívala en el juego y vuelve a copiar el texto.`;
  $("#gear").replaceChildren(...now.gear.map((worn, slot) => gearRow(worn, slot, Boolean(spec.base))));
  $("#gear-hint").hidden = !spec.base;
  const pieces = now.gear.filter((worn, slot) => !sameSpec(worn, character.gear[slot])).length;
  const tried = [pieces ? (pieces === 1 ? "una pieza" : `${pieces} piezas`) : "", state.changes.talents ? "otros talentos" : ""].filter(Boolean);
  $("#changes").hidden = !tried.length;
  $("#changes-text").textContent = tried.length ? `Estás probando ${tried.join(" y ")}. Los pasos 2, 3 y 4 calculan con esto, y el paso 2 ` +
    "te dice además la diferencia con lo que llevas de verdad." : "";
  for (const id of ["#step2", "#step3", "#step4"]) $(id).hidden = !spec.base;
  const tank = spec.role === "tanque";
  $("#step2-text").textContent = tank ? "¿Cuánta amenaza haces y cuánto aguantas?" : "¿Cuánto daño haces?";
  $("#run").textContent = tank ? "Calcular mi amenaza y mi aguante" : "Calcular mi daño";
  $("#gear-lead-goal").textContent = tank ? "mejoran el aguante o la amenaza, lo que elijas" : "suben el daño";
  $("#game-lead-goal").textContent = tank ? "mejora el aguante o la amenaza, lo que elijas, sin perder mucho de lo otro" : "sube el daño";
  $("#gear-goal-label").hidden = !tank;
  $("#talents-lead-goal").textContent = tank ? "mejore el aguante o la amenaza, lo que elijas, sin perder mucho de lo otro" : "suba el daño";
  $("#talents-goal-label").hidden = !tank;
  if (state.picking !== null) renderPicker();
  setBusy(state.busy);
}

function gearRow(worn, slot, changeable) {
  const before = state.character.gear[slot];
  const changed = !sameSpec(worn, before);
  const change = el("button", {class: "button subtle small needs-idle", type: "button", text: "Cambiar", "aria-label": `Cambiar ${S.SLOT_NAMES[slot]}`});
  change.addEventListener("click", () => openPicker(slot));
  return el("li", changed ? {class: "changed"} : {},
    el("span", {class: "gear-slot", text: S.SLOT_NAMES[slot]}),
    el("span", {class: "gear-what"}, itemNode(worn), worn?.enchant ? el("span", {class: "gear-enchant", text: enchantName(worn)}) : null,
      changed ? el("span", {class: "gear-before"}, el("span", {text: "Antes: "}), itemNode(before, "swap-item")) : null),
    changeable ? change : null);
}

// «Cambiar»: the pieces the character may put in a slot, best first, and a search over all of them.
function openPicker(slot) {
  state.picking = slot;
  $("#picker").hidden = false;
  $("#picker-search").value = "";
  renderPicker();
  $("#picker").scrollIntoView({block: "nearest", behavior: "smooth"});
  $("#picker-search").focus({preventScroll: true});
}
function closePicker() {
  const slot = state.picking;
  state.picking = null;
  $("#picker").hidden = true;
  if (slot !== null) document.querySelectorAll("#gear li .button")[slot]?.focus({preventScroll: true});
}
function renderPicker() {
  const slot = state.picking;
  const now = current();
  const worn = now.gear[slot];
  $("#picker-title").textContent = `Cambiar: ${S.SLOT_NAMES[slot]}`;
  const candidates = S.slotCandidates(now, slot, state.spec, state.data);
  const query = $("#picker-search").value.trim();
  const found = S.searchItems(candidates, query, state.names.objetos);
  const shown = found.slice(0, PICKER_SHOWN);
  let note;
  if (!candidates.length) {
    // handType 4 is the engine's HandTypeTwoHand.
    note = slot === 15 && state.data.items.get(now.gear[14]?.id)?.handType === 4
      ? "Llevas un arma de dos manos: para ponerte algo en la mano secundaria, cambia antes la mano principal." : "No hay nada que puedas llevar aquí.";
  } else if (query) {
    note = !found.length ? "No hay nada con ese nombre que puedas llevar aquí. Prueba con menos letras, en español o en inglés, o pega el enlace de la pieza en Wowhead."
      : `${found.length === 1 ? "Una pieza" : `${decimal0.format(found.length)} piezas`}${found.length > shown.length ? `; estas son las ${shown.length} primeras` : ""}.`;
  } else {
    note = `Estas son las ${shown.length} que más pueden servirte de las ${decimal0.format(candidates.length)} que puedes llevar aquí, a ojo por sus ` +
      "estadísticas: cuánto te dan de verdad lo dice el simulador. Busca por nombre para ver cualquier otra.";
  }
  $("#picker-note").textContent = note;
  $("#picker-list").replaceChildren(...shown.map(item => pickerRow(item, slot, worn)));
  $("#picker-restore").hidden = sameSpec(worn, state.character.gear[slot]);
  $("#picker-empty").hidden = !worn;
  setBusy(state.busy);
}
function pickerRow(item, slot, worn) {
  const dps = item.scalingOptions?.["0"]?.unroundedDps;
  const details = [`nivel ${S.itemLevel(item)}`, dps ? `${decimal1.format(dps)} DPS de arma` : "", S.statLine(item),
    item.itemEffects?.length ? "con efecto" : "", (item.sources ?? []).map(kind => SOURCE_NAMES[kind]).filter(Boolean).join(", ")].filter(Boolean).join(" · ");
  const wearing = worn?.id === item.id;
  const choose = el("button", {class: wearing ? "pick" : "pick needs-idle", type: "button"},
    el("span", {class: `item q${item.quality ?? 1}`, text: itemName(item)}), wearing ? el("span", {class: "muted", text: " (la llevas)"}) : null,
    el("span", {class: "pick-details muted", text: details}));
  choose.disabled = wearing;
  choose.addEventListener("click", () => {
    setChanges({gear: S.gearWith(current().gear, slot, item, state.data)});
    closePicker();
  });
  return el("li", {}, choose, el("a", {class: "pick-link", href: ITEM_URL + item.id, target: "_blank", rel: "noopener noreferrer", text: "Wowhead",
    "aria-label": `${itemName(item)} en Wowhead`}));
}
/** Puts back what the character wears in the slot; the two hands go back together, so a two-hander never meets an off hand. */
function restoreSlot() {
  const slot = state.picking;
  const gear = [...current().gear];
  for (const index of slot === 14 || slot === 15 ? [14, 15] : [slot]) gear[index] = state.character.gear[index];
  setChanges({gear});
  closePicker();
}

async function readCharacter(text, {quiet = false} = {}) {
  const feedback = $("#read-feedback");
  try {
    await state.loading;
    if (!state.data) return; // the load error stays on screen
    feedback.textContent = "";
    const character = S.parseExport(text, state.data);
    // The changes tried belong to the character they were tried on.
    const same = text === recall("export");
    state.character = character;
    state.changes = same ? {gear: null, talents: null, ...recall("changes")} : {gear: null, talents: null};
    remember("export", text);
    remember("changes", state.changes);
    state.picking = null;
    $("#picker").hidden = true;
    for (const id of ["#results", "#gear-results", "#talents-results"]) $(id).hidden = true;
    renderCharacter();
    // Start the engine now, so it is ready by the time the first sim is asked for.
    if (state.spec.base) state.engine.start().catch(() => {});
  } catch (error) {
    if (!quiet) feedback.textContent = error.message;
  }
}

/** A character equal to the warrior base's defaults, written as the exporter writes it. */
async function useExample() {
  try {
    const base = await getBase("warrior_dps");
    const player = base.raid.parties[0].players[0];
    const text = JSON.stringify({class: "warrior", race: player.race.replace(/^Race/, ""), level: S.MAX_LEVEL, talents: player.talentsString,
      spec: "fury", flavor: "forever", name: "Ejemplo",
      professions: [player.profession1, player.profession2].filter(name => name && name !== "ProfessionUnknown").map(name => ({name, level: 300})),
      gear: {items: player.equipment.items.map(item => item.id ? item : null)}});
    $("#export-text").value = text;
    await readCharacter(text);
  } catch (error) {
    $("#read-feedback").textContent = error.message;
  }
}

function renderSituations() {
  const saved = recall("situations");
  $("#situations").replaceChildren(...S.SITUATIONS.map(situation => {
    const input = el("input", {type: "checkbox", value: situation.id});
    input.checked = saved ? saved.includes(situation.id) : true;
    return el("label", {class: "situation"}, input, el("span", {}, el("strong", {text: situation.name}), el("span", {text: situation.detail})));
  }));
  for (const id of ["#gear-situation", "#talents-situation"]) {
    $(id).replaceChildren(...S.SITUATIONS.map(situation => el("option", {value: situation.id, text: situation.name})));
  }
}

function requestFor(base, situation, {who, gear = who.character.gear, iterations, seed = SEED}) {
  const options = {buffs: $("#opt-buffs").checked, consumables: $("#opt-consumables").checked};
  return S.buildRequest({base, baseName: who.spec.base, variant: who.variant, character: who.character, situation, data: state.data, gear,
    options, iterations, seed});
}

async function digest(text) {
  const bytes = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text)));
  return Array.from(bytes, byte => byte.toString(16).padStart(2, "0")).join("");
}

/** One simulation, shared out among the workers in chunks. onChunk gets the fights of each chunk as it finishes. The
 * same request gives the same fights, so one asked for again (the character as read in step 2, a build the talent
 * search meets twice) comes from the results kept. */
async function simulate(request, onChunk) {
  const key = await digest(JSON.stringify(request));
  if (!state.results.has(key)) {
    const running = Promise.all(S.splitRuns(request.simOptions).map(async simOptions => {
      const result = S.readResult(await state.engine.run({...request, simOptions}));
      onChunk?.(simOptions.iterations);
      return result;
    })).then(S.combineResults);
    state.results.set(key, running);
    running.then(result => { if (result.error) state.results.delete(key); }, () => state.results.delete(key));
    return running;
  }
  const result = await state.results.get(key);
  onChunk?.(request.simOptions.iterations);
  return result;
}

async function runDps() {
  const feedback = $("#run-feedback");
  feedback.textContent = "";
  const chosen = [...document.querySelectorAll("#situations input:checked")].map(input => S.SITUATIONS.find(s => s.id === input.value));
  if (!chosen.length) { feedback.textContent = "Marca al menos una situación."; return; }
  remember("situations", chosen.map(situation => situation.id));
  const iterations = Number($("#precision").value) || 3000;
  // With changes, each situation is simmed twice, with the same fights: as tried and as read.
  const now = target(current());
  const before = hasChanges() ? target(state.character) : null;
  const sims = before ? 2 : 1;
  setBusy(true);
  const started = performance.now();
  try {
    progress("run", 0, chosen.length, "Preparando…");
    await state.engine.start(text => progress("run", 0, chosen.length, text));
    const base = await getBase(now.spec.base);
    state.healing = base.raid.parties[0].players[0].healingModel?.hps ?? 0;
    const rows = [];
    // The bar follows the fights done; the text, the situations finished.
    let done = 0, fought = 0;
    const step = () => progress("run", fought, chosen.length * iterations * sims, `Simulando ${done} de ${chosen.length} situaciones…`);
    step();
    const count = fights => { fought += fights; step(); };
    await Promise.all(chosen.map(async (situation, index) => {
      const [result, original] = await Promise.all([simulate(requestFor(base, situation, {who: now, iterations}), count),
        before ? simulate(requestFor(base, situation, {who: before, iterations}), count) : null]);
      rows[index] = {situation, ...result, before: original};
      done++;
      step();
      renderResults(rows.filter(Boolean), iterations);
    }));
    progress("run", 1, 1, `Hecho en ${decimal0.format((performance.now() - started) / 1000)} s.`);
  } catch (error) {
    feedback.textContent = `El simulador ha fallado: ${error.message}`;
  } finally {
    setBusy(false);
  }
}

/** How a number moved from before the changes: up, down or the same within noise, coloured by whether that is better
 * (better 1: more is better; -1: less is better). */
function delta(now, before, {better = 1, digits = 0, noise = 0, unit = ""}) {
  const change = now - before;
  const tone = Math.abs(change) <= noise ? "flat" : better * change > 0 ? "up" : "down";
  const text = tone === "flat" ? "igual" : `${(digits ? signed1 : signed0).format(change)}${unit}${before ? ` (${percent1.format(change / before)})` : ""}`;
  return el("span", {class: `delta ${tone}`, text});
}

function renderResults(rows, iterations) {
  const tank = state.spec.role === "tanque";
  const compare = rows.some(row => row.before);
  $("#results").hidden = false;
  const situationCell = row => el("th", {scope: "row"}, el("span", {class: "situation-name", text: row.situation.name}), el("br"),
    el("span", {class: "muted small-print", text: row.situation.detail}));
  const column = (text, className = "num") => el("th", {scope: "col", class: className, text});
  const buffs = $("#opt-buffs").checked ? "con los buffs de una banda" : "sin buffs de banda";
  const consumables = $("#opt-consumables").checked ? "con consumibles" : "sin consumibles";
  const average = `Media de ${decimal0.format(iterations)} combates por situación, ${buffs} y ${consumables}.`;
  const comparing = compare ? " Lo que llevas de verdad y lo que estás probando se simulan con los mismos combates: «igual» es una " +
    "diferencia dentro del margen, que puede ser azar." : "";
  $(".results-table").classList.toggle("tank", tank);
  $(".results-table").classList.toggle("compare", compare);
  if (tank) {
    // Threat with its margin, damage taken, TMI and, for a rage user, rage: what keeps a tank's enemies on it and alive.
    // With changes, each number has under it how it moved from what the character wears.
    const rage = rows.some(row => row.rage > 0);
    $("#results-head").replaceChildren(el("tr", {}, column("Situación", ""), column("Amenaza por segundo"), column("Daño que recibes por segundo"),
      column("Peligro (TMI)"), rage ? column("Ira por segundo") : null));
    const cell = (label, text, moved) => el("td", {class: "num", "data-label": label}, el("span", {}, text, moved));
    const moved = (row, metric, better, digits) => {
      if (!row.before?.metrics?.[metric] || !row.metrics[metric]) return null;
      const noise = Math.max(digits ? 0.1 : 1, S.goalValue(row, metric)?.margin ?? 0);
      return el("span", {class: "before-line"}, el("span", {class: "muted", text: `antes ${(digits ? decimal1 : decimal0).format(row.before.metrics[metric].avg)} · `}),
        delta(row.metrics[metric].avg, row.before.metrics[metric].avg, {better, digits, noise}));
    };
    $("#results-body").replaceChildren(...rows.map(row => {
      if (row.error) return el("tr", {}, situationCell(row), el("td", {class: "feedback", colspan: rage ? "4" : "3", text: row.error}));
      const threat = S.goalValue(row, "tps");
      // data-label names each number where a phone shows them one under another (simulador.css).
      return el("tr", {}, situationCell(row),
        cell("Amenaza por segundo", el("span", {}, el("strong", {text: decimal0.format(threat?.value ?? 0)}),
          el("span", {class: "muted", text: ` ± ${decimal0.format(Math.max(1, threat?.margin ?? 0))}`})), moved(row, "tps", 1, 0)),
        cell("Daño que recibes por segundo", decimal0.format(row.metrics.dtps?.avg ?? 0), moved(row, "dtps", -1, 0)),
        cell("Peligro (TMI)", decimal1.format(row.metrics.tmi?.avg ?? 0), moved(row, "tmi", -1, 1)),
        rage ? cell("Ira por segundo", decimal1.format(row.rage), row.before ? el("span", {class: "before-line"},
          el("span", {class: "muted", text: `antes ${decimal1.format(row.before.rage)} · `}), delta(row.rage, row.before.rage, {digits: 1, noise: 0.1}))
          : null) : null);
    }));
    $("#results-note").textContent = `${average} La amenaza es lo que hace que los enemigos sigan a por ti. El daño que recibes es lo que te ` +
      "entra después de esquivar, parar, bloquear y la armadura. El peligro (TMI) mide tus peores momentos, el daño que te entra en " +
      "unos pocos segundos comparado con tu vida: cuanto más bajo, mejor." +
      (state.healing ? ` Se supone que te curan unos ${decimal0.format(state.healing)} puntos de vida por segundo, como en WoWSims.` : "") +
      (rage ? " La ira por segundo es la que generas, sin la que se pierde por tener ya el máximo." : "") + comparing;
    return;
  }
  if (compare) {
    $("#results-head").replaceChildren(el("tr", {}, column("Situación", ""), column("Con lo que llevas"), column("Con los cambios"), column("Diferencia")));
    $("#results-body").replaceChildren(...rows.map(row => {
      if (row.error || row.before?.error) return el("tr", {}, situationCell(row), el("td", {class: "feedback", colspan: "3", text: row.error ?? row.before.error}));
      return el("tr", {}, situationCell(row),
        el("td", {class: "num", "data-label": "Con lo que llevas", text: decimal0.format(row.before.dps)}),
        el("td", {class: "num", "data-label": "Con los cambios"}, el("strong", {text: decimal0.format(row.dps)}),
          el("span", {class: "muted", text: ` ± ${decimal0.format(Math.max(1, row.margin))}`})),
        el("td", {class: "num", "data-label": "Diferencia"}, delta(row.dps, row.before.dps, {noise: Math.max(1, row.margin), unit: " DPS"})));
    }));
    $("#results-note").textContent = `${average} El margen es el error de la media (95 %).${comparing}`;
    return;
  }
  const best = Math.max(...rows.map(row => row.dps || 0), 1);
  $("#results-head").replaceChildren(el("tr", {}, column("Situación", ""), column("Daño por segundo"), column("Margen"),
    el("th", {scope: "col", class: "bar-col"}, el("span", {class: "sr-only", text: "Comparación"}))));
  $("#results-body").replaceChildren(...rows.map(row => el("tr", {}, situationCell(row),
    row.error ? el("td", {class: "num", text: "—"}) : el("td", {class: "num"}, el("strong", {text: decimal0.format(row.dps)})),
    el("td", {class: "num muted", text: row.error ? "" : `± ${decimal0.format(Math.max(1, row.margin))}`}),
    el("td", {class: "bar-col"}, row.error ? el("span", {class: "feedback", text: row.error})
      : el("div", {class: "bar", style: `width:${(100 * row.dps / best).toFixed(1)}%`})))));
  $("#results-note").textContent = `${average} ` +
    "El margen es el error de la media (95 %): dos números que se tocan con su margen son, en la práctica, iguales.";
}

// Step 3 looks in the bags or in the whole game.
const gearWhere = () => document.querySelector("input[name=gear-where]:checked")?.value ?? "bolsas";
function renderGearWhere() {
  const game = gearWhere() === "juego";
  $("#gear-bags").hidden = game;
  $("#gear-game").hidden = !game;
  $("#gear-run").textContent = game ? "Buscar la mejor combinación" : "Probar lo de mis bolsas";
}

async function runGear() {
  if (gearWhere() === "juego") return runGameGear();
  const feedback = $("#gear-feedback");
  feedback.textContent = "";
  const character = current(), spec = state.spec;
  let bags;
  try { bags = S.parseBags($("#bags-text").value); } catch (error) { feedback.textContent = error.message; return; }
  remember("bags", $("#bags-text").value);
  const swaps = S.gearSwaps(character, bags, spec.specId, state.data);
  const box = $("#gear-results");
  if (!swaps.length) {
    box.hidden = false;
    box.replaceChildren(el("p", {class: "gear-summary none", text: "En tus bolsas no hay nada que puedas ponerte en lugar de lo que llevas."}));
    return;
  }
  const situation = S.SITUATIONS.find(s => s.id === $("#gear-situation").value) ?? S.SITUATIONS[0];
  // What to improve: damage, or for a tank its aguante (TMI, lower is better) or threat. A swap's gain is always "more is better".
  const goal = spec.role === "tanque" ? $("#gear-goal").value : "dps";
  const better = S.GOALS[goal].better;
  const score = result => S.goalValue(result, goal) ?? {value: 0, margin: 0};
  const who = target(character);
  setBusy(true);
  const started = performance.now();
  try {
    // Simulations planned and finished (the text), and their fights (the bar): both are known for sure after the first pass.
    let total = 1 + swaps.length + 1 + Math.min(GEAR_CONFIRM_TOP, swaps.length) + 1;
    let fights = (1 + swaps.length) * GEAR_ITERATIONS + (Math.min(GEAR_CONFIRM_TOP, swaps.length) + 2) * GEAR_CONFIRM_ITERATIONS;
    let done = 0, fought = 0;
    const step = text => progress("gear", fought, fights, text);
    step("Preparando…");
    await state.engine.start(step);
    const base = await getBase(spec.base);
    const sim = async (gear, iterations, label, seed = SEED) => {
      const result = await simulate(requestFor(base, situation, {who, gear, iterations, seed}), chunk => {
        fought += chunk;
        step(`${label}: ${done} de ${total}…`);
      });
      done++;
      step(`${label}: ${done} de ${total}…`);
      if (result.error) throw new Error(result.error);
      return result;
    };
    // First pass: everything at a low count, all with the same seed, so the differences are mostly the gear's.
    step(`Probando objetos: 0 de ${total}…`);
    const [first, ...tried] = await Promise.all([sim(character.gear, GEAR_ITERATIONS, "Probando objetos"),
      ...swaps.map(swap => sim(swap.gear, GEAR_ITERATIONS, "Probando objetos"))]);
    const ranked = swaps.map((swap, index) => ({...swap, value: score(tried[index]).value, gain: better * (score(tried[index]).value - score(first).value)}))
      .sort((a, b) => b.gain - a.gain);
    // Second pass: those that may gain, again with more fights. When none may, the first pass is the answer.
    const top = ranked.filter(swap => swap.gain > -score(first).margin).slice(0, GEAR_CONFIRM_TOP);
    let baseline = first;
    if (top.length) {
      total = done + 1 + top.length + 1;
      fights = fought + (top.length + 2) * GEAR_CONFIRM_ITERATIONS;
      step(`Confirmando los ${top.length + 1} mejores con más combates: ${done} de ${total}…`);
      const [again, ...confirmed] = await Promise.all([sim(character.gear, GEAR_CONFIRM_ITERATIONS, "Confirmando los mejores", CONFIRM_SEED),
        ...top.map(swap => sim(swap.gear, GEAR_CONFIRM_ITERATIONS, "Confirmando los mejores", CONFIRM_SEED))]);
      baseline = again;
      top.forEach((swap, index) => {
        swap.value = score(confirmed[index]).value;
        swap.gain = better * (swap.value - score(baseline).value);
        swap.confirmed = true;
      });
      ranked.sort((a, b) => b.gain - a.gain);
    }
    const best = S.bestGear(character, ranked.filter(swap => swap.confirmed && swap.gain > score(baseline).margin));
    let together = null;
    if (best.chosen.length > 1) {
      step("Probando la mejor combinación…");
      together = await sim(best.gear, GEAR_CONFIRM_ITERATIONS, "Probando la mejor combinación", CONFIRM_SEED);
    }
    renderGear({situation, goal, baseline: score(baseline), ranked, best, together: together && score(together)});
    progress("gear", 1, 1, `Hecho en ${decimal0.format((performance.now() - started) / 1000)} s.`);
  } catch (error) {
    feedback.textContent = `El simulador ha fallado: ${error.message}`;
  } finally {
    setBusy(false);
  }
}

/** A tried swap; within noise (± the baseline's margin) it reads as a tie. It shows how the goal's number moves: TMI goes
 * down when the swap is better. */
function swapNode(swap, goal, baseValue, noise, {withSource = false} = {}) {
  const gain = swap.gain;
  const change = S.GOALS[goal].better * gain;
  const words = GOAL_WORDS[goal];
  const tone = Math.abs(gain) <= noise ? "flat" : gain > 0 ? "up" : "down";
  const amount = `${(words.digits ? signed1 : signed0).format(change)} ${words.unit}${baseValue ? ` (${percent1.format(change / baseValue)})` : ""}`;
  const source = withSource && sourceText(swap.spec);
  const what = el("div", {class: "swap-what"},
    itemNode(swap.spec, "swap-item"), el("span", {text: ` en ${S.SLOT_NAMES[swap.slot]}`}), source ? el("span", {class: "muted", text: ` · ${source}`}) : null, el("br"),
    el("span", {class: "muted"}, swap.replaces ? el("span", {text: "en vez de "}) : el("span", {text: "en el hueco vacío"}),
      swap.replaces ? itemNode(swap.replaces, "swap-item") : null,
      swap.lostEnchant ? el("span", {text: " (pierdes su encantamiento)"}) : null,
      swap.confirmed ? null : el("span", {text: " · prueba rápida"})));
  return el("li", {class: "swap"}, what, el("span", {class: `swap-gain ${tone}`, text: tone === "flat" ? "Igual (dentro del margen)" : amount}));
}

/** baseline and together are the goal's {value, margin} (S.goalValue) with what is worn and with the best swaps. */
function renderGear({situation, goal, baseline, ranked, best, together}) {
  const box = $("#gear-results");
  box.hidden = false;
  const words = GOAL_WORDS[goal];
  const format = words.digits ? decimal1 : decimal0;
  const noise = words.digits ? Math.max(0.1, Math.round(baseline.margin * 10) / 10) : Math.max(1, Math.round(baseline.margin));
  const parts = [];
  if (best.chosen.length) {
    const final = together ? together.value : baseline.value + S.GOALS[goal].better * best.chosen[0].gain;
    const change = baseline.value ? ` (${percent1.format((final - baseline.value) / baseline.value)})` : "";
    parts.push(el("div", {class: "gear-summary"},
      el("p", {text: `Para «${situation.name}» ${words.summary(format.format(baseline.value), format.format(final))}${change} con esto:`}),
      el("ul", {class: "swap-list"}, ...best.chosen.map(swap => swapNode(swap, goal, baseline.value, noise)))));
  } else {
    parts.push(el("p", {class: "gear-summary none", text: `Para «${situation.name}» nada de lo que llevas en las bolsas ${words.none}: lo que llevas puesto es lo mejor.`}));
  }
  parts.push(el("details", {class: "more"}, el("summary", {text: `Todo lo que se ha probado (${ranked.length})`}),
    el("ul", {class: "swap-list"}, ...ranked.map(swap => swapNode(swap, goal, baseline.value, swap.confirmed ? noise : noise * 2)))));
  parts.push(el("p", {class: "small-print muted", text: `Diferencias de menos de ±${format.format(noise)} ${words.unit} pueden ser azar. ` +
    (goal === "tmi" ? "El peligro (TMI) mide el daño que te entra en unos pocos segundos comparado con tu vida: cuanto más bajo, mejor. " : "") +
    "Los objetos de las bolsas se prueban con su encantamiento, si lo tienen: uno sin encantar puede ganar más cuando lo encantes."}));
  box.replaceChildren(...parts);
}

/** «¿Qué me pongo?» in the whole game (S.searchGear): the pieces that may suit each slot, one by one and then together. */
async function runGameGear() {
  const feedback = $("#gear-feedback");
  feedback.textContent = "";
  const character = current(), spec = state.spec;
  const groups = new Set([...document.querySelectorAll("#gear-game input[name=source]:checked")].map(input => input.value));
  if (!groups.size) { feedback.textContent = "Marca al menos un sitio de donde sacar las piezas."; return; }
  remember("sources", [...groups]);
  const situation = S.SITUATIONS.find(s => s.id === $("#gear-situation").value) ?? S.SITUATIONS[0];
  const goal = spec.role === "tanque" ? $("#gear-goal").value : "dps";
  const guard = TANK_GUARD[goal];
  setBusy(true);
  const started = performance.now();
  try {
    // The bar: what is worn, then each round, each its share, filled as its simulations finish. The search may stop
    // before its last round: then the bar jumps to the end.
    let text = "Preparando…", stage = 0, stageDone = 0, stageTotal = 1;
    const step = () => progress("gear", stage + Math.min(1, stageDone / stageTotal), GAME_ROUNDS + 1, text);
    step();
    await state.engine.start(status => { text = status; step(); });
    const base = await getBase(spec.base);
    const evaluate = async (gear, iterations, seed) => {
      // Each gear with the rotation it picks: a fury warrior given a two-hander, the two-hander's.
      const result = await simulate(requestFor(base, situation, {who: target({...character, gear}), iterations, seed}));
      stageDone++;
      step();
      if (result.error) throw new Error(result.error);
      const value = S.goalValue(result, goal) ?? {value: 0, margin: 0};
      return guard ? {...value, guard: guard.sign * (S.goalValue(result, guard.metric)?.value ?? 0)} : value;
    };
    const search = await S.searchGear({character, data: state.data, evaluate, better: S.GOALS[goal].better, screen: GAME_SCREEN[goal],
      confirm: GAME_CONFIRM[goal], screenSeed: SEED, confirmSeed: CONFIRM_SEED, rounds: GAME_ROUNDS, guardSlack: guard?.slack ?? null,
      candidates: S.gameCandidates(character, spec, state.data, {perSlot: GAME_PER_SLOT,
        allowed: item => S.sourceGroups(item).some(group => groups.has(group))}),
      onPhase: ({phase, round, count}) => {
        if (phase === "worn") {
          [stage, stageDone, stageTotal] = [0, 0, count];
          text = "Simulando lo que llevas…";
        } else if (phase === "screen") {
          [stage, stageDone, stageTotal] = [round, 0, count + 2];
          text = `Ronda ${round} (de ${GAME_ROUNDS} como mucho): probando ${count - 1} piezas, una a una…`;
        } else {
          stageTotal = stageDone + count;
          text = `Ronda ${round}: confirmando ${count === 1 ? "la mejor" : "la mejor combinación"} con más combates…`;
        }
        step();
      }});
    renderGameGear({situation, goal, character, search});
    progress("gear", 1, 1, `Hecho en ${decimal0.format((performance.now() - started) / 1000)} s.`);
  } catch (error) {
    feedback.textContent = `El simulador ha fallado: ${error.message}`;
  } finally {
    setBusy(false);
  }
}

const sourceText = spec => (state.data.items.get(spec?.id)?.sources ?? []).map(kind => SOURCE_NAMES[kind]).filter(Boolean).join(", ");

function renderGameGear({situation, goal, character, search}) {
  const box = $("#gear-results");
  box.hidden = false;
  const words = GOAL_WORDS[goal], better = S.GOALS[goal].better;
  const format = words.digits ? decimal1 : decimal0;
  const noise = words.digits ? Math.max(0.1, Math.round(search.worn.margin * 10) / 10) : Math.max(1, Math.round(search.worn.margin));
  const changed = search.gear.map((spec, slot) => ({slot, spec, replaces: character.gear[slot]})).filter(({slot, spec}) => !sameSpec(spec, character.gear[slot]));
  const gained = better * (search.value - search.worn.value);
  const guard = TANK_GUARD[goal];
  const parts = [];
  if (changed.length && gained > noise) {
    const change = search.worn.value ? ` (${percent1.format((search.value - search.worn.value) / search.worn.value)})` : "";
    const apply = el("button", {class: "button secondary small needs-idle", type: "button", text: "Probar esta combinación en los pasos 2 y 4"});
    apply.addEventListener("click", () => {
      setChanges({gear: search.gear}, {keepGear: true});
      apply.disabled = true;
      apply.classList.remove("needs-idle");
      apply.textContent = "Puesta: pulsa calcular en el paso 2";
      $("#step2").scrollIntoView({behavior: "smooth", block: "start"});
    });
    const guardFormat = guard && (GUARD_WORDS[goal].digits ? decimal1 : decimal0);
    parts.push(el("div", {class: "gear-summary"},
      el("p", {text: `Para «${situation.name}» ${words.summary(format.format(search.worn.value), format.format(search.value))}${change} con esto:`}),
      el("ul", {class: "swap-list"}, ...changed.map(({slot, spec, replaces}) => el("li", {class: "swap"}, el("div", {class: "swap-what"},
        itemNode(spec, "swap-item"), el("span", {text: ` en ${S.SLOT_NAMES[slot]}`}),
        sourceText(spec) ? el("span", {class: "muted", text: ` · ${sourceText(spec)}`}) : null, el("br"),
        el("span", {class: "muted"}, replaces ? el("span", {text: "en vez de "}) : el("span", {text: "en el hueco vacío"}),
          replaces ? itemNode(replaces, "swap-item") : null))))),
      guard ? el("p", {class: "small-print", text: GUARD_WORDS[goal].line(guardFormat.format(guard.sign * search.worn.guard), guardFormat.format(guard.sign * search.guard))}) : null,
      el("div", {class: "row"}, apply)));
  } else {
    parts.push(el("p", {class: "gear-summary none", text: `Para «${situation.name}» ninguna pieza de las que ha probado ${words.none}` +
      `${guard ? (goal === "tmi" ? " sin perder amenaza" : " sin subir tu peligro") : ""}: lo que llevas es lo mejor que ha encontrado.`}));
  }
  // The options of each slot: what each piece does on its own against what is worn, the best three that gain beyond the
  // noise of a quick test (twice the confirmed one's, as «¿Qué me pongo?» reads them).
  const bySlot = new Map();
  for (const swap of search.options) {
    if (!(swap.gain > 2 * noise)) continue;
    if (!bySlot.has(swap.slot)) bySlot.set(swap.slot, []);
    if (bySlot.get(swap.slot).length < 3) bySlot.get(swap.slot).push(swap);
  }
  const slots = [...bySlot.keys()].sort((a, b) => a - b);
  if (slots.length) {
    parts.push(el("details", {class: "more"}, el("summary", {text: `Las mejores opciones de cada hueco (${slots.length === 1 ? "un hueco" : `${slots.length} huecos`})`}),
      el("p", {class: "small-print muted", text: "Cada pieza sola, en lugar de lo que llevas, en una prueba rápida: juntas pueden sumar menos, por ejemplo si las dos dan índice de golpe y te pasas del tope."}),
      el("ul", {class: "swap-list"}, ...slots.flatMap(slot => bySlot.get(slot).map(swap => swapNode(swap, goal, search.worn.value, noise * 2, {withSource: true}))))));
  }
  parts.push(el("p", {class: "small-print muted", text: `Cada número sale de simular tu personaje con la pieza puesta, con el encantamiento de la tuya si le vale: ` +
    "si al cambiar pierdes índice de golpe o un bonus de conjunto, se nota. Se prueban en cada hueco las piezas que más pueden servirte, " +
    `a ojo por sus estadísticas: si buscas una en concreto, pruébala con «Cambiar». Diferencias de menos de ±${format.format(noise)} ${words.unit} pueden ser azar.`}));
  box.replaceChildren(...parts);
}

async function runTalents() {
  const feedback = $("#talents-feedback");
  feedback.textContent = "";
  const character = current(), spec = state.spec;
  const trees = state.talents.trees[character.classKey];
  const situation = S.SITUATIONS.find(s => s.id === $("#talents-situation").value) ?? S.SITUATIONS[0];
  const goal = spec.role === "tanque" ? $("#talents-goal").value : "dps";
  setBusy(true);
  const started = performance.now();
  try {
    // The bar: the builds to start from, then each round, each its share, filled as its simulations finish. The search
    // may stop before its last round: then the bar jumps to the end.
    let text = "Preparando…", stage = 0, stageDone = 0, stageTotal = 1;
    const step = () => progress("talents", stage + Math.min(1, stageDone / stageTotal), TALENT_ROUNDS + 1, text);
    step();
    await state.engine.start(status => { text = status; step(); });
    const base = await getBase(spec.base);
    // Where to start from: the talents being simmed, WoWSims' default for the spec and its page's other builds.
    const own = S.talentString(S.talentPoints(trees, character.talents));
    const builds = [{name: "tus talentos", talents: own}, {name: "la configuración por defecto de WoWSims", talents: base.raid.parties[0].players[0].talentsString},
      ...(state.talents.builds[spec.base] ?? []).map(build => ({name: `la configuración «${BUILD_NAMES[build.name] ?? build.name}» de WoWSims`, talents: build.talents}))]
      .map(build => ({...build, talents: S.talentString(S.talentPoints(trees, build.talents))}))
      .filter((build, index, all) => index === 0 || (all.findIndex(other => other.talents === build.talents) === index &&
        S.validTalents(trees, S.talentPoints(trees, build.talents))));
    // Each build sims with the rotation its talents pick (a fury warrior's arms build, with the arms rotation).
    const who = talents => target(talents === own ? character : S.withTalents(character, talents, state.data));
    const rotation = who(own).spec.variant;
    const guard = TANK_GUARD[goal];
    const evaluate = async (talents, iterations, seed) => {
      const result = await simulate(requestFor(base, situation, {who: who(talents), iterations, seed}));
      stageDone++;
      step();
      if (result.error) throw new Error(result.error);
      const value = S.goalValue(result, goal) ?? {value: 0, margin: 0};
      return guard ? {...value, guard: guard.sign * (S.goalValue(result, guard.metric)?.value ?? 0)} : value;
    };
    const search = await S.searchTalents({trees, builds, evaluate, better: S.GOALS[goal].better, screen: TALENT_SCREEN[goal],
      confirm: TALENT_CONFIRM[goal], screenSeed: SEED, confirmSeed: CONFIRM_SEED, rounds: TALENT_ROUNDS, top: TALENT_CONFIRM_TOP,
      guardSlack: guard?.slack ?? null,
      sameRotation: points => who(S.talentString(points)).spec.variant === rotation,
      onPhase: ({phase, round, count}) => {
        if (phase === "builds") {
          [stage, stageDone, stageTotal] = [0, 0, count];
          text = count === 1 ? "Probando tus talentos…" : `Probando tus talentos y ${count - 1} configuraciones de WoWSims…`;
        } else if (phase === "screen") {
          [stage, stageDone, stageTotal] = [round, 0, count + TALENT_CONFIRM_TOP];
          text = `Ronda ${round} (de ${TALENT_ROUNDS} como mucho): probando un punto más o menos en ${count - 1} talentos…`;
        } else {
          stageTotal = stageDone + count;
          text = `Ronda ${round}: confirmando ${count === 1 ? "el mejor cambio" : `los ${count} mejores cambios`} con más combates…`;
        }
        step();
      }});
    renderTalents({situation, goal, trees, own, search});
    progress("talents", 1, 1, `Hecho en ${decimal0.format((performance.now() - started) / 1000)} s.`);
  } catch (error) {
    feedback.textContent = `El simulador ha fallado: ${error.message}`;
  } finally {
    setBusy(false);
  }
}

const talentLink = talent => el("a", {class: "talent-name", href: SPELL_URL + talent.spellId, target: "_blank", rel: "noopener noreferrer", text: talentName(talent)});

/** The build found, tree by tree: every talent with points, and those that change with how many they had. */
function talentSheet(trees, before, after) {
  const cls = S.CLASSES[state.character.classKey];
  return el("div", {class: "talent-sheet"}, ...trees.map((tree, index) => {
    const spent = after[index].reduce((sum, value) => sum + value, 0), had = before[index].reduce((sum, value) => sum + value, 0);
    const rows = tree.map((talent, position) => ({talent, now: after[index][position], was: before[index][position]}))
      .filter(entry => entry.now || entry.was);
    return el("div", {class: "talent-tree"},
      el("h4", {}, el("span", {text: `${cls.trees[index]} · ${spent}`}), spent !== had ? el("span", {class: "muted", text: ` (antes ${had})`}) : null),
      rows.length ? el("ul", {}, ...rows.map(({talent, now, was}) => el("li", now === was ? {} : {class: now > was ? "more" : "less"},
        talentLink(talent), el("span", {class: "talent-rank", text: ` ${now}/${talent.maxPoints}`}),
        now === was ? null : el("span", {class: "talent-was", text: ` antes ${was}`})))) : el("p", {class: "muted small-print", text: "Sin puntos."}));
  }));
}

// What a tank's search kept (TANK_GUARD), as the results word it.
const GUARD_WORDS = {
  tmi: {line: (from, to) => `Tu amenaza por segundo pasa de ${from} a ${to}: la búsqueda no deja que baje más de un 3 %.`, digits: 0},
  tps: {line: (from, to) => `Tu peligro (TMI) pasa de ${from} a ${to}: la búsqueda no deja que suba más de un 5 %.`, digits: 1},
};
const capital = text => text.charAt(0).toUpperCase() + text.slice(1);

function renderTalents({situation, goal, trees, own, search}) {
  const box = $("#talents-results");
  box.hidden = false;
  const words = GOAL_WORDS[goal], better = S.GOALS[goal].better;
  const format = words.digits ? decimal1 : decimal0;
  const mine = search.known[0];
  const noise = Math.max(words.digits ? 0.1 : 1, mine.margin);
  const before = S.talentPoints(trees, own);
  const gained = better * (search.value - mine.value);
  const guard = TANK_GUARD[goal];
  const parts = [];
  if (search.talents !== own && gained > noise) {
    const change = mine.value ? ` (${percent1.format((search.value - mine.value) / mine.value)})` : "";
    const apply = el("button", {class: "button secondary small needs-idle", type: "button", text: "Probar estos talentos en los pasos 2 y 3"});
    apply.addEventListener("click", () => {
      setChanges({talents: search.talents});
      apply.disabled = true;
      apply.classList.remove("needs-idle");
      apply.textContent = "Puestos: pulsa calcular en el paso 2";
      $("#step2").scrollIntoView({behavior: "smooth", block: "start"});
    });
    const guardFormat = guard && (GUARD_WORDS[goal].digits ? decimal1 : decimal0);
    parts.push(el("div", {class: "gear-summary"},
      el("p", {text: `Para «${situation.name}» ${words.summary(format.format(mine.value), format.format(search.value))}${change} ` +
        `con estos talentos (${S.treePoints(search.talents).join("/")}${search.start === mine ? "" : `, partiendo de ${search.start.name}`}):`}),
      talentSheet(trees, before, search.points),
      guard ? el("p", {class: "small-print", text: GUARD_WORDS[goal].line(guardFormat.format(guard.sign * mine.guard), guardFormat.format(guard.sign * search.guard))}) : null,
      el("div", {class: "row"}, apply)));
  } else {
    parts.push(el("p", {class: "gear-summary none", text: `Para «${situation.name}» ningún cambio de talentos de los que ha probado ${words.none}` +
      `${guard ? (goal === "tmi" ? " sin perder amenaza" : " sin subir tu peligro") : ""}: tus talentos son los mejores que ha encontrado.`}));
  }
  const floor = guard ? mine.guard - Math.abs(mine.guard) * guard.slack : -Infinity;
  const tried = search.known.map(build => {
    const moved = better * (build.value - mine.value);
    const note = build === search.start && build !== mine ? " · de aquí parte la búsqueda"
      : build.guard < floor ? (goal === "tmi" ? " · pierde demasiada amenaza" : " · sube demasiado tu peligro") : "";
    return el("li", {class: "swap"}, el("div", {class: "swap-what"}, el("span", {text: capital(build.name)}),
      el("span", {class: "muted", text: ` (${S.treePoints(build.talents).join("/")})${note}`})),
      el("span", {class: `swap-gain ${build === mine ? "flat" : Math.abs(moved) <= noise ? "flat" : moved > 0 ? "up" : "down"}`,
        text: `${format.format(build.value)} ${words.unit}`}));
  });
  const moves = search.moves.map(move => {
    const from = move.from ? talentName(trees[move.from.tree][move.from.talent]) : "puntos sin gastar";
    const to = talentName(trees[move.to.tree][move.to.talent]);
    return el("li", {class: "swap"}, el("div", {class: "swap-what", text: `${move.count === 1 ? "Un punto" : `${move.count} puntos`} de ${from} a ${to}`}),
      el("span", {class: "swap-gain up", text: `${(words.digits ? signed1 : signed0).format(better * move.gain)} ${words.unit}`}));
  });
  parts.push(el("details", {class: "more"}, el("summary", {text: "Lo que se ha probado"}),
    el("p", {class: "small-print muted", text: "Las configuraciones de las que parte, con su resultado:"}), el("ul", {class: "swap-list"}, ...tried),
    moves.length ? el("p", {class: "small-print muted", text: "Y los cambios que ha ido haciendo desde la mejor, uno a uno:"}) : null,
    moves.length ? el("ul", {class: "swap-list"}, ...moves) : null));
  parts.push(el("p", {class: "small-print muted", text: `Solo cuenta lo que el simulador mide en esta situación, ${words.measured}: un talento que ` +
    "aquí no cambia nada (cargar, aturdir, provocar, aguantar miedos…) puede quedarse sin puntos aunque te haga falta para otras cosas. " +
    `Si quita alguno que usas, decide tú. Diferencias de menos de ±${format.format(noise)} ${words.unit} pueden ser azar.`}));
  box.replaceChildren(...parts);
}

async function init() {
  state.engine = new Engine();
  renderSituations();
  $("#export-text").value = recall("export") ?? "";
  $("#bags-text").value = recall("bags") ?? "";
  const where = recall("gearWhere") === "juego" ? "juego" : "bolsas";
  document.querySelector(`input[name=gear-where][value=${where}]`).checked = true;
  const sources = recall("sources");
  if (Array.isArray(sources)) for (const input of document.querySelectorAll("#gear-game input[name=source]")) input.checked = sources.includes(input.value);
  for (const input of document.querySelectorAll("input[name=gear-where]")) {
    input.addEventListener("change", () => { remember("gearWhere", gearWhere()); renderGearWhere(); });
  }
  renderGearWhere();
  $("#read").addEventListener("click", () => readCharacter($("#export-text").value));
  $("#example").addEventListener("click", useExample);
  $("#run").addEventListener("click", runDps);
  $("#gear-run").addEventListener("click", runGear);
  $("#talents-run").addEventListener("click", runTalents);
  $("#changes-undo").addEventListener("click", () => { closePicker(); setChanges({gear: state.character.gear, talents: state.character.talents}); });
  $("#picker-search").addEventListener("input", renderPicker);
  $("#picker-close").addEventListener("click", closePicker);
  $("#picker-restore").addEventListener("click", restoreSlot);
  $("#picker-empty").addEventListener("click", () => {
    const slot = state.picking;
    setChanges({gear: S.gearWith(current().gear, slot, null, state.data)});
    closePicker();
  });
  $("#picker").addEventListener("keydown", event => { if (event.key === "Escape") closePicker(); });
  state.loading = (async () => {
    try {
      const response = await fetch("/sim/motor/version.json", {cache: "no-store"});
      if (!response.ok) throw new Error(`No se ha podido cargar la versión del motor (HTTP ${response.status}).`);
      state.version = await response.json();
      $("#engine-version").textContent = `${state.version.fuente.slice(0, 7)} del ${state.version.fecha.split("-").reverse().join("/")}`;
      const [raw, variants, talents, names] = await Promise.all([fetchJson("/sim/datos.json"), fetchJson("/sim/variantes.json"),
        fetchJson("/sim/talentos.json"), fetchJson("/sim/nombres.json").catch(() => null)]);
      state.data = S.indexData(raw);
      state.variants = variants;
      state.talents = talents;
      // Without the Spanish names the page still works, in WoWSims' English.
      if (names) state.names = names;
    } catch (error) {
      $("#read-feedback").textContent = `El simulador no se ha podido cargar: ${error.message}`;
      setBusy(true);
    }
  })();
  await state.loading;
  if (state.data && $("#export-text").value.trim()) await readCharacter($("#export-text").value, {quiet: true});
}

init();
