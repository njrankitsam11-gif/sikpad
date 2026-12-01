import crypto from 'node:crypto';
import { EventEmitter } from 'node:events';

const WS_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';

/**
 * Minimal zero-dependency RFC 6455 WebSocket server over Node HTTP/HTTPS upgrade.
 */
export class MinimalWebSocketServer extends EventEmitter {
  constructor(httpServer) {
    super();
    this.clients = new Set();
    httpServer.on('upgrade', (req, socket) => this.#handleUpgrade(req, socket));
  }

  #handleUpgrade(req, socket) {
    const key = req.headers['sec-websocket-key'];
    const upgrade = (req.headers.upgrade || '').toLowerCase();
    if (!key || upgrade !== 'websocket') {
      socket.destroy();
      return;
    }

    const accept = crypto
      .createHash('sha1')
      .update(key + WS_GUID)
      .digest('base64');

    socket.write(
      [
        'HTTP/1.1 101 Switching Protocols',
        'Upgrade: websocket',
        'Connection: Upgrade',
        `Sec-WebSocket-Accept: ${accept}`,
        '\r\n',
      ].join('\r\n')
    );

    socket.setNoDelay(true);
    const client = new WSClient(socket, req);
    this.clients.add(client);
    client.on('close', () => this.clients.delete(client));
    this.emit('connection', client, req);
  }
}

class WSClient extends EventEmitter {
  constructor(socket, req) {
    super();
    this.socket = socket;
    this.req = req;
    this.readyState = 1; // OPEN
    this.#buffer = Buffer.alloc(0);
    this.#fragments = [];
    this.#fragmentOpcode = 0;

    socket.on('data', (chunk) => this.#onData(chunk));
    socket.on('close', () => this.#cleanup());
    socket.on('error', () => this.#cleanup());
  }

  #buffer;
  #fragments;
  #fragmentOpcode;

  send(data) {
    if (this.readyState !== 1 || this.socket.destroyed) return;
    const payload = Buffer.isBuffer(data) ? data : Buffer.from(String(data), 'utf8');
    const len = payload.length;
    let header;

    if (len < 126) {
      header = Buffer.alloc(2);
      header[0] = 0x81; // FIN + text
      header[1] = len;
    } else if (len < 65536) {
      header = Buffer.alloc(4);
      header[0] = 0x81;
      header[1] = 126;
      header.writeUInt16BE(len, 2);
    } else {
      header = Buffer.alloc(10);
      header[0] = 0x81;
      header[1] = 127;
      header.writeBigUInt64BE(BigInt(len), 2);
    }

    this.socket.write(Buffer.concat([header, payload]));
  }

  close(code = 1000) {
    if (this.readyState !== 1) return;
    this.readyState = 3;
    const payload = Buffer.alloc(2);
    payload.writeUInt16BE(code, 0);
    this.#sendControl(0x08, payload);
    this.socket.end();
  }

  #sendControl(opcode, payload = Buffer.alloc(0)) {
    if (this.socket.destroyed) return;
    const header = Buffer.from([0x80 | opcode, payload.length]);
    this.socket.write(Buffer.concat([header, payload]));
  }

  #onData(chunk) {
    this.#buffer = Buffer.concat([this.#buffer, chunk]);
    while (this.#buffer.length >= 2) {
      const b0 = this.#buffer[0];
      const b1 = this.#buffer[1];
      const fin = (b0 & 0x80) !== 0;
      const opcode = b0 & 0x0f;
      const masked = (b1 & 0x80) !== 0;
      let payloadLen = b1 & 0x7f;
      let offset = 2;

      if (payloadLen === 126) {
        if (this.#buffer.length < 4) return;
        payloadLen = this.#buffer.readUInt16BE(2);
        offset = 4;
      } else if (payloadLen === 127) {
        if (this.#buffer.length < 10) return;
        payloadLen = Number(this.#buffer.readBigUInt64BE(2));
        offset = 10;
      }

      const maskLen = masked ? 4 : 0;
      if (this.#buffer.length < offset + maskLen + payloadLen) return;

      const maskKey = masked ? this.#buffer.subarray(offset, offset + 4) : null;
      offset += maskLen;
      const payload = Buffer.from(this.#buffer.subarray(offset, offset + payloadLen));
      this.#buffer = this.#buffer.subarray(offset + payloadLen);

      if (masked && maskKey) {
        for (let i = 0; i < payload.length; i++) {
          payload[i] ^= maskKey[i & 3];
        }
      }

      if (opcode === 0x08) {
        this.close();
        return;
      }
      if (opcode === 0x09) {
        this.#sendControl(0x0a, payload); // pong
        continue;
      }
      if (opcode === 0x0a) {
        continue; // ignore pong
      }

      if (opcode !== 0x00) {
        this.#fragmentOpcode = opcode;
        this.#fragments = [payload];
      } else {
        this.#fragments.push(payload);
      }

      if (fin) {
        const full = Buffer.concat(this.#fragments);
        this.#fragments = [];
        if (this.#fragmentOpcode === 0x01) {
          this.emit('message', full.toString('utf8'));
        }
      }
    }
  }

  #cleanup() {
    if (this.readyState === 3) return;
    this.readyState = 3;
    this.emit('close');
  }
}
