-- Pruebas del reino de la hermandad (0.6.1, mensaje M1) con varios clientes simulados que se envían mensajes de addon.
-- El caso real: antes del cambio del cliente, el juego daba a personajes del mismo mundo reinos internos distintos
-- («CAMWOWEU4Realm4PvP» al que lo reportó y «CAMWOWEU4Realm6PvP» a Jusep); con el reino vacío cada addon resolvía el
-- suyo de sus datos y la hermandad quedaba partida en dos mercados. Desde la raíz del repositorio:
--   lua5.1 test-lua/test_consensus.lua
package.path = "test-lua/?.lua;" .. package.path
local Stub = require("wow_stub")
local realPrint = print
Stub.install()

local DIR, LEGACY = "addon/OroHermandad/", "test-lua/fixtures/legacy/"
local R4, R6 = "CAMWOWEU4Realm4PvP", "CAMWOWEU4Realm6PvP"
local K4, K6 = R4 .. "-Alliance", R6 .. "-Alliance"
local GUILD = "Los Mineros"
-- Guild.lua de la 0.6.0 (git show oro-hermandad-v0.6.0:addon/OroHermandad/Guild.lua), para probar que no se entera.
local GUILD_060_SHA256 = "e24264ea523cd3560612300ed9a216ce3e7e4e643fceb86a04b4a0bfcd2b046a"

local passed, failed = 0, 0
local cleanup -- (más abajo) fuera de la red todos los clientes de una prueba, acabe como acabe
local function test(name, fn)
  local ok, err = pcall(fn)
  if ok then passed = passed + 1 else failed = failed + 1; realPrint("FALLO: " .. name .. "\n  " .. tostring(err)) end
  cleanup()
end
local function eq(a, b, msg) if a ~= b then error((msg or "") .. ": esperado " .. tostring(b) .. ", obtenido " .. tostring(a), 2) end end
local function has(s, sub) return type(s) == "string" and s:find(sub, 1, true) ~= nil end
local function dump(value)
  if type(value) ~= "table" then return type(value) == "string" and string.format("%q", value) or tostring(value) end
  local keys = {}
  for k in pairs(value) do keys[#keys + 1] = k end
  table.sort(keys, function(a, b) return tostring(a) < tostring(b) end)
  local out = {}
  for _, k in ipairs(keys) do out[#out + 1] = "[" .. dump(k) .. "]=" .. dump(value[k]) end
  return "{" .. table.concat(out, ",") .. "}"
end
local function copy(value)
  if type(value) ~= "table" then return value end
  local out = {}
  for k, v in pairs(value) do out[k] = copy(v) end
  return out
end

---------------------------------------------------------------------------
-- Red simulada (como en test_relay.lua): varios clientes del addon en el mismo Lua
---------------------------------------------------------------------------
-- Las funciones del juego miran `current` (el cliente cuyo código está corriendo); cada temporizador recuerda de quién
-- es; los mensajes de addon llegan a los demás (y, como en el juego, a uno mismo por la hermandad) un momento después.
-- El juego da el reino vacío a todos (WoW Forever desde noviembre de 2026), salvo un cliente con live.
local current
local offset = 1800000000 - Stub.gameTime
local function unix() return math.floor(Stub.gameTime + offset) end
_G.time, _G.GetServerTime = unix, unix

local net = {clients = {}, byName = {}, roster = {}, log = {}}
local timers, timerSeq = {}, 0
_G.C_Timer.After = function(delay, fn)
  timerSeq = timerSeq + 1
  timers[#timers + 1] = {at = Stub.gameTime + (tonumber(delay) or 0), n = timerSeq, owner = current, fn = fn}
end
local function run(seconds)
  local limit = Stub.gameTime + seconds
  for _ = 1, 10000000 do
    local best, index
    for i, t in ipairs(timers) do
      if not best or t.at < best.at or (t.at == best.at and t.n < best.n) then best, index = t, i end
    end
    if not best or best.at > limit then break end
    table.remove(timers, index)
    if best.at > Stub.gameTime then Stub.gameTime = best.at end
    if not (best.owner and best.owner.dead) then
      local prev = current
      current = best.owner
      best.fn()
      current = prev
    end
  end
  if Stub.gameTime < limit then Stub.gameTime = limit end
end

_G.print = function(...)
  local parts = {}
  for i = 1, select("#", ...) do parts[#parts + 1] = tostring(select(i, ...)) end
  local line = table.concat(parts, " ")
  Stub.printed[#Stub.printed + 1] = line
  if current then current.printed[#current.printed + 1] = line end
end
_G.UnitName = function() return current and current.name end
_G.GetNormalizedRealmName = function() return current and current.live or "" end
_G.GetRealmName = function() return current and current.live or "" end
_G.GetPlayerInfoByGUID = function() return nil, nil, nil, nil, nil, current and current.name, current and current.live or "" end
_G.UnitFactionGroup = function() return current and current.faction end
_G.IsInGuild = function() return current ~= nil and current.guild ~= nil end
_G.GetGuildInfo = function()
  if current and current.guild and not current.guildLate then return current.guild, "Miembro", 3, nil end
end
_G.C_GuildInfo.MemberExistsByName = function(name) return net.roster[(name:match("^([^%-]+)"))] == true end
local realRandom = math.random
math.random = function(a, b)
  if current and current.random then return current.random(a, b) end
  if a == nil then return realRandom() end
  if b == nil then return realRandom(a) end
  return realRandom(a, b)
end
-- El azar de un cliente, fijo: frac (de 0 a 1) para math.random() y lo mismo, redondeado, dentro de [a, b].
local function fixed(frac)
  return function(a, b)
    if a == nil then return frac end
    if b == nil then a, b = 1, a end
    return math.floor(a + frac * (b - a) + 0.5)
  end
end

local function fire(c, event, ...)
  local prev = current
  current = c
  for _, f in ipairs(c.frames) do
    if f.__events[event] and f.__scripts.OnEvent then f.__scripts.OnEvent(f, event, ...) end
  end
  current = prev
end

local function deliver(dest, prefix, msg, channel, from)
  timerSeq = timerSeq + 1
  timers[#timers + 1] = {at = Stub.gameTime + 0.05, n = timerSeq, owner = dest, fn = function()
    if not dest.online then return end
    if dest.legacy then dest.received[#dest.received + 1] = dest.receive(prefix, msg, channel, from); return end
    fire(dest, "CHAT_MSG_ADDON", prefix, msg, channel, from)
  end}
end

_G.C_ChatInfo.SendAddonMessage = function(prefix, msg, channel, target)
  local c = assert(current, "envío sin cliente")
  if not c.online then return 9 end
  local entry = {from = c, msg = msg, channel = channel, target = target, at = Stub.gameTime}
  if c.ns then -- el reino que usaba al mandarlo
    local ok, realm = pcall(c.ns.Data.Realm)
    entry.realm = ok and realm or nil
  end
  net.log[#net.log + 1] = entry
  c.sent[#c.sent + 1] = entry
  -- Con el reino vacío el servidor te nombra «Nombre-».
  local from = c.name .. "-" .. (c.live or "")
  if channel == "WHISPER" then
    local dest = net.byName[(target:match("^([^%-]+)"))]
    if not (dest and dest.online) then return 12 end
    deliver(dest, prefix, msg, channel, from)
  elseif channel == "GUILD" then
    for _, other in ipairs(net.clients) do
      -- (o.world: hermandades con el mismo nombre en dos mundos no se oyen entre sí)
      if other.online and other.guild == c.guild and other.world == c.world then deliver(other, prefix, msg, channel, from) end
    end
  end
  return 0
end

-- OroHermandadHist de la 0.5.x con un mercado por clave: {[clave] = hace cuántos segundos se escribió}.
local Spec
local function oldHist(markets)
  local h = {schema = 2, addon = "0.5.1", markets = {}}
  local t = unix()
  local day = Spec.EncodeDays({{d = Spec.DayIndex(t) - 1, lo = 100, hi = 110, last = 105, qty = 50, scans = 2, src = "o"}})
  for key, ago in pairs(markets) do
    h.markets[key] = {items = {[2772] = {n = "Hierro", c = "metal", v = 5, d = day, p = ""}}, dep = {}, updated = t - ago}
  end
  return h
end

-- Nuevo cliente: name, faction, guild (false: sin hermandad), live (reino que da el juego), random, db/cdb/hist (lo que
-- el juego cargaría del archivo; o.realm: un OroHermandadHist de la 0.5.x con ese reino y el personaje con él, como lo
-- dejó la 0.6.0, «datos»; con o.nuevo, un personaje nuevo de esa cuenta, sin reino guardado). o.guildLate: la
-- hermandad aún no ha cargado (GetGuildInfo no da el nombre) hasta que la prueba pone c.guildLate = nil. o.world: su
-- mundo (por defecto, todos en el mismo).
local function newClient(o)
  local c = {name = o.name, faction = o.faction or "Alliance", guild = o.guild == false and nil or (o.guild or GUILD),
             live = o.live, online = true, random = o.random, sent = {}, frames = {}, printed = {}, guildLate = o.guildLate,
             world = o.world}
  net.clients[#net.clients + 1] = c
  net.byName[c.name] = c
  net.roster[c.name] = true
  current = c
  local hist, cdb = o.hist, o.cdb
  if not hist and o.realm then hist = oldHist({[o.realm .. "-" .. c.faction] = 3600}) end
  if cdb == nil and o.realm and not o.nuevo then cdb = {realm = o.realm, realmFrom = "datos"} end
  _G.OroHermandadDB, _G.OroHermandadCharDB, _G.OroHermandadHist = o.db or {}, cdb, hist
  local before = #Stub.frames
  c.ns = Stub.loadAddon(DIR)
  for i = before + 1, #Stub.frames do c.frames[#c.frames + 1] = Stub.frames[i] end
  fire(c, "ADDON_LOADED", "OroHermandad")
  c.DB, c.CharDB = _G.OroHermandadDB, _G.OroHermandadCharDB
  c.slash = SlashCmdList.OROHERMANDAD
  current = nil
  return c
end

-- Un compañero con un Guild.lua antiguo (la 0.6.0 o anteriores), con su propio almacén.
local function legacyClient(file, name)
  local c = {name = name, faction = "Alliance", online = true, guild = GUILD, sent = {}, frames = {}, printed = {},
             legacy = true, received = {}}
  local inst = {}
  current = c
  -- Su Data.lua no pasa por Data.RealmInit: lee las globales. Unas suyas, para no tocar lo de otro cliente.
  _G.OroHermandadDB, _G.OroHermandadCharDB, _G.OroHermandadHist = {}, {}, nil
  for _, f in ipairs({"Data.lua", "Items.lua"}) do assert(loadfile(DIR .. f))("OroHermandad", inst) end
  assert(loadfile(LEGACY .. file))("OroHermandad", inst)
  c.db = {}
  inst.Guild.Init(c.db, function() return {level = 40, profs = {}, crafts = {}} end)
  c.Guild = inst.Guild
  c.relayCalls = 0
  if inst.Guild.SetRelayHandler then inst.Guild.SetRelayHandler(function() c.relayCalls = c.relayCalls + 1 end) end
  c.receive = function(prefix, msg, channel, from)
    local prev = current
    current = c
    local ok, changed = pcall(inst.Guild.OnAddonMessage, prefix, msg, channel, from)
    current = prev
    assert(ok, "la versión antigua falla con «" .. msg .. "»: " .. tostring(changed))
    return {msg = msg, channel = channel, changed = changed}
  end
  net.clients[#net.clients + 1] = c
  net.byName[name] = c
  net.roster[name] = true
  current = nil
  return c
end

local function as(c, fn) local prev = current; current = c; local a, b = fn(); current = prev; return a, b end
local function realmOf(c) return as(c, function() return c.ns.Data.Realm() end) end
local function sourceOf(c) return select(2, realmOf(c)) end
local function market(c) return as(c, function() return c.ns.History.CurrentMarket() end) end
local function slash(c, text) local prev = current; current = c; c.slash(text); current = prev; run(1) end
local function login(c, seconds)
  fire(c, "PLAYER_LOGIN")
  fire(c, "PLAYER_ENTERING_WORLD", true, false)
  run(seconds or 60)
end
local function logout(c)
  fire(c, "PLAYER_LOGOUT")
  c.online, c.dead = false, true
  for i, other in ipairs(net.clients) do if other == c then table.remove(net.clients, i) break end end
  if net.byName[c.name] == c then net.byName[c.name] = nil end
  net.roster[c.name] = nil
  if c.legacy then return end
  return {db = copy(c.DB), cdb = copy(c.CharDB), hist = copy(c.ns.History.Hist())}
end
local function said(c, text) for _, line in ipairs(c.printed) do if has(line, text) then return true end end return false end
-- Mensajes M1 del registro de la red desde la posición from (o todos).
local function m1(from)
  local out = {}
  for i = (from or 1), #net.log do if net.log[i].msg:match("^M1|") then out[#out + 1] = net.log[i] end end
  return out
end
local function m1Text(list)
  local out = {}
  for _, e in ipairs(list) do out[#out + 1] = e.from.name .. ":" .. e.msg end
  return table.concat(out, ", ")
end
-- Un escaneo completo (como lo deja el escáner): el hierro y el cobre a estos precios.
local function scan(c, lo)
  as(c, function() c.ns.History.RecordAggregate("full", {[2772] = {lo = lo, qty = 20, qty5 = 5}, [2770] = {lo = 30, qty = 40, qty5 = 10}}, true) end)
  run(60)
end
local function obsIn(c, key)
  local m = c.ns.History.Hist().markets[key]
  local n = 0
  for _ in pairs(m and m.obs or {}) do n = n + 1 end
  return n
end
-- Nadie escribió un error interno en el chat.
local function finish()
  for _, c in ipairs(net.clients) do
    for _, line in ipairs(c.printed) do assert(not has(line, "error"), c.name .. ": " .. line) end
    if not c.legacy then eq(c.ns.Guild.realmError, nil, c.name .. ": Guild.realmError") end
  end
end
cleanup = function()
  for i = #net.clients, 1, -1 do logout(net.clients[i]) end
  run(5)
end
local NOTICE4 = "tu hermandad usa el mercado " .. K4 .. ": a partir de ahora tus precios van ahí."

do
  current = nil
  local probe = {}
  for _, f in ipairs({"Spec.lua"}) do assert(loadfile(DIR .. f))("OroHermandad", probe) end
  Spec = probe.Spec
end

---------------------------------------------------------------------------
-- 1. El caso real: dos reinos en la misma hermandad
---------------------------------------------------------------------------
test("Jusep (Realm6) entra después del que lo reportó (Realm4): oye el menor, pasa a él y se pasan precios", function()
  local ana = newClient({name = "Ana", realm = R4, random = fixed(0)})
  login(ana)
  eq(realmOf(ana), R4); eq(sourceOf(ana), "datos"); eq(market(ana), K4)
  local first = #net.log + 1
  local jusep = newClient({name = "Jusep", realm = R6, random = fixed(0)})
  eq(realmOf(jusep), R6, "antes de oír a nadie"); eq(sourceOf(jusep), "datos")
  login(jusep, 120)
  local msgs = m1(first)
  eq(m1Text(msgs), "Jusep:M1|" .. R6 .. ", Ana:M1|" .. R4, "Jusep dice el suyo y Ana le responde con el menor")
  for _, e in ipairs(msgs) do eq(e.channel, "GUILD") end
  eq(realmOf(jusep), R4); eq(sourceOf(jusep), "hermandad"); eq(market(jusep), K4)
  eq(realmOf(ana), R4, "Ana no cambia"); eq(market(ana), K4)
  assert(said(jusep, NOTICE4), "Jusep lo ve en el chat: " .. table.concat(jusep.printed, " | "))
  -- Y que los de la 0.6.0 en otro mercado ya no le llegan (si es el PC del subidor, tampoco al panel).
  assert(said(jusep, NOTICE4 .. " Si algún compañero sigue con la 0.6.0 en otro mercado, sus precios no te llegan "
    .. "hasta que actualice a la 0.6.1."), table.concat(jusep.printed, " | "))
  eq(said(ana, "tu hermandad usa"), false, "Ana no recibe aviso")
  -- Recordado para el personaje y, por facción, para la cuenta. Sin nombres.
  eq(jusep.CharDB.realm, R4); eq(jusep.CharDB.realmFrom, "hermandad")
  eq(jusep.DB.agreedRealms.Alliance[GUILD], R4); eq(jusep.DB.agreedRealms.Horde, nil)
  -- El almacén de la hermandad sigue al reino nuevo; lo guardado con el de antes se queda.
  eq(as(jusep, jusep.ns.Guild.UpdateKey), R4 .. "/" .. GUILD)
  assert(jusep.ns.History.Hist().markets[K6], "su mercado de antes sigue ahí")
  -- Ya se pasan precios: un escaneo de cada uno llega al otro, en el mismo mercado.
  local scans = #net.log + 1
  scan(ana, 100)
  eq(obsIn(jusep, K4), 1, "Jusep guarda el escaneo de Ana en " .. K4)
  scan(jusep, 110)
  eq(obsIn(ana, K4), 1, "y Ana, el de Jusep")
  local p3 = 0
  for i = scans, #net.log do
    local e = net.log[i]
    if e.msg:match("^P3|") then p3 = p3 + 1; assert(has(e.msg, as(ana, function() return ana.ns.Relay.MarketTag(K4) end)), e.msg) end
  end
  eq(p3, 2, "un P3 de cada uno, con la etiqueta de " .. K4)
  -- Más tarde ya no se dice nada más (nadie nuevo).
  local later = #net.log + 1
  run(1800)
  eq(#m1(later), 0, "sin más mensajes M1")
  -- Al volver a entrar, Jusep sigue en el de la hermandad sin oír a nadie.
  local sv = logout(jusep)
  local jusep2 = newClient({name = "Jusep", db = sv.db, cdb = sv.cdb, hist = sv.hist})
  eq(realmOf(jusep2), R4); eq(sourceOf(jusep2), "hermandad")
  finish()
end)

test("En el otro orden (Jusep ya estaba): oye el anuncio de Ana al entrar y pasa a él; Ana no necesita responder", function()
  local jusep = newClient({name = "Jusep", realm = R6, random = fixed(0)})
  login(jusep)
  eq(realmOf(jusep), R6)
  local first = #net.log + 1
  local ana = newClient({name = "Ana", realm = R4, random = fixed(0)})
  login(ana, 120)
  eq(m1Text(m1(first)), "Ana:M1|" .. R4, "solo el anuncio de Ana")
  eq(realmOf(jusep), R4); eq(sourceOf(jusep), "hermandad"); eq(market(jusep), K4)
  assert(said(jusep, NOTICE4), table.concat(jusep.printed, " | "))
  scan(jusep, 120)
  eq(obsIn(ana, K4), 1, "Ana recibe el escaneo de Jusep")
  finish()
end)

test("A través de un compañero: Borja (Realm6) entra cuando solo está Jusep, que ya usa el de la hermandad", function()
  local ana = newClient({name = "Ana", realm = R4, random = fixed(0)})
  login(ana)
  local jusep = newClient({name = "Jusep", realm = R6, random = fixed(0)})
  login(jusep, 120)
  eq(realmOf(jusep), R4)
  logout(ana)
  run(600)
  local first = #net.log + 1
  local borja = newClient({name = "Borja", realm = R6, random = fixed(0)})
  login(borja, 120)
  eq(m1Text(m1(first)), "Borja:M1|" .. R6 .. ", Jusep:M1|" .. R4, "responde Jusep")
  eq(realmOf(borja), R4); eq(sourceOf(borja), "hermandad"); eq(market(borja), K4)
  assert(said(borja, NOTICE4))
  finish()
end)

test("Instalación nueva (sin reino ni datos, «Forever»): pregunta al entrar y usa el de la hermandad", function()
  local ana = newClient({name = "Ana", realm = R4, random = fixed(0)})
  login(ana)
  local first = #net.log + 1
  local nuevo = newClient({name = "Nuevo", random = fixed(0)})
  eq(realmOf(nuevo), "Forever"); eq(sourceOf(nuevo), "fijo")
  login(nuevo, 120)
  eq(m1Text(m1(first)), "Nuevo:M1|, Ana:M1|" .. R4, "pregunta sin reino y Ana responde")
  eq(realmOf(nuevo), R4); eq(sourceOf(nuevo), "hermandad"); eq(market(nuevo), K4)
  assert(said(nuevo, NOTICE4))
  -- Y si ya estaba conectado cuando otro dice el suyo: lo toma igual (sin preguntar).
  logout(nuevo)
  logout(ana)
  local otro = newClient({name = "Otro", random = fixed(0)})
  login(otro, 120)
  eq(sourceOf(otro), "fijo", "nadie le responde")
  local ana2 = newClient({name = "Ana", realm = R4, random = fixed(0)})
  login(ana2, 120)
  eq(realmOf(otro), R4); eq(sourceOf(otro), "hermandad")
  finish()
end)

---------------------------------------------------------------------------
-- 2. Lo puesto a mano y lo que no cuenta
---------------------------------------------------------------------------
test("Un reino puesto con /oro reino no cambia (aviso una vez); /oro reino borrar pasa al de la hermandad", function()
  local ana = newClient({name = "Ana", realm = R4, random = fixed(0)})
  login(ana)
  -- Marta lo puso a mano (el de sus datos: se dice a la hermandad).
  local marta = newClient({name = "Marta", realm = R6, random = fixed(0)})
  slash(marta, "reino " .. R6)
  eq(sourceOf(marta), "manual")
  local first = #net.log + 1
  login(marta, 120)
  eq(m1Text(m1(first)), "Marta:M1|" .. R6 .. ", Ana:M1|" .. R4, "lo dice y Ana responde")
  eq(realmOf(marta), R6, "no cambia"); eq(sourceOf(marta), "manual"); eq(market(marta), K6)
  local notice = "tu hermandad usa el mercado " .. K4 .. ", pero este personaje tiene puesto el suyo con /oro reino y sus "
    .. "precios van a " .. K6 .. ". Para usar el de tu hermandad: /oro reino borrar."
  assert(said(marta, notice), table.concat(marta.printed, " | "))
  -- Otra vez lo mismo: sin repetir el aviso.
  local before = #marta.printed
  fire(marta, "CHAT_MSG_ADDON", "OroHerm", "M1|" .. R4, "GUILD", "Ana-")
  run(5)
  for i = before + 1, #marta.printed do assert(not has(marta.printed[i], "tu hermandad usa"), marta.printed[i]) end
  -- /oro reino borrar sin que cambie el reino (Ana, que sigue con el de sus datos): no se dice otra vez.
  first = #net.log + 1
  slash(ana, "reino borrar")
  run(30)
  eq(#m1(first), 0, "sin M1")
  eq(realmOf(ana), R4); eq(sourceOf(ana), "datos"); eq(as(ana, ana.ns.Data.SharedRealm), R4)
  -- /oro reino lo explica; /oro reino borrar vuelve a lo automático, que es el de la hermandad (ya apuntado).
  marta.printed = {}
  slash(marta, "reino borrar")
  eq(realmOf(marta), R4); eq(sourceOf(marta), "hermandad"); eq(market(marta), K4)
  assert(said(marta, "Ahora, reino: " .. R4 .. " (el que usa tu hermandad). Mercado: " .. K4 .. "."),
    table.concat(marta.printed, " | "))
  marta.printed = {}
  slash(marta, "reino")
  assert(said(marta, "reino: " .. R4 .. " (el que usa tu hermandad). Mercado: " .. K4 .. "."), table.concat(marta.printed, " | "))
  -- Sin prometer de más: los de versiones anteriores no; y cómo deshacerlo.
  assert(said(marta, "lo acuerdan solos los addons de tu hermandad con la 0.6.1: todos los que la tienen usan el mismo "
    .. "mercado. Si no es el bueno, /oro reino borrar lo olvida y ya no lo toma de tus compañeros."),
    table.concat(marta.printed, " | "))
  -- /oro sondeo, igual.
  slash(marta, "sondeo")
  local text = _G.OroHermandadTextFrame.edit:GetText()
  assert(has(text, "\nMercado: " .. K4 .. " (el que usa tu hermandad)"), text)
  finish()
end)

test("Un reino mal escrito con /oro reino (con la forma buena) no arrastra a la hermandad; «Forever» tampoco", function()
  local ana = newClient({name = "Ana", realm = R4, random = fixed(0)})
  login(ana)
  local typo = "CAMWOWEU4Realm04PvP" -- menor que el bueno: si contara, se llevaría a todos
  local pepe = newClient({name = "Pepe", realm = R6, random = fixed(0)})
  slash(pepe, "reino " .. typo)
  local first = #net.log + 1
  login(pepe, 120)
  for _, e in ipairs(m1(first)) do assert(not has(e.msg, typo), "no se dice: " .. e.msg) end
  eq(realmOf(ana), R4, "Ana sigue en el bueno"); eq(realmOf(pepe), typo, "Pepe sigue en el suyo")
  -- Se le avisa, sin darle por hecho cuál es el bueno (el suyo, puesto a mano, es menor).
  assert(said(pepe, "un compañero de tu hermandad usa el mercado " .. K4 .. "; este personaje usa " .. typo .. "-Alliance"),
    "pero se le avisa: " .. table.concat(pepe.printed, " | "))
  eq(said(pepe, "Para usar el de tu hermandad"), false)
  -- «Forever» elegido a mano tampoco se dice.
  local eva = newClient({name = "Eva", random = fixed(0)})
  slash(eva, "reino forever")
  first = #net.log + 1
  login(eva, 120)
  for _, e in ipairs(m1(first)) do assert(not has(e.msg, "Forever"), e.msg) end
  eq(realmOf(eva), "Forever"); eq(sourceOf(eva), "manual")
  finish()
end)

test("Lo que no cuenta no se toma («Forever», minúsculas, otra forma, por susurro); uno que cuenta, sí", function()
  local ana = newClient({name = "Ana", realm = R4, random = fixed(0)})
  local nuevo = newClient({name = "Nuevo", random = fixed(0)})
  login(ana); login(nuevo)
  eq(realmOf(nuevo), R4, "de partida, el de Ana")
  local bad = {"Forever", "A", R4:lower(), "camwoweu4realm1pvp", "CAMWOW", "CAMWOW-1", "CAMWOW 1", "CAMWOWé1",
               "CAMWOW" .. ("x"):rep(59), "XCAMWOWEU4Realm1PvP", "CAMWOWEU4Realm1PvP|x|y"}
  for _, c in ipairs({ana, nuevo}) do
    for _, b in ipairs(bad) do
      if b ~= "CAMWOWEU4Realm1PvP|x|y" then fire(c, "CHAT_MSG_ADDON", "OroHerm", "M1|" .. b, "GUILD", "Pepe-") end
    end
    -- Por susurro no cuenta, aunque sea bueno.
    fire(c, "CHAT_MSG_ADDON", "OroHerm", "M1|CAMWOWEU4Realm1PvP", "WHISPER", "Pepe-")
    run(5)
    eq(realmOf(c), R4, c.name .. ": no cambia")
  end
  -- Una instalación nueva tampoco toma lo que no cuenta.
  local solo = newClient({name = "Solo", guild = "Los Solos"})
  for _, b in ipairs({"Forever", "A", R4:lower()}) do fire(solo, "CHAT_MSG_ADDON", "OroHerm", "M1|" .. b, "GUILD", "Pepe-") end
  run(5)
  eq(sourceOf(solo), "fijo")
  -- Uno que cuenta (con campos de más, de una versión futura) y es menor: los dos pasan a él.
  for _, c in ipairs({ana, nuevo}) do
    fire(c, "CHAT_MSG_ADDON", "OroHerm", "M1|CAMWOWEU4Realm1PvP|algo", "GUILD", "Pepe-")
  end
  run(5)
  eq(realmOf(ana), "CAMWOWEU4Realm1PvP"); eq(sourceOf(ana), "hermandad")
  eq(realmOf(nuevo), "CAMWOWEU4Realm1PvP")
  -- Y uno mayor ya no los mueve (solo baja).
  fire(ana, "CHAT_MSG_ADDON", "OroHerm", "M1|" .. R4, "GUILD", "Pepe-")
  run(5)
  eq(realmOf(ana), "CAMWOWEU4Realm1PvP")
  finish()
end)

---------------------------------------------------------------------------
-- 3. Versiones anteriores, hermandades grandes, otros personajes y privacidad
---------------------------------------------------------------------------
test("Un compañero con la 0.6.0 (o anterior) ignora M1 sin errores; los de la 0.6.1 se ponen de acuerdo igual", function()
  eq(Stub.sha256File(LEGACY .. "Guild-0.6.0.lua"), GUILD_060_SHA256, "copia exacta de la 0.6.0")
  local olds = {legacyClient("Guild-0.6.0.lua", "Viejo6"), legacyClient("Guild-0.3.1.lua", "Viejo3"),
                legacyClient("Guild-0.2.0.lua", "Viejo2")}
  local jusep = newClient({name = "Jusep", realm = R6, random = fixed(0)})
  login(jusep)
  local ana = newClient({name = "Ana", realm = R4, random = fixed(0)})
  login(ana, 120)
  local nuevo = newClient({name = "Nuevo", random = fixed(0)})
  login(nuevo, 120)
  run(300)
  eq(realmOf(jusep), R4); eq(realmOf(nuevo), R4)
  for _, old in ipairs(olds) do
    -- Los M1 que llegaron por la red: ignorados.
    local heard = 0
    for _, r in ipairs(old.received) do
      if r.msg:match("^M1") then heard = heard + 1; eq(r.changed, false, old.name .. ": " .. r.msg) end
    end
    assert(heard >= 3, old.name .. ": oye los M1 de la hermandad (" .. heard .. ")")
    -- Y otros, también con campos de más y por susurro: nada cambia ni sale.
    local before, sent = dump(old.db), #old.sent
    for _, msg in ipairs({"M1|" .. R4, "M1|", "M1", "M1|" .. R4 .. "|x", "M1|Forever"}) do
      for _, channel in ipairs({"GUILD", "WHISPER"}) do
        eq(old.receive("OroHerm", msg, channel, "Pepe-").changed, false, old.name .. ": " .. msg .. " por " .. channel)
      end
    end
    run(30)
    eq(dump(old.db), before, old.name .. ": su almacén sigue igual")
    eq(#old.sent, sent, old.name .. ": no responde nada")
    eq(old.relayCalls, 0, old.name .. ": no llega a los precios")
  end
  finish()
end)

test("40 compañeros: entrar todos a la vez y luego uno con otro reino no provoca una avalancha de M1", function()
  local mates = {}
  for i = 1, 40 do
    -- Retrasos distintos (como el azar del juego): cada uno el suyo.
    mates[i] = newClient({name = "Socio" .. i, realm = R4, random = fixed(((i * 17) % 40 + 0.5) / 40)})
  end
  local first = #net.log + 1
  for _, c in ipairs(mates) do fire(c, "PLAYER_LOGIN"); fire(c, "PLAYER_ENTERING_WORLD", true, false) end
  run(120)
  local atLogin = m1(first)
  assert(#atLogin >= 1 and #atLogin <= 2, "al entrar todos a la vez, uno lo dice por todos: " .. m1Text(atLogin))
  -- Entra uno con otro reino: él lo dice y responde uno solo.
  first = #net.log + 1
  local jusep = newClient({name = "Jusep", realm = R6, random = fixed(0)})
  login(jusep, 120)
  local after = m1(first)
  assert(#after == 2, "su anuncio y una respuesta: " .. m1Text(after))
  eq(realmOf(jusep), R4)
  -- Cinco más con otro reino en dos minutos: cada uno, su anuncio y como mucho una respuesta; nadie responde dos veces
  -- en 5 minutos.
  first = #net.log + 1
  local late = {}
  for i = 1, 5 do
    late[i] = newClient({name = "Tarde" .. i, realm = R6, random = fixed(0)})
    login(late[i], 25)
  end
  run(900)
  local burst = m1(first)
  assert(#burst <= 10, "como mucho 2 por cada uno: " .. m1Text(burst))
  local lastBy = {}
  for _, e in ipairs(burst) do
    if e.msg == "M1|" .. R4 then
      local prev = lastBy[e.from]
      assert(not prev or e.at - prev >= 300, e.from.name .. " responde dos veces en menos de 5 min")
      lastBy[e.from] = e.at
    end
  end
  for i = 1, 5 do eq(realmOf(late[i]), R4, late[i].name) end
  -- Media hora después, todo en calma.
  first = #net.log + 1
  run(1800)
  eq(#m1(first), 0, "sin mensajes")
  finish()
end)

test("Otros personajes de la cuenta (misma facción) usan enseguida el de la hermandad, sin oír a nadie", function()
  local ana = newClient({name = "Ana", realm = R4, random = fixed(0)})
  login(ana)
  local jusep = newClient({name = "Jusep", realm = R6, random = fixed(0)})
  login(jusep, 120)
  eq(realmOf(jusep), R4)
  local sv = logout(jusep)
  logout(ana)
  run(60)
  -- Su alt (OroHermandadCharDB nuevo, la misma OroHermandadDB y el mismo historial), sin nadie conectado.
  local alt = newClient({name = "Jusepito", db = copy(sv.db), hist = copy(sv.hist)})
  eq(realmOf(alt), R4, "en cuanto carga"); eq(sourceOf(alt), "hermandad"); eq(market(alt), K4)
  login(alt, 120)
  eq(realmOf(alt), R4)
  -- Uno de la Horda de la misma cuenta, no (otra facción, otra subasta).
  local horde = newClient({name = "Jusepa", faction = "Horde", db = copy(sv.db), hist = copy(sv.hist), guild = "La Horda"})
  eq(sourceOf(horde) ~= "hermandad", true, "la Horda no")
  finish()
end)

test("Si el juego vuelve a dar el reino: manda el de la hermandad; si el del juego es menor, pasa a ser el de todos", function()
  local ana = newClient({name = "Ana", realm = R4, random = fixed(0)})
  login(ana)
  local jusep = newClient({name = "Jusep", realm = R6, random = fixed(0)})
  login(jusep, 120)
  eq(realmOf(jusep), R4)
  -- El juego da a Jusep el suyo de antes (mayor): sigue el de la hermandad, y la cuenta lo recuerda.
  jusep.live = R6
  eq(realmOf(jusep), R4); eq(sourceOf(jusep), "hermandad")
  eq(jusep.DB.realms.Alliance, R6, "la cuenta recuerda lo que da el juego")
  -- Y a Ana uno menor: lo usa y se lo dice a la hermandad, que pasa a él.
  local first = #net.log + 1
  ana.live = "CAMWOWEU4Realm2PvP"
  as(ana, ana.ns.Guild.UpdateKey)
  run(30)
  eq(m1Text(m1(first)), "Ana:M1|CAMWOWEU4Realm2PvP")
  eq(realmOf(ana), "CAMWOWEU4Realm2PvP"); eq(sourceOf(ana), "juego")
  eq(realmOf(jusep), "CAMWOWEU4Realm2PvP"); eq(sourceOf(jusep), "hermandad")
  finish()
end)

test("Ningún mensaje lleva nombres de personajes; los M1, solo el reino", function()
  local ana = newClient({name = "Ana", realm = R4, random = fixed(0)})
  login(ana)
  local jusep = newClient({name = "Jusep", realm = R6, random = fixed(0)})
  login(jusep, 120)
  local nuevo = newClient({name = "Nuevo", random = fixed(0)})
  login(nuevo, 120)
  scan(ana, 100); scan(jusep, 105)
  local names = {"Ana", "Jusep", "Nuevo"}
  local count = 0
  for _, e in ipairs(net.log) do
    for _, n in ipairs(names) do assert(not has(e.msg, n), "con un nombre: " .. e.msg) end
    if e.msg:match("^M1|") then
      count = count + 1
      assert(e.msg == "M1|" or e.msg:match("^M1|CAMWOW%w+$"), "solo el reino: " .. e.msg)
      assert(#e.msg <= 255)
      eq(e.channel, "GUILD", "solo a la hermandad")
    end
  end
  assert(count >= 3, "se dijeron reinos: " .. count)
  -- Lo guardado tampoco: solo reinos.
  for _, c in ipairs({ana, jusep, nuevo}) do
    local text = dump(c.DB.agreedRealms) .. dump(c.CharDB.realm) .. dump(c.CharDB.realmFrom) .. dump(c.CharDB.realmOwn)
      .. dump(c.CharDB.realmPrev)
    for _, n in ipairs(names) do assert(not has(text, n), "guardado con un nombre: " .. text) end
  end
  finish()
end)

test("Al cargar: lo de la hermandad que no cuenta se quita (del personaje y de la cuenta); lo que vale, se queda", function()
  local ana = newClient({name = "Ana", db = {agreedRealms = {Alliance = {[GUILD] = "Forever", ["A/B"] = R4, [""] = R4},
                                                             Horde = {[GUILD] = R4}, Neutral = {[GUILD] = R4}}},
                         cdb = {realm = R4:lower(), realmFrom = "hermandad", realmPrev = "A|B", realmOwn = 7}})
  eq(ana.DB.agreedRealms.Alliance, nil); eq(ana.DB.agreedRealms.Horde[GUILD], R4); eq(ana.DB.agreedRealms.Neutral, nil)
  eq(ana.CharDB.realm, nil); eq(ana.CharDB.realmFrom, nil); eq(ana.CharDB.realmPrev, nil); eq(ana.CharDB.realmOwn, false)
  eq(sourceOf(ana), "fijo")
  -- La forma de una versión de pruebas (un reino por facción, sin hermandad) o basura: fuera. El de su hermandad que
  -- recuerda el personaje, en cambio, la cuenta lo apunta para su hermandad en cuanto se sabe cuál es.
  local eva = newClient({name = "Eva", db = {agreedRealms = {Alliance = R4}}, cdb = {realm = R6, realmFrom = "hermandad"}})
  eq(dump(eva.DB.agreedRealms), dump({Alliance = {[GUILD] = R6}}))
  eq(realmOf(eva), R6); eq(sourceOf(eva), "hermandad")
  local eva2 = newClient({name = "Eva2", db = {agreedRealms = "basura"}})
  eq(eva2.DB.agreedRealms, nil)
  -- De lo que recuerdan el personaje y la cuenta (de un solo mundo), el menor: pasa a ser el del personaje. En otra
  -- hermandad, el suyo.
  local luis = newClient({name = "Luis", db = {agreedRealms = {Alliance = {[GUILD] = R4}}},
                          cdb = {realm = R6, realmFrom = "hermandad"}})
  eq(realmOf(luis), R4); eq(sourceOf(luis), "hermandad"); eq(luis.CharDB.realm, R4)
  eq(luis.DB.agreedRealms.Alliance[GUILD], R4, "la cuenta sigue con el menor")
  local otro = newClient({name = "Otro", guild = "Los Granjeros", db = {agreedRealms = {Alliance = {[GUILD] = R4}}},
                          cdb = {realm = R6, realmFrom = "hermandad"}})
  eq(realmOf(otro), R6); eq(sourceOf(otro), "hermandad")
  -- El que ya usaba con la 0.6.0 se apunta una sola vez como suyo (y /oro reino borrar no lo quita).
  local marta = newClient({name = "Marta", realm = R6})
  eq(marta.CharDB.realmOwn, R6)
  slash(marta, "reino borrar")
  eq(marta.CharDB.realmOwn, R6); eq(realmOf(marta), R6); eq(as(marta, marta.ns.Data.SharedRealm), R6)
  finish()
end)

---------------------------------------------------------------------------
-- 4. Lo que encontró la revisión de la 0.6.1
---------------------------------------------------------------------------
local PVE9, PVE2, PVE8 = "CAMWOWEU4Realm9PvE", "CAMWOWEU4Realm2PvE", "CAMWOWEU4Realm8PvE"
local G2 = "Los Pacíficos"
local function member(c, name) return as(c, c.ns.Guild.Members)[name] ~= nil end

test("Una cuenta con personajes en dos hermandades (de dos mundos): el reino de una no pasa a la otra", function()
  -- En «Los Mineros» (un mundo JcJ), Uno (Realm6) pasa al de Ana (Realm4): la cuenta lo apunta para esa hermandad.
  local ana = newClient({name = "Ana", realm = R4, random = fixed(0)})
  login(ana)
  local uno = newClient({name = "Uno", realm = R6, random = fixed(0)})
  login(uno, 120)
  eq(realmOf(uno), R4)
  local sv = logout(uno)
  -- En «Los Pacíficos» (otro mundo, otra subasta), Pía y Quim usan el suyo; Dos, de la misma cuenta, el suyo de la 0.6.0.
  local pia = newClient({name = "Pia", guild = G2, realm = PVE9, random = fixed(0)})
  local quim = newClient({name = "Quim", guild = G2, realm = PVE9, random = fixed(0.5)})
  login(pia); login(quim)
  local first = #net.log + 1
  local dos = newClient({name = "Dos", guild = G2, db = sv.db, hist = sv.hist, cdb = {realm = PVE9, realmFrom = "datos"},
                         random = fixed(0)})
  eq(realmOf(dos), PVE9, "Dos, al cargar"); eq(sourceOf(dos), "datos")
  login(dos, 120)
  for _, e in ipairs(m1(first)) do assert(not has(e.msg, R4), "el de la otra hermandad no se dice: " .. e.msg) end
  eq(realmOf(pia), PVE9); eq(realmOf(quim), PVE9); eq(market(pia), PVE9 .. "-Alliance")
  eq(said(pia, "tu hermandad usa"), false)
  -- Ahora «Los Pacíficos» se pone de acuerdo en uno menor que el de «Los Mineros» (el de Rosa)...
  local rosa = newClient({name = "Rosa", guild = G2, realm = PVE2, random = fixed(0)})
  login(rosa, 120)
  eq(realmOf(dos), PVE2); eq(realmOf(pia), PVE2)
  local sv2 = logout(dos)
  -- La cuenta recuerda uno para cada hermandad.
  eq(sv2.db.agreedRealms.Alliance[G2], PVE2); eq(sv2.db.agreedRealms.Alliance[GUILD], R4)
  -- ...y Uno vuelve a «Los Mineros»: sigue con el de su hermandad, y Ana también.
  first = #net.log + 1
  local uno2 = newClient({name = "Uno", db = sv2.db, cdb = sv.cdb, hist = sv2.hist, random = fixed(0)})
  eq(realmOf(uno2), R4); eq(sourceOf(uno2), "hermandad")
  login(uno2, 120)
  for _, e in ipairs(m1(first)) do assert(not has(e.msg, PVE2), "el de la otra hermandad no se dice: " .. e.msg) end
  eq(realmOf(ana), R4); eq(said(ana, "tu hermandad usa"), false)
  -- Otro personaje de esa cuenta en una tercera hermandad tampoco usa el de ninguna de las dos.
  local tres = newClient({name = "Tres", guild = "Los Terceros", db = copy(sv2.db), hist = copy(sv2.hist)})
  eq(sourceOf(tres) ~= "hermandad", true, "en otra hermandad no se usa el de las demás")
  finish()
end)

test("Un personaje nuevo de una cuenta con precios de otro mundo no se lleva a su hermandad: pregunta y usa el suyo", function()
  local pedro = newClient({name = "Pedro", guild = "Los Granjeros", realm = PVE8, random = fixed(0)})
  login(pedro)
  local first = #net.log + 1
  -- La cuenta tiene precios con Realm4 (de otro mundo): el personaje nuevo lo toma de partida, pero no es suyo.
  local nuevo = newClient({name = "Nuevo", guild = "Los Granjeros", realm = R4, nuevo = true, random = fixed(0)})
  eq(realmOf(nuevo), R4, "de partida, el de los datos de la cuenta"); eq(sourceOf(nuevo), "datos")
  login(nuevo, 120)
  eq(m1Text(m1(first)), "Nuevo:M1|, Pedro:M1|" .. PVE8, "pregunta y Pedro responde")
  eq(realmOf(pedro), PVE8, "Pedro no cambia"); eq(said(pedro, "tu hermandad usa"), false)
  eq(realmOf(nuevo), PVE8); eq(sourceOf(nuevo), "hermandad")
  assert(said(nuevo, "tu hermandad usa el mercado " .. PVE8 .. "-Alliance"), table.concat(nuevo.printed, " | "))
  -- Los precios de Pedro van al mercado de su mundo, no al Realm4 de la cuenta.
  scan(pedro, 100)
  eq(obsIn(nuevo, K4), 0); eq(obsIn(nuevo, PVE8 .. "-Alliance"), 1)
  -- /oro reino borrar con el de su hermandad lo olvida (también la cuenta, para esa hermandad) y ya no lo toma: pregunta
  -- otra vez, Pedro le responde y se le avisa (una vez) de que Pedro sigue con él.
  first = #net.log + 1
  slash(nuevo, "reino borrar")
  eq(realmOf(nuevo), R4); eq(sourceOf(nuevo), "datos")
  eq(nuevo.DB.agreedRealms, nil, "la cuenta lo olvida")
  assert(said(nuevo, "he olvidado el reino de tu hermandad, " .. PVE8 .. ", en este personaje"), table.concat(nuevo.printed, " | "))
  run(400) -- (Pedro responde como mucho una vez cada 5 min)
  eq(m1Text(m1(first)), "Nuevo:M1|, Pedro:M1|" .. PVE8)
  eq(realmOf(nuevo), R4, "no lo vuelve a tomar"); eq(nuevo.DB.agreedRealms, nil, "ni se apunta")
  assert(said(nuevo, "un compañero de tu hermandad sigue con el mercado " .. PVE8 .. "-Alliance, que olvidaste con /oro "
    .. "reino borrar: este personaje no lo toma y sus precios van a " .. K4 .. "."), table.concat(nuevo.printed, " | "))
  -- Era el bueno: puesto a mano deja de estar olvidado y, tras /oro reino borrar, sigue a su hermandad otra vez.
  slash(nuevo, "reino " .. PVE8)
  eq(realmOf(nuevo), PVE8); eq(sourceOf(nuevo), "manual"); eq(nuevo.DB.rejectedRealms, nil)
  slash(nuevo, "reino borrar")
  logout(pedro)
  local pedro2 = newClient({name = "Pedro", guild = "Los Granjeros", realm = PVE8, random = fixed(0)})
  login(pedro2, 120)
  eq(realmOf(nuevo), PVE8); eq(sourceOf(nuevo), "hermandad")
  -- En cambio, uno nuevo cuya cuenta sabe el reino que tenía su hermandad en la 0.5.x (guildRealms) sí lo dice.
  local ana = newClient({name = "Ana", realm = R4, random = fixed(0)})
  login(ana)
  first = #net.log + 1
  local nueva = newClient({name = "Nueva", realm = R6, nuevo = true, db = {guildRealms = {[GUILD] = R6}}, random = fixed(0)})
  login(nueva, 120)
  eq(m1Text(m1(first)), "Nueva:M1|" .. R6 .. ", Ana:M1|" .. R4)
  eq(realmOf(nueva), R4)
  logout(nueva)
  run(300) -- (Ana responde como mucho una vez cada 5 min)
  -- Y uno que ya usaba el addon (0.5.x) sin pasar por la 0.6.0: lo de sus datos es suyo, como habría hecho la 0.6.0.
  first = #net.log + 1
  local viejo = newClient({name = "Viejo", realm = R6, cdb = {profs = {mining = 150}}, random = fixed(0)})
  login(viejo, 120)
  eq(viejo.CharDB.realmOwn, R6)
  eq(m1Text(m1(first)), "Viejo:M1|" .. R6 .. ", Ana:M1|" .. R4)
  eq(realmOf(viejo), R4)
  finish()
end)

test("Puesto a mano como aconsejaba la 0.6.0 (el de un compañero): uno mayor no lo cambia ni se apunta; oído, se dice", function()
  -- Jusep puso el de Ana, que su cuenta no conoce (sus datos son de Realm6): no se dice.
  local jusep = newClient({name = "Jusep", realm = R6, random = fixed(0.5)})
  slash(jusep, "reino " .. R4)
  eq(sourceOf(jusep), "manual")
  login(jusep)
  -- Ana no está; Borja (Realm6) entra y dice el suyo.
  local borja = newClient({name = "Borja", realm = R6, random = fixed(0)})
  login(borja, 120)
  eq(realmOf(jusep), R4); eq(sourceOf(jusep), "manual")
  eq(said(jusep, "Para usar el de tu hermandad"), false, "no se le dice que lo borre: " .. table.concat(jusep.printed, " | "))
  assert(said(jusep, "un compañero de tu hermandad usa el mercado " .. K6 .. "; este personaje usa " .. K4),
    table.concat(jusep.printed, " | "))
  eq(jusep.DB.agreedRealms, nil, "el mayor no se apunta como el de su hermandad")
  -- Ana entra y dice el suyo: Jusep lo oye igual (pasa a conocerlo) y Borja pasa a él.
  local ana = newClient({name = "Ana", realm = R4, random = fixed(0)})
  login(ana, 120)
  eq(realmOf(borja), R4); eq(realmOf(jusep), R4); eq(sourceOf(jusep), "manual")
  eq(jusep.DB.agreedRealms.Alliance[GUILD], R4)
  -- Se van los dos; entra Carla (Realm6): ahora Jusep le responde con el suyo.
  logout(ana); logout(borja)
  run(600)
  local first = #net.log + 1
  local carla = newClient({name = "Carla", realm = R6, random = fixed(0)})
  login(carla, 120)
  eq(m1Text(m1(first)), "Carla:M1|" .. R6 .. ", Jusep:M1|" .. R4)
  eq(realmOf(carla), R4)
  finish()
end)

test("El PC del subidor que cambia de reino al entrar pide otra vez lo que se perdió, ya con el mercado nuevo", function()
  local ana = newClient({name = "Ana", realm = R4, random = fixed(0.5)})
  login(ana)
  scan(ana, 100) -- Jusep no está: no lo oye
  run(600)
  local first = #net.log + 1
  local jusep = newClient({name = "Jusep", realm = R6, db = {relay = {subidor = "on"}}, random = fixed(0.5)})
  login(jusep, 1800)
  eq(realmOf(jusep), R4)
  local tag4, tag6 = as(ana, function() return ana.ns.Relay.MarketTag(K4) end),
                     as(ana, function() return ana.ns.Relay.MarketTag(K6) end)
  local asks = {}
  for i = first, #net.log do
    local e = net.log[i]
    if e.from == jusep and e.msg:match("^Q3|") then asks[#asks + 1] = has(e.msg, tag4) and "K4" or has(e.msg, tag6) and "K6" or "?" end
  end
  eq(table.concat(asks, ","), "K6,K4", "pide al entrar (con el de antes) y otra vez con el de la hermandad")
  eq(obsIn(jusep, K4), 1, "el escaneo de Ana llega a su mercado")
  finish()
end)

test("Lo de la hermandad guardado con el reino de antes sigue al personaje cuando pasa al de su hermandad", function()
  local friend = function() return {members = {Marga = {manual = {profs = {blacksmithing = 200}}}}} end
  -- En la sesión, antes de saberse la hermandad (carga tarde): oye el de su hermandad y, al cargar, su almacén le sigue.
  local ana = newClient({name = "Ana", realm = R4, random = fixed(0)})
  login(ana)
  local tarde = newClient({name = "Tarde", realm = R6, guildLate = true, random = fixed(0),
                           db = {guilds = {[R6 .. "/" .. GUILD] = friend()}}})
  fire(tarde, "CHAT_MSG_ADDON", "OroHerm", "M1|" .. R4, "GUILD", "Ana-")
  run(1)
  eq(realmOf(tarde), R4)
  tarde.guildLate = nil
  login(tarde, 60)
  eq(as(tarde, tarde.ns.Guild.UpdateKey), R4 .. "/" .. GUILD)
  assert(member(tarde, "Marga"), "Marga sigue en su hermandad")
  eq(tarde.DB.guilds[R6 .. "/" .. GUILD], nil, "sin almacén huérfano")
  logout(tarde)
  -- Entre sesiones: la cuenta ya sabe el de su hermandad (otro personaje lo oyó); este tenía el suyo de la 0.6.0 y su
  -- almacén, con un amigo puesto a mano. Usa el de la cuenta en cuanto carga (una cuenta de un solo mundo: lo dice) y su
  -- almacén le sigue.
  local alt = newClient({name = "Jusepito", random = fixed(0), cdb = {realm = R6, realmFrom = "datos"},
                         db = {agreedRealms = {Alliance = {[GUILD] = R4}}, guilds = {[R6 .. "/" .. GUILD] = friend()}}})
  eq(realmOf(alt), R4); eq(sourceOf(alt), "hermandad")
  local first = #net.log + 1
  login(alt, 60)
  eq(m1Text(m1(first)), "Jusepito:M1|" .. R4)
  eq(alt.CharDB.realm, R4); eq(alt.CharDB.realmFrom, "hermandad")
  eq(as(alt, alt.ns.Guild.UpdateKey), R4 .. "/" .. GUILD)
  assert(member(alt, "Marga"), "Marga sigue en su hermandad")
  eq(alt.DB.guilds[R6 .. "/" .. GUILD], nil, "sin almacén huérfano")
  finish()
end)

test("Si la hermandad carga después del addon, el personaje pasa entonces al reino que su cuenta sabe de ella", function()
  local ana = newClient({name = "Ana", realm = R4, random = fixed(0)})
  login(ana)
  -- Otro personaje de la cuenta de Jusep ya pasó al de la hermandad; este aún tiene el suyo de la 0.6.0.
  local alt = newClient({name = "Jusepito", realm = R6, guildLate = true, random = fixed(0),
                         db = {agreedRealms = {Alliance = {[GUILD] = R4}}}})
  eq(realmOf(alt), R6, "sin la hermandad, el suyo"); eq(market(alt), K6)
  local first = #net.log + 1
  fire(alt, "PLAYER_LOGIN")
  fire(alt, "PLAYER_ENTERING_WORLD", true, false)
  run(5)
  alt.guildLate = nil -- la hermandad carga
  run(115)
  eq(realmOf(alt), R4); eq(sourceOf(alt), "hermandad"); eq(market(alt), K4)
  assert(said(alt, NOTICE4), "se le avisa: " .. table.concat(alt.printed, " | "))
  -- Nunca dice el de antes: el de su hermandad, en cuanto se sabe cuál es.
  eq(m1Text(m1(first)), "Jusepito:M1|" .. R4, "dice el de su hermandad, nunca el de antes")
  eq(alt.CharDB.realm, R4); eq(alt.CharDB.realmFrom, "hermandad")
  scan(alt, 120)
  eq(obsIn(ana, K4), 1, "y sus precios llegan a Ana")
  finish()
end)

-- Cuántos M1 sale en un login masivo de 40 con el azar de verdad (semilla fija) y si alguno salió viejo (con un reino
-- que ya no era el de quien lo mandó).
local function massLogin(seed, realmFor)
  math.randomseed(seed)
  local mates = {}
  for i = 1, 40 do mates[i] = newClient({name = "Socio" .. i, realm = realmFor(i)}) end
  local first = #net.log + 1
  for _, c in ipairs(mates) do fire(c, "PLAYER_LOGIN"); fire(c, "PLAYER_ENTERING_WORLD", true, false) end
  run(600)
  local msgs, stale = m1(first), {}
  for _, e in ipairs(msgs) do
    if e.msg ~= "M1|" and e.msg ~= "M1|" .. tostring(e.realm) then stale[#stale + 1] = e.from.name .. ":" .. e.msg end
  end
  local realms = {}
  for _, c in ipairs(mates) do realms[realmOf(c)] = true end
  finish()
  cleanup()
  return #msgs, stale, realms, m1Text(msgs)
end

test("40 compañeros con reinos mezclados entran a la vez (con el azar de verdad): pocos M1 y ninguno viejo", function()
  local mixes = {
    {"20 y 20", function(i) return i % 2 == 0 and R4 or R6 end},
    {"39 y 1", function(i) return i == 40 and R4 or R6 end},
  }
  for _, seed in ipairs({1, 2, 3}) do
    for _, mix in ipairs(mixes) do
      local count, stale, realms, text = massLogin(seed, mix[2])
      local label = mix[1] .. ", semilla " .. seed
      eq(#stale, 0, label .. ": M1 viejos (" .. table.concat(stale, ", ") .. ")")
      assert(realms[R4] and not realms[R6], label .. ": todos en " .. R4)
      assert(count <= 6, label .. ": " .. count .. " M1: " .. text)
    end
  end
end)

---------------------------------------------------------------------------
-- 5. Lo que encontró la segunda revisión de la 0.6.1
---------------------------------------------------------------------------
-- La cuenta de una persona con personajes de la Alianza en dos mundos, como la dejó la 0.5.x (el juego aún daba el
-- reino): su hermandad «Los Mineros» con Realm6 y otra, «Los Pacíficos», en un mundo JcE con Realm2PvE, que va delante
-- de Realm4 y es la de los precios más recientes. La 0.6.0 dio a todos sus personajes de la Alianza ese mismo reino.
local function twoWorlds(o)
  local t = unix()
  local db = {guilds = {}}
  if o.mineros ~= false then
    db.guilds[R6 .. "/" .. GUILD] = {members = {Marga = {addon = {seen = t - 86400 * 20, level = 40, profs = {}}}}}
  end
  db.guilds[PVE2 .. "/" .. G2] = {members = {Pia = {addon = {seen = t - 86400 * 2, level = 40, profs = {}}}}}
  local markets = {[PVE2 .. "-Alliance"] = 86400 * 2}
  if o.r6market ~= false then markets[R6 .. "-Alliance"] = 86400 * 20 end
  if o.noGuilds then db = {} end
  -- El juego dio Realm6 a otro personaje suyo de la Alianza cuando aún daba el reino (OroHermandadDB.realms).
  if o.realms then db.realms = {Alliance = R6} end
  return db, oldHist(markets)
end

test("Cuenta con personajes en dos mundos: el reino que la 0.6.0 sacó de sus datos no se dice si nada lo confirma", function()
  local ana = newClient({name = "Ana", realm = R4, random = fixed(0)})
  local jusep = newClient({name = "Jusep", realm = R6, random = fixed(0.3)})
  login(ana); login(jusep, 120)
  eq(realmOf(jusep), R4)
  local cases = {
    -- Ya usaba el addon en la 0.5.x, sin pasar por la 0.6.0 (realmOwn true: el primero que se saca de sus datos).
    {label = "0.5.x", cdb = {profs = {mining = 150}}},
    -- Con la 0.6.0, que le dio Realm2PvE («datos»), y su hermandad tenía Realm6 en la 0.5.x.
    {label = "0.6.0", cdb = {realm = PVE2, realmFrom = "datos", profs = {mining = 150}}},
    -- Entró en «Los Mineros» con la 0.6.0: la cuenta no sabe su reino, Realm2PvE es el de otra hermandad suya y el
    -- juego dio Realm6 a otro personaje.
    {label = "0.6.0, hermandad nueva", mineros = false, r6market = false, realms = true,
     cdb = {realm = PVE2, realmFrom = "datos", profs = {mining = 150}}},
    -- Sin nada de las hermandades de la 0.5.x: el juego dio Realm6 a otro personaje (y sus precios tienen los dos).
    {label = "0.6.0, sin hermandades", noGuilds = true, realms = true,
     cdb = {realm = PVE2, realmFrom = "datos", profs = {mining = 150}}},
  }
  -- (Sin nada de lo que dio el juego que lo distinga, solo otra hermandad suya con ese reino o precios de otro reino, no
  -- se puede saber: es lo normal en una cuenta de un solo mundo y se dice; ver «Cuentas de un solo mundo…».)
  for i, case in ipairs(cases) do
    local db, hist = twoWorlds(case)
    local first = #net.log + 1
    local x = newClient({name = "Equis" .. i, db = db, hist = hist, cdb = case.cdb, random = fixed(0)})
    eq(realmOf(x), PVE2, case.label .. ": de partida, el de sus datos")
    eq(x.CharDB.realmOwn, PVE2, case.label .. ": el que ya usaba")
    eq(as(x, x.ns.Data.SharedRealm), nil, case.label .. ": no se dice")
    login(x, 120)
    for _, e in ipairs(m1(first)) do assert(not has(e.msg, PVE2), case.label .. ": " .. m1Text(m1(first))) end
    local msgs = m1(first)
    eq(#msgs, 2, case.label .. ": " .. m1Text(msgs))
    eq(msgs[1].from, x, case.label); eq(msgs[1].msg, "M1|", case.label .. ": pregunta")
    eq(msgs[2].msg, "M1|" .. R4, case.label .. ": le responden con el de la hermandad")
    eq(realmOf(x), R4, case.label .. ": pasa al de su hermandad"); eq(sourceOf(x), "hermandad")
    eq(realmOf(ana), R4, case.label .. ": Ana sigue"); eq(realmOf(jusep), R4, case.label .. ": Jusep sigue")
    eq(said(ana, "tu hermandad usa"), false, case.label)
    logout(x)
    run(300) -- (cada uno responde como mucho una vez cada 5 min)
  end
  -- Con una cuenta de un solo mundo, en cambio, el suyo de la 0.6.0 se dice (y aquí, mayor, se responde con el menor).
  local first = #net.log + 1
  local borja = newClient({name = "Borja", realm = R6, db = {guilds = {[R6 .. "/" .. GUILD] = {members = {}}}}, random = fixed(0)})
  login(borja, 120)
  eq(m1Text(m1(first)), "Borja:M1|" .. R6 .. ", Ana:M1|" .. R4)
  finish()
end)

test("Hermandades con el mismo nombre en dos mundos: lo que recuerda la cuenta no se dice ni pasa de un mundo al otro", function()
  -- Mundo A: Uno (Realm6) pasa al de Ana (Realm4) y la cuenta lo apunta para «Los Mineros». Su cuenta tiene personajes en
  -- los dos mundos: el juego dio Realm9PvE a Dos (mundo B) cuando aún daba el reino (OroHermandadDB.realms).
  local ana = newClient({name = "Ana", realm = R4, random = fixed(0)})
  login(ana)
  local uno = newClient({name = "Uno", realm = R6, db = {realms = {Alliance = PVE9}}, random = fixed(0)})
  login(uno, 120)
  eq(realmOf(uno), R4)
  local sv = logout(uno)
  eq(sv.db.agreedRealms.Alliance[GUILD], R4)
  -- Mundo B: otra «Los Mineros», con Realm9PvE.
  local pia = newClient({name = "Pia", world = "B", realm = PVE9, random = fixed(0)})
  local quim = newClient({name = "Quim", world = "B", realm = PVE9, random = fixed(0.5)})
  login(pia); login(quim)
  -- Un personaje de esa cuenta en el mundo B al que el juego dio su reino: no cambia ni se lleva a nadie.
  local first = #net.log + 1
  local dos = newClient({name = "Dos", world = "B", db = copy(sv.db), cdb = {realm = PVE9, realmFrom = "juego"}, random = fixed(0)})
  eq(realmOf(dos), PVE9, "el que le dio el juego"); eq(sourceOf(dos), "guardado")
  login(dos, 120)
  eq(m1Text(m1(first)), "Dos:M1|" .. PVE9)
  logout(dos)
  -- Uno nuevo de esa cuenta en el mundo B: de partida, el de la cuenta, pero sin decirlo; pregunta y pasa al de su
  -- hermandad (mayor). Nadie del mundo B se mueve.
  first = #net.log + 1
  local tres = newClient({name = "Tres", world = "B", db = copy(sv.db), hist = copy(sv.hist), random = fixed(0)})
  eq(realmOf(tres), R4, "de partida, el de la cuenta"); eq(sourceOf(tres), "hermandad")
  eq(as(tres, tres.ns.Data.SharedRealm), nil, "sin confirmar: no se dice")
  login(tres, 120)
  eq(m1Text(m1(first)), "Tres:M1|, Pia:M1|" .. PVE9)
  eq(realmOf(tres), PVE9); eq(sourceOf(tres), "hermandad")
  eq(realmOf(pia), PVE9); eq(realmOf(quim), PVE9); eq(said(pia, "tu hermandad usa"), false)
  -- Al volver a entrar, el suyo (lo oyó él) manda sobre el de la cuenta.
  local sv3 = logout(tres)
  local tres2 = newClient({name = "Tres", world = "B", db = sv3.db, cdb = sv3.cdb, hist = sv3.hist, random = fixed(0)})
  eq(realmOf(tres2), PVE9); eq(sourceOf(tres2), "hermandad")
  eq(sv3.db.agreedRealms.Alliance[GUILD], R4, "la cuenta sigue con el del mundo A")
  logout(tres2)
  -- Al revés: el mundo B pasa a uno menor (Realm2PvE) y la cuenta lo apunta. En el mundo A, Uno (que oyó Realm4) sigue
  -- con el suyo, y uno nuevo de la cuenta pregunta y pasa a Realm4: Realm2PvE nunca se dice en el mundo A.
  local rosa = newClient({name = "Rosa", world = "B", realm = PVE2, random = fixed(0)})
  local tres3 = newClient({name = "Tres", world = "B", db = sv3.db, cdb = sv3.cdb, hist = sv3.hist, random = fixed(0)})
  login(tres3); login(rosa, 120)
  eq(realmOf(tres3), PVE2)
  local sv4 = logout(tres3)
  eq(sv4.db.agreedRealms.Alliance[GUILD], PVE2)
  first = #net.log + 1
  local uno2 = newClient({name = "Uno", db = copy(sv4.db), cdb = sv.cdb, hist = copy(sv4.hist), random = fixed(0)})
  eq(realmOf(uno2), R4, "el suyo"); eq(sourceOf(uno2), "hermandad")
  login(uno2, 120)
  local cuatro = newClient({name = "Cuatro", db = copy(sv4.db), hist = copy(sv4.hist), random = fixed(0)})
  eq(realmOf(cuatro), PVE2, "de partida, el de la cuenta")
  login(cuatro, 400)
  for _, e in ipairs(m1(first)) do
    if e.from.world == nil then assert(not has(e.msg, PVE2), "en el mundo A: " .. m1Text(m1(first))) end
  end
  eq(realmOf(cuatro), R4); eq(realmOf(ana), R4); eq(said(ana, "tu hermandad usa"), false)
  finish()
end)

test("Quien está conectado mucho rato responde a todos los que entran, aunque sean más de 12", function()
  local ana = newClient({name = "Ana", realm = R4, random = fixed(0)})
  login(ana)
  for i = 1, 15 do
    local c = newClient({name = "Nuevo" .. i, realm = R6, random = fixed(0)})
    login(c, 120)
    eq(realmOf(c), R4, c.name)
    logout(c)
    run(300)
  end
  local fromAna = 0
  for _, e in ipairs(m1()) do if e.from == ana then fromAna = fromAna + 1 end end
  eq(fromAna, 16, "su anuncio y una respuesta a cada uno")
  finish()
end)

test("Los que preguntan y oyen el suyo no lo repiten todos a la vez en el siguiente GUILD_ROSTER_UPDATE", function()
  local ana = newClient({name = "Ana", realm = R4, random = fixed(0)})
  login(ana)
  local mates = {}
  for i = 1, 8 do
    if i % 2 == 0 then
      mates[i] = newClient({name = "Nuevo" .. i, realm = R4, nuevo = true, random = fixed(i / 9)})
    else
      -- Puesto a mano como aconsejaba la 0.6.0, sin conocerlo (sus datos son de Realm6): al oírlo pasa a conocerlo.
      mates[i] = newClient({name = "Manual" .. i, realm = R6, random = fixed(i / 9)})
      slash(mates[i], "reino " .. R4)
    end
  end
  for _, c in ipairs(mates) do fire(c, "PLAYER_LOGIN"); fire(c, "PLAYER_ENTERING_WORLD", true, false) end
  run(120)
  for _, c in ipairs(mates) do eq(realmOf(c), R4, c.name) end
  local first = #net.log + 1
  for _, c in ipairs(mates) do fire(c, "GUILD_ROSTER_UPDATE") end
  fire(ana, "GUILD_ROSTER_UPDATE")
  run(60)
  eq(m1Text(m1(first)), "", "nadie lo repite")
  -- Ya lo dicen: a uno que entra con otro le responde uno solo.
  first = #net.log + 1
  local jusep = newClient({name = "Jusep", realm = R6, random = fixed(0)})
  login(jusep, 120)
  eq(#m1(first), 2, m1Text(m1(first)))
  finish()
end)

test("Un M1 falso: «CAMWOW0» no cuenta; uno con la forma buena se deshace con /oro reino borrar", function()
  local ana = newClient({name = "Ana", realm = R4, random = fixed(0)})
  local jusep = newClient({name = "Jusep", realm = R6, random = fixed(0)})
  login(ana); login(jusep, 120)
  for _, c in ipairs({ana, jusep}) do
    for _, bad in ipairs({"CAMWOW0", "CAMWOWEU", "CAMWOWEU4", "CAMWOWeu4Realm1PvP", "CAMWOWEU4Realm"}) do
      fire(c, "CHAT_MSG_ADDON", "OroHerm", "M1|" .. bad, "GUILD", "Bromista-")
    end
  end
  run(60)
  eq(realmOf(ana), R4); eq(realmOf(jusep), R4)
  -- Uno con la forma de los del juego no se puede distinguir: se toma. Ana lo deshace con /oro reino borrar.
  local fake = "CAMWOWEU4Realm0PvP"
  for _, c in ipairs({ana, jusep}) do fire(c, "CHAT_MSG_ADDON", "OroHerm", "M1|" .. fake, "GUILD", "Bromista-") end
  run(5)
  eq(realmOf(ana), fake); eq(realmOf(jusep), fake)
  logout(jusep)
  ana.printed = {}
  slash(ana, "reino borrar")
  eq(realmOf(ana), R4); eq(sourceOf(ana), "datos"); eq(market(ana), K4)
  eq(ana.DB.agreedRealms, nil, "la cuenta lo olvida")
  assert(said(ana, "he olvidado el reino de tu hermandad"), table.concat(ana.printed, " | "))
  local sv = logout(ana)
  local ana2 = newClient({name = "Ana", db = sv.db, cdb = sv.cdb, hist = sv.hist, random = fixed(0)})
  eq(realmOf(ana2), R4, "la sesión siguiente")
  local alt = newClient({name = "Anita", db = copy(sv.db), hist = copy(sv.hist), random = fixed(0)})
  eq(sourceOf(alt) ~= "hermandad", true, "su alt tampoco lo usa")
  finish()
end)

test("El PC del subidor que recarga y luego pasa al reino de su hermandad pide lo que se perdió con el mercado nuevo", function()
  local jusep = newClient({name = "Jusep", realm = R6, db = {relay = {subidor = "on"}}, random = fixed(0.5)})
  login(jusep, 120)
  local sv = logout(jusep)
  -- Ana escanea mientras Jusep no está.
  local ana = newClient({name = "Ana", realm = R4, random = fixed(0.5)})
  login(ana)
  scan(ana, 100)
  local sva = logout(ana)
  run(60)
  -- Jusep recarga (/reload, o «Guardar y subir»): su petición de antes es de hace menos de 10 min.
  local jusep2 = newClient({name = "Jusep", db = sv.db, cdb = sv.cdb, hist = sv.hist, random = fixed(0.5)})
  login(jusep2, 60)
  local first = #net.log + 1
  local ana2 = newClient({name = "Ana", db = sva.db, cdb = sva.cdb, hist = sva.hist, random = fixed(0.5)})
  login(ana2, 600)
  eq(realmOf(jusep2), R4)
  local tag4 = as(ana2, function() return ana2.ns.Relay.MarketTag(K4) end)
  local asks = 0
  for i = first, #net.log do
    local e = net.log[i]
    if e.from == jusep2 and e.msg:match("^Q3|") and has(e.msg, tag4) then asks = asks + 1 end
  end
  eq(asks, 1, "pide con el mercado nuevo")
  eq(obsIn(jusep2, K4), 1, "el escaneo de Ana llega a su mercado")
  -- La espera de 10 min se apunta con su mercado (OroHermandadDB.relay.lastAskFor), así que vale tras recargar.
  eq(jusep2.DB.relay.lastAskFor, K4)
  finish()
end)

test("Dos que pusieron a mano reinos distintos que su cuenta no conoce: al menos uno lo ve en el chat", function()
  -- Como aconsejaba la 0.6.0, cada uno puso el de un compañero distinto; ninguno se dice.
  local alba = newClient({name = "Alba", realm = R6, random = fixed(0)})
  slash(alba, "reino " .. R4)
  local blas = newClient({name = "Blas", realm = R4, random = fixed(0)})
  slash(blas, "reino " .. R6)
  login(alba); login(blas, 120)
  eq(realmOf(alba), R4); eq(realmOf(blas), R6)
  local hint = "pregunta qué reino usáis y ningún conectado lo sabe"
  assert(said(alba, hint) or said(blas, hint), table.concat(alba.printed, " | ") .. " || " .. table.concat(blas.printed, " | "))
  -- Una instalación nueva con «Forever» que pregunta sola no ve nada (no hay con quién comparar).
  local cris = newClient({name = "Cris", guild = "Los Solos", random = fixed(0)})
  local dani = newClient({name = "Dani", guild = "Los Solos", random = fixed(0)})
  login(cris); login(dani, 120)
  eq(said(cris, hint), false); eq(said(dani, hint), false)
  finish()
end)

test("Uno puesto a mano que la cuenta sabe que su hermandad ya dejó no se dice ni se da a quien pregunta", function()
  -- Borja puso Realm6 (su cuenta lo conoce) y su cuenta ya oyó que su hermandad usa Realm4.
  local borja = newClient({name = "Borja", realm = R6, db = {agreedRealms = {Alliance = {[GUILD] = R4}}}, random = fixed(0)})
  slash(borja, "reino " .. R6)
  eq(sourceOf(borja), "manual")
  eq(as(borja, borja.ns.Data.SharedRealm), nil, "no se dice")
  login(borja)
  -- Ana no está; Carla, una instalación nueva, pregunta: nadie le da Realm6.
  local first = #net.log + 1
  local carla = newClient({name = "Carla", random = fixed(0)})
  login(carla, 120)
  for _, e in ipairs(m1(first)) do assert(not has(e.msg, R6), m1Text(m1(first))) end
  eq(realmOf(carla), "Forever"); eq(said(carla, "tu hermandad usa"), false)
  -- Con Ana conectada, el de la hermandad.
  local ana = newClient({name = "Ana", realm = R4, random = fixed(0)})
  login(ana, 120)
  eq(realmOf(carla), R4); eq(realmOf(borja), R6, "el de Borja no cambia")
  finish()
end)

test("El de su hermandad oído antes de saberse la hermandad lo apunta la cuenta en cuanto se sabe", function()
  local ana = newClient({name = "Ana", realm = R4, random = fixed(0)})
  login(ana)
  local tarde = newClient({name = "Tarde", realm = R6, guildLate = true, random = fixed(0)})
  fire(tarde, "CHAT_MSG_ADDON", "OroHerm", "M1|" .. R4, "GUILD", "Ana-")
  run(1)
  eq(realmOf(tarde), R4)
  tarde.guildLate = nil
  login(tarde, 60)
  eq(tarde.DB.agreedRealms and tarde.DB.agreedRealms.Alliance[GUILD], R4, "la cuenta lo sabe")
  local sv = logout(tarde)
  logout(ana)
  run(60)
  local alt = newClient({name = "Tardito", db = copy(sv.db), hist = copy(sv.hist), random = fixed(0)})
  eq(realmOf(alt), R4, "su alt, en cuanto carga"); eq(sourceOf(alt), "hermandad")
  finish()
end)

---------------------------------------------------------------------------
-- 6. Lo que encontró la comprobación de esos arreglos
---------------------------------------------------------------------------
test("Un alt de una cuenta de un solo mundo que ya sabe el de su hermandad no sube al de un compañero que aún no lo sabe", function()
  -- Ana y Jusep se ponen de acuerdo en Realm4 (la cuenta de Jusep lo apunta); Jusep escanea ya con él.
  local ana = newClient({name = "Ana", realm = R4, random = fixed(0)})
  login(ana)
  local jusep = newClient({name = "Jusep", realm = R6, random = fixed(0)})
  login(jusep, 120)
  eq(realmOf(jusep), R4)
  scan(jusep, 100)
  local sv = logout(jusep)
  logout(ana)
  run(600)
  -- Con Ana desconectada, entra Pep (Realm6, la 0.6.1, aún no ha coincidido con nadie de Realm4): dice el suyo.
  local pep = newClient({name = "Pep", realm = R6, random = fixed(0.5)})
  login(pep, 60)
  eq(realmOf(pep), R6)
  -- Un alt nuevo de Jusep: usa el que su cuenta sabe de su hermandad y lo dice; Pep baja a él (sin idas y vueltas).
  local first = #net.log + 1
  local alt = newClient({name = "Jusepito", db = copy(sv.db), hist = copy(sv.hist), random = fixed(0)})
  eq(realmOf(alt), R4, "en cuanto carga"); eq(sourceOf(alt), "hermandad")
  eq(as(alt, alt.ns.Data.SharedRealm), R4, "se dice")
  login(alt, 120)
  eq(m1Text(m1(first)), "Jusepito:M1|" .. R4)
  eq(realmOf(alt), R4); eq(market(alt), K4); eq(said(alt, "tu hermandad usa"), false, "sin cambio ni aviso")
  eq(realmOf(pep), R4); eq(sourceOf(pep), "hermandad"); assert(said(pep, NOTICE4), table.concat(pep.printed, " | "))
  -- En la sesión siguiente, igual; y a uno que entra preguntando le da Realm4.
  local sv2 = logout(alt)
  logout(pep)
  run(600)
  first = #net.log + 1
  local alt2 = newClient({name = "Jusepito", db = sv2.db, cdb = sv2.cdb, hist = sv2.hist, random = fixed(0)})
  login(alt2, 60)
  eq(realmOf(alt2), R4); eq(m1Text(m1(first)), "Jusepito:M1|" .. R4)
  local nuevo = newClient({name = "Nuevo", random = fixed(0)})
  login(nuevo, 120)
  eq(realmOf(nuevo), R4, "el que pregunta")
  logout(nuevo)
  logout(alt2)
  run(600)
  -- Otro compañero de Realm6 que aún no ha coincidido con nadie de Realm4 (Quim) y, de la cuenta de Jusep, uno de la
  -- 0.6.0 (Realm6, suyo) y otro que oyó Realm6 en otra sesión: los dos usan el menor que sabe la cuenta y lo dicen.
  local quim = newClient({name = "Quim", realm = R6, random = fixed(0.5)})
  login(quim, 60)
  first = #net.log + 1
  local viejo = newClient({name = "Jusepote", db = copy(sv.db), hist = copy(sv.hist), random = fixed(0),
                           cdb = {realm = R6, realmFrom = "datos", realmOwn = R6}})
  local oido = newClient({name = "Jusepin", db = copy(sv.db), hist = copy(sv.hist), random = fixed(0.2),
                          cdb = {realm = R6, realmFrom = "hermandad"}})
  eq(realmOf(viejo), R4); eq(realmOf(oido), R4); eq(oido.CharDB.realm, R4, "pasa a ser el del personaje")
  login(viejo, 60); login(oido, 120)
  for _, e in ipairs(m1(first)) do assert(e.from == quim or e.msg == "M1|" .. R4, m1Text(m1(first))) end
  eq(realmOf(viejo), R4); eq(realmOf(oido), R4); eq(realmOf(quim), R4)
  eq(said(viejo, "tu hermandad usa"), false); eq(said(oido, "tu hermandad usa"), false)
  -- Una hermandad de la Horda de la 0.5.x en otro mundo (con precios solo de la Horda) no dice nada de la Alianza; una
  -- de la Alianza, sí: la cuenta puede tener personajes de la Alianza en dos mundos y el de la cuenta no se dice.
  for _, case in ipairs({{"Horde", R4}, {"Alliance", nil}}) do
    local db, hist = copy(sv.db), copy(sv.hist)
    db.guildRealms = {["Los Rojos"] = PVE9}
    hist.markets[PVE9 .. "-" .. case[1]] = {items = {}, dep = {}, updated = unix() - 86400 * 40}
    local x = newClient({name = "Jusepete" .. case[1], db = db, hist = hist, random = fixed(0)})
    eq(realmOf(x), R4, case[1]); eq(as(x, x.ns.Data.SharedRealm), case[2], case[1])
  end
  finish()
end)

test("Cuentas de un solo mundo: el reino de la 0.6.0 se dice aunque la cuenta tenga otra hermandad con él o otro mercado", function()
  -- Ana y Jusep entraron en «Los Mineros» después del cambio del juego: la cuenta de cada uno solo sabe de otra hermandad
  -- suya del mismo mundo (de la 0.5.x).
  local function acct(realm, oldGuild)
    local t = unix()
    return {guilds = {[realm .. "/" .. oldGuild] = {members = {Marga = {addon = {seen = t - 86400 * 30, level = 40, profs = {}}}}}}}
  end
  local ana = newClient({name = "Ana", realm = R4, db = acct(R4, "Los Viejos"), random = fixed(0)})
  eq(as(ana, ana.ns.Data.SharedRealm), R4)
  login(ana)
  local jusep = newClient({name = "Jusep", realm = R6, db = acct(R6, "Los Antiguos"), random = fixed(0.3)})
  eq(as(jusep, jusep.ns.Data.SharedRealm), R6)
  local first = #net.log + 1
  login(jusep, 120)
  eq(m1Text(m1(first)), "Jusep:M1|" .. R6 .. ", Ana:M1|" .. R4)
  eq(realmOf(jusep), R4); eq(sourceOf(jusep), "hermandad"); eq(realmOf(ana), R4)
  local nuevo = newClient({name = "Nuevo", random = fixed(0)})
  login(nuevo, 120)
  eq(realmOf(nuevo), R4)
  cleanup()
  -- Cada uno siguió en la 0.6.0 el consejo de poner a mano el del otro un tiempo: su cuenta tiene los dos mercados.
  local function hist2(mine, other) return oldHist({[mine .. "-Alliance"] = 3600, [other .. "-Alliance"] = 86400 * 5}) end
  local ana2 = newClient({name = "Ana", hist = hist2(R4, R6), cdb = {realm = R4, realmFrom = "datos"}, random = fixed(0)})
  local jusep2 = newClient({name = "Jusep", hist = hist2(R6, R4), cdb = {realm = R6, realmFrom = "datos"}, random = fixed(0.3)})
  eq(as(ana2, ana2.ns.Data.SharedRealm), R4); eq(as(jusep2, jusep2.ns.Data.SharedRealm), R6)
  login(ana2); login(jusep2, 120)
  eq(realmOf(ana2), R4); eq(realmOf(jusep2), R4); eq(sourceOf(jusep2), "hermandad")
  finish()
end)

test("Los que preguntan con un reino de su cuenta que no se dice: al menos uno ve en el chat que podéis estar separados", function()
  local hint = "pregunta qué reino usáis y ningún conectado lo sabe"
  local why = "(el addon no lo dice: lo saca de tu cuenta y puede ser de otro mundo)"
  local function check(a, b)
    login(a); login(b, 120)
    assert((said(a, hint) and said(a, why)) or (said(b, hint) and said(b, why)),
      table.concat(a.printed, " | ") .. " || " .. table.concat(b.printed, " | "))
  end
  -- Dos personajes nuevos: cada uno toma de partida el de los precios de su cuenta (Realm4 y Realm6) y no lo dice.
  local ana = newClient({name = "Ana", realm = R4, nuevo = true, random = fixed(0)})
  local jusep = newClient({name = "Jusep", realm = R6, nuevo = true, random = fixed(0)})
  eq(as(ana, ana.ns.Data.SharedRealm), nil); eq(as(jusep, jusep.ns.Data.SharedRealm), nil)
  check(ana, jusep)
  eq(realmOf(ana), R4); eq(realmOf(jusep), R6)
  cleanup()
  -- Dos de la 0.6.0 cuyas cuentas tienen personajes en dos mundos (el juego dio Realm2PvE a otro personaje de cada una):
  -- su reino de la 0.6.0 puede ser de otro mundo y no se dice.
  local ana2 = newClient({name = "Ana", realm = R4, db = {realms = {Alliance = PVE2}}, random = fixed(0)})
  local jusep2 = newClient({name = "Jusep", realm = R6, db = {realms = {Alliance = PVE2}}, random = fixed(0)})
  eq(as(ana2, ana2.ns.Data.SharedRealm), nil); eq(as(jusep2, jusep2.ns.Data.SharedRealm), nil)
  check(ana2, jusep2)
  finish()
end)

test("Un M1 falso olvidado con /oro reino borrar no vuelve aunque lo repitan otros ni al volver uno desconectado", function()
  local FAKE = "CAMWOWA0Realm0" -- con la forma de los del juego y delante de todos
  local ana = newClient({name = "Ana", realm = R4, random = fixed(0)})
  local jusep = newClient({name = "Jusep", realm = R6, random = fixed(0.3)})
  local bea = newClient({name = "Bea", realm = R4, random = fixed(0.6)})
  local cris = newClient({name = "Cris", realm = R6, random = fixed(0.2)})
  login(ana); login(jusep); login(bea); login(cris, 120)
  for _, c in ipairs({ana, jusep, bea, cris}) do fire(c, "CHAT_MSG_ADDON", "OroHerm", "M1|" .. FAKE, "GUILD", "Bromista-") end
  run(60)
  for _, c in ipairs({ana, jusep, bea, cris}) do eq(realmOf(c), FAKE, c.name) end
  local svCris = logout(cris)
  -- Ana lo olvida con Jusep y Bea conectados, que siguen con él y se lo repiten: no lo vuelve a tomar.
  ana.printed = {}
  local first = #net.log + 1
  slash(ana, "reino borrar")
  run(120)
  eq(m1Text(m1(first)), "Ana:M1|" .. R4 .. ", Jusep:M1|" .. FAKE)
  eq(realmOf(ana), R4); eq(sourceOf(ana), "datos"); eq(market(ana), K4)
  eq(ana.DB.rejectedRealms.Alliance[GUILD][FAKE], true); eq(ana.DB.agreedRealms, nil)
  assert(said(ana, "ya no lo toma aunque lo diga un compañero"), table.concat(ana.printed, " | "))
  local olvidado = "un compañero de tu hermandad sigue con el mercado " .. FAKE .. "-Alliance, que olvidaste con /oro reino borrar"
  assert(said(ana, olvidado), table.concat(ana.printed, " | "))
  -- Uno tras otro, Jusep y Bea también: todos vuelven a Realm4.
  slash(jusep, "reino borrar")
  run(120)
  slash(bea, "reino borrar")
  run(400)
  for _, c in ipairs({ana, jusep, bea}) do eq(realmOf(c), R4, c.name) end
  -- Cris, que lo tenía y estaba desconectado, vuelve y lo dice: nadie lo toma.
  local cris2 = newClient({name = "Cris", db = svCris.db, cdb = svCris.cdb, hist = svCris.hist, random = fixed(0.2)})
  first = #net.log + 1
  login(cris2, 120)
  eq(m1Text(m1(first)), "Cris:M1|" .. FAKE)
  for _, c in ipairs({ana, jusep, bea}) do eq(realmOf(c), R4, c.name .. " sigue"); assert(said(c, olvidado), c.name) end
  -- Un alt de Ana que lo tenía de antes (lo oyó él) lo deja al cargar, y lo de su hermandad vuelve con él.
  local sva = logout(ana)
  local anita = newClient({name = "Anita", db = sva.db, hist = sva.hist, cdb = {realm = FAKE, realmFrom = "hermandad"},
                           random = fixed(0)})
  login(anita, 60)
  eq(realmOf(anita), R4); eq(anita.CharDB.realmFrom, "datos"); eq(market(anita), K4)
  eq(as(anita, anita.ns.Guild.UpdateKey), R4 .. "/" .. GUILD)
  -- Al cargar, de lo olvidado solo queda lo que vale (reinos que cuentan, hermandades con nombre, las dos facciones).
  local eva = newClient({name = "Eva", db = {rejectedRealms = {
    Alliance = {[GUILD] = {[FAKE] = true, Forever = true, [R4] = "x"}, ["A/B"] = {[R4] = true}, [""] = {[R4] = true}},
    Neutral = {[GUILD] = {[R4] = true}}, Horde = "basura"}}})
  eq(dump(eva.DB.rejectedRealms), dump({Alliance = {[GUILD] = {[FAKE] = true}}}))
  local eva2 = newClient({name = "Eva2", db = {rejectedRealms = "basura"}})
  eq(eva2.DB.rejectedRealms, nil)
  finish()
end)

---------------------------------------------------------------------------
-- 7. Lo que encontró la tercera comprobación
---------------------------------------------------------------------------
-- La cuenta de Alto: su personaje principal está en un mundo JcE, en «Los Pacíficos» desde la 0.5.x (Realm2PvE, el de
-- sus precios); su alt entró en «Los Mineros» (un mundo JcJ) con la 0.6.0, que le dio Realm2PvE de los datos de la
-- cuenta. Nada lo distingue de quien cambió de hermandad en una cuenta de un solo mundo (sección 8), así que lo dice:
-- es un riesgo aceptado, raro, que deja a la hermandad en un solo mercado (con el nombre del otro mundo).
local function altoAccount()
  local db = {dataRealms = {Alliance = PVE2}, guildRealms = {[G2] = PVE2}, guilds = {[PVE2 .. "/" .. G2] = {members = {}}}}
  return db, oldHist({[PVE2 .. "-Alliance"] = 60})
end
local function newAlto(name, random)
  local db, hist = altoAccount()
  return newClient({name = name or "Alto", db = db, hist = hist, random = random or fixed(0),
                    cdb = {realm = PVE2, realmFrom = "datos", profs = {mining = 120}}})
end

test("Cuenta de dos mundos de la que el addon solo conoce uno: su alt lleva la hermandad a un solo mercado; se deshace con lo que dice el aviso", function()
  local ana = newClient({name = "Ana", realm = R4, random = fixed(0)})
  local jusep = newClient({name = "Jusep", realm = R6, random = fixed(0.3)})
  login(ana); login(jusep, 120)
  eq(realmOf(jusep), R4)
  local alto = newAlto()
  eq(alto.CharDB.realmOwn, PVE2); eq(as(alto, alto.ns.Data.SharedRealm), PVE2)
  login(alto, 300)
  -- Todos en uno (Realm2PvE va delante de Realm4), quien cambia lo ve en el chat y se siguen pasando precios.
  for _, c in ipairs({ana, jusep, alto}) do eq(realmOf(c), PVE2, c.name) end
  assert(said(ana, "tu hermandad usa el mercado " .. PVE2 .. "-Alliance"), table.concat(ana.printed, " | "))
  scan(ana, 100)
  eq(obsIn(alto, PVE2 .. "-Alliance"), 1, "un solo mercado: Alto guarda el escaneo de Ana")
  -- Ana y Jusep olvidan con /oro reino borrar el que tomaron. Alto lo sigue diciendo (es el de sus datos: borrar no lo
  -- quita) y el aviso de Ana dice qué tiene que poner a mano en ese personaje.
  slash(ana, "reino borrar")
  run(300)
  eq(realmOf(ana), R4)
  slash(jusep, "reino borrar")
  run(300)
  eq(realmOf(jusep), R4)
  alto.printed = {}
  slash(alto, "reino borrar")
  run(300)
  eq(realmOf(alto), PVE2); eq(alto.CharDB.realmOwn, PVE2); eq(as(alto, alto.ns.Data.SharedRealm), PVE2)
  assert(said(alto, "este personaje no tiene un reino puesto a mano ni tomado de tu hermandad: sigue con lo automático, "
    .. "reino: " .. PVE2), table.concat(alto.printed, " | "))
  assert(said(alto, "Si no es el bueno, ponlo a mano: /oro reino <nombre>."), table.concat(alto.printed, " | "))
  assert(said(ana, "un compañero de tu hermandad sigue con el mercado " .. PVE2 .. "-Alliance, que olvidaste con /oro "
    .. "reino borrar: este personaje no lo toma y sus precios van a " .. K4 .. "."), table.concat(ana.printed, " | "))
  local fix
  for _, line in ipairs(ana.printed) do
    fix = fix or line:match("Para que lo deje, que ponga a mano el tuyo en ese personaje: /oro (reino %S+)%. Si era el bueno")
  end
  eq(fix, "reino " .. R4, "el aviso dice qué poner")
  -- Lo que dice el aviso, en el alt: deja de decir el suyo y usa el de la hermandad; los tres en Realm4.
  local first = #net.log + 1
  slash(alto, fix)
  run(300)
  for _, c in ipairs({ana, jusep, alto}) do eq(realmOf(c), R4, c.name) end
  eq(sourceOf(alto), "manual"); eq(market(alto), K4)
  for _, e in ipairs(m1(first)) do assert(not has(e.msg, PVE2), m1Text(m1(first))) end
  scan(ana, 90)
  eq(obsIn(alto, K4), 1, "otra vez un solo mercado")
  local nuevo = newClient({name = "Nuevo", random = fixed(0.5)})
  login(nuevo, 120)
  eq(realmOf(nuevo), R4)
  -- La sesión siguiente de Alto, con un compañero de Realm6 que no había coincidido con nadie: Alto dice Realm4 (lo
  -- puso a mano y ya lo oyó a su hermandad), nunca Realm2PvE, y los dos acaban en Realm4.
  local sv = logout(alto)
  cleanup()
  local pep = newClient({name = "Pep", realm = R6, random = fixed(0.5)})
  login(pep, 120)
  first = #net.log + 1
  local alto2 = newClient({name = "Alto", db = sv.db, cdb = sv.cdb, hist = sv.hist, random = fixed(0)})
  login(alto2, 300)
  eq(realmOf(alto2), R4); eq(as(alto2, alto2.ns.Data.SharedRealm), R4, "ya lo conoce: lo dice")
  eq(realmOf(pep), R4)
  for _, e in ipairs(m1(first)) do assert(not has(e.msg, PVE2), m1Text(m1(first))) end
  finish()
end)

test("/oro reino borrar antes de saberse la hermandad: lo olvidado se apunta en cuanto carga y no vuelve", function()
  local FAKE = "CAMWOWA0Realm0"
  local ana = newClient({name = "Ana", realm = R4, random = fixed(0)})
  local bea = newClient({name = "Bea", realm = R4, random = fixed(0.6)})
  login(ana); login(bea, 120)
  for _, c in ipairs({ana, bea}) do fire(c, "CHAT_MSG_ADDON", "OroHerm", "M1|" .. FAKE, "GUILD", "Bromista-") end
  run(60)
  eq(realmOf(ana), FAKE)
  local sv = logout(ana)
  run(60)
  -- Ana vuelve a entrar y escribe /oro reino borrar antes de que el juego dé el nombre de su hermandad.
  local ana2 = newClient({name = "Ana", db = sv.db, cdb = sv.cdb, hist = sv.hist, guildLate = true, random = fixed(0)})
  fire(ana2, "PLAYER_LOGIN"); fire(ana2, "PLAYER_ENTERING_WORLD", true, false)
  run(2)
  slash(ana2, "reino borrar")
  assert(said(ana2, "he olvidado el reino de tu hermandad, " .. FAKE), table.concat(ana2.printed, " | "))
  eq(realmOf(ana2), R4)
  ana2.guildLate = nil
  fire(ana2, "PLAYER_GUILD_UPDATE")
  run(300)
  eq(realmOf(ana2), R4, "no vuelve"); eq(sourceOf(ana2), "datos"); eq(market(ana2), K4)
  eq(ana2.DB.rejectedRealms.Alliance[GUILD][FAKE], true); eq(ana2.DB.agreedRealms, nil)
  eq(said(ana2, "tu hermandad usa"), false, "sin aviso de cambio de mercado")
  assert(said(ana2, "un compañero de tu hermandad sigue con el mercado " .. FAKE .. "-Alliance"), table.concat(ana2.printed, " | "))
  -- Y al revés: ponerlo a mano antes de saberse la hermandad deja de tenerlo por olvidado en cuanto se sabe.
  local sv2 = logout(ana2)
  local ana3 = newClient({name = "Ana", db = sv2.db, cdb = sv2.cdb, hist = sv2.hist, guildLate = true, random = fixed(0)})
  fire(ana3, "PLAYER_LOGIN"); fire(ana3, "PLAYER_ENTERING_WORLD", true, false)
  run(2)
  slash(ana3, "reino " .. FAKE)
  ana3.guildLate = nil
  fire(ana3, "PLAYER_GUILD_UPDATE")
  run(60)
  eq(ana3.DB.rejectedRealms, nil)
  finish()
end)

---------------------------------------------------------------------------
-- 8. Lo que encontró la cuarta comprobación
---------------------------------------------------------------------------
-- El caso real con lo que pudo dejar la 0.6.0 en cada uno. «datos+otra»: el personaje entró en «Los Mineros» después
-- del cambio del juego y su cuenta tenía otra hermandad suya en ese mismo reino con la 0.5.x (un banco, la de antes):
-- lo normal en una cuenta de un solo mundo, así que dice el reino de sus datos como cualquier otro.
local function realState(kind, realm)
  local hist = oldHist({[realm .. "-Alliance"] = 3600})
  if kind == "datos+gr" then
    return {db = {guilds = {[realm .. "/" .. GUILD] = {members = {}}}}, cdb = {realm = realm, realmFrom = "datos"}, hist = hist}
  elseif kind == "datos" then
    return {db = {}, cdb = {realm = realm, realmFrom = "datos"}, hist = hist}
  elseif kind == "datos+otra" then
    return {db = {guilds = {[realm .. "/Banco"] = {members = {}}}}, cdb = {realm = realm, realmFrom = "datos"}, hist = hist}
  elseif kind == "guardado" then
    return {db = {realms = {Alliance = realm}}, cdb = {realm = realm, realmFrom = "juego"}, hist = hist}
  elseif kind == "cuenta" then
    return {db = {realms = {Alliance = realm}}, cdb = {profs = {}}, hist = hist}
  elseif kind == "cuenta-sin-datos" then
    return {db = {realms = {Alliance = realm}}, cdb = {profs = {}}}
  elseif kind == "pj-nuevo" then
    return {db = {}, hist = hist}
  end
  return {db = {}, cdb = {realm = realm, realmFrom = "manual"}, hist = hist} -- "mano": puesto con /oro reino
end
-- Ana (Realm4, kindA) y Jusep (Realm6, kindB) entran en ese orden ("AB") o al revés ("BA").
local function realGuild(kindA, kindB, order)
  local sa, sb = realState(kindA, R4), realState(kindB, R6)
  local ana, jusep
  local function a() ana = newClient({name = "Ana", db = sa.db, cdb = sa.cdb, hist = sa.hist, random = fixed(0.3)}); login(ana, 120) end
  local function b() jusep = newClient({name = "Jusep", db = sb.db, cdb = sb.cdb, hist = sb.hist, random = fixed(0.6)}); login(jusep, 120) end
  if order == "AB" then a(); b() else b(); a() end
  run(900)
  return ana, jusep
end

test("El caso real con quien entró en la hermandad después del cambio (otra hermandad de su cuenta en ese reino): todos en Realm4", function()
  local rows = {{"datos+otra", "datos+gr"}, {"datos+otra", "datos"}, {"datos+otra", "guardado"}, {"datos+otra", "cuenta"},
                {"datos+otra", "cuenta-sin-datos"}, {"datos+otra", "pj-nuevo"}, {"datos+otra", "datos+otra"},
                {"datos+gr", "datos+otra"}, {"datos", "datos+otra"}}
  for _, row in ipairs(rows) do
    for _, order in ipairs({"AB", "BA"}) do
      local label = row[1] .. " / " .. row[2] .. " " .. order
      local ana, jusep = realGuild(row[1], row[2], order)
      eq(realmOf(ana), R4, label .. ": Ana"); eq(realmOf(jusep), R4, label .. ": Jusep"); eq(market(jusep), K4, label)
      eq(said(ana, "tu hermandad usa"), false, label .. ": Ana no cambia")
      -- Quien entra nuevo («Forever») con los dos conectados, y el PC nuevo de Ana (sin nada guardado) solo con Jusep.
      local carla = newClient({name = "Carla", random = fixed(0.1)})
      login(carla, 300)
      eq(realmOf(carla), R4, label .. ": Carla")
      logout(carla); logout(ana)
      run(60)
      local ana2 = newClient({name = "Ana", random = fixed(0.5)})
      login(ana2, 600)
      eq(realmOf(ana2), R4, label .. ": el PC nuevo de Ana")
      cleanup()
    end
  end
  -- Jusep puso Realm6 a mano: no cambia, pero ve una vez qué hacer; Ana no se mueve.
  for _, order in ipairs({"AB", "BA"}) do
    local ana, jusep = realGuild("datos+otra", "mano", order)
    eq(realmOf(ana), R4, order); eq(realmOf(jusep), R6, order); eq(sourceOf(jusep), "manual")
    assert(said(jusep, "tu hermandad usa el mercado " .. K4 .. ", pero este personaje tiene puesto el suyo con /oro reino y "
      .. "sus precios van a " .. K6 .. ". Para usar el de tu hermandad: /oro reino borrar."), table.concat(jusep.printed, " | "))
    eq(said(ana, "tu hermandad usa"), false, order)
    slash(jusep, "reino borrar")
    eq(realmOf(jusep), R4, order)
    cleanup()
  end
  -- Y al revés: Ana sin reino que se diga (el de su cuenta, o un personaje nuevo) y Jusep con el de sus datos y otra
  -- hermandad en él: los dos en el de Jusep, el único que se dice (un solo mercado, sin comandos).
  for _, kindA in ipairs({"cuenta", "pj-nuevo"}) do
    for _, order in ipairs({"AB", "BA"}) do
      local label = kindA .. " / datos+otra " .. order
      local ana, jusep = realGuild(kindA, "datos+otra", order)
      eq(realmOf(jusep), R6, label); eq(realmOf(ana), R6, label); eq(market(ana), market(jusep), label)
      cleanup()
    end
  end
  finish()
end)

test("Quien entró en la hermandad después del cambio y oye el suyo lo confirma: lo da a quien entra y no sube a otro", function()
  local function ana() return newClient({name = "Ana", realm = R4, db = {guilds = {[R4 .. "/" .. GUILD] = {members = {}}}},
                                         random = fixed(0.2)}) end
  local a = ana()
  local w0 = realState("datos+otra", R4)
  local wil = newClient({name = "Wil", db = w0.db, cdb = w0.cdb, hist = w0.hist, random = fixed(0.4)})
  login(a, 60); login(wil, 120)
  eq(realmOf(wil), R4); eq(as(wil, wil.ns.Data.SharedRealm), R4, "lo dice")
  eq(wil.DB.agreedRealms.Alliance[GUILD], R4, "la cuenta lo apunta para su hermandad")
  -- Ana se va; un compañero nuevo («Forever») entra con solo Wil conectado: se lo da enseguida.
  logout(a)
  run(600)
  local nuevo = newClient({name = "Nuevo", random = fixed(0.1)})
  login(nuevo, 120)
  eq(realmOf(nuevo), R4); eq(sourceOf(nuevo), "hermandad")
  -- Otra sesión: Jusep (Realm6, aún sin el de la hermandad) entra con Wil y pasa a Realm4; Wil no cambia de mercado.
  local sv = logout(wil)
  cleanup()
  local wil2 = newClient({name = "Wil", db = sv.db, cdb = sv.cdb, hist = sv.hist, random = fixed(0.4)})
  login(wil2, 60)
  local jusep = newClient({name = "Jusep", realm = R6, db = {guilds = {[R6 .. "/" .. GUILD] = {members = {}}}}, random = fixed(0.6)})
  login(jusep, 120)
  eq(realmOf(wil2), R4); eq(realmOf(jusep), R4)
  local a2 = ana()
  login(a2, 300)
  eq(realmOf(a2), R4); eq(realmOf(wil2), R4)
  eq(said(wil2, "tu hermandad usa"), false, "Wil, sin avisos de cambio de mercado")
  finish()
end)

---------------------------------------------------------------------------
-- 9. Lo que encontró la quinta comprobación
---------------------------------------------------------------------------
-- /oro reino borrar no quita el reino de este personaje (el de sus datos, el que le dio antes el juego): /oro reino
-- dice que «vuelve a lo automático», y quien tiene el bueno no debe dejar de decirlo por escribirlo.
local AUTO = "este personaje no tiene un reino puesto a mano ni tomado de tu hermandad: sigue con lo automático, reino: "

test("Quien tiene el bueno (Realm4) escribe /oro reino borrar sin nadie de Realm4 conectado: lo sigue diciendo y todos acaban en él", function()
  -- Sesión 1: Ana (Realm4, el de sus datos) sola; escribe /oro reino borrar.
  local ana = newClient({name = "Ana", realm = R4, random = fixed(0)})
  login(ana)
  ana.printed = {}
  slash(ana, "reino borrar")
  eq(as(ana, ana.ns.Data.SharedRealm), R4, "lo sigue diciendo"); eq(ana.CharDB.realmOwn, R4)
  eq(realmOf(ana), R4); eq(sourceOf(ana), "datos")
  run(120)
  -- Quien entra nuevo («Forever») solo con Ana conectada lo recibe.
  local nuevo = newClient({name = "Nuevo", random = fixed(0.4)})
  login(nuevo, 600)
  eq(realmOf(nuevo), R4, "quien entra nuevo"); eq(sourceOf(nuevo), "hermandad")
  logout(nuevo)
  local sv = logout(ana)
  run(60)
  -- Sesión 2: Jusep (Realm6, con la 0.6.1, sin haber coincidido con Ana) ya está; entra Ana y después otro nuevo.
  local jusep = newClient({name = "Jusep", realm = R6, random = fixed(0.3)})
  login(jusep, 120)
  local ana2 = newClient({name = "Ana", db = sv.db, cdb = sv.cdb, hist = sv.hist, random = fixed(0)})
  login(ana2, 600)
  eq(realmOf(ana2), R4, "Ana"); eq(realmOf(jusep), R4, "Jusep"); eq(sourceOf(ana2), "datos")
  eq(said(ana2, "tu hermandad usa el mercado"), false, "Ana no cambia de mercado")
  local carla = newClient({name = "Carla", random = fixed(0.1)})
  login(carla, 300)
  eq(realmOf(carla), R4, "Carla")
  -- Lo que le dijo /oro reino borrar: nada que borrar, sigue con lo automático (y cómo ponerlo a mano si no es el bueno).
  assert(said(ana, AUTO .. R4 .. " (el juego no da el reino: el de tus datos guardados). Mercado: " .. K4 .. ". Si no es el "
    .. "bueno, ponlo a mano: /oro reino <nombre>."), table.concat(ana.printed, " | "))
  finish()
end)

test("/oro reino borrar dos veces con el de tus datos, que ya es el de tu hermandad: ni lo olvida ni la hermandad sube a Realm6", function()
  local ana = newClient({name = "Ana", realm = R4, random = fixed(0)})
  login(ana)
  local jusep = newClient({name = "Jusep", realm = R6, random = fixed(0.3)})
  login(jusep, 120)
  local sj = logout(jusep)
  run(60)
  local jusep2 = newClient({name = "Jusep", db = sj.db, cdb = sj.cdb, hist = sj.hist, random = fixed(0.3)})
  login(jusep2, 120) -- Jusep dice Realm4 al entrar: la cuenta de Ana lo apunta para su hermandad
  eq(ana.DB.agreedRealms.Alliance[GUILD], R4)
  ana.printed = {}
  slash(ana, "reino borrar")
  slash(ana, "reino borrar")
  eq(realmOf(ana), R4); eq(sourceOf(ana), "datos"); eq(as(ana, ana.ns.Data.SharedRealm), R4)
  eq(ana.DB.rejectedRealms, nil, "no lo olvida"); eq(ana.DB.agreedRealms.Alliance[GUILD], R4)
  eq(said(ana, "he olvidado"), false)
  run(300)
  logout(jusep2)
  local sv = logout(ana)
  run(60)
  -- Otra sesión: entra primero Pep (Realm6, con la 0.6.1, sin haber coincidido con nadie), luego Ana y luego Jusep.
  local pep = newClient({name = "Pep", realm = R6, random = fixed(0.5)})
  login(pep, 120)
  local ana2 = newClient({name = "Ana", db = sv.db, cdb = sv.cdb, hist = sv.hist, random = fixed(0)})
  login(ana2, 300)
  local jusep3 = newClient({name = "Jusep", db = sj.db, cdb = sj.cdb, hist = sj.hist, random = fixed(0.3)})
  login(jusep3, 600)
  for _, c in ipairs({ana2, pep, jusep3}) do eq(realmOf(c), R4, c.name) end
  eq(said(ana2, "tu hermandad usa el mercado"), false, "Ana no cambia de mercado")
  finish()
end)

test("/oro reino borrar y luego /oro reino <nombre> antes de que cargue la hermandad: al cargar se apuntan los dos, por orden", function()
  local FAKE = "CAMWOWA0Realm0"
  local ana = newClient({name = "Ana", realm = R4, random = fixed(0)})
  local bea = newClient({name = "Bea", realm = R4, random = fixed(0.6)})
  login(ana); login(bea, 120)
  for _, c in ipairs({ana, bea}) do fire(c, "CHAT_MSG_ADDON", "OroHerm", "M1|" .. FAKE, "GUILD", "Bromista-") end
  run(60)
  eq(realmOf(ana), FAKE)
  local sv = logout(ana)
  run(60)
  local function early(saved)
    local c = newClient({name = "Ana", db = saved.db, cdb = saved.cdb, hist = saved.hist, guildLate = true, random = fixed(0)})
    fire(c, "PLAYER_LOGIN"); fire(c, "PLAYER_ENTERING_WORLD", true, false)
    run(2)
    return c
  end
  -- Olvida el falso y pone a mano el suyo, los dos antes de que cargue la hermandad: el falso sigue olvidado.
  local ana2 = early(sv)
  slash(ana2, "reino borrar")
  slash(ana2, "reino " .. R4)
  ana2.guildLate = nil
  fire(ana2, "PLAYER_GUILD_UPDATE")
  run(60)
  eq(ana2.DB.rejectedRealms and dump(ana2.DB.rejectedRealms), dump({Alliance = {[GUILD] = {[FAKE] = true}}}))
  eq(ana2.DB.agreedRealms, nil, "la cuenta lo olvida")
  eq(realmOf(ana2), R4); eq(sourceOf(ana2), "manual")
  -- Después, /oro reino borrar vuelve a lo automático: el de sus datos, no el falso (aunque Bea lo repita).
  slash(ana2, "reino borrar")
  fire(ana2, "CHAT_MSG_ADDON", "OroHerm", "M1|" .. FAKE, "GUILD", "Bea-")
  run(120)
  eq(realmOf(ana2), R4); eq(sourceOf(ana2), "datos")
  -- Con el mismo reino, manda el último: olvidado y puesto a mano otra vez deja de estar olvidado.
  local sv2 = logout(ana2)
  run(60)
  sv2.db.agreedRealms, sv2.db.rejectedRealms = {Alliance = {[GUILD] = FAKE}}, nil
  sv2.cdb.realm, sv2.cdb.realmFrom = FAKE, "hermandad"
  local ana3 = early(sv2)
  eq(sourceOf(ana3), "hermandad")
  slash(ana3, "reino borrar")
  slash(ana3, "reino " .. FAKE)
  ana3.guildLate = nil
  fire(ana3, "PLAYER_GUILD_UPDATE")
  run(60)
  eq(ana3.DB.rejectedRealms, nil); eq(ana3.DB.agreedRealms, nil, "como si lo hubiera escrito con la hermandad cargada")
  eq(realmOf(ana3), FAKE); eq(sourceOf(ana3), "manual")
  finish()
end)

test("Sin hermandad, /oro reino borrar solo borra el de este personaje: no olvida nada para la hermandad en la que entre", function()
  local ana = newClient({name = "Ana", realm = R4, random = fixed(0)})
  login(ana)
  -- Leo dejó su hermandad («Viejos», que usaba Realm4); el de sus datos es Realm6.
  local leo = newClient({name = "Leo", guildLate = true, db = {agreedRealms = {Alliance = {["Viejos"] = R4}}},
                         cdb = {realm = R4, realmFrom = "hermandad", realmOwn = R6}, hist = oldHist({[K6] = 3600}),
                         random = fixed(0.5)})
  leo.guild, leo.guildLate = nil, nil
  login(leo, 30)
  eq(realmOf(leo), R4); eq(sourceOf(leo), "hermandad")
  leo.printed = {}
  slash(leo, "reino")
  local help = table.concat(leo.printed, " | ")
  slash(leo, "reino borrar")
  eq(realmOf(leo), R6); eq(sourceOf(leo), "datos")
  run(600)
  -- Entra en «Los Mineros» (la de Ana, que usa Realm4): lo toma como cualquiera.
  leo.guild = GUILD
  fire(leo, "PLAYER_GUILD_UPDATE")
  run(600)
  eq(realmOf(leo), R4); eq(sourceOf(leo), "hermandad"); eq(leo.DB.rejectedRealms, nil)
  eq(said(leo, "olvidaste"), false)
  assert(said(leo, "he borrado el reino guardado de este personaje. Ahora, reino: " .. R6), table.concat(leo.printed, " | "))
  eq(said(leo, "he olvidado"), false)
  -- Y /oro reino, sin hermandad, no le prometía que borrar lo olvida.
  assert(has(help, "Si no es el bueno, /oro reino borrar lo quita."), help); eq(has(help, "ya no lo toma"), false)
  finish()
end)

test("/oro reino borrar dice lo que hace con cada origen del reino", function()
  local cases = {
    {"juego", {live = R6}, "el juego da el reino (" .. R6 .. ") y es el que se usa: no hay nada que borrar."},
    {"guardado", {db = {realms = {Alliance = R6}}, cdb = {realm = R6, realmFrom = "juego"}}, AUTO .. R6},
    {"datos", {cdb = {realm = R6, realmFrom = "datos"}}, AUTO .. R6},
    {"cuenta", {db = {realms = {Alliance = R6}}, cdb = {profs = {}}}, AUTO .. R6},
    {"fijo", {cdb = {profs = {}}, nohist = true}, AUTO .. "Forever"},
    {"manual", {cdb = {realm = R6, realmFrom = "manual"}}, "he borrado el reino guardado de este personaje. Ahora, reino: " .. R6},
    {"hermandad", {db = {agreedRealms = {Alliance = {[GUILD] = R4}}}, cdb = {realm = R4, realmFrom = "hermandad"}},
     "he olvidado el reino de tu hermandad, " .. R4 .. ", en este personaje (y, para esta hermandad, en tu cuenta): ya no "
       .. "lo toma aunque lo diga un compañero, y el addon acuerda otro con los conectados (si alguno sigue con él, te "
       .. "avisa). Si era el bueno: /oro reino " .. R4 .. ". Ahora, reino: " .. R6},
    {"hermandad", {cdb = {realm = R4, realmFrom = "hermandad"}, guild = false},
     "he borrado el reino guardado de este personaje. Ahora, reino: " .. R6},
  }
  for i, case in ipairs(cases) do
    local o = case[2]
    local c = newClient({name = "X" .. i, live = o.live, db = o.db, cdb = o.cdb, random = fixed(0),
                         hist = not o.nohist and oldHist({[K6] = 3600}) or nil})
    if o.guild == false then c.guild = nil end
    login(c, 30)
    eq(sourceOf(c), case[1], "X" .. i)
    local own, says = c.CharDB.realmOwn, as(c, c.ns.Data.SharedRealm)
    c.printed = {}
    slash(c, "reino borrar")
    assert(said(c, case[3]), "X" .. i .. ": " .. table.concat(c.printed, " | "))
    if case[3]:find(AUTO, 1, true) then
      assert(said(c, "Si no es el bueno, ponlo a mano: /oro reino <nombre>."), "X" .. i)
      eq(c.CharDB.realmOwn, own, "X" .. i .. ": borrar no quita el suyo")
      eq(as(c, c.ns.Data.SharedRealm), says, "X" .. i .. ": lo que dice no cambia")
    end
    cleanup()
  end
  finish()
end)

realPrint(string.format("reino de la hermandad: %d pruebas correctas, %d fallidas", passed, failed))
os.exit(failed == 0 and 0 or 1)
