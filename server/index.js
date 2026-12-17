import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { WebSocketServer } from 'ws';
import { BOT_COLOR, ROOM_LIMITS, TANK_COLORS } from './constants.js';
import { RoomManager } from './roomManager.js';
import { ClientRateLimiter } from './security.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PUBLIC_DIR = path.resolve(__dirname, '..', 'public');

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
};

function sendJson(res, status, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'X-Content-Type-Options': 'nosniff',
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

function sendWs(ws, obj) {
  if (ws.readyState === 1) {
    ws.send(JSON.stringify(obj));
  }
}

export function createAppServer({ port = Number(process.env.PORT) || 3000, host = '0.0.0.0' } = {}) {
  const roomManager = new RoomManager();

  const server = http.createServer((req, res) => {
    const urlObj = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
    const pathname = urlObj.pathname;

    if (req.method === 'GET' && pathname === '/health') {
      return sendJson(res, 200, { ok: true, ...roomManager.getStats(), uptime: Math.round(process.uptime()) });
    }

    if (req.method === 'GET' && pathname === '/api/rooms') {
      return sendJson(res, 200, { rooms: roomManager.getPublicRooms() });
    }

    if (req.method === 'GET' && pathname === '/api/config') {
      return sendJson(res, 200, {
        colors: TANK_COLORS,
        botColor: BOT_COLOR,
        maxPlayers: ROOM_LIMITS.maxPlayersPerRoom,
      });
    }

    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.writeHead(405, { 'Content-Type': 'text/plain; charset=utf-8' });
      return res.end('Method Not Allowed');
    }

    const relPath = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '');
    const filePath = path.resolve(PUBLIC_DIR, relPath);

    // Prevent directory traversal outside public/
    if (!filePath.startsWith(PUBLIC_DIR)) {
      res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
      return res.end('Forbidden');
    }

    fs.stat(filePath, (err, stat) => {
      if (err || !stat.isFile()) {
        res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
        return res.end('Not Found');
      }

      const ext = path.extname(filePath).toLowerCase();
      const mime = MIME_TYPES[ext] || 'application/octet-stream';
      const cacheControl = ext === '.html' ? 'no-cache' : 'public, max-age=300';

      res.writeHead(200, {
        'Content-Type': mime,
        'Cache-Control': cacheControl,
        'X-Content-Type-Options': 'nosniff',
        'X-Frame-Options': 'SAMEORIGIN',
        'Referrer-Policy': 'no-referrer',
      });

      if (req.method === 'HEAD') return res.end();
      const stream = fs.createReadStream(filePath);
      stream.on('error', () => {
        if (!res.headersSent) res.writeHead(500);
        res.end();
      });
      stream.pipe(res);
    });
  });

  const wss = new WebSocketServer({
    server,
    maxPayload: ROOM_LIMITS.maxWsPayloadBytes,
  });

  // Periodic WebSocket heartbeat to drop half-open dead connections
  const heartbeat = setInterval(() => {
    for (const ws of wss.clients) {
      if (ws.isAlive === false) {
        ws.terminate();
        continue;
      }
      ws.isAlive = false;
      ws.ping();
    }
  }, 25000);

  wss.on('connection', (ws) => {
    ws.isAlive = true;
    ws.on('pong', () => {
      ws.isAlive = true;
    });

    const limiter = new ClientRateLimiter();
    let currentRoom = null;
    let currentPlayerId = null;

    const detachFromRoom = (immediate = false) => {
      if (currentRoom && currentPlayerId) {
        currentRoom.handleDisconnect(currentPlayerId, immediate);
      }
      currentRoom = null;
      currentPlayerId = null;
    };

    const bindSession = (room, player, reconnected = false) => {
      currentRoom = room;
      currentPlayerId = player.id;
      sendWs(ws, {
        type: 'welcome',
        playerId: player.id,
        token: player.token,
        roomCode: room.code,
        reconnected,
        chat: room.chat,
      });
      sendWs(ws, room.getRoomStatePayload());
      const mazePayload = room.engine.getMazePayload();
      if (mazePayload && room.engine.phase !== 'lobby') {
        sendWs(ws, { type: 'round_start', maze: mazePayload });
        sendWs(ws, room.engine.buildSnapshotForViewer(player.id));
      }
    };

    ws.on('message', (rawData) => {
      let msg;
      try {
        msg = JSON.parse(rawData.toString());
      } catch {
        return;
      }
      if (!msg || typeof msg !== 'object' || typeof msg.type !== 'string') return;

      // High-frequency input channel (separate strict rate bucket)
      if (msg.type === 'i') {
        if (!limiter.allowInput()) {
          if (limiter.isAbusive()) ws.close(4008, 'Rate limit exceeded');
          return;
        }
        if (currentRoom && currentPlayerId) {
          currentRoom.handleInput(currentPlayerId, msg);
        }
        return;
      }

      if (!limiter.allowGeneral()) {
        if (limiter.isAbusive()) ws.close(4008, 'Rate limit exceeded');
        return;
      }

      switch (msg.type) {
        case 'ping': {
          const clientTs = Number(msg.t) || Date.now();
          if (currentRoom && currentPlayerId) {
            const p = currentRoom.players.get(currentPlayerId);
            if (p && Number.isFinite(msg.rtt) && msg.rtt >= 0 && msg.rtt < 5000) {
              p.ping = Math.round(msg.rtt);
            }
          }
          sendWs(ws, { type: 'pong', t: clientTs });
          break;
        }

        case 'create_room': {
          detachFromRoom(true);
          const res = roomManager.createRoom(ws, {
            name: msg.name,
            color: msg.color,
            soloBot: Boolean(msg.soloBot),
            isPublic: Boolean(msg.isPublic),
          });
          if (res.error) return sendWs(ws, { type: 'error', message: res.error });
          bindSession(res.room, res.player, false);
          if (msg.soloBot) {
            res.room.startMatch(res.player.id);
          }
          break;
        }

        case 'join_room': {
          detachFromRoom(true);
          const res = roomManager.joinRoom(ws, msg.code, {
            name: msg.name,
            color: msg.color,
          });
          if (res.error) return sendWs(ws, { type: 'error', message: res.error });
          bindSession(res.room, res.player, false);
          break;
        }

        case 'reconnect': {
          detachFromRoom(true);
          const res = roomManager.reconnect(ws, msg.code, msg.token);
          if (res.error) return sendWs(ws, { type: 'reconnect_failed', message: res.error });
          bindSession(res.room, res.player, true);
          break;
        }

        case 'leave_room': {
          detachFromRoom(true);
          sendWs(ws, { type: 'left_room' });
          break;
        }

        case 'update_profile': {
          if (currentRoom && currentPlayerId) {
            currentRoom.updatePlayerProfile(currentPlayerId, msg.name, msg.color);
          }
          break;
        }

        case 'update_settings': {
          if (!currentRoom || !currentPlayerId) return;
          const res = currentRoom.updateSettings(currentPlayerId, msg.settings);
          if (res.error) sendWs(ws, { type: 'error', message: res.error });
          break;
        }

        case 'add_bot': {
          if (!currentRoom || !currentPlayerId) return;
          const res = currentRoom.addBot(currentPlayerId);
          if (res.error) sendWs(ws, { type: 'error', message: res.error });
          break;
        }

        case 'remove_bot': {
          if (!currentRoom || !currentPlayerId) return;
          const res = currentRoom.removeBot(currentPlayerId, msg.botId);
          if (res.error) sendWs(ws, { type: 'error', message: res.error });
          break;
        }

        case 'kick_player': {
          if (!currentRoom || !currentPlayerId) return;
          const res = currentRoom.kickPlayer(currentPlayerId, msg.targetId);
          if (res.error) sendWs(ws, { type: 'error', message: res.error });
          break;
        }

        case 'start_match': {
          if (!currentRoom || !currentPlayerId) return;
          const res = currentRoom.startMatch(currentPlayerId);
          if (res.error) sendWs(ws, { type: 'error', message: res.error });
          break;
        }

        case 'return_lobby': {
          if (!currentRoom || !currentPlayerId) return;
          const res = currentRoom.returnToLobby(currentPlayerId);
          if (res.error) sendWs(ws, { type: 'error', message: res.error });
          break;
        }

        case 'chat': {
          if (!currentRoom || !currentPlayerId) return;
          if (!limiter.allowChat()) {
            return sendWs(ws, { type: 'error', message: 'Bạn gửi tin nhắn quá nhanh.' });
          }
          currentRoom.handleChat(currentPlayerId, msg.text);
          break;
        }

        default:
          break;
      }
    });

    ws.on('close', () => {
      detachFromRoom(false);
    });
  });

  const closeAll = () =>
    new Promise((resolve) => {
      clearInterval(heartbeat);
      roomManager.destroyAll();
      wss.close(() => {
        server.close(() => resolve());
      });
    });

  return {
    server,
    wss,
    roomManager,
    start: () =>
      new Promise((resolve) => {
        server.listen(port, host, () => {
          const addr = server.address();
          resolve({ port: addr.port, host });
        });
      }),
    close: closeAll,
  };
}

// Run directly when executed as main entry point
if (process.argv[1] && path.resolve(process.argv[1]).toLowerCase() === __filename.toLowerCase()) {
  const port = Number(process.env.PORT) || 3000;
  const app = createAppServer({ port });
  app.start().then(({ port: boundPort }) => {
    console.log(`[Tank Trouble Online] Authoritative server running at http://localhost:${boundPort}`);
  });

  const shutdown = async () => {
    console.log('\n[Tank Trouble Online] Shutting down gracefully...');
    await app.close();
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}
