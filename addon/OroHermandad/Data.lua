-- Oro de Hermandad: datos estáticos.
-- IDs de objetos de WoW Classic (Forever los mantiene). Rendimientos por nodo según los datos de botín de
-- Classic (vmangos/pfQuest) y zonas por número de nodos. Sirven para ordenar sugerencias, no son exactos.
local _, ns = ...
ns = ns or {}
local Data = {}
ns.Data = Data

Data.VERSION = 2

---------------------------------------------------------------------------
-- Profesiones
---------------------------------------------------------------------------
-- skillLineID -> clave interna. Es la forma fiable: no depende del idioma del cliente.
Data.SKILLLINE = {
  [186] = "mining",        [182] = "herbalism",      [393] = "skinning",
  [164] = "blacksmithing", [202] = "engineering",    [171] = "alchemy",
  [333] = "enchanting",    [165] = "leatherworking", [197] = "tailoring",
  [185] = "cooking",       [129] = "firstaid",       [356] = "fishing",
}

-- Nombres que puede mostrar el cliente (enUS, esES de Classic y moderno, esMX) para reconocerlos por texto.
Data.PROFESSIONS = {
  mining         = {label = "Minería",           primary = true, names = {"Mining", "Minería", "Smelting", "Fundición"}},
  herbalism      = {label = "Herboristería",     primary = true, names = {"Herbalism", "Herboristería", "Botánica"}},
  skinning       = {label = "Desuello",          primary = true, names = {"Skinning", "Desuello"}},
  blacksmithing  = {label = "Herrería",          primary = true, names = {"Blacksmithing", "Herrería"}},
  engineering    = {label = "Ingeniería",        primary = true, names = {"Engineering", "Ingeniería"}},
  alchemy        = {label = "Alquimia",          primary = true, names = {"Alchemy", "Alquimia"}},
  enchanting     = {label = "Encantamiento",     primary = true, names = {"Enchanting", "Encantamiento"}},
  leatherworking = {label = "Peletería",         primary = true, names = {"Leatherworking", "Peletería", "Marroquinería"}},
  tailoring      = {label = "Sastrería",         primary = true, names = {"Tailoring", "Sastrería", "Costura"}},
  cooking        = {label = "Cocina",            names = {"Cooking", "Cocina"}},
  firstaid       = {label = "Primeros auxilios", names = {"First Aid", "Primeros auxilios"}},
  fishing        = {label = "Pesca",             names = {"Fishing", "Pesca"}},
}

-- Rango según el tope de habilidad. level = nivel de personaje que pide el instructor de una profesión principal
-- (reglas de Classic, las mismas en Forever).
Data.TIERS = {
  {max = 75,  name = "Aprendiz"},
  {max = 150, name = "Oficial",  level = 10},
  {max = 225, name = "Experto",  level = 20},
  {max = 300, name = "Artesano", level = 35},
}

-- Las secundarias no siempre se aprenden con un instructor: Experto es un libro que vende un mercader y Artesano,
-- una misión. Por tope del rango: how = "trainer", "book" o "quest"; level = nivel de personaje (nil: no pide);
-- book = el libro.
Data.SECONDARY_RANKS = {
  cooking  = {[150] = {how = "trainer", level = 10}, [225] = {how = "book", book = 16072, level = 20}, [300] = {how = "quest", level = 35}},
  firstaid = {[150] = {how = "trainer"},             [225] = {how = "book", book = 16084},             [300] = {how = "quest", level = 35}},
  fishing  = {[150] = {how = "trainer"},             [225] = {how = "book", book = 16083, level = 20}, [300] = {how = "quest", level = 35}},
}

-- Quita tildes y pasa a minúsculas para comparar nombres.
local ACCENTS = {["á"] = "a", ["é"] = "e", ["í"] = "i", ["ó"] = "o", ["ú"] = "u", ["ü"] = "u", ["ñ"] = "n",
                 ["Á"] = "a", ["É"] = "e", ["Í"] = "i", ["Ó"] = "o", ["Ú"] = "u", ["Ü"] = "u", ["Ñ"] = "n"}
function Data.Normalize(text)
  if type(text) ~= "string" then return "" end
  local out = text
  for accented, plain in pairs(ACCENTS) do out = out:gsub(accented, plain) end
  return (out:lower():gsub("^%s+", ""):gsub("%s+$", ""))
end

local byName = {}
for key, prof in pairs(Data.PROFESSIONS) do
  byName[Data.Normalize(key)] = key
  byName[Data.Normalize(prof.label)] = key
  for _, name in ipairs(prof.names) do byName[Data.Normalize(name)] = key end
end
-- Atajos para el comando /oro amigo
for alias, key in pairs({mineria = "mining", minero = "mining", minera = "mining", herreria = "blacksmithing",
    herrero = "blacksmithing", herrera = "blacksmithing", ingenieria = "engineering", ingeniero = "engineering",
    ingeniera = "engineering", herbo = "herbalism", herborista = "herbalism", encantador = "enchanting",
    encantadora = "enchanting", encantamientos = "enchanting", sastre = "tailoring", peletero = "leatherworking",
    peletera = "leatherworking", alquimista = "alchemy", desollador = "skinning", desolladora = "skinning",
    cocinero = "cooking", cocinera = "cooking", pescador = "fishing", pescadora = "fishing"}) do
  byName[alias] = key
end

function Data.ProfessionKey(name)
  return byName[Data.Normalize(name)]
end

function Data.ProfessionKeyByID(skillLine)
  return type(skillLine) == "number" and Data.SKILLLINE[skillLine] or nil
end

Data.GATHERING = {mining = true, herbalism = true, skinning = true}

---------------------------------------------------------------------------
-- Recolección
---------------------------------------------------------------------------
-- skill = habilidad mínima; items = {itemID, unidades medias por nodo o bicho};
-- level = nivel de personaje típico de esas zonas (para no mandarte lejos en modo tranquilo);
-- rare = aparece poco y no se busca a propósito.
-- El nombre mostrado es el del primer objeto, tal como lo da el cliente en tu idioma.
Data.GATHER = {
  mining = {
    {key = "copper", skill = 1, level = {1, 20}, items = {{2770, 2}, {2835, 0.45}, {774, 0.01}, {818, 0.01}, {1210, 0.01}},
     zones = "Los Baldíos, Durotar, Dun Morogh, Bosque de Elwynn, Claros de Tirisfal, Costa Oscura"},
    {key = "tin", skill = 65, level = {15, 30}, items = {{2771, 2}, {2836, 0.4}, {1210, 0.01}, {1206, 0.01}, {1705, 0.01}, {1529, 0.01}},
     zones = "Vallefresno, Laderas de Trabalomas, Montañas Crestagrana, Los Humedales, Sierra Espolón"},
    {key = "silver", skill = 75, level = {15, 35}, rare = true, items = {{2775, 1.5}, {1206, 0.015}},
     zones = "Vallefresno, Las Mil Agujas, Laderas de Trabalomas, Tierras Altas de Arathi"},
    {key = "iron", skill = 125, level = {25, 40}, items = {{2772, 2}, {2838, 0.4}, {1529, 0.013}, {1705, 0.01}, {3864, 0.007}},
     zones = "Tierras Altas de Arathi, Montañas de Alterac, Vega de Tuercespina, Las Mil Agujas, Desolace"},
    {key = "gold", skill = 155, level = {30, 45}, rare = true, items = {{2776, 1.5}, {1529, 0.01}, {3864, 0.01}},
     zones = "Desolace, Tierras Altas de Arathi, Vega de Tuercespina, Tierras Inhóspitas"},
    {key = "mithril", skill = 175, level = {35, 50}, items = {{3858, 2}, {7912, 0.4}, {3864, 0.008}, {7909, 0.007}, {7910, 0.007}},
     zones = "Tierras del Interior, Desolace, Tanaris, Tierras Inhóspitas, Feralas"},
    {key = "truesilver", skill = 230, level = {40, 55}, rare = true, items = {{7911, 1.5}, {7909, 0.01}, {7910, 0.01}},
     zones = "Silithus, Tierras del Interior, Las Estepas Ardientes, Cráter de Un'Goro"},
    {key = "thorium", skill = 245, note = "vetas pequeñas", level = {45, 60}, items = {{10620, 2}, {12365, 0.4}, {7910, 0.008}, {12361, 0.007}, {12364, 0.007}, {12799, 0.007}, {12800, 0.007}},
     zones = "Cráter de Un'Goro, Silithus, Las Estepas Ardientes, Frondavil, Cuna del Invierno"},
    {key = "richthorium", skill = 275, note = "vetas enriquecidas", level = {50, 60}, items = {{10620, 3}, {12365, 0.4}, {12363, 0.03}, {12361, 0.008}, {12364, 0.008}, {12799, 0.008}, {7910, 0.008}, {12800, 0.007}},
     zones = "Silithus, Cuna del Invierno, Tierras de la Peste del Este, Azshara, Las Estepas Ardientes"},
  },
  herbalism = {
    {key = "peacebloom",  skill = 1,   level = {1, 15},  items = {{2447, 2}},  zones = "zonas iniciales, Los Baldíos"},
    {key = "silverleaf",  skill = 1,   level = {1, 15},  items = {{765, 2}},   zones = "zonas iniciales"},
    {key = "earthroot",   skill = 15,  level = {5, 20},  items = {{2449, 2}},  zones = "Los Baldíos, Claros de Tirisfal, Teldrassil, Dun Morogh"},
    {key = "mageroyal",   skill = 50,  level = {10, 25}, items = {{785, 2}},   zones = "Los Baldíos, Páramos de Poniente, Costa Oscura, Loch Modan"},
    {key = "briarthorn",  skill = 70,  level = {15, 30}, items = {{2450, 2}},  zones = "Los Baldíos, Páramos de Poniente, Los Humedales, Bosque del Ocaso"},
    {key = "stranglekelp", skill = 85, level = {15, 40}, items = {{3820, 2}},  zones = "bajo el agua: Vega de Tuercespina, Los Humedales, Costa Oscura"},
    {key = "bruiseweed",  skill = 100, level = {20, 35}, items = {{2453, 2}},  zones = "Los Baldíos, Sierra Espolón, Vallefresno, Laderas de Trabalomas"},
    {key = "steelbloom",  skill = 115, level = {25, 40}, items = {{3355, 2}},  zones = "Vega de Tuercespina, Sierra Espolón, Tierras Altas de Arathi"},
    {key = "kingsblood",  skill = 125, level = {25, 40}, items = {{3356, 2}},  zones = "Vega de Tuercespina, Laderas de Trabalomas, Los Humedales, Vallefresno"},
    {key = "gravemoss",   skill = 120, level = {25, 40}, rare = true, items = {{3369, 1}}, zones = "cementerios de Desolace y Bosque del Ocaso"},
    {key = "liferoot",    skill = 150, level = {30, 45}, items = {{3357, 2}},  zones = "Vega de Tuercespina, Marjal Revolcafango, Los Humedales"},
    {key = "fadeleaf",    skill = 160, level = {30, 45}, items = {{3818, 2}},  zones = "Marjal Revolcafango, Vega de Tuercespina, Tierras Altas de Arathi"},
    {key = "goldthorn",   skill = 170, level = {35, 50}, items = {{3821, 2}},  zones = "Vega de Tuercespina, Feralas, Tierras Altas de Arathi"},
    {key = "khadgar",     skill = 185, level = {35, 50}, items = {{3358, 2}},  zones = "Vega de Tuercespina, Feralas, Marjal Revolcafango"},
    {key = "wintersbite", skill = 195, level = {35, 45}, items = {{3819, 2}},  zones = "Montañas de Alterac"},
    {key = "firebloom",   skill = 205, level = {40, 55}, items = {{4625, 2}},  zones = "Tanaris, La Garganta de Fuego, Las Tierras Devastadas"},
    {key = "purplelotus", skill = 210, level = {40, 55}, items = {{8831, 2}},  zones = "Tierras del Interior, Feralas, Azshara, Tanaris"},
    {key = "arthastears", skill = 220, level = {45, 60}, items = {{8836, 2}},  zones = "Tierras de la Peste del Oeste y del Este, Frondavil"},
    {key = "sungrass",    skill = 230, level = {45, 60}, items = {{8838, 2}},  zones = "Feralas, Tierras del Interior, Azshara, Cráter de Un'Goro"},
    {key = "blindweed",   skill = 235, level = {40, 55}, items = {{8839, 2}},  zones = "Pantano de las Penas, Cráter de Un'Goro"},
    {key = "ghostmushroom", skill = 245, level = {40, 55}, rare = true, items = {{8845, 1}}, zones = "cuevas de Tierras del Interior y Desolace"},
    {key = "gromsblood",  skill = 250, level = {45, 60}, items = {{8846, 2}},  zones = "Las Tierras Devastadas, Frondavil, Desolace"},
    {key = "sansam",      skill = 260, level = {48, 60}, items = {{13464, 2}}, zones = "Azshara, Cráter de Un'Goro, Tierras de la Peste del Este"},
    {key = "dreamfoil",   skill = 270, level = {50, 60}, items = {{13463, 2}}, zones = "Cráter de Un'Goro, Azshara, Tierras de la Peste del Este, Frondavil"},
    {key = "silversage",  skill = 280, level = {50, 60}, items = {{13465, 2}}, zones = "Cuna del Invierno, Cráter de Un'Goro, Tierras de la Peste del Este"},
    {key = "plaguebloom", skill = 285, level = {52, 60}, items = {{13466, 2}}, zones = "Tierras de la Peste del Este y del Oeste, Frondavil"},
    {key = "icecap",      skill = 290, level = {53, 60}, items = {{13467, 2}}, zones = "Cuna del Invierno"},
    {key = "blacklotus",  skill = 300, level = {55, 60}, rare = true, items = {{13468, 1}}, zones = "Las Estepas Ardientes, Tierras de la Peste del Este, Silithus"},
  },
  skinning = {
    {key = "light",  skill = 1,   note = "bichos de nivel 5–20",  level = {5, 20},  items = {{2318, 1.5}, {2934, 1}, {783, 0.1}},
     zones = "Los Baldíos, Páramos de Poniente, Costa Oscura, Loch Modan"},
    {key = "medium", skill = 100, note = "bichos de nivel 20–30", level = {20, 30}, items = {{2319, 1.5}, {4232, 0.1}},
     zones = "Los Humedales, Vallefresno, Sierra Espolón, Laderas de Trabalomas"},
    {key = "heavy",  skill = 150, note = "bichos de nivel 30–40", level = {30, 40}, items = {{4234, 1.5}, {4235, 0.1}},
     zones = "Tierras Altas de Arathi, Desolace, Vega de Tuercespina"},
    {key = "thick",  skill = 200, note = "bichos de nivel 40–50", level = {40, 50}, items = {{4304, 1.5}, {8169, 0.1}},
     zones = "Feralas, Tanaris, Tierras del Interior"},
    {key = "rugged", skill = 250, note = "bichos de nivel 50–60", level = {50, 60}, items = {{8170, 1.5}, {8171, 0.1}},
     zones = "Cráter de Un'Goro, Cuna del Invierno, Silithus, Tierras de la Peste del Este"},
  },
}

-- Tela según el nivel del personaje (cualquiera puede farmearla matando humanoides).
Data.CLOTH = {
  {item = 2589,  minLevel = 5,  maxLevel = 20, mobs = "humanoides de nivel 5–20"},
  {item = 2592,  minLevel = 15, maxLevel = 30, mobs = "humanoides de nivel 15–30"},
  {item = 4306,  minLevel = 25, maxLevel = 40, mobs = "humanoides de nivel 25–40"},
  {item = 4338,  minLevel = 35, maxLevel = 50, mobs = "humanoides de nivel 35–50"},
  {item = 14047, minLevel = 48, maxLevel = 60, mobs = "humanoides de nivel 48–60"},
}

---------------------------------------------------------------------------
-- Fundición (si aún no has abierto la ventana de Minería y no tenemos tus recetas)
---------------------------------------------------------------------------
Data.SMELT = {
  {product = 2840,  qty = 1, skill = 1,   reagents = {{2770, 1}}},
  {product = 3576,  qty = 1, skill = 65,  reagents = {{2771, 1}}},
  {product = 2841,  qty = 2, skill = 65,  reagents = {{2840, 1}, {3576, 1}}},
  {product = 2842,  qty = 1, skill = 75,  reagents = {{2775, 1}}},
  {product = 3575,  qty = 1, skill = 125, reagents = {{2772, 1}}},
  {product = 3577,  qty = 1, skill = 155, reagents = {{2776, 1}}},
  {product = 3859,  qty = 1, skill = 165, reagents = {{3575, 1}, {3857, 1}}},
  {product = 3860,  qty = 1, skill = 175, reagents = {{3858, 1}}},
  {product = 6037,  qty = 1, skill = 230, reagents = {{7911, 1}}},
  {product = 12359, qty = 1, skill = 250, reagents = {{10620, 1}}},
}

-- Barra -> mineral del que sale (para saber quién de la hermandad puede conseguirla).
Data.BAR_FROM_ORE = {}
for _, smelt in ipairs(Data.SMELT) do
  if #smelt.reagents == 1 then Data.BAR_FROM_ORE[smelt.product] = smelt.reagents[1][1] end
end

-- Precio de compra a mercaderes de materiales con existencias ilimitadas (cobre por unidad).
-- Se usa si este personaje no ha comprado aún a un mercader que lo venda; lo que aprendió Auctionator (de toda la
-- cuenta) solo cuenta si no es más barato que esto.
Data.VENDOR_BUY = {
  [3857] = 500,   -- Carbón
  [2880] = 100,   -- Fundente débil
  [3466] = 2000,  -- Fundente fuerte
  [18567] = 30000, -- Fundente elemental
  [2324] = 25,    -- Tinte blanqueador
  [2604] = 50,    -- Tinte rojo
  [2320] = 10,    -- Hilo basto
  [2321] = 100,   -- Hilo fino
  [4291] = 500,   -- Hilo de seda
  [8343] = 2000,  -- Hilo pesado de seda
  [14341] = 5000, -- Hilo rúnico
  [3371] = 4,     -- Vial vacío
  [3372] = 40,    -- Vial con plomo
  [8925] = 500,   -- Vial de cristal
  [18256] = 30000, -- Vial imbuido
  [4289] = 50,    -- Sal
  [2678] = 10,    -- Especias suaves
}

---------------------------------------------------------------------------
-- Qué usa cada profesión (para cruzar tus bolsas con tu hermandad)
---------------------------------------------------------------------------
local BARS    = {2840, 3576, 2841, 2842, 3575, 3577, 3859, 3860, 6037, 12359}
local ORES    = {2770, 2771, 2775, 2772, 2776, 3858, 7911, 10620}
local STONES  = {2835, 2836, 2838, 7912, 12365}
local GEMS    = {774, 818, 1210, 1206, 1705, 1529, 3864, 7909, 7910, 12361, 12363, 12364, 12799, 12800}
local LEATHER = {2934, 2318, 783, 2319, 4232, 4234, 4235, 4304, 8169, 8170, 8171}
local CLOTH   = {2589, 2592, 4306, 4338, 14047, 14256}
local HERBS = {}
for _, node in ipairs(Data.GATHER.herbalism) do HERBS[#HERBS + 1] = node.items[1][1] end

local function set(...)
  local out = {}
  for _, list in ipairs({...}) do for _, id in ipairs(list) do out[id] = true end end
  return out
end

Data.ORES = set(ORES)
Data.DEMAND = {
  mining         = set(ORES),             -- un minero puede fundir el mineral de otros
  blacksmithing  = set(BARS, STONES, GEMS),
  engineering    = set(BARS, STONES, GEMS, CLOTH),
  alchemy        = set(HERBS),
  leatherworking = set(LEATHER),
  tailoring      = set(CLOTH),
}

-- Herramientas de profesión y objetos que nunca hay que sugerir vender.
Data.KEEP = set({2901, 7005, 5956, 6219, 10498, 6256, 6365, 6367, 12225, 19022, 9149, 6218, 6339, 11130, 11145, 16207,
                 6948, 5060, 20815})

-- Clases de objeto (Enum.ItemClass): consumibles, proyectiles y carcajes no se sugieren para la subasta
-- salvo que los fabriques tú.
Data.ITEM_CLASS = {Consumable = 0, Container = 1, Weapon = 2, Armor = 4, Reagent = 5, Projectile = 6, Tradegoods = 7,
                   Recipe = 9, Quiver = 11, Questitem = 12, Key = 13, Miscellaneous = 15}
Data.SKIP_CLASS = {[0] = true, [6] = true, [11] = true, [12] = true, [13] = true}

-- Cesta para medir si la base de datos de la subasta está al día.
Data.BASKET = {2770, 2771, 2772, 3858, 10620, 2589, 2592, 4306, 4338, 14047, 2318, 2319, 4234, 4304, 8170,
               2447, 785, 2453, 3356, 3818, 8831, 8838, 13464, 2835, 2836, 2838, 7912, 12365}

---------------------------------------------------------------------------
-- Lista vigilada del historial de precios (History.lua): 161 materiales, consumibles y pescado
---------------------------------------------------------------------------
-- Las claves son las categorías de OroHermandadHist (el contrato con el subidor de la hermandad); el orden es el
-- de Data.CATEGORY_ORDER. Incluye toda la cesta de arriba, todo lo que da la recolección (Data.GATHER) y lo que hace
-- falta para valorar la fundición (Data.SMELT), salvo lo que vende un mercader. Son IDs de Classic que Forever debería
-- mantener: el addon solo vigila los que el cliente reconoce (C_Item.GetItemInfoInstant), y /oro sondeo lista los que no.
-- Sin confirmar todavía en Forever (marcados con «?»): 15417, 13931, 18254.
-- Desde la 0.5.0 también la pesca: el pescado crudo y lo que se cocina con él (en «comida»), los aceites que se
-- destilan (en «otro») y los elixires que usan esos aceites, para que el panel compare venderlo, cocinarlo o destilarlo.
Data.WATCH = {
  metal     = {2770, 2771, 2775, 2772, 2776, 3858, 7911, 10620,              -- minerales: cobre, estaño, plata, hierro, oro, mitril, veraplata, torio
               2840, 3576, 2841, 2842, 3575, 3577,                           -- lingotes: cobre, estaño, bronce, plata, hierro, oro,
               3859, 3860, 6037, 12359, 12360},                              -- acero, mitril, veraplata, torio, arcanita
  piedra    = {2835, 2836, 2838, 7912, 12365},                             -- basta, burda, pesada, sólida, densa
  gema      = {774, 818, 1210, 1206, 1705, 1529, 3864, 7909,                 -- malaquita, ojo de tigre, gema de las Sombras, ágata musgosa, piedra lunar inferior, jade, citrino, aguamarina
               7910, 12361, 12363, 12364, 12799, 12800},                     -- rubí estrella, zafiro azul, cristal arcano, esmeralda enorme, ópalo grande, diamante de Azeroth
  hierba    = {2447, 765, 2449, 785, 2450, 3820, 2453, 3355, 3356, 3369,     -- flor de paz, hojaplata, raíz terrenal, marregal, brezospina, alga estranguladora, hierba cardenal, acérita, sangrerregia, musgo de tumba
               3357, 3818, 3821, 3358, 3819, 4625, 8831, 8836, 8838, 8839,   -- vidarraíz, pálida, espina de oro, mostacho de Khadgar, ivernalia, flor de fuego, loto morado, lágrimas de Arthas, solea, ciegamala
               8845, 8846,                                                   -- champiñón fantasma, gromsanguina
               13463, 13464, 13465, 13466, 13467, 13468},                    -- hojasueño, sansam, salviargenta, flor de peste, setelo, loto negro
  piel      = {2934, 2318, 783, 2319, 4232, 4234,                            -- restos de cuero; cuero ligero, pellejo ligero, cuero medio, pellejo fino, cuero pesado,
               4235, 4304, 8169, 8170, 8171, 15417},                         -- pellejo pesado, cuero grueso, pellejo grueso, cuero basto, pellejo basto; demosaurio (?)
  tela      = {2589, 2592, 4306, 4338, 14047, 14256, 14342},               -- lino, lana, seda, paño mágico, rúnico, tela de inferi, tela lunar
  pocion    = {3928, 13446, 13444, 13442, 5634},                           -- sanación superior y mayor, maná mayor, ira poderosa, acción libre
  elixir    = {13452, 9187, 9206, 13454,                                   -- mangosta, agilidad superior, gigantes, arcano superior
               13445, 21546, 6373},                                          -- defensa superior, potencia de fuego superior, potencia de fuego
  frasco    = {13510, 13511, 13512, 13513},                                -- titanes, sabiduría destilada, poder supremo, resistencia cromática
  comida    = {13928, 13931, 18254,                                        -- calamar a la parrilla, sopa de aleta nocturna (?), tubérculo Runn Tum (?)
               6291, 6303, 6289, 6317, 6361, 6308, 21071, 6522,              -- pescado crudo: pececito luminoso, caballa, pargo boquilargo, frenesí del lago, atún arco iris, siluro, sabiola, pez descarriado
               6358, 6359, 6362, 8365, 21153, 4603, 13754, 13758,            -- bocanegra graso, pargo de fuego, bacalao, trucha cabeza de mitril, sabiola superior, serviola, vigorpez lustroso, branquirrojo
               13756, 13755, 13759, 13760, 13889, 13893, 13888,              -- lubina (verano), calamar de invierno, pargo nocturno, salmón escama de sol y escama blanca, vigorpez grande, langosta
               13422, 13757,                                                 -- anguila Escama Tormentosa, anguila relámpago
               4592, 5095, 4593, 21072, 6657, 4594, 8364, 21217,             -- cocinado: pargo boquilargo, atún arco iris, siluro, sabiola ahumada, delicia descarriada, bacalao, trucha, delicia de sabiola
               6887, 13927, 13930, 13929, 13932, 13933, 13934, 13935},       -- serviola, vigorpez lustroso, filete de branquirrojo, lubina ahumada, salmón escalfado, guiso de langosta, filete de vigorpez, salmón al horno
  venda     = {14529, 14530},                                              -- de paño rúnico y de paño rúnico gruesa
  encantar  = {11137, 11176, 16204, 16203, 14344, 20725},                  -- polvo de visión, sueño, ilusión; esencia eterna mayor; fragmento brillante grande; cristal de nexo
  elemental = {7076, 7078, 7080, 12808},                                   -- esencias de tierra, fuego, agua y no-muerte
  otro      = {12811,                                                      -- orbe de rectitud
               6370, 6371, 13423},                                           -- aceites: de bocanegra, de fuego, de Escama Tormentosa
}
Data.CATEGORY_ORDER = {"metal", "piedra", "gema", "hierba", "piel", "tela", "pocion", "elixir", "frasco", "comida",
                       "venda", "encantar", "elemental", "otro"}
-- Lo que entró en la 0.5.0 (la pesca). En la 0.5.0 no se compartía con la hermandad; desde la 0.5.1 sí, para que el
-- pescado que escanea cualquiera llegue al panel. Un escaneo entero va en unas 12 partes en vez de 9 (el tope son 16), y
-- la 0.4.0 y la 0.5.0 lo entienden igual: se quedan con lo que conocen y se saltan el resto (Relay.Parse).
Data.FISHING_IDS = {13445, 21546, 6373,
                   6291, 6303, 6289, 6317, 6361, 6308, 21071, 6522, 6358, 6359, 6362, 8365, 21153, 4603, 13754, 13758,
                   13756, 13755, 13759, 13760, 13889, 13893, 13888, 13422, 13757,
                   4592, 5095, 4593, 21072, 6657, 4594, 8364, 21217, 6887, 13927, 13930, 13929, 13932, 13933, 13934, 13935,
                   6370, 6371, 13423}
-- Lo que tu addon vigila y tu subidor envía, pero no se comparte con la hermandad por el addon (Relay.lua): nada desde
-- la 0.5.1 (en la 0.5.0 era Data.FISHING_IDS).
Data.LOCAL_ONLY = {}
Data.CATEGORY_LABELS = {
  metal = "Metal", piedra = "Piedra", gema = "Gema", hierba = "Hierba", piel = "Piel", tela = "Tela",
  pocion = "Poción", elixir = "Elixir", frasco = "Frasco", comida = "Comida", venda = "Venda",
  encantar = "Encantamiento", elemental = "Elemental", otro = "Otro",
}
Data.WATCH_EXTRA_MAX = 40 -- objetos que cada jugador puede añadir con /oro vigilar

---------------------------------------------------------------------------
-- Casa de subastas (Scanner.lua): la de tu facción o la neutral de los goblins
---------------------------------------------------------------------------
-- Zonas con subasta neutral (goblin): Tanaris (Gadgetzan), Vega de Tuercespina (las dos mitades, Bahía del Botín) y
-- Cuna del Invierno (Vista Eterna), con los uiMapID de Classic y los modernos. Ninguna tiene subastador de facción, así
-- que un ID de más no hace daño; la comprobación 6 del juego lo confirma (/oro sondeo enseña el mapa y la zona).
Data.NEUTRAL_AH_ZONES = {1446, 1434, 1452, 71, 50, 210, 83}
-- Telas y menas de la lista fija con precio de mercader: su depósito en la subasta de tu facción es la referencia para
-- reconocer la neutral (allí es mucho mayor).
Data.HOUSE_PROBE_IDS = {2589, 2592, 2770, 2771, 2772}

---------------------------------------------------------------------------
-- Reino (Data.Realm): para el mercado «Reino-Facción», el almacén de la hermandad y los precios compartidos
---------------------------------------------------------------------------
-- WoW Forever no tiene reinos y, tras un cambio del cliente (noviembre de 2026), el juego da el reino vacío
-- (GetRealmName, GetNormalizedRealmName y GetPlayerInfoByGUID). Antes lo daba, y con él están guardados tus precios, los
-- de tus compañeros y los del panel. Lo que importa es que todos los de la hermandad usen el mismo y que siga siendo el de
-- antes. Data.Realm() devuelve el reino (sin espacios ni guiones, como GetNormalizedRealmName) y de dónde sale:
--   "juego"    lo da el juego ahora (se recuerda para este personaje y, por facción, para la cuenta);
--   "guardado" el que el juego dio antes a este personaje;
--   "manual"   el que pusiste a este personaje con /oro reino;
--   "cuenta"   el que el juego dio antes a otro personaje de tu cuenta de la misma facción;
--   "datos"    el de tus precios guardados (OroHermandadHist; con varios, uno que dio el juego antes que los demás y,
--              entre iguales, el del mercado escrito más recientemente; anotado la primera vez que carga esta versión
--              en OroHermandadDB.dataRealms, así que uno puesto con /oro reino nunca pasa a serlo) o, si no hay, el que
--              tenía tu hermandad actual en la 0.5.x (OroHermandadDB.guildRealms); se recuerda para este personaje;
--   "fijo"     ninguno de los anteriores: Data.FALLBACK_REALM, sin recordarlo (así gana uno de verdad en cuanto haya).
--              Lo que se guardó con él («Forever-Alliance», «Forever/Hermandad») no cuenta como dato: es el mismo de
--              reserva.
-- 0.6.1, el reino de tu hermandad ("hermandad"): antes del cambio del cliente, el juego daba a personajes del mismo mundo
-- nombres internos distintos («CAMWOWEU4Realm4PvP» a uno, «CAMWOWEU4Realm6PvP» a su compañero) y cada addon resolvía
-- el suyo: la hermandad quedaba partida en dos mercados que no se pasan precios. Una hermandad comparte subasta, así que
-- todos tienen que usar el mismo: cada addon dice a su hermandad el reino que usa (Guild.lua, mensaje M1) y todos se
-- quedan con el menor (comparación de texto) de los que se oyen. Solo cuentan los reinos con la forma de los del juego
-- (Data.RealmCandidate): «Forever» o uno mal escrito con /oro reino nunca arrastran a nadie. Va así:
--   "manual"    manda sobre todo (también sobre el del juego y el de tu hermandad): es lo que elegiste;
--   "hermandad" el que usa tu hermandad. Lo recuerda este personaje (OroHermandadCharDB.realm) cuando lo oye él a su
--               hermandad, y la cuenta, por facción y hermandad, el menor que han oído tus personajes
--               (OroHermandadDB.agreedRealms[facción][hermandad]): tus otros personajes de esa hermandad lo usan en
--               cuanto entran (los de otra hermandad, no). Se dice y manda sobre los demás, salvo uno de ellos que sea de
--               este personaje, cuente y sea menor (ese pasa a ser el de tu hermandad en cuanto se lo dices; por ejemplo,
--               si el juego vuelve a dar el reino y es menor); de los dos que se recuerdan, el menor. Como el reino solo
--               baja, no hay idas y vueltas. Solo si tu cuenta puede tener personajes en dos mundos (splitAccount:
--               conoce reinos distintos, del juego o de tus mercados), con hermandades que se llaman igual, el de la
--               cuenta no se dice ni manda sobre el del personaje ni sobre uno que es de este personaje (ver abajo): el
--               personaje pregunta (o dice el suyo) y manda lo que conteste su hermandad, aunque sea mayor (si es el
--               mismo, pasa a ser de este personaje).
-- Qué es «de este personaje» (lo único que se dice a la hermandad, además del de tu hermandad y del puesto a mano que ya
-- conoces): el que da o dio el juego a este personaje; el que ya usaba con una versión anterior
-- (OroHermandadCharDB.realmOwn: el que le sacó la 0.6.0 de tus datos o, si ya usaba el addon pero no la 0.6.0, el
-- primero que saca esta versión de tus datos, como habría hecho la 0.6.0; se apunta una sola vez y /oro reino borrar no
-- lo quita), pero solo si nada lo contradice: la 0.6.0 daba el mismo a todos los personajes de una facción, aunque
-- fueran de dos mundos (dataOwnOk); y el que tenía su hermandad en la 0.5.x (guildRealms). Lo que esta versión saca de
-- los datos de la cuenta para un personaje nuevo (sin nada guardado de antes) y el de otro personaje («cuenta») pueden
-- ser de otro mundo: se usan, pero no se dicen (el addon pregunta a la hermandad) y el de la hermandad manda sobre ellos
-- aunque sea mayor.
-- Al pasar al de tu hermandad se apunta el que usaba antes (OroHermandadCharDB.realmPrev): Guild.lua se trae lo que su
-- hermandad tenía guardado con él. /oro reino borrar con el de tu hermandad lo olvida (en el personaje y, para esa
-- hermandad, en la cuenta) y la cuenta lo apunta como olvidado para esa hermandad (OroHermandadDB.rejectedRealms
-- [facción][hermandad]): ya no se toma aunque lo diga un compañero (así se deshace uno que no era: falso, de otro
-- mundo), hasta que lo pongas tú con /oro reino <nombre>. Uno de este personaje no se borra: si no es el bueno, se
-- pone a mano el de su hermandad (/oro reino <nombre>), que manda sobre él, y el suyo ya no se dice.
-- Solo guarda nombres de reino (OroHermandadCharDB.realm, realmFrom, realmOwn y realmPrev, OroHermandadDB.realms,
-- dataRealms, agreedRealms y rejectedRealms) y de hermandad (OroHermandadDB.guildRealms, agreedRealms y
-- rejectedRealms), nunca de personajes.
Data.FALLBACK_REALM = "Forever"
Data.REALM_SOURCE_TEXT = {
  hermandad = "el que usa tu hermandad",
  juego = "el reino lo da el juego",
  guardado = "el juego no da el reino: el que dio antes a este personaje",
  manual = "el juego no da el reino: el que pusiste con /oro reino",
  cuenta = "el juego no da el reino: el que dio antes a otro personaje de tu cuenta",
  datos = "el juego no da el reino: el de tus datos guardados",
  fijo = "el juego no da el reino y no hay ninguno guardado: «" .. Data.FALLBACK_REALM
    .. "», hasta que lo diga un compañero de tu hermandad con la 0.6.1",
}
-- De dónde salió el reino recordado del personaje.
local REALM_FROM = {juego = true, datos = true, manual = true, hermandad = true}
local FACTIONS = {Alliance = true, Horde = true}
local FACTION_WORDS = {alliance = true, horde = true} -- «-Alliance» copiado de la línea «Mercado:» (/oro reino)
local REJECTED_MAX = 16 -- reinos olvidados con /oro reino borrar que se recuerdan por hermandad (rejectedRealms)
local realmDB, realmCDB -- OroHermandadDB y OroHermandadCharDB (Data.RealmInit; antes, las globales)
-- Solo en esta sesión: lo que /oro reino borrar (on) y /oro reino <nombre> tienen que apuntar para tu hermandad si se
-- escriben estando en una cuyo nombre aún no ha cargado: {realm, on}, por orden. Ver Data.SetRealm. Sin nombres de
-- personajes.
local pendingReject

local function readable(value)
  if value == nil or type(issecretvalue) ~= "function" then return value end
  local ok, isSecret = pcall(issecretvalue, value)
  if not ok or isSecret then return nil end
  return value
end

-- Reino sin espacios ni guiones, o nil si no vale: de 1 a 64 bytes, sin «|» ni caracteres de control (el panel de la
-- hermandad rechaza el mercado con ellos).
function Data.CleanRealm(value)
  value = readable(value)
  if type(value) ~= "string" then return nil end
  local clean = value:gsub("[%s%-]", "")
  if clean == "" or #clean > 64 or clean:find("[|%c]") then return nil end
  return clean
end
local function isClean(value) return value ~= nil and Data.CleanRealm(value) == value end

-- ¿Tiene la forma de los reinos que daba el juego («CAMWOWEU4Realm4PvP»: «CAMWOW», la región en mayúsculas y su número,
-- «Realm» y su número y, detrás, letras o cifras; 64 bytes como mucho)? Solo esos cuentan para el reino de la
-- hermandad; «Forever» (el de reserva) y lo escrito de otra forma («CAMWOW0», por ejemplo, que iría delante de todos),
-- nunca. Con esa forma ya es un reino limpio (Data.CleanRealm: sin espacios, guiones, «|» ni caracteres de control), y
-- así no hace falta limpiarlo en cada llamada (Data.Realm la usa a menudo).
Data.REALM_CANDIDATE = "^CAMWOW%u+%d+Realm%d+%w*$"
function Data.RealmCandidate(value)
  value = readable(value)
  return type(value) == "string" and #value <= 64 and value:find(Data.REALM_CANDIDATE) ~= nil
end
local candidate = Data.RealmCandidate

local function stores()
  local db = realmDB or OroHermandadDB
  local cdb = realmCDB or OroHermandadCharDB
  return type(db) == "table" and db or nil, type(cdb) == "table" and cdb or nil
end

local function playerFaction()
  if type(UnitFactionGroup) ~= "function" then return nil end
  local ok, faction = pcall(UnitFactionGroup, "player")
  faction = ok and readable(faction) or nil
  return FACTIONS[faction] and faction or nil
end

local function tryRealm(fn, ...)
  if type(fn) ~= "function" then return nil end
  local ok, value = pcall(fn, ...)
  return ok and Data.CleanRealm(value) or nil
end

-- Lo que da el juego ahora, o nil.
local function liveRealm()
  local realm = tryRealm(GetNormalizedRealmName) or tryRealm(GetRealmName)
  if realm or type(UnitGUID) ~= "function" or type(GetPlayerInfoByGUID) ~= "function" then return realm end
  local ok, guid = pcall(UnitGUID, "player")
  guid = ok and readable(guid) or nil
  if type(guid) ~= "string" or guid == "" then return nil end
  -- El 7.º valor es el reino (el 6.º, el nombre del personaje, ni se mira).
  local okInfo, _, _, _, _, _, _, guidRealm = pcall(GetPlayerInfoByGUID, guid)
  return okInfo and Data.CleanRealm(guidRealm) or nil
end

-- Los mercados de tus precios guardados (OroHermandadHist.markets). Antes de cargar el historial (History.Load) se lee
-- OroHermandadHist tal como lo cargó el juego.
local function savedMarkets()
  local History = ns.History
  local hist = History and type(History.Hist) == "function" and History.Hist() or nil
  if type(hist) ~= "table" then hist = OroHermandadHist end
  local markets = type(hist) == "table" and hist.markets
  return type(markets) == "table" and markets or nil
end

local function finite(value) return (type(value) == "number" and value == value) and value or 0 end

local function dataRealmOk(realm) return isClean(realm) and realm ~= Data.FALLBACK_REALM end

-- Los reinos que dio el juego: a tus personajes (OroHermandadDB.realms) y a tus hermandades en la 0.5.x
-- (OroHermandadDB.guildRealms, anotado antes de cualquier /oro reino).
local function gameRealms()
  local db = stores()
  local out = {}
  for _, known in ipairs({db and db.realms or false, db and db.guildRealms or false}) do
    if type(known) == "table" then
      for _, realm in pairs(known) do if dataRealmOk(realm) then out[realm] = true end end
    end
  end
  return out
end

-- Facción -> reino de tus precios guardados: mercados «Reino-Facción» válidos, sin los del reino de reserva; con varios
-- reinos de una facción, uno que dio el juego (gameRealms) antes que los demás y, entre iguales, el del mercado escrito
-- más recientemente (updated). Así no gana uno puesto con /oro reino (mal escrito, por ejemplo) en la versión de
-- pruebas de la 0.6.0, que podía grabar en su mercado (al abrir la subasta) después que en el de siempre.
local function marketRealms()
  local game = gameRealms()
  local out, at, fromGame = {}, {}, {}
  for key, market in pairs(savedMarkets() or {}) do
    local realm, f
    if type(key) == "string" then realm, f = key:match("^(.+)%-(%a+)$") end
    if realm and FACTIONS[f] and dataRealmOk(realm) then
      local t, g = finite(type(market) == "table" and market.updated), game[realm] == true
      if not out[f] or (g and not fromGame[f])
         or (g == fromGame[f] and (t > at[f] or (t == at[f] and realm < out[f]))) then
        out[f], at[f], fromGame[f] = realm, t, g
      end
    end
  end
  return out
end

-- El reino de tus precios guardados para tu facción (de cualquiera si aún no se sabe la tuya: la del mercado escrito
-- más recientemente). Sale de lo anotado al cargar esta versión por primera vez (OroHermandadDB.dataRealms, en
-- Data.RealmInit): lo que se graba después ya va con el reino que usa el addon, y uno puesto con /oro reino (mal
-- escrito, por ejemplo) no puede pasar a ser «de tus datos» ni para /oro reino borrar ni para tus otros personajes.
-- Sin lo anotado (antes de Data.RealmInit), los mercados tal cual.
local function realmFromData(faction)
  local db = stores()
  local known = db and type(db.dataRealms) == "table" and db.dataRealms or marketRealms()
  if faction then return dataRealmOk(known[faction]) and known[faction] or nil end
  local markets = savedMarkets() or {}
  local best, bestAt
  for f in pairs(FACTIONS) do
    local realm = known[f]
    if dataRealmOk(realm) then
      local market = markets[realm .. "-" .. f]
      local at = finite(type(market) == "table" and market.updated)
      if not best or at > bestAt or (at == bestAt and realm < best) then best, bestAt = realm, at end
    end
  end
  return best
end

-- Nombre de tu hermandad, o nil (sin hermandad o aún sin cargar).
local function guildName()
  if type(IsInGuild) ~= "function" or type(GetGuildInfo) ~= "function" then return nil end
  local okIn, inGuild = pcall(IsInGuild)
  if not okIn or not readable(inGuild) then return nil end
  local ok, name = pcall(GetGuildInfo, "player")
  name = ok and readable(name) or nil
  return (type(name) == "string" and name ~= "") and name or nil
end

-- ¿Estás en una hermandad cuyo nombre aún no ha cargado (al entrar tarda unos segundos)?
local function guildLoading()
  if type(IsInGuild) ~= "function" then return false end
  local ok, inGuild = pcall(IsInGuild)
  return (ok and readable(inGuild) and guildName() == nil) and true or false
end

-- Cuándo se vio por última vez a alguien de un almacén de la hermandad (0 si nunca).
local function guildBucketTime(bucket)
  local at = 0
  for _, friend in pairs(type(bucket) == "table" and type(bucket.members) == "table" and bucket.members or {}) do
    if type(friend) == "table" then
      for _, part in ipairs({"addon", "roster"}) do
        local info = friend[part]
        if type(info) == "table" and finite(info.seen) > at then at = finite(info.seen) end
      end
    end
  end
  return at
end

local function goodGuildName(name) return type(name) == "string" and name ~= "" and #name <= 64 and not name:find("[|/%c]") end

-- Hermandad -> reino, de las claves «Reino/Hermandad» del almacén de la hermandad (OroHermandadDB.guilds) que guardó la
-- 0.5.x mientras el juego daba el reino (también sin precios guardados: sin Auctionator no había), sin las del reino
-- de reserva ni las sin reino. Con dos de la misma hermandad, la de un compañero visto más recientemente.
local function guildRealmsFrom(guilds)
  local out, at = {}, {}
  for key, bucket in pairs(type(guilds) == "table" and guilds or {}) do
    local realm, name
    if type(key) == "string" then realm, name = key:match("^(.*)/([^/]+)$") end
    if realm and goodGuildName(name) and isClean(realm) and realm ~= Data.FALLBACK_REALM then
      local t = guildBucketTime(bucket)
      if not out[name] or t > at[name] or (t == at[name] and realm < out[name]) then out[name], at[name] = realm, t end
    end
  end
  return out
end

-- El reino que tenía tu hermandad actual (name, o la de ahora) en la 0.5.x, o nil.
local function realmFromGuild(db, name)
  local known = db and type(db.guildRealms) == "table" and db.guildRealms or nil
  name = known and (name or guildName())
  local realm = name and known[name]
  return (isClean(realm) and realm ~= Data.FALLBACK_REALM) and realm or nil
end

-- Al cargar (ADDON_LOADED, Core): dónde se recuerda y limpieza de lo guardado (lo que no vale, fuera).
function Data.RealmInit(db, cdb)
  realmDB = type(db) == "table" and db or nil
  realmCDB = type(cdb) == "table" and cdb or nil
  if realmCDB then
    if not isClean(realmCDB.realm) then realmCDB.realm = nil end
    -- El de reserva sacado de «Forever-Alliance» no es un dato (una versión de pruebas de la 0.6.0 lo recordaba).
    if realmCDB.realm == Data.FALLBACK_REALM and realmCDB.realmFrom == "datos" then realmCDB.realm = nil end
    -- El de tu hermandad solo puede ser uno que cuenta (Data.RealmCandidate).
    if realmCDB.realmFrom == "hermandad" and not candidate(realmCDB.realm) then realmCDB.realm = nil end
    if realmCDB.realm == nil or not REALM_FROM[realmCDB.realmFrom] then realmCDB.realmFrom = nil end
    -- El que ya usaba este personaje con una versión anterior (ver arriba), apuntado una sola vez: el reino; true, si ya
    -- usaba el addon sin la 0.6.0 (se apunta el primero que se saque de tus datos); false, un personaje nuevo.
    if realmCDB.realmOwn == nil then
      local from = realmCDB.realmFrom
      if realmCDB.realm ~= nil and from ~= "manual" and from ~= "hermandad" then
        realmCDB.realmOwn = realmCDB.realm
      else
        realmCDB.realmOwn = next(realmCDB) ~= nil
      end
    elseif type(realmCDB.realmOwn) ~= "boolean" and not isClean(realmCDB.realmOwn) then
      realmCDB.realmOwn = false
    end
    if not isClean(realmCDB.realmPrev) then realmCDB.realmPrev = nil end
  end
  if realmDB and realmDB.realms ~= nil then
    local clean = {}
    if type(realmDB.realms) == "table" then
      for faction in pairs(FACTIONS) do
        if isClean(realmDB.realms[faction]) then clean[faction] = realmDB.realms[faction] end
      end
    end
    realmDB.realms = next(clean) and clean or nil
  end
  -- Los de tus hermandades, por facción y hermandad: solo los que cuentan, con un nombre de hermandad válido.
  if realmDB and realmDB.agreedRealms ~= nil then
    local clean, saved = {}, realmDB.agreedRealms
    for faction in pairs(FACTIONS) do
      local byGuild = type(saved) == "table" and saved[faction]
      for name, realm in pairs(type(byGuild) == "table" and byGuild or {}) do
        if goodGuildName(name) and candidate(realm) then
          clean[faction] = clean[faction] or {}
          clean[faction][name] = realm
        end
      end
    end
    realmDB.agreedRealms = next(clean) and clean or nil
  end
  -- Los olvidados con /oro reino borrar, igual (como mucho REJECTED_MAX por hermandad).
  if realmDB and realmDB.rejectedRealms ~= nil then
    local clean, saved = {}, realmDB.rejectedRealms
    for faction in pairs(FACTIONS) do
      local byGuild = type(saved) == "table" and saved[faction]
      for name, set in pairs(type(byGuild) == "table" and byGuild or {}) do
        local count = 0
        for realm, flag in pairs(goodGuildName(name) and type(set) == "table" and set or {}) do
          if flag == true and candidate(realm) and count < REJECTED_MAX then
            clean[faction] = clean[faction] or {}
            clean[faction][name] = clean[faction][name] or {}
            clean[faction][name][realm], count = true, count + 1
          end
        end
      end
    end
    realmDB.rejectedRealms = next(clean) and clean or nil
  end
  -- Los reinos de las hermandades de la 0.5.x se anotan una sola vez (la primera vez que carga esta versión), antes de
  -- que el almacén de la hermandad cambie de clave: /oro reino lo mueve al reino nuevo y /oro reino borrar tiene que
  -- poder volver al de antes. Después solo se limpian.
  if realmDB then
    local saved = realmDB.guildRealms
    if type(saved) ~= "table" then
      realmDB.guildRealms = guildRealmsFrom(realmDB.guilds)
    else
      for name, realm in pairs(saved) do
        if not (goodGuildName(name) and isClean(realm) and realm ~= Data.FALLBACK_REALM) then saved[name] = nil end
      end
    end
  end
  -- Igual, el reino de tus precios guardados por facción (realmFromData): se anota una sola vez, con lo que dejó la
  -- versión de antes (y los reinos que dio el juego, recién anotados arriba, primero: marketRealms). Lo que se graba
  -- después con un reino puesto con /oro reino no cambia «el de tus datos».
  if realmDB then
    local saved = realmDB.dataRealms
    if type(saved) ~= "table" then
      realmDB.dataRealms = marketRealms()
    else
      for faction, realm in pairs(saved) do
        if not (FACTIONS[faction] and dataRealmOk(realm)) then saved[faction] = nil end
      end
    end
  end
end

-- Los reinos de tus hermandades que recuerda la cuenta (agreedRealms), uno detrás de otro.
local function agreedValues(db)
  local out = {}
  for _, byGuild in pairs(db and type(db.agreedRealms) == "table" and db.agreedRealms or {}) do
    if type(byGuild) == "table" then
      for _, realm in pairs(byGuild) do out[#out + 1] = realm end
    end
  end
  return out
end

-- ¿Olvidaste realm para tu hermandad (guild) con /oro reino borrar (rejectedRealms)?
local function rejected(db, faction, guild, realm)
  local byGuild = db and faction and guild and type(db.rejectedRealms) == "table" and db.rejectedRealms[faction] or nil
  local set = type(byGuild) == "table" and byGuild[guild] or nil
  return type(set) == "table" and realm ~= nil and set[realm] == true
end

-- La cuenta apunta realm como olvidado para tu hermandad (true) o deja de hacerlo (false: /oro reino <nombre>).
local function setRejected(db, faction, guild, realm, on)
  if not (db and faction and goodGuildName(guild) and candidate(realm)) then return end
  local all = type(db.rejectedRealms) == "table" and db.rejectedRealms or nil
  if on then
    if not all then all = {}; db.rejectedRealms = all end
    all[faction] = type(all[faction]) == "table" and all[faction] or {}
    local set = type(all[faction][guild]) == "table" and all[faction][guild] or {}
    all[faction][guild] = set
    local count = 0
    for _ in pairs(set) do count = count + 1 end
    if not set[realm] and count >= REJECTED_MAX then set[next(set)] = nil end
    set[realm] = true
    return
  end
  local byGuild = all and all[faction]
  local set = type(byGuild) == "table" and byGuild[guild] or nil
  if type(set) ~= "table" or set[realm] == nil then return end
  set[realm] = nil
  if next(set) == nil then byGuild[guild] = nil end
  if next(byGuild) == nil then all[faction] = nil end
  if next(all) == nil then db.rejectedRealms = nil end
end

-- Uno más de los reinos que cuentan que el juego dio a tu cuenta (splitAccount): first, el primero que se ha visto (o
-- nil); devuelve el primero y si known es otro distinto.
local function differs(first, known)
  if not candidate(known) then return first, false end
  if first == nil then return known, false end
  return first, known ~= first
end

-- ¿Tus precios (markets) tienen el reino realm de una hermandad de la 0.5.x (que no apunta su facción) solo con la otra
-- facción? Entonces es de la otra: una hermandad de la Horda en otro mundo no dice nada de la Alianza.
local function otherFactionOnly(markets, realm, faction)
  if not (markets and faction and type(realm) == "string") or markets[realm .. "-" .. faction] ~= nil then return false end
  for f in pairs(FACTIONS) do
    if f ~= faction and markets[realm .. "-" .. f] ~= nil then return true end
  end
  return false
end

-- ¿realm es uno que tu cuenta oyó u olvidó en alguna de tus hermandades (agreedRealms, rejectedRealms)? El mercado que
-- tenga lo creó el addon al seguir a tu hermandad: no dice nada de otro mundo.
local GUILD_MEMORY = {"agreedRealms", "rejectedRealms"}
local function fromGuilds(db, realm)
  for _, field in ipairs(GUILD_MEMORY) do
    local all = db and db[field]
    if type(all) == "table" then
      for _, byGuild in pairs(all) do
        if type(byGuild) == "table" then
          for _, value in pairs(byGuild) do
            if value == realm or (type(value) == "table" and value[realm] == true) then return true end
          end
        end
      end
    end
  end
  return false
end

-- ¿Tu cuenta conoce un reino que cuenta (Data.RealmCandidate) distinto de realm (sin realm: dos distintos)? Entonces
-- puede tener personajes en dos mundos (o en uno con dos nombres internos, como el caso real): lo que guarda para todos
-- sus personajes puede no ser de este. Una cuenta de un solo mundo no lo conoce (lo normal). Cuentan los que dio el
-- juego: a este personaje (realmFrom "juego"), a tus personajes de tu facción (OroHermandadDB.realms), el de tus precios
-- al llegar la 0.6.0 o esta versión (dataRealms) y los de tus hermandades de la 0.5.x (guildRealms: sin su facción
-- apuntada, salvo que tus precios lo tengan solo con la otra, otherFactionOnly); sin saberse tu facción, los de las dos.
-- Con markets (para el de tu hermandad que recuerda la cuenta, agreedRealm), también los de tus mercados de tu facción
-- que no salen de tus hermandades (fromGuilds): uno de otro mundo de la 0.5.x no se distingue de uno de un /oro reino
-- de la 0.6.0, y para decir el de tus datos (dataOwnOk) eso no basta: si no, una hermandad entera que siguió el consejo
-- de la 0.6.0 se quedaría preguntando. Sin tablas nuevas: Data.Realm la usa a menudo.
local function splitAccount(db, cdb, faction, realm, markets)
  local first, other = realm, false
  if cdb and cdb.realmFrom == "juego" then
    first, other = differs(first, cdb.realm)
    if other then return true end
  end
  local realms = db and type(db.realms) == "table" and db.realms or nil
  local data = db and type(db.dataRealms) == "table" and db.dataRealms or nil
  for f in pairs(FACTIONS) do
    if not faction or f == faction then
      if realms then first, other = differs(first, realms[f]); if other then return true end end
      if data then first, other = differs(first, data[f]); if other then return true end end
    end
  end
  if db and type(db.guildRealms) == "table" then
    local all = faction and savedMarkets() or nil
    for _, known in pairs(db.guildRealms) do
      if not otherFactionOnly(all, known, faction) then
        first, other = differs(first, known)
        if other then return true end
      end
    end
  end
  if markets then
    for key in pairs(markets) do
      local known, f
      if type(key) == "string" then known, f = key:match("^(.+)%-(%a+)$") end
      if known and FACTIONS[f] and (not faction or f == faction) and candidate(known) and not fromGuilds(db, known) then
        first, other = differs(first, known)
        if other then return true end
      end
    end
  end
  return false
end

-- El de tu hermandad (0.6.1) y si es seguro (confirmed: se dice y manda), o nil: el menor entre el que recuerda este
-- personaje (lo oyó él a su hermandad) y el que recuerda la cuenta para tu facción y tu hermandad de ahora (guild). Si
-- tu cuenta puede tener personajes en dos mundos (splitAccount, con tus mercados), el de la cuenta puede ser de una
-- hermandad de otro mundo con el mismo nombre: manda el del personaje y, si no hay, el de la cuenta sin confirmar. Uno
-- olvidado con /oro reino borrar (rejected) no cuenta.
local function agreedRealm(db, cdb, faction, guild)
  local mine = cdb and cdb.realmFrom == "hermandad" and candidate(cdb.realm) and cdb.realm or nil
  if mine and rejected(db, faction, guild, mine) then mine = nil end
  local byGuild = guild and faction and db and type(db.agreedRealms) == "table" and db.agreedRealms[faction] or nil
  local shared = type(byGuild) == "table" and byGuild[guild] or nil
  if not candidate(shared) or rejected(db, faction, guild, shared) then shared = nil end
  if mine and (not shared or mine <= shared) then return mine, true end
  if not shared then return nil, false end
  local split = splitAccount(db, cdb, faction, nil, savedMarkets())
  if mine and split then return mine, true end
  return shared, not split
end

-- /oro reino borrar con el de tu hermandad: la cuenta lo olvida para tu facción y tu hermandad.
local function forgetGuild(db, faction, guild)
  local all = db and type(db.agreedRealms) == "table" and db.agreedRealms or nil
  local byGuild = all and faction and guild and all[faction]
  if type(byGuild) ~= "table" or byGuild[guild] == nil then return end
  byGuild[guild] = nil
  if next(byGuild) == nil then all[faction] = nil end
  if next(all) == nil then db.agreedRealms = nil end
end

-- ¿Lo que este personaje ya usaba, sacado de los datos de la cuenta (realmOwn), es de verdad suyo? La 0.6.0 daba el
-- mismo a todos los personajes de una facción, también si la cuenta tiene personajes en dos mundos: dicho a la
-- hermandad, uno de otro mundo que fuera menor se la llevaría entera a su mercado. Si se sabe el que tenía su hermandad
-- en la 0.5.x (guildRealms), solo si es ese; si no, solo si el juego no dio a tu cuenta otro reino (splitAccount). Otra
-- hermandad tuya de la 0.5.x con ese mismo reino, o un mercado de otro reino (de un /oro reino, como aconsejaba la
-- 0.6.0, o del de tu hermandad), no lo contradicen: es lo normal en una cuenta de un solo mundo (cambiaste de hermandad,
-- o la tuya es nueva). Sin nada que lo distinga, se dice. Lo único que no se distingue: una cuenta con personajes en dos
-- mundos de la que el addon solo conoce uno (sus precios y sus hermandades de la 0.5.x son de ese) y un personaje que
-- entró con la 0.6.0 en una hermandad del otro. Si ese reino es menor, su hermandad pasa a él: un mercado con el nombre
-- de otro mundo, pero uno solo (los precios se siguen compartiendo). Se deshace poniendo a mano en ese personaje el de
-- su hermandad (/oro reino <nombre>: deja de decir el suyo) y, en los compañeros que lo tomaron, /oro reino borrar.
local function dataOwnOk(db, cdb, faction, guild, realm)
  local fromGuild = guild and realmFromGuild(db, guild)
  if fromGuild then return fromGuild == realm end
  return not splitAccount(db, cdb, faction, realm)
end

-- La cuenta apunta que tu hermandad (guild) usa realm, si es menor que el que ya tenía apuntado para ella.
local function rememberGuild(db, faction, guild, realm)
  if not (db and faction and goodGuildName(guild) and candidate(realm)) then return end
  if type(db.agreedRealms) ~= "table" then db.agreedRealms = {} end
  local byGuild = db.agreedRealms[faction]
  if type(byGuild) ~= "table" then byGuild = {}; db.agreedRealms[faction] = byGuild end
  local known = byGuild[guild]
  if not (candidate(known) and known <= realm) then byGuild[guild] = realm end
end

-- Este personaje pasa al reino de su hermandad: se recuerda, con el que usaba antes (realmPrev, para Guild.lua; el de
-- reserva no, que Guild.lua lo trata aparte).
local function adopt(cdb, realm, before)
  if not cdb then return end
  if isClean(before) and before ~= realm and before ~= Data.FALLBACK_REALM then cdb.realmPrev = before end
  cdb.realm, cdb.realmFrom = realm, "hermandad"
end

-- /oro reino borrar (on) o /oro reino <nombre> (no on) antes de cargar el nombre de tu hermandad: se apunta para
-- cuando cargue, detrás de lo que ya esperaba.
local function addPending(realm, on)
  if not candidate(realm) then return end
  pendingReject = pendingReject or {}
  pendingReject[#pendingReject + 1] = {realm = realm, on = on}
end

-- En cuanto se sabe tu hermandad, la cuenta apunta lo que quedó pendiente, por orden (de lo que recuerda para tu
-- hermandad, borrar solo olvida el reino que borraste).
local function applyPendingReject(db, faction, guild)
  local list = pendingReject
  if not (list and db and faction and guild) then return end
  pendingReject = nil
  for _, pending in ipairs(list) do
    if pending.on then
      local byGuild = type(db.agreedRealms) == "table" and db.agreedRealms[faction] or nil
      if type(byGuild) == "table" and byGuild[guild] == pending.realm then forgetGuild(db, faction, guild) end
    end
    setRejected(db, faction, guild, pending.realm, pending.on)
  end
end

-- El reino que usa el addon, de dónde sale, si es de este personaje (own; ver arriba: con "hermandad", si lo oyó él) y
-- el suyo sin contar el de su hermandad (base: el que se apunta en realmPrev si pasa al de su hermandad).
local function resolve()
  local db, cdb = stores()
  local faction = playerFaction()
  local live = liveRealm()
  -- Lo que da el juego se recuerda siempre para la cuenta, aunque mande otro.
  if live and db and faction then
    if type(db.realms) ~= "table" then db.realms = {} end
    if db.realms[faction] ~= live then db.realms[faction] = live end
  end
  if pendingReject then applyPendingReject(db, faction, guildName()) end
  if cdb and cdb.realmFrom == "manual" and isClean(cdb.realm) then return cdb.realm, "manual", true, cdb.realm end
  local guild = guildName()
  -- Uno de tu hermandad que olvidaste con /oro reino borrar (quizá con otro personaje de la cuenta): fuera, como con
  -- borrar; lo de la hermandad guardado con él vuelve al tuyo (realmPrev, Guild.lua).
  if cdb and cdb.realmFrom == "hermandad" and rejected(db, faction, guild, cdb.realm) then
    cdb.realmPrev, cdb.realm, cdb.realmFrom = cdb.realm, nil, nil
  end
  -- El tuyo, como en la 0.6.0 (remember: lo que da el juego y lo sacado de tus datos se recuerda para el personaje).
  local realm, source, own, remember
  if live then
    realm, source, own, remember = live, "juego", true, true
  elseif cdb and isClean(cdb.realm) and cdb.realmFrom ~= "hermandad" then
    realm = cdb.realm
    if cdb.realmFrom == "datos" then
      source = "datos"
      own = (cdb.realm == cdb.realmOwn or cdb.realmOwn == true) and dataOwnOk(db, cdb, faction, guild, realm)
    else
      source, own = "guardado", true
    end
  else
    local account = db and faction and type(db.realms) == "table" and db.realms[faction] or nil
    if isClean(account) then
      realm, source = account, "cuenta"
    else
      realm = realmFromData(faction) or realmFromGuild(db, guild)
      if realm then
        source, remember = "datos", true
        -- Ya usaba el addon (sin la 0.6.0): el primero que se saca de tus datos es el que habría usado con la 0.6.0.
        if cdb and cdb.realmOwn == true then cdb.realmOwn = realm end
      else
        realm, source = Data.FALLBACK_REALM, "fijo"
      end
    end
  end
  -- Lo de la cuenta también es de este personaje si es el que ya usaba (y nada lo contradice) o el que tenía su
  -- hermandad en la 0.5.x.
  if not own and cdb and realm == cdb.realmOwn and dataOwnOk(db, cdb, faction, guild, realm) then own = true end
  if not own and guild and realm == realmFromGuild(db, guild) then own = true end
  -- El de tu hermandad que oyó este personaje antes de saberse cuál es su hermandad: la cuenta lo apunta en cuanto se sabe.
  if guild and cdb and cdb.realmFrom == "hermandad" then rememberGuild(db, faction, guild, cdb.realm) end
  -- El de tu hermandad manda, salvo que el tuyo sea de este personaje, cuente y no sea mayor; el de la cuenta sin
  -- confirmar (splitAccount), solo sobre uno que no es de este personaje (que no se dice): con el suyo, lo dice y, si su
  -- hermandad usa uno menor, se lo responden.
  local agreed, confirmed = agreedRealm(db, cdb, faction, guild)
  local follow = agreed ~= nil and not (own and candidate(realm) and realm <= agreed) and (confirmed or not own)
  if follow and confirmed then
    -- Se recuerda para este personaje (también el de la cuenta: pasa a ser suyo), con el que usaba antes.
    if cdb and (cdb.realm ~= agreed or cdb.realmFrom ~= "hermandad") then
      adopt(cdb, agreed, cdb.realmFrom == "hermandad" and cdb.realm or realm)
    end
  elseif remember and cdb and (cdb.realm ~= realm or cdb.realmFrom ~= source) then
    -- Con el de la cuenta sin confirmar, el tuyo se recuerda igual (no hay uno de tu hermandad en el personaje).
    cdb.realm, cdb.realmFrom = realm, source
  end
  if follow then return agreed, "hermandad", confirmed, realm end
  return realm, source, own == true, realm
end

-- El reino que usa el addon y de dónde sale (ver arriba). Siempre devuelve un reino válido.
function Data.Realm()
  local realm, source = resolve()
  return realm, source
end

-- ¿Es un reino que ya conoces del juego o de tu hermandad (tal cual, con sus mayúsculas)?
local function knownRealm(realm)
  local db, cdb = stores()
  if cdb and cdb.realmFrom == "juego" and cdb.realm == realm then return true end
  for _, list in ipairs({db and db.realms or false, db and db.dataRealms or false, db and db.guildRealms or false,
                         agreedValues(db)}) do
    if type(list) == "table" then
      for _, known in pairs(list) do if known == realm then return true end end
    end
  end
  return false
end

-- ¿Se puede decir a la hermandad? Solo uno que cuenta y es de este personaje (o el de tu hermandad que oyó él); uno
-- puesto con /oro reino solo si ya lo conoces del juego o de tu hermandad (así un error al escribirlo, con la forma
-- buena, no se lleva a toda la hermandad a un mercado vacío) y tu cuenta no sabe que tu hermandad usa uno menor (no se
-- lleva a nadie a uno que tu hermandad ya dejó).
local function shareable(realm, source, own)
  if not candidate(realm) then return false end
  if source == "manual" then
    if not knownRealm(realm) then return false end
    local db, cdb = stores()
    local agreed = agreedRealm(db, cdb, playerFaction(), guildName())
    return not (agreed and agreed < realm)
  end
  return own == true
end

-- Lo que este addon dice a su hermandad (mensaje M1): el reino que usas si se puede decir, o nil (y de dónde sale el
-- tuyo). Con nil, el addon pregunta a la hermandad.
function Data.SharedRealm()
  local realm, source, own = resolve()
  if not shareable(realm, source, own) then return nil, source end
  return realm, source
end

-- El reino que usaba este personaje antes de pasar al de su hermandad, o nil: Guild.lua se trae lo que la hermandad
-- tenía guardado con él.
function Data.PreviousRealm()
  local _, cdb = stores()
  local prev = cdb and cdb.realmPrev
  return isClean(prev) and prev or nil
end

-- Un compañero dice a la hermandad que usa el reino realm (Guild.lua, mensaje M1). Devuelve:
--   nil         no cuenta (Data.RealmCandidate) y no se hace nada;
--   "mayor"     el tuyo se dice y es menor: tu hermandad tiene que pasar al tuyo (Guild.lua le responde);
--   "igual"     es el tuyo (la cuenta lo apunta para tu hermandad; uno que no se decía, el de la cuenta o el de tus
--               datos, pasa a ser de este personaje, y uno puesto a mano, a ser conocido: los dos se dicen ya);
--   "adoptado"  pasas al suyo: se recuerda para este personaje ("hermandad") y para la cuenta (por facción y hermandad);
--   "manual"    el tuyo lo pusiste con /oro reino y el suyo es menor (o el tuyo no cuenta): no cambia (la cuenta sí lo
--               apunta, para tus otros personajes de esa hermandad y para cuando uses /oro reino borrar);
--   "otro"      el tuyo lo pusiste con /oro reino, cuenta, no se dice (no lo conoces, o tu hermandad ya usa uno menor)
--               y es menor que el suyo: puede ser el bueno (la 0.6.0 aconsejaba ponerlo a mano) o un error al
--               escribirlo. Ni se apunta el suyo ni cambia nada;
--   "olvidado"  lo olvidaste para tu hermandad con /oro reino borrar (rejectedRealms) y no es mayor que el tuyo si lo
--               dices: ni se toma ni se apunta (Core lo avisa una vez: ese compañero sigue con él).
-- Un reino tuyo que no se dice (el de la cuenta sin confirmar, el sacado de los datos de la cuenta, «Forever») no
-- compite: pasas al suyo aunque sea mayor. La cuenta solo apunta el menor que ha oído en cada hermandad.
function Data.HearRealm(realm)
  if not candidate(realm) then return nil end
  local db, cdb = stores()
  local faction, guild = playerFaction(), guildName()
  local mine, source, own, base = resolve()
  local says = shareable(mine, source, own)
  if says and mine < realm then return "mayor" end
  if source == "manual" and candidate(mine) and mine < realm then return "otro" end
  if rejected(db, faction, guild, realm) then return "olvidado" end
  rememberGuild(db, faction, guild, realm)
  if mine == realm then
    if not says and source ~= "manual" then adopt(cdb, realm, base) end
    return "igual"
  end
  if source == "manual" then return "manual" end
  -- Lo que guardaba su hermandad con el que usaba antes le sigue: el suyo (base) si usaba el de la cuenta sin confirmar.
  adopt(cdb, realm, (source == "hermandad" and not own) and base or mine)
  return resolve() == realm and "adoptado" or nil
end

-- Un reino ya conocido que solo cambia en mayúsculas y minúsculas, con su grafía de verdad (o nil). El mercado y su
-- etiqueta en los precios compartidos distinguen mayúsculas: «camwow…» y «CAMWOW…» serían dos mercados. Solo cuentan
-- grafías que dio el juego: las que recuerda la cuenta y este personaje, las de las hermandades de la 0.5.x
-- (guildRealms), las de tus precios de antes de esta versión (dataRealms) y las que usa tu hermandad (agreedRealms), más
-- la de reserva. Nunca las claves que se crearon con un /oro reino: si no, un reino mal escrito en minúsculas
-- «corregiría» después al que se escribe bien.
local function knownSpelling(clean)
  local Guild = ns.Guild
  local fold = Guild and type(Guild.Fold) == "function" and Guild.Fold or string.lower
  local target = fold(clean)
  local db, cdb = stores()
  local function same(realm) return type(realm) == "string" and isClean(realm) and fold(realm) == target end
  if db and type(db.realms) == "table" then
    for faction in pairs(FACTIONS) do if same(db.realms[faction]) then return db.realms[faction] end end
  end
  if cdb and cdb.realmFrom == "juego" and same(cdb.realm) then return cdb.realm end
  local best
  for _, list in ipairs({db and db.dataRealms or false, db and db.guildRealms or false, agreedValues(db)}) do
    if type(list) == "table" then
      for _, realm in pairs(list) do
        if same(realm) and (not best or realm < best) then best = realm end
      end
    end
    if best then return best end
  end
  if same(Data.FALLBACK_REALM) then return Data.FALLBACK_REALM end
  return nil
end

-- /oro reino: name fija el reino de este personaje; false lo borra (vuelve a lo automático). Devuelve el reino limpio
-- (nil si no vale) y si es uno ya conocido (con su grafía: «camwoweu4realm4pvp» pasa a ser «CAMWOWEU4Realm4PvP»). Si
-- se pega el mercado entero («Reino-Alliance»), se queda el reino. Desde la 0.6.1 el puesto a mano manda sobre todo,
-- también sobre el que da el juego y el de tu hermandad (con el juego dando el reino, /oro reino no deja ponerlo).
-- Borrar con el de tu hermandad (0.6.1) lo olvida: el de este personaje y el que recuerda la cuenta para tu facción y tu
-- hermandad, que además lo apunta como olvidado (rejectedRealms): aunque se lo diga un compañero, ningún personaje de
-- tu cuenta en esa hermandad lo vuelve a tomar. Así se deshace uno que no era (falso, de otro mundo): el addon acuerda
-- otro con los que estén conectados. Entonces devuelve "hermandad" y el que olvida. Si estás en una hermandad cuyo nombre
-- aún no ha cargado (al entrar tarda unos segundos), la cuenta lo apunta en cuanto carga (pendingReject, en esta
-- sesión); sin hermandad, solo se borra el de este personaje (devuelve true, como con los demás). Ponerlo a mano (name)
-- deja de tenerlo por olvidado: después, /oro reino borrar vuelve a seguir a tu hermandad también con él.
function Data.SetRealm(name)
  local db, cdb = stores()
  if not cdb then return nil end
  local faction, guild = playerFaction(), guildName()
  if pendingReject then applyPendingReject(db, faction, guild) end
  local later = not guild and guildLoading()
  if name == false then
    local old, source = resolve()
    cdb.realm, cdb.realmFrom = nil, nil
    if source ~= "hermandad" then return true end
    if later then
      addPending(old, true)
    elseif not guild then
      return true
    else
      forgetGuild(db, faction, guild)
      setRejected(db, faction, guild, old, true)
    end
    return "hermandad", old
  end
  if type(readable(name)) ~= "string" then return nil end
  local base, word = name:match("^(.-)%-%s*(%a+)%s*$")
  if base and FACTION_WORDS[word:lower()] and base:find("[^%s%-]") then name = base end
  local clean = Data.CleanRealm(name)
  if not clean then return nil end
  local known = knownSpelling(clean)
  clean = known or clean
  cdb.realm, cdb.realmFrom = clean, "manual"
  if later then
    addPending(clean, false)
  else
    setRejected(db, faction, guild, clean, false)
  end
  return clean, known ~= nil
end

---------------------------------------------------------------------------
-- Material exclusivo de WoW Forever (IDs vistos en guías de la beta; sin confirmar)
---------------------------------------------------------------------------
-- Solo se usan si el cliente confirma que el objeto existe (C_Item.DoesItemExistByID).
Data.FOREVER_SMELT = {
  {product = 249726, qty = 1, skill = 275, reagents = {{249426, 2}, {3857, 1}}},                 -- Azerotio: 2 pecblenda + 1 carbón
  {product = 251291, qty = 1, skill = 300, reagents = {{248815, 1}}, station = "Fundición fundida"}, -- Torio pesado
}

---------------------------------------------------------------------------
-- Nombres de reserva por si el cliente aún no ha cargado el objeto
---------------------------------------------------------------------------
local NAMES_esES = {
  [2770] = "Mineral de cobre", [2771] = "Mineral de estaño", [2775] = "Mineral de plata", [2772] = "Hierro",
  [2776] = "Mineral de oro", [3858] = "Mineral de mitril", [7911] = "Veraplata", [10620] = "Torio",
  [2840] = "Lingote de cobre", [3576] = "Lingote de estaño", [2841] = "Lingote de bronce", [2842] = "Lingote de plata",
  [3575] = "Lingote de hierro", [3577] = "Lingote de oro", [3859] = "Lingote de acero", [3860] = "Lingote de mitril",
  [6037] = "Lingote de veraplata", [12359] = "Lingote de torio", [3857] = "Carbón",
  [2835] = "Piedra basta", [2836] = "Piedra burda", [2838] = "Piedra pesada", [7912] = "Piedra sólida", [12365] = "Piedra densa",
  [774] = "Malaquita", [818] = "Ojo de tigre", [1210] = "Gema de las Sombras", [1206] = "Ágata musgosa",
  [1705] = "Piedra lunar inferior", [1529] = "Jade", [3864] = "Citrino", [7909] = "Aguamarina", [7910] = "Rubí estrella",
  [12361] = "Zafiro azul", [12363] = "Cristal Arcano", [12364] = "Esmeralda enorme", [12799] = "Ópalo grande",
  [12800] = "Diamante de Azeroth",
  [2447] = "Flor de paz", [765] = "Hojaplata", [2449] = "Raíz terrenal", [785] = "Marregal", [2450] = "Brezospina",
  [3820] = "Alga estranguladora", [2453] = "Hierba cardenal", [3355] = "Acérita salvaje", [3356] = "Sangrerregia",
  [3369] = "Musgo de tumba", [3357] = "Vidarraíz", [3818] = "Pálida", [3821] = "Espina de oro",
  [3358] = "Mostacho de Khadgar", [3819] = "Ivernalia", [4625] = "Flor de Fuego", [8831] = "Loto morado",
  [8836] = "Lágrimas de Arthas", [8838] = "Solea", [8839] = "Ciegamala", [8845] = "Champiñón fantasma",
  [8846] = "Gromsanguina", [13464] = "Sansam dorado", [13463] = "Hojasueño", [13465] = "Salviargenta de montaña",
  [13466] = "Flor de peste", [13467] = "Setelo", [13468] = "Loto negro",
  [2934] = "Restos de cuero estropeado", [2318] = "Cuero ligero", [783] = "Pellejo ligero", [2319] = "Cuero medio",
  [4232] = "Pellejo fino", [4234] = "Cuero pesado", [4235] = "Pellejo pesado", [4304] = "Cuero grueso",
  [8169] = "Pellejo grueso", [8170] = "Cuero basto", [8171] = "Pellejo basto",
  [2589] = "Paño de lino", [2592] = "Paño de lana", [4306] = "Paño de seda", [4338] = "Tela de paño mágico",
  [14047] = "Paño rúnico", [14256] = "Tela de inferi",
  [16072] = "Libro de cocina para expertos", [16083] = "Pesca para expertos: La lubina y tú",
  [16084] = "Primeros auxilios para expertos: Entre vendas",
  -- Lista vigilada (solo los nombres seguros; el resto lo da el cliente al cargar el objeto)
  [12360] = "Lingote de arcanita", [14342] = "Tela lunar",
  [13510] = "Frasco de los titanes", [13511] = "Frasco de sabiduría destilada", [13512] = "Frasco de poder supremo",
  [13513] = "Frasco de resistencia cromática", [13452] = "Elixir de la mangosta", [9206] = "Elixir de gigantes",
  [5634] = "Poción de acción libre", [11137] = "Polvo de visión", [11176] = "Polvo de sueño", [16204] = "Polvo de ilusión",
  [20725] = "Cristal de nexo", [7076] = "Esencia de tierra", [7078] = "Esencia de fuego", [7080] = "Esencia de agua",
}
local NAMES_esMX = {
  [2770] = "Mena de cobre", [2771] = "Mena de estaño", [2775] = "Mena de plata", [2772] = "Mena de hierro",
  [2776] = "Mena de oro", [3858] = "Mena de mitril", [7911] = "Mena de veraplata", [10620] = "Mena de torio",
  [2840] = "Barra de cobre", [3576] = "Barra de estaño", [2841] = "Barra de bronce", [2842] = "Barra de plata",
  [3575] = "Barra de hierro", [3577] = "Barra de oro", [3859] = "Barra de acero", [3860] = "Barra de mitril",
  [6037] = "Barra de veraplata", [12359] = "Barra de torio", [2835] = "Piedra férrea", [2449] = "Raíz de tierra",
  [4232] = "Pellejo medio", [4338] = "Paño de tejido mágico", [4625] = "Flor de fuego", [8831] = "Loto cárdeno",
  [13466] = "Flor de plaga", [14256] = "Tela vil",
}
Data.FALLBACK_NAMES = {}
function Data.ApplyLocale(locale)
  for id, name in pairs(NAMES_esES) do Data.FALLBACK_NAMES[id] = name end
  if locale == "esMX" then
    for id, name in pairs(NAMES_esMX) do Data.FALLBACK_NAMES[id] = name end
  end
end
Data.ApplyLocale(type(GetLocale) == "function" and GetLocale() or "esES")

return Data
