/**
 * PocketPad Game Dev Client SDK (Browser & Node 22+ ES Module)
 * Connect any web game to PocketPad controllers in 3 lines of code.
 */
export class PocketPadClient {
  constructor(url = null) {
    if (!url && typeof location !== 'undefined') {
      const proto = location.protocol === 'https:' ? 'wss' : 'ws';
      url = `${proto}://${location.host}/?role=game`;
    }
    this.url = url || 'ws://localhost:8765/?role=game';
    this.players = new Map();
    this.listeners = { state: [], buttonDown: [], buttonUp: [], join: [], leave: [] };
    this.ws = null;
    this.#connect();
  }

  #connect() {
    this.ws = new WebSocket(this.url);
    this.ws.addEventListener('message', (ev) => {
      let msg;
      try { msg = JSON.parse(ev.data); } catch { return; }

      if (msg.type === 'state') {
        const prev = this.players.get(msg.player);
        this.players.set(msg.player, msg);
        for (const fn of this.listeners.state) fn(msg.player, msg);

        if (prev?.buttons && msg.buttons) {
          for (const [btn, pressed] of Object.entries(msg.buttons)) {
            if (pressed && !prev.buttons[btn]) {
              for (const fn of this.listeners.buttonDown) fn(msg.player, btn, msg);
            } else if (!pressed && prev.buttons[btn]) {
              for (const fn of this.listeners.buttonUp) fn(msg.player, btn, msg);
            }
          }
        }
      } else if (msg.type === 'player_joined') {
        for (const fn of this.listeners.join) fn(msg.player, msg.name);
      } else if (msg.type === 'player_left') {
        this.players.delete(msg.player);
        for (const fn of this.listeners.leave) fn(msg.player);
      }
    });

    this.ws.addEventListener('close', () => {
      setTimeout(() => this.#connect(), 1500);
    });
  }

  getPlayer(player = 1) {
    return this.players.get(player) || null;
  }

  onState(fn) { this.listeners.state.push(fn); return this; }
  onButtonDown(fn) { this.listeners.buttonDown.push(fn); return this; }
  onButtonUp(fn) { this.listeners.buttonUp.push(fn); return this; }
  onJoin(fn) { this.listeners.join.push(fn); return this; }
  onLeave(fn) { this.listeners.leave.push(fn); return this; }

  setHud(player, text) {
    if (this.ws?.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify({ type: 'hud', player, text }));
    }
  }

  vibrate(player, pattern = [40]) {
    if (this.ws?.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify({ type: 'vibrate', player, pattern }));
    }
  }
}
