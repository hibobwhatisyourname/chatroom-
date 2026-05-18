# ⚡ NexusChat — Real-Time Chat Rooms

A full-featured real-time chat app powered by Node.js + Socket.io with a single-file HTML frontend.

## 🚀 Quick Start

```bash
# 1. Install dependencies
npm install

# 2. Start the server
npm start

# 3. Open your browser
# http://localhost:3000
```

## ✨ Features

### 👤 Users
- Optional username (auto-generates if blank, e.g. "SwiftNova42")
- Avatar generated from initials with unique colors
- Online presence indicator

### 🏠 Rooms
- Join or create rooms with a **room code** (e.g. `NEXUS42`)
- Optional **password-protected** rooms
- Room code visible + click-to-copy in sidebar
- Fully isolated rooms (separate messages, users)
- Room creator becomes **owner/admin**

### 💬 Chat
- Real-time messaging via **WebSockets**
- Join/leave system messages
- Timestamps on every message
- Auto-scroll to latest + scroll-to-bottom button
- **Reply** to messages with quote preview
- **Edit** your own messages (double-click pencil icon)
- **Delete** messages (own or as admin)
- **Typing indicator** with animated dots
- **@mentions** highlighting
- **Markdown**: `**bold**`, `*italic*`, `` `code` ``

### 📁 Files & Media
- Send images with **inline preview**
- Send files as downloadable links
- **Drag & drop** file upload
- 25MB file size limit
- Click images to open **lightbox**

### 🎵 Background Music
- Owner sets music via **URL** or **file upload**
- **Synced playback** across all users
- Play/pause controls (owner only)
- Per-user **mute** button
- Volume slider

### 🛡️ Admin (Room Owner)
- **Kick** users
- **Ban** users (by socket)
- **Mute/unmute** users
- **Delete** any message
- **Pin** messages (shown in pin bar)
- **Slow mode** (configurable interval)
- **Clear chat** history
- **Transfer ownership**
- **Set/remove room password**

### 🎨 UI/UX
- **Single HTML file** frontend (embedded CSS + JS)
- Discord-inspired dark/light interface
- **Dark mode / light mode** toggle (persisted)
- Online users sidebar with avatars
- **Emoji picker** for messages and reactions
- **Emoji reactions** on any message (click + count)
- **Message search** (filters visible messages)
- **Pinned messages** bar with navigation
- **Toast notifications** (bottom-right)
- **Browser notifications** when tab is inactive
- **Sound notification** for new messages
- Smooth animations throughout
- Fully **responsive** (mobile + desktop)
- Drag-and-drop file upload with visual overlay
- Context menu on user click (admin actions)

## 📁 Project Structure

```
nexuschat/
├── server.js          # Main server (Express + Socket.io)
├── package.json
├── public/
│   └── index.html     # 100% single-file frontend
└── uploads/           # Uploaded files (auto-created)
```

## ⚙️ Configuration

| Variable | Default | Description |
|----------|---------|-------------|
| `PORT`   | 3000    | Server port |

```bash
PORT=8080 npm start
```

## 🔌 Socket.io Events

| Event | Direction | Description |
|-------|-----------|-------------|
| `join_room` | Client→Server | Join/create a room |
| `joined_room` | Server→Client | Room state on join |
| `send_message` | Client→Server | Send a message |
| `new_message` | Server→Client | Broadcast new message |
| `typing` | Client→Server | Typing status |
| `typing_update` | Server→Client | Broadcast typing |
| `react_message` | Client→Server | Add/remove reaction |
| `edit_message` | Client→Server | Edit own message |
| `delete_message` | Client→Server | Delete message |
| `pin_message` | Client→Server | Pin message (admin) |
| `kick_user` | Client→Server | Kick user (admin) |
| `ban_user` | Client→Server | Ban user (admin) |
| `toggle_mute` | Client→Server | Mute user (admin) |
| `toggle_slow_mode` | Client→Server | Slow mode (admin) |
| `clear_chat` | Client→Server | Clear all messages (admin) |
| `transfer_ownership` | Client→Server | Transfer ownership (admin) |
| `set_music` | Client→Server | Set room music (admin) |
| `music_control` | Client→Server | Play/pause/volume (admin) |
| `music_update` | Server→Client | Sync music state |
| `user_list` | Server→Client | Updated user list |
