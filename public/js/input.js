/**
 * Thin client input handler.
 * Captures ONLY raw boolean control flags (up/down/left/right/fire) and sends them
 * to the authoritative backend. Zero client-side physics or cheat surface!
 */
export class InputController {
  constructor(onSend) {
    this.onSend = onSend;
    this.enabled = false;
    this.seq = 0;

    this.kb = { up: false, down: false, left: false, right: false, fire: false };
    this.touch = { up: false, down: false, left: false, right: false, fire: false };
    this.lastSent = { up: false, down: false, left: false, right: false, fire: false };

    this.heartbeatId = null;
    this.bindKeyboard();
  }

  setEnabled(flag) {
    this.enabled = Boolean(flag);
    if (!this.enabled) {
      this.resetAll();
    }
  }

  startHeartbeat() {
    if (this.heartbeatId) return;
    this.heartbeatId = setInterval(() => {
      if (!this.enabled) return;
      const s = this.getMergedState();
      if (s.up || s.down || s.left || s.right || s.fire) {
        this.emit(s);
      }
    }, 45);
  }

  stopHeartbeat() {
    if (this.heartbeatId) {
      clearInterval(this.heartbeatId);
      this.heartbeatId = null;
    }
  }

  resetAll() {
    this.kb = { up: false, down: false, left: false, right: false, fire: false };
    this.touch = { up: false, down: false, left: false, right: false, fire: false };
    this.flushIfChanged();
  }

  getMergedState() {
    return {
      up: this.kb.up || this.touch.up,
      down: this.kb.down || this.touch.down,
      left: this.kb.left || this.touch.left,
      right: this.kb.right || this.touch.right,
      fire: this.kb.fire || this.touch.fire,
    };
  }

  flushIfChanged() {
    const s = this.getMergedState();
    if (
      s.up !== this.lastSent.up ||
      s.down !== this.lastSent.down ||
      s.left !== this.lastSent.left ||
      s.right !== this.lastSent.right ||
      s.fire !== this.lastSent.fire
    ) {
      this.lastSent = { ...s };
      this.emit(s);
    }
  }

  emit(s) {
    this.seq++;
    this.onSend({
      type: 'i',
      u: s.up ? 1 : 0,
      d: s.down ? 1 : 0,
      l: s.left ? 1 : 0,
      r: s.right ? 1 : 0,
      f: s.fire ? 1 : 0,
      s: this.seq,
    });
  }

  isTypingFocused() {
    const el = document.activeElement;
    if (!el) return false;
    const tag = el.tagName;
    return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT';
  }

  mapKey(code) {
    switch (code) {
      case 'ArrowUp':
      case 'KeyW':
        return 'up';
      case 'ArrowDown':
      case 'KeyS':
        return 'down';
      case 'ArrowLeft':
      case 'KeyA':
        return 'left';
      case 'ArrowRight':
      case 'KeyD':
        return 'right';
      case 'Space':
      case 'KeyM':
      case 'Enter':
      case 'KeyQ':
        return 'fire';
      default:
        return null;
    }
  }

  bindKeyboard() {
    window.addEventListener('keydown', (e) => {
      if (!this.enabled || this.isTypingFocused()) return;
      const action = this.mapKey(e.code);
      if (!action) return;
      e.preventDefault();
      if (!this.kb[action]) {
        this.kb[action] = true;
        this.flushIfChanged();
      }
    });

    window.addEventListener('keyup', (e) => {
      const action = this.mapKey(e.code);
      if (!action) return;
      if (this.kb[action]) {
        this.kb[action] = false;
        if (this.enabled) this.flushIfChanged();
      }
    });

    window.addEventListener('blur', () => {
      if (this.enabled) this.resetAll();
    });
  }

  bindTouchContainer(containerEl) {
    if (!containerEl) return;
    const buttons = containerEl.querySelectorAll('[data-key]');
    buttons.forEach((btn) => {
      const key = btn.dataset.key;
      const setPressed = (pressed, ev) => {
        if (ev) ev.preventDefault();
        btn.classList.toggle('pressed', pressed);
        if (this.touch[key] !== pressed) {
          this.touch[key] = pressed;
          if (this.enabled) this.flushIfChanged();
        }
      };

      btn.addEventListener('pointerdown', (e) => {
        btn.setPointerCapture?.(e.pointerId);
        setPressed(true, e);
      });
      btn.addEventListener('pointerup', (e) => setPressed(false, e));
      btn.addEventListener('pointercancel', (e) => setPressed(false, e));
      btn.addEventListener('lostpointercapture', () => setPressed(false));
    });
  }
}
