import { spawn } from 'node:child_process';
import fs from 'node:fs';
import readline from 'node:readline';

export const PRESETS = {
  wasd: {
    name: 'WASD + Mouse (Action / 3D)',
    leftStickMode: 'wasd',
    rightStickMode: 'mouse',
    gyroMouse: false,
    mouseSensitivity: 16,
    deadzone: 0.25,
    buttons: {
      a: 'space',
      b: 'shift',
      x: 'e',
      y: 'q',
      l1: '1',
      r1: 'mouse:left',
      l2: 'mouse:right',
      r2: 'f',
      start: 'enter',
      select: 'esc',
    },
  },
  arrows: {
    name: 'Arrow Keys + Z/X (Platformer / Retro)',
    leftStickMode: 'arrows',
    rightStickMode: 'none',
    gyroMouse: false,
    mouseSensitivity: 14,
    deadzone: 0.28,
    buttons: {
      a: 'z',
      b: 'x',
      x: 'c',
      y: 'v',
      l1: 'a',
      r1: 's',
      l2: 'q',
      r2: 'w',
      start: 'enter',
      select: 'esc',
    },
  },
  fps: {
    name: 'Twin-Stick / Gyro Aim + WASD',
    leftStickMode: 'wasd',
    rightStickMode: 'mouse',
    gyroMouse: true,
    mouseSensitivity: 20,
    deadzone: 0.2,
    buttons: {
      a: 'space',
      b: 'c',
      x: 'r',
      y: 'e',
      l1: 'shift',
      r1: 'q',
      l2: 'mouse:right',
      r2: 'mouse:left',
      start: 'esc',
      select: 'tab',
    },
  },
  api_only: {
    name: 'Game Dev API Only (No OS Key/Mouse)',
    leftStickMode: 'none',
    rightStickMode: 'none',
    gyroMouse: false,
    mouseSensitivity: 0,
    deadzone: 0.2,
    buttons: {},
  },
};

export const AVAILABLE_KEYS = [
  '', 'space', 'enter', 'esc', 'tab', 'shift', 'ctrl', 'alt', 'cmd',
  'up', 'down', 'left', 'right',
  'w', 'a', 's', 'd', 'e', 'q', 'r', 'f', 'c', 'v', 'x', 'z',
  '1', '2', '3', '4', 'mouse:left', 'mouse:right',
];

export class MacInputMapper {
  constructor(binaryPath, profileFilePath) {
    this.binaryPath = binaryPath;
    this.profileFilePath = profileFilePath;
    this.proc = null;
    this.trusted = null;
    this.enabled = true;
    this.presetId = 'wasd';
    this.customProfiles = {};
    this.config = structuredClone(PRESETS.wasd);
    this.heldInputs = new Set();
    this.latestRightStick = { x: 0, y: 0 };
    this.mouseTimer = null;

    this.#loadProfiles();
    this.#startBridge();
  }

  #loadProfiles() {
    if (!this.profileFilePath || !fs.existsSync(this.profileFilePath)) return;
    try {
      const data = JSON.parse(fs.readFileSync(this.profileFilePath, 'utf8'));
      if (data.customProfiles && typeof data.customProfiles === 'object') {
        this.customProfiles = data.customProfiles;
      }
      if (data.activePreset && (PRESETS[data.activePreset] || this.customProfiles[data.activePreset])) {
        this.setPreset(data.activePreset, false);
      }
    } catch {
      // ignore corrupt profile file
    }
  }

  #saveProfiles() {
    if (!this.profileFilePath) return;
    try {
      fs.writeFileSync(
        this.profileFilePath,
        JSON.stringify({ activePreset: this.presetId, customProfiles: this.customProfiles }, null, 2)
      );
    } catch {
      // ignore write error
    }
  }

  #startBridge() {
    if (!fs.existsSync(this.binaryPath)) {
      console.warn(`[bridge] Binary not found at ${this.binaryPath}. OS input injection disabled.`);
      return;
    }

    this.proc = spawn(this.binaryPath, [], { stdio: ['pipe', 'pipe', 'inherit'] });
    const rl = readline.createInterface({ input: this.proc.stdout });
    rl.on('line', (line) => {
      try {
        const msg = JSON.parse(line);
        if (typeof msg.trusted === 'boolean') {
          this.trusted = msg.trusted;
        }
      } catch {
        // ignore non-JSON lines
      }
    });

    this.proc.on('exit', () => {
      this.proc = null;
    });

    this.mouseTimer = setInterval(() => {
      if (!this.enabled || this.presetId === 'api_only') return;
      if (this.config.rightStickMode !== 'mouse') return;
      const { x, y } = this.latestRightStick;
      const dz = this.config.deadzone;
      const mag = Math.hypot(x, y);
      if (mag > dz) {
        const scale = ((mag - dz) / (1 - dz)) * this.config.mouseSensitivity;
        const dx = (x / mag) * scale;
        const dy = (y / mag) * scale;
        this.#write(`MOUSE_MOVE ${dx.toFixed(2)} ${dy.toFixed(2)}`);
      }
    }, 16);
  }

  getAllPresets() {
    const out = {};
    for (const [k, v] of Object.entries(PRESETS)) out[k] = v.name;
    for (const [k, v] of Object.entries(this.customProfiles)) out[k] = v.name || k;
    return out;
  }

  setPreset(presetId, persist = true) {
    const source = this.customProfiles[presetId] || PRESETS[presetId];
    if (!source) return false;
    this.reset();
    this.presetId = presetId;
    this.config = structuredClone(source);
    this.enabled = presetId !== 'api_only';
    if (persist) this.#saveProfiles();
    return true;
  }

  setEnabled(enabled) {
    if (!enabled) this.reset();
    this.enabled = Boolean(enabled);
  }

  updateCustomButton(btnName, targetKey) {
    this.reset();
    if (!this.config.buttons) this.config.buttons = {};
    if (targetKey) {
      this.config.buttons[btnName] = targetKey;
    } else {
      delete this.config.buttons[btnName];
    }
    this.customProfiles[this.presetId] = structuredClone(this.config);
    this.#saveProfiles();
  }

  updateTuning({ deadzone, mouseSensitivity, leftStickMode, rightStickMode }) {
    if (typeof deadzone === 'number') this.config.deadzone = Math.max(0.05, Math.min(0.6, deadzone));
    if (typeof mouseSensitivity === 'number') this.config.mouseSensitivity = Math.max(2, Math.min(40, mouseSensitivity));
    if (leftStickMode) this.config.leftStickMode = leftStickMode;
    if (rightStickMode) this.config.rightStickMode = rightStickMode;
    this.customProfiles[this.presetId] = structuredClone(this.config);
    this.#saveProfiles();
  }

  refreshStatus() {
    this.#write('STATUS');
  }

  applyControllerState(state) {
    if (!this.enabled || this.presetId === 'api_only' || !this.proc) return;

    const desired = new Set();
    const dz = this.config.deadzone;
    const lx = state.lx ?? 0;
    const ly = state.ly ?? 0;
    const dpad = state.dpad || {};

    const up = dpad.up || ly < -dz;
    const down = dpad.down || ly > dz;
    const left = dpad.left || lx < -dz;
    const right = dpad.right || lx > dz;

    if (this.config.leftStickMode === 'wasd') {
      if (up) desired.add('w');
      if (down) desired.add('s');
      if (left) desired.add('a');
      if (right) desired.add('d');
    } else if (this.config.leftStickMode === 'arrows') {
      if (up) desired.add('up');
      if (down) desired.add('down');
      if (left) desired.add('left');
      if (right) desired.add('right');
    }

    this.latestRightStick = { x: state.rx ?? 0, y: state.ry ?? 0 };
    if (this.config.rightStickMode === 'ijkl') {
      const rx = state.rx ?? 0;
      const ry = state.ry ?? 0;
      if (ry < -dz) desired.add('i');
      if (ry > dz) desired.add('k');
      if (rx < -dz) desired.add('j');
      if (rx > dz) desired.add('l');
    }

    if (this.config.gyroMouse && state.gyro) {
      const gx = state.gyro.gx ?? 0;
      const gy = state.gyro.gy ?? 0;
      if (Math.abs(gx) > 0.02 || Math.abs(gy) > 0.02) {
        const sens = this.config.mouseSensitivity * 0.65;
        this.#write(`MOUSE_MOVE ${(gx * sens).toFixed(2)} ${(gy * sens).toFixed(2)}`);
      }
    }

    const buttons = state.buttons || {};
    for (const [btn, pressed] of Object.entries(buttons)) {
      if (!pressed) continue;
      const mapped = this.config.buttons[btn];
      if (mapped) desired.add(mapped);
    }

    for (const oldInput of this.heldInputs) {
      if (!desired.has(oldInput)) {
        this.#sendInput(oldInput, false);
      }
    }
    for (const newInput of desired) {
      if (!this.heldInputs.has(newInput)) {
        this.#sendInput(newInput, true);
      }
    }
    this.heldInputs = desired;
  }

  reset() {
    this.heldInputs.clear();
    this.latestRightStick = { x: 0, y: 0 };
    this.#write('RESET');
  }

  close() {
    if (this.mouseTimer) clearInterval(this.mouseTimer);
    this.reset();
    if (this.proc) this.proc.kill();
  }

  #sendInput(token, down) {
    const flag = down ? 1 : 0;
    if (token.startsWith('mouse:')) {
      const btn = token.slice(6);
      this.#write(`MOUSE_BTN ${btn} ${flag}`);
    } else {
      this.#write(`KEY ${token} ${flag}`);
    }
  }

  #write(line) {
    if (this.proc && !this.proc.killed && this.proc.stdin.writable) {
      this.proc.stdin.write(line + '\n');
    }
  }
}
