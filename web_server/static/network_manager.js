/**
 * NetworkManager - Network communication, lobby, and message handling
 * 
 * Refactored version with extracted message handlers to reduce complexity
 *
 * Handles WebSocket communication with the game server.
 * Features:
 * - Robust state synchronization with version tracking
 * - Parallel state update queue (preventing race conditions)
 * - Lobby and game action management
 */

import { STATE } from './game_client.constants.js';
import { mergeDelta } from './state_manager.js';

// Acknowledgements that establish which game the client is in. They name the
// *new* game, so they must pass the stale-frame check even while the client
// is still recorded as being in the previous one.
const GAME_ESTABLISHING_TYPES = new Set([
  "CREATE_GAME",
  "lobby_joined",
  "JOIN_GAME",
  "SPECTATE_ACK",
  "spectate_ack",
]);

class NetworkManager {
  constructor() {
    this.websocket = null;
    this.playerName = null;
    this.playerId = null;
    this.currentGameId = null;
    this.currentLobby = null;
    this.isHost = false;
    this.isReady = false;
    this.availableGames = [];
    this.connectionState = STATE.DISCONNECTED;

    this.eventHandlers = new Map();

    // State update tracking for race condition prevention
    this.lastStateVersion = null; // Track last processed state version
    this.stateUpdateLock = false; // Prevent concurrent state processing
    this.stateUpdateQueue = [];

    // Event stream tracking. The server stamps every event with a
    // per-session sequence number, so a gap in the stream is detectable.
    this.lastEventSeq = 0;
  }

  /**
   * Handle an EVENT frame from the server.
   *
   * The frame carries the session sequence number and the event itself.
   * Events are feedback (sound, animation, camera), never state — the
   * authoritative state always arrives as a FULL_STATE — so a dropped
   * event costs a bit of polish, not correctness.
   *
   * @param {Object} data - { type, game_id, seq, event }
   * @private
   */
  _handleEvent(data) {
    const event = data.event;
    if (!event || !event.type) {
      return;
    }

    const seq = typeof data.seq === "number" ? data.seq : null;
    if (seq !== null) {
      if (seq <= this.lastEventSeq) {
        // Duplicate or out-of-order frame — ignore it.
        return;
      }
      if (seq > this.lastEventSeq + 1) {
        // A gap: some events were lost. The next FULL_STATE repairs the
        // state, so ask for a resync to also repair the event counter.
        console.warn(
          `⚠ Event stream gap: expected seq ${this.lastEventSeq + 1}, got ${seq}`,
        );
        this.requestStateResync();
      }
      this.lastEventSeq = seq;
    }

    console.log(`✓ Event received: ${event.type}`);
    this.emit(event.type.toLowerCase(), event);
  }

  /**
   * Ask the server to resend the current state.
   *
   * The response also carries the server's event sequence number, which
   * repairs this client's event counter.
   */
  requestStateResync() {
    if (!this.currentGameId) {
      return;
    }
    this.send({
      type: "RESYNC_STATE",
      game_id: this.currentGameId,
      player_id: this.playerId,
    });
  }

  /**
   * Handle FULL_STATE message with idempotent processing and queue management.
   * @param {Object} data - Full state data from server
   * @private
   */
  _handleFullState(data) {
    // The WebSocket is the state path, always. The state is per-player
    // (fog of war), so state only ever arrives from the server as a
    // FULL_STATE over the socket.
    console.log("✓ Processing FULL_STATE");

    // The server's event sequence number is authoritative: adopt it so a
    // resync also repairs the event counter.
    if (typeof data.event_seq === "number") {
      this.lastEventSeq = data.event_seq;
    }
    
    // Check for duplicate state (idempotent processing)
    const stateVersion = data.version || data.timestamp || null;
    if (stateVersion && this.lastStateVersion && stateVersion === this.lastStateVersion) {
      console.log("⚠ Duplicate FULL_STATE detected, skipping (idempotent)");
      return;
    }
    
    // Set lock to prevent concurrent processing
    if (this.stateUpdateLock) {
      console.log("⚠ State update already processing, queuing");
      this.stateUpdateQueue.push({ source: "websocket", data });
      return;
    }
    
    this.stateUpdateLock = true;
    this.emit("full_state", data);
    
    // Update last processed version
    if (stateVersion) {
      this.lastStateVersion = stateVersion;
    }
    
    // If we were in GAME_STARTING state, transition to IN_GAME
    if (this.connectionState === STATE.GAME_STARTING) {
      this.connectionState = STATE.IN_GAME;
      console.log("✓ Transitioned to IN_GAME state - game actions now enabled");
    }
    
    this.stateUpdateLock = false;
    
    // Process queued updates
    this._processStateQueue();
  }

  /**
   * Handle STATE_UPDATE message by merging delta into local state.
   * @param {Object} data - Delta update data from server
   * @private
   */
  _handleStateUpdate(data) {
    console.log("✓ Processing STATE_UPDATE");
    this.emit("state_update", data);
  }

  /**
   * Recursively merge a delta into a base object.
   * Delegates to the shared mergeDelta utility from state_manager.js.
   * @param {Object} base - The object to update
   * @param {Object} delta - The changes to apply
   * @returns {Object} The updated object
   * @private
   */
  _mergeDelta(base, delta) {
    return mergeDelta(base || {}, delta || {});
  }

  /**
   * Process queued state updates sequentially.
   * @private
   */
  _processStateQueue() {
    if (this.stateUpdateQueue.length === 0) return;
    
    const next = this.stateUpdateQueue.shift();
    console.log(`Processing queued state update from ${next.source}`);

    if (next.source === "websocket") {
      this._handleFullState(next.data);
    }
    
    // Recursively process remaining queue
    if (this.stateUpdateQueue.length > 0) {
      this._processStateQueue();
    }
  }

  on(event, handler) {
    if (!this.eventHandlers.has(event)) {
      this.eventHandlers.set(event, []);
    }
    this.eventHandlers.get(event).push(handler);
  }

  off(event, handler) {
    if (this.eventHandlers.has(event)) {
      const handlers = this.eventHandlers.get(event);
      const index = handlers.indexOf(handler);
      if (index > -1) {
        handlers.splice(index, 1);
      }
    }
  }

  emit(event, data) {
    if (this.eventHandlers.has(event)) {
      this.eventHandlers.get(event).forEach((handler) => handler(data));
    }
  }

  connect(host, port, playerName) {
    // A socket left over from an earlier connection must not act on this
    // one. Its handlers are bound to this manager, so a late onclose would
    // run handleDisconnect and wipe the new connection's state, and its
    // onmessage would feed the old session's frames into the new one.
    // Detach them and close it. The session it was carrying goes with it:
    // the new connection is a new client as far as the server knows.
    if (this.websocket) {
      this.websocket.onopen = null;
      this.websocket.onmessage = null;
      this.websocket.onerror = null;
      this.websocket.onclose = null;
      this.websocket.close();
      this.websocket = null;
      this.resetSessionState();
    }
    this.playerName = playerName;
    this.emit("connecting");

    // Use wss:// for HTTPS pages, ws:// for HTTP
    const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const wsUrl = `${protocol}//${host}:${port}/ws`;
    console.log(`Connecting to ${wsUrl}...`);

    this.websocket = new WebSocket(wsUrl);

    this.websocket.onopen = () => {
      console.log("✓ WebSocket connected");
      this.connectionState = STATE.CONNECTING;
      this.send({
        type: "CONNECT",
        player_name: this.playerName,
        client_type: "WEB_BROWSER",
      });
    };

    this.websocket.onmessage = (event) => {
      try {
        const data = JSON.parse(event.data);
        this.handleMessage(data);
      } catch (error) {
        console.error("Error parsing message:", error);
      }
    };

    this.websocket.onerror = (error) => {
      console.error("WebSocket error:", error);
      this.emit("error", { message: "Connection failed" });
      this.connectionState = STATE.DISCONNECTED;
    };

    this.websocket.onclose = () => {
      console.log("WebSocket disconnected");
      this.handleDisconnect();
    };
  }

  handleDisconnect() {
    this.resetSessionState();
    this.emit("disconnect");
  }

  /**
   * Everything that belongs to one connection. A disconnect clears it, and
   * so does connect() when it retires an earlier socket (silently: a
   * reconnect must not look like a disconnect to the UI).
   *
   * lastEventSeq is part of it. The sequence is per session, so behind the
   * previous game's counter a new game's first events were dropped as
   * already seen.
   */
  resetSessionState() {
    this.playerId = null;
    this.currentGameId = null;
    this.currentLobby = null;
    this.isHost = false;
    this.isReady = false;
    this.availableGames = [];
    this.connectionState = STATE.DISCONNECTED;
    // Reset state sync fields so a fresh connection starts clean
    this.lastStateVersion = null;
    this.stateUpdateLock = false;
    this.stateUpdateQueue = [];
    this.lastEventSeq = 0;
  }

  disconnect() {
    if (this.websocket) {
      this.websocket.close();
    }
  }

  send(message) {
    if (this.websocket && this.websocket.readyState === WebSocket.OPEN) {
      this.websocket.send(JSON.stringify(message));
      console.log("Sent:", message.type);
    } else {
      const state = this.websocket ? this.websocket.readyState : "null";
      const stateNames = ["CONNECTING", "OPEN", "CLOSING", "CLOSED"];
      const stateName = this.websocket
        ? stateNames[this.websocket.readyState]
        : "null";
      console.error(
        `WebSocket not connected! Current state: ${state} (${stateName})`,
      );
      console.error(`Connection state: ${this.connectionState}`);
    }
  }

  /**
   * The game a frame belongs to, or null when the frame is not game-scoped.
   * Lobby frames nest the id under `lobby`; everything else puts it at the
   * top level.
   */
  frameGameId(data) {
    if (typeof data.game_id === "string" && data.game_id) {
      return data.game_id;
    }
    if (data.lobby && typeof data.lobby.game_id === "string") {
      return data.lobby.game_id;
    }
    return null;
  }

  /**
   * True when a game-scoped frame names a game other than the one the client
   * is in.
   *
   * The server detaches a player who leaves, but a frame already in flight —
   * or one arriving on an old socket — would otherwise be applied to the
   * lobby or board the player just moved to. Frames without a game id, and
   * the acknowledgements that establish the current game, always pass; so do
   * all frames while the client is in no game (a reconnect's first
   * FULL_STATE arrives that way).
   */
  isStaleGameFrame(data) {
    if (!this.currentGameId) {
      return false;
    }
    if (GAME_ESTABLISHING_TYPES.has(data.type)) {
      return false;
    }
    const gameId = this.frameGameId(data);
    return gameId !== null && gameId !== this.currentGameId;
  }

  handleMessage(data) {
    console.log("Received message:", data.type);

    if (this.isStaleGameFrame(data)) {
      console.log(
        `Ignoring ${data.type} for game ${this.frameGameId(data)}; in game ${this.currentGameId}`,
      );
      return;
    }

    // Extract message handling to separate methods
    switch (data.type) {
      case "connected":
      case "CONNECT_ACK":
        this.handleConnected(data);
        break;
      
      case "game_list":
      case "GAME_LIST":
        this.handleGameList(data);
        break;
      
      case "CREATE_GAME":
      case "lobby_joined":
        this.handleLobbyJoined(data);
        break;
      
      case "JOIN_GAME":
        this.handleJoinGame(data);
        break;
      
      case "PLAYER_JOINED":
      case "PLAYER_LEFT":
      case "PLAYER_DISCONNECTED":
      case "PLAYER_RECONNECTED":
      case "LOBBY_UPDATE":
      case "lobby_updated":
        this.handleLobbyUpdated(data);
        break;
      
      case "READY":
        this.handleReadyStatus(data);
        break;
      
      case "START_GAME":
      case "game_starting":
        this.handleGameStarting(data);
        break;
      
      case "FULL_STATE":
      case "full_state":
        this._handleFullState(data);
        break;

      case "EVENT":
      case "event":
        this._handleEvent(data);
        break;

      case "GAME_WON":
      case "game_won":
        this.handleGameWon(data);
        break;

      case "STATE_UPDATE":
      case "state_update":
        this._handleStateUpdate(data.data || data);
        break;
      
      case "ERROR":
      case "error":
        this.handleServerError(data);
        break;
      
      case "INVALID_ACTION":
      case "invalid_action":
        this.handleInvalidAction(data);
        break;
      
      case "LEAVE_GAME":
      case "lobby_left":
        this.handleLeaveGame(data);
        break;

      case "SPECTATE_ACK":
      case "spectate_ack":
        this.handleSpectateAck(data);
        break;
      
      default:
        this.handleUnknownMessage(data);
    }
  }

  // Extracted message handler methods
  handleConnected(data) {
    this.playerId = data.player_id || data.playerId;
    console.log(`✓ Connected as ${this.playerName} (ID: ${this.playerId})`);
    this.connectionState = STATE.CONNECTED;
    this.emit("connected", { playerId: this.playerId });
  }

  handleGameList(data) {
    this.availableGames = data.games || [];
    console.log(`Received ${this.availableGames.length} games`);
    this.emit("game_list", { games: this.availableGames });
  }

  handleLobbyJoined(data) {
    console.log("Game created/joined:", data.game_id);
    this.currentGameId = data.game_id;
    const rawLobby = data.lobby || data;
    this.currentLobby = {
      game_id: rawLobby.game_id,
      game_name: rawLobby.game_name,
      host_player_id: rawLobby.host_player_id || rawLobby.host_id,
      players: rawLobby.players || [],
      max_players: rawLobby.max_players || 4,
      status: rawLobby.status,
    };
    this.isHost = this.playerId === this.currentLobby.host_player_id;

    // Sync local ready state with server
    const myPlayerInLobby = this.currentLobby.players.find(
      (p) => p.player_id === this.playerId,
    );
    if (myPlayerInLobby) {
      this.isReady = myPlayerInLobby.is_ready;
    }

    this.connectionState = STATE.IN_LOBBY;
    this.emit("lobby_joined", { lobby: this.currentLobby, isHost: this.isHost });
  }

  handleJoinGame(data) {
    console.log("Joined game:", data.game_id);
    this.currentGameId = data.game_id;
    this.currentLobby = {
      game_id: data.game_id,
      game_name: data.game_name,
      host_player_id: data.host_player_id,
      players: data.players || [],
      max_players: data.max_players,
      status: data.status,
    };
    this.isHost = this.playerId === data.host_player_id;

    const myPlayerInJoin = this.currentLobby.players.find(
      (p) => p.player_id === this.playerId,
    );
    if (myPlayerInJoin) {
      this.isReady = myPlayerInJoin.is_ready;
    }

    this.connectionState = STATE.IN_LOBBY;
    this.emit("lobby_joined", {
      lobby: this.currentLobby,
      isHost: this.isHost,
    });
  }

  handleLobbyUpdated(data) {
    console.log(`Lobby update: ${data.type}`);
    if (data.lobby) {
      // Who the host was before this update. The frame names the player who
      // left and the lobby's *new* host, so comparing the two after the
      // update below can never match: host_left never fired.
      const previousLobby = this.currentLobby;
      const previousHostId = previousLobby
        ? previousLobby.host_player_id || previousLobby.host_id || null
        : null;
      this.currentLobby = {
        game_id: data.lobby.game_id,
        game_name: data.lobby.game_name,
        host_player_id: data.lobby.host_player_id || data.lobby.host_id,
        players: data.lobby.players || [],
        max_players: data.lobby.max_players || 4,
        status: data.lobby.status,
      };
      this.isHost = this.playerId === this.currentLobby.host_player_id;
      this.emit("lobby_updated", { lobby: this.currentLobby, isHost: this.isHost });

      // A host who drops their socket leaves the lobby the same way (the
      // server reassigns the seat), so both frames count.
      const leaver = data.player_id || null;
      const someoneLeft =
        data.type === "PLAYER_LEFT" || data.type === "PLAYER_DISCONNECTED";
      if (someoneLeft && leaver && leaver === previousHostId) {
        this.emit("host_left");
      }
    }
  }

  handleReadyStatus(data) {
    console.log("Ready status updated:", data);
    if (data.lobby && data.lobby.players) {
      this.currentLobby.players = data.lobby.players;

      // Sync local ready state with server
      const myPlayer = data.lobby.players.find(
        (p) => p.player_id === this.playerId,
      );
      if (myPlayer) {
        this.isReady = myPlayer.is_ready;
      }

      this.emit("lobby_updated", { lobby: this.currentLobby, isHost: this.isHost });
    }
  }

  handleGameStarting(data) {
    console.log("Game starting!");
    // Only update state if not already in game (FULL_STATE may have already arrived)
    if (this.connectionState !== STATE.IN_GAME) {
      this.connectionState = STATE.GAME_STARTING;
      this.emit("game_starting");
      console.log("State set to GAME_STARTING");
    } else {
      console.log("Already IN_GAME, ignoring START_GAME state change");
    }
  }

  handleServerError(data) {
    console.error("Server error:", data.error || data.message);
    this.emit("error", { message: data.error || data.message });
  }

  handleInvalidAction(data) {
    const message = data.reason || data.message || data.error || "Invalid action";
    console.warn("Invalid action:", message);
    this.emit("invalid_action", { message });
  }

  handleLeaveGame(data) {
    this.currentLobby = null;
    this.currentGameId = null;
    this.connectionState = STATE.CONNECTED;
    this.emit("lobby_left");
  }

  /**
   * The match is over. The winner is named here, so the browser can say
   * who won rather than just playing the victory effect.
   */
  handleGameWon(data) {
    console.log(`Game won by ${data.winner_name}`);
    this.emit("game_won", {
      winner_id: data.winner_id,
      winner_name: data.winner_name,
    });
  }

  handleSpectateAck(data) {
    console.log('[Spectate] ack', data);
    this.currentGameId = data.game_id || this.currentGameId;
  }

  handleUnknownMessage(data) {
    console.warn("Unknown message type:", data.type);
    this.emit("unknown_message", data);
  }

  // ==========================================================================
  // Lobby Browser Methods
  // ==========================================================================

  requestGameList() {
    this.send({
      type: "LIST_GAMES",
      player_id: this.playerId,
    });
  }

  createGame(gameName, maxPlayers) {
    console.log(`Creating game: ${gameName}`);
    this.send({
      type: "CREATE_GAME",
      player_id: this.playerId,
      game_name: gameName,
      max_players: parseInt(maxPlayers) || 4,
    });
  }

  joinGame(gameId) {
    console.log(`Joining game: ${gameId}`);
    this.send({
      type: "JOIN_GAME",
      player_id: this.playerId,
      game_id: gameId,
    });
  }

  leaveLobby() {
    console.log("Leaving lobby...");
    this.send({
      type: "LEAVE_GAME",
      player_id: this.playerId,
      game_id: this.currentGameId,
    });
    // State transition and lobby_left event are driven by the server's LEAVE_GAME response
  }

  toggleReady() {
    this.isReady = !this.isReady;
    console.log(`Setting ready status to: ${this.isReady}`);
    this.send({
      type: "READY",
      player_id: this.playerId,
      game_id: this.currentGameId,
      ready: this.isReady,
    });
    return this.isReady;
  }

  startGame() {
    if (!this.isHost) {
      throw new Error("Only the host can start the game");
    }

    if (!this.currentLobby) return;

    const allReady = this.currentLobby.players.every((p) => p.is_ready);
    if (!allReady) {
      const notReadyPlayers = this.currentLobby.players
        .filter((p) => !p.is_ready)
        .map((p) => p.player_name)
        .join(", ");
      throw new Error(`Cannot start game! Waiting for: ${notReadyPlayers}`);
    }

    console.log("Starting game...");
    this.send({
      type: "START_GAME",
      player_id: this.playerId,
      game_id: this.currentGameId,
    });
  }

  // ==========================================================================
  // Game Actions
  // ==========================================================================

  sendAction(action) {
    if (this.connectionState !== STATE.IN_GAME) {
      console.warn("Not in game, ignoring action");
      return;
    }

    if (this.websocket && this.websocket.readyState === WebSocket.OPEN) {
      action.player_id = this.playerId;
      console.log("Sending action:", action.type);
      this.websocket.send(JSON.stringify(action));
    } else {
      console.error("WebSocket not connected");
    }
  }

  endTurn() {
    this.sendAction({ type: "END_TURN" });
  }

  deployToken(healthValue, position) {
    this.sendAction({
      type: "DEPLOY",
      health_value: healthValue,
      position: position,
    });
  }

  moveToken(tokenId, destination) {
    this.sendAction({
      type: "MOVE",
      token_id: tokenId,
      destination: destination,
    });
  }

  attackToken(attackerId, targetId) {
    this.sendAction({
      type: "ATTACK",
      attacker_id: attackerId,
      defender_id: targetId,
    });
  }

  // ==========================================================================
  // Getters
  // ==========================================================================

  getConnectionState() {
    return this.connectionState;
  }

  getCurrentLobby() {
    return this.currentLobby;
  }

  getAvailableGames() {
    return this.availableGames;
  }

  isPlayerHost() {
    return this.isHost;
  }

  isPlayerReady() {
    return this.isReady;
  }
}

export { NetworkManager };