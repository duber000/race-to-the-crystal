/**
 * StateManager - Centralized Game State Management
 * 
 * This module handles:
 * - Storing and updating the game state
 * - Merging delta updates from SSE/WebSocket
 * - Tracking local player state (selection, control, valid moves)
 * - Coordinating updates between UI and Renderer
 */

import { GAME_PHASE, TurnPhase, STATE } from './game_client.constants.js';

/**
 * Recursive merge of delta into target object.
 * Shared utility used by both StateManager and NetworkManager.
 * - null values delete the key
 * - Arrays are replaced wholesale
 * - Objects are recursively merged
 * - Primitives are overwritten
 */
function mergeDelta(target, delta) {
    if (!delta || typeof delta !== 'object') return delta;

    // If target is not an object, just replace it
    if (!target || typeof target !== 'object') return delta;

    // Own enumerable keys only, and never the prototype-chain names: a
    // delta is trusted (it comes from our server over an authenticated
    // socket), but JSON.parse keeps "__proto__" as an ordinary own property,
    // and assigning through it would write to Object.prototype.
    for (const key of Object.keys(delta)) {
        if (key === '__proto__' || key === 'constructor' || key === 'prototype') continue;
        const value = delta[key];

        if (value === null) {
            delete target[key];
        } else if (Array.isArray(value)) {
            target[key] = value;
        } else if (typeof value === 'object' && !Array.isArray(value)) {
            target[key] = mergeDelta(target[key] || {}, value);
        } else {
            target[key] = value;
        }
    }
    return target;
}

class StateManager {
    constructor() {
        this.gameState = null;
        this.localPlayerId = null;
        this.selectedTokenId = null;
        this.controlledTokenId = null;
        this.validMoves = new Set();
        this.turnPhase = TurnPhase.MOVEMENT;
        
        // Callbacks for when state changes
        this.onStateChange = null;
        this.replayMode = false;
    }

    /**
     * Handle a full state update from the server
     */
    setFullState(data) {
        if (data.game_state && data.game_state.perspective_player_id) {
            this.localPlayerId = data.game_state.perspective_player_id;
        }

        if (data.game_state) {
            this.gameState = data.game_state;
            this.turnPhase = this.gameState.turn_phase || TurnPhase.MOVEMENT;
        }

        this._notifyStateChange();
    }

    /**
     * Handle a delta state update from the server
     */
    applyDelta(delta) {
        if (!this.gameState) return;

        if (delta.perspective_player_id) {
            this.localPlayerId = delta.perspective_player_id;
        }

        this.gameState = this.mergeDelta(this.gameState, delta);
        this.turnPhase = this.gameState.turn_phase || TurnPhase.MOVEMENT;

        this._notifyStateChange();
    }

    /**
     * Recursive merge of delta into target object.
     * Delegates to the shared mergeDelta utility.
     */
    mergeDelta(target, delta) {
        return mergeDelta(target, delta);
    }

    /**
     * Update selection state
     */
    setSelectedToken(tokenId, validMoves = new Set()) {
        this.selectedTokenId = tokenId;
        this.validMoves = validMoves;
        this._notifyStateChange();
    }

    /**
     * Clear selection state.
     *
     * Only notifies when something was actually selected — clearing an empty
     * selection would otherwise re-enter the state-change callback for no
     * reason.
     */
    clearSelection() {
        const hadSelection = this.selectedTokenId !== null || this.validMoves.size > 0;
        this.selectedTokenId = null;
        this.validMoves = new Set();
        if (hadSelection) {
            this._notifyStateChange();
        }
    }

    /**
     * Update controlled token (first-person mode)
     */
    setControlledToken(tokenId) {
        this.controlledTokenId = tokenId;
        // (Doesn't necessarily need a full state notify unless UI depends on it)
    }

    /**
     * Check if it's the local player's turn
     */
    isLocalPlayerTurn() {
        return Boolean(this.gameState) && this.gameState.current_turn_player_id === this.localPlayerId;
    }

    /**
     * Get a token by ID
     */
    getToken(tokenId) {
        return this.gameState?.tokens?.[tokenId];
    }

    /**
     * The cells a token may move to this turn, as the server lists them.
     * See legalMoveDestinations().
     */
    legalMoveDestinations(tokenId) {
        return legalMoveDestinations(this.gameState, tokenId);
    }

    /**
     * Set callback for state changes
     */
    setChangeCallback(callback) {
        this.onStateChange = callback;
    }

    _notifyStateChange() {
        if (this.onStateChange) {
            this.onStateChange(this.gameState);
        }
    }
}

/**
 * The destinations the server offers for one token's move in a state dict,
 * as [x, y] pairs.
 *
 * The server publishes the legal actions of the player whose turn it is
 * with every FULL_STATE (`legal_actions`). Range by health, the move-engine
 * and speed-boost bonuses, blocking and stacking are all server rules, and
 * a second copy of them in the browser drifted -- it moved 10hp tokens one
 * cell and 4hp tokens two, so legal moves were unclickable.
 *
 * Empty when the state carries no legal actions (not that player's turn,
 * or a state from before the field existed) or none for this token.
 */
function legalMoveDestinations(gameState, tokenId) {
    const actions = gameState?.legal_actions;
    if (!Array.isArray(actions)) return [];
    for (const action of actions) {
        if (action?.type === 'MOVE' && action.token_id === tokenId) {
            return Array.isArray(action.valid_destinations) ? action.valid_destinations : [];
        }
    }
    return [];
}

export { StateManager, mergeDelta, legalMoveDestinations };
