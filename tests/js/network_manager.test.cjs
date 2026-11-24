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
