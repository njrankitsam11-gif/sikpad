import { execFileSync, spawn } from 'node:child_process';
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
const USE_TUNNEL = process.argv.includes('--tunnel');
const HOSTED_ADMIN_BASE = 'https://sikpad.vercel.app/admin';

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

const ADMIN_TOKEN_FILE = path.join(DATA_DIR, 'admin_token.json');
function loadOrCreateAdminToken() {
  try {
    if (fs.existsSync(ADMIN_TOKEN_FILE)) {
      const saved = JSON.parse(fs.readFileSync(ADMIN_TOKEN_FILE, 'utf8'));
      if (saved.token) return saved.token;
    }
  } catch { /* ignore */ }
  const fresh = crypto.randomBytes(8).toString('hex');
  try { fs.writeFileSync(ADMIN_TOKEN_FILE, JSON.stringify({ token: fresh })); } catch { /* ignore */ }
  return fresh;
}
const adminToken = loadOrCreateAdminToken();
let tunnelUrl = null;
let tunnelProc = null;

function startTunnel() {
  if (!USE_TUNNEL || tunnelProc) return;
  try {
    tunnelProc = spawn('cloudflared', ['tunnel', '--url', `http://127.0.0.1:${PORT}`], {
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const onOut = (chunk) => {
      const m = chunk.toString().match(/https:\/\/[a-z0-9-]+\.trycloudflare\.com/i);
      if (m) {
        tunnelUrl = m[0];
        console.log(`  Secure Tunnel   : ${tunnelUrl}`);
        emitHostSnapshot();
      }
    };
    tunnelProc.stdout.on('data', onOut);
    tunnelProc.stderr.on('data', onOut);
    tunnelProc.on('error', () => {
      console.warn('[tunnel] cloudflared not installed. Install with `brew install cloudflared` for public HTTPS tunnels.');
    });
  } catch { /* ignore */ }
}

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
  if (reqPath === '/admin') {
    return path.join(__dirname, 'public', 'admin.html');
  }
  if (reqPath === '/hub') {
    return path.join(__dirname, 'public', 'hub.html');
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

  if (req.method === 'OPTIONS') {
    res.writeHead(204, {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'GET, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type',
    });
    res.end();
    return;
  }

  if (url.pathname === '/api/info') {
    const ips = getLanIPs();
    const proto = USE_HTTPS ? 'https' : 'http';
    const primaryIp = ips[0]?.address || 'localhost';
    const primaryUrl = `${proto}://${primaryIp}:${PORT}`;
    const secureHost = tunnelUrl || (USE_HTTPS ? primaryUrl : primaryUrl);
    res.writeHead(200, {
      'Content-Type': 'application/json',
      'Access-Control-Allow-Origin': '*',
    });
    res.end(JSON.stringify({
      protocol: proto,
      port: PORT,
      udpPort: UDP_PORT,
      primaryUrl,
      tunnelUrl,
      adminToken,
      hostedAdminUrl: `${HOSTED_ADMIN_BASE}?host=${encodeURIComponent(secureHost)}&token=${encodeURIComponent(adminToken)}`,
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
    res.writeHead(200, {
      'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
      'Cache-Control': 'no-store',
    });
    res.end(data);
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
  broadcastJson(hostClients, {
    type: 'host_status',
    bridgeTrusted: mapper.trusted,
    bridgeEnabled: mapper.enabled,
    preset: mapper.presetId,
    config: mapper.config,
    tunnelUrl,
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

      if (msg.type === 'set_preset' && PRESETS[msg.preset]) {
        mapper.setPreset(msg.preset);
        emitHostSnapshot();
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
    const reqToken = url.searchParams.get('token');
    const isLocalOrigin = (req.headers.host || '').startsWith('localhost') || (req.headers.host || '').startsWith('127.0.0.1');
    if (reqToken !== adminToken && !isLocalOrigin) {
      client.send(JSON.stringify({ type: 'auth_error', message: 'Invalid or missing Admin Token.' }));
      client.close(4003);
      return;
    }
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
      } else if (msg.type === 'kick_player') {
        const target = controllers.get(Number(msg.player));
        if (target) {
          target.client.close(4002);
          controllers.delete(Number(msg.player));
          emitHostSnapshot();
        }
      } else if (msg.type === 'test_hud') {
        const target = controllers.get(Number(msg.player || 1));
        if (target && target.client.readyState === 1) {
          target.client.send(JSON.stringify({ type: 'hud', text: String(msg.text || 'SikPad Admin Ping') }));
        }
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
  startTunnel();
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
  if (tunnelProc) tunnelProc.kill();
  mapper.close();
  udpServer.close();
  server.close(() => process.exit(0));
});
