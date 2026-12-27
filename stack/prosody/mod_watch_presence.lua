local jid = require "util.jid"
local json = require "util.json"
local st = require "util.stanza"
local time = require "util.time"

local token = assert(os.getenv("WATCH_PRESENCE_TOKEN"), "missing presence token")
local focus = "focus@auth.meet.jitsi"
local rooms = {}
local participants = 0
local idle_since = time.monotonic()
local drain_until = 0

local function is_person(occupant)
    return jid.bare(occupant.jid) ~= focus
end

module:hook("muc-occupant-pre-join", function(event)
    if is_person({ jid = event.stanza.attr.from }) and time.monotonic() < drain_until then
        event.origin.send(st.error_reply(event.stanza, "wait", "service-unavailable",
            "The meeting service is restarting"))
        return true
    end
end, 1000)

module:hook("muc-occupant-joined", function(event)
    if not is_person(event.occupant) then return end
    local room = event.room.jid
    local occupants = rooms[room] or {}
    if occupants[event.occupant.nick] then return end
    rooms[room] = occupants
    occupants[event.occupant.nick] = true
    participants = participants + 1
end)

local function remove(room, nick)
    local occupants = rooms[room]
    if not occupants or not occupants[nick] then return end
    occupants[nick] = nil
    if next(occupants) == nil then rooms[room] = nil end
    participants = participants - 1
    if participants == 0 then idle_since = time.monotonic() end
end

module:hook("muc-occupant-left", function(event)
    remove(event.room.jid, event.occupant.nick)
end)

module:hook("muc-room-destroyed", function(event)
    local occupants = rooms[event.room.jid]
    if not occupants then return end
    for nick in pairs(occupants) do remove(event.room.jid, nick) end
end)

-- Preserve the count and the join fence if Prosody hot-reloads the module.
function module.save()
    return { rooms = rooms, participants = participants, idle_since = idle_since, drain_until = drain_until }
end

function module.restore(state)
    rooms, participants = state.rooms, state.participants
    idle_since, drain_until = state.idle_since, state.drain_until
end

local function authorized(event)
    return event.request.headers.authorization == "Bearer " .. token
end

module:depends("http")
module:provides("http", {
    route = {
        ["GET"] = function(event)
            if not authorized(event) then return 403 end
            local conferences = 0
            for _ in pairs(rooms) do conferences = conferences + 1 end
            event.response.headers.content_type = "application/json"
            return json.encode({
                participants = participants,
                conferences = conferences,
                idle_seconds = participants == 0 and math.floor(time.monotonic() - idle_since) or 0
            })
        end;
        ["POST /drain"] = function(event)
            if not authorized(event) then return 403 end
            if participants > 0 then return 409 end
            drain_until = time.monotonic() + 180
            return 204
        end;
        ["POST /release"] = function(event)
            if not authorized(event) then return 403 end
            drain_until = 0
            return 204
        end;
    };
})
