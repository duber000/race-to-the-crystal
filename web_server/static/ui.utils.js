// ==========================================================================
// UI Utilities - Extracted common UI patterns from UIManager
// ==========================================================================

/**
 * UI Utilities - Common UI patterns extracted from UIManager
 */
class UIUtils {
  /**
   * Show a temporary message element that auto-removes after a delay
   * @param {string} containerId - ID of container element (defaults to body)
   * @param {string} className - CSS class for the message element
   * @param {string} message - Text content to display
   * @param {number} delayMs - Delay in milliseconds before auto-removal (0 for no auto-remove)
   * @returns {HTMLElement} The created message element
   */
  static showTemporaryMessage(containerId, className, message, delayMs = 3000) {
    const container = containerId ? document.getElementById(containerId) : document.body;
    if (!container) return null;

    const messageEl = document.createElement("div");
    messageEl.className = className;
    messageEl.textContent = message;
    messageEl.setAttribute("role", "alert");
    container.appendChild(messageEl);

    if (delayMs > 0) {
      setTimeout(() => {
        if (messageEl.parentNode) {
          messageEl.parentNode.removeChild(messageEl);
        }
      }, delayMs);
    }

    return messageEl;
  }

  /**
   * Set element visibility by ID
   * @param {string} elementId - ID of the element
   * @param {boolean} hidden - Whether the element should be hidden
   * @returns {boolean} True if element was found and modified
   */
  static setHiddenById(elementId, hidden) {
    const element = document.getElementById(elementId);
    if (!element) return false;
    element.classList.toggle("hidden", hidden);
    return true;
  }

  /**
   * Toggle element visibility by ID
   * @param {string} elementId - ID of the element
   * @returns {boolean} True if element was found and toggled
   */
  static toggleHiddenById(elementId) {
    const element = document.getElementById(elementId);
    if (!element) return false;
    element.classList.toggle("hidden");
    return true;
  }

  /**
   * Check if element is hidden by ID
   * @param {string} elementId - ID of the element
   * @returns {boolean} True if element is hidden or false if not found/not hidden
   */
  static isHiddenById(elementId) {
    const element = document.getElementById(elementId);
    if (!element) return false;
    return element.classList.contains("hidden");
  }

  /**
   * Setup a button with click handler and optional enter key support
   * @param {string} buttonId - ID of the button element
   * @param {Function} clickHandler - Function to call on click
   * @param {string} inputId - Optional ID of input field to listen for Enter key
   * @returns {Object} Object with cleanup functions
   */
  static setupButton(buttonId, clickHandler, inputId = null) {
    const button = document.getElementById(buttonId);
    if (!button || !clickHandler) return null;

    const handleClick = () => clickHandler();
    button.addEventListener("click", handleClick);

    let inputHandler = null;
    if (inputId) {
      const input = document.getElementById(inputId);
      if (input) {
        inputHandler = (e) => {
          if (e.key === "Enter") {
            button.click();
          }
        };
        input.addEventListener("keypress", inputHandler);
      }
    }

    return {
      cleanup: () => {
        button.removeEventListener("click", handleClick);
        if (inputHandler) {
          const input = document.getElementById(inputId);
          if (input) {
            input.removeEventListener("keypress", inputHandler);
          }
        }
      }
    };
  }

  /**
   * Setup a form with submit and cancel buttons
   * @param {Object} config - Configuration object
   * @param {string} config.formSectionId - ID of the form section to show/hide
   * @param {string} config.showButtonId - ID of button that shows the form
   * @param {string} config.hideButtonId - ID of button that hides the form
   * @param {string} config.confirmButtonId - ID of button that confirms form submission
   * @param {Function} config.submitHandler - Function to call on form submission
   * @param {Array} config.validations - Array of validation functions
   * @returns {Object} Object with cleanup functions
   */
  static setupForm(config) {
    const {
      formSectionId,
      showButtonId,
      hideButtonId,
      confirmButtonId,
      submitHandler,
      validations = []
    } = config;

    const formSection = document.getElementById(formSectionId);
    const showButton = document.getElementById(showButtonId);
    const hideButton = document.getElementById(hideButtonId);
    const confirmButton = document.getElementById(confirmButtonId);

    if (!(formSection && showButton && hideButton && confirmButton && submitHandler)) {
      return null;
    }

    const showForm = () => {
      formSection.classList.remove("hidden");
      showButton.classList.add("hidden");
      // Focus first input if available
      const firstInput = formSection.querySelector("input, select, textarea");
      if (firstInput) firstInput.focus();
    };

    const hideForm = () => {
      formSection.classList.add("hidden");
      showButton.classList.remove("hidden");
    };

    const handleSubmit = () => {
      // Run validations
      for (const validation of validations) {
        const validationResult = validation();
        if (validationResult !== true) {
          // Assume validation returns error string or false
          const errorMsg = typeof validationResult === "string" 
            ? validationResult 
            : "Validation failed";
          // Show the validation error to the user, mirroring showActionError's
          // behaviour (role="alert", auto-remove after 3s).
          console.warn("Form validation failed:", errorMsg);
          // Drop any stale error already shown in this form.
          const stale = formSection.querySelector(".action-error");
          if (stale && stale.parentNode) stale.parentNode.removeChild(stale);
          const errorEl = UIUtils.createErrorElement(errorMsg, "action");
          formSection.appendChild(errorEl);
          setTimeout(() => {
            if (errorEl.parentNode) errorEl.parentNode.removeChild(errorEl);
          }, 3000);
          return;
        }
      }
      
      hideForm();
      submitHandler();
    };

    showButton.addEventListener("click", showForm);
    hideButton.addEventListener("click", hideForm);
    confirmButton.addEventListener("click", handleSubmit);

    // Allow Enter key in form to submit
    const formInputs = formSection.querySelectorAll("input");
    formInputs.forEach(input => {
      input.addEventListener("keypress", (e) => {
        if (e.key === "Enter") {
          confirmButton.click();
        }
      });
    });

    return {
      cleanup: () => {
        showButton.removeEventListener("click", showForm);
        hideButton.removeEventListener("click", hideForm);
        confirmButton.removeEventListener("click", handleSubmit);
        formInputs.forEach(input => {
          input.removeEventListener("keypress", () => {});
        });
      }
    };
  }

  /**
   * Create a standardized error message element
   * @param {string} message - Error message text
   * @param {string} type - Type of error ('connection', 'lobby', 'action')
   * @returns {HTMLElement} The created error element
   */
  static createErrorElement(message, type = "action") {
    const errorDiv = document.createElement("div");
    let className = "action-error";
    
    switch (type) {
      case "connection":
        className = "connection-error";
        break;
      case "lobby":
        className = "lobby-error";
        break;
      case "action":
      default:
        className = "action-error";
        break;
    }
    
    errorDiv.className = className;
    errorDiv.textContent = message;
    errorDiv.setAttribute("role", "alert");
    return errorDiv;
  }

  /**
   * Turn a wire-level action failure into a sentence for the player.
   *
   * The server reports failures as `"<ACTION>_FAILED: <reason> | k=v"` (or
   * `CANNOT <ACTION>: <reason>` through the shared error formatter). Those
   * strings are for logs and API clients; the player gets the reason in
   * words. Anything unrecognised passes through unchanged rather than being
   * hidden.
   */
  static humanizeActionError(message) {
    const raw = String(message ?? '').trim();
    if (!raw) return 'That action was rejected.';

    const match = /^(?:CANNOT\s+)?([A-Z_]+?)(?::|_FAILED:)\s*([a-z_]+)/.exec(raw);
    const action = match ? match[1] : '';
    const reason = match ? match[2] : '';

    const byActionAndReason = {
      MOVE_wrong_phase: 'You can only move during the movement phase.',
      ATTACK_wrong_phase: 'You can only attack during the action phase.',
      DEPLOY_wrong_phase: 'You can only deploy during the movement phase.',
    };
    const byReason = {
      wrong_game_phase: "The game isn't running.",
      game_not_playing: "The game isn't running.",
      game_finished: 'The game is over.',
      not_your_turn: "It's not your turn.",
      not_player_turn: "It's not your turn.",
      wrong_phase: "You can't do that in this phase.",
      token_not_found: "That token isn't in this game.",
      not_owner: "That token isn't yours.",
      token_not_owned: "That token isn't yours.",
      not_deployed: 'That token has not been deployed yet.',
      token_not_deployed: 'That token has not been deployed yet.',
      token_dead: 'That token has been destroyed.',
      token_destroyed: 'That token has been destroyed.',
      invalid_destination: "That token can't move there.",
      not_in_range: "That's out of range.",
      not_adjacent: "That target isn't adjacent.",
      friendly_fire: "You can't attack your own token.",
      invalid_health: 'That token strength is not available.',
      no_reserve: 'You have no tokens of that strength left.',
      out_of_bounds: "That's off the board.",
      cell_occupied: 'That cell is occupied.',
      invalid_position: "You can't do that there.",
      player_not_in_game: "You're not in this game.",
      player_not_found: "You're not in this game.",
    };

    const hit = byActionAndReason[`${action}_${reason}`] || byReason[reason];
    if (hit) return hit;
    if (/^rate limit/i.test(raw)) return 'Too many actions at once. Wait a moment and try again.';
    if (/^unknown action type/i.test(raw)) return "The server didn't recognise that action.";
    if (/^validation failed:/i.test(raw)) return 'The action was rejected. Try again.';
    if (/^cannot end turn/i.test(raw)) return "You can't end the turn right now.";
    return raw;
  }
}

export { UIUtils };