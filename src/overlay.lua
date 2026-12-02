-- =====================================================================
--  Overlay Pokémon Esmeralda para mGBA (0.10 o más nuevo)
--  Cárgalo en mGBA: Tools -> Scripting... -> File -> Load script
--  Luego abre en tu navegador:  http://localhost:8888
-- =====================================================================
local PORT = 8888

-- Direcciones de memoria de Pokémon Esmeralda (USA)
local SB1_PTR      = 0x03005D8C  -- gSaveBlock1Ptr (posición en el mapa)
local SB2_PTR      = 0x03005D90  -- gSaveBlock2Ptr (Pokédex)
local MAP_HEADER   = 0x02037318  -- gMapHeader (zona actual)
local MAIN_FLAGS   = 0x030026F9  -- gMain.inBattle (bit 1)
local BATTLE_TYPE  = 0x02022FEC  -- gBattleTypeFlags
local BATTLE_MONS  = 0x02024084  -- gBattleMons (0x58 bytes cada uno)

local HTML = [==[%%HTML%%]==]

local function ewram(p) return p >= 0x02000000 and p < 0x02040000 end

local function buildState()
  local sb1 = emu:read32(SB1_PTR)
  local sb2 = emu:read32(SB2_PTR)
  local group, num = -1, -1
  if ewram(sb1) then group = emu:read8(sb1 + 4); num = emu:read8(sb1 + 5) end
  local mapsec = emu:read8(MAP_HEADER + 0x14)
  local mapType = emu:read8(MAP_HEADER + 0x17)
  local inBattle = (emu:read8(MAIN_FLAGS) & 2) ~= 0
  local btype = emu:read32(BATTLE_TYPE)
  local e = BATTLE_MONS + 0x58
  local owned = {}
  for i = 0, 51 do
    owned[#owned + 1] = string.format("%02x", ewram(sb2) and emu:read8(sb2 + 0x28 + i) or 0)
  end
  return string.format(
    '{"group":%d,"num":%d,"mapsec":%d,"mapType":%d,"battle":%s,"trainer":%s,"safari":%s,' ..
    '"enemy":{"species":%d,"hp":%d,"maxhp":%d,"level":%d,"status":%d},"owned":"%s"}',
    group, num, mapsec, mapType, tostring(inBattle), tostring((btype & 8) ~= 0), tostring((btype & 128) ~= 0),
    emu:read16(e), emu:read16(e + 0x28), emu:read16(e + 0x2C), emu:read8(e + 0x2A), emu:read32(e + 0x4C),
    table.concat(owned))
end

local function romSize()
  local ok, s = pcall(function() return emu:romSize() end)
  if ok and s and s > 0 then return s end
  return 0x1000000
end

local function readRom(o, n)
  local ok, data = pcall(function() return emu.memory.cart0:readRange(o, n) end)
  if ok and data and #data == n then return data end
  ok, data = pcall(function() return emu:readRange(0x08000000 + o, n) end)
  if ok and data and #data == n then return data end
  local t = {}
  for i = 0, n - 1 do t[#t + 1] = string.char(emu:read8(0x08000000 + o + i)) end
  return table.concat(t)
end

local function response(status, ctype, body)
  return "HTTP/1.1 " .. status .. "\r\nContent-Type: " .. ctype ..
    "\r\nContent-Length: " .. #body ..
    "\r\nAccess-Control-Allow-Origin: *\r\nCache-Control: no-store\r\nConnection: close\r\n\r\n" .. body
end

local function handle(path)
  local route, query = path:match("^([^?]*)%??(.*)$")
  if route == "/" or route == "/index.html" then
    return response("200 OK", "text/html; charset=utf-8", HTML)
  elseif route == "/state" then
    return response("200 OK", "application/json", buildState())
  elseif route == "/rominfo" then
    return response("200 OK", "application/json", string.format('{"size":%d}', romSize()))
  elseif route == "/rom" then
    local o = tonumber(query:match("o=(%d+)")) or 0
    local n = tonumber(query:match("n=(%d+)")) or 0
    local size = romSize()
    if o >= size then n = 0 end
    if o + n > size then n = size - o end
    if n > 1048576 then n = 1048576 end
    return response("200 OK", "application/octet-stream", n > 0 and readRom(o, n) or "")
  end
  return response("404 Not Found", "text/plain", "no encontrado")
end

-- ---------------- Servidor web mínimo ----------------
local server = nil
local clients = {}
local nextId = 1

local function closeClient(id)
  local c = clients[id]
  clients[id] = nil
  if c then pcall(function() c.sock:close() end) end
end

local function flush(id)
  local c = clients[id]
  if not c or not c.out then return end
  for _ = 1, 64 do
    if #c.out == 0 then closeClient(id); return end
    local sent, err = c.sock:send(c.out)
    if type(sent) == "number" and sent > 0 then
      c.out = c.out:sub(sent + 1)
    elseif sent == nil and err ~= socket.ERRORS.AGAIN then
      closeClient(id); return
    elseif type(sent) ~= "number" and sent ~= nil then
      c.out = ""  -- envío completo
    else
      return -- intentar en el siguiente cuadro
    end
  end
end

local function receive(id)
  local c = clients[id]
  if not c then return end
  while true do
    local data, err = c.sock:receive(4096)
    if data and #data > 0 then
      c.buf = c.buf .. data
    else
      if err and err ~= socket.ERRORS.AGAIN then closeClient(id) end
      break
    end
  end
  if c.out == nil and c.buf:find("\r\n\r\n", 1, true) then
    local path = c.buf:match("^%u+ (%S+)") or "/"
    local ok, res = pcall(handle, path)
    c.out = ok and res or response("500 Error", "text/plain", tostring(res))
    flush(id)
  end
end

local function acceptOne()
  local sock, err = server:accept()
  if not sock then return false end
  local id = nextId
  nextId = nextId + 1
  clients[id] = { sock = sock, buf = "", out = nil, t = 0 }
  sock:add("received", function() receive(id) end)
  sock:add("error", function() closeClient(id) end)
  receive(id)
  return true
end

local function accept()
  -- aceptar todas las conexiones que estén esperando
  for _ = 1, 16 do
    if not acceptOne() then break end
    local ok, more = pcall(function() return server:hasdata() end)
    if not (ok and more) then break end
  end
end

local function start()
  local err
  server, err = socket.bind(nil, PORT)
  if not server then
    console:error("No pude abrir el puerto " .. PORT .. ": " .. tostring(err) .. " (¿ya está cargado el script? Cierra y vuelve a abrir mGBA)")
    return
  end
  local ok
  ok, err = server:listen(32)
  if err then
    console:error("Error al iniciar el servidor: " .. tostring(err))
    return
  end
  server:add("received", accept)
  console:log("✔ Overlay listo. Abre en tu navegador:  http://localhost:" .. PORT)
end

callbacks:add("frame", function()
  if server then
    pcall(function() server:poll() end)
    local ok, more = pcall(function() return server:hasdata() end)
    if ok and more then accept() end
  end
  for id, c in pairs(clients) do
    pcall(function() c.sock:poll() end)
    if clients[id] then
      c.t = c.t + 1
      if c.out then flush(id) end
      if clients[id] and c.t > 600 then closeClient(id) end  -- limpieza (~10 s)
    end
  end
end)

start()
