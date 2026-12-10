-- Oro de Hermandad: comparte profesiones y recetas rentables con la hermandad (mensajes de addon, que no salen en el
-- chat) y lee las profesiones del roster de la hermandad para quien no tenga el addon.
-- De profesiones solo se comparte: nivel, profesiones con su nivel y hasta 8 recetas con beneficio. Nada de bolsas ni oro.
-- Desde la 0.4.0 también viajan por aquí los precios de la lista vigilada de los escaneos completos (Relay.lua,
-- mensajes P3 y Q3): van en una cola aparte de menos prioridad (lo de profesiones nunca espera detrás) y nunca salen en
-- combate, en mazmorras o bandas ni con los mensajes de addon restringidos. Los nombres de los personajes no salen del
-- juego: quien recibe identifica a quien envía con un código seudónimo (ver Relay.lua).
-- Desde la 0.6.1 cada addon dice también a la hermandad el reino que usa (mensaje M1, ver «El reino de la hermandad»),
-- para que toda la hermandad use el mismo mercado.
local _, ns = ...
local Data = ns.Data
local Guild = {}
ns.Guild = Guild

Guild.PREFIX = "OroHerm"
local PROTOCOL = "2"
local MAX_CRAFTS = 8
local STALE_DAYS = 30
local ANNOUNCE_COOLDOWN = 60   -- segundos entre anuncios completos a la hermandad
local RESEND_UNCHANGED = 1800  -- los mismos datos no se vuelven a anunciar antes de esto (salvo si se fuerza)
local REPLY_COOLDOWN = 60      -- segundos entre respuestas a la misma persona
local REQUEST_WINDOW = 120     -- aceptamos susurros de respuesta durante este tiempo tras salir la petición
local REPLY_TTL = REQUEST_WINDOW - 20 -- una respuesta que no ha salido en este tiempo ya no se aceptaría
local MAX_WHISPER_QUEUE = 2 * (MAX_CRAFTS + 1) -- con más susurros en cola se responde con un anuncio a la hermandad
local LOCKDOWN_POLL = 10       -- con el chat bloqueado (mazmorra, banda, encuentro) se espera sin gastar intentos
local MAX_QTY = 1000           -- unidades por receta que aceptamos (munición: 200 por tanda)
local MAX_QTY_V020 = 100       -- la versión 0.2.0 rechaza más y perdería la serie entera: no se envían
local NOGUILD = "_sinhermandad"
local RELAY_MAX_QUEUE = 64     -- mensajes de precios (P3/Q3) en su cola, como mucho
local RELAY_KINDS = {P3 = true, Q3 = true}
local REALM_KIND = "M1"        -- 0.6.1: el reino que usa cada addon
local REALM_LOGIN_DELAY = {2, 20}   -- al entrar, se dice tras unos segundos al azar (si nadie lo ha dicho ya)
local REALM_REPLY_DELAY = {3, 30}   -- una respuesta espera unos segundos al azar (con muchos, contesta el primero)
local REALM_CHANGE_DELAY = {2, 8}   -- tras cambiar de reino a media sesión (/oro reino), se dice enseguida (al azar:
                                    -- si cambian varios a la vez, uno lo dice por todos)
local REALM_REPLY_COOLDOWN = 300    -- cada addon responde como mucho una vez cada 5 min
local REALM_MAX_SENDS = 12          -- y dice el suyo sin que se lo pidan como mucho 12 veces por sesión (las respuestas,
                                    -- con su espera de 5 min, no cuentan: si no, uno conectado mucho rato dejaría de
                                    -- responder a los que entran)
local REALM_HINT_DELAY = 45         -- un compañero pregunta y nadie responde en este rato: se avisa (una vez por sesión)

local state = {
  db = nil, cdb = nil, getSelf = nil, key = nil, settled = false, legacy = nil, importedKey = nil, adopted = {},
  queue = {}, sending = false, owed = false,
  pending = {}, lastAnnounce = -math.huge, announceScheduled = false, forceNext = false, lastSig = nil,
  repliedTo = {}, requestedAt = -math.huge, seq = 0,
  relayQueue = {}, relayHandler = nil, peerHook = nil,
}
-- El reino de la hermandad (M1). armed: ya se entró (Guild.StartRealm); current: lo que este addon dice ahora (el
-- reino, "" si pregunta) y guild, a qué hermandad; need: "announce" o "reply" pendiente; needAt y coveredAt: turnos
-- (seq) de lo último que pidió decirlo y de lo último que lo hizo innecesario (alguien dijo uno igual o menor).
-- heardAt: cuándo se oyó por última vez un reino que cuenta; hint: la pregunta sin respuesta ya se avisó (o espera).
local realmState = {armed = false, current = nil, guild = nil, need = nil, needAt = 0, coveredAt = 0, seq = 0,
                    timerAt = nil, token = 0, lastReply = -math.huge, sends = 0, handler = nil, heardAt = -math.huge,
                    hint = nil}
local realmChanged -- (más abajo) Guild.UpdateKey avisa de un reino o una hermandad nuevos

local SEND = type(Enum) == "table" and Enum.SendAddonMessageResult or nil
local SUCCESS = (SEND and SEND.Success) or 0
local LOCKDOWN = (SEND and SEND.AddOnMessageLockdown) or 11
local RETRY = {[(SEND and SEND.AddonMessageThrottle) or 3] = true, [(SEND and SEND.ChannelThrottle) or 8] = true}

local function split(text, sep)
  local out = {}
  for piece in (text .. sep):gmatch("(.-)" .. sep:gsub("%p", "%%%0")) do out[#out + 1] = piece end
  return out
end

local function clock()
  if type(GetTime) == "function" then return GetTime() end
  return time and time() or 0
end
local function now() return time and time() or 0 end

local function after(seconds, fn)
  if type(C_Timer) == "table" and type(C_Timer.After) == "function" then C_Timer.After(seconds, fn) end
end

-- Entero estricto dentro de un rango (rechaza nan, inf, hex, decimales y negativos).
local function int(text, low, high)
  if type(text) ~= "string" or not text:match("^%d+$") or #text > 10 then return nil end
  local n = tonumber(text)
  if not n or n < low or n > high then return nil end
  return n
end

local function myName()
  return type(UnitName) == "function" and UnitName("player") or nil
end

-- En mazmorras, bandas y encuentros el cliente devuelve "valores secretos": no se puede operar con ellos.
local function secret(value)
  if type(value) == "nil" or type(issecretvalue) ~= "function" then return false end
  local ok, isSecret = pcall(issecretvalue, value)
  return not ok or isSecret == true
end
local function secretTable(t)
  if secret(t) then return true end
  if type(issecrettable) ~= "function" then return false end
  local ok, isSecret = pcall(issecrettable, t)
  return not ok or isSecret == true
end

local function chatLocked()
  if not (type(C_ChatInfo) == "table" and type(C_ChatInfo.InChatMessagingLockdown) == "function") then return false end
  local ok, locked = pcall(C_ChatInfo.InChatMessagingLockdown)
  return ok and locked == true
end

-- Los precios (P3/Q3) esperan también en combate, en mazmorras, bandas, campos de batalla y arenas, y con cualquier
-- restricción de addons activa (Enum.AddOnRestrictionType: combate 0, encuentro 1, piedra angular 2, JcJ 3, mapa 4,
-- chat 5). Si InCombatLockdown o IsInInstance fallan (algo restringido), se espera; si falla la pregunta por una
-- restricción concreta, no bloquea: el propio envío devolvería 11 (bloqueado) y entonces también se espera.
local RESTRICTION_TYPES = {0, 1, 2, 3, 4, 5}
local function restrictionTypes()
  local kinds = type(Enum) == "table" and type(Enum.AddOnRestrictionType) == "table" and Enum.AddOnRestrictionType or nil
  local list = {}
  if kinds then for _, value in pairs(kinds) do if type(value) == "number" then list[#list + 1] = value end end end
  return #list > 0 and list or RESTRICTION_TYPES
end

local function relayBlocked()
  if chatLocked() then return true end
  if type(InCombatLockdown) == "function" then
    local ok, inCombat = pcall(function() return InCombatLockdown() == true end)
    if not ok or inCombat then return true end
  end
  local active = type(C_RestrictedActions) == "table" and C_RestrictedActions.IsAddOnRestrictionActive
  if type(active) == "function" then
    for _, kind in ipairs(restrictionTypes()) do
      local ok, on = pcall(function() return active(kind) == true end)
      if ok and on then return true end
    end
  end
  if type(IsInInstance) == "function" then
    local ok, inside = pcall(function()
      local isInside, kind = IsInInstance()
      return isInside == true and kind ~= "none"
    end)
    if not ok or inside then return true end
  end
  return false
end
Guild.RelayBlocked = relayBlocked

---------------------------------------------------------------------------
-- Nombres
---------------------------------------------------------------------------
-- Mayúsculas y minúsculas en UTF-8: ASCII, Latin-1 (À-Þ), Latin extendido A (Ā-ž) y cirílico.
local function shiftCase(cp, up)
  local d = 0
  if (cp >= 0xC0 and cp <= 0xDE and cp ~= 0xD7) or (cp >= 0x410 and cp <= 0x42F) then d = up and 0 or 32
  elseif (cp >= 0xE0 and cp <= 0xFE and cp ~= 0xF7) or (cp >= 0x430 and cp <= 0x44F) then d = up and -32 or 0
  elseif cp >= 0x400 and cp <= 0x40F then d = up and 0 or 80
  elseif cp >= 0x450 and cp <= 0x45F then d = up and -80 or 0
  elseif cp == 0xFF then d = up and 0x79 or 0      -- ÿ / Ÿ
  elseif cp == 0x178 then d = up and 0 or -0x79
  elseif (cp >= 0x100 and cp <= 0x12F) or (cp >= 0x132 and cp <= 0x137) or (cp >= 0x14A and cp <= 0x177) then
    d = cp % 2 == 0 and (up and 0 or 1) or (up and -1 or 0)
  elseif (cp >= 0x139 and cp <= 0x148) or (cp >= 0x179 and cp <= 0x17E) then
    d = cp % 2 == 1 and (up and 0 or 1) or (up and -1 or 0)
  end
  return cp + d
end

local function changeCase(text, up)
  text = text:gsub("[\194-\223][\128-\191]", function(ch)
    local a, b = ch:byte(1, 2)
    local cp = shiftCase((a - 192) * 64 + (b - 128), up)
    return string.char(192 + math.floor(cp / 64), 128 + cp % 64)
  end)
  return (text:gsub("[A-Za-z]", up and string.upper or string.lower))
end

-- Clave sin mayúsculas para comparar nombres (con caché: el roster compara muchos).
local folded = {}
local function fold(text)
  local out = folded[text]
  if not out then out = changeCase(text, false); folded[text] = out end
  return out
end
Guild.Fold = fold -- Relay.lua calcula el código de cada personaje con estas mismas minúsculas

-- Tu reino y de dónde sale (Data.Realm: WoW Forever ya no lo da; el último conocido, el de tus datos guardados o
-- «Forever», que es "fijo"). nil si no se puede saber.
local function ownRealm()
  if type(Data) ~= "table" or type(Data.Realm) ~= "function" then return nil end
  local ok, realm, source = pcall(Data.Realm)
  if ok and not secret(realm) and type(realm) == "string" and realm ~= "" then return realm, source end
  return nil
end

-- Nombres al estilo del servidor: primera letra en mayúscula, el resto en minúscula y sin tu propio reino.
function Guild.NormalizeName(name)
  if type(name) ~= "string" then return nil end
  name = name:gsub("^%s+", ""):gsub("%s+$", "")
  if name == "" or #name > 64 then return nil end
  local base, realm = name:match("^([^%-]+)%-(.*)$")
  base = base or name
  if realm then
    realm = realm:gsub("[%s%-]", "")
    local mine = realm ~= "" and ownRealm() or nil
    if realm == "" or (type(mine) == "string" and fold((realm:gsub("'", ""))) == fold((mine:gsub("[%s%-']", "")))) then
      realm = nil
    end
  end
  local first, rest = base:match("^([%z\1-\127\194-\244][\128-\191]*)(.*)$")
  if not first then return nil end
  local out = changeCase(first, true) .. changeCase(rest, false)
  if realm then out = out .. "-" .. realm end
  return out
end

local function shortName(sender)
  if type(sender) ~= "string" then return nil end
  if type(Ambiguate) == "function" then return Ambiguate(sender, "none") end
  return (sender:match("^([^%-]+)")) or sender
end
Guild.ShortName = shortName

---------------------------------------------------------------------------
-- Almacén por hermandad
---------------------------------------------------------------------------
local function findName(members, name)
  if members[name] then return name end
  local target = fold(name)
  for existing in pairs(members) do
    if fold(existing) == target then return existing end
  end
  return nil
end

-- La 0.2.0 guardaba los amigos a mano tal como se escribían, también con tu reino («Ana-Forever»): salían duplicados
-- junto a «Ana» y no se podían quitar. Esas claves pasan a la forma normal y lo manual se junta con lo que ya hubiera,
-- sin pisarlo. Solo las que no traen datos del addon ni del roster (esas ya llegan con el nombre del servidor).
local function adoptLegacyNames(members)
  local moves = {}
  for name, friend in pairs(members) do
    local clean = Guild.NormalizeName(name)
    if clean and clean ~= name and type(friend) == "table" and type(friend.manual) == "table"
       and not friend.addon and not friend.roster then
      moves[#moves + 1] = {from = name, to = clean}
    end
  end
  for _, move in ipairs(moves) do
    local old = members[move.from]
    members[move.from] = nil
    local profs = type(old.manual.profs) == "table" and old.manual.profs or {}
    if next(profs) then
      local key = findName(members, move.to) or move.to
      local target = type(members[key]) == "table" and members[key] or {}
      members[key] = target
      target.manual = type(target.manual) == "table" and target.manual or {}
      target.manual.profs = type(target.manual.profs) == "table" and target.manual.profs or {}
      for prof, rank in pairs(profs) do
        if target.manual.profs[prof] == nil then target.manual.profs[prof] = rank end
      end
    end
  end
end

-- OroHermandadCharDB (Guild.Init; antes, la global).
local function charDB()
  local cdb = state.cdb or OroHermandadCharDB
  return type(cdb) == "table" and cdb or nil
end

-- «Forever/Hermandad» guarda lo de la hermandad con el reino de reserva («fijo»: el juego no da el reino y no hay
-- ninguno guardado) o con «Forever» elegido a propósito (/oro reino forever, o porque lo da el juego). Lo primero es de
-- un personaje que aún no sabe su reino: cuando lo sepa, lo suyo le sigue (adoptOtherRealms). Por eso:
--   cada personaje apunta la hermandad que usa con el de reserva (OroHermandadCharDB.fallbackGuild) y solo él se lleva
--   ese almacén al entrar con un reino de verdad: otro personaje de la cuenta con un reino de verdad no le quita sus
--   amigos (si varios siguen con el de reserva, lo comparten y se lo lleva el primero que sepa su reino);
--   el almacén usado con «Forever» elegido queda marcado (chosen = true) y ya no se mueve al entrar: es de quien lo
--   eligió, aunque lo usen también otros con el de reserva.
local function markFallback(key, realm, source)
  local fallback = type(Data) == "table" and Data.FALLBACK_REALM
  if type(fallback) ~= "string" or realm ~= fallback or type(key) ~= "string"
     or key:sub(1, #fallback + 1) ~= fallback .. "/" then return end
  local guildName = key:sub(#fallback + 2)
  local cdb = charDB()
  if source == "fijo" then
    if cdb and cdb.fallbackGuild ~= guildName then cdb.fallbackGuild = guildName end
    return
  end
  if cdb and cdb.fallbackGuild == guildName then cdb.fallbackGuild = nil end
  local db = state.db
  local bucket = db and type(db.guilds) == "table" and db.guilds[key]
  if type(bucket) == "table" and bucket.chosen ~= true then bucket.chosen = true end
end

-- Miembros de la hermandad actual; nil mientras no se sabe cuál es (nada se guarda en un sitio equivocado).
local function store()
  local db = state.db
  if not db then return nil end
  local key = state.key
  if not key or (key == NOGUILD and not state.settled) then key = Guild.UpdateKey() end -- al entrar puede tardar
  if not key then return nil end
  local bucket = type(db.guilds[key]) == "table" and db.guilds[key] or {}
  bucket.members = type(bucket.members) == "table" and bucket.members or {}
  db.guilds[key] = bucket
  -- Nombres de la 0.2.0, una vez por sesión y hermandad, con tu reino ya legible (el almacén sin hermandad no es de
  -- ningún reino: ahí no se toca nada). Con el reino de reserva («Forever», "fijo") tampoco: no es seguro que sea el
  -- tuyo de antes.
  local realm, source = ownRealm()
  if key ~= NOGUILD and not state.adopted[key] and realm and source ~= "fijo" then
    state.adopted[key] = true
    adoptLegacyNames(bucket.members)
  end
  markFallback(key, realm, source)
  return bucket.members
end

-- canonical: el nombre viene del servidor (addon o roster) y manda su grafía si había otra guardada.
local function member(name, create, canonical)
  local members = store()
  if not members or not name then return nil end
  local key = findName(members, name)
  if key and canonical and key ~= name then
    members[name], members[key] = members[key], nil
    state.pending[name], state.pending[key] = state.pending[key], nil
    key = name
  end
  if not key then
    if not create then return nil end
    key = name
    members[key] = {}
  end
  return members[key], key
end

local function sameProfs(a, b)
  if type(a) ~= "table" or type(b) ~= "table" then return false end
  for k, v in pairs(a) do if b[k] ~= v then return false end end
  for k in pairs(b) do if a[k] == nil then return false end end
  return true
end

-- La 0.1 guardaba todo en db.guild, sin separar por hermandad. Sus amigos a mano pasan a la hermandad actual
-- cuando se conoce de verdad; hasta entonces db.guild se queda en el archivo.
local function migrateLegacy()
  local legacy, key = state.legacy, state.key
  if not legacy or not key or (key == NOGUILD and not state.settled) then return end
  state.legacy = nil
  for name, old in pairs(legacy) do
    local clean = Guild.NormalizeName(name)
    if clean and type(old) == "table" and old.manual and type(old.profs) == "table" then
      local profs = {}
      for prof, value in pairs(old.profs) do
        local rank = tonumber(value)
        if Data.PROFESSIONS[prof] and rank and rank == rank then profs[prof] = math.max(1, math.min(450, math.floor(rank))) end
      end
      local friend = next(profs) and member(clean, true)
      if friend then
        friend.manual = type(friend.manual) == "table" and friend.manual or {}
        friend.manual.profs = type(friend.manual.profs) == "table" and friend.manual.profs or {}
        for prof, rank in pairs(profs) do friend.manual.profs[prof] = friend.manual.profs[prof] or rank end
      end
    end
  end
  if state.db then state.db.guild = nil end
end

local function seenAt(part)
  local seen = type(part) == "table" and part.seen
  return (type(seen) == "number" and seen == seen) and seen or 0
end

-- Lo que se sabe de alguien en otro almacén de la misma hermandad (from) se junta con lo de este (into), parte por
-- parte: las profesiones a mano, todas (si una está en los dos, la de más nivel); lo del addon y lo del roster, lo
-- visto más recientemente.
local function mergeFriend(into, from)
  if type(from.manual) == "table" then
    if type(into.manual) ~= "table" then
      into.manual = from.manual
    elseif type(from.manual.profs) == "table" then
      into.manual.profs = type(into.manual.profs) == "table" and into.manual.profs or {}
      local profs = into.manual.profs
      for prof, rank in pairs(from.manual.profs) do
        local have, new = tonumber(profs[prof]), tonumber(rank)
        if profs[prof] == nil or (new and new == new and not (have and have >= new)) then profs[prof] = rank end
      end
    end
  end
  for _, part in ipairs({"addon", "roster"}) do
    if type(from[part]) == "table" and (type(into[part]) ~= "table" or seenAt(from[part]) > seenAt(into[part])) then
      into[part] = from[part]
    end
  end
end

-- Lo de la hermandad guardado con otro reino (old) pasa al almacén de ahora (key): quien no estaba, tal cual; quien ya
-- estaba, junto con lo de allí (mergeFriend). El de antes se quita (si se quedara, un amigo quitado con /oro amigo
-- borrar volvería de allí).
local function adoptBucket(old, key)
  local db = state.db
  local bucket = db and type(db.guilds) == "table" and db.guilds[old]
  if key == old or type(bucket) ~= "table" then return end
  db.guilds[old] = nil
  local target = db.guilds[key]
  if type(target) ~= "table" then
    bucket.chosen = nil -- con la clave nueva se vuelve a decidir (markFallback)
    db.guilds[key] = bucket
    return
  end
  target.members = type(target.members) == "table" and target.members or {}
  for name, friend in pairs(type(bucket.members) == "table" and bucket.members or {}) do
    if type(name) == "string" and type(friend) == "table" then
      local existing = findName(target.members, name)
      if existing and type(target.members[existing]) == "table" then
        mergeFriend(target.members[existing], friend)
      else
        target.members[existing or name] = friend
      end
    end
  end
end

-- La misma hermandad con otro reino (WoW Forever ya no lo da; Data.Realm). Sus datos siguen al reino de ahora:
--   «/Hermandad»: lo de la 0.5.x mientras el juego daba el reino vacío y el addon aún no lo resolvía;
--   «Forever/Hermandad», cuando ya hay uno de verdad (de /oro reino, del juego o de tus datos), solo si este personaje
--   lo usó con el reino de reserva («fijo»; markFallback) y ningún personaje lo usa con «Forever» elegido; lo apuntado
--   en el personaje se quita igual (ya sabe su reino);
--   la clave de antes en esta sesión: /oro reino (o borrar), o el juego o tus datos dan el reino a media sesión;
--   la del reino que usaba este personaje antes de pasar al de su hermandad (0.6.1, Data.PreviousRealm): puede haber
--   sido en otra sesión (otro personaje de la cuenta lo oyó) o antes de saberse la hermandad.
local function adoptOtherRealms(guildName, key, source)
  adoptBucket("/" .. guildName, key)
  local prevRealm = type(Data) == "table" and type(Data.PreviousRealm) == "function" and Data.PreviousRealm() or nil
  if type(prevRealm) == "string" then
    adoptBucket(prevRealm .. "/" .. guildName, key)
    -- Una vez: si otro personaje de la cuenta sigue con ese reino, lo que guarde después con él es suyo.
    local prevCdb = charDB()
    if prevCdb then prevCdb.realmPrev = nil end
  end
  local fallback = type(Data) == "table" and Data.FALLBACK_REALM
  local cdb = charDB()
  if source and source ~= "fijo" and type(fallback) == "string" and cdb and cdb.fallbackGuild ~= nil then
    local fallbackKey = fallback .. "/" .. guildName
    local saved = state.db and type(state.db.guilds) == "table" and state.db.guilds[fallbackKey]
    if cdb.fallbackGuild == guildName and type(saved) == "table" and saved.chosen ~= true then
      adoptBucket(fallbackKey, key)
    end
    cdb.fallbackGuild = nil
  end
  local prev = state.key
  local suffix = "/" .. guildName
  if type(prev) == "string" and prev ~= NOGUILD and prev ~= key and prev:sub(-#suffix) == suffix then
    adoptBucket(prev, key)
  end
end

-- Clave de la hermandad actual (reino + nombre; el reino, el de Data.Realm). nil si estás en una pero aún no ha
-- cargado.
function Guild.UpdateKey()
  local key = NOGUILD
  if type(IsInGuild) == "function" and IsInGuild() and type(GetGuildInfo) == "function" then
    local ok, guildName = pcall(GetGuildInfo, "player")
    if not ok or secret(guildName) or type(guildName) ~= "string" or guildName == "" then
      if state.key == NOGUILD then state.key = nil end -- aún no ha cargado: se conserva solo una hermandad ya conocida
      return state.key
    end
    local realm, source = ownRealm()
    key = (realm or "") .. "/" .. guildName
    adoptOtherRealms(guildName, key, source)
    markFallback(key, realm, source)
    state.settled = true -- con el nombre de la hermandad legible, la identidad es fiable
  end
  state.key = key
  migrateLegacy()
  realmChanged()
  return key
end

-- Core la llama unos segundos después de entrar al mundo: IsInGuild() ya es fiable aunque dé false.
function Guild.Settle()
  state.settled = true
  return Guild.UpdateKey()
end

-- Clave de una hermandad real ya identificada, o nil. Lo que llega de la hermandad solo se guarda con ella.
local function guildKey()
  local key = state.key
  if not key or key == NOGUILD then key = Guild.UpdateKey() end
  if key == NOGUILD then return nil end
  return key
end

---------------------------------------------------------------------------
-- Envío con cola, reintento y límite de ritmo
---------------------------------------------------------------------------
-- "sent", "retry" (el servidor frena), "lockdown" (chat bloqueado: se espera) o "fail".
-- Los precios (entry.relay) además esperan en combate, en instancias y con los mensajes de addon restringidos.
local function rawSend(entry)
  if not (type(C_ChatInfo) == "table" and type(C_ChatInfo.SendAddonMessage) == "function") then return "fail" end
  if entry.channel == "GUILD" and not (type(IsInGuild) == "function" and IsInGuild()) then return "fail" end
  if chatLocked() or (entry.relay and relayBlocked()) then return "lockdown" end
  local ok, result = pcall(C_ChatInfo.SendAddonMessage, Guild.PREFIX, entry.msg, entry.channel, entry.target)
  if not ok then return "fail" end
  if result == LOCKDOWN then return "lockdown" end
  if RETRY[result] then return "retry" end
  return (result == nil or result == true or result == SUCCESS) and "sent" or "fail"
end

local function without(queue, drop)
  local keep = {}
  for _, other in ipairs(queue) do if not drop(other) then keep[#keep + 1] = other end end
  return keep
end

-- Primer mensaje de precios que aún vale: uno que lleva en cola más que su ttl se quita con el resto de su serie,
-- sin avisar (el escaneo sigue en el buzón de quien lo hizo y puede llegar luego con la puesta al día).
local function nextRelay()
  local entry = state.relayQueue[1]
  while entry and clock() - entry.queuedAt > entry.ttl do
    local series = entry.series
    state.relayQueue = without(state.relayQueue, function(other) return other.series == series end)
    entry = state.relayQueue[1]
  end
  return entry
end

-- Un mensaje cada 1,2 s. Primero la cola de profesiones (H2/C2/R2, con su lógica de respuestas y anuncios
-- pendientes); los precios solo salen cuando esa cola está vacía. Solo hay un envío programado a la vez (pumpToken):
-- si los precios esperan (combate, instancia, frenazo del servidor) y llega algo de profesiones, sale ya.
local pump
local pumpToken = 0
local function schedulePump(delay, waitingRelay)
  pumpToken = pumpToken + 1
  local token = pumpToken
  state.waitingRelay = waitingRelay or false
  after(delay, function() if token == pumpToken then pump() end end)
end

pump = function()
  local entry = state.queue[1]
  -- Respuestas por susurro que llegarían cuando quien pidió ya no las acepta: fuera, y luego va un anuncio general.
  while entry and entry.channel == "WHISPER" and not (entry.series and entry.series.started)
        and clock() - entry.queuedAt > REPLY_TTL do
    table.remove(state.queue, 1)
    state.owed = true
    entry = state.queue[1]
  end
  if not entry and state.owed then
    state.owed, state.sending = false, false
    Guild.Announce(true)
    if state.sending then return end -- el anuncio ya está en cola y su envío, programado
  end
  local relay = false
  if not entry then
    entry = nextRelay()
    relay = entry ~= nil
  end
  if not entry then
    state.sending = false
    return
  end
  state.sending = true
  local status = rawSend(entry)
  if status == "lockdown" then schedulePump(LOCKDOWN_POLL, relay); return end -- no gasta intentos
  entry.tries = (entry.tries or 0) + 1
  if status == "retry" and entry.tries < 6 then schedulePump(5, relay); return end
  if relay then
    table.remove(state.relayQueue, 1)
    if status == "sent" then
      if entry.series then entry.series.started = true end
      if entry.onSent then
        local ok, err = pcall(entry.onSent, entry)
        if not ok then Guild.relayError = tostring(err) end
      end
    else
      -- Sin esta parte la serie no se completa: fuera el resto (y, si era un susurro, todo lo que iba a esa persona).
      -- Nunca deja un anuncio de profesiones pendiente (state.owed): los precios no los repite nadie.
      local series, target = entry.series, entry.channel == "WHISPER" and entry.target or nil
      state.relayQueue = without(state.relayQueue, function(other)
        return other.series == series or (target ~= nil and other.channel == "WHISPER" and other.target == target)
      end)
    end
  else
    table.remove(state.queue, 1)
    if status == "sent" then
      if entry.series then entry.series.started = true end
      if entry.kind == "request" then state.requestedAt = clock() end -- la ventana de respuestas cuenta desde aquí
    elseif entry.series then
      -- Sin esta parte la serie no se completa: se quita el resto y, si fue por el ritmo del servidor, se repite luego.
      local series = entry.series
      state.queue = without(state.queue, function(other) return other.series == series end)
      if status == "retry" then state.owed = true end
    end
  end
  schedulePump(1.2) -- el servidor admite ráfagas de 10 y luego 1 por segundo
end

local function startPump()
  if not state.sending then
    state.sending = true
    schedulePump(0.2)
  end
end

local function enqueue(msg, channel, target, kind, series)
  if type(msg) ~= "string" or #msg > 250 then return end
  state.queue[#state.queue + 1] = {msg = msg, channel = channel or "GUILD", target = target, kind = kind,
                                   series = series, queuedAt = clock()}
  if state.sending and state.waitingRelay then schedulePump(0.2) else startPump() end
end

-- Una serie de mensajes de precios (Relay.lua) en su cola de menos prioridad. ttl: segundos que puede esperar cada
-- parte; onSent(entry): al salir cada parte de verdad (las ventanas de la puesta al día empiezan ahí). Devuelve false
-- sin poner nada en cola si algún mensaje pasa de 250 bytes o la cola pasaría de 64 mensajes.
function Guild.EnqueueRelay(messages, channel, target, ttl, onSent)
  if type(messages) ~= "table" or #messages == 0 then return false end
  if #state.relayQueue + #messages > RELAY_MAX_QUEUE then return false end
  for _, msg in ipairs(messages) do
    if type(msg) ~= "string" or msg == "" or #msg > 250 then return false end
  end
  channel = channel or "GUILD"
  if channel == "WHISPER" and type(target) ~= "string" then return false end
  local series, at = {}, clock()
  for _, msg in ipairs(messages) do
    state.relayQueue[#state.relayQueue + 1] = {msg = msg, channel = channel, target = target, kind = "relay",
      relay = true, series = series, queuedAt = at, ttl = tonumber(ttl) or 600,
      onSent = type(onSent) == "function" and onSent or nil}
  end
  startPump()
  return true
end

-- Mensajes de precios esperando turno.
function Guild.RelayQueued() return #state.relayQueue end

-- Quita de la cola de precios los mensajes para los que drop(texto) es verdad (con /oro compartir off, tus P3). Las
-- partes de una serie que ya salieron caducan en quien las recibe como serie incompleta. Devuelve cuántos quitó.
function Guild.DropRelay(drop)
  if type(drop) ~= "function" then return 0 end
  local before = #state.relayQueue
  state.relayQueue = without(state.relayQueue, function(entry)
    local ok, yes = pcall(drop, entry.msg)
    return ok and yes == true
  end)
  return before - #state.relayQueue
end

-- Relay.lua recibe aquí los mensajes P3 y Q3 (de la hermandad y por susurro; él aplica sus reglas) y se entera de
-- quién acaba de anunciarse a la hermandad (H2 o R2), para pedirle los precios que se perdió.
function Guild.SetRelayHandler(fn) state.relayHandler = type(fn) == "function" and fn or nil end
function Guild.OnPeerSeen(fn) state.peerHook = type(fn) == "function" and fn or nil end

local function peerSeen(sender, kind, channel)
  if not state.peerHook then return end
  local ok, err = pcall(state.peerHook, sender, kind, channel)
  if not ok then Guild.relayError = tostring(err) end
end

---------------------------------------------------------------------------
-- El reino de la hermandad (0.6.1, mensaje M1)
---------------------------------------------------------------------------
-- Antes del cambio del cliente, el juego daba a personajes del mismo mundo reinos internos distintos y cada addon
-- resuelve el suyo (Data.Realm): la hermandad quedaba partida en mercados que no se pasan precios. Por eso cada addon
-- dice a su hermandad el reino que usa, "M1|<reino>" (solo si cuenta: Data.SharedRealm), una vez al entrar y cuando
-- cambia a media sesión; uno cuyo reino no cuenta («Forever» de reserva, o uno puesto a mano que no se dice) pregunta
-- con "M1|". Quien oye uno menor que el suyo pasa a él (Data.HearRealm; Core lo avisa en el chat; uno puesto a mano no
-- cambia, pero se le avisa); quien oye uno mayor, o la pregunta, responde con el suyo. Así todos acaban en el menor,
-- también a través de un compañero que ya lo tiene, y como el reino solo baja no hay idas y vueltas.
-- Para que en una hermandad de 40 no responda todo el mundo: lo que se dice espera unos segundos al azar y no sale si
-- entretanto alguien dijo uno igual o menor (lo han oído todos), ni aunque ya estuviera en la cola; una pregunta
-- tampoco sale si otro ya preguntó. Cada addon responde como mucho una vez cada 5 min y dice el suyo sin que se lo
-- pidan como mucho 12 veces por sesión. Si un compañero pregunta, nadie conectado tiene un reino que se diga y el tuyo
-- cuenta pero no se dice (puesto a mano sin conocerlo, o de tu cuenta y quizá de otro mundo), Core lo avisa una vez por
-- sesión (cada uno puede estar en un mercado distinto). Uno que olvidaste con /oro reino borrar no se toma aunque lo
-- diga un compañero (Data.HearRealm: "olvidado"; Core lo avisa una vez).
-- Va en la cola de profesiones, delante de lo que espera en ella (así sale a sus segundos al azar y no todos a
-- la vez detrás de las respuestas por susurro de un login masivo): un mensaje corto que nunca quita sitio a los
-- precios. Solo por el canal de la hermandad (nunca por susurro, y lo que llega por susurro no cuenta) y sin nombres
-- de personajes: solo el reino. Las versiones de antes no conocen M1 y lo ignoran (Guild.Handle: tipo desconocido).

-- Unos segundos al azar dentro de range, con decimales: dos compañeros casi nunca responden en el mismo instante.
local function realmRandom(range)
  local ok, n = pcall(math.random)
  if not ok or type(n) ~= "number" or n ~= n or n < 0 or n > 1 then n = 0 end
  return range[1] + n * (range[2] - range[1])
end

local function realmTurn() realmState.seq = realmState.seq + 1; return realmState.seq end

-- Lo que diría ahora este addon y el reino que dice: "M1|<reino>" si el tuyo cuenta o, si no (el de reserva, uno puesto
-- a mano que no se dice), "M1|" y "": pregunta (quien tenga uno que cuenta responde). nil si no se puede saber.
local function realmMessage()
  if type(Data) ~= "table" or type(Data.SharedRealm) ~= "function" then return nil end
  local ok, realm = pcall(Data.SharedRealm)
  if not ok or secret(realm) then return nil end
  if type(realm) == "string" and realm ~= "" then return REALM_KIND .. "|" .. realm, realm end
  return REALM_KIND .. "|", ""
end

-- Un M1 en la cola de profesiones: delante de lo que espera (detrás solo de una serie que ya empezó a salir).
local function enqueueRealm(msg)
  local at = 1
  while state.queue[at] and state.queue[at].series and state.queue[at].series.started do at = at + 1 end
  table.insert(state.queue, at, {msg = msg, channel = "GUILD", kind = "realm", queuedAt = clock()})
  if state.sending and state.waitingRelay then schedulePump(0.2) else startPump() end
end

-- El M1 que espera en la cola sin haber salido (o nil).
local function queuedRealm()
  for _, entry in ipairs(state.queue) do if entry.kind == "realm" then return entry end end
  return nil
end

-- Fuera de la cola el M1 que aún no salió: ya no hace falta (alguien dijo uno igual o menor) o ya no es lo que dirías.
local function dropQueuedRealm()
  if queuedRealm() then state.queue = without(state.queue, function(entry) return entry.kind == "realm" end) end
end

local fireRealm
local function scheduleRealm(delay)
  local rs = realmState
  local at = clock() + delay
  if rs.timerAt and rs.timerAt <= at then return end
  rs.timerAt, rs.token = at, rs.token + 1
  local token = rs.token
  after(delay, function()
    if token ~= rs.token then return end
    rs.timerAt = nil
    fireRealm()
  end)
end

fireRealm = function()
  local rs = realmState
  if not rs.need then return end
  if rs.coveredAt > rs.needAt then rs.need = nil; return end -- alguien ya dijo uno igual o menor: lo han oído todos
  if not state.key or state.key == NOGUILD then return end -- se dice cuando se sepa la hermandad (realmChanged)
  if rs.need == "reply" then
    local wait = rs.lastReply + REALM_REPLY_COOLDOWN - clock()
    if wait > 0 then scheduleRealm(wait + realmRandom(REALM_REPLY_DELAY)); return end
  end
  local msg, said = realmMessage()
  -- Una respuesta solo con un reino que cuenta (preguntar es cosa del anuncio al entrar). El tope de la sesión, solo
  -- para lo que se dice sin que lo pidan: las respuestas ya esperan 5 min entre una y otra.
  local reply = rs.need == "reply"
  if not msg or (reply and said == "") or (not reply and rs.sends >= REALM_MAX_SENDS) then rs.need = nil; return end
  local queued = queuedRealm()
  if queued and queued.msg == msg then rs.need = nil; return end -- ya espera en la cola: sale ese
  dropQueuedRealm()
  if reply then rs.lastReply = clock() else rs.sends = rs.sends + 1 end
  rs.need, rs.current, rs.coveredAt = nil, said, realmTurn()
  enqueueRealm(msg)
end

-- ¿Tu M1 de ahora ya espera en la cola? Entonces responde por ti.
local function realmWaiting()
  local queued = queuedRealm()
  return queued ~= nil and queued.msg == realmMessage()
end

-- Hay que decirlo: "announce" (al entrar o tras un cambio) o "reply" (alguien tiene uno mayor o pregunta).
local function needRealm(kind, delay)
  local rs = realmState
  if kind == "announce" or not rs.need then rs.need = kind end
  rs.needAt = realmTurn()
  scheduleRealm(delay)
end

-- Guild.UpdateKey: con la hermandad ya sabida, si lo que este addon dice cambió (/oro reino, /oro reino borrar, la
-- hermandad que carga tarde y da el reino de tus datos) o estás en otra hermandad, se dice; y lo que esperaba a la
-- hermandad, sale.
realmChanged = function()
  local rs = realmState
  if not rs.armed or not state.key or state.key == NOGUILD then return end
  local guild = state.key:match("/([^/]*)$")
  local _, said = realmMessage()
  if said ~= rs.current or guild ~= rs.guild then
    rs.current, rs.guild = said, guild
    dropQueuedRealm() -- lo que esperaba en la cola ya no es lo que dices (o no es para esta hermandad)
    if said ~= nil then needRealm("announce", realmRandom(REALM_CHANGE_DELAY)); return end
  end
  if rs.need and not rs.timerAt then scheduleRealm(realmRandom(REALM_CHANGE_DELAY)) end
end

local function realmHandler(kind, realm)
  local rs = realmState
  if not rs.handler then return end
  local ok, err = pcall(rs.handler, kind, realm)
  if not ok then Guild.realmError = tostring(err) end
end

-- ¿Usas un reino que cuenta pero no se dice? Uno puesto con /oro reino que no conoces, o uno de tu cuenta que puede ser
-- de otro mundo (Data.SharedRealm): dos así, con reinos distintos, se quedan cada uno en el suyo sin saberlo. Con
-- «Forever», los que preguntan usan el mismo: no hace falta avisar.
local function unsaidCandidate()
  if type(Data) ~= "table" or type(Data.Realm) ~= "function" or type(Data.RealmCandidate) ~= "function" then return false end
  local ok, realm = pcall(Data.Realm)
  return ok and Data.RealmCandidate(realm) == true
end

-- Un compañero pregunta y este addon tampoco tiene un reino que se diga: si en REALM_HINT_DELAY nadie dice uno, Core
-- lo avisa (una vez por sesión). Solo con alguien más preguntando (quien entra solo no ve nada) y con un reino que
-- cuenta y no se dice (unsaidCandidate).
local function watchUnanswered()
  local rs = realmState
  if rs.hint then return end
  rs.hint = "espera"
  local askedAt = clock()
  after(REALM_HINT_DELAY, function()
    local _, said = realmMessage()
    if rs.heardAt >= askedAt or said ~= "" or not unsaidCandidate() then rs.hint = nil; return end
    rs.hint = "avisado"
    realmHandler("nadie", "")
  end)
end

-- Lo que dice un compañero ("" si pregunta). Solo llega por el canal de la hermandad.
local function heardRealm(heard)
  local rs = realmState
  if type(heard) ~= "string" or #heard > 64 then return end
  if heard == "" then
    local _, said = realmMessage()
    if said and said ~= "" then
      if not realmWaiting() then needRealm("reply", realmRandom(REALM_REPLY_DELAY)) end
    elseif said == "" then
      -- Otro ya preguntó: quien tenga un reino que se dice responde a toda la hermandad (también a ti). Tu pregunta,
      -- pendiente o en la cola, sobra.
      if rs.need == "announce" then rs.coveredAt, rs.need, rs.timerAt, rs.token = realmTurn(), nil, nil, rs.token + 1 end
      dropQueuedRealm()
      watchUnanswered()
    end
    return
  end
  if type(Data) ~= "table" or type(Data.HearRealm) ~= "function" then return end
  local ok, outcome = pcall(Data.HearRealm, heard)
  if not ok then Guild.realmError = tostring(outcome); return end
  -- Uno que olvidaste con /oro reino borrar: como si no se hubiera dicho (Core avisa una vez de que ese compañero sigue
  -- con él).
  if outcome == "olvidado" then realmHandler("olvidado", heard); return end
  if outcome then rs.heardAt = clock() end
  if outcome == "mayor" then
    if not realmWaiting() then needRealm("reply", realmRandom(REALM_REPLY_DELAY)) end
    return
  end
  if not outcome then return end -- no cuenta
  -- Igual o menor que el tuyo (o el tuyo no se dice): ya no hace falta decir el tuyo ni preguntar (lo han oído todos).
  -- Lo pendiente se olvida, también lo que ya esperaba en la cola: lo que haga falta después espera otra vez sus
  -- segundos al azar.
  rs.coveredAt, rs.need, rs.timerAt, rs.token = realmTurn(), nil, nil, rs.token + 1
  dropQueuedRealm()
  -- Si ahora dirías lo que se acaba de oír (pasas a él, o uno que no se decía pasa a decirse: "igual"), lo ha oído toda
  -- la hermandad: no se repite (si no, el siguiente Guild.UpdateKey lo diría otra vez, y a la vez en todos).
  local _, said = realmMessage()
  if said == heard then rs.current = heard end
  if outcome == "igual" and type(Data.PreviousRealm) == "function" and Data.PreviousRealm() then
    -- Uno que no se decía pasa a ser el de este personaje: lo de su hermandad guardado con el suyo le sigue ya (el
    -- mercado no cambia; Core repinta la hermandad).
    Guild.UpdateKey()
    realmHandler("confirmado", heard)
  end
  if outcome == "adoptado" or outcome == "manual" or outcome == "otro" then realmHandler(outcome, heard) end
end

-- Core, al entrar (con el anuncio de profesiones): a partir de ahora se dice el reino a la hermandad.
function Guild.StartRealm()
  local rs = realmState
  if rs.armed then return end
  rs.armed = true
  local _, said = realmMessage()
  rs.current = said
  rs.guild = state.key and state.key ~= NOGUILD and state.key:match("/([^/]*)$") or nil
  if said ~= nil then needRealm("announce", realmRandom(REALM_LOGIN_DELAY)) end
end

-- fn(kind, reino): "adoptado" (tu reino pasa a ser el de tu hermandad: Core cambia de mercado y lo avisa), "manual"
-- (tu hermandad usa otro, menor, pero el tuyo lo pusiste con /oro reino), "otro" (un compañero usa uno mayor que el
-- tuyo puesto con /oro reino, que no se dice: Data.HearRealm), "confirmado" (tu hermandad confirma el que usabas sin
-- decirlo y lo de la hermandad guardado con el de antes ya le siguió), "olvidado" (un compañero usa uno que olvidaste
-- con /oro reino borrar: no se toma) o "nadie" (un compañero pregunta y nadie conectado tiene un reino que se diga;
-- reino "").
function Guild.OnRealmChange(fn) realmState.handler = type(fn) == "function" and fn or nil end

---------------------------------------------------------------------------
-- Codificación
---------------------------------------------------------------------------
function Guild.EncodeHello(level, profs, craftCount, seq)
  local parts, keys = {}, {}
  for key in pairs(profs or {}) do keys[#keys + 1] = key end
  table.sort(keys)
  for _, key in ipairs(keys) do
    local rank = tonumber(profs[key])
    if rank and Data.PROFESSIONS[key] then parts[#parts + 1] = key .. "=" .. math.floor(rank) end
  end
  return string.format("H%s|%d|%s|%d|%d", PROTOCOL, math.floor(tonumber(level) or 0), table.concat(parts, ","),
    craftCount or 0, seq or 0)
end

function Guild.EncodeCraft(seq, index, total, craft)
  local reagents = {}
  for _, r in ipairs(craft.reagents or {}) do reagents[#reagents + 1] = r[1] .. ":" .. r[2] end
  return string.format("C%s|%d|%d|%d|%d|%d|%d|%s", PROTOCOL, seq, index, total, craft.product, craft.qty or 1,
    math.floor(craft.profit or 0), table.concat(reagents, ";"))
end

local function parseProfs(text)
  local profs = {}
  if not text or text == "" then return profs end
  local count = 0
  for _, pair in ipairs(split(text, ",")) do
    local key, value = pair:match("^(%a+)=(%d+)$")
    local rank = value and int(value, 1, 450)
    if key and rank and Data.PROFESSIONS[key] then
      profs[key] = rank
      count = count + 1
      if count >= 12 then break end
    end
  end
  return profs
end

local function parseCraft(fields, maxQty)
  local product, qty, profit = int(fields[5], 1, 2 ^ 31), int(fields[6], 1, maxQty or MAX_QTY), int(fields[7], 1, 1e9)
  if not (product and qty and profit) then return nil end
  local reagents = {}
  for _, pair in ipairs(split(fields[8] or "", ";")) do
    local id, count = pair:match("^(%d+):(%d+)$")
    id, count = id and int(id, 1, 2 ^ 31), count and int(count, 1, 1000)
    if not (id and count) then return nil end
    reagents[#reagents + 1] = {id, count}
  end
  if #reagents == 0 or #reagents > 8 then return nil end
  return {product = product, qty = qty, profit = profit, reagents = reagents}
end

-- Solo se envían recetas que cualquier versión acepta (una parte rechazada deja la serie sin completar).
local function sendable(craft)
  local ok, msg = pcall(Guild.EncodeCraft, 1, 1, 1, craft)
  return ok and #msg <= 250 and parseCraft(split(msg, "|"), MAX_QTY_V020) ~= nil
end

local function craftsText(list)
  local parts = {}
  for i, craft in ipairs(type(list) == "table" and list or {}) do
    local ok, msg = pcall(Guild.EncodeCraft, 0, i, 0, craft)
    parts[i] = ok and msg or "?"
  end
  return table.concat(parts, "\n")
end

-- Procesa un mensaje ya validado de canal. Devuelve true si cambió algo de la hermandad (y si es alguien nuevo).
function Guild.Handle(text, sender, channel)
  if not state.db or type(text) ~= "string" or #text > 255 then return false end
  local name = shortName(sender)
  if not name or name == myName() then return false end
  local fields = split(text, "|")
  local kind = fields[1]
  if kind == REALM_KIND then
    -- El reino de un compañero (0.6.1): solo por el canal de la hermandad. Nunca cambia lo de profesiones.
    if channel == "GUILD" and fields[2] then heardRealm(fields[2]) end
    return false
  elseif kind == "R" .. PROTOCOL then
    if channel == "GUILD" then Guild.Reply(sender) end
    peerSeen(sender, kind, channel)
    return false
  elseif kind == "H" .. PROTOCOL then
    local level = int(fields[2], 0, 100)
    local craftCount = int(fields[4], 0, MAX_CRAFTS)
    local seq = int(fields[5], 0, 999)
    if not (level and craftCount and seq) or not guildKey() then return false end
    peerSeen(sender, kind, channel)
    local friend, key = member(name, true, true)
    if not friend then return false end
    local old, profs = friend.addon, parseProfs(fields[3])
    local fresh = type(old) == "table" and (old.seen or 0) >= now() - STALE_DAYS * 86400
    local changed = not fresh or old.level ~= level or not sameProfs(old.profs, profs)
    friend.addon = {profs = profs, level = level, seen = now(), crafts = fresh and type(old.crafts) == "table" and old.crafts or {}}
    if craftCount == 0 then
      if #friend.addon.crafts > 0 then changed = true end
      friend.addon.crafts = {}
      state.pending[key] = nil
    else
      state.pending[key] = {seq = seq, total = craftCount, parts = {}}
    end
    return changed, old == nil
  elseif kind == "C" .. PROTOCOL then
    local seq, index, total = int(fields[2], 0, 999), int(fields[3], 1, MAX_CRAFTS), int(fields[4], 1, MAX_CRAFTS)
    if not (seq and index and total) or index > total or not guildKey() then return false end
    local friend, key = member(name, false)
    local pending = key and state.pending[key]
    if not (friend and friend.addon and pending and pending.seq == seq and pending.total == total) then return false end
    -- Una receta que no entendemos ocupa su hueco y se descarta: no impide guardar las demás.
    pending.parts[index] = parseCraft(fields) or false
    for i = 1, total do if pending.parts[i] == nil then return false end end
    local crafts = {}
    for i = 1, total do if pending.parts[i] then crafts[#crafts + 1] = pending.parts[i] end end
    local changed = craftsText(friend.addon.crafts) ~= craftsText(crafts)
    friend.addon.crafts = crafts
    friend.addon.seen = now()
    state.pending[key] = nil
    return changed
  end
  return false
end

---------------------------------------------------------------------------
-- API del addon
---------------------------------------------------------------------------
function Guild.Init(db, getSelf, cdb)
  state.db, state.getSelf = db, getSelf
  state.cdb = type(cdb) == "table" and cdb or nil
  db.guilds = type(db.guilds) == "table" and db.guilds or {}
  -- La hermandad que este personaje usa con el reino de reserva (markFallback): un nombre, o nada.
  cdb = charDB()
  if cdb and cdb.fallbackGuild ~= nil and (type(cdb.fallbackGuild) ~= "string" or cdb.fallbackGuild == "") then
    cdb.fallbackGuild = nil
  end
  -- Formato de la versión 0.1 (sin separar por hermandad): se migra al conocer la hermandad (ver migrateLegacy).
  if type(db.guild) == "table" then state.legacy = db.guild else db.guild = nil end
  if type(C_ChatInfo) == "table" and type(C_ChatInfo.RegisterAddonMessagePrefix) == "function" then
    pcall(C_ChatInfo.RegisterAddonMessagePrefix, Guild.PREFIX)
  end
  Guild.UpdateKey()
  Guild.Prune()
end

-- Recetas que se comparten: como mucho 8 y solo las que cualquier versión entiende.
local function shareable(me)
  local crafts = {}
  for _, craft in ipairs(type(me.crafts) == "table" and me.crafts or {}) do
    if #crafts < MAX_CRAFTS and sendable(craft) then crafts[#crafts + 1] = craft end
  end
  return crafts
end

local function buildAnnounce(channel, target, me, crafts)
  me = me or (state.getSelf and state.getSelf())
  if not me then return end
  crafts = crafts or shareable(me)
  state.seq = (state.seq + 1) % 1000
  local series = {}
  enqueue(Guild.EncodeHello(me.level, me.profs, #crafts, state.seq), channel, target, "announce", series)
  for i, craft in ipairs(crafts) do
    enqueue(Guild.EncodeCraft(state.seq, i, #crafts, craft), channel, target, "announce", series)
  end
end

local function signature(me, crafts)
  local parts = {tostring(state.key), Guild.EncodeHello(me.level, me.profs, #crafts, 0)}
  for i, craft in ipairs(crafts) do parts[#parts + 1] = Guild.EncodeCraft(0, i, #crafts, craft) end
  return table.concat(parts, "\n")
end

-- Anuncia tus datos a la hermandad. Como mucho una vez por minuto (si se pide antes, se agrupa) y, si nada ha
-- cambiado, no se repite en media hora salvo con force (/oro sync o un anuncio que no llegó a salir).
function Guild.Announce(force)
  if not state.getSelf then return end
  if force then state.forceNext = true end
  local wait = state.lastAnnounce + ANNOUNCE_COOLDOWN - clock()
  if wait > 0 then
    if not state.announceScheduled then
      state.announceScheduled = true
      after(wait, function() state.announceScheduled = false; Guild.Announce() end)
    end
    return
  end
  local me = state.getSelf()
  if not me then return end
  local crafts = shareable(me)
  local sig = signature(me, crafts)
  if not state.forceNext and sig == state.lastSig and clock() - state.lastAnnounce < RESEND_UNCHANGED then return end
  state.forceNext, state.lastSig, state.lastAnnounce = false, sig, clock()
  -- Quita anuncios pendientes a la hermandad (quedarían viejos); conserva peticiones y respuestas.
  local keep = {}
  for _, entry in ipairs(state.queue) do
    if not (entry.kind == "announce" and entry.channel == "GUILD") then keep[#keep + 1] = entry end
  end
  state.queue = keep
  buildAnnounce("GUILD", nil, me, crafts)
end

-- Pide a la hermandad que te envíe sus datos (te responden por susurro).
function Guild.Request()
  if not (type(IsInGuild) == "function" and IsInGuild()) then return end
  state.requestedAt = clock()
  enqueue("R" .. PROTOCOL, "GUILD", nil, "request")
end

-- Responde a una petición solo a quien la hizo, con un mínimo de tiempo entre respuestas.
function Guild.Reply(sender)
  if type(sender) ~= "string" then return end
  local last = state.repliedTo[sender]
  if last and clock() - last < REPLY_COOLDOWN then return end
  state.repliedTo[sender] = clock()
  after(1 + (#sender % 5), function()
    -- La cola se mira al responder, no al recibir la petición: así una oleada de peticiones no se acumula.
    local whispers = 0
    for _, entry in ipairs(state.queue) do
      if entry.kind == "announce" and not (entry.series and entry.series.started)
         and (entry.channel == "GUILD" or entry.target == sender) then
        return -- ya hay en cola un anuncio que también le llega
      end
      if entry.channel == "WHISPER" then whispers = whispers + 1 end
    end
    -- Muchas peticiones a la vez: un anuncio a la hermandad sirve a todos y siempre se acepta.
    if whispers >= MAX_WHISPER_QUEUE then Guild.Announce(true) else buildAnnounce("WHISPER", sender) end
  end)
end

-- Susurros: solo de miembros de tu hermandad (a quienes pedimos los datos).
local function isGuildmate(sender)
  if not (type(IsInGuild) == "function" and IsInGuild()) or not guildKey() then return false end
  local short = shortName(sender)
  if type(C_GuildInfo) == "table" and type(C_GuildInfo.MemberExistsByName) == "function" then
    for _, name in ipairs({short, sender}) do
      local ok, exists = pcall(C_GuildInfo.MemberExistsByName, name)
      if ok and exists == true then return true end
    end
  end
  -- El roster puede no haber cargado aún: vale si ya lo vimos en el roster o anunciándose a la hermandad.
  local friend = member(short, false)
  return friend ~= nil and (friend.roster ~= nil or friend.addon ~= nil)
end
Guild.IsGuildmate = isGuildmate

-- Respuesta a una petición nuestra reciente, o las recetas que faltan de una serie ya empezada.
local function expecting(text, sender)
  if clock() - state.requestedAt < REQUEST_WINDOW then return true end
  if text:sub(1, 2) ~= "C" .. PROTOCOL then return false end
  local _, key = member(shortName(sender), false)
  return key ~= nil and state.pending[key] ~= nil
end

-- Devuelve lo mismo que Guild.Handle: true si cambió algo de la hermandad (Core repinta y quizá suena). Los precios
-- (P3/Q3) van a Relay.lua y siempre devuelven false: nunca repintan ni suenan.
function Guild.OnAddonMessage(prefix, text, channel, sender)
  if secret(prefix) or secret(text) or secret(channel) or secret(sender) then return false end
  if prefix ~= Guild.PREFIX or type(text) ~= "string" then return false end
  if RELAY_KINDS[text:match("^([^|]*)")] then
    if state.relayHandler and (channel == "GUILD" or channel == "WHISPER") and type(sender) == "string" then
      local ok, err = pcall(state.relayHandler, text, sender, channel)
      if not ok then Guild.relayError = tostring(err) end
    end
    return false
  end
  if channel == "GUILD" then return Guild.Handle(text, sender, channel) end
  if channel == "WHISPER" and expecting(text, sender) and isGuildmate(sender) then
    return Guild.Handle(text, sender, channel)
  end
  return false
end

-- Lee un miembro del roster; error(SECRET) si algún dato llega en secreto.
local SECRET = {}
local function readMember(clubId, memberId)
  if secret(memberId) then error(SECRET) end
  local info = C_Club.GetMemberInfo(clubId, memberId)
  if type(info) ~= "table" then error("sin datos") end
  if secretTable(info) then error(SECRET) end
  if info.isSelf then return nil end
  local name, level = info.name, info.level
  if secret(name) or secret(level) then error(SECRET) end
  if type(name) ~= "string" or name == "" then error("sin nombre") end
  local profs = {}
  for i = 1, 2 do
    local id, rank, profName = info["profession" .. i .. "ID"], info["profession" .. i .. "Rank"], info["profession" .. i .. "Name"]
    if secret(id) or secret(rank) or secret(profName) then error(SECRET) end
    local key = Data.ProfessionKeyByID(id) or Data.ProfessionKey(profName)
    if key and type(rank) == "number" and rank > 0 then profs[key] = math.min(math.floor(rank), 450) end
  end
  if not next(profs) then return nil end
  return {name = shortName(name), profs = profs, level = type(level) == "number" and level or nil}
end

-- Lee el roster entero sin tocar nada guardado: filas y si la lectura fue completa, o nil si no se puede leer.
local function readRoster()
  local clubId = C_Club.GetGuildClubId()
  if type(clubId) == "nil" or secret(clubId) then return nil end
  local ids = C_Club.GetClubMembers(clubId)
  if type(ids) ~= "table" or secretTable(ids) then return nil end
  local rows, total, read = {}, 0, 0
  for _, memberId in ipairs(ids) do
    total = total + 1
    local ok, row = pcall(readMember, clubId, memberId)
    if ok then
      read = read + 1
      if row then rows[#rows + 1] = row end
    elseif row == SECRET then
      return nil
    end
  end
  return rows, total > 0 and read == total
end

-- Importa las profesiones del roster de la hermandad (quien no tenga el addon también aparece).
-- Devuelve cuántos miembros con profesiones se leyeron y si cambió algo de lo guardado.
function Guild.ImportRoster()
  if not state.db or not (type(IsInGuild) == "function" and IsInGuild()) then return 0, false end
  if not (type(C_Club) == "table" and type(C_Club.GetGuildClubId) == "function" and type(C_Club.GetClubMembers) == "function"
          and type(C_Club.GetMemberInfo) == "function") then return 0, false end
  if type(C_TradeSkillUI) == "table" and type(C_TradeSkillUI.IsGuildTradeSkillsEnabled) == "function" then
    local ok, enabled = pcall(C_TradeSkillUI.IsGuildTradeSkillsEnabled)
    if ok and enabled == false then return 0, false end
  end
  -- En mazmorras, bandas y encuentros el roster llega en secreto: no se lee ni se borra nada.
  if chatLocked() then return 0, false end
  local key = guildKey()
  if not key then return 0, false end
  local ok, rows, complete = pcall(readRoster)
  if not ok or not rows then return 0, false end
  local members = store()
  if not members then return 0, false end
  local changed = state.importedKey ~= key
  state.importedKey = key
  local seenNow, imported = {}, 0
  for _, row in ipairs(rows) do
    local friend, name = member(row.name, true, true)
    local old = friend.roster
    if type(old) ~= "table" or old.level ~= row.level or not sameProfs(old.profs, row.profs) then changed = true end
    friend.roster = {profs = row.profs, level = row.level, seen = now()}
    seenNow[name] = true
    imported = imported + 1
  end
  -- Solo con una lectura completa: quien ya no sale en el roster con profesiones pierde esos datos
  -- (no los del addon ni los manuales).
  if complete then
    for name, friend in pairs(members) do
      if friend.roster and not seenNow[name] then friend.roster = nil; changed = true end
      if not friend.roster and not friend.addon and not friend.manual then members[name] = nil end
    end
  end
  return imported, changed
end

function Guild.Prune()
  local db = state.db
  if not db then return end
  local limit = now() - STALE_DAYS * 86400
  for bucket, data in pairs(db.guilds) do
    local members = type(data) == "table" and type(data.members) == "table" and data.members or {}
    for name, friend in pairs(members) do
      -- Sin hermandad solo valen los amigos a mano (la 0.2.0 guardaba aquí datos llegados antes de saber la hermandad).
      if bucket == NOGUILD then friend.addon, friend.roster = nil, nil end
      if friend.addon and (friend.addon.seen or 0) < limit then friend.addon = nil end
      if not friend.addon and not friend.manual and not friend.roster then members[name] = nil end
    end
  end
end

-- Añade o cambia a mano una profesión de alguien. Devuelve el nombre normalizado o nil.
function Guild.SetManual(name, profKey, rank)
  name, rank = Guild.NormalizeName(name), tonumber(rank)
  if not name or not Data.PROFESSIONS[profKey] or not rank or rank ~= rank then return nil end
  local friend, key = member(name, true)
  if not friend then return nil end -- la hermandad aún no ha cargado
  friend.manual = friend.manual or {profs = {}}
  friend.manual.profs[profKey] = math.max(1, math.min(450, math.floor(rank)))
  return key
end

-- Quita a alguien. Devuelve el nombre si existía. Primero se busca tal cual (así se puede quitar una clave antigua
-- como «Ana-Forever») y si no, normalizado.
function Guild.Remove(name)
  local members = store()
  if not members or type(name) ~= "string" then return nil end
  local raw = name:gsub("^%s+", ""):gsub("%s+$", "")
  local key = raw ~= "" and findName(members, raw)
  if not key then
    local clean = Guild.NormalizeName(name)
    key = clean and findName(members, clean)
  end
  if not key then return nil end
  members[key] = nil
  return key
end

-- Vista combinada para el motor: por profesión manda lo que envía el addon, luego lo manual, luego el roster.
function Guild.Members()
  local out = {}
  local limit = now() - STALE_DAYS * 86400
  for name, friend in pairs(store() or {}) do
    local profs, level = {}, nil
    if friend.roster then
      for k, v in pairs(friend.roster.profs or {}) do profs[k] = v end
      level = friend.roster.level
    end
    if friend.manual then for k, v in pairs(friend.manual.profs or {}) do profs[k] = v end end
    local fresh = friend.addon and (friend.addon.seen or 0) >= limit
    if fresh then
      for k, v in pairs(friend.addon.profs or {}) do profs[k] = v end
      level = friend.addon.level or level
    end
    if next(profs) then
      out[name] = {profs = profs, level = level, crafts = fresh and friend.addon.crafts or nil,
                   addon = fresh and true or false, manual = friend.manual ~= nil, roster = friend.roster ~= nil}
    end
  end
  return out
end

function Guild.Count()
  local withAddon, manual, roster = 0, 0, 0
  for _, friend in pairs(Guild.Members()) do
    if friend.addon then withAddon = withAddon + 1
    elseif friend.manual then manual = manual + 1
    elseif friend.roster then roster = roster + 1 end
  end
  return withAddon, manual, roster
end
