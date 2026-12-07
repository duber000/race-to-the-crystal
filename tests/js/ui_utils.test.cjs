'use strict';

/**
 * ui.utils.js — action-error humanizing.
 *
 * The server reports a rejected action as a wire string for logs and API
 * clients ("MOVE_FAILED: not_in_range | from=(1,2) | to=(9,9)", or
 * "CANNOT MOVE: not_in_range" through the shared error formatter). The web
 * client shows the player a sentence instead. These tests pin both wire
 * shapes, the per-action phase messages, and the pass-through fallback so a
 * new reason code never silently renders as a blank or "undefined".
 *
 * ui.utils.js has no imports and no browser globals at import time, so it is
 * imported directly — no DOM stubs needed.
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
        modPromise = mod('ui.utils.js').then((m) => m.UIUtils);
    }
    return modPromise;
}

test('humanizeActionError reads the <ACTION>_FAILED: <reason> wire shape', async () => {
    const UIUtils = await load();
    assert.equal(
        UIUtils.humanizeActionError('MOVE_FAILED: invalid_destination | dest=(9,9) | token_pos=(1,2) | range=2 | valid_count=0'),
        "That token can't move there.",
    );
    assert.equal(
        UIUtils.humanizeActionError('ATTACK_FAILED: friendly_fire | defender_id=7 | hint=Cannot attack own tokens'),
        "You can't attack your own token.",
    );
    assert.equal(
        UIUtils.humanizeActionError('DEPLOY_FAILED: cell_occupied | pos=(3,4)'),
        'That cell is occupied.',
    );
});

test('humanizeActionError reads the CANNOT <ACTION>: <reason> formatter shape', async () => {
    const UIUtils = await load();
    assert.equal(UIUtils.humanizeActionError('CANNOT ATTACK: not_adjacent'), "That target isn't adjacent.");
    assert.equal(UIUtils.humanizeActionError('CANNOT MOVE: not_in_range'), "That's out of range.");
});

test('humanizeActionError prefers the per-action wrong-phase wording', async () => {
    const UIUtils = await load();
    assert.equal(
        UIUtils.humanizeActionError('MOVE_FAILED: wrong_phase | current=ACTION | required=MOVEMENT'),
        'You can only move during the movement phase.',
    );
    assert.equal(
        UIUtils.humanizeActionError('ATTACK_FAILED: wrong_phase | current=MOVEMENT | required=ACTION'),
        'You can only attack during the action phase.',
    );
    // A wrong phase on an action without specific wording still reads as one.
    assert.equal(
        UIUtils.humanizeActionError('END_TURN_FAILED: wrong_phase | current=MOVEMENT'),
        "You can't do that in this phase.",
    );
});

test('humanizeActionError covers the generic action gatekeepers', async () => {
    const UIUtils = await load();
    assert.equal(UIUtils.humanizeActionError('ACTION_FAILED: not_your_turn | current_player=player_1 | you=player_0'), "It's not your turn.");
    assert.equal(UIUtils.humanizeActionError('ACTION_FAILED: wrong_game_phase | current=SETUP | required=PLAYING'), "The game isn't running.");
    assert.equal(UIUtils.humanizeActionError('MOVE_FAILED: token_dead | token_id=4'), 'That token has been destroyed.');
    assert.equal(UIUtils.humanizeActionError('ATTACK_FAILED: not_owner | token_id=4 | owner=player_1'), "That token isn't yours.");
    assert.equal(UIUtils.humanizeActionError('DEPLOY_FAILED: no_reserve | health=10'), 'You have no tokens of that strength left.');
});

test('humanizeActionError covers the server-prefixed rejections', async () => {
    const UIUtils = await load();
    assert.equal(UIUtils.humanizeActionError('rate limit exceeded'), 'Too many actions at once. Wait a moment and try again.');
    assert.equal(UIUtils.humanizeActionError('unknown action type'), "The server didn't recognise that action.");
    assert.equal(UIUtils.humanizeActionError('validation failed: MOVE requires token_id'), 'The action was rejected. Try again.');
    assert.equal(UIUtils.humanizeActionError('Cannot end turn: Invalid phase (MOVEMENT)'), "You can't end the turn right now.");
});

test('humanizeActionError passes unknown text through and never renders empty', async () => {
    const UIUtils = await load();
    assert.equal(UIUtils.humanizeActionError('Not connected'), 'Not connected');
    assert.equal(UIUtils.humanizeActionError('Something new the server says'), 'Something new the server says');
    assert.equal(UIUtils.humanizeActionError(''), 'That action was rejected.');
    assert.equal(UIUtils.humanizeActionError(undefined), 'That action was rejected.');
    assert.equal(UIUtils.humanizeActionError(null), 'That action was rejected.');
});
