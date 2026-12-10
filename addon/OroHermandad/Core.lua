-- Oro de Hermandad: eventos, datos guardados y comandos.
local ADDON, ns = ...
local Data, Items, Engine, Prices, Scan, Money = ns.Data, ns.Items, ns.Engine, ns.Prices, ns.Scan, ns.Money
local Guild, UI, Tooltip, Extras, History, Spec = ns.Guild, ns.UI, ns.Tooltip, ns.Extras, ns.History, ns.Spec
local Core = {}
ns.Core = Core

Core.VERSION = "0.6.1"

local DEFAULTS = {mode = "lazy", autoOpen = true, sound = true, tooltip = true}
-- Un escaneo de resumen cuenta como completo si trae al menos esta parte de los resultados del último que contó
-- (y no menos de SCAN_MIN_ROWS). Ver scanFinished.
local SCAN_MIN_ROWS, SCAN_MIN_SHARE, SCAN_DECAY = 50, 0.5, 0.75
local db, cdb
local openedByAH = false
local openNow = {}
local lastAhWarning -- último aviso de precios dado al abrir la subasta (no se repite igual en cada visita)

local function say(text)
  print("|cffe6c35aOro de Hermandad:|r " .. text)
end

local function after(seconds, fn)
  if type(C_Timer) == "table" and type(C_Timer.After) == "function" then C_Timer.After(seconds, fn) end
end

local function throttle(seconds, fn)
  local pending = false
  return function()
    if pending then return end
    pending = true
    after(seconds, function() pending = false; fn() end)
  end
end

local function safely(label, fn, ...)
  local ok, err = pcall(fn, ...)
  if not ok then say("error en " .. label .. ": " .. tostring(err)) end
  return ok, err
end

-- Precios compartidos (Relay.lua): siempre por aquí, sin nada en el chat si fallan. Tras actualizar el addon con
-- solo un /reload, el juego aún no carga Relay.lua (lee la lista de archivos al arrancar): entonces no hay datos de
-- la hermandad, todo lo demás funciona y solo /oro sondeo, /oro compartir y /oro subidor lo explican.
local RELAY_RESTART = "tras actualizar el addon, sal del juego del todo y vuelve a entrar (un /reload no carga sus "
  .. "archivos nuevos)."
local function relayLoaded() return type(ns.Relay) == "table" end
local function relayCall(name, ...)
  local relay = ns.Relay
  if type(relay) ~= "table" or type(relay[name]) ~= "function" then return false end
  return pcall(relay[name], ...)
end
-- Lo mismo con los archivos nuevos de la 0.6.0: el escáner de la subasta (Scanner.lua) y «Cuándo vender» (Timing.lua).
-- Sin ellos (un /reload tras actualizar), el addon sigue como la 0.5.1 y /oro escanear, /oro cuando y /oro sondeo dicen
-- que hay que salir del juego del todo.
local function scannerLoaded() return type(ns.Scanner) == "table" end
local function scannerCall(name, ...)
  local scanner = ns.Scanner
  if type(scanner) ~= "table" or type(scanner[name]) ~= "function" then return false end
  local ok, a, b, c = pcall(scanner[name], ...)
  if not ok then scanner.lastError = name .. ": " .. tostring(a) end
  return ok, a, b, c
end
local function timingLoaded() return type(ns.Timing) == "table" end
local function timingCall(name, ...)
  local timing = ns.Timing
  if type(timing) ~= "table" or type(timing[name]) ~= "function" then return false end
  local ok, a, b, c = pcall(timing[name], ...)
  if not ok then timing.lastError = name .. ": " .. tostring(a) end
  return ok, a, b, c
end
-- ¿Es la subasta de tu facción? Sin el escáner, como en la 0.5.1 (siempre sí).
local function factionHouse()
  if not scannerLoaded() then return true end
  local ok, house = scannerCall("House")
  return ok and house == "faction"
end

-- Mercado: uno por reino y facción («Reino-Facción»). El reino lo decide Data.Realm (WoW Forever ya no lo da: el de tu
-- hermandad, el último conocido, el de tus datos guardados o «Forever»; /oro reino lo cambia).
local function marketKey()
  local ok, realm = pcall(Data.Realm)
  local faction = type(UnitFactionGroup) == "function" and UnitFactionGroup("player") or ""
  return (ok and type(realm) == "string" and realm or "") .. "-" .. (faction or "")
end

-- Solo recetas de profesiones que el personaje tiene ahora. Las de una profesión abandonada no se borran (por si una
-- lectura de profesiones falla un momento o la vuelve a aprender), pero no se sugieren ni se anuncian.
local function recipeList()
  local list = {}
  local profs = cdb.profs or {}
  for key, byProduct in pairs(cdb.recipes or {}) do
    if profs[key] and type(byProduct) == "table" then
      for _, recipe in pairs(byProduct) do list[#list + 1] = recipe end
    end
  end
  return list
end

local function cut()
  if type(db.cut) == "number" then return db.cut end
  return Prices.Cut()
end

local function clock() return type(GetTime) == "function" and GetTime() or 0 end

-- Hermandad combinada: se rehace como mucho cada 5 s o al cambiar algo (invalidateMembers).
-- usersLine: línea «Lo usa» ya hecha por objeto. La descripción de un objeto se repinta 5 veces por segundo mientras
-- el ratón está encima; así no se recorre ni se ordena toda la hermandad cada vez.
local membersCache, membersAt = nil, -math.huge
local usersLine, usersAt = {}, -math.huge
local function members()
  local t = clock()
  if not membersCache or t - membersAt > 5 or t < membersAt then membersCache, membersAt = Guild.Members(), t end
  return membersCache
end
local function invalidateMembers() membersCache = nil; usersLine = {} end

-- Último escaneo terminado de Auctionator en este reino y facción. Si sus escaneos no se pueden oír, se usa la hora a
-- la que Auctionator empezó el último (aproximada: no es por reino).
local function lastScan(key)
  local at = db.dbUpdated[key]
  if not at and not Prices.WatchingScans() then at = Prices.LastScanTime() end
  return at
end

---------------------------------------------------------------------------
-- Especular: lo que el motor necesita del historial de precios (OroHermandadHist) del mercado actual
---------------------------------------------------------------------------
-- Presupuesto para chollos en cobre: el fijado con /oro especular presupuesto o, si no, el 25 % del oro que llevas.
-- Devuelve también si está fijado.
local function specBudget()
  local fixed = db.spec and db.spec.budget
  if type(fixed) == "number" and fixed >= 0 and fixed == math.floor(fixed) then return fixed, true end
  local ok, money = pcall(GetMoney)
  money = ok and Items.Readable(money) or nil
  if type(money) ~= "number" or money ~= money or money < 0 then return 0, false end
  return math.floor(money * 25 / 100), false
end

-- false si la subasta no admite cobre (precios redondeados a la plata); nil si no se sabe.
local function supportsCopper()
  if type(C_AuctionHouse) ~= "table" or type(C_AuctionHouse.SupportsCopperValues) ~= "function" then return nil end
  local ok, value = pcall(C_AuctionHouse.SupportsCopperValues)
  value = ok and Items.Readable(value) or nil
  if type(value) == "boolean" then return value end
  return nil
end

-- Lo decodificado de cada objeto se guarda mientras su texto no cambie (en Lua dos textos iguales son el mismo
-- valor: comparar es inmediato). Así el motor recibe la misma tabla de días hasta el siguiente escaneo.
-- Precios de los compañeros (Relay.lua, ya decodificados por tandas): guild = {{id = código, records, point}, ...}
-- y guildKey, una tabla que cambia cada vez que cambian esos datos o tus días (el motor recalcula con ella). Un objeto
-- que solo tienen los compañeros también entra, con tus días vacíos.
local specCache = {key = nil, items = {}}
local function specContext(onlyID)
  local hist = History.Hist()
  if type(hist) ~= "table" or type(hist.markets) ~= "table" then return nil end
  local key = marketKey()
  local t = History.Now() or time()
  local T = Spec.DayIndex(t)
  if not T then return nil end
  if specCache.key ~= key then specCache = {key = key, items = {}} end
  local market = hist.markets[key]
  local source = type(market) == "table" and type(market.items) == "table" and market.items or {}
  local deposits = type(market) == "table" and type(market.dep) == "table" and market.dep or {}
  local okGuild, guild = relayCall("GuildItems", key)
  guild = okGuild and type(guild) == "table" and guild or {}
  local items = {}
  local function add(id, item)
    if type(id) ~= "number" or (item ~= nil and type(item) ~= "table") then return end
    local g = guild[id]
    if not item and not (History.IsFixed(id) and g) then return end
    local c = specCache.items[id]
    if not c then c = {}; specCache.items[id] = c end
    local d, p = item and item.d, item and item.p
    if c.d ~= d or not c.records then c.d, c.records = d, d and History.RecentRecords(d) or {} end
    if c.p ~= p then c.p, c.point = p, p and History.LastPoint(p) or nil end
    if c.dep ~= deposits[id] or c.deposit == nil then
      c.dep = deposits[id]
      c.deposit = Spec.DecodeDeposits(deposits[id])[Engine.SPEC_DEPOSIT_DURATION] or false
    end
    if #c.records > 0 or g then
      local entry = {records = c.records, point = c.point, vendor = item and item.v or Items.SellPrice(id),
                     dep = c.deposit or nil, cat = item and item.c or History.FixedCategory(id), name = item and item.n or nil}
      if g then
        if c.guildFrom ~= g.key or c.guildRecords ~= c.records then c.guildFrom, c.guildRecords, c.guildKey = g.key, c.records, {} end
        entry.guild, entry.guildKey = g.list, c.guildKey
      end
      items[id] = entry
    end
  end
  if onlyID then
    add(onlyID, source[onlyID])
  else
    for id, item in pairs(source) do add(id, item) end
    for id in pairs(guild) do if source[id] == nil then add(id, nil) end end
  end
  return {T = T, now = t, hints = db.spec.on ~= false, budget = (specBudget()), copperValues = supportsCopper(),
          items = items, books = History.Books()}
end

local function specWanted()
  local mode = Engine.MODES[db.mode]
  return db.spec.on ~= false or (mode ~= nil and mode.specAlways)
end

function Core.Context()
  local caps = Prices.Capabilities()
  local key = marketKey()
  return {
    mode = db.mode,
    now = time(),
    cut = cut(),
    hasPriceSource = caps.prices,
    ageKnown = caps.age,
    autoscan = caps.autoscan,
    dbUpdatedAt = lastScan(key),  -- último escaneo terminado (completo o el de resumen)
    fullScanAt = db.fullScan[key], -- último escaneo de toda la subasta terminado (ver scanFinished)
    price = Prices.Price, age = Prices.Age, vendor = Prices.Vendor, vendorBuy = Prices.VendorBuy,
    name = Items.Name, exists = Items.Exists,
    me = {name = UnitName("player"), level = UnitLevel("player"), profs = cdb.profs, profMax = cdb.profMax},
    bags = Scan.Bags(),
    bank = cdb.bank and cdb.bank.items or {}, bankAt = cdb.bank and cdb.bank.at,
    recipes = recipeList(),
    guild = members(),
    spec = specWanted() and specContext() or nil,
  }
end

local function footer()
  local profs = {}
  for key, rank in pairs(cdb.profs or {}) do
    if Data.PROFESSIONS[key] and Data.PROFESSIONS[key].primary then profs[#profs + 1] = Data.PROFESSIONS[key].label .. " " .. rank end
  end
  table.sort(profs)
  local withAddon, manual, roster = Guild.Count()
  -- Una línea por dato: así ninguna se parte en dos y el pie cabe en su hueco de la ventana.
  local text = "Tú: " .. (#profs > 0 and table.concat(profs, ", ") or "sin profesiones detectadas")
  text = text .. "\nHermandad: " .. withAddon .. " con addon"
  if roster > 0 then text = text .. ", " .. roster .. " del roster" end
  if manual > 0 then text = text .. ", " .. manual .. " a mano" end
  local stats = Money.Stats()
  if stats and stats.seconds >= 300 then
    text = text .. "\nSesión: " .. Engine.Money(stats.net) .. " (" .. Engine.Money(stats.perHour) .. " por hora)"
  end
  local uploader = Core.UploaderFooter()
  if uploader then text = text .. "\n" .. uploader end
  return text
end

-- Sugerencias calculadas ahora mismo, o nil (y lo dice) si el motor falla.
local function suggest()
  local ok, result = pcall(function() return Engine.Suggest(Core.Context()) end)
  if not ok then
    say("error al calcular sugerencias: " .. tostring(result))
    return nil
  end
  return result
end

local function render(result)
  -- guildKnown: hay alguien de la hermandad con datos (el pie lo cuenta); si su sección sale vacía, no es por eso.
  safely("la ventana", UI.Render, result, {footer = footer(), canShop = Prices.CanShop() or Prices.AuctionHouseOpen(),
    guildKnown = next(members()) ~= nil, cuando = timingLoaded(), save = Core.SaveButton()})
  Core.UpdatePanel()
end

function Core.Refresh()
  if not UI.IsShown() then return end
  local result = suggest()
  if result then render(result) end
end

local refreshSoon = function() end
local scanTradeSkillSoon = function() end
local announceSoon = function() end
local importRosterSoon = function() end
local scanBankSoon = function() end

local specTips, specTipsAt = {}, -math.huge
local timingTips, timingTipsAt = {}, -math.huge
local function invalidateSpecTips() specTips, specTipsAt = {}, -math.huge; timingTips, timingTipsAt = {}, -math.huge end

function Core.SetMode(mode, quiet)
  if not Engine.MODES[mode] then return end
  db.mode = mode
  invalidateSpecTips()
  if not quiet then
    say("modo " .. Engine.MODES[mode].label .. ".")
    UI.Show()
  end
  Core.Refresh()
end

-- Lo que se anuncia a la hermandad. Se piden algunas recetas de más: Guild no envía las que una versión antigua
-- rechazaría (más de 100 unidades por tanda, como la munición) y se queda con las 8 primeras.
local function selfInfo()
  local ok, crafts = pcall(function() return Engine.TopCrafts(Core.Context(), 12) end)
  return {level = UnitLevel("player"), profs = cdb.profs, crafts = ok and crafts or {}}
end

local function updateProfessions()
  local ok, profs, detail = pcall(Scan.Professions)
  if not ok or type(profs) ~= "table" or next(profs) == nil then return end
  local changed = false
  for key, rank in pairs(profs) do if cdb.profs[key] ~= rank then changed = true end end
  for key in pairs(cdb.profs) do if not profs[key] then changed = true end end
  cdb.profs = profs
  cdb.profMax = cdb.profMax or {}
  for key, info in pairs(detail or {}) do
    if type(info) == "table" and type(info.max) == "number" and info.max > 0 then cdb.profMax[key] = info.max end
  end
  if changed then announceSoon(); refreshSoon() end
end

local tradeSkillRetries = 0
local function scanTradeSkill()
  local key, rank, recipes, maxRank = Scan.TradeSkill()
  if not key then
    -- rank trae el motivo: "notready" = la ventana aún carga datos; se reintenta unas veces.
    if rank == "notready" and tradeSkillRetries < 5 then
      tradeSkillRetries = tradeSkillRetries + 1
      scanTradeSkillSoon()
    end
    return
  end
  tradeSkillRetries = 0
  cdb.recipes[key] = cdb.recipes[key] or {}
  for _, recipe in ipairs(recipes or {}) do cdb.recipes[key][recipe.product] = recipe end
  if type(rank) == "number" and rank > 0 then cdb.profs[key] = rank end
  if type(maxRank) == "number" and maxRank > 0 then cdb.profMax[key] = maxRank end
  announceSoon()
  refreshSoon()
end

local bankOpen = false
local function scanBank()
  if not bankOpen then return end
  cdb.bank = {items = Scan.Bank(), at = time()}
  refreshSoon()
end
local function setBankOpen(open)
  if bankOpen == open then return end
  bankOpen = open
  if open then scanBankSoon() end
end

local function printStatus()
  local status = Engine.DbStatus(Core.Context(), db.mode)
  say("versión " .. Core.VERSION .. ", modo " .. Engine.MODES[db.mode].label .. ". " .. (status.text or ""))
  say(footer():gsub("\n", "  ·  "))
  local budget, fixed = specBudget()
  say("Especular: presupuesto para chollos " .. Engine.Money(budget) .. (fixed and "" or " (el 25 % de tu oro)")
    .. "; en Tranquilo, A tope y la descripción de los objetos, " .. (db.spec.on ~= false and "encendido." or "apagado."))
  local okRelay, relayLine = relayCall("StatusLine")
  if okRelay and relayLine then say(relayLine) end
  local okMode, mode = scannerCall("Mode")
  if okMode and mode then
    say("escanear la subasta: " .. ({auto = "automático cada vez que la abres", propose = "te lo propone el addon",
      off = "solo con el botón o /oro escanear"})[mode] .. ".")
  end
  if not Prices.Available() then say("Aún no hay precios: abre la subasta y pulsa «Escanear».") end
  if type(_G.Auctionator) ~= "table" then say("Auctionator: no está (es opcional).") end
end

-- /oro comprar y el botón «Comprar lo que falta»: siempre con sugerencias calculadas ahora (la ventana puede llevar
-- rato cerrada, o el modo haber cambiado desde las opciones), nunca con las últimas que se pintaron.
local function shop()
  local fresh = suggest()
  if not fresh then return end
  if UI.IsShown() then render(fresh) end
  -- Lo que falta en la subasta (shopping) y lo que vende un mercader (vendorBuys), sumado por objeto.
  -- También los chollos (sección Especular): se buscan, pero comprar siempre es cosa tuya en la subasta.
  local wanted, order, atVendor, vendorOrder, vendorNames = {}, {}, {}, {}, {}
  for _, key in ipairs({"now", "spec"}) do
    for _, item in ipairs(fresh.sections and fresh.sections[key] or {}) do
      for _, miss in ipairs(item.shopping or {}) do
        if not wanted[miss.id] then order[#order + 1] = miss.id end
        wanted[miss.id] = (wanted[miss.id] or 0) + miss.count
      end
      for _, buy in ipairs(item.vendorBuys or {}) do
        if not atVendor[buy.id] then vendorOrder[#vendorOrder + 1] = buy.id; vendorNames[buy.id] = buy.name end
        atVendor[buy.id] = (atVendor[buy.id] or 0) + buy.count
      end
    end
  end
  local list = {}
  for _, id in ipairs(order) do list[#list + 1] = {itemID = id, count = wanted[id]} end
  -- Con la lista vacía no se llama a Auctionator: borraría la lista «Oro de Hermandad» que ya tuvieras.
  if #list == 0 then
    local mode = Engine.MODES[fresh.mode] or Engine.MODES.lazy
    if not mode.sections.now then
      say("ahora no hay chollos que comprar.")
    elseif mode.craftNeedsBags then
      say("en modo Tranquilo solo se sugieren recetas que ya puedes hacer con lo que llevas; lo que falta para las demás solo se lista en A tope (/oro atope).")
    elseif #vendorOrder > 0 then
      local names = {}
      for i, id in ipairs(vendorOrder) do names[i] = atVendor[id] .. "× " .. (vendorNames[id] or Items.Name(id) or ("Objeto " .. id)) end
      say("no hay nada que comprar en la subasta para las recetas sugeridas. Lo que falta lo vende un mercader: " .. table.concat(names, ", ") .. ".")
    else
      say("no hay nada que comprar en la subasta para las recetas sugeridas.")
    end
    return
  end
  local result, item = Prices.ShopFor(list)
  local messages = {
    auctionator = "lista «Oro de Hermandad» creada en Auctionator y buscando en la subasta.",
    list = "lista «Oro de Hermandad» creada en Auctionator (pestaña Compras). Ábrela en la subasta.",
    loading = "preparando la lista: el juego está cargando los nombres. Se crea sola en un momento.",
    scanning = "lista «Oro de Hermandad» creada en Auctionator, pero no la busco: Auctionator está escaneando la subasta y una búsqueda cortaría el escaneo. Cuando termine, vuelve a pulsar o ábrela en la pestaña Compras.",
    closed = "abre la subasta y vuelve a pulsar.",
    notbuytab = "ve a la pestaña Comprar de la subasta y vuelve a pulsar.",
    none = "no falta nada.",
  }
  if result == "searchbox" and item then
    say("buscando " .. (Items.Name(item.id) or "el material") .. ": pulsa Buscar. Vuelve a pulsar para el siguiente.")
  else
    say(messages[result] or "no se pudo crear la lista.")
  end
end

local function openOptions()
  if not (Extras.OpenSettings and Extras.OpenSettings()) then
    say("opciones: /oro auto on|off, /oro minimapa on|off, /oro sonido on|off, /oro info on|off, /oro especular on|off, "
      .. "/oro compartir on|off, /oro subidor on|off|auto, /oro escanear auto|proponer|off")
  end
end

local function toggleWindow()
  UI.Toggle()
  Core.Refresh()
end

---------------------------------------------------------------------------
-- Escáner de la subasta en la ventana (0.6.0): la fila de acciones con su estado, sus botones y la propuesta
---------------------------------------------------------------------------
local function hhmm(t)
  if type(date) ~= "function" or not t then return "--:--" end
  local ok, text = pcall(date, "%H:%M", t)
  return ok and text or "--:--"
end

local SCANNER_MODES = {auto = "automático cada vez que la abres", propose = "te lo propone el addon",
                       off = "solo con el botón o /oro escanear"}
local confirming = nil    -- texto de la confirmación de «Guardar y subir» mientras se ve (nil = no)

-- Fila del escáner (nil con la subasta cerrada o sin Scanner.lua).
local function scannerPanel()
  local ok, st = scannerCall("State")
  if not ok or type(st) ~= "table" or st.state == "closed" then return nil end
  local okText, text = scannerCall("StateText", st)
  if not okText or type(text) ~= "string" or text == "" then return nil end
  local s = st.state
  local panel = {text = text, buttons = {}, level = "info"}
  if s == "neutral" or s == "unknown" or s == "timeout" or s == "noresponse" or s == "interrupted" then panel.level = "warn" end
  local function add(label, width, fn)
    panel.buttons[#panel.buttons + 1] = {label = label, width = width, onClick = function()
      fn()
      Core.UpdatePanel()
    end}
  end
  if s == "reading" or s == "requested" or s == "queued" or s == "sweep" then
    add("Parar", 70, function() scannerCall("Stop") end)
  elseif st.canScan then
    add("Escanear", 84, function() scannerCall("Request", true) end)
  end
  local okOffer, offer = scannerCall("OfferSweep")
  if okOffer and offer and s ~= "sweep" then add("Escanear la lista", 120, function() scannerCall("StartSweep") end) end
  -- Modo «proponer»: la razón para escanear ahora (la pareja que mide ventas, nadie escaneó hace rato, franja con
  -- pocos datos), la pregunta y la casilla para escanear siempre al abrir la subasta.
  local okMode, mode = scannerCall("Mode")
  if s == "ready" and okMode and mode == "propose" then
    local okP, proposal = scannerCall("Proposal")
    if okP and type(proposal) == "table" and proposal.text then
      panel.text = proposal.text .. " ¿Escanear ahora? (unos segundos)"
      panel.check = {label = "Escanear siempre al abrir la subasta", onClick = function()
        scannerCall("SetMode", "auto")
        Core.UpdatePanel()
      end}
    end
  end
  return panel
end

---------------------------------------------------------------------------
-- «Guardar y subir» (solo en el PC del subidor): WoW guarda los SavedVariables al recargar o salir; nunca solo
---------------------------------------------------------------------------
local unsavedScans = 0    -- escaneos tuyos grabados y de compañeros aplicados desde que entraste o recargaste
local savedNote = nil     -- {text, untilAt}: «Guardado a las HH:MM…» tras recargar con el botón o /oro guardar
local SAVE_WAIT = "Espera unos segundos: aún se están guardando los precios."
local SAVE_CONFIRM = "WoW solo guarda los precios en el disco al recargar la interfaz o al salir. ¿Recargar ahora para "
  .. "que el subidor, si está abierto, los envíe? (Si tienes la subasta abierta, se cerrará.)"
local SCANNER_BUSY = {queued = true, requested = true, other = true, reading = true, sweep = true}

local function uploaderMode()
  local ok, on = relayCall("UploaderMode")
  return ok and on == true
end

-- nil si se puede recargar ya; si no, el motivo.
local function saveBlocked()
  if History.Pending() > 0 then return SAVE_WAIT end
  local okIdle, idle = relayCall("Idle")
  if okIdle and idle == false then return SAVE_WAIT end
  local ok, st = scannerCall("State")
  if ok and type(st) == "table" and SCANNER_BUSY[st.state] then return SAVE_WAIT end
  local okLeft, left = relayCall("UploadsLeftToday")
  if okLeft and type(left) == "number" and left <= 2 then
    if left == 0 then return "Hoy ya no le quedan envíos a tu clave en el panel: los precios se subirán mañana." end
    if left == 1 then return "Hoy solo le queda 1 envío a tu clave en el panel: los precios se subirán al salir del juego." end
    return "Hoy solo le quedan " .. left .. " envíos a tu clave en el panel: los precios se subirán al salir del juego."
  end
  return nil
end

-- Recarga si se puede (lo pidió el jugador: clic en [Recargar] o /oro guardar). Devuelve true o false y el motivo.
local function reloadNow()
  local why = saveBlocked()
  if why then return false, why end
  if type(InCombatLockdown) == "function" and InCombatLockdown() then return false, "Espera a salir de combate." end
  if type(ReloadUI) ~= "function" then return false, "Este cliente no deja recargar la interfaz desde un addon." end
  db.savedAt = time()
  ReloadUI()
  return true
end

-- El botón: nil (no se ve) o {enabled, tooltip}.
function Core.SaveButton()
  if not db or unsavedScans == 0 or not uploaderMode() then return nil end
  local why = saveBlocked()
  return {enabled = why == nil, tooltip = why or "Recarga la interfaz para que WoW guarde los precios y el subidor los envíe."}
end

local function confirmPanel()
  return {text = confirming, level = "info", buttons = {
    {label = "Recargar", width = 84, onClick = function()
      local ok, why = reloadNow()
      if not ok then confirming = why .. " " .. SAVE_CONFIRM; Core.UpdatePanel() end
    end},
    {label = "Ahora no", width = 84, onClick = function() confirming = nil; Core.UpdatePanel() end},
  }}
end

local function onSave()
  if not Core.SaveButton() then return end
  confirming = SAVE_CONFIRM
  Core.UpdatePanel()
end

-- Repinta la fila de acciones y el botón «Guardar y subir» (sin recalcular sugerencias).
function Core.UpdatePanel()
  if not UI.IsShown() then return end
  if confirming and not uploaderMode() then confirming = nil end
  UI.SetPanel(confirming and confirmPanel() or scannerPanel())
  if UI.SetSave then UI.SetSave(Core.SaveButton()) end
end

-- Línea del pie en el PC del subidor: «Guardado a las…» unos minutos tras recargar con el botón; si no, lo que diga el
-- aviso del subidor (no parece abierto, avisa de un problema o el último envío aceptado).
function Core.UploaderFooter()
  if savedNote and clock() < savedNote.untilAt then return savedNote.text end
  local ok, lines = relayCall("UploaderLines")
  if ok and type(lines) == "table" then return lines.stale or lines.warn or lines.base end
  return nil
end

-- Para las opciones (Extras.RegisterSettings): el modo del escáner y si se apuntan tus ventas.
function Core.ScannerLoaded() return scannerLoaded() and db ~= nil and type(db.scanner) == "table" end
function Core.ScannerMode() local ok, mode = scannerCall("Mode"); return ok and mode or "propose" end
function Core.SetScannerMode(mode) scannerCall("SetMode", mode); Core.UpdatePanel() end
function Core.ScannerSales() return not (db and type(db.scanner) == "table" and db.scanner.sales == false) end
function Core.SetScannerSales(on) scannerCall("SetSales", on) end

-- /oro cuando y el botón «Cuándo vender».
local function cuandoCommand(arg)
  if not timingLoaded() then say("«Cuándo vender» aún no está cargado: " .. RELAY_RESTART); return end
  local ok, title, text, line = timingCall("View", arg or "")
  if not ok then say("error en cuándo vender: " .. tostring(title)); return end
  if title then safely("la ventana", UI.ShowText, title, text) end
  if line then say(line) end
end

---------------------------------------------------------------------------
-- Línea extra en la descripción de los objetos
---------------------------------------------------------------------------
local function tooltipLines(itemID)
  if not db or db.tooltip == false then return nil end
  local lines = {}
  local price, age, atLeast = Prices.Quote(itemID)
  if price then
    local when = ""
    if atLeast then when = " (hace más de 3 semanas)"
    elseif age == 0 then when = " (hoy)"
    elseif age then when = " (hace " .. age .. " d)" end
    lines[#lines + 1] = {left = "Subasta" .. when, right = Engine.Money(price)}
  end
  local t = clock()
  if t - usersAt > 30 or t < usersAt then usersLine, usersAt = {}, t end
  local used = usersLine[itemID]
  if used == nil then
    local users = Engine.FriendsWhoUse(members(), itemID, UnitName("player"))
    used = #users > 0 and ((#users == 1 and "Lo usa: " or "Lo usan: ") .. table.concat(users, ", ", 1, math.min(3, #users))
      .. (#users > 3 and "…" or "")) or false
    usersLine[itemID] = used
  end
  -- Especular: precio normal, cuánto se aparta el de hoy y el chollo o el aviso que toque. También con caché de 30 s
  -- (y se vacía con cada escaneo). Las líneas se copian: la primera recibe el prefijo del addon.
  if specWanted() then
    if t - specTipsAt > 30 or t < specTipsAt then specTips, specTipsAt = {}, t end
    local spec = specTips[itemID]
    if spec == nil then
      local ok, value = pcall(Engine.SpecLines, {mode = db.mode, price = Prices.Price, age = Prices.Age, cut = cut(),
        vendor = Prices.Vendor, name = Items.Name, spec = specContext(itemID)}, itemID)
      spec = ok and type(value) == "table" and value or false
      specTips[itemID] = spec
    end
    for _, line in ipairs(spec or {}) do lines[#lines + 1] = {left = line.left, right = line.right, color = line.color} end
  end
  if used then lines[#lines + 1] = {left = used} end
  -- «Cuándo vender» de los objetos vigilados (Timing.lua), con la misma caché de 30 s.
  if timingLoaded() then
    if t - timingTipsAt > 30 or t < timingTipsAt then timingTips, timingTipsAt = {}, t end
    local tip = timingTips[itemID]
    if tip == nil then
      local ok, line = timingCall("TooltipLine", itemID)
      tip = ok and type(line) == "string" and line or false
      timingTips[itemID] = tip
    end
    if tip then lines[#lines + 1] = {left = tip} end
  end
  local inBank = cdb and cdb.bank and cdb.bank.items and cdb.bank.items[itemID]
  if inBank and not bankOpen then lines[#lines + 1] = {left = "En tu banco", right = tostring(inBank.count)} end
  if #lines > 0 then lines[1].left = "Oro de Hermandad · " .. lines[1].left end
  return lines
end

---------------------------------------------------------------------------
-- Comandos
---------------------------------------------------------------------------
local HELP = {
  "/oro — abre o cierra la ventana (también con el botón del minimapa)",
  "/oro tranquilo — sugerencias sin desviarte de lo que estés haciendo",
  "/oro atope — sesión solo para hacer oro: rutas, recetas y hermandad",
  "/oro especular — modo para especular: chollos, qué vender caro, balance de la semana y tabla",
  "/oro especular on|off — chollos y precio normal también en Tranquilo, A tope y la descripción de los objetos",
  "/oro especular presupuesto 200 — oro máximo para chollos  ·  /oro especular presupuesto auto: el 25 % del que llevas",
  "/oro estado — precios, profesiones y hermandad",
  "/oro escanear — escanea la subasta entera ahora (unos segundos)  ·  /oro escanear lista|parar",
  "/oro escanear auto|proponer|off — escanear cada vez que abres la subasta, que te lo proponga o solo con el botón",
  "/oro cuando [objeto] — a qué hora se vende mejor (hora de España), con tus escaneos y los de la hermandad",
  "/oro comprar — lo que falta para tus recetas (A tope) y los chollos: lista en Auctionator o, sin él, búsqueda en la subasta",
  "/oro sesion — oro ganado en esta sesión  ·  /oro sesion reset",
  "/oro amigo Ana ingenieria 150 — añade a alguien a mano  ·  /oro amigo borrar Ana",
  "/oro sync — envía tus datos a la hermandad y le pide los suyos",
  "/oro compartir on|off — comparte con la hermandad los precios de tus escaneos completos (sin nombres; por defecto sí)",
  "/oro subidor on|off|auto — el PC que sube los precios al panel pide a la hermandad los que se perdió (auto: lo detecta)",
  "/oro guardar — en el PC del subidor: recarga la interfaz para que WoW guarde los precios y el subidor los envíe",
  "/oro comision 5 — porcentaje que se queda la subasta (por defecto 5)",
  "/oro tabla — precios guardados de la lista vigilada, para copiarlos a Excel",
  "/oro vigilar [enlace] — guarda también los precios de ese objeto (hasta 40)  ·  /oro olvidar [enlace]",
  "/oro reino — el reino de tus precios (WoW Forever ya no lo da; lo acuerda tu hermandad)  ·  /oro reino <nombre> lo pone a mano (con sus mayúsculas)  ·  /oro reino borrar",
  "/oro sondeo — diagnóstico para pegarlo en una incidencia (sin nombres de personajes ni oro)",
  "/oro opciones — panel de opciones (también: auto, minimapa, sonido, info on|off)",
}

local ON = {on = true, si = true, activar = true, encender = true, ["1"] = true}
local OFF = {off = true, no = true, desactivar = true, apagar = true, ["0"] = true}
local function onOff(word, current)
  word = Data.Normalize(word or "")
  if word == "" then return not current end
  if ON[word] then return true end
  if OFF[word] then return false end
  return nil
end

local function setFlag(label, word, get, set)
  local value = onOff(word, get())
  if value == nil then say("uso: /oro " .. label .. " on|off"); return end
  set(value)
  say(label .. ": " .. (value and "activado" or "desactivado") .. ".")
end

local function objects(n) return n == 1 and "1 objeto" or (n .. " objetos") end

-- /oro vigilar y /oro olvidar: el objeto va como enlace (Mayús+clic en él mientras escribes) o como número.
local function itemFromInput(input)
  local rest = (input or ""):match("^%s*%S+%s*(.-)%s*$") or ""
  return Items.ID(rest:match("item:(%d+)") or rest:match("^(%d+)$")), rest
end

local function itemLabel(id) return Items.Name(id) or Data.FALLBACK_NAMES[id] or ("el objeto " .. id) end

local function watchCommand(input)
  local id, rest = itemFromInput(input)
  if not id then
    if rest ~= "" then say("uso: /oro vigilar [enlace del objeto] (Mayús+clic en el objeto) o su número."); return end
    local names = {}
    for _, extra in ipairs(History.ExtraIDs()) do names[#names + 1] = itemLabel(extra) end
    if #names == 0 then
      say("vigilas solo la lista fija. Para añadir un objeto: /oro vigilar y Mayús+clic en él (hasta " .. History.EXTRA_MAX .. ").")
    else
      say("además de la lista fija vigilas " .. objects(#names) .. " (máximo " .. History.EXTRA_MAX .. "): " .. table.concat(names, ", ") .. ".")
    end
    return
  end
  local result = History.Watch(id)
  local name = itemLabel(id)
  local messages = {
    added = "vigilo también " .. name .. ": llevas " .. #History.ExtraIDs() .. " de " .. History.EXTRA_MAX
      .. " extras. Sus precios se guardan desde el próximo escaneo.",
    already = name .. " ya está entre tus objetos vigilados.",
    fixed = name .. " ya está en la lista fija: sus precios se guardan siempre.",
    full = "ya vigilas " .. History.EXTRA_MAX .. " objetos extra, el máximo. Quita alguno con /oro olvidar.",
    unknown = "el juego no reconoce ese objeto: no lo vigilo.",
    off = "el historial de precios está apagado en esta sesión (mira /oro sondeo).",
  }
  say(messages[result] or "uso: /oro vigilar [enlace del objeto] o su número.")
end

local function forgetCommand(input)
  local id = itemFromInput(input)
  if not id then say("uso: /oro olvidar [enlace del objeto] (Mayús+clic en el objeto) o su número."); return end
  local result = History.Unwatch(id)
  local name = itemLabel(id)
  local messages = {
    removed = "he dejado de vigilar " .. name .. " y he borrado sus precios guardados.",
    fixed = name .. " es de la lista fija: no se puede quitar.",
    notwatched = name .. " no está entre tus objetos extra.",
  }
  say(messages[result] or "uso: /oro olvidar [enlace del objeto] o su número.")
end

-- /oro especular: sin más, cambia al modo Especular; on|off, presupuesto <oro>|auto.
local function budgetText()
  local budget, fixed = specBudget()
  local each = Engine.Money(math.floor(budget * 25 / 100))
  if fixed then return "presupuesto para chollos: " .. Engine.Money(budget) .. " (cada chollo usa como mucho " .. each .. ")." end
  return "presupuesto para chollos: el 25 % de tu oro, ahora " .. Engine.Money(budget) .. " (cada chollo usa como mucho " .. each .. ")."
end

local function specCommand(args)
  local word = Data.Normalize(args[2] or "")
  if word == "" then Core.SetMode("spec"); return end
  if ON[word] or OFF[word] then
    db.spec.on = ON[word] and true or false
    invalidateSpecTips()
    say(db.spec.on and "Especular encendido: chollos y precio normal también en Tranquilo, A tope y la descripción de los objetos."
      or "Especular apagado en Tranquilo, A tope y la descripción de los objetos. El modo Especular sigue disponible (/oro especular).")
    refreshSoon()
    return
  end
  local amount = word
  if word == "presupuesto" then
    amount = Data.Normalize(args[3] or "")
    if amount == "" then say(budgetText()); return end
  end
  if amount == "auto" then
    db.spec.budget = nil
  else
    local gold = tonumber((amount:gsub(",", ".")))
    if not gold or gold ~= gold or gold < 0 or gold > 1000000 then
      say("uso: /oro especular (cambia de modo), /oro especular on|off o /oro especular presupuesto 200 (oro) | auto.")
      return
    end
    db.spec.budget = gold > 0 and math.floor(gold * 10000 + 0.5) or nil -- 0, como en el panel de opciones: el 25 %
  end
  invalidateSpecTips()
  say(budgetText())
  refreshSoon()
end

-- /oro subidor y /oro compartir: lo único de los precios compartidos que sale en el chat, y solo al escribirlo.
local function subidorCommand(args)
  local word = Data.Normalize(args[2] or "")
  local mode = (ON[word] and "on") or (OFF[word] and "off") or ((word == "auto" or word == "automatico") and "auto") or nil
  if word ~= "" and not mode then say("uso: /oro subidor on|off|auto"); return end
  if not relayLoaded() then say("los precios compartidos aún no están cargados: " .. RELAY_RESTART); return end
  local _, current, marker = relayCall("SetSubidor", mode)
  if mode == "on" then
    say("subidor activado: este PC pedirá a la hermandad los precios que se perdió.")
  elseif mode == "off" then
    say("subidor desactivado: este PC solo recoge lo que la hermandad comparte mientras juegas.")
  elseif mode == "auto" then
    say("subidor en automático: se activa si el subidor del PC ha creado su aviso (sal del juego del todo una vez tras instalarlo).")
  elseif current == "on" then
    say("subidor: siempre activado.")
  elseif current == "off" then
    say("subidor: desactivado.")
  else
    say(marker and "subidor: automático (este PC sube precios: sí). Pide a la hermandad los precios que se perdió mientras no estabas."
      or "subidor: automático (este PC sube precios: no).")
  end
  -- 0.6.0: lo que cuenta el aviso del subidor (último envío, problemas, si parece cerrado).
  local okLines, lines = relayCall("UploaderLines")
  if okLines and type(lines) == "table" then
    for _, k in ipairs({"base", "warn", "stale"}) do if lines[k] then say(lines[k]) end end
  end
end

-- /oro guardar: en el PC del subidor, recarga (con las mismas comprobaciones que el botón «Guardar y subir»).
local function saveCommand()
  if not relayLoaded() then say("los precios compartidos aún no están cargados: " .. RELAY_RESTART); return end
  if not uploaderMode() then say("Este PC no sube precios: no hace falta (tus precios llegan al panel por la hermandad).") return end
  local ok, why = reloadNow()
  if not ok then say(why) end
end

-- /oro escanear [ahora|lista|parar|auto|proponer|off]: lo hace y contesta con una línea.
local SCAN_WORDS = {[""] = "", ahora = "", lista = "lista", parar = "parar", stop = "parar", auto = "auto",
                    automatico = "auto", proponer = "proponer", propon = "proponer", off = "off", boton = "off"}
local function scanCommand(args)
  if not scannerLoaded() then say("el escáner de la subasta aún no está cargado: " .. RELAY_RESTART); return end
  local word = SCAN_WORDS[Data.Normalize(args[2] or "")]
  if not word then say("uso: /oro escanear [lista|parar|auto|proponer|off]"); return end
  local ok, line = scannerCall("Command", word)
  if ok and type(line) == "string" and line ~= "" then
    say(line:sub(1, 1):lower() .. line:sub(2))
  elseif not ok then
    say("error en el escáner: " .. tostring(line))
  end
  Core.UpdatePanel()
end

local function shareCommand(args)
  if not relayLoaded() then say("los precios compartidos aún no están cargados: " .. RELAY_RESTART); return end
  local okShare, sharing = relayCall("Share")
  sharing = okShare and sharing == true
  local value = Data.Normalize(args[2] or "") == "" and sharing or onOff(args[2], sharing)
  if value == nil then say("uso: /oro compartir on|off"); return end
  if Data.Normalize(args[2] or "") ~= "" then relayCall("SetShare", value) end
  say(value and "compartir precios con la hermandad: activado."
    or "compartir precios con la hermandad: desactivado: tus escaneos ya no se comparten (sigues viendo los de la hermandad).")
end

local function tableCommand()
  local text, count, hint = History.Table()
  if count == 0 then
    say("aún no hay precios guardados en este mercado: escanea la subasta con Oro de Hermandad.")
    return
  end
  safely("la tabla", UI.ShowText, "Oro de Hermandad · tabla de precios", text, hint)
  say("tabla de " .. objects(count) .. ": cópiala de la ventana (Ctrl+C) y pégala en Excel.")
end

-- /oro reino [<nombre>|borrar]: el reino del mercado («Reino-Facción»), del almacén de la hermandad y de los precios
-- compartidos (Data.Realm). WoW Forever ya no lo da: desde la 0.6.1 los addons de la hermandad se ponen de acuerdo solos
-- (Guild.lua, mensaje M1) y a mano solo hace falta con compañeros de versiones anteriores. Si el juego lo da (y no hay uno
-- de tu hermandad), no se deja ponerlo a mano.
local function realmLine()
  local realm, source = Data.Realm()
  return "reino: " .. realm .. " (" .. (Data.REALM_SOURCE_TEXT[source] or source) .. "). Mercado: " .. marketKey() .. "."
end

-- Otro reino: otro mercado y otro almacén de la hermandad (lo de la hermandad pasa al nuevo); todo se rehace con el
-- nuevo, también la primera pasada de «Cuándo vender». El historial, el escáner y los precios compartidos leen el
-- mercado al usarlo (History.CurrentMarket); lo guardado con el de antes se queda donde está.
-- Los precios compartidos también: tu código en el nuevo y, en el PC del subidor, otra vez la petición de lo que se
-- perdió (Relay.MarketChanged). lastMarket: el mercado que se está usando (para ver si cambia, followMarket).
local lastMarket
local function marketChanged()
  Guild.UpdateKey()
  lastMarket = marketKey()
  timingCall("MarketChanged")
  relayCall("MarketChanged")
  invalidateMembers(); invalidateSpecTips(); refreshSoon()
end

-- Los compañeros que siguen con la 0.6.0 no se enteran: con otro mercado, sus precios ya no llegan (tampoco al panel, si
-- este es el PC del subidor) hasta que actualicen.
local function guildMarketNotice()
  say("tu hermandad usa el mercado " .. marketKey() .. ": a partir de ahora tus precios van ahí. Si algún compañero "
    .. "sigue con la 0.6.0 en otro mercado, sus precios no te llegan hasta que actualice a la 0.6.1.")
end

-- 0.6.1: el reino también puede cambiar cuando se sabe la hermandad (al entrar, la hermandad carga unos segundos
-- después del addon): el que usa tu hermandad lo recuerda la cuenta para cada hermandad (Data.Realm). Tras
-- Guild.UpdateKey, si el mercado ya no es el de antes, lo mismo que con /oro reino (y, si es el de tu hermandad, el aviso).
local function followMarket()
  local key = marketKey()
  if lastMarket and key ~= lastMarket then
    marketChanged()
    local _, source = Data.Realm()
    if source == "hermandad" then guildMarketNotice() end
  end
  lastMarket = key
end

-- 0.6.1: tu hermandad usa otro reino (Guild.lua, mensaje M1). "adoptado": el tuyo pasa a ser el suyo (como con
-- /oro reino, con un aviso); "manual": el tuyo lo pusiste con /oro reino, el suyo es menor y no cambia, pero se avisa
-- una vez por reino y sesión; "otro": un compañero usa uno mayor que el tuyo puesto a mano (que puede ser el bueno,
-- como aconsejaba la 0.6.0, o estar mal escrito): se dice sin dar por hecho que sea el de tu hermandad; "confirmado":
-- el mercado no cambia, pero lo de la hermandad guardado con el reino de antes ya está en el de ahora (se repinta);
-- "nadie": un compañero pregunta y nadie conectado tiene un reino que se diga (cada uno puede estar en un mercado
-- distinto); "olvidado": un compañero sigue con uno que olvidaste con /oro reino borrar (no se toma; una vez por reino y
-- sesión).
local realmWarned = {}
local function guildRealm(kind, realm)
  if kind == "adoptado" then
    marketChanged()
    guildMarketNotice()
  elseif kind == "confirmado" then
    invalidateMembers(); refreshSoon()
  elseif kind == "nadie" and not realmWarned.nadie then
    realmWarned.nadie = true
    local _, source = Data.Realm()
    say("un compañero de tu hermandad pregunta qué reino usáis y ningún conectado lo sabe: este personaje usa el "
      .. "mercado " .. marketKey() .. (source == "manual" and ", puesto con /oro reino (el addon no lo dice hasta "
      .. "conocerlo)" or " (el addon no lo dice: lo saca de tu cuenta y puede ser de otro mundo)") .. ". Hasta que "
      .. "entre alguien que ya use el de tu hermandad, podéis estar en mercados distintos sin compartir precios: compara "
      .. "con el /oro reino de tus compañeros.")
  elseif kind == "olvidado" and not realmWarned[kind .. realm] then
    realmWarned[kind .. realm] = true
    local mine, ours = marketKey(), Data.Realm()
    say("un compañero de tu hermandad sigue con el mercado " .. realm .. (mine:match("%-[^%-]*$") or "") .. ", que "
      .. "olvidaste con /oro reino borrar: este personaje no lo toma y sus precios van a " .. mine .. ". Para que lo "
      .. "deje, que ponga a mano " .. (Data.RealmCandidate(ours) and "el tuyo en ese personaje: /oro reino " .. ours
      or "el bueno en ese personaje: /oro reino <nombre>") .. ". Si era el bueno: /oro reino " .. realm .. ".")
  elseif (kind == "manual" or kind == "otro") and not realmWarned[kind .. realm] then
    realmWarned[kind .. realm] = true
    local mine = marketKey()
    local theirs = realm .. (mine:match("%-[^%-]*$") or "")
    if kind == "manual" then
      say("tu hermandad usa el mercado " .. theirs .. ", pero este personaje tiene puesto el suyo con /oro reino y sus "
        .. "precios van a " .. mine .. ". Para usar el de tu hermandad: /oro reino borrar.")
    else
      say("un compañero de tu hermandad usa el mercado " .. theirs .. "; este personaje usa " .. mine .. ", puesto con "
        .. "/oro reino. Si lo pusiste mal, /oro reino borrar vuelve a lo automático.")
    end
  end
end

local function realmCommand(input)
  local rest = (input or ""):match("^%s*%S+%s*(.-)%s*$") or ""
  local _, source = Data.Realm()
  if rest == "" then
    say(realmLine())
    if source == "hermandad" then
      -- Sin hermandad (la dejó), borrar solo lo quita de este personaje: no hay hermandad para la que olvidarlo.
      local inGuild = type(IsInGuild) == "function" and IsInGuild()
      say("lo acuerdan solos los addons de tu hermandad con la 0.6.1: todos los que la tienen usan el mismo mercado. "
        .. (inGuild and "Si no es el bueno, /oro reino borrar lo olvida y ya no lo toma de tus compañeros."
          or "Si no es el bueno, /oro reino borrar lo quita."))
    elseif source ~= "juego" then
      say("para compartir precios, todos en la hermandad tienen que usar el mismo: desde la 0.6.1 el addon lo acuerda "
        .. "solo con los compañeros que también la tienen, en cuanto coincidáis conectados. Si alguno sigue con una "
        .. "versión anterior, que actualice (/oro reino <nombre> lo pone a mano, pero este personaje deja de seguir el "
        .. "de tu hermandad; /oro reino borrar vuelve a lo automático).")
    end
    return
  end
  if Data.Normalize(rest) == "borrar" then
    local result, old = Data.SetRealm(false)
    if result == "hermandad" then
      say("he olvidado el reino de tu hermandad, " .. tostring(old) .. ", en este personaje (y, para esta hermandad, en "
        .. "tu cuenta): ya no lo toma aunque lo diga un compañero, y el addon acuerda otro con los conectados (si alguno "
        .. "sigue con él, te avisa). Si era el bueno: /oro reino " .. tostring(old) .. ". Ahora, " .. realmLine())
    elseif source == "manual" or source == "hermandad" then
      say("he borrado el reino guardado de este personaje. Ahora, " .. realmLine())
    elseif source == "juego" then
      say("el juego da el reino (" .. Data.Realm() .. ") y es el que se usa: no hay nada que borrar.")
    else
      say("este personaje no tiene un reino puesto a mano ni tomado de tu hermandad: sigue con lo automático, "
        .. realmLine() .. " Si no es el bueno, ponlo a mano: /oro reino <nombre>.")
    end
  elseif source == "juego" then
    say("el juego da el reino (" .. Data.Realm() .. ") y es el que se usa: no hace falta ponerlo a mano.")
    return
  else
    local realm, known = Data.SetRealm(rest)
    if not realm then
      say("uso: /oro reino (lo enseña), /oro reino <nombre> (de 1 a 64 letras, sin «|») o /oro reino borrar.")
      return
    end
    say("reino de este personaje: " .. realm .. ". Mercado: " .. marketKey() .. ". Para compartir precios, tu hermandad "
      .. "tiene que usar el mismo (cada uno lo ve con /oro reino).")
    if not known then
      -- El mercado distingue mayúsculas: «camwow…» y «CAMWOW…» no comparten nada.
      say("ojo: las mayúsculas cuentan. Escríbelo exactamente igual que sale en el /oro reino de tus compañeros.")
    end
  end
  -- Otro reino: otro mercado (y, si cuenta, se lo dice a la hermandad: Guild.UpdateKey).
  marketChanged()
end

local function probeCommand()
  local lines = History.Probe()
  if not relayLoaded() then
    lines[#lines + 1] = "Precios compartidos: aún no están cargados: " .. RELAY_RESTART
  else
    local ok, line = relayCall("MarkerProbeLine")
    if ok and line then lines[#lines + 1] = line end
  end
  -- 0.6.0: escáner de la subasta y «Cuándo vender» (con la línea «Capas»), solo cifras.
  local okScanner, scannerLines = scannerCall("ProbeLines")
  if not scannerLoaded() then
    lines[#lines + 1] = "Escáner de la subasta: aún no está cargado: " .. RELAY_RESTART
  elseif okScanner and type(scannerLines) == "table" then
    for _, line in ipairs(scannerLines) do lines[#lines + 1] = line end
  end
  local okTiming, timingLines = timingCall("ProbeLines")
  if not timingLoaded() then
    lines[#lines + 1] = "Cuándo vender: aún no está cargado: " .. RELAY_RESTART
  elseif okTiming and type(timingLines) == "table" then
    for _, line in ipairs(timingLines) do lines[#lines + 1] = line end
  end
  say("sondeo (también en la ventana, para copiarlo y pegarlo en una incidencia):")
  for _, line in ipairs(lines) do print("  " .. line) end
  safely("el sondeo", UI.ShowText, "Oro de Hermandad · sondeo", table.concat(lines, "\n"),
    "Ya está todo seleccionado: Ctrl+C y pégalo en la incidencia. No lleva nombres de personajes ni tu oro.")
end

-- Palabras de cada modo (además, «a tope» en dos palabras y /oro especular, que tiene sus opciones).
local MODE_WORDS = {tranquilo = "lazy", lazy = "lazy", atope = "farm", tope = "farm", farm = "farm"}

local function handleSlash(input)
  local args = {}
  for word in (input or ""):gmatch("%S+") do args[#args + 1] = word end
  local cmd = Data.Normalize(args[1] or "")
  if cmd == "" then
    toggleWindow()
  elseif MODE_WORDS[cmd] or (cmd == "a" and Data.Normalize(args[2] or "") == "tope") then
    Core.SetMode(MODE_WORDS[cmd] or "farm")
  elseif cmd == "especular" or cmd == "spec" then
    specCommand(args)
  elseif cmd == "estado" or cmd == "status" then
    printStatus()
  elseif cmd == "comprar" then
    shop()
  elseif cmd == "sync" then
    if not (type(IsInGuild) == "function" and IsInGuild()) then say("no estás en ninguna hermandad."); return end
    Guild.Announce(true); Guild.Request(); importRosterSoon() -- true: tus datos salen aunque no hayan cambiado
    local okAsk, asked = relayCall("Ask") -- en el PC con el subidor, también los precios que se perdió
    say("he enviado tus datos a la hermandad y le he pedido los suyos"
      .. ((okAsk and asked == "sent") and ", y también los precios que este PC se perdió." or "."))
  elseif cmd == "subidor" then
    subidorCommand(args)
  elseif cmd == "escanear" or cmd == "scan" then
    scanCommand(args)
  elseif cmd == "cuando" then
    cuandoCommand((input or ""):match("^%s*%S+%s*(.-)%s*$"))
  elseif cmd == "guardar" then
    saveCommand()
  elseif cmd == "compartir" then
    shareCommand(args)
  elseif cmd == "auto" then
    setFlag("auto", args[2], function() return db.autoOpen end, function(v) db.autoOpen = v end)
  elseif cmd == "sonido" then
    setFlag("sonido", args[2], function() return db.sound end, function(v) db.sound = v end)
  elseif cmd == "info" or cmd == "tooltip" then
    setFlag("info", args[2], function() return db.tooltip ~= false end, function(v) db.tooltip = v end)
  elseif cmd == "minimapa" then
    setFlag("minimapa", args[2], function() return db.minimap.show ~= false end, function(v) Extras.SetMinimapShown(v) end)
  elseif cmd == "opciones" or cmd == "config" then
    openOptions()
  elseif cmd == "tabla" then
    tableCommand()
  elseif cmd == "sondeo" then
    probeCommand()
  elseif cmd == "reino" then
    realmCommand(input)
  elseif cmd == "vigilar" then
    watchCommand(input)
  elseif cmd == "olvidar" then
    forgetCommand(input)
  elseif cmd == "sesion" then
    if Data.Normalize(args[2] or "") == "reset" then Money.Start(cdb, true); say("sesión reiniciada."); return end
    local s = Money.Stats()
    if not s then say("sin datos de sesión todavía."); return end
    say(string.format("sesión de %d min: %s netos (%s por hora). Ganado %s, gastado %s.", math.floor(s.seconds / 60),
      Engine.Money(s.net), Engine.Money(s.perHour), Engine.Money(s.earned), Engine.Money(s.spent)))
  elseif cmd == "comision" then
    local pct = tonumber(args[2] or "")
    if pct and pct >= 0 and pct < 50 then
      db.cut = pct / 100
      say("comisión de la subasta: " .. pct .. " %.")
      refreshSoon()
    else
      say("uso: /oro comision 5 (porcentaje). Ahora: " .. math.floor(cut() * 1000 + 0.5) / 10 .. " %.")
    end
  elseif cmd == "amigo" then
    if Data.Normalize(args[2] or "") == "borrar" and args[3] then
      local removed = Guild.Remove(args[3])
      say(removed and ("he quitado a " .. removed .. " de tu lista.") or ("no encuentro a " .. args[3] .. "."))
      invalidateMembers(); refreshSoon()
    else
      local name, profKey, rank = args[2], Data.ProfessionKey(args[3] or ""), tonumber(args[4] or "")
      local valid = name and profKey and rank and rank == rank and Guild.NormalizeName(name)
      local saved = valid and Guild.SetManual(name, profKey, rank)
      if not valid then
        say("uso: /oro amigo Nombre profesión nivel (ej.: /oro amigo Ana ingenieria 150)")
      elseif not saved then
        say("la hermandad aún no ha cargado: prueba otra vez en unos segundos.")
      else
        say(saved .. ": " .. Data.PROFESSIONS[profKey].label .. " " .. math.floor(rank) .. ".")
        invalidateMembers(); refreshSoon()
      end
    end
  else
    for _, line in ipairs(HELP) do say(line) end
  end
end

---------------------------------------------------------------------------
-- Eventos
---------------------------------------------------------------------------
local events = CreateFrame("Frame")
local handlers = {}

function handlers.ADDON_LOADED(name)
  if name ~= ADDON then return end
  local dbLoaded = type(OroHermandadDB) == "table" -- para el sondeo: ¿cargó el juego los datos guardados?
  OroHermandadDB = type(OroHermandadDB) == "table" and OroHermandadDB or {}
  OroHermandadCharDB = type(OroHermandadCharDB) == "table" and OroHermandadCharDB or {}
  db, cdb = OroHermandadDB, OroHermandadCharDB
  -- El reino (WoW Forever ya no lo da): dónde se recuerda, y lo guardado que no valga, fuera. Antes que la hermandad y
  -- el historial, que lo usan.
  Data.RealmInit(db, cdb)
  for key, value in pairs(DEFAULTS) do if db[key] == nil then db[key] = value end end
  if not Engine.MODES[db.mode] then db.mode = "lazy" end
  db.window = type(db.window) == "table" and db.window or {}
  db.prices = type(db.prices) == "table" and db.prices or {}
  db.dbUpdated = type(db.dbUpdated) == "table" and db.dbUpdated or {} -- último escaneo terminado, por reino y facción
  db.fullScan = type(db.fullScan) == "table" and db.fullScan or {}    -- último escaneo completo terminado
  db.scanRows = type(db.scanRows) == "table" and db.scanRows or {}    -- resultados del último resumen que contó
  db.lastDBUpdate = nil -- formato de la versión 0.1
  -- Especular: on = también en Tranquilo, A tope y la descripción de los objetos; budget = presupuesto fijo (cobre).
  db.spec = type(db.spec) == "table" and db.spec or {}
  if type(db.spec.on) ~= "boolean" then db.spec.on = true end
  if not (type(db.spec.budget) == "number" and db.spec.budget >= 0 and db.spec.budget == math.floor(db.spec.budget)) then
    db.spec.budget = nil
  end
  cdb.profs = type(cdb.profs) == "table" and cdb.profs or {}
  cdb.profMax = type(cdb.profMax) == "table" and cdb.profMax or {}
  cdb.recipes = type(cdb.recipes) == "table" and cdb.recipes or {}
  cdb.merchant = type(cdb.merchant) == "table" and cdb.merchant or {} -- precios de mercader de este personaje

  refreshSoon = throttle(0.5, Core.Refresh)
  scanTradeSkillSoon = throttle(1, scanTradeSkill)
  announceSoon = throttle(30, function() Guild.Announce() end)
  local rosterKey
  importRosterSoon = throttle(5, function()
    safely("el roster", function()
      local key = Guild.UpdateKey()
      followMarket() -- la hermandad que carga tarde puede traer su reino (0.6.1)
      -- Solo si cambió algo: el cliente manda GUILD_ROSTER_UPDATE cada vez que alguien entra o sale del juego.
      local _, changed = Guild.ImportRoster()
      if changed or key ~= rosterKey then rosterKey = key; invalidateMembers(); refreshSoon() end
    end)
  end)
  scanBankSoon = throttle(0.5, scanBank)
  -- El historial se escribe por tandas: un escaneo grande termina de grabarse segundos después del evento de
  -- Auctionator (y la importación diaria y los depósitos, también por tandas). Al acabar, ventana y descripciones
  -- se rehacen con lo nuevo.
  History.OnChange(function() invalidateSpecTips(); refreshSoon() end)

  SLASH_OROHERMANDAD1, SLASH_OROHERMANDAD2 = "/oro", "/orohermandad"
  SlashCmdList.OROHERMANDAD = handleSlash

  Prices.Init(db.prices, cdb.merchant)
  Guild.Init(db, selfInfo, cdb)
  Guild.OnRealmChange(guildRealm)
  local modes = {}
  for _, key in ipairs(Engine.MODE_ORDER) do modes[#modes + 1] = {key = key, label = Engine.MODES[key].label} end
  safely("la ventana", UI.Create, {position = db.window, onMode = Core.SetMode, onRefresh = Core.Refresh,
    onShop = shop, onOptions = openOptions, onTable = tableCommand, modes = modes, onSave = onSave,
    onCuando = function() cuandoCommand("") end})
  Extras.Init(db, toggleWindow, openOptions)
  Tooltip.Install(tooltipLines)
  -- Historial de precios: se limpia, se poda y se deja en 2 MB como mucho (4 MB lo de los compañeros). Si falla,
  -- OroHermandadHist se queda como lo cargó el juego (y se guarda igual al salir) y no se graba nada en esta sesión.
  safely("el historial de precios", function()
    OroHermandadHist = History.Load(OroHermandadHist, {db = db, market = marketKey, version = Core.VERSION,
                                                       dbLoaded = dbLoaded})
  end)
  lastMarket = marketKey() -- el de partida (followMarket)
  -- Precios compartidos con la hermandad: sin nada en el chat (un fallo queda para /oro sondeo). Lo que llega de los
  -- compañeros repinta igual que un escaneo propio.
  local okRelay, relayError = relayCall("Init", db, cdb)
  if not okRelay and relayLoaded() then ns.Relay.lastError = tostring(relayError) end
  relayCall("OnChange", function() invalidateSpecTips(); refreshSoon() end)
  -- 0.6.0: el escáner propio de la subasta. REPLICATE_ITEM_LIST_UPDATE solo se escucha cuando él lo pide (listen):
  -- dentro de los 60 s que siguen a una petición de la subasta entera.
  scannerCall("Init", db, cdb, {
    listen = function(on)
      if on then pcall(events.RegisterEvent, events, "REPLICATE_ITEM_LIST_UPDATE")
      else pcall(events.UnregisterEvent, events, "REPLICATE_ITEM_LIST_UPDATE") end
    end,
    onScanDone = function(kind, whole, t)
      local key = marketKey()
      db.dbUpdated[key] = t or time()
      if whole then db.fullScan[key] = t or time() end
      lastAhWarning = nil
      invalidateSpecTips()
      refreshSoon()
    end,
    -- Un resumen de Auctionator que se retuvo por si llegaba el escaneo completo: se graba con su hora si pasa el
    -- filtro (un escaneo cada 30 min y 8 al día); si no, solo refresca.
    onSummaryRelease = function(summary, record)
      if record then safely("el historial de precios", History.Record, "summary", summary.data, true, {t = summary.t}) end
      refreshSoon()
    end,
    onState = function() Core.UpdatePanel() end,
    say = say,
    windowShown = function() return UI.IsShown() end,
  })
  -- «Cuándo vender»: escucha cada punto que se escribe (lo tuyo y lo de compañeros).
  timingCall("Init", db)
  -- «Guardar y subir» aparece en el PC del subidor en cuanto hay algo nuevo guardado (un escaneo tuyo o de un compañero).
  History.OnPoint(function(event)
    if event ~= "done" then return end
    unsavedScans = unsavedScans + 1
    if unsavedScans == 1 then refreshSoon() end
  end)
  Extras.RegisterSettings(Core)
end

-- Un escaneo de Auctionator ha terminado: kind "full" (completo, el de replicate) o "summary" (el de resumen, el que
-- Auctionator hace por defecto); rows = cuántos resultados trae (nil si no se sabe) y data = esos resultados, que
-- History.lua guarda para la lista vigilada: la vela del día solo con escaneos enteros, puntos con cualquiera.
-- El completo recorre la subasta entera: lo que no salió en él no está a la venta (ctx.fullScanAt).
-- El de resumen también, salvo si durante él se busca algo (barra de búsqueda, pestaña Compras, «Comprar lo que
-- falta»): Auctionator lo da por terminado solo con los resultados de esa búsqueda. Por eso solo cuenta si trae al
-- menos la mitad de resultados que el último que contó (y un mínimo); uno más corto es una búsqueda: refresca, pero
-- no fecha los precios, y rebaja un poco la referencia (si la subasta encoge de verdad, el siguiente ya cuenta).
-- Sin rows (versión de Auctionator que no los pasa) se fecha el escaneo, pero no cuenta como completo.
-- fromClient: el respaldo con el evento del cliente (sin EventBus). Llega antes de que Auctionator procese el escaneo,
-- así que no se graba en el historial (la importación diaria de su historial lo cubre).
-- Aquí se repinta lo que cambia en el acto (fechas y avisos); lo que el escaneo deja en el historial se repinta
-- cuando History termina de escribirlo (History.OnChange, en ADDON_LOADED).
-- Con el escáner propio, un escaneo hecho en la subasta neutral (goblin) o en una que no se sabe solo refresca: es otro
-- mercado y no se graba, ni se fecha, ni cuenta para la referencia de filas.
local function scanFinished(kind, rows, data, fromClient)
  local okHouse, visitHouse = scannerCall("VisitHouse")
  if okHouse and (visitHouse == "neutral" or visitHouse == "unknown") then refreshSoon(); return end
  local key, now = marketKey(), time()
  local whole = kind == "full"
  if kind == "summary" and type(rows) == "number" then
    local last = tonumber(db.scanRows[key]) or 0
    whole = rows >= math.max(SCAN_MIN_ROWS, SCAN_MIN_SHARE * last)
    db.scanRows[key] = whole and rows or math.max(rows, math.floor(last * SCAN_DECAY))
    -- Cortado por una búsqueda: con el escáner propio solo refresca. Un punto suyo sin el filtro de grabado se juntaría
    -- con el escaneo completo que llega después (menos de 30 min) y su venta medida quedaría con otra hora.
    if not whole then
      if not scannerLoaded() then safely("el historial de precios", History.Record, kind, data, false) end
      refreshSoon()
      return
    end
  end
  if not fromClient then
    if not scannerLoaded() then
      safely("el historial de precios", History.Record, kind, data, whole)
    elseif kind == "summary" and whole then
      -- Con el escáner propio: el resumen entero espera por si llega el escaneo completo de esta visita (que lo
      -- sustituye); si no llega, se graba con su hora al soltarlo (onSummaryRelease, también al salir o recargar).
      -- Su hora es la del servidor, como la de todos los escaneos (time() es el reloj del PC).
      local ok = scannerCall("HoldSummary", {t = History.Now() or time(), rows = rows, data = data, market = key})
      if not ok then safely("el historial de precios", History.Record, kind, data, whole) end
    end
    -- Con el escáner propio, nada más se graba aquí: el escaneo completo de Auctionator lo lee el escáner (gancho en
    -- ReplicateItems) y un resumen sin número de filas no se sabe si es entero (solo refresca, como uno cortado).
  end
  db.dbUpdated[key] = now
  if whole then db.fullScan[key] = now end
  lastAhWarning = nil
  invalidateSpecTips()
  refreshSoon()
end

function handlers.PLAYER_LOGIN()
  -- Cualquier búsqueda en la subasta actualiza la base de Auctionator: se refresca, pero solo un escaneo terminado
  -- cuenta como «precios al día».
  Prices.Watch(function() refreshSoon() end)
  Prices.WatchScans(scanFinished)
  Prices.HookInvoices()
  updateProfessions()
  safely("el botón del minimapa", Extras.CreateMinimapButton)
  if type(C_GuildInfo) == "table" and type(C_GuildInfo.GuildRoster) == "function" then pcall(C_GuildInfo.GuildRoster) end
  -- 0.6.1: con la hermandad ya identificada, también el reino que usas (Guild.StartRealm; si aún no ha cargado, en
  -- cuanto se sepa).
  after(15, function()
    Guild.UpdateKey(); followMarket(); Guild.StartRealm(); Guild.Announce(); Guild.Request(); importRosterSoon()
  end)
  -- Después del anuncio: tu código, el aviso del subidor y, en ese PC, la petición de los precios que se perdió.
  after(25, function() relayCall("Login"); refreshSoon() end)
  -- «Cuándo vender»: primera pasada por lo guardado, 30 s después de entrar.
  timingCall("Login")
  -- Recargaste con «Guardar y subir» o /oro guardar: el pie lo dice unos minutos.
  if type(db.savedAt) == "number" then
    if time() - db.savedAt < 600 then
      savedNote = {text = "Guardado a las " .. hhmm(db.savedAt) .. ": si el subidor está abierto, lo envía en unos segundos "
        .. "(la confirmación sale en su ventana).", untilAt = clock() + 300}
    end
    db.savedAt = nil
  end
  -- Una vez al día: rellena con el historial de Auctionator los días que faltan (su base ya está cargada).
  local importTries = 0
  local function importHistory()
    importTries = importTries + 1
    local ok, result = safely("el historial de Auctionator", History.Import)
    if ok and result == "unavailable" and importTries < 3 then after(60, importHistory) end
  end
  after(20, importHistory)
  after(8, function()
    local ok, status = pcall(function() return Engine.DbStatus(Core.Context(), db.mode) end)
    local text = "modo " .. Engine.MODES[db.mode].label .. ". Escribe /oro o pulsa el botón del minimapa."
    if ok and status.level ~= "ok" then text = text .. " |cffffc733" .. status.text .. "|r" end
    say(text)
  end)
end

local guildSettling = false
function handlers.PLAYER_ENTERING_WORLD(isInitialLogin, isReloadingUi)
  Money.Start(cdb, isInitialLogin and not isReloadingUi)
  if guildSettling then return end
  guildSettling = true
  -- Unos segundos después de entrar, IsInGuild() ya es fiable: la hermandad queda identificada (y migrada).
  after(5, function()
    if Guild.Settle then safely("la hermandad", Guild.Settle) end
    invalidateMembers()
    refreshSoon()
  end)
end

-- Con el escáner (0.6.0) solo llega dentro de una ventana de respuesta y se le pasa tal cual (O(1), sin crear nada).
-- Sin él (un /reload tras actualizar), el respaldo de la 0.5.1 si no se oyen los escaneos de Auctionator.
function handlers.REPLICATE_ITEM_LIST_UPDATE()
  local scanner = ns.Scanner
  if scanner then scanner.OnReplicate(); return end
  if not Prices.WatchingScans() and Prices.Available() then scanFinished("full", nil, nil, true) end
end

local function currentSource()
  for _, key in ipairs({"correo", "subasta", "vendedor", "botín"}) do if openNow[key] then return key end end
  return "otros"
end
function handlers.PLAYER_MONEY()
  Money.OnPlayerMoney(currentSource())
  if UI.IsShown() then refreshSoon() end
end
for event, source in pairs({MERCHANT_SHOW = "vendedor", MAIL_SHOW = "correo", LOOT_OPENED = "botín"}) do
  handlers[event] = function() openNow[source] = true end
end
for event, source in pairs({MERCHANT_CLOSED = "vendedor", MAIL_CLOSED = "correo", LOOT_CLOSED = "botín"}) do
  handlers[event] = function() openNow[source] = nil end
end
local merchantShow = handlers.MERCHANT_SHOW
function handlers.MERCHANT_SHOW()
  merchantShow()
  after(0.3, function() if Prices.RecordMerchant() > 0 then refreshSoon() end end)
end

function handlers.SKILL_LINES_CHANGED() updateProfessions() end
function handlers.LEARNED_SPELL_IN_SKILL_LINE() updateProfessions() end
-- En Forever TRADE_SKILL_SHOW llega antes que los datos; la lista está lista en TRADE_SKILL_LIST_UPDATE.
function handlers.TRADE_SKILL_SHOW() tradeSkillRetries = 0; scanTradeSkillSoon() end
function handlers.TRADE_SKILL_LIST_UPDATE() scanTradeSkillSoon() end
function handlers.TRADE_SKILL_DATA_SOURCE_CHANGED() scanTradeSkillSoon() end
function handlers.NEW_RECIPE_LEARNED() scanTradeSkillSoon() end
function handlers.TRADE_SKILL_UPDATE() scanTradeSkillSoon() end -- solo clientes Classic antiguos

function handlers.BAG_UPDATE_DELAYED()
  if bankOpen then scanBankSoon() end
  if UI.IsShown() then refreshSoon() end
end
local function itemLoaded(itemID, success)
  if Items.OnLoaded(itemID, success) and UI.IsShown() then refreshSoon() end
end
handlers.ITEM_DATA_LOAD_RESULT = itemLoaded
handlers.GET_ITEM_INFO_RECEIVED = itemLoaded

-- Banco: el cliente moderno lo abre con el gestor de interacciones; se escuchan ambos caminos.
local BANKER = {}
do
  local kinds = type(Enum) == "table" and Enum.PlayerInteractionType or nil
  if type(kinds) == "table" then
    for _, k in ipairs({"Banker", "CharacterBanker", "AccountBanker"}) do if kinds[k] then BANKER[kinds[k]] = true end end
  end
end
function handlers.BANKFRAME_OPENED() setBankOpen(true) end
function handlers.BANKFRAME_CLOSED() setBankOpen(false) end
function handlers.PLAYER_INTERACTION_MANAGER_FRAME_SHOW(kind) if BANKER[kind] then setBankOpen(true) end end
function handlers.PLAYER_INTERACTION_MANAGER_FRAME_HIDE(kind) if BANKER[kind] then setBankOpen(false) end end
function handlers.PLAYERBANKSLOTS_CHANGED() if bankOpen then scanBankSoon() end end
function handlers.BANK_TABS_CHANGED() if bankOpen then scanBankSoon() end end

function handlers.AUCTION_HOUSE_SHOW()
  scannerCall("OnShow") -- antes que nada: qué subasta es (la de tu facción, la neutral o no se sabe)
  openNow.subasta = true
  Prices.Invalidate()
  if db.autoOpen and not UI.IsShown() then
    UI.Show()
    openedByAH = true
    after(0, function() UI.AttachTo(_G.AuctionHouseFrame) end)
  end
  refreshSoon()
  Core.UpdatePanel()
  -- Depósitos y libros de lotes solo en la subasta de tu facción (la neutral es otro mercado).
  after(3, function() if factionHouse() then safely("los depósitos", History.LearnDeposits) end end)
  after(2, function()
    -- Con el escáner: en la subasta neutral (o dudosa) los precios no son de este mercado, y en modo automático el
    -- escaneo ya viene: no se avisa.
    if scannerLoaded() then
      if not factionHouse() then return end
      local okMode, mode = scannerCall("Mode")
      if okMode and mode == "auto" then return end
    end
    local ok, status = pcall(function() return Engine.DbStatus(Core.Context(), db.mode) end)
    if not ok then return end
    if status.level == "ok" then lastAhWarning = nil; return end
    -- El mismo aviso no se repite (ni suena) en cada visita: solo si cambia o tras un escaneo.
    if status.text == lastAhWarning then return end
    lastAhWarning = status.text
    say("|cffffc733" .. status.text .. "|r")
    Extras.Alert("warn")
  end)
end
function handlers.AUCTION_HOUSE_CLOSED()
  openNow.subasta = nil
  if openedByAH then
    UI.Hide()
    UI.RestorePosition()
  end
  openedByAH = false
  scannerCall("OnClose")
  Core.UpdatePanel()
end

-- Lotes de un objeto vigilado que el jugador ha abierto en la subasta (solo en la de tu facción): el chollo se
-- recalcula con ellos. También es la respuesta de «Escanear la lista».
local function commodityResults(itemID)
  if factionHouse() and History.CaptureBook(itemID) then invalidateSpecTips(); refreshSoon() end
  scannerCall("OnCommodityResults", itemID)
end
handlers.COMMODITY_SEARCH_RESULTS_UPDATED = commodityResults
handlers.COMMODITY_SEARCH_RESULTS_ADDED = commodityResults

-- 0.6.0: lo demás que el escáner necesita de la subasta (todo pasa por scannerCall: sin Scanner.lua no hace nada).
function handlers.ITEM_SEARCH_RESULTS_UPDATED(itemKey) scannerCall("OnItemResults", itemKey) end
function handlers.ITEM_KEY_ITEM_INFO_RECEIVED(itemID) scannerCall("OnItemKeyInfo", itemID) end
function handlers.AUCTION_HOUSE_THROTTLED_SYSTEM_READY() scannerCall("OnThrottle", "AUCTION_HOUSE_THROTTLED_SYSTEM_READY") end
function handlers.AUCTION_HOUSE_THROTTLED_MESSAGE_DROPPED() scannerCall("OnThrottle", "AUCTION_HOUSE_THROTTLED_MESSAGE_DROPPED") end
function handlers.AUCTION_HOUSE_AUCTION_CREATED(auctionID) scannerCall("OnAuctionCreated", auctionID) end
-- La subasta rechazó lo que se estaba publicando (o no deja publicar ahora): el escáner lo olvida.
function handlers.AUCTION_HOUSE_SHOW_ERROR() scannerCall("OnPostFailed") end
function handlers.AUCTION_HOUSE_POST_ERROR() scannerCall("OnPostFailed") end
function handlers.AUCTION_HOUSE_SHOW_FORMATTED_NOTIFICATION(notification, text, auctionID)
  scannerCall("OnNotification", notification, text, auctionID)
end
function handlers.AUCTION_CANCELED(auctionID) scannerCall("OnAuctionGone", auctionID) end
function handlers.COMMODITY_PURCHASED(itemID, quantity) scannerCall("OnPurchase", itemID, quantity or 1) end
function handlers.ITEM_PURCHASED(itemID) scannerCall("OnPurchase", itemID, 1) end
function handlers.COMMODITY_PURCHASE_SUCCEEDED() scannerCall("OnUserAction") end
function handlers.COMMODITY_PURCHASE_FAILED() scannerCall("OnUserAction") end

-- Justo antes de que el juego escriba los SavedVariables (al salir o con cualquier /reload): primero se suelta el
-- resumen de Auctionator retenido (solo está en memoria) y se termina lo que estaba a medio escribir (los escaneos por
-- grabar, con su envío a la hermandad, y el de un compañero a medio aplicar); después, los topes del historial (2 MB lo
-- tuyo y 4 MB lo de los compañeros), las cachés del escáner y «Cuándo vender».
function handlers.PLAYER_LOGOUT()
  scannerCall("ReleaseHeld")
  local ok, err = pcall(History.Flush)
  if not ok then History.lastError = tostring(err) end
  relayCall("Flush")
  ok, err = pcall(History.BeforeSave)
  if not ok then History.lastError = tostring(err) end
  scannerCall("BeforeSave")
  timingCall("BeforeSave")
end

function handlers.PLAYER_GUILD_UPDATE() Guild.UpdateKey(); followMarket(); invalidateMembers(); importRosterSoon() end
function handlers.GUILD_ROSTER_UPDATE() importRosterSoon() end

function handlers.CHAT_MSG_ADDON(prefix, text, channel, sender)
  if prefix ~= Guild.PREFIX then return end
  local ok, changed, isNew = pcall(Guild.OnAddonMessage, prefix, text, channel, sender)
  if ok and changed then
    invalidateMembers()
    refreshSoon()
    if isNew then Extras.Alert("good") end
  end
end

events:SetScript("OnEvent", function(_, event, ...)
  local handler = handlers[event]
  if handler then safely(event, handler, ...) end
end)
local function validEvent(event)
  if type(C_EventUtils) == "table" and type(C_EventUtils.IsEventValid) == "function" then
    local ok, valid = pcall(C_EventUtils.IsEventValid, event)
    return ok and valid
  end
  return true
end
for event in pairs(handlers) do
  -- Con el escáner, REPLICATE_ITEM_LIST_UPDATE solo se registra dentro de una ventana de respuesta (listen).
  if validEvent(event) and not (event == "REPLICATE_ITEM_LIST_UPDATE" and scannerLoaded()) then
    pcall(events.RegisterEvent, events, event)
  end
end
