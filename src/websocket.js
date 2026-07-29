import crypto from 'node:crypto';
import { log } from './logger.js';

const MAX_EVENT_BYTES = 64 * 1024;
const MAX_CONNECTIONS_PER_RUN = 20;
const MAX_CLIENT_FRAME_BYTES = 8 * 1024;

function frame(payload, opcode = 0x1) {
  const data = Buffer.isBuffer(payload) ? payload : Buffer.from(String(payload));
  if (data.length > MAX_EVENT_BYTES) throw new Error('WebSocket event exceeds the local transport limit.');
  if (data.length < 126) return Buffer.concat([Buffer.from([0x80 | opcode, data.length]), data]);
  const header = Buffer.alloc(4);
  header[0] = 0x80 | opcode;
  header[1] = 126;
  header.writeUInt16BE(data.length, 2);
  return Buffer.concat([header, data]);
}


function parseClientFrame(data, offset) {
  if (data.length - offset < 2) throw new Error('WebSocket frame is incomplete.');
  const first = data[offset];
  const second = data[offset + 1];
  const finished = (first & 0x80) !== 0;
  const opcode = first & 0x0f;
  const masked = (second & 0x80) !== 0;
  let length = second & 0x7f;
  let cursor = offset + 2;

  if (!finished) throw new Error('Fragmented client frames are not supported.');
  if (!masked) throw new Error('Client WebSocket frames must be masked.');
  if (length === 126) {
    if (data.length - cursor < 2) throw new Error('WebSocket frame length is incomplete.');
    length = data.readUInt16BE(cursor);
    cursor += 2;
  } else if (length === 127) {
    throw new Error('Large client WebSocket frames are not supported.');
  }
  if (length > MAX_CLIENT_FRAME_BYTES) throw new Error('WebSocket client payload is too large.');
  if (data.length - cursor < 4 + length) throw new Error('WebSocket frame payload is incomplete.');
  const mask = data.subarray(cursor, cursor + 4);
  cursor += 4;
  const payload = Buffer.alloc(length);
  for (let index = 0; index < length; index += 1) {
    payload[index] = data[cursor + index] ^ mask[index % 4];
  }
  return { opcode, payload, nextOffset: cursor + length };
}

function rejectUpgrade(socket, status, message) {
  socket.end(
    `HTTP/1.1 ${status} ${message}\r\n` +
      'Connection: close\r\n' +
      'Content-Type: text/plain; charset=utf-8\r\n' +
      `Content-Length: ${Buffer.byteLength(message)}\r\n\r\n${message}`,
  );
}

export class RealtimeHub {
  constructor({ getRun, authorize }) {
    this.connections = new Map();
    this.getRun = getRun;
    this.authorize = authorize;
  }

  async upgrade(request, socket) {
    try {
      const url = new URL(request.url, 'http://ruletwin.local');
      const runId = url.searchParams.get('runId');
      const token = url.searchParams.get('token');
      const key = request.headers['sec-websocket-key'];
      const version = request.headers['sec-websocket-version'];

      if (url.pathname !== '/ws' || !runId || !token || !key || version !== '13') {
        rejectUpgrade(socket, 400, 'Invalid WebSocket request');
        return;
      }
      const origin = request.headers.origin;
      const host = request.headers.host;
      if (origin && new URL(origin).host !== host) {
        rejectUpgrade(socket, 403, 'Origin not allowed');
        return;
      }

      // Run ownership + tenant is resolved through the backend contract (never SQLite directly),
      // then the run-scoped realtime token is verified against that authoritative run.
      const run = await this.getRun(runId);
      if (!run) {
        rejectUpgrade(socket, 404, 'Simulation run not found');
        return;
      }
      this.authorize(token, run);

      const current = this.connections.get(runId) || new Set();
      if (current.size >= MAX_CONNECTIONS_PER_RUN) {
        rejectUpgrade(socket, 429, 'Too many realtime connections');
        return;
      }

      const accept = crypto
        .createHash('sha1')
        .update(`${key}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`)
        .digest('base64');
      socket.write(
        'HTTP/1.1 101 Switching Protocols\r\n' +
          'Upgrade: websocket\r\n' +
          'Connection: Upgrade\r\n' +
          `Sec-WebSocket-Accept: ${accept}\r\n\r\n`,
      );

      current.add(socket);
      this.connections.set(runId, current);
      const cleanup = () => {
        current.delete(socket);
        if (current.size === 0) this.connections.delete(runId);
      };
      socket.on('close', cleanup);
      socket.on('end', cleanup);
      socket.on('error', cleanup);
      socket.on('data', (data) => this.handleClientFrame(socket, data));

      socket.write(frame(JSON.stringify({ type: 'run.snapshot', run })));
    } catch (error) {
      log('warn', 'websocket.upgrade.rejected', { error });
      if (!socket.destroyed) rejectUpgrade(socket, error.status || 401, error.message || 'Unauthorized');
    }
  }

  handleClientFrame(socket, data) {
    try {
      if (!Buffer.isBuffer(data) || data.length > MAX_CLIENT_FRAME_BYTES) {
        throw new Error('WebSocket client frame exceeds the local transport limit.');
      }
      let offset = 0;
      while (offset < data.length) {
        const parsed = parseClientFrame(data, offset);
        offset = parsed.nextOffset;
        if (parsed.opcode === 0x8) {
          socket.end(frame(parsed.payload, 0x8));
          return;
        }
        if (parsed.opcode === 0x9) socket.write(frame(parsed.payload, 0x0a));
        else if (parsed.opcode !== 0x0a) throw new Error('Only close, ping, and pong client frames are supported.');
      }
    } catch (error) {
      log('warn', 'websocket.client-frame.rejected', { error });
      socket.destroy();
    }
  }

  send(runId, event) {
    const payload = frame(JSON.stringify(event));
    for (const socket of this.connections.get(runId) || []) {
      try {
        socket.write(payload);
      } catch (error) {
        log('warn', 'websocket.send.failed', { runId, error });
        socket.destroy();
      }
    }
  }

  close() {
    for (const sockets of this.connections.values()) {
      for (const socket of sockets) socket.destroy();
    }
    this.connections.clear();
  }
}
