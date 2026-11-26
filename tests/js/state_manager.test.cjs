'use strict';

/**
 * state_manager.js — delta-merge and selection semantics.
 *
 * The server pushes fog-filtered state updates over WebSocket; applyDelta()
 * is the only thing reconciling them with what the client renders. These
 * tests pin the merge contract (null deletes, arrays replace, objects merge
 * recursively) and the selection notification behavior so a future refactor
 * can't silently re-enter the state-change callback on a no-op clear.
 *
 * state_manager.js has one import (game_client.constants.js) and no browser
 * globals at import or construction time, so it is imported directly — no
 * DOM stubs needed.
 *
 * Run with: npm run test:js   (or: node --test tests/js/)
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const url = require('node:url');

const STATIC_DIR = path.join(__dirname, '..', '..', 'web_server', 'static');
const mod = (name) => import(url.pathToFileURL(path.join(STATIC_DIR, name)));

let modPromise = null;
function load() {
    if (!modPromise) {
        modPromise = Promise.all([mod('state_manager.js'), mod('game_client.constants.js')])
            .then(([sm, constants]) => ({
                StateManager: sm.StateManager,
                mergeDelta: sm.mergeDelta,
                legalMoveDestinations: sm.legalMoveDestinations,
                TurnPhase: constants.TurnPhase,
            }));
    }
    return modPromise;
}

test('mergeDelta deep-merges objects, replaces arrays, deletes on null', async () => {
    const { mergeDelta } = await load();
    const target = {
        turn_phase: 'MOVEMENT',
        board: { grid: [[{ cell: 1 }, { cell: 2 }]], width: 32 },
        tokens: { 7: { hp: 3, name: 'old' } },
        scores: [1, 2, 3],
        crystal: { neutral: true },
    };
    const result = mergeDelta(target, {
        turn_phase: 'ACTION',
        board: { grid: [[{ cell: 9 }]] },
        tokens: { 7: { hp: 2, name: null }, 8: { hp: 4 } },
        scores: [4, 5],
        crystal: null,
        added: 'yes',
    });

    assert.equal(result.turn_phase, 'ACTION');
    // Nested objects merge; the untouched key survives.
    assert.equal(result.board.width, 32);
    assert.deepEqual(result.board.grid, [[{ cell: 9 }]]);
    // Token fields merge per token; null deletes the key.
    assert.equal(result.tokens[7].hp, 2);
    assert.equal('name' in result.tokens[7], false);
    assert.deepEqual(result.tokens[8], { hp: 4 });
    // Arrays are replaced wholesale, never merged.
    assert.deepEqual(result.scores, [4, 5]);
    // null at the top level deletes the subtree wholesale.
    assert.equal('crystal' in result, false);
    assert.equal(result.added, 'yes');
});

test('mergeDelta replaces a non-object target with the delta', async () => {
    const { mergeDelta } = await load();
    assert.deepEqual(mergeDelta(null, { a: 1 }), { a: 1 });
    assert.equal(mergeDelta(5, { a: 1 }).a, 1);
});

test('mergeDelta never writes through the prototype-chain names', async () => {
    const { mergeDelta } = await load();
    // JSON.parse keeps "__proto__" as an ordinary own property. Merging it
    // the naive way -- target[key] = mergeDelta(target[key] || {}, value) --
    // reads Object.prototype off the target and merges the payload into it.
    const delta = JSON.parse(
        '{"__proto__": {"polluted": true}, "constructor": {"x": 1}, "prototype": {"y": 2}, "ok": 1}',
    );
    const result = mergeDelta({}, delta);
    assert.equal(Object.prototype.polluted, undefined);
    assert.equal({}.polluted, undefined);
    assert.equal(Object.hasOwn(result, '__proto__'), false);
    assert.equal(Object.hasOwn(result, 'constructor'), false);
    assert.equal(Object.hasOwn(result, 'prototype'), false);
    assert.equal(result.ok, 1);
});

test('setFullState records the perspective player and full state', async () => {
    const { StateManager, TurnPhase } = await load();
    const sm = new StateManager();
    sm.setFullState({
        game_state: {
            perspective_player_id: 'p1',
            current_turn_player_id: 'p2',
            // turn_phase deliberately absent
            tokens: { 1: { hp: 5 } },
        },
    });
    assert.equal(sm.localPlayerId, 'p1');
    assert.equal(sm.gameState.tokens[1].hp, 5);
    assert.equal(sm.turnPhase, TurnPhase.MOVEMENT, 'absent turn_phase defaults to MOVEMENT');
    assert.equal(sm.isLocalPlayerTurn(), false);
});

test('legalMoveDestinations reads a token\'s moves out of the state\'s legal_actions', async () => {
    const { StateManager, legalMoveDestinations } = await load();
    const state = {
        legal_actions: [
            { type: 'MOVE', token_id: 15, valid_destinations: [[6, 5], [7, 5]] },
            { type: 'MOVE', token_id: 16, valid_destinations: [[1, 1]] },
            { type: 'DEPLOY', health_value: 6, positions: [[0, 1]] },
            { type: 'END_TURN' },
        ],
    };
    assert.deepEqual(legalMoveDestinations(state, 15), [[6, 5], [7, 5]]);
    assert.deepEqual(legalMoveDestinations(state, 16), [[1, 1]]);
    // Not a mover in the list.
    assert.deepEqual(legalMoveDestinations(state, 99), []);
    // Not this player's turn (the server sends no list), a state from
    // before the field existed, and a malformed entry all read as "no moves".
    assert.deepEqual(legalMoveDestinations({ tokens: {} }, 15), []);
    assert.deepEqual(legalMoveDestinations(null, 15), []);
    assert.deepEqual(legalMoveDestinations({ legal_actions: [{ type: 'MOVE', token_id: 15 }] }, 15), []);

    // The manager method reads the stored state.
    const sm = new StateManager();
    sm.setFullState({ game_state: state });
    assert.deepEqual(sm.legalMoveDestinations(15), [[6, 5], [7, 5]]);
});

test('applyDelta merges into the stored state and deletes with null', async () => {
    const { StateManager } = await load();
    const sm = new StateManager();
    // Delta before the first full state must not throw or create state.
    sm.applyDelta({ tokens: { 1: { hp: 1 } } });
    assert.equal(sm.gameState, null);

    sm.setFullState({ game_state: { perspective_player_id: 'me', current_turn_player_id: 'me', turn_phase: 'MOVEMENT', tokens: { 1: { hp: 5 }, 2: { hp: 6 } } } });
    sm.applyDelta({ tokens: { 1: { hp: 4 }, 2: null }, turn_phase: 'ACTION' });
    assert.equal(sm.gameState.tokens[1].hp, 4);
    assert.equal('2' in sm.gameState.tokens, false, 'null removes the token from the map');
    assert.equal(sm.turnPhase, 'ACTION');
});

test('clearSelection only notifies when something was selected', async () => {
    const { StateManager } = await load();
    const sm = new StateManager();
    let calls = 0;
    sm.setChangeCallback(() => { calls += 1; });

    sm.clearSelection(); // nothing selected — must not notify
    assert.equal(calls, 0);

    sm.setSelectedToken(42, new Set(['3', '4']));
    assert.equal(calls, 1);
    sm.clearSelection();
    assert.equal(calls, 2);
    sm.clearSelection(); // already empty — must not notify again
    assert.equal(calls, 2);
});

test('isLocalPlayerTurn reflects the stored state', async () => {
    const { StateManager } = await load();
    const sm = new StateManager();
    assert.equal(sm.isLocalPlayerTurn(), false, 'no state yet');
    sm.setFullState({ game_state: { perspective_player_id: 'me', current_turn_player_id: 'me' } });
    assert.equal(sm.isLocalPlayerTurn(), true);
    sm.applyDelta({ current_turn_player_id: 'opponent' });
    assert.equal(sm.isLocalPlayerTurn(), false);
});

test('getToken looks tokens up by id from the stored map', async () => {
    const { StateManager } = await load();
    const sm = new StateManager();
    assert.equal(sm.getToken(1), undefined, 'no state yet');
    sm.setFullState({ game_state: { tokens: { 3: { owner: 'me' } } } });
    assert.equal(sm.getToken(3).owner, 'me');
    assert.equal(sm.getToken(9), undefined);
});
