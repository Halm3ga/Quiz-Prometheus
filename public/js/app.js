(function () {
  const socket = io({ transports: ["websocket", "polling"] });

  const screens = {
    home: document.getElementById("screen-home"),
    join: document.getElementById("screen-join"),
    playerSetup: document.getElementById("screen-player-setup"),
    playerLobby: document.getElementById("screen-player-lobby"),
    quizmaster: document.getElementById("screen-quizmaster"),
  };

  const state = {
    role: null,
    lobby: null,
    playerId: "",
    playerName: "",
    playerTeamId: "",
  };

  function showScreen(name) {
    Object.entries(screens).forEach(([key, el]) => {
      el.classList.toggle("active", key === name);
    });
  }

  function showError(el, message) {
    if (!message) {
      el.classList.add("hidden");
      el.textContent = "";
      return;
    }
    el.textContent = message;
    el.classList.remove("hidden");
  }

  function phaseLabel(phase) {
    switch (phase) {
      case "lobby":
        return "Waiting";
      case "question":
        return "Question";
      case "buzzing":
        return "Buzz!";
      case "ended":
        return "Ended";
      default:
        return phase;
    }
  }

  function getClientToken() {
    let token = sessionStorage.getItem("quizClientToken");
    if (!token) {
      token = crypto.randomUUID();
      sessionStorage.setItem("quizClientToken", token);
    }
    return token;
  }

  function joinLobby(code, callback) {
    socket.emit("join-lobby", { code, clientToken: getClientToken() }, callback);
  }

  function rejoinPlayerSession(callback) {
    const saved = loadSession();
    const code = state.lobby?.code || saved?.code;
    if (state.role !== "player" || !code) {
      callback?.(false);
      return;
    }

    joinLobby(code, (res) => {
      if (!res.ok) {
        callback?.(false, res.error);
        return;
      }

      state.role = "player";
      state.lobby = res.lobby;
      state.playerId = res.playerId;

      if (state.playerName || saved?.playerName) {
        const name = state.playerName || saved.playerName;
        const teamId = state.playerTeamId || saved?.playerTeamId || null;
        socket.emit("set-name", { name, teamId }, (nameRes) => {
          if (nameRes.ok) {
            state.playerName = name;
            state.playerId = nameRes.playerId;
            saveSession();
            callback?.(true);
          } else {
            callback?.(true);
          }
        });
      } else {
        saveSession();
        callback?.(true);
      }
    });
  }

  function saveSession() {
    sessionStorage.setItem(
      "quizSession",
      JSON.stringify({
        role: state.role,
        code: state.lobby?.code || "",
        playerName: state.playerName,
        playerTeamId: state.playerTeamId,
        playerId: state.playerId,
      })
    );
  }

  function loadSession() {
    try {
      return JSON.parse(sessionStorage.getItem("quizSession") || "null");
    } catch {
      return null;
    }
  }

  function clearSession() {
    if (state.role === "player") {
      socket.emit("leave-lobby");
    }
    sessionStorage.removeItem("quizSession");
    state.role = null;
    state.lobby = null;
    state.playerName = "";
    state.playerTeamId = "";
    state.playerId = "";
  }

  document.querySelectorAll("[data-action]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const action = btn.dataset.action;
      if (action === "go-home") {
        clearSession();
        showScreen("home");
      } else if (action === "go-quizmaster") {
        createLobby();
      } else if (action === "go-join") {
        showScreen("join");
        document.getElementById("join-code").focus();
      }
    });
  });

  document.getElementById("screen-quizmaster").addEventListener("click", () => {
    QuizAudio.resume();
  });

  function createLobby() {
    QuizAudio.resume();
    socket.emit("create-lobby", (res) => {
      if (!res.ok) return;
      state.role = "quizmaster";
      state.lobby = res.lobby;
      saveSession();
      renderQuizmaster(res.lobby);
      showScreen("quizmaster");
    });
  }

  document.getElementById("join-form").addEventListener("submit", (e) => {
    e.preventDefault();
    const code = document.getElementById("join-code").value.trim().toUpperCase();
    const errorEl = document.getElementById("join-error");
    showError(errorEl, "");

    joinLobby(code, (res) => {
      if (!res.ok) {
        showError(errorEl, res.error);
        return;
      }

      state.role = "player";
      state.lobby = res.lobby;
      state.playerId = res.playerId;
      document.getElementById("player-lobby-code").textContent = res.lobby.code;
      document.getElementById("player-name").value = state.playerName || "";
      updateTeamSelect(res.lobby);
      saveSession();
      showScreen("playerSetup");
      document.getElementById("player-name").focus();
    });
  });

  function updateTeamSelect(lobby, selectId = "player-team") {
    const wrapId = selectId === "player-team" ? "team-select-wrap" : "player-team-panel";
    const wrap = document.getElementById(wrapId);
    const select = document.getElementById(selectId);
    if (!wrap || !select) return;

    const showTeams = lobby.teamsEnabled && lobby.teams.length > 0;
    wrap.classList.toggle("hidden", !showTeams);
    select.innerHTML = '<option value="">Choose a team</option>';
    lobby.teams.forEach((team) => {
      const opt = document.createElement("option");
      opt.value = team.id;
      opt.textContent = team.name;
      select.appendChild(opt);
    });

    const me = getCurrentPlayer();
    const currentTeamId = me?.teamId || state.playerTeamId;
    if (currentTeamId) {
      select.value = currentTeamId;
    }
  }

  function submitTeamChoice(teamId) {
    const errorEl = document.getElementById("player-team-error");
    showError(errorEl, "");

    socket.emit("set-team", { teamId }, (res) => {
      if (!res.ok) {
        showError(errorEl, res.error);
        return;
      }
      state.playerTeamId = teamId;
      saveSession();
      if (state.lobby) {
        renderPlayerLobby(state.lobby);
      }
    });
  }

  document.getElementById("player-lobby-team")?.addEventListener("change", (e) => {
    const teamId = e.target.value;
    if (!teamId) return;
    submitTeamChoice(teamId);
  });

  document.getElementById("player-setup-form").addEventListener("submit", (e) => {
    e.preventDefault();
    const name = document.getElementById("player-name").value.trim();
    const teamId = document.getElementById("player-team").value;
    const errorEl = document.getElementById("player-setup-error");
    showError(errorEl, "");

    if (state.lobby?.teamsEnabled && state.lobby.teams.length > 0 && !teamId) {
      showError(errorEl, "Please choose a team.");
      return;
    }

    const submitName = () => {
      socket.emit("set-name", { name, teamId: teamId || null }, (res) => {
        if (!res.ok) {
          if (res.error === "Not in a lobby as a player.") {
            rejoinPlayerSession((ok) => {
              if (ok) {
                submitName();
                return;
              }
              showError(errorEl, "Connection lost. Rejoin the lobby with your code.");
            });
            return;
          }
          showError(errorEl, res.error);
          return;
        }
        state.playerId = res.playerId;
        state.playerName = name;
        state.playerTeamId = teamId;
        saveSession();
        renderPlayerLobby(state.lobby);
        showScreen("playerLobby");
      });
    };

    rejoinPlayerSession((ok, err) => {
      if (!ok) {
        showError(errorEl, err || "Could not connect to the lobby. Try joining again.");
        return;
      }
      submitName();
    });
  });

  document.getElementById("teams-toggle").addEventListener("change", (e) => {
    socket.emit("toggle-teams", { enabled: e.target.checked }, (res) => {
      if (!res.ok) {
        e.target.checked = !e.target.checked;
        showError(document.getElementById("qm-error"), res.error);
      }
    });
  });

  document.getElementById("create-team-form").addEventListener("submit", (e) => {
    e.preventDefault();
    const input = document.getElementById("new-team-name");
    const name = input.value.trim();
    if (!name) return;
    socket.emit("create-team", { name }, (res) => {
      if (!res.ok) {
        showError(document.getElementById("qm-error"), res.error);
        return;
      }
      input.value = "";
    });
  });

  document.getElementById("start-question-btn").addEventListener("click", () => {
    const question = document.getElementById("question-input").value;
    socket.emit("start-question", { question }, (res) => {
      if (!res.ok) {
        showError(document.getElementById("qm-error"), res.error);
      } else {
        showError(document.getElementById("qm-error"), "");
      }
    });
  });

  document.getElementById("end-question-btn").addEventListener("click", () => {
    socket.emit("end-question", {}, (res) => {
      if (!res.ok) {
        showError(document.getElementById("qm-error"), res.error);
      }
    });
  });

  document.getElementById("reset-round-btn").addEventListener("click", () => {
    socket.emit("reset-round", {}, (res) => {
      if (!res.ok) {
        showError(document.getElementById("qm-error"), res.error);
      } else {
        document.getElementById("question-input").value = "";
      }
    });
  });

  document.getElementById("end-quiz-btn").addEventListener("click", () => {
    if (!confirm("End the quiz for everyone?")) return;
    socket.emit("end-quiz", {}, (res) => {
      if (!res.ok) {
        showError(document.getElementById("qm-error"), res.error);
      }
    });
  });

  const buzzBtn = document.getElementById("buzz-btn");
  buzzBtn.addEventListener("click", () => {
    QuizAudio.resume();
    socket.emit("buzz", {}, (res) => {
      if (!res.ok) {
        document.getElementById("buzz-status").textContent = res.error;
      }
    });
  });

  socket.on("lobby-updated", (lobby) => {
    state.lobby = lobby;
    if (state.role === "quizmaster") {
      renderQuizmaster(lobby);
    } else if (state.role === "player") {
      updateTeamSelect(lobby);
      updateTeamSelect(lobby, "player-lobby-team");
      renderPlayerLobby(lobby);
    }
  });

  socket.on("buzzers-enabled", () => {
    if (state.role !== "player") return;
    const me = getCurrentPlayer();
    if (me && !me.hasBuzzed) {
      enableBuzzButton(true);
      document.getElementById("buzz-status").textContent = "Buzzers are open!";
    }
  });

  socket.on("player-buzzed", (entry) => {
    if (state.role !== "quizmaster") return;
    QuizAudio.playBuzzAlert();
    if ("vibrate" in navigator) {
      navigator.vibrate([80, 40, 80]);
    }
    const list = document.getElementById("buzz-order-list");
    if (list.querySelector(".empty-state")) {
      list.innerHTML = "";
    }
  });

  socket.on("quiz-ended", () => {
    if (state.role === "player") {
      document.getElementById("player-wait-panel").classList.add("hidden");
      document.getElementById("player-question-panel").classList.add("hidden");
      document.getElementById("player-buzz-panel").classList.add("hidden");
      document.getElementById("player-buzzed-panel").classList.add("hidden");
      document.getElementById("player-ended-panel").classList.remove("hidden");
      const pill = document.getElementById("player-phase-pill");
      pill.textContent = "Ended";
      pill.className = "pill";
    } else if (state.role === "quizmaster") {
      alert("Quiz ended.");
      clearSession();
      showScreen("home");
    }
  });

  function getJoinUrl(code) {
    const url = new URL(window.location.origin);
    url.pathname = "/";
    url.searchParams.set("join", code);
    return url.toString();
  }

  function updateJoinQr(code) {
    const joinUrl = getJoinUrl(code);
    const linkInput = document.getElementById("join-link");
    if (linkInput) linkInput.value = joinUrl;

    const qrContainer = document.getElementById("join-qr");
    if (!qrContainer || typeof QRCode === "undefined") return;

    qrContainer.innerHTML = "";
    new QRCode(qrContainer, {
      text: joinUrl,
      width: 180,
      height: 180,
      colorDark: "#111111",
      colorLight: "#ffffff",
      correctLevel: QRCode.CorrectLevel.H,
    });
  }

  document.getElementById("copy-link-btn")?.addEventListener("click", async () => {
    const linkInput = document.getElementById("join-link");
    if (!linkInput?.value) return;
    try {
      await navigator.clipboard.writeText(linkInput.value);
      const btn = document.getElementById("copy-link-btn");
      const original = btn.textContent;
      btn.textContent = "Copied!";
      setTimeout(() => {
        btn.textContent = original;
      }, 1500);
    } catch {
      linkInput.select();
      document.execCommand("copy");
    }
  });

  function renderQuizmaster(lobby) {
    document.getElementById("qm-code").textContent = lobby.code;
    updateJoinQr(lobby.code);
    document.getElementById("player-count").textContent = lobby.players.length;

    const teamsToggle = document.getElementById("teams-toggle");
    teamsToggle.checked = lobby.teamsEnabled;
    teamsToggle.disabled = lobby.phase !== "lobby";
    document.getElementById("teams-admin").classList.toggle("hidden", !lobby.teamsEnabled);

    const teamsList = document.getElementById("teams-list");
    teamsList.innerHTML = "";
    lobby.teams.forEach((team) => {
      const li = document.createElement("li");
      li.className = "chip";
      li.style.background = `${team.color}33`;
      li.style.color = team.color;
      li.textContent = team.name;
      teamsList.appendChild(li);
    });

    const playersList = document.getElementById("players-list");
    playersList.innerHTML = "";
    if (lobby.players.length === 0) {
      const li = document.createElement("li");
      li.innerHTML = '<span class="muted">Waiting for players to join…</span>';
      playersList.appendChild(li);
    } else {
      lobby.players.forEach((player) => {
        const li = document.createElement("li");
        const team = lobby.teams.find((t) => t.id === player.teamId);
        li.innerHTML = `
          <div class="player-meta">
            <strong>${player.name || "Setting name…"}</strong>
            ${team ? `<span class="muted small">${team.name}</span>` : ""}
          </div>
          ${player.hasBuzzed ? '<span class="pill buzz">Buzzed</span>' : ""}
        `;
        playersList.appendChild(li);
      });
    }

    const startBtn = document.getElementById("start-question-btn");
    const endBtn = document.getElementById("end-question-btn");
    const resetBtn = document.getElementById("reset-round-btn");
    const questionInput = document.getElementById("question-input");
    const status = document.getElementById("qm-phase-status");

    startBtn.classList.toggle("hidden", lobby.phase !== "lobby");
    endBtn.classList.toggle("hidden", lobby.phase !== "question");
    resetBtn.classList.toggle("hidden", lobby.phase !== "buzzing");
    questionInput.disabled = lobby.phase !== "lobby";

    if (lobby.phase === "lobby") {
      status.textContent = "Ready for the next question.";
    } else if (lobby.phase === "question") {
      status.textContent = "Question phase — ask out loud or show the typed question, then open buzzers.";
    } else if (lobby.phase === "buzzing") {
      status.textContent = "Buzzers are open. Tap “Next round” when ready.";
    }

    const buzzList = document.getElementById("buzz-order-list");
    buzzList.innerHTML = "";
    if (lobby.buzzOrder.length === 0) {
      const li = document.createElement("li");
      li.className = "muted empty-state";
      li.textContent = "No buzzes yet";
      buzzList.appendChild(li);
    } else {
      lobby.buzzOrder.forEach((entry, index) => {
        const li = document.createElement("li");
        if (entry.teamName) {
          li.innerHTML = `
            <span class="rank">#${index + 1}</span>
            <span class="team-buzz-chip" style="background:${entry.teamColor || "#f47321"}22;color:${entry.teamColor || "#f47321"}">${entry.teamName}</span>
            <strong>${entry.name}</strong>
          `;
        } else {
          li.innerHTML = `
            <span class="rank">#${index + 1}</span>
            <strong>${entry.name}</strong>
          `;
        }
        buzzList.appendChild(li);
      });
    }
  }

  function enableBuzzButton(enabled) {
    buzzBtn.disabled = !enabled;
  }

  function getCurrentPlayer() {
    return state.lobby?.players?.find((p) => p.id === state.playerId);
  }

  function renderPlayerLobby(lobby) {
    document.getElementById("player-wait-code").textContent = lobby.code;
    document.getElementById("player-display-name").textContent = state.playerName;

    const me = getCurrentPlayer();
    if (me?.teamId) {
      state.playerTeamId = me.teamId;
    }
    const team = lobby.teams.find((t) => t.id === me?.teamId);
    const teamLabel = document.getElementById("player-team-label");
    if (team) {
      teamLabel.textContent = `Team: ${team.name}`;
      teamLabel.classList.remove("hidden");
    } else {
      teamLabel.classList.add("hidden");
    }

    const pill = document.getElementById("player-phase-pill");
    pill.textContent = phaseLabel(lobby.phase);
    pill.className = "pill";
    if (lobby.phase === "buzzing") pill.classList.add("live");
    if (lobby.phase === "question") pill.classList.add("buzz");

    const waitPanel = document.getElementById("player-wait-panel");
    const questionPanel = document.getElementById("player-question-panel");
    const buzzPanel = document.getElementById("player-buzz-panel");
    const buzzedPanel = document.getElementById("player-buzzed-panel");
    const endedPanel = document.getElementById("player-ended-panel");
    const buzzStatus = document.getElementById("buzz-status");

    endedPanel.classList.add("hidden");

    const teamPanel = document.getElementById("player-team-panel");
    const showTeamPicker = lobby.teamsEnabled && lobby.teams.length > 0 && lobby.phase === "lobby";
    teamPanel?.classList.toggle("hidden", !showTeamPicker);
    if (showTeamPicker) {
      updateTeamSelect(lobby, "player-lobby-team");
    }

    if (lobby.phase === "lobby") {
      waitPanel.classList.remove("hidden");
      questionPanel.classList.add("hidden");
      buzzPanel.classList.add("hidden");
      buzzedPanel.classList.add("hidden");
    } else if (lobby.phase === "question") {
      waitPanel.classList.add("hidden");
      questionPanel.classList.remove("hidden");
      buzzPanel.classList.remove("hidden");
      buzzedPanel.classList.add("hidden");
      enableBuzzButton(false);
      buzzStatus.textContent = "Listen to the question… buzzers locked";

      const qText = document.getElementById("player-question-text");
      if (lobby.question) {
        qText.textContent = lobby.question;
      } else {
        qText.textContent = "The quizmaster is asking the question out loud.";
        qText.classList.add("muted");
      }
    } else if (lobby.phase === "buzzing") {
      waitPanel.classList.add("hidden");
      questionPanel.classList.remove("hidden");
      buzzPanel.classList.remove("hidden");

      if (me?.hasBuzzed) {
        buzzedPanel.classList.remove("hidden");
        buzzPanel.classList.add("hidden");
      } else {
        buzzedPanel.classList.add("hidden");
        enableBuzzButton(true);
        buzzStatus.textContent = "Buzzers are open!";
      }
    } else if (lobby.phase === "ended") {
      waitPanel.classList.add("hidden");
      questionPanel.classList.add("hidden");
      buzzPanel.classList.add("hidden");
      buzzedPanel.classList.add("hidden");
      endedPanel.classList.remove("hidden");
    }
  }

  socket.on("connect", () => {
    const saved = loadSession();
    if (saved?.role === "quizmaster" && saved.code) {
      socket.emit("rejoin-quizmaster", { code: saved.code }, (res) => {
        if (res.ok) {
          state.role = "quizmaster";
          state.lobby = res.lobby;
          renderQuizmaster(res.lobby);
          showScreen("quizmaster");
        }
      });
      return;
    }

    if (saved?.role === "player" && saved.code && saved.playerName) {
      state.role = "player";
      state.lobby = { code: saved.code };
      state.playerName = saved.playerName;
      state.playerTeamId = saved.playerTeamId || "";
      state.playerId = saved.playerId || "";
      rejoinPlayerSession((ok) => {
        if (ok) {
          renderPlayerLobby(state.lobby);
          showScreen("playerLobby");
        }
      });
    }
  });

  function handleJoinFromUrl() {
    const params = new URLSearchParams(window.location.search);
    const code = params.get("join")?.trim().toUpperCase();
    if (!code || code.length !== 6) return false;

    document.getElementById("join-code").value = code;
    showScreen("join");

    joinLobby(code, (res) => {
      if (!res.ok) {
        showError(document.getElementById("join-error"), res.error);
        return;
      }

      state.role = "player";
      state.lobby = res.lobby;
      state.playerId = res.playerId;
      document.getElementById("player-lobby-code").textContent = res.lobby.code;
      document.getElementById("player-name").value = "";
      updateTeamSelect(res.lobby);
      saveSession();
      showScreen("playerSetup");
      document.getElementById("player-name").focus();
    });

    return true;
  }

  if (!handleJoinFromUrl()) {
    const saved = loadSession();
    if (saved?.code) {
      if (saved.role === "quizmaster") {
        socket.emit("rejoin-quizmaster", { code: saved.code }, (res) => {
          if (res.ok) {
            state.role = "quizmaster";
            state.lobby = res.lobby;
            renderQuizmaster(res.lobby);
            showScreen("quizmaster");
          } else {
            clearSession();
          }
        });
      } else if (saved.role === "player") {
        joinLobby(saved.code, (res) => {
          if (!res.ok) {
            clearSession();
            return;
          }

          state.role = "player";
          state.lobby = res.lobby;
          state.playerId = res.playerId;

          if (saved.playerName) {
            state.playerName = saved.playerName;
            state.playerTeamId = saved.playerTeamId || "";
            socket.emit(
              "set-name",
              { name: saved.playerName, teamId: saved.playerTeamId || null },
              (nameRes) => {
                if (nameRes.ok) {
                  state.playerId = nameRes.playerId || state.playerId;
                  renderPlayerLobby(state.lobby);
                  showScreen("playerLobby");
                } else {
                  document.getElementById("player-lobby-code").textContent = res.lobby.code;
                  updateTeamSelect(res.lobby);
                  showScreen("playerSetup");
                }
              }
            );
          } else {
            document.getElementById("player-lobby-code").textContent = res.lobby.code;
            updateTeamSelect(res.lobby);
            showScreen("playerSetup");
          }
        });
      }
    }
  }
})();
