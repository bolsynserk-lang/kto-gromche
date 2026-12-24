const express = require("express");
const http = require("http");
const { Server } = require("socket.io");
const path = require("path");

const app = express();
const server = http.createServer(app);
const io = new Server(server, { cors: { origin: "*" } });
app.use(express.static(path.join(__dirname, "public")));

const PORT = process.env.PORT || 3000;
const players = new Map();
let game = { state: "lobby", startedAt: null, endsAt: null, duration: 12, round: 0 };
const clamp = (n, a, b) => Math.max(a, Math.min(b, n));

function snapshot() {
  return {
    game,
    players: [...players.values()].map(p => ({
      id: p.id, name: p.name, score: Math.round(p.score),
      level: Math.round(p.level), connected: true
    })).sort((a,b) => b.score-a.score)
  };
}
function broadcast() { io.emit("state", snapshot()); }

io.on("connection", socket => {
  socket.emit("state", snapshot());

  socket.on("join", rawName => {
    if (players.size >= 100) return socket.emit("join-error", "Комната заполнена (максимум 100 участников).");
    const name = String(rawName || "").trim().slice(0, 18);
    if (!name) return socket.emit("join-error", "Введите имя.");
    if (game.state === "playing") return socket.emit("join-error", "Раунд уже идёт. Дождитесь следующего.");
    const p = { id: socket.id, name, score: 0, level: 0 };
    players.set(socket.id, p);
    socket.data.joined = true;
    socket.emit("joined", { id: socket.id });
    broadcast();
  });

  socket.on("loudness", raw => {
    const p = players.get(socket.id);
    if (!p || game.state !== "playing") return;
    // Client sends normalized RMS-based level 0..100. Smooth peaks to reduce jitter.
    const value = clamp(Number(raw) || 0, 0, 100);
    p.level = p.level * 0.35 + value * 0.65;
    p.score += Math.max(0, p.level - 60) * 0.018;
    broadcast();
  });

  socket.on("start", () => {
    if (!socket.data.host) return;
    startRound();
  });
  socket.on("reset", () => {
    if (!socket.data.host) return;
    clearTimeout(roundTimer);
    game = { ...game, state: "lobby", startedAt: null, endsAt: null };
    for (const p of players.values()) { p.score = 0; p.level = 0; }
    broadcast();
  });
  socket.on("disconnect", () => {
    players.delete(socket.id);
    broadcast();
  });
});

// Host key is generated at startup and shown in the terminal. Use it on /?host=KEY
const HOST_KEY = process.env.HOST_KEY || require("crypto").randomBytes(6).toString("hex");
console.log(`Ведущий: http://localhost:${PORT}/?host=${HOST_KEY}`);
console.log(`Ключ ведущего: ${HOST_KEY}`);

let roundTimer;
function startRound() {
  if (game.state === "playing") return;
  clearTimeout(roundTimer);
  game = { state: "playing", startedAt: Date.now(), endsAt: Date.now()+12000, duration: 12, round: game.round+1 };
  for (const p of players.values()) { p.score = 0; p.level = 0; }
  broadcast();
  roundTimer = setTimeout(() => {
    game.state = "finished";
    game.endsAt = Date.now();
    for (const p of players.values()) p.level = 0;
    broadcast();
  }, 12000);
}
io.use((socket, next) => {
  const key = socket.handshake.auth && socket.handshake.auth.hostKey;
  if (key && key === HOST_KEY) socket.data.host = true;
  next();
});
io.on("connection", socket => {
  socket.on("host-start", () => { if (socket.data.host) startRound(); });
  socket.on("host-reset", () => {
    if (!socket.data.host) return;
    clearTimeout(roundTimer);
    game = { ...game, state:"lobby", startedAt:null, endsAt:null };
    for (const p of players.values()) { p.score=0; p.level=0; }
    broadcast();
  });
});

server.listen(PORT, () => console.log(`Сервер запущен на порту ${PORT}`));
