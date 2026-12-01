const STORAGE_KEY = 'pocketpad_layout_v1';
const PREFS_KEY = 'pocketpad_prefs_v1';
const PAIR_KEY = 'sikpad_pair_v1';

const LAYOUT_PRESETS = {
  standard: ['shouldersLeft', 'shouldersRight', 'leftStick', 'dpad', 'centerBtns', 'rightStick', 'abxy'],
  twinstick: ['shouldersLeft', 'shouldersRight', 'leftStick', 'centerBtns', 'rightStick', 'abxy'],
  arcade: ['shouldersLeft', 'shouldersRight', 'dpad', 'centerBtns', 'abxy'],
  minimal: ['leftStick', 'abxy'],
};

const state = {
  lx: 0,
  ly: 0,
  rx: 0,
  ry: 0,
  dpad: { up: false, down: false, left: false, right: false },
  buttons: {
    a: false, b: false, x: false, y: false,
    l1: false, r1: false, l2: false, r2: false,
    start: false, select: false,
  },
  gyro: { gx: 0, gy: 0, gz: 0, alpha: 0, beta: 0, gamma: 0 },
};

let prefs = {
  preset: 'standard',
  floatingStick: false,
  audioClick: false,
  invertY: false,
  wakeLock: true,
  scale: 1,
};

try {
  const savedPrefs = JSON.parse(localStorage.getItem(PREFS_KEY) || 'null');
  if (savedPrefs) prefs = { ...prefs, ...savedPrefs };
} catch { /* ignore */ }

const connDot = document.getElementById('connDot');
const playerBadge = document.getElementById('playerBadge');
const pingBadge = document.getElementById('pingBadge');
const hudBanner = document.getElementById('hudBanner');
const padSurface = document.getElementById('padSurface');
const fullBtn = document.getElementById('fullBtn');
const gyroBtn = document.getElementById('gyroBtn');
const editLayoutBtn = document.getElementById('editLayoutBtn');
const settingsBtn = document.getElementById('settingsBtn');
const settingsDialog = document.getElementById('settingsDialog');
const editHint = document.getElementById('editHint');
const floatingStickToggle = document.getElementById('floatingStickToggle');
const audioClickToggle = document.getElementById('audioClickToggle');
const invertYToggle = document.getElementById('invertYToggle');
const wakeLockToggle = document.getElementById('wakeLockToggle');
const scaleSlider = document.getElementById('scaleSlider');
const scaleLabel = document.getElementById('scaleLabel');
const resetLayoutBtn = document.getElementById('resetLayoutBtn');
const gyroInfoText = document.getElementById('gyroInfoText');
const pairGate = document.getElementById('pairGate');
const pairMessage = document.getElementById('pairMessage');
const scanQrBtn = document.getElementById('scanQrBtn');
const qrVideo = document.getElementById('qrVideo');
const scanStatus = document.getElementById('scanStatus');
const manualPairForm = document.getElementById('manualPairForm');
const manualPairInput = document.getElementById('manualPairInput');

const urlParams = new URLSearchParams(location.search);
let pairToken = urlParams.get('pair') || '';

function loadSavedPairToken() {
  try {
    const saved = JSON.parse(localStorage.getItem(PAIR_KEY) || 'null');
    if (saved?.token && saved.expiresAt > Date.now()) return saved.token;
  } catch { /* ignore */ }
  return '';
}

function savePairToken(token) {
  try {
    localStorage.setItem(PAIR_KEY, JSON.stringify({
      token,
      expiresAt: Date.now() + 24 * 60 * 60 * 1000,
    }));
  } catch { /* ignore */ }
}

function clearSavedPairToken() {
  try { localStorage.removeItem(PAIR_KEY); } catch { /* ignore */ }
}

if (!pairToken) {
  pairToken = loadSavedPairToken();
}
if (pairToken) {
  const manifestLink = document.querySelector('link[rel="manifest"]');
  if (manifestLink) manifestLink.href = `/manifest.json?pair=${encodeURIComponent(pairToken)}`;
}

let ws = null;
let dirty = false;
let editMode = false;
let gyroEnabled = false;
let wakeLockSentinel = null;
let audioCtx = null;

// --- Audio Click Feedback ---
function playClick(pitch = 520) {
  if (!prefs.audioClick) return;
  try {
    if (!audioCtx) audioCtx = new (window.AudioContext || window.webkitAudioContext)();
    if (audioCtx.state === 'suspended') audioCtx.resume();
    const osc = audioCtx.createOscillator();
    const gain = audioCtx.createGain();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(pitch, audioCtx.currentTime);
    gain.gain.setValueAtTime(0.06, audioCtx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.001, audioCtx.currentTime + 0.035);
    osc.connect(gain).connect(audioCtx.destination);
    osc.start();
    osc.stop(audioCtx.currentTime + 0.04);
  } catch { /* ignore */ }
}

// --- Fullscreen ---
if (!document.documentElement.requestFullscreen) {
  fullBtn.hidden = true;
} else {
  fullBtn.addEventListener('click', async () => {
    try {
      if (!document.fullscreenElement) {
        await document.documentElement.requestFullscreen();
        fullBtn.setAttribute('aria-pressed', 'true');
      } else {
        await document.exitFullscreen();
        fullBtn.setAttribute('aria-pressed', 'false');
      }
    } catch {
      hudBanner.textContent = 'Tip: Share → Add to Home Screen for fullscreen';
    }
  });
}

// --- Wake Lock ---
async function syncWakeLock() {
  if (!('wakeLock' in navigator)) return;
  if (prefs.wakeLock && !wakeLockSentinel && document.visibilityState === 'visible') {
    try {
      wakeLockSentinel = await navigator.wakeLock.request('screen');
      wakeLockSentinel.addEventListener('release', () => { wakeLockSentinel = null; });
    } catch { /* ignore */ }
  } else if (!prefs.wakeLock && wakeLockSentinel) {
    try { await wakeLockSentinel.release(); } catch { /* ignore */ }
    wakeLockSentinel = null;
  }
}
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible') syncWakeLock();
});

// --- Scan-to-Pair & WebSocket Connection ---
function lockController(message) {
  padSurface.hidden = true;
  pairGate.hidden = false;
  if (message) pairMessage.textContent = message;
}

function unlockController() {
  pairGate.hidden = true;
  padSurface.hidden = false;
}

manualPairForm.addEventListener('submit', (e) => {
  e.preventDefault();
  const code = manualPairInput.value.trim().toUpperCase();
  if (!code) return;
  pairToken = code;
  connect();
});

let scanStream = null;
scanQrBtn.addEventListener('click', async () => {
  if (scanStream) {
    scanStream.getTracks().forEach((t) => t.stop());
    scanStream = null;
    qrVideo.hidden = true;
    scanQrBtn.textContent = 'Scan QR with Camera';
    scanStatus.textContent = '';
    return;
  }

  if (!navigator.mediaDevices?.getUserMedia) {
    scanStatus.textContent = window.isSecureContext
      ? 'Camera unavailable. Use your iPhone/iPad Camera app to scan the Mac QR code.'
      : 'In-browser camera requires HTTPS. Use your iPhone/iPad Camera app to scan the Mac QR code.';
    return;
  }

  try {
    scanStream = await navigator.mediaDevices.getUserMedia({
      video: { facingMode: { ideal: 'environment' } },
      audio: false,
    });
    qrVideo.srcObject = scanStream;
    qrVideo.hidden = false;
    await qrVideo.play();
    scanQrBtn.textContent = 'Stop Camera';
    scanStatus.textContent = 'Point camera at the Mac Host QR code…';

    const hasNative = 'BarcodeDetector' in window;
    const detector = hasNative ? new BarcodeDetector({ formats: ['qr_code'] }) : null;
    const canvas = document.createElement('canvas');
    const ctx = canvas.getContext('2d', { willReadFrequently: true });

    const handleCode = (rawValue) => {
      if (!rawValue || !rawValue.includes('pair=')) return false;
      scanStream.getTracks().forEach((t) => t.stop());
      scanStream = null;
      location.href = rawValue;
      return true;
    };

    const tick = async () => {
      if (!scanStream) return;
      try {
        if (detector) {
          const codes = await detector.detect(qrVideo);
          for (const c of codes) {
            if (handleCode(c.rawValue)) return;
          }
        } else if (typeof window.jsQR === 'function' && qrVideo.readyState >= 2) {
          const w = qrVideo.videoWidth;
          const h = qrVideo.videoHeight;
          if (w > 0 && h > 0) {
            canvas.width = w;
            canvas.height = h;
            ctx.drawImage(qrVideo, 0, 0, w, h);
            const img = ctx.getImageData(0, 0, w, h);
            const code = window.jsQR(img.data, w, h, { inversionAttempts: 'dontInvert' });
            if (code && handleCode(code.data)) return;
          }
        }
      } catch { /* ignore frame error */ }
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  } catch (err) {
    scanStatus.textContent = `Camera permission denied or unavailable (${err.message || 'error'}). Use your iPhone Camera app instead.`;
  }
});

function connect() {
  if (!pairToken) {
    lockController('To use SikPad as a controller, open SikPad Host on your Mac and scan the QR code with your iPhone or iPad Camera.');
    hudBanner.textContent = 'Scan QR to connect';
    return;
  }

  const proto = location.protocol === 'https:' ? 'wss' : 'ws';
  const url = `${proto}://${location.host}/?role=controller&pair=${encodeURIComponent(pairToken)}&name=${encodeURIComponent(navigator.platform || 'iOS')}`;
  ws = new WebSocket(url);

  ws.addEventListener('open', () => {
    connDot.classList.add('connected');
    hudBanner.textContent = 'Connected';
    syncWakeLock();
  });

  ws.addEventListener('message', (ev) => {
    let msg;
    try { msg = JSON.parse(ev.data); } catch { return; }
    if (msg.type === 'welcome') {
      playerBadge.textContent = `P${msg.player}`;
      savePairToken(pairToken);
      unlockController();
    } else if (msg.type === 'pair_required') {
      connDot.classList.remove('connected');
      clearSavedPairToken();
      lockController(msg.message || 'QR pairing expired. Please scan the QR code on your Mac Host.');
    } else if (msg.type === 'pong') {
      const rtt = Math.round(performance.now() - msg.t);
      pingBadge.textContent = `${rtt} ms`;
    } else if (msg.type === 'hud') {
      hudBanner.textContent = String(msg.text || '');
    } else if (msg.type === 'vibrate' && navigator.vibrate) {
      navigator.vibrate(msg.pattern || 35);
    }
  });

  ws.addEventListener('close', (ev) => {
    connDot.classList.remove('connected');
    if (ev.code === 4001) {
      hudBanner.textContent = 'Scan QR to connect';
      return;
    }
    hudBanner.textContent = 'Reconnecting…';
    setTimeout(connect, 1200);
  });
}

setInterval(() => {
  if (ws && ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify({ type: 'ping', t: performance.now() }));
  }
}, 2500);

// Send state at up to 60Hz when active
function transmitLoop() {
  if (dirty && ws && ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify({
      type: 'state',
      lx: Number(state.lx.toFixed(3)),
      ly: Number(state.ly.toFixed(3)),
      rx: Number(state.rx.toFixed(3)),
      ry: Number((prefs.invertY ? -state.ry : state.ry).toFixed(3)),
      dpad: state.dpad,
      buttons: state.buttons,
      gyro: gyroEnabled ? state.gyro : null,
    }));
    dirty = false;
  }
  requestAnimationFrame(transmitLoop);
}
requestAnimationFrame(transmitLoop);

// --- Analog Joysticks ---
function setupJoystick(zoneId, knobId, axisX, axisY) {
  const zone = document.getElementById(zoneId);
  const base = zone.querySelector('.joystick-base');
  const knob = document.getElementById(knobId);
  let activePointer = null;
  let originX = 0;
  let originY = 0;

  function updateFromEvent(e) {
    const rect = base.getBoundingClientRect();
    const scale = prefs.scale || 1;
    const maxR = (rect.width * 0.36) / scale;
    let dx = (e.clientX - originX) / scale;
    let dy = (e.clientY - originY) / scale;
    const dist = Math.hypot(dx, dy);
    if (dist > maxR) {
      dx = (dx / dist) * maxR;
      dy = (dy / dist) * maxR;
    }
    knob.style.transform = `translate3d(${dx}px, ${dy}px, 0)`;
    state[axisX] = dx / maxR;
    state[axisY] = dy / maxR;
    dirty = true;
  }

  function resetStick() {
    activePointer = null;
    base.classList.remove('active');
    knob.style.transform = 'translate3d(0px, 0px, 0)';
    state[axisX] = 0;
    state[axisY] = 0;
    dirty = true;
  }

  base.addEventListener('pointerdown', (e) => {
    if (editMode || activePointer !== null) return;
    e.preventDefault();
    activePointer = e.pointerId;
    base.setPointerCapture(e.pointerId);
    base.classList.add('active');
    const rect = base.getBoundingClientRect();
    if (prefs.floatingStick) {
      originX = e.clientX;
      originY = e.clientY;
    } else {
      originX = rect.left + rect.width / 2;
      originY = rect.top + rect.height / 2;
    }
    updateFromEvent(e);
  });

  base.addEventListener('pointermove', (e) => {
    if (e.pointerId !== activePointer) return;
    updateFromEvent(e);
  });

  base.addEventListener('pointerup', (e) => {
    if (e.pointerId === activePointer) resetStick();
  });
  base.addEventListener('pointercancel', (e) => {
    if (e.pointerId === activePointer) resetStick();
  });
}

setupJoystick('leftStickZone', 'leftStickKnob', 'lx', 'ly');
setupJoystick('rightStickZone', 'rightStickKnob', 'rx', 'ry');

// --- Multi-touch Buttons (ABXY, Shoulders, Start/Select, D-Pad) ---
const activeButtonPointers = new Map(); // pointerId -> { type, key, el }

function setButtonState(el, type, key, pressed) {
  const targetMap = type === 'dpad' ? state.dpad : state.buttons;
  if (targetMap[key] !== pressed) {
    targetMap[key] = pressed;
    dirty = true;
    if (pressed) playClick(type === 'dpad' ? 420 : 580);
  }
  el.classList.toggle('active', pressed);
}

for (const btn of document.querySelectorAll('[data-btn], [data-dpad]')) {
  const isDpad = btn.hasAttribute('data-dpad');
  const key = btn.getAttribute(isDpad ? 'data-dpad' : 'data-btn');
  const type = isDpad ? 'dpad' : 'btn';

  btn.addEventListener('pointerdown', (e) => {
    if (editMode) return;
    e.preventDefault();
    btn.setPointerCapture(e.pointerId);
    activeButtonPointers.set(e.pointerId, { type, key, el: btn });
    setButtonState(btn, type, key, true);
  });

  const release = (e) => {
    const info = activeButtonPointers.get(e.pointerId);
    if (!info) return;
    activeButtonPointers.delete(e.pointerId);
    setButtonState(info.el, info.type, info.key, false);
  };

  btn.addEventListener('pointerup', release);
  btn.addEventListener('pointercancel', release);
}

// --- Gyroscope / Accelerometer ---
let gyroListenersAttached = false;

function attachGyroListeners() {
  if (gyroListenersAttached) return;
  gyroListenersAttached = true;

  window.addEventListener('deviceorientation', (e) => {
    if (!gyroEnabled) return;
    state.gyro.alpha = Number((e.alpha || 0).toFixed(2));
    state.gyro.beta = Number((e.beta || 0).toFixed(2));
    state.gyro.gamma = Number((e.gamma || 0).toFixed(2));
    dirty = true;
  });

  window.addEventListener('devicemotion', (e) => {
    if (!gyroEnabled || !e.rotationRate) return;
    // Map rotationRate to gx/gy for smooth FPS aim
    state.gyro.gx = Number(((e.rotationRate.alpha || 0) * 0.015).toFixed(3));
    state.gyro.gy = Number((-(e.rotationRate.beta || 0) * 0.015).toFixed(3));
    state.gyro.gz = Number(((e.rotationRate.gamma || 0) * 0.015).toFixed(3));
    dirty = true;
  });
}

gyroBtn.addEventListener('click', async () => {
  if (gyroEnabled) {
    gyroEnabled = false;
    gyroBtn.setAttribute('aria-pressed', 'false');
    gyroBtn.textContent = 'Gyro: Off';
    dirty = true;
    return;
  }

  // iOS 13+ permission flow
  try {
    if (typeof DeviceMotionEvent !== 'undefined' && typeof DeviceMotionEvent.requestPermission === 'function') {
      const res = await DeviceMotionEvent.requestPermission();
      if (res !== 'granted') throw new Error('Motion permission denied');
    }
    if (typeof DeviceOrientationEvent !== 'undefined' && typeof DeviceOrientationEvent.requestPermission === 'function') {
      const res = await DeviceOrientationEvent.requestPermission();
      if (res !== 'granted') throw new Error('Orientation permission denied');
    }
    if (!window.isSecureContext && /iPhone|iPad|iPod/i.test(navigator.userAgent)) {
      hudBanner.textContent = 'Gyro needs HTTPS on iOS (npm run start:https)';
    }
    attachGyroListeners();
    gyroEnabled = true;
    gyroBtn.setAttribute('aria-pressed', 'true');
    gyroBtn.textContent = 'Gyro: On';
  } catch (err) {
    hudBanner.textContent = err.message || 'Gyro unavailable';
  }
});

// --- Layout Presets & Custom Drag Editor ---
function applyPreset(presetId) {
  prefs.preset = presetId;
  savePrefs();
  const visible = new Set(LAYOUT_PRESETS[presetId] || LAYOUT_PRESETS.standard);
  for (const group of document.querySelectorAll('.control-group')) {
    const id = group.dataset.control;
    group.hidden = !visible.has(id);
  }
  for (const btn of document.querySelectorAll('#presetButtons .choice-btn')) {
    btn.classList.toggle('selected', btn.dataset.preset === presetId);
  }
}

function applySavedPositions() {
  try {
    const saved = JSON.parse(localStorage.getItem(STORAGE_KEY) || '{}');
    for (const [id, pos] of Object.entries(saved)) {
      const el = document.querySelector(`[data-control="${id}"]`);
      if (el && typeof pos.left === 'string' && typeof pos.top === 'string') {
        el.style.left = pos.left;
        el.style.top = pos.top;
        el.style.right = 'auto';
        el.style.bottom = 'auto';
        el.style.transform = 'none';
      }
    }
  } catch { /* ignore */ }
}

function saveControlPosition(id, leftPx, topPx) {
  let saved = {};
  try { saved = JSON.parse(localStorage.getItem(STORAGE_KEY) || '{}'); } catch { /* ignore */ }
  saved[id] = { left: `${leftPx}px`, top: `${topPx}px` };
  localStorage.setItem(STORAGE_KEY, JSON.stringify(saved));
}

editLayoutBtn.addEventListener('click', () => {
  editMode = !editMode;
  editLayoutBtn.setAttribute('aria-pressed', String(editMode));
  padSurface.classList.toggle('editing', editMode);
  editHint.hidden = !editMode;
});

let dragTarget = null;
let dragOffset = { x: 0, y: 0 };

padSurface.addEventListener('pointerdown', (e) => {
  if (!editMode) return;
  const group = e.target.closest('.control-group');
  if (!group) return;
  e.preventDefault();
  const rect = group.getBoundingClientRect();
  dragTarget = group;
  dragOffset = { x: e.clientX - rect.left, y: e.clientY - rect.top };
  group.setPointerCapture(e.pointerId);
});

padSurface.addEventListener('pointermove', (e) => {
  if (!editMode || !dragTarget) return;
  const left = Math.max(0, Math.min(window.innerWidth - dragTarget.offsetWidth, e.clientX - dragOffset.x));
  const top = Math.max(48, Math.min(window.innerHeight - dragTarget.offsetHeight, e.clientY - dragOffset.y));
  dragTarget.style.left = `${left}px`;
  dragTarget.style.top = `${top}px`;
  dragTarget.style.right = 'auto';
  dragTarget.style.bottom = 'auto';
  dragTarget.style.transform = 'none';
});

padSurface.addEventListener('pointerup', () => {
  if (!editMode || !dragTarget) return;
  saveControlPosition(dragTarget.dataset.control, parseFloat(dragTarget.style.left), parseFloat(dragTarget.style.top));
  dragTarget = null;
});

// --- Settings Modal (<dialog>) ---
function savePrefs() {
  localStorage.setItem(PREFS_KEY, JSON.stringify(prefs));
}

settingsBtn.addEventListener('click', () => {
  floatingStickToggle.checked = prefs.floatingStick;
  audioClickToggle.checked = prefs.audioClick;
  invertYToggle.checked = prefs.invertY;
  wakeLockToggle.checked = prefs.wakeLock;
  scaleSlider.value = prefs.scale;
  scaleLabel.textContent = `${Math.round(prefs.scale * 100)}%`;
  if (!window.isSecureContext) {
    gyroInfoText.innerHTML = 'You are on plain HTTP. For iOS Safari gyroscope access, start the server with <code>npm run start:https</code>.';
  }
  settingsDialog.showModal();
});

// Fallback for browsers without <dialog closedby="any"> (e.g. Safari)
if (!('closedBy' in HTMLDialogElement.prototype)) {
  const outside = (e, dialog) => {
    const r = dialog.getBoundingClientRect();
    return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
  };
  let pressedOutside = false;
  settingsDialog.addEventListener('pointerdown', (e) => { pressedOutside = outside(e, settingsDialog); });
  settingsDialog.addEventListener('pointerup', (e) => {
    if (pressedOutside && outside(e, settingsDialog)) settingsDialog.close();
  });
}

for (const btn of document.querySelectorAll('#presetButtons .choice-btn')) {
  btn.addEventListener('click', () => applyPreset(btn.dataset.preset));
}

floatingStickToggle.addEventListener('change', () => {
  prefs.floatingStick = floatingStickToggle.checked;
  savePrefs();
});

audioClickToggle.addEventListener('change', () => {
  prefs.audioClick = audioClickToggle.checked;
  savePrefs();
});

invertYToggle.addEventListener('change', () => {
  prefs.invertY = invertYToggle.checked;
  savePrefs();
});

scaleSlider.addEventListener('input', () => {
  prefs.scale = Number(scaleSlider.value);
  scaleLabel.textContent = `${Math.round(prefs.scale * 100)}%`;
  document.documentElement.style.setProperty('--control-scale', String(prefs.scale));
  savePrefs();
});

wakeLockToggle.addEventListener('change', () => {
  prefs.wakeLock = wakeLockToggle.checked;
  savePrefs();
  syncWakeLock();
});

resetLayoutBtn.addEventListener('click', () => {
  localStorage.removeItem(STORAGE_KEY);
  for (const el of document.querySelectorAll('.control-group')) {
    el.style.left = '';
    el.style.top = '';
    el.style.right = '';
    el.style.bottom = '';
    el.style.transform = '';
  }
  applyPreset('standard');
  settingsDialog.close();
});

document.documentElement.style.setProperty('--control-scale', String(prefs.scale || 1));
applyPreset(prefs.preset);
applySavedPositions();
connect();
