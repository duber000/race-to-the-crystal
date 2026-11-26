'use strict';

/**
 * network_manager.js — stale-frame scoping.
 *
 * The server detaches a player who leaves a game, but a frame already in
 * flight — or one arriving on an old socket — could still be applied to the
 * lobby or board the player just moved to. handleMessage() drops any
 * game-scoped frame whose game_id names a game other than the current one.
 * These tests pin which frames pass that check (frames for the current game,
 * frames with no game id, and the acknowledgements that establish a new
 * game) and which are dropped.
 *
 * network_manager.js touches `window` only inside connect(), so it imports
 * cleanly under node with no DOM stubs.
 *
 * It also pins the per-connection state: a disconnect (and a reconnect that
 * retires an earlier socket) resets the event sequence, connect() detaches
 * the earlier socket's handlers, and host_left fires when the player who
 * left was the host. The connect() test stubs `window` and `WebSocket` for
 * its duration.
 *
 * Run with: npm run test:js   (or: node --test tests/js/)
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const url = require('node:url');

const STATIC_DIR = path.join(__dirname, '..', '..', 'web_server', 'static');

let modPromise = null;
function load() {
    if (!modPromise) {
        modPromise = import(url.pathToFileURL(path.join(STATIC_DIR, 'network_manager.js')))
            .then((nm) => ({ NetworkManager: nm.NetworkManager }));
    }
    return modPromise;
}

// A manager wired to record every frame the handlers would have applied.
async function recordingManager(currentGameId) {
    const { NetworkManager } = await load();
    const nm = new NetworkManager();
    nm.currentGameId = currentGameId;
    const applied = [];
    for (const event of ['full_state', 'state_update', 'lobby_updated', 'lobby_left', 'game_won', 'token_moved']) {
        nm.on(event, (data) => applied.push({ event, data }));
    }
    return { nm, applied };
}

test('a game-scoped frame for another game is ignored', async () => {
    const { nm, applied } = await recordingManager('game-b');
    nm.lastEventSeq = 4;

    nm.handleMessage({ type: 'FULL_STATE', game_id: 'game-a', event_seq: 9, game_state: { turn: 1 } });
    nm.handleMessage({ type: 'EVENT', game_id: 'game-a', seq: 10, event: { type: 'TOKEN_MOVED' } });
    nm.handleMessage({ type: 'PLAYER_LEFT', game_id: 'game-a', player_id: 'p', lobby: { game_id: 'game-a' } });
    nm.handleMessage({ type: 'LOBBY_UPDATE', lobby: { game_id: 'game-a', players: [] } });
    nm.handleMessage({ type: 'GAME_WON', game_id: 'game-a', winner_name: 'X' });
    nm.handleMessage({ type: 'LEAVE_GAME', game_id: 'game-a' });

    assert.deepEqual(applied, []);
    // A dropped frame must not advance the event counter either.
    assert.equal(nm.lastEventSeq, 4);
    // An old leave acknowledgement must not clear the new game.
    assert.equal(nm.currentGameId, 'game-b');
});

test('a game-scoped frame for the current game is applied', async () => {
    const { nm, applied } = await recordingManager('game-b');
    nm.lastEventSeq = 9;

    nm.handleMessage({ type: 'FULL_STATE', game_id: 'game-b', event_seq: 9, game_state: {} });
    nm.handleMessage({ type: 'EVENT', game_id: 'game-b', seq: 10, event: { type: 'TOKEN_MOVED' } });
    nm.handleMessage({ type: 'PLAYER_LEFT', game_id: 'game-b', player_id: 'p', lobby: { game_id: 'game-b', players: [] } });
    nm.handleMessage({ type: 'LEAVE_GAME', game_id: 'game-b' });

    assert.deepEqual(applied.map((a) => a.event), ['full_state', 'token_moved', 'lobby_updated', 'lobby_left']);
    assert.equal(nm.lastEventSeq, 10);
    assert.equal(nm.currentGameId, null);
});

test('frames with no game id, and frames while in no game, pass through', async () => {
    const { nm, applied } = await recordingManager('game-b');
    nm.currentLobby = { players: [] };
    nm.on('error', (data) => applied.push({ event: 'error', data }));

    nm.handleMessage({ type: 'ERROR', error: 'boom' });
    nm.handleMessage({ type: 'GAME_LIST', games: [] });
    nm.handleMessage({ type: 'READY', lobby: { players: [] } });

    // While in no game, a FULL_STATE is a reconnect's first frame: it must
    // be applied.
    nm.currentGameId = null;
    nm.handleMessage({ type: 'FULL_STATE', game_id: 'game-a', event_seq: 1, game_state: {} });

    assert.deepEqual(applied.map((a) => a.event), ['error', 'lobby_updated', 'full_state']);
});

test('acknowledgements that establish a new game pass the stale check', async () => {
    const { nm } = await recordingManager('game-a');

    nm.handleMessage({
        type: 'JOIN_GAME',
        game_id: 'game-b',
        game_name: 'B',
        host_player_id: 'p1',
        players: [{ player_id: nm.playerId, is_ready: false }],
    });
    assert.equal(nm.currentGameId, 'game-b');

    nm.handleMessage({ type: 'SPECTATE_ACK', game_id: 'game-c' });
    assert.equal(nm.currentGameId, 'game-c');
});

test('the game id is read from the nested lobby when the frame has none', async () => {
    const { nm } = await recordingManager('game-b');
    assert.equal(nm.frameGameId({ lobby: { game_id: 'game-a' } }), 'game-a');
    assert.equal(nm.frameGameId({ game_id: 'game-b', lobby: { game_id: 'game-a' } }), 'game-b');
    assert.equal(nm.frameGameId({ type: 'GAME_LIST' }), null);
    assert.equal(nm.isStaleGameFrame({ lobby: { game_id: 'game-a' } }), true);
});

// ---------------------------------------------------------------------------
// Reconnect and event-sequence state
// ---------------------------------------------------------------------------

test('a disconnect resets the event sequence, so a new game\'s early events are not dropped as seen', async () => {
    const { nm, applied } = await recordingManager('game-a');
    // The previous game got as far as event 40.
    nm.lastEventSeq = 40;

    nm.handleDisconnect();
    assert.equal(nm.lastEventSeq, 0);

    // The new game starts its sequence from 1.
    nm.currentGameId = 'game-b';
    nm.handleMessage({ type: 'EVENT', game_id: 'game-b', seq: 1, event: { type: 'TOKEN_MOVED' } });
    assert.deepEqual(applied.map((a) => a.event), ['token_moved']);
    assert.equal(nm.lastEventSeq, 1);
});

test('connect() retires an earlier socket so its late onclose cannot wipe the new connection', async () => {
    const { NetworkManager } = await load();
    const sockets = [];
    class FakeSocket {
        constructor() {
            this.readyState = 0;
            this.onopen = null;
            this.onmessage = null;
            this.onerror = null;
            this.onclose = null;
            this.closeCalls = 0;
            sockets.push(this);
        }
        close() {
            this.closeCalls++;
        }
    }
    FakeSocket.OPEN = 1;
    const savedWindow = globalThis.window;
    const savedWebSocket = globalThis.WebSocket;
    globalThis.window = { location: { protocol: 'http:' } };
    globalThis.WebSocket = FakeSocket;
    try {
        const nm = new NetworkManager();
        nm.connect('h', 8000, 'A');
        const first = sockets[0];
        assert.equal(typeof first.onclose, 'function');

        // The first connection's session, as it would be mid-game.
        nm.playerId = 'p1';
        nm.currentGameId = 'game-a';
        nm.currentLobby = { game_id: 'game-a', host_player_id: 'p1' };
        nm.lastEventSeq = 12;

        // A reconnect while the old socket is still winding down.
        nm.connect('h', 8000, 'A');
        const second = sockets[1];
        assert.notEqual(second, first);
        assert.equal(nm.websocket, second);

        // The earlier socket is closed with nothing left bound to it: a
        // browser dispatching its close event now reaches no handler.
        assert.equal(first.closeCalls, 1);
        assert.equal(first.onopen, null);
        assert.equal(first.onmessage, null);
        assert.equal(first.onerror, null);
        assert.equal(first.onclose, null);

        // The session it carried went with it; the new connection starts
        // clean, and no "disconnect" was announced on the way.
        assert.equal(nm.playerId, null);
        assert.equal(nm.currentGameId, null);
        assert.equal(nm.currentLobby, null);
        assert.equal(nm.lastEventSeq, 0);

        const announced = [];
        nm.on('disconnect', () => announced.push('disconnect'));
        nm.on('connecting', () => announced.push('connecting'));
        nm.connect('h', 8000, 'A');
        assert.deepEqual(announced, ['connecting']);
    } finally {
        globalThis.WebSocket = savedWebSocket;
        if (savedWindow === undefined) {
            delete globalThis.window;
        } else {
            globalThis.window = savedWindow;
        }
    }
});

test('host_left fires when the player who left was the host', async () => {
    const { NetworkManager } = await load();
    const nm = new NetworkManager();
    const events = [];
    nm.on('host_left', () => events.push('host_left'));
    nm.playerId = 'me';
    nm.currentLobby = {
        game_id: 'g',
        host_player_id: 'host',
        players: [{ player_id: 'host' }, { player_id: 'me' }],
    };

    // The server has already moved the host seat to us in the frame's lobby.
    nm.handleLobbyUpdated({
        type: 'PLAYER_LEFT',
        player_id: 'host',
        lobby: { game_id: 'g', host_player_id: 'me', players: [{ player_id: 'me' }], status: 'WAITING' },
    });
    assert.deepEqual(events, ['host_left']);
    assert.equal(nm.isHost, true);

    // Someone else leaving is not the host leaving.
    nm.handleLobbyUpdated({
        type: 'PLAYER_LEFT',
        player_id: 'other',
        lobby: { game_id: 'g', host_player_id: 'me', players: [{ player_id: 'me' }], status: 'WAITING' },
    });
    assert.deepEqual(events, ['host_left']);

    // A host who drops their socket has left the lobby all the same.
    nm.currentLobby = { game_id: 'g2', host_player_id: 'host', players: [] };
    nm.handleLobbyUpdated({
        type: 'PLAYER_DISCONNECTED',
        player_id: 'host',
        lobby: { game_id: 'g2', host_player_id: 'me', players: [], status: 'WAITING' },
    });
    assert.deepEqual(events, ['host_left', 'host_left']);
});
