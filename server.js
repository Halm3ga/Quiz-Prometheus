const express = require("express");
const http = require("http");
const { Server } = require("socket.io");
const path = require("path");
const crypto = require("crypto");

const app = express();
app.set("trust proxy", 1);
const server = http.createServer(app);
const io = new Server(server, {
  cors: { origin: "*" },
});

const PORT = process.env.PORT || 3000;
const CODE_CHARS = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const CODE_LENGTH = 6;

/** @type {Map<string, object>} */
const lobbies = new Map();

function generateCode() {
  let code;
  do {
    code = "";
    for (let i = 0; i < CODE_LENGTH; i++) {
      code += CODE_CHARS[crypto.randomInt(0, CODE_CHARS.length)];
    }
  } while (lobbies.has(code));
  return code;
}

function sanitizeName(name) {
  return String(name || "")
    .trim()
    .slice(0, 24);
}

function getLobbyRoom(code) {
  return `lobby:${code.toUpperCase()}`;
}

function serializeLobby(lobby) {
  const activeSocketIds = new Set(io.sockets.sockets.keys());
  const connectedPlayers = Array.from(lobby.players.values()).filter(
    (p) => p.socketId && activeSocketIds.has(p.socketId)
  );
  return {
    code: lobby.code,
    teamsEnabled: lobby.teamsEnabled,
    phase: lobby.phase,
    question: lobby.question,
    players: connectedPlayers.map((p) => ({
      id: p.id,
      name: p.name,
      teamId: p.teamId,
      hasBuzzed: Boolean(p.buzzedAt),
    })),
    teams: Array.from(lobby.teams.values()),
    buzzOrder: lobby.buzzOrder,
  };
}

function broadcastLobby(code) {
  const lobby = lobbies.get(code);
  if (!lobby) return;
  io.to(getLobbyRoom(code)).emit("lobby-updated", serializeLobby(lobby));
}

function getPlayerBySocket(lobby, socketId) {
  const token = lobby.socketToPlayer?.get(socketId);
  return token ? lobby.players.get(token) : null;
}

function findLobbyBySocket(socketId) {
  for (const lobby of lobbies.values()) {
    if (lobby.quizmasterId === socketId) return lobby;
    if (lobby.socketToPlayer?.has(socketId)) return lobby;
  }
  return null;
}

function cleanupDisconnectedPlayers(lobby) {
  if (!lobby) return false;

  const activeSocketIds = new Set(io.sockets.sockets.keys());
  let changed = false;

  if (lobby.quizmasterId && !activeSocketIds.has(lobby.quizmasterId)) {
    io.to(getLobbyRoom(lobby.code)).emit("quiz-ended", {
      reason: "Quizmaster disconnected",
    });
    lobbies.delete(lobby.code);
    return true;
  }

  for (const [token, player] of Array.from(lobby.players.entries())) {
    if (!player.socketId || !activeSocketIds.has(player.socketId)) {
      lobby.players.delete(token);
      changed = true;
    }
  }

  for (const [socketId] of Array.from(lobby.socketToPlayer.entries())) {
    if (!activeSocketIds.has(socketId)) {
      lobby.socketToPlayer.delete(socketId);
      changed = true;
    }
  }

  lobby.buzzOrder = lobby.buzzOrder.filter((entry) => {
    const stillPresent = lobby.players.has(entry.playerId);
    if (!stillPresent) changed = true;
    return stillPresent;
  });

  if (changed) {
    broadcastLobby(lobby.code);
  }

  return changed;
}

function attachPlayerToLobby(lobby, socket, clientToken) {
  if (!lobby.socketToPlayer) {
    lobby.socketToPlayer = new Map();
  }

  cleanupDisconnectedPlayers(lobby);

  let player = lobby.players.get(clientToken);
  if (player?.socketId && player.socketId !== socket.id) {
    if (!io.sockets.sockets.has(player.socketId)) {
      lobby.players.delete(clientToken);
      player = null;
    } else {
      lobby.socketToPlayer.delete(player.socketId);
    }
  }

  if (!player) {
    player = {
      id: clientToken,
      socketId: socket.id,
      name: "",
      teamId: null,
      buzzedAt: null,
    };
    lobby.players.set(clientToken, player);
  } else {
    player.socketId = socket.id;
  }

  lobby.socketToPlayer.set(socket.id, clientToken);
  return player;
}

function removePlayerFromLobby(socketId) {
  const lobby = findLobbyBySocket(socketId);
  if (!lobby) return false;

  if (lobby.quizmasterId === socketId) {
    io.to(getLobbyRoom(lobby.code)).emit("quiz-ended", {
      reason: "Quizmaster disconnected",
    });
    lobbies.delete(lobby.code);
    return true;
  }

  const token = lobby.socketToPlayer?.get(socketId);
  if (!token) return false;

  lobby.socketToPlayer.delete(socketId);
  lobby.players.delete(token);
  lobby.buzzOrder = lobby.buzzOrder.filter((entry) => entry.playerId !== token);
  broadcastLobby(lobby.code);
  return true;
}

app.use(express.static(path.join(__dirname, "public")));

app.get("/api/health", (_req, res) => {
  res.json({ ok: true });
});

io.on("connection", (socket) => {
  socket.on("create-lobby", (callback) => {
    const code = generateCode();
    const lobby = {
      code,
      quizmasterId: socket.id,
      teamsEnabled: false,
      phase: "lobby",
      question: "",
      players: new Map(),
      socketToPlayer: new Map(),
      teams: new Map(),
      buzzOrder: [],
      createdAt: Date.now(),
    };
    lobbies.set(code, lobby);
    socket.join(getLobbyRoom(code));
    callback({ ok: true, lobby: serializeLobby(lobby) });
  });

  socket.on("join-lobby", ({ code, clientToken }, callback) => {
    const normalized = String(code || "")
      .trim()
      .toUpperCase();
    const token = String(clientToken || "").trim();
    const lobby = lobbies.get(normalized);

    if (!token) {
      callback({ ok: false, error: "Missing player session. Refresh and try again." });
      return;
    }

    if (!lobby) {
      callback({ ok: false, error: "Lobby not found. Check the code and try again." });
      return;
    }

    if (lobby.phase === "ended") {
      callback({ ok: false, error: "This quiz has already ended." });
      return;
    }

    if (lobby.quizmasterId === socket.id) {
      callback({ ok: false, error: "You are already the quizmaster in this lobby." });
      return;
    }

    socket.join(getLobbyRoom(normalized));
    const player = attachPlayerToLobby(lobby, socket, token);

    callback({
      ok: true,
      lobby: serializeLobby(lobby),
      playerId: player.id,
    });
    broadcastLobby(normalized);
  });

  socket.on("set-name", ({ name, teamId }, callback) => {
    const lobby = findLobbyBySocket(socket.id);
    const player = lobby ? getPlayerBySocket(lobby, socket.id) : null;
    if (!lobby || !player) {
      callback?.({ ok: false, error: "Not in a lobby as a player." });
      return;
    }

    const cleanName = sanitizeName(name);
    if (!cleanName) {
      callback?.({ ok: false, error: "Please enter a name." });
      return;
    }

    player.name = cleanName;

    if (lobby.teamsEnabled && teamId && lobby.teams.has(teamId)) {
      player.teamId = teamId;
    } else if (!lobby.teamsEnabled) {
      player.teamId = null;
    }

    callback?.({ ok: true, playerId: player.id });
    broadcastLobby(lobby.code);
  });

  socket.on("set-team", ({ teamId }, callback) => {
    const lobby = findLobbyBySocket(socket.id);
    const player = lobby ? getPlayerBySocket(lobby, socket.id) : null;
    if (!lobby || !player) {
      callback?.({ ok: false, error: "Not in a lobby as a player." });
      return;
    }

    if (!lobby.teamsEnabled) {
      callback?.({ ok: false, error: "Teams are not enabled." });
      return;
    }

    if (lobby.phase !== "lobby") {
      callback?.({ ok: false, error: "Team changes are only allowed while waiting in the lobby." });
      return;
    }

    if (!teamId || !lobby.teams.has(teamId)) {
      callback?.({ ok: false, error: "Please choose a valid team." });
      return;
    }

    player.teamId = teamId;
    callback?.({ ok: true, playerId: player.id });
    broadcastLobby(lobby.code);
  });

  socket.on("leave-lobby", (_payload, callback) => {
    removePlayerFromLobby(socket.id);
    callback?.({ ok: true });
  });

  socket.on("toggle-teams", ({ enabled }, callback) => {
    const lobby = findLobbyBySocket(socket.id);
    if (!lobby || lobby.quizmasterId !== socket.id) {
      callback?.({ ok: false, error: "Only the quizmaster can change team settings." });
      return;
    }

    if (lobby.phase !== "lobby") {
      callback?.({ ok: false, error: "Team settings can only be changed before the quiz starts." });
      return;
    }

    lobby.teamsEnabled = Boolean(enabled);
    if (!lobby.teamsEnabled) {
      lobby.teams.clear();
      for (const player of lobby.players.values()) {
        player.teamId = null;
      }
    }

    callback?.({ ok: true });
    broadcastLobby(lobby.code);
  });

  socket.on("create-team", ({ name }, callback) => {
    const lobby = findLobbyBySocket(socket.id);
    if (!lobby || lobby.quizmasterId !== socket.id) {
      callback?.({ ok: false, error: "Only the quizmaster can create teams." });
      return;
    }

    if (!lobby.teamsEnabled) {
      callback?.({ ok: false, error: "Teams are disabled." });
      return;
    }

    const teamName = sanitizeName(name);
    if (!teamName) {
      callback?.({ ok: false, error: "Enter a team name." });
      return;
    }

    const id = crypto.randomUUID();
    const colors = ["#f47321", "#111111", "#14b8a6", "#6366f1", "#ec4899", "#8b5cf6"];
    lobby.teams.set(id, {
      id,
      name: teamName,
      color: colors[lobby.teams.size % colors.length],
    });

    callback?.({ ok: true });
    broadcastLobby(lobby.code);
  });

  socket.on("start-question", ({ question }, callback) => {
    const lobby = findLobbyBySocket(socket.id);
    if (!lobby || lobby.quizmasterId !== socket.id) {
      callback?.({ ok: false, error: "Only the quizmaster can start a question." });
      return;
    }

    if (lobby.phase === "ended") {
      callback?.({ ok: false, error: "Quiz has ended." });
      return;
    }

    const unnamed = Array.from(lobby.players.values()).filter((p) => p.socketId && !p.name);
    if (unnamed.length > 0) {
      callback?.({
        ok: false,
        error: `${unnamed.length} player(s) still need to set their name.`,
      });
      return;
    }

    const connectedCount = Array.from(lobby.players.values()).filter((p) => p.socketId).length;
    if (connectedCount === 0) {
      callback?.({ ok: false, error: "At least one player must join before starting." });
      return;
    }

    if (lobby.teamsEnabled && lobby.teams.size > 0) {
      const unteamed = Array.from(lobby.players.values()).filter(
        (p) => p.socketId && p.name && !p.teamId
      );
      if (unteamed.length > 0) {
        callback?.({
          ok: false,
          error: `${unteamed.length} player(s) still need to join a team.`,
        });
        return;
      }
    }

    lobby.phase = "question";
    lobby.question = String(question || "").trim();
    lobby.buzzOrder = [];
    for (const player of lobby.players.values()) {
      player.buzzedAt = null;
    }

    callback?.({ ok: true });
    broadcastLobby(lobby.code);
  });

  socket.on("end-question", (_payload, callback) => {
    const lobby = findLobbyBySocket(socket.id);
    if (!lobby || lobby.quizmasterId !== socket.id) {
      callback?.({ ok: false, error: "Only the quizmaster can end the question phase." });
      return;
    }

    if (lobby.phase !== "question") {
      callback?.({ ok: false, error: "No active question phase." });
      return;
    }

    lobby.phase = "buzzing";
    callback?.({ ok: true });
    broadcastLobby(lobby.code);
    io.to(getLobbyRoom(lobby.code)).emit("buzzers-enabled");
  });

  socket.on("buzz", (_payload, callback) => {
    const lobby = findLobbyBySocket(socket.id);
    const player = lobby ? getPlayerBySocket(lobby, socket.id) : null;
    if (!lobby || !player) {
      callback?.({ ok: false, error: "Not in lobby." });
      return;
    }

    if (lobby.phase !== "buzzing") {
      callback?.({ ok: false, error: "Buzzers are not active." });
      return;
    }

    if (player.buzzedAt) {
      callback?.({ ok: false, error: "You already buzzed." });
      return;
    }

    player.buzzedAt = Date.now();
    const team = player.teamId ? lobby.teams.get(player.teamId) : null;
    const buzzEntry = {
      playerId: player.id,
      name: player.name,
      teamName: team?.name || null,
      teamColor: team?.color || null,
      timestamp: player.buzzedAt,
    };
    lobby.buzzOrder.push(buzzEntry);

    io.to(lobby.quizmasterId).emit("player-buzzed", buzzEntry);
    callback?.({ ok: true });
    broadcastLobby(lobby.code);
  });

  socket.on("reset-round", (_payload, callback) => {
    const lobby = findLobbyBySocket(socket.id);
    if (!lobby || lobby.quizmasterId !== socket.id) {
      callback?.({ ok: false, error: "Only the quizmaster can reset." });
      return;
    }

    lobby.phase = "lobby";
    lobby.question = "";
    lobby.buzzOrder = [];
    for (const player of lobby.players.values()) {
      player.buzzedAt = null;
    }

    callback?.({ ok: true });
    broadcastLobby(lobby.code);
  });

  socket.on("end-quiz", (_payload, callback) => {
    const lobby = findLobbyBySocket(socket.id);
    if (!lobby || lobby.quizmasterId !== socket.id) {
      callback?.({ ok: false, error: "Only the quizmaster can end the quiz." });
      return;
    }

    lobby.phase = "ended";
    callback?.({ ok: true });
    io.to(getLobbyRoom(lobby.code)).emit("quiz-ended", { reason: "Quiz ended by quizmaster" });
    broadcastLobby(lobby.code);

    setTimeout(() => {
      lobbies.delete(lobby.code);
    }, 60000);
  });

  socket.on("rejoin-quizmaster", ({ code }, callback) => {
    const normalized = String(code || "")
      .trim()
      .toUpperCase();
    const lobby = lobbies.get(normalized);

    if (!lobby) {
      callback?.({ ok: false, error: "Lobby not found." });
      return;
    }

    lobby.quizmasterId = socket.id;
    socket.join(getLobbyRoom(normalized));
    callback?.({ ok: true, lobby: serializeLobby(lobby) });
  });

  socket.on("disconnect", () => {
    removePlayerFromLobby(socket.id);
  });
});

setInterval(() => {
  for (const lobby of lobbies.values()) {
    cleanupDisconnectedPlayers(lobby);
  }
}, 10000);

server.listen(PORT, "0.0.0.0", () => {
  console.log(`Quiz Buzzer running at http://localhost:${PORT}`);
  console.log(`On your phone, use http://<your-computer-ip>:${PORT}`);
});
