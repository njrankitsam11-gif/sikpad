import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import dgram from 'node:dgram';
import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { AVAILABLE_KEYS, MacInputMapper, PRESETS } from './lib/input_mapper.mjs';
import { MinimalWebSocketServer } from './lib/ws_server.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT || 8765);
const UDP_PORT = Number(process.env.UDP_PORT || 8766);
const USE_HTTPS = process.argv.includes('--https');

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
};

function getLanIPs() {
  const nets = os.networkInterfaces();
  const ips = [];
  for (const [name, addrs] of Object.entries(nets)) {
    if (!addrs) continue;
    for (const addr of addrs) {
      if (addr.family === 'IPv4' && !addr.internal) {
        ips.push({ iface: name, address: addr.address });
      }
    }
  }
  // Prefer en0 (Mac Wi-Fi) first
  ips.sort((a, b) => (a.iface === 'en0' ? -1 : b.iface === 'en0' ? 1 : 0));
  return ips;
}

function ensureSelfSignedCert() {
  const certDir = path.join(DATA_DIR, '.certs');
  const keyPath = path.join(certDir, 'key.pem');
  const certPath = path.join(certDir, 'cert.pem');
  if (!fs.existsSync(certDir)) fs.mkdirSync(certDir, { recursive: true });
  if (!fs.existsSync(keyPath) || !fs.existsSync(certPath)) {
    console.log('[https] Generating self-signed certificate for local Wi-Fi...');
    execFileSync('openssl', [
      'req', '-x509', '-newkey', 'rsa:2048',
      '-keyout', keyPath, '-out', certPath,
      '-days', '365', '-nodes',
      '-subj', '/CN=PocketPad.local',
    ], { stdio: 'ignore' });
  }
  return {
    key: fs.readFileSync(keyPath),
    cert: fs.readFileSync(certPath),
  };
}

const DATA_DIR = process.env.POCKETPAD_DATA_DIR || __dirname;
if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
const mapper = new MacInputMapper(
  path.join(__dirname, 'native', 'mac_input_bridge'),
  path.join(DATA_DIR, 'profiles.json')
);

const server = USE_HTTPS
  ? https.createServer(ensureSelfSignedCert(), handleHttp)
  : http.createServer(handleHttp);

const wss = new MinimalWebSocketServer(server);
const udpServer = dgram.createSocket('udp4');
const udpSubscribers = new Map(); // "ip:port" -> { address, port, lastSeen }

// Connected WebSocket groups
const controllers = new Map(); // playerNum -> { client, name, lastState }
const gameClients = new Set();
const hostClients = new Set();

const PAIR_FILE = path.join(DATA_DIR, 'pair_token.json');
function loadOrCreatePairToken() {
  try {
    if (fs.existsSync(PAIR_FILE)) {
      const saved = JSON.parse(fs.readFileSync(PAIR_FILE, 'utf8'));
      if (saved.token && saved.expiresAt > Date.now()) {
        return saved.token;
      }
    }
  } catch { /* ignore */ }
  const fresh = crypto.randomBytes(3).toString('hex').toUpperCase();
  savePairToken(fresh);
  return fresh;
}
function savePairToken(token) {
  try {
    fs.writeFileSync(PAIR_FILE, JSON.stringify({
      token,
      expiresAt: Date.now() + 24 * 60 * 60 * 1000,
    }));
  } catch { /* ignore */ }
}
let pairToken = loadOrCreatePairToken();

function nextPlayerSlot() {
  for (let p = 1; p <= 4; p++) {
    if (!controllers.has(p)) return p;
  }
  return controllers.size + 1;
}

function resolveStaticPath(reqPath) {
  if (reqPath === '/' || reqPath === '/controller') {
    return path.join(__dirname, 'public', 'index.html');
  }
  if (reqPath === '/host') {
    return path.join(__dirname, 'public', 'host.html');
  }
  if (reqPath === '/demo') {
    return path.join(__dirname, 'examples', 'space-dodge.html');
  }
  if (reqPath.startsWith('/sdk/')) {
    return path.join(__dirname, reqPath);
  }
  if (reqPath.startsWith('/examples/')) {
    return path.join(__dirname, reqPath);
  }
  return path.join(__dirname, 'public', reqPath);
}

function handleHttp(req, res) {
  const url = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);

  if (url.pathname === '/manifest.json') {
    const manifestPath = path.join(__dirname, 'public', 'manifest.json');
    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    const pair = url.searchParams.get('pair');
    if (pair && pair === pairToken) {
      manifest.start_url = `/?pair=${encodeURIComponent(pair)}`;
    }
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end(JSON.stringify(manifest));
    return;
  }

  if (url.pathname === '/api/info') {
    const ips = getLanIPs();
    const proto = USE_HTTPS ? 'https' : 'http';
    const primaryIp = ips[0]?.address || 'localhost';
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({
      protocol: proto,
      port: PORT,
      udpPort: UDP_PORT,
      primaryUrl: `${proto}://${primaryIp}:${PORT}`,
      pairToken,
      pairUrl: `${proto}://${primaryIp}:${PORT}/?pair=${pairToken}`,
      urls: ips.map((x) => `${proto}://${x.address}:${PORT}`),
      bridgeTrusted: mapper.trusted,
      bridgeEnabled: mapper.enabled,
      preset: mapper.presetId,
      presets: mapper.getAllPresets(),
      availableKeys: AVAILABLE_KEYS,
      config: mapper.config,
      players: Array.from(controllers.keys()),
    }));
    return;
  }

  const filePath = path.normalize(resolveStaticPath(url.pathname));
  if (!filePath.startsWith(__dirname)) {
    res.writeHead(403);
    res.end('Forbidden');
    return;
  }

  fs.readFile(filePath, (err, data) => {
    if (err) {
      res.writeHead(404, { 'Content-Type': 'text/plain' });
      res.end('Not found');
      return;
    }
    const ext = path.extname(filePath).toLowerCase();
    let body = data;
    // Inject ?pair= into <link rel="manifest"> server-side so iOS Add to Home Screen preserves the pairing token
    if ((url.pathname === '/' || url.pathname === '/controller') && ext === '.html') {
      const pair = url.searchParams.get('pair');
      if (pair && pair === pairToken) {
        body = data
          .toString('utf8')
          .replace(
            'href="/manifest.json"',
            `href="/manifest.json?pair=${encodeURIComponent(pair)}"`
          );
      }
    }
    res.writeHead(200, {
      'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
      'Cache-Control': 'no-store',
    });
    res.end(body);
  });
}

function broadcastJson(set, payload) {
  const raw = typeof payload === 'string' ? payload : JSON.stringify(payload);
  for (const client of set) {
    if (client.readyState === 1) client.send(raw);
  }
}

function broadcastUdp(payload) {
  if (udpSubscribers.size === 0) return;
  const buf = Buffer.from(typeof payload === 'string' ? payload : JSON.stringify(payload));
  const now = Date.now();
  for (const [key, sub] of udpSubscribers) {
    if (now - sub.lastSeen > 30000) {
      udpSubscribers.delete(key);
      continue;
    }
    udpServer.send(buf, sub.port, sub.address);
  }
}

function emitHostSnapshot() {
  mapper.refreshStatus();
  const ips = getLanIPs();
  const proto = USE_HTTPS ? 'https' : 'http';
  const primaryIp = ips[0]?.address || 'localhost';
  broadcastJson(hostClients, {
    type: 'host_status',
    bridgeTrusted: mapper.trusted,
    bridgeEnabled: mapper.enabled,
    preset: mapper.presetId,
    config: mapper.config,
    pairToken,
    pairUrl: `${proto}://${primaryIp}:${PORT}/?pair=${pairToken}`,
    players: Array.from(controllers.entries()).map(([player, info]) => ({
      player,
      name: info.name,
    })),
    gameClients: gameClients.size,
    udpClients: udpSubscribers.size,
  });
}

wss.on('connection', (client, req) => {
  const url = new URL(req.url || '/', 'http://localhost');
  const role = url.searchParams.get('role') || 'controller';

  if (role === 'controller') {
    const token = url.searchParams.get('pair') || '';
    if (token !== pairToken) {
      client.send(JSON.stringify({
        type: 'pair_required',
        message: 'Scan the QR code on your Mac Host to unlock this controller.',
      }));
      client.close(4001);
      return;
    }

    const player = nextPlayerSlot();
    const deviceName = url.searchParams.get('name') || `Player ${player}`;
    controllers.set(player, { client, name: deviceName, lastState: null });

    client.send(JSON.stringify({ type: 'welcome', player, preset: mapper.presetId }));
    broadcastJson(gameClients, { type: 'player_joined', player, name: deviceName });
    emitHostSnapshot();

    client.on('message', (raw) => {
      let msg;
      try {
        msg = JSON.parse(raw);
      } catch {
        return;
      }

      if (msg.type === 'ping') {
        client.send(JSON.stringify({ type: 'pong', t: msg.t }));
        return;
      }

      if (msg.type === 'state') {
        const packet = { ...msg, player, ts: Date.now() };
        const entry = controllers.get(player);
        if (entry) entry.lastState = packet;

        // Player 1 drives the Mac OS input bridge when enabled
        if (player === 1) {
          mapper.applyControllerState(packet);
        }

        const serialized = JSON.stringify(packet);
        broadcastJson(gameClients, serialized);
        broadcastJson(hostClients, serialized);
        broadcastUdp(serialized);
      }
    });

    client.on('close', () => {
      controllers.delete(player);
      if (player === 1) mapper.reset();
      broadcastJson(gameClients, { type: 'player_left', player });
      emitHostSnapshot();
    });
    return;
  }

  if (role === 'game') {
    gameClients.add(client);
    client.send(JSON.stringify({
      type: 'game_welcome',
      players: Array.from(controllers.keys()),
    }));
    emitHostSnapshot();

    client.on('message', (raw) => {
      let msg;
      try {
        msg = JSON.parse(raw);
      } catch {
        return;
      }
      // Forward game -> controller feedback (hud text, vibrate, led color)
      if (msg.type === 'hud' || msg.type === 'vibrate' || msg.type === 'led') {
        const targetPlayer = msg.player || 1;
        const target = controllers.get(targetPlayer);
        if (target && target.client.readyState === 1) {
          target.client.send(JSON.stringify(msg));
        }
      }
    });

    client.on('close', () => {
      gameClients.delete(client);
      emitHostSnapshot();
    });
    return;
  }

  if (role === 'host') {
    hostClients.add(client);
    emitHostSnapshot();

    client.on('message', (raw) => {
      let msg;
      try {
        msg = JSON.parse(raw);
      } catch {
        return;
      }
      if (msg.type === 'set_preset') {
        mapper.setPreset(msg.preset);
        emitHostSnapshot();
      } else if (msg.type === 'set_enabled') {
        mapper.setEnabled(msg.enabled);
        emitHostSnapshot();
      } else if (msg.type === 'set_button') {
        mapper.updateCustomButton(msg.button, msg.target);
        emitHostSnapshot();
      } else if (msg.type === 'set_tuning') {
        mapper.updateTuning(msg);
        emitHostSnapshot();
      } else if (msg.type === 'rotate_pair') {
        pairToken = crypto.randomBytes(3).toString('hex').toUpperCase();
        savePairToken(pairToken);
        for (const { client: c } of controllers.values()) {
          c.send(JSON.stringify({ type: 'pair_required', message: 'Host generated a new QR code. Please scan again.' }));
          c.close(4001);
        }
        emitHostSnapshot();
      } else if (msg.type === 'refresh_status') {
        emitHostSnapshot();
      }
    });

    client.on('close', () => {
      hostClients.delete(client);
    });
  }
});

// UDP API for Unity / Godot / Unreal / Python / C++ games
udpServer.on('message', (buf, rinfo) => {
  const key = `${rinfo.address}:${rinfo.port}`;
  let msg;
  try {
    msg = JSON.parse(buf.toString('utf8'));
  } catch {
    return;
  }
  if (msg.type === 'subscribe' || msg.type === 'heartbeat') {
    udpSubscribers.set(key, { address: rinfo.address, port: rinfo.port, lastSeen: Date.now() });
    udpServer.send(Buffer.from(JSON.stringify({ type: 'subscribed', players: Array.from(controllers.keys()) })), rinfo.port, rinfo.address);
  } else if (msg.type === 'hud' || msg.type === 'vibrate' || msg.type === 'led') {
    const target = controllers.get(msg.player || 1);
    if (target && target.client.readyState === 1) {
      target.client.send(JSON.stringify(msg));
    }
  }
});

udpServer.bind(UDP_PORT, '0.0.0.0');

server.listen(PORT, '0.0.0.0', () => {
  const ips = getLanIPs();
  const proto = USE_HTTPS ? 'https' : 'http';
  const wsProto = USE_HTTPS ? 'wss' : 'ws';
  const primary = ips[0]?.address || 'localhost';

  console.log('\n========================================');
  console.log('  PocketPad Server Running!');
  console.log('========================================');
  console.log(`  iPhone/iPad URL : ${proto}://${primary}:${PORT}`);
  console.log(`  Mac Host Panel  : ${proto}://localhost:${PORT}/host`);
  console.log(`  Playable Demo   : ${proto}://localhost:${PORT}/demo`);
  console.log(`  Game Dev WS API : ${wsProto}://localhost:${PORT}/?role=game`);
  console.log(`  Game Dev UDP    : 127.0.0.1:${UDP_PORT}`);
  console.log('----------------------------------------');
  if (mapper.trusted === false) {
    console.log('  [!] macOS Accessibility permission not yet granted.');
    console.log('      For existing Mac games: System Settings -> Privacy & Security -> Accessibility');
    console.log('      (Game Dev WS/UDP API works immediately without this permission.)');
  } else if (mapper.trusted === true) {
    console.log('  [OK] macOS Accessibility Input Bridge active.');
  }
  if (!USE_HTTPS) {
    console.log('  Tip: Run `npm run start:https` if you want iOS Safari Gyroscope/Motion controls.');
  }
  console.log('========================================\n');
});

process.on('SIGINT', () => {
  mapper.close();
  udpServer.close();
  server.close(() => process.exit(0));
});
