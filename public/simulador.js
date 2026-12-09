/** Simulador de la hermandad (/simulador): the page. The logic lives in /simulador-core.js (a byte-for-byte copy of
 * src/simulador.mjs); here are the engine's web workers and the DOM.
 *
 * The engine is WoWSims Forever's own worker (public/sim/motor/), driven with the messages the WoWSims site sends it:
 * the page compiles lib.wasm once, hands the module to each worker when it asks (wasmModuleRequest), names it (setID) and
 * then sends raidSimJson requests, one at a time per worker. Each simulation goes as chunks (S.splitRuns) that all the
 * workers share, and its result is put back together (S.combineResults). The pasted texts and item names only reach the
 * DOM through textContent. Every /sim/ file is fetched with the engine version as its query, so the browser may keep it. */
import * as S from "/simulador-core.js";

const $ = selector => document.querySelector(selector);
const STORAGE_KEY = "simulador.v1";
const SEED = 20261209;
// «¿Qué me pongo?» confirms with other fights than those of its first pass, which chose what to confirm.
const CONFIRM_SEED = SEED + 1000;
const GEAR_ITERATIONS = 1500, GEAR_CONFIRM_ITERATIONS = 5000, GEAR_CONFIRM_TOP = 6;
const ITEM_URL = "https://www.wowhead.com/forever/es/item=";
const ROLE_PLURAL = {sanador: "sanadores", tanque: "tanques"};
const decimal0 = new Intl.NumberFormat("es-ES", {maximumFractionDigits: 0});
const decimal1 = new Intl.NumberFormat("es-ES", {minimumFractionDigits: 1, maximumFractionDigits: 1});
const signed0 = new Intl.NumberFormat("es-ES", {maximumFractionDigits: 0, signDisplay: "exceptZero"});
const signed1 = new Intl.NumberFormat("es-ES", {minimumFractionDigits: 1, maximumFractionDigits: 1, signDisplay: "exceptZero"});
const percent1 = new Intl.NumberFormat("es-ES", {style: "percent", minimumFractionDigits: 1, maximumFractionDigits: 1, signDisplay: "exceptZero"});

// How «¿Qué me pongo?» words each goal (S.GOALS): the summary, the unit after a change, when nothing helps, and decimals.
const GOAL_WORDS = {
  dps: {summary: (from, to) => `puedes pasar de ${from} a ${to} DPS`, unit: "DPS", none: "te sube el daño", digits: 0},
  tps: {summary: (from, to) => `puedes pasar de ${from} a ${to} de amenaza por segundo`, unit: "de amenaza", none: "te sube la amenaza", digits: 0},
  tmi: {summary: (from, to) => `puedes bajar tu peligro (TMI) de ${from} a ${to}`, unit: "de TMI", none: "te hace aguantar más", digits: 1},
};

const state = {version: null, data: null, variants: null, bases: new Map(), character: null, spec: null, engine: null, busy: false, loading: null,
  healing: 0};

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

const versioned = path => `${path}?v=${state.version.fuente}`;
async function fetchJson(path) {
  const response = await fetch(versioned(path));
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

function setBusy(busy) {
  state.busy = busy;
  for (const id of ["#read", "#example", "#run", "#gear-run"]) $(id).disabled = busy;
}
function progress(prefix, done, total, text) {
  const box = $(`#${prefix}-progress`);
  box.hidden = false;
  const value = total ? Math.round(100 * done / total) : 0;
  box.querySelector(".progress-bar span").style.width = `${value}%`;
  box.querySelector(".progress-bar").setAttribute("aria-valuenow", String(value));
  box.querySelector(".progress-text").textContent = text;
}

function itemNode(spec, className = "gear-item") {
  const item = spec && state.data.items.get(spec.id);
  if (!item) return el("span", {class: `${className} empty-slot`, text: spec ? `Objeto ${spec.id}` : "Vacío"});
  return el("span", {class: className}, el("a", {class: `item q${item.quality ?? 1}`, href: ITEM_URL + item.id, target: "_blank", rel: "noopener noreferrer", text: item.name}));
}
function enchantName(spec) {
  if (!spec?.enchant) return "";
  return state.data.enchantsByEffect.get(spec.enchant)?.[0]?.name ?? `Encantamiento ${spec.enchant}`;
}

function renderCharacter() {
  const {character, spec} = state;
  const cls = S.CLASSES[character.classKey];
  $("#character").hidden = false;
  $("#character-title").textContent = `${character.name ? character.name + " · " : ""}${cls.name} · ${spec.name}`;
  const professions = character.professions.map(entry => S.professionName(entry.profession));
  $("#character-sub").textContent = [S.raceName(character.race), `talentos ${character.points.join("/")}`,
    professions.length ? professions.join(" y ") : "sin profesiones"].join(" · ");
  $("#character-rotation").textContent = !spec.base ? "" : spec.variantName
    ? `Se simula con la rotación «${spec.variantName}» de WoWSims.` : `Se simula con la rotación de WoWSims para ${spec.name}.`;
  $("#character-warnings").replaceChildren(...character.warnings.map(text => el("li", {text})));
  const unsupported = $("#character-unsupported");
  unsupported.hidden = Boolean(spec.base);
  unsupported.textContent = spec.base ? "" : `Los ${ROLE_PLURAL[spec.role] ?? spec.role} aún no se pueden simular aquí: de momento solo las ramas de daño. Si tienes una segunda especialización de daño, actívala en el juego y vuelve a copiar el texto.`;
  $("#gear").replaceChildren(...character.gear.map((spec, slot) => el("li", {},
    el("span", {class: "gear-slot", text: S.SLOT_NAMES[slot]}),
    el("span", {}, itemNode(spec), spec?.enchant ? el("span", {class: "gear-enchant", text: enchantName(spec)}) : null))));
  $("#step2").hidden = !spec.base;
  $("#step3").hidden = !spec.base;
  $("#results").hidden = true;
  $("#gear-results").hidden = true;
  const tank = spec.role === "tanque";
  $("#step2-text").textContent = tank ? "¿Cuánta amenaza haces y cuánto aguantas?" : "¿Cuánto daño haces?";
  $("#run").textContent = tank ? "Calcular mi amenaza y mi aguante" : "Calcular mi daño";
  $("#gear-lead-goal").textContent = tank ? "mejoran el aguante o la amenaza, lo que elijas" : "suben el daño";
  $("#gear-goal-label").hidden = !tank;
}

async function readCharacter(text, {quiet = false} = {}) {
  const feedback = $("#read-feedback");
  try {
    await state.loading;
    if (!state.data) return; // the load error stays on screen
    feedback.textContent = "";
    const character = S.parseExport(text, state.data);
    state.character = character;
    state.spec = S.specOf(character, state.data);
    remember("export", text);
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
  $("#gear-situation").replaceChildren(...S.SITUATIONS.map(situation => el("option", {value: situation.id, text: situation.name})));
}

function requestFor(base, situation, {gear, iterations, seed = SEED}) {
  const {character, spec} = state;
  const variant = spec.variant ? state.variants[character.classKey]?.[spec.variant] ?? null : null;
  const options = {buffs: $("#opt-buffs").checked, consumables: $("#opt-consumables").checked};
  return S.buildRequest({base, baseName: spec.base, variant, character, situation, data: state.data, gear, options, iterations, seed});
}

/** One simulation, shared out among the workers in chunks. onChunk gets the fights of each chunk as it finishes. */
async function simulate(request, onChunk) {
  const results = await Promise.all(S.splitRuns(request.simOptions).map(async simOptions => {
    const result = S.readResult(await state.engine.run({...request, simOptions}));
    onChunk?.(simOptions.iterations);
    return result;
  }));
  return S.combineResults(results);
}

async function runDps() {
  const feedback = $("#run-feedback");
  feedback.textContent = "";
  const chosen = [...document.querySelectorAll("#situations input:checked")].map(input => S.SITUATIONS.find(s => s.id === input.value));
  if (!chosen.length) { feedback.textContent = "Marca al menos una situación."; return; }
  remember("situations", chosen.map(situation => situation.id));
  const iterations = Number($("#precision").value) || 3000;
  setBusy(true);
  const started = performance.now();
  try {
    progress("run", 0, chosen.length, "Preparando…");
    await state.engine.start(text => progress("run", 0, chosen.length, text));
    const base = await getBase(state.spec.base);
    state.healing = base.raid.parties[0].players[0].healingModel?.hps ?? 0;
    const rows = [];
    // The bar follows the fights done; the text, the situations finished.
    let done = 0, fought = 0;
    const step = () => progress("run", fought, chosen.length * iterations, `Simulando ${done} de ${chosen.length} situaciones…`);
    step();
    await Promise.all(chosen.map(async (situation, index) => {
      rows[index] = {situation, ...await simulate(requestFor(base, situation, {iterations}), fights => { fought += fights; step(); })};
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

function renderResults(rows, iterations) {
  const tank = state.spec.role === "tanque";
  $("#results").hidden = false;
  const situationCell = row => el("th", {scope: "row"}, el("span", {class: "situation-name", text: row.situation.name}), el("br"),
    el("span", {class: "muted small-print", text: row.situation.detail}));
  const column = (text, className = "num") => el("th", {scope: "col", class: className, text});
  const buffs = $("#opt-buffs").checked ? "con los buffs de una banda" : "sin buffs de banda";
  const consumables = $("#opt-consumables").checked ? "con consumibles" : "sin consumibles";
  const average = `Media de ${decimal0.format(iterations)} combates por situación, ${buffs} y ${consumables}.`;
  $(".results-table").classList.toggle("tank", tank);
  if (tank) {
    // Threat with its margin, damage taken, TMI and, for a rage user, rage: what keeps a tank's enemies on it and alive.
    const rage = rows.some(row => row.rage > 0);
    $("#results-head").replaceChildren(el("tr", {}, column("Situación", ""), column("Amenaza por segundo"), column("Daño que recibes por segundo"),
      column("Peligro (TMI)"), rage ? column("Ira por segundo") : null));
    $("#results-body").replaceChildren(...rows.map(row => {
      if (row.error) return el("tr", {}, situationCell(row), el("td", {class: "feedback", colspan: rage ? "4" : "3", text: row.error}));
      const threat = S.goalValue(row, "tps");
      // data-label names each number where a phone shows them one under another (simulador.css).
      return el("tr", {}, situationCell(row),
        el("td", {class: "num", "data-label": "Amenaza por segundo"}, el("span", {}, el("strong", {text: decimal0.format(threat?.value ?? 0)}),
          el("span", {class: "muted", text: ` ± ${decimal0.format(Math.max(1, threat?.margin ?? 0))}`}))),
        el("td", {class: "num", "data-label": "Daño que recibes por segundo", text: decimal0.format(row.metrics.dtps?.avg ?? 0)}),
        el("td", {class: "num", "data-label": "Peligro (TMI)", text: decimal1.format(row.metrics.tmi?.avg ?? 0)}),
        rage ? el("td", {class: "num", "data-label": "Ira por segundo", text: decimal1.format(row.rage)}) : null);
    }));
    $("#results-note").textContent = `${average} La amenaza es lo que hace que los enemigos sigan a por ti. El daño que recibes es lo que te ` +
      "entra después de esquivar, parar, bloquear y la armadura. El peligro (TMI) mide tus peores momentos, el daño que te entra en " +
      "unos pocos segundos comparado con tu vida: cuanto más bajo, mejor." +
      (state.healing ? ` Se supone que te curan unos ${decimal0.format(state.healing)} puntos de vida por segundo, como en WoWSims.` : "") +
      (rage ? " La ira por segundo es la que generas, sin la que se pierde por tener ya el máximo." : "");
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

async function runGear() {
  const feedback = $("#gear-feedback");
  feedback.textContent = "";
  const {character, spec} = state;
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
      const result = await simulate(requestFor(base, situation, {gear, iterations, seed}), chunk => {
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
function swapNode(swap, goal, baseValue, noise) {
  const gain = swap.gain;
  const change = S.GOALS[goal].better * gain;
  const words = GOAL_WORDS[goal];
  const tone = Math.abs(gain) <= noise ? "flat" : gain > 0 ? "up" : "down";
  const amount = `${(words.digits ? signed1 : signed0).format(change)} ${words.unit}${baseValue ? ` (${percent1.format(change / baseValue)})` : ""}`;
  const what = el("div", {class: "swap-what"},
    itemNode(swap.spec, "swap-item"), el("span", {text: ` en ${S.SLOT_NAMES[swap.slot]}`}), el("br"),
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

async function init() {
  state.engine = new Engine();
  renderSituations();
  $("#export-text").value = recall("export") ?? "";
  $("#bags-text").value = recall("bags") ?? "";
  $("#read").addEventListener("click", () => readCharacter($("#export-text").value));
  $("#example").addEventListener("click", useExample);
  $("#run").addEventListener("click", runDps);
  $("#gear-run").addEventListener("click", runGear);
  state.loading = (async () => {
    try {
      const response = await fetch("/sim/motor/version.json", {cache: "no-store"});
      if (!response.ok) throw new Error(`No se ha podido cargar la versión del motor (HTTP ${response.status}).`);
      state.version = await response.json();
      $("#engine-version").textContent = `${state.version.fuente.slice(0, 7)} del ${state.version.fecha.split("-").reverse().join("/")}`;
      const [raw, variants] = await Promise.all([fetchJson("/sim/datos.json"), fetchJson("/sim/variantes.json")]);
      state.data = S.indexData(raw);
      state.variants = variants;
    } catch (error) {
      $("#read-feedback").textContent = `El simulador no se ha podido cargar: ${error.message}`;
      setBusy(true);
    }
  })();
  await state.loading;
  if (state.data && $("#export-text").value.trim()) await readCharacter($("#export-text").value, {quiet: true});
}

init();
