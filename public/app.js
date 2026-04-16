const socket = io();

const nicknameInput = document.getElementById("nicknameInput");
const roomInput = document.getElementById("roomInput");
const passwordInput = document.getElementById("passwordInput");
const joinBtn = document.getElementById("joinBtn");
const copyInviteBtn = document.getElementById("copyInviteBtn");
const roomList = document.getElementById("roomList");
const userList = document.getElementById("userList");
const currentRoomTitle = document.getElementById("currentRoomTitle");
const statusText = document.getElementById("statusText");
const roomLockBadge = document.getElementById("roomLockBadge");
const messages = document.getElementById("messages");
const messageForm = document.getElementById("messageForm");
const messageInput = document.getElementById("messageInput");
const typingText = document.getElementById("typingText");
const refreshRoomsBtn = document.getElementById("refreshRoomsBtn");
const activityBar = document.getElementById("activityBar");

let currentRoom = null;
let currentNickname = null;
let currentInviteToken = null;
let typingTimer = null;
let activityTimer = null;

function escapeHtml(str) {
  return String(str)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#039;");
}

function formatTime(ts) {
  const d = new Date(ts);
  return d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
}

function scrollMessagesToBottom() {
  messages.scrollTop = messages.scrollHeight;
}

function addMessage({ name, text, timestamp, self = false }) {
  const div = document.createElement("div");
  div.className = `msg ${self ? "self" : ""}`;
  div.innerHTML = `
    <div class="name">${escapeHtml(name)}</div>
    <div class="text">${escapeHtml(text)}</div>
    <div class="time">${formatTime(timestamp)}</div>
  `;
  messages.appendChild(div);
  scrollMessagesToBottom();
}

function setActivity(text) {
  activityBar.textContent = text || "No recent activity";
  clearTimeout(activityTimer);
  activityTimer = setTimeout(() => {
    activityBar.textContent = "No recent activity";
  }, 6000);
}

function setUsers(users) {
  userList.innerHTML = "";

  if (!users.length) {
    userList.innerHTML = `<div class="user-item">No users yet</div>`;
    return;
  }

  for (const user of users) {
    const div = document.createElement("div");
    div.className = "user-item";
    div.textContent = user;
    userList.appendChild(div);
  }
}

function setRoomBadge(locked) {
  roomLockBadge.textContent = locked ? "Locked" : "Public";
}

async function loadRooms() {
  try {
    const res = await fetch("/api/rooms");
    const data = await res.json();

    roomList.innerHTML = "";

    if (!data.rooms.length) {
      roomList.innerHTML = `<div class="room-item">No active rooms yet</div>`;
      return;
    }

    for (const room of data.rooms) {
      const div = document.createElement("div");
      div.className = "room-item";
      div.innerHTML = `
        <div class="room-name">
          ${escapeHtml(room.name)}
          ${room.locked ? `<span class="locked-mark">🔒</span>` : ""}
        </div>
        <div class="room-meta">${room.userCount} user(s)</div>
      `;
      div.addEventListener("click", () => {
        roomInput.value = room.name;
      });
      roomList.appendChild(div);
    }
  } catch {
    roomList.innerHTML = `<div class="room-item">Failed to load rooms</div>`;
  }
}

function getInviteTokenFromUrl() {
  const params = new URLSearchParams(window.location.search);
  return params.get("invite") || "";
}

function getRoomFromUrl() {
  const params = new URLSearchParams(window.location.search);
  return params.get("room") || "";
}

function preloadFromUrl() {
  const room = getRoomFromUrl();
  if (room) roomInput.value = room;
}

function joinRoom() {
  const nickname = nicknameInput.value.trim();
  const roomName = roomInput.value.trim();
  const password = passwordInput.value.trim();
  const inviteToken = getInviteTokenFromUrl();

  if (!nickname) {
    alert("Please enter your nickname.");
    return;
  }

  if (!roomName) {
    alert("Please enter a room name.");
    return;
  }

  socket.emit(
    "join-room",
    { roomName, nickname, password, inviteToken },
    (res) => {
      if (!res?.ok) {
        alert(res?.error || "Failed to join room.");
        return;
      }

      currentRoom = res.roomName;
      currentNickname = res.nickname;
      currentInviteToken = res.inviteToken;

      currentRoomTitle.textContent = `Room: ${currentRoom}`;
      statusText.textContent = `Connected as ${currentNickname}`;
      setRoomBadge(res.locked);
      messages.innerHTML = "";

      for (const msg of res.messages) {
        addMessage({
          ...msg,
          self: msg.name === currentNickname,
        });
      }

      setUsers(res.users);
      setActivity(`Joined ${currentRoom}`);
      loadRooms();
    }
  );
}

async function copyInviteLink() {
  if (!currentRoom) {
    alert("Join a room first.");
    return;
  }

  socket.emit("get-invite-link", async (res) => {
    if (!res?.ok) {
      alert(res?.error || "Failed to get invite link.");
      return;
    }

    const inviteUrl = `${window.location.origin}?room=${encodeURIComponent(
      res.roomName
    )}&invite=${encodeURIComponent(res.inviteToken)}`;

    try {
      await navigator.clipboard.writeText(inviteUrl);
      setActivity("Invite link copied to clipboard.");
      alert(`Invite link copied:\n\n${inviteUrl}`);
    } catch {
      alert(`Copy this invite link manually:\n\n${inviteUrl}`);
    }
  });
}

joinBtn.addEventListener("click", joinRoom);
copyInviteBtn.addEventListener("click", copyInviteLink);
refreshRoomsBtn.addEventListener("click", loadRooms);

roomInput.addEventListener("keydown", (e) => {
  if (e.key === "Enter") joinRoom();
});

nicknameInput.addEventListener("keydown", (e) => {
  if (e.key === "Enter") joinRoom();
});

passwordInput.addEventListener("keydown", (e) => {
  if (e.key === "Enter") joinRoom();
});

messageForm.addEventListener("submit", (e) => {
  e.preventDefault();

  const text = messageInput.value.trim();
  if (!text) return;

  socket.emit("send-message", { text }, (res) => {
    if (!res?.ok) {
      alert(res?.error || "Failed to send.");
      return;
    }
    messageInput.value = "";
    messageInput.focus();
  });
});

messageInput.addEventListener("input", () => {
  if (!currentRoom) return;

  socket.emit("typing");

  clearTimeout(typingTimer);
  typingTimer = setTimeout(() => {
    typingText.textContent = "";
  }, 1200);
});

socket.on("chat-message", (msg) => {
  addMessage({
    ...msg,
    self: msg.name === currentNickname,
  });
});

socket.on("presence-event", (evt) => {
  setActivity(`${evt.text} • ${formatTime(evt.timestamp)}`);
  loadRooms();
});

socket.on("room-users", (users) => {
  setUsers(users);
  loadRooms();
});

socket.on("typing", ({ name }) => {
  if (name === currentNickname) return;
  typingText.textContent = `${name} is typing...`;

  clearTimeout(typingTimer);
  typingTimer = setTimeout(() => {
    typingText.textContent = "";
  }, 1200);
});

preloadFromUrl();
loadRooms();
setInterval(loadRooms, 5000);