const express = require("express");
const http = require("http");
const path = require("path");
const fs = require("fs");
const crypto = require("crypto");
const { Server } = require("socket.io");

const app = express();
const server = http.createServer(app);
const io = new Server(server);

const PORT = process.env.PORT || 6969;
const DATA_DIR = path.join(__dirname, "data");
const DATA_FILE = path.join(DATA_DIR, "chat-data.json");

// roomName -> {
//   users: Map(socketId -> {name}),
//   messages: [],
//   createdAt,
//   passwordHash: string | null,
//   inviteToken: string
// }
const rooms = new Map();

function ensureDataDir() {
  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
  }
}

function sanitizeText(value, maxLength = 500) {
  return String(value || "").trim().slice(0, maxLength);
}

function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString("hex");
  const hash = crypto.scryptSync(password, salt, 64).toString("hex");
  return `${salt}:${hash}`;
}

function verifyPassword(password, stored) {
  if (!stored) return true;
  const [salt, originalHash] = stored.split(":");
  if (!salt || !originalHash) return false;
  const hash = crypto.scryptSync(password, salt, 64).toString("hex");
  return crypto.timingSafeEqual(Buffer.from(hash), Buffer.from(originalHash));
}

function generateInviteToken() {
  return crypto.randomBytes(18).toString("hex");
}

function ensureRoom(roomName, options = {}) {
  if (!rooms.has(roomName)) {
    rooms.set(roomName, {
      users: new Map(),
      messages: [],
      createdAt: Date.now(),
      passwordHash: options.password ? hashPassword(options.password) : null,
      inviteToken: generateInviteToken(),
    });
  }
  return rooms.get(roomName);
}

function getUserList(roomName) {
  const room = rooms.get(roomName);
  if (!room) return [];
  return [...room.users.values()].map((u) => u.name);
}

function getPublicRooms() {
  return [...rooms.entries()]
    .map(([name, data]) => ({
      name,
      userCount: data.users.size,
      createdAt: data.createdAt,
      lastMessageAt:
        data.messages.length > 0
          ? data.messages[data.messages.length - 1].timestamp
          : null,
      locked: Boolean(data.passwordHash),
    }))
    .sort((a, b) => {
      const aTime = a.lastMessageAt || a.createdAt;
      const bTime = b.lastMessageAt || b.createdAt;
      return bTime - aTime;
    });
}

function serializeRooms() {
  const obj = {};

  for (const [roomName, room] of rooms.entries()) {
    obj[roomName] = {
      createdAt: room.createdAt,
      messages: room.messages.slice(-300),
      passwordHash: room.passwordHash,
      inviteToken: room.inviteToken,
    };
  }

  return obj;
}

function saveData() {
  try {
    ensureDataDir();
    fs.writeFileSync(DATA_FILE, JSON.stringify(serializeRooms(), null, 2), "utf8");
  } catch (err) {
    console.error("Failed to save chat data:", err);
  }
}

function loadData() {
  try {
    ensureDataDir();

    if (!fs.existsSync(DATA_FILE)) {
      console.log("No existing chat history found. Starting fresh.");
      return;
    }

    const raw = fs.readFileSync(DATA_FILE, "utf8");
    if (!raw.trim()) {
      console.log("Chat history file is empty. Starting fresh.");
      return;
    }

    const parsed = JSON.parse(raw);

    for (const [roomName, roomData] of Object.entries(parsed)) {
      rooms.set(roomName, {
        users: new Map(),
        messages: Array.isArray(roomData.messages) ? roomData.messages.slice(-300) : [],
        createdAt: roomData.createdAt || Date.now(),
        passwordHash: roomData.passwordHash || null,
        inviteToken: roomData.inviteToken || generateInviteToken(),
      });
    }

    console.log(`Loaded ${rooms.size} room(s) from disk.`);
  } catch (err) {
    console.error("Failed to load chat data:", err);
  }
}

function maybeDeleteRoom(roomName) {
  const room = rooms.get(roomName);
  if (!room) return;

  if (room.users.size === 0 && room.messages.length === 0) {
    rooms.delete(roomName);
    saveData();
  }
}

function emitPresence(roomName, text) {
  io.to(roomName).emit("presence-event", {
    text,
    timestamp: Date.now(),
  });
}

loadData();

app.use(express.static(path.join(__dirname, "public")));

app.get("/api/rooms", (req, res) => {
  res.json({
    ok: true,
    rooms: getPublicRooms(),
    serverTime: Date.now(),
  });
});

io.on("connection", (socket) => {
  socket.data.currentRoom = null;
  socket.data.nickname = null;

  socket.on("join-room", (payload, callback) => {
    try {
      let roomName = sanitizeText(payload?.roomName, 40);
      let nickname = sanitizeText(payload?.nickname, 24);
      let password = sanitizeText(payload?.password || "", 100);
      let inviteToken = sanitizeText(payload?.inviteToken || "", 200);

      if (!roomName) {
        return callback?.({ ok: false, error: "Room name is required." });
      }

      if (!nickname) {
        return callback?.({ ok: false, error: "Nickname is required." });
      }

      const existingRoom = rooms.get(roomName);

      if (!existingRoom) {
        ensureRoom(roomName, { password: password || null });
        saveData();
      } else {
        if (existingRoom.passwordHash) {
          const validInvite = inviteToken && inviteToken === existingRoom.inviteToken;
          const validPassword = password && verifyPassword(password, existingRoom.passwordHash);

          if (!validInvite && !validPassword) {
            return callback?.({
              ok: false,
              error: "Wrong password or invalid invite link.",
            });
          }
        }
      }

      if (socket.data.currentRoom) {
        const oldRoom = socket.data.currentRoom;
        const oldRoomData = rooms.get(oldRoom);

        if (oldRoomData) {
          oldRoomData.users.delete(socket.id);
          socket.leave(oldRoom);
          emitPresence(oldRoom, `${socket.data.nickname || "Someone"} left the room.`);
          io.to(oldRoom).emit("room-users", getUserList(oldRoom));
          maybeDeleteRoom(oldRoom);
        }
      }

      const room = rooms.get(roomName);
      socket.join(roomName);
      socket.data.currentRoom = roomName;
      socket.data.nickname = nickname;

      room.users.set(socket.id, { name: nickname });

      emitPresence(roomName, `${nickname} joined the room.`);
      io.to(roomName).emit("room-users", getUserList(roomName));

      callback?.({
        ok: true,
        roomName,
        nickname,
        users: getUserList(roomName),
        messages: room.messages.slice(-150),
        locked: Boolean(room.passwordHash),
        inviteToken: room.inviteToken,
      });
    } catch (err) {
      console.error("Join room error:", err);
      callback?.({ ok: false, error: "Failed to join room." });
    }
  });

  socket.on("send-message", ({ text }, callback) => {
    const roomName = socket.data.currentRoom;
    const nickname = socket.data.nickname;

    if (!roomName || !nickname) {
      return callback?.({ ok: false, error: "Join a room first." });
    }

    text = sanitizeText(text, 1000);

    if (!text) {
      return callback?.({ ok: false, error: "Message is empty." });
    }

    const room = rooms.get(roomName);

    if (!room) {
      return callback?.({ ok: false, error: "Room not found." });
    }

    const msg = {
      type: "chat",
      name: nickname,
      text,
      timestamp: Date.now(),
    };

    room.messages.push(msg);
    if (room.messages.length > 300) room.messages.shift();

    io.to(roomName).emit("chat-message", msg);
    saveData();
    callback?.({ ok: true });
  });

  socket.on("typing", () => {
    const roomName = socket.data.currentRoom;
    const nickname = socket.data.nickname;

    if (!roomName || !nickname) return;

    socket.to(roomName).emit("typing", {
      name: nickname,
      timestamp: Date.now(),
    });
  });

  socket.on("get-invite-link", (callback) => {
    const roomName = socket.data.currentRoom;
    if (!roomName) {
      return callback?.({ ok: false, error: "Join a room first." });
    }

    const room = rooms.get(roomName);
    if (!room) {
      return callback?.({ ok: false, error: "Room not found." });
    }

    callback?.({
      ok: true,
      inviteToken: room.inviteToken,
      roomName,
    });
  });

  socket.on("disconnect", () => {
    const roomName = socket.data.currentRoom;
    const nickname = socket.data.nickname;

    if (!roomName) return;

    const room = rooms.get(roomName);
    if (!room) return;

    room.users.delete(socket.id);

    emitPresence(roomName, `${nickname || "Someone"} left the room.`);
    io.to(roomName).emit("room-users", getUserList(roomName));
    maybeDeleteRoom(roomName);
  });
});

server.listen(PORT, "0.0.0.0", () => {
  console.log(`LAN/Public chat server running on http://0.0.0.0:${PORT}`);
  console.log(`Chat history file: ${DATA_FILE}`);
});