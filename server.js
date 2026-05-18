const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const multer = require('multer');
const path = require('path');
const fs = require('fs');
const { v4: uuidv4 } = require('uuid');

const app = express();
const server = http.createServer(app);
const io = new Server(server, {
  cors: { origin: '*' },
  maxHttpBufferSize: 1e8 // 100MB for file transfers
});

// ─── Storage ──────────────────────────────────────────────────────────────────
const rooms = new Map();      // roomCode → RoomState
const users = new Map();      // socketId → UserState
const bannedIPs = new Map();  // roomCode → Set of socket IDs that are banned

const UPLOAD_DIR = path.join(__dirname, 'uploads');
if (!fs.existsSync(UPLOAD_DIR)) fs.mkdirSync(UPLOAD_DIR, { recursive: true });

const MAX_MESSAGES = 500;
const MAX_FILE_SIZE = 25 * 1024 * 1024; // 25MB
const MAX_ROOM_MESSAGES_AGE_MS = 24 * 60 * 60 * 1000; // 24h optional auto-delete

// ─── Multer Setup ─────────────────────────────────────────────────────────────
const storage = multer.diskStorage({
  destination: (req, file, cb) => cb(null, UPLOAD_DIR),
  filename: (req, file, cb) => {
    const uniqueName = `${uuidv4()}${path.extname(file.originalname)}`;
    cb(null, uniqueName);
  }
});
const upload = multer({
  storage,
  limits: { fileSize: MAX_FILE_SIZE },
  fileFilter: (req, file, cb) => {
    const blocked = ['.exe', '.bat', '.sh', '.cmd', '.ps1'];
    const ext = path.extname(file.originalname).toLowerCase();
    if (blocked.includes(ext)) return cb(new Error('File type not allowed'));
    cb(null, true);
  }
});

// ─── Helper: Create Room ──────────────────────────────────────────────────────
function createRoom(code, password = '') {
  rooms.set(code, {
    code,
    password,
    ownerId: null,
    messages: [],
    pinnedMessages: [],
    users: new Map(),       // socketId → username
    mutedUsers: new Set(),  // socketId
    bannedSockets: new Set(),
    slowMode: false,
    slowModeInterval: 5000,
    lastMessageTime: new Map(), // socketId → timestamp
    music: null,            // { url, playing, time, volume }
    createdAt: Date.now()
  });
  if (!bannedIPs.has(code)) bannedIPs.set(code, new Set());
}

function getRoom(code) { return rooms.get(code); }

function getRoomPublicUsers(room) {
  return Array.from(room.users.entries()).map(([sid, name]) => ({
    id: sid,
    username: name,
    isOwner: room.ownerId === sid,
    isMuted: room.mutedUsers.has(sid)
  }));
}

function systemMsg(room, text, type = 'system') {
  const msg = {
    id: uuidv4(),
    type,
    text,
    timestamp: Date.now()
  };
  room.messages.push(msg);
  if (room.messages.length > MAX_MESSAGES) room.messages.shift();
  return msg;
}

function chatMsg(room, sender, text, extra = {}) {
  const msg = {
    id: uuidv4(),
    type: 'chat',
    senderId: sender.id,
    username: sender.username,
    text,
    timestamp: Date.now(),
    reactions: {},
    edited: false,
    deleted: false,
    replyTo: extra.replyTo || null,
    fileData: extra.fileData || null
  };
  room.messages.push(msg);
  if (room.messages.length > MAX_MESSAGES) room.messages.shift();
  return msg;
}

// ─── REST Endpoints ───────────────────────────────────────────────────────────
app.use(express.json());
app.use('/uploads', express.static(UPLOAD_DIR));
app.use(express.static(path.join(__dirname, 'public')));

// Serve the single HTML file
app.get('/', (req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

// File upload endpoint
app.post('/upload', upload.single('file'), (req, res) => {
  if (!req.file) return res.status(400).json({ error: 'No file' });
  res.json({
    filename: req.file.filename,
    originalname: req.file.originalname,
    mimetype: req.file.mimetype,
    size: req.file.size,
    url: `/uploads/${req.file.filename}`
  });
});

// ─── Socket.io ────────────────────────────────────────────────────────────────
io.on('connection', (socket) => {
  console.log(`[+] ${socket.id} connected`);

  // ── JOIN ROOM ──────────────────────────────────────────────────────────────
  socket.on('join_room', ({ roomCode, username, password }) => {
    roomCode = (roomCode || '').toUpperCase().trim();
    username = (username || '').trim() || `User${Math.floor(1000 + Math.random() * 9000)}`;

    if (!roomCode || roomCode.length < 3) {
      return socket.emit('error', { message: 'Room code must be at least 3 characters.' });
    }

    // Create room if it doesn't exist
    if (!rooms.has(roomCode)) createRoom(roomCode, '');

    const room = getRoom(roomCode);

    // Check ban
    if (room.bannedSockets.has(socket.id)) {
      return socket.emit('error', { message: 'You are banned from this room.' });
    }

    // Check password
    if (room.password && room.password !== password) {
      return socket.emit('error', { message: 'Wrong room password.' });
    }

    // Leave any previous room
    const prevUser = users.get(socket.id);
    if (prevUser && prevUser.roomCode) {
      const prevRoom = getRoom(prevUser.roomCode);
      if (prevRoom) {
        prevRoom.users.delete(socket.id);
        socket.leave(prevUser.roomCode);
        const leaveMsg = systemMsg(prevRoom, `${prevUser.username} left the room.`);
        io.to(prevUser.roomCode).emit('system_message', leaveMsg);
        io.to(prevUser.roomCode).emit('user_list', getRoomPublicUsers(prevRoom));
      }
    }

    // Join room
    socket.join(roomCode);
    room.users.set(socket.id, username);

    const isOwner = room.ownerId === null;
    if (isOwner) room.ownerId = socket.id;

    users.set(socket.id, { id: socket.id, username, roomCode });

    // Notify room
    const joinMsg = systemMsg(room, `${username} joined the room.`);
    io.to(roomCode).emit('system_message', joinMsg);

    // Send state to joining user
    socket.emit('joined_room', {
      roomCode,
      username,
      isOwner: room.ownerId === socket.id,
      messages: room.messages.filter(m => !m.deleted),
      pinnedMessages: room.pinnedMessages,
      users: getRoomPublicUsers(room),
      slowMode: room.slowMode,
      slowModeInterval: room.slowModeInterval,
      music: room.music,
      hasPassword: !!room.password
    });

    // Update user list for all
    io.to(roomCode).emit('user_list', getRoomPublicUsers(room));
  });

  // ── SEND MESSAGE ───────────────────────────────────────────────────────────
  socket.on('send_message', ({ text, replyTo, fileData }) => {
    const user = users.get(socket.id);
    if (!user) return;
    const room = getRoom(user.roomCode);
    if (!room) return;

    // Mute check
    if (room.mutedUsers.has(socket.id)) {
      return socket.emit('error', { message: 'You are muted.' });
    }

    // Slow mode check
    if (room.slowMode && room.ownerId !== socket.id) {
      const last = room.lastMessageTime.get(socket.id) || 0;
      if (Date.now() - last < room.slowModeInterval) {
        return socket.emit('error', { message: `Slow mode: wait ${Math.ceil((room.slowModeInterval - (Date.now() - last)) / 1000)}s` });
      }
    }

    if (!text?.trim() && !fileData) return;
    room.lastMessageTime.set(socket.id, Date.now());

    const msg = chatMsg(room, user, text?.trim() || '', { replyTo, fileData });
    io.to(user.roomCode).emit('new_message', msg);
  });

  // ── TYPING ─────────────────────────────────────────────────────────────────
  socket.on('typing', ({ isTyping }) => {
    const user = users.get(socket.id);
    if (!user) return;
    socket.to(user.roomCode).emit('typing_update', { userId: socket.id, username: user.username, isTyping });
  });

  // ── REACT TO MESSAGE ───────────────────────────────────────────────────────
  socket.on('react_message', ({ messageId, emoji }) => {
    const user = users.get(socket.id);
    if (!user) return;
    const room = getRoom(user.roomCode);
    if (!room) return;
    const msg = room.messages.find(m => m.id === messageId);
    if (!msg) return;

    if (!msg.reactions[emoji]) msg.reactions[emoji] = new Set();
    if (msg.reactions[emoji].has(socket.id)) {
      msg.reactions[emoji].delete(socket.id);
      if (msg.reactions[emoji].size === 0) delete msg.reactions[emoji];
    } else {
      msg.reactions[emoji].add(socket.id);
    }

    // Serialize reactions
    const serialized = {};
    for (const [e, set] of Object.entries(msg.reactions)) {
      serialized[e] = Array.from(set);
    }

    io.to(user.roomCode).emit('reaction_update', { messageId, reactions: serialized });
  });

  // ── EDIT MESSAGE ───────────────────────────────────────────────────────────
  socket.on('edit_message', ({ messageId, newText }) => {
    const user = users.get(socket.id);
    if (!user) return;
    const room = getRoom(user.roomCode);
    if (!room) return;
    const msg = room.messages.find(m => m.id === messageId);
    if (!msg || msg.senderId !== socket.id) return;
    msg.text = newText.trim();
    msg.edited = true;
    io.to(user.roomCode).emit('message_edited', { messageId, newText: msg.text });
  });

  // ── DELETE MESSAGE ─────────────────────────────────────────────────────────
  socket.on('delete_message', ({ messageId }) => {
    const user = users.get(socket.id);
    if (!user) return;
    const room = getRoom(user.roomCode);
    if (!room) return;
    const msg = room.messages.find(m => m.id === messageId);
    if (!msg) return;
    const isAdmin = room.ownerId === socket.id;
    if (msg.senderId !== socket.id && !isAdmin) return;
    msg.deleted = true;
    msg.text = 'This message was deleted.';
    io.to(user.roomCode).emit('message_deleted', { messageId });
  });

  // ── PIN MESSAGE ────────────────────────────────────────────────────────────
  socket.on('pin_message', ({ messageId }) => {
    const user = users.get(socket.id);
    if (!user) return;
    const room = getRoom(user.roomCode);
    if (!room || room.ownerId !== socket.id) return;
    const msg = room.messages.find(m => m.id === messageId);
    if (!msg) return;
    if (!room.pinnedMessages.find(p => p.id === messageId)) {
      room.pinnedMessages.push({ id: messageId, text: msg.text, username: msg.username });
    }
    const sysMsg = systemMsg(room, `📌 ${user.username} pinned a message.`);
    io.to(user.roomCode).emit('message_pinned', { pinned: room.pinnedMessages });
    io.to(user.roomCode).emit('system_message', sysMsg);
  });

  socket.on('unpin_message', ({ messageId }) => {
    const user = users.get(socket.id);
    if (!user) return;
    const room = getRoom(user.roomCode);
    if (!room || room.ownerId !== socket.id) return;
    room.pinnedMessages = room.pinnedMessages.filter(p => p.id !== messageId);
    io.to(user.roomCode).emit('message_pinned', { pinned: room.pinnedMessages });
  });

  // ── ADMIN: KICK ────────────────────────────────────────────────────────────
  socket.on('kick_user', ({ targetId }) => {
    const user = users.get(socket.id);
    if (!user) return;
    const room = getRoom(user.roomCode);
    if (!room || room.ownerId !== socket.id) return;
    const targetName = room.users.get(targetId) || 'Unknown';
    room.users.delete(targetId);
    const sysMsg = systemMsg(room, `🦵 ${targetName} was kicked by ${user.username}.`);
    io.to(user.roomCode).emit('system_message', sysMsg);
    io.to(user.roomCode).emit('user_list', getRoomPublicUsers(room));
    io.to(targetId).emit('kicked', { reason: 'You were kicked by the room admin.' });
    io.sockets.sockets.get(targetId)?.leave(user.roomCode);
    users.delete(targetId);
  });

  // ── ADMIN: BAN ─────────────────────────────────────────────────────────────
  socket.on('ban_user', ({ targetId }) => {
    const user = users.get(socket.id);
    if (!user) return;
    const room = getRoom(user.roomCode);
    if (!room || room.ownerId !== socket.id) return;
    const targetName = room.users.get(targetId) || 'Unknown';
    room.bannedSockets.add(targetId);
    room.users.delete(targetId);
    const sysMsg = systemMsg(room, `🔨 ${targetName} was banned by ${user.username}.`);
    io.to(user.roomCode).emit('system_message', sysMsg);
    io.to(user.roomCode).emit('user_list', getRoomPublicUsers(room));
    io.to(targetId).emit('kicked', { reason: 'You were banned from this room.' });
    io.sockets.sockets.get(targetId)?.leave(user.roomCode);
    users.delete(targetId);
  });

  // ── ADMIN: MUTE/UNMUTE ─────────────────────────────────────────────────────
  socket.on('toggle_mute', ({ targetId }) => {
    const user = users.get(socket.id);
    if (!user) return;
    const room = getRoom(user.roomCode);
    if (!room || room.ownerId !== socket.id) return;
    const targetName = room.users.get(targetId) || 'Unknown';
    if (room.mutedUsers.has(targetId)) {
      room.mutedUsers.delete(targetId);
      const sysMsg = systemMsg(room, `🔊 ${targetName} was unmuted by ${user.username}.`);
      io.to(user.roomCode).emit('system_message', sysMsg);
    } else {
      room.mutedUsers.add(targetId);
      const sysMsg = systemMsg(room, `🔇 ${targetName} was muted by ${user.username}.`);
      io.to(user.roomCode).emit('system_message', sysMsg);
    }
    io.to(user.roomCode).emit('user_list', getRoomPublicUsers(room));
  });

  // ── ADMIN: SLOW MODE ───────────────────────────────────────────────────────
  socket.on('toggle_slow_mode', ({ interval }) => {
    const user = users.get(socket.id);
    if (!user) return;
    const room = getRoom(user.roomCode);
    if (!room || room.ownerId !== socket.id) return;
    room.slowMode = !room.slowMode;
    if (interval) room.slowModeInterval = interval * 1000;
    const sysMsg = systemMsg(room, room.slowMode
      ? `🐢 Slow mode enabled (${room.slowModeInterval / 1000}s) by ${user.username}.`
      : `⚡ Slow mode disabled by ${user.username}.`);
    io.to(user.roomCode).emit('system_message', sysMsg);
    io.to(user.roomCode).emit('slow_mode_update', { slowMode: room.slowMode, interval: room.slowModeInterval });
  });

  // ── ADMIN: CLEAR CHAT ──────────────────────────────────────────────────────
  socket.on('clear_chat', () => {
    const user = users.get(socket.id);
    if (!user) return;
    const room = getRoom(user.roomCode);
    if (!room || room.ownerId !== socket.id) return;
    room.messages = [];
    room.pinnedMessages = [];
    const sysMsg = systemMsg(room, `🗑️ Chat cleared by ${user.username}.`);
    io.to(user.roomCode).emit('chat_cleared');
    io.to(user.roomCode).emit('system_message', sysMsg);
  });

  // ── ADMIN: TRANSFER OWNERSHIP ──────────────────────────────────────────────
  socket.on('transfer_ownership', ({ targetId }) => {
    const user = users.get(socket.id);
    if (!user) return;
    const room = getRoom(user.roomCode);
    if (!room || room.ownerId !== socket.id) return;
    const targetName = room.users.get(targetId);
    if (!targetName) return;
    room.ownerId = targetId;
    const sysMsg = systemMsg(room, `👑 ${user.username} transferred ownership to ${targetName}.`);
    io.to(user.roomCode).emit('system_message', sysMsg);
    io.to(user.roomCode).emit('user_list', getRoomPublicUsers(room));
    io.to(user.roomCode).emit('ownership_transferred', { newOwnerId: targetId });
  });

  // ── ADMIN: SET ROOM PASSWORD ───────────────────────────────────────────────
  socket.on('set_room_password', ({ password }) => {
    const user = users.get(socket.id);
    if (!user) return;
    const room = getRoom(user.roomCode);
    if (!room || room.ownerId !== socket.id) return;
    room.password = password || '';
    socket.emit('room_password_set', { hasPassword: !!room.password });
  });

  // ── MUSIC: SET ──────────────────────────────────────────────────────────────
  socket.on('set_music', ({ url, name }) => {
    const user = users.get(socket.id);
    if (!user) return;
    const room = getRoom(user.roomCode);
    if (!room || room.ownerId !== socket.id) return;
    room.music = { url, name: name || 'Music', playing: false, time: 0, volume: 0.5 };
    const sysMsg = systemMsg(room, `🎵 ${user.username} set room music: ${room.music.name}`);
    io.to(user.roomCode).emit('music_update', room.music);
    io.to(user.roomCode).emit('system_message', sysMsg);
  });

  socket.on('music_control', ({ action, time, volume }) => {
    const user = users.get(socket.id);
    if (!user) return;
    const room = getRoom(user.roomCode);
    if (!room || room.ownerId !== socket.id) return;
    if (!room.music) return;
    if (action === 'play') room.music.playing = true;
    if (action === 'pause') room.music.playing = false;
    if (action === 'seek' && time !== undefined) room.music.time = time;
    if (action === 'volume' && volume !== undefined) room.music.volume = volume;
    io.to(user.roomCode).emit('music_update', room.music);
  });

  // ── DISCONNECT ─────────────────────────────────────────────────────────────
  socket.on('disconnect', () => {
    const user = users.get(socket.id);
    if (!user) return;
    const room = getRoom(user.roomCode);
    if (room) {
      room.users.delete(socket.id);
      room.mutedUsers.delete(socket.id);
      room.lastMessageTime.delete(socket.id);
      // Transfer ownership if owner leaves
      if (room.ownerId === socket.id) {
        const remaining = Array.from(room.users.keys());
        if (remaining.length > 0) {
          room.ownerId = remaining[0];
          const newOwnerName = room.users.get(remaining[0]);
          const sysMsg = systemMsg(room, `👑 ${newOwnerName} is now the room owner.`);
          io.to(user.roomCode).emit('system_message', sysMsg);
          io.to(user.roomCode).emit('ownership_transferred', { newOwnerId: remaining[0] });
        } else {
          room.ownerId = null;
        }
      }
      const leaveMsg = systemMsg(room, `${user.username} left the room.`);
      io.to(user.roomCode).emit('system_message', leaveMsg);
      io.to(user.roomCode).emit('user_list', getRoomPublicUsers(room));
    }
    users.delete(socket.id);
    console.log(`[-] ${socket.id} disconnected`);
  });
});

// ─── Start Server ─────────────────────────────────────────────────────────────
const PORT = process.env.PORT || 3000;
server.listen(PORT, () => {
  console.log(`\n🚀 NexusChat running at http://localhost:${PORT}\n`);
});
