import {
  BOT_COLOR,
  BROADCAST_EVERY_N_TICKS,
  DEFAULT_ROOM_SETTINGS,
  ROOM_LIMITS,
  TANK_COLORS,
  TICK_DT,
} from './constants.js';
import { GameEngine } from './gameEngine.js';
import {
  generateId,
  generateRoomCode,
  generateToken,
  sanitizeChat,
  sanitizeColor,
  sanitizeInputPacket,
  sanitizeName,
  sanitizeRoomCode,
  sanitizeSettingsPatch,
} from './security.js';

function safeSend(ws, obj) {
  if (ws && ws.readyState === 1) {
    ws.send(JSON.stringify(obj));
  }
}

class Room {
  constructor(code, onEmpty) {
    this.code = code;
    this.onEmpty = onEmpty;
    this.hostId = null;
    this.settings = { ...DEFAULT_ROOM_SETTINGS };
    this.players = new Map(); // id -> human player object
    this.bots = []; // array of bot participant objects
    this.chat = [];
    this.createdAt = Date.now();
    this.lastActivityAt = Date.now();

    this.tickTimer = null;
    this.lastTickMs = 0;
    this.accumulator = 0;
    this.tickCounter = 0;

    this.engine = new GameEngine(this.settings, {
      onRoundStart: (mazePayload) => {
        this.broadcast({ type: 'round_start', maze: mazePayload });
        this.broadcastRoomState();
      },
      onRoundEnd: (result) => {
        this.broadcast({ type: 'round_end', result });
        this.broadcastRoomState();
      },
    });
  }

  getAllParticipants() {
    const humans = Array.from(this.players.values()).filter((p) => p.connected || p.disconnectTimer);
    return [...humans, ...this.bots];
  }

  getTotalSlotCount() {
    return this.players.size + this.bots.length;
  }

  pickAvailableColor(preferredId) {
    const used = new Set(Array.from(this.players.values()).map((p) => p.color));
    if (preferredId && !used.has(preferredId)) return preferredId;
    for (const c of TANK_COLORS) {
      if (!used.has(c.id)) return c.id;
    }
    return preferredId || TANK_COLORS[0].id;
  }

  addHumanPlayer(ws, rawName, rawColor) {
    if (this.getTotalSlotCount() >= ROOM_LIMITS.maxPlayersPerRoom) {
      return { error: 'Phòng đã đầy (tối đa 6 người chơi).' };
    }

    const id = generateId('p');
    const token = generateToken(24);
    const defaultNum = this.players.size + 1;
    const name = sanitizeName(rawName, `Player ${defaultNum}`);
    const color = this.pickAvailableColor(sanitizeColor(rawColor));

    const player = {
      id,
      token,
      name,
      color,
      score: 0,
      isBot: false,
      ws,
      connected: true,
      disconnectTimer: null,
      ping: 0,
      joinedAt: Date.now(),
    };

    this.players.set(id, player);
    if (!this.hostId) {
      this.hostId = id;
    }
    this.lastActivityAt = Date.now();

    this.pushSystemChat(`${player.name} đã vào phòng.`);
    this.broadcastRoomState();

    return { player };
  }

  reconnectPlayer(ws, token) {
    for (const player of this.players.values()) {
      if (player.token === token) {
        if (player.disconnectTimer) {
          clearTimeout(player.disconnectTimer);
          player.disconnectTimer = null;
        }
        // Close previous zombie socket if any
        if (player.ws && player.ws !== ws && player.ws.readyState === 1) {
          try {
            player.ws.close(4000, 'Replaced by new session');
          } catch {
            // ignore
          }
        }
        player.ws = ws;
        player.connected = true;
        this.lastActivityAt = Date.now();
        this.pushSystemChat(`${player.name} đã kết nối lại.`);
        this.broadcastRoomState();
        return { player };
      }
    }
    return { error: 'Phiên kết nối đã hết hạn.' };
  }

  handleDisconnect(playerId, immediate = false) {
    const player = this.players.get(playerId);
    if (!player) return;

    player.connected = false;
    player.ws = null;

    const finalizeRemoval = () => {
      if (!this.players.has(playerId)) return;
      this.players.delete(playerId);
      this.engine.removeParticipantTank(playerId);
      this.pushSystemChat(`${player.name} đã rời phòng.`);

      if (this.hostId === playerId) {
        const nextHost = Array.from(this.players.values()).find((p) => p.connected) ||
          Array.from(this.players.values())[0];
        this.hostId = nextHost ? nextHost.id : null;
        if (nextHost) {
          this.pushSystemChat(`${nextHost.name} trở thành chủ phòng.`);
        }
      }

      if (this.players.size === 0) {
        this.destroy();
        return;
      }

      if (this.getAllParticipants().length < 2 && this.engine.phase !== 'lobby') {
        this.stopSimulation();
        this.engine.phase = 'lobby';
      }

      this.broadcastRoomState();
    };

    if (immediate) {
      if (player.disconnectTimer) {
        clearTimeout(player.disconnectTimer);
        player.disconnectTimer = null;
      }
      finalizeRemoval();
    } else {
      player.disconnectTimer = setTimeout(finalizeRemoval, ROOM_LIMITS.reconnectGraceMs);
      this.broadcastRoomState();
    }
  }

  addBot(requesterId) {
    if (requesterId !== this.hostId) return { error: 'Chỉ chủ phòng mới được thêm Bot.' };
    if (this.bots.length >= ROOM_LIMITS.maxBotsPerRoom) {
      return { error: `Tối đa ${ROOM_LIMITS.maxBotsPerRoom} Bot Laika trong một phòng.` };
    }
    if (this.getTotalSlotCount() >= ROOM_LIMITS.maxPlayersPerRoom) {
      return { error: 'Phòng đã đầy.' };
    }

    const num = this.bots.length + 1;
    const bot = {
      id: generateId('bot'),
      name: num === 1 ? 'Laika' : `Laika #${num}`,
      color: BOT_COLOR.id,
      score: 0,
      isBot: true,
    };
    this.bots.push(bot);
    this.lastActivityAt = Date.now();
    this.pushSystemChat(`Đã thêm Bot ${bot.name}.`);
    this.broadcastRoomState();
    return { bot };
  }

  removeBot(requesterId, botId) {
    if (requesterId !== this.hostId) return { error: 'Chỉ chủ phòng mới được gỡ Bot.' };
    const idx = botId
      ? this.bots.findIndex((b) => b.id === botId)
      : this.bots.length - 1;
    if (idx === -1) return { error: 'Không tìm thấy Bot.' };
    const [removed] = this.bots.splice(idx, 1);
    this.engine.removeParticipantTank(removed.id);
    this.pushSystemChat(`Đã gỡ Bot ${removed.name}.`);
    this.broadcastRoomState();
    return { ok: true };
  }

  kickPlayer(requesterId, targetId) {
    if (requesterId !== this.hostId) return { error: 'Chỉ chủ phòng mới được đuổi người chơi.' };
    if (targetId === requesterId) return { error: 'Không thể tự đuổi mình.' };
    const target = this.players.get(targetId);
    if (!target) return { error: 'Không tìm thấy người chơi.' };

    if (target.ws) {
      safeSend(target.ws, { type: 'kicked', reason: 'Bạn đã bị chủ phòng mời ra khỏi phòng.' });
      try {
        target.ws.close(4001, 'Kicked');
      } catch {
        // ignore
      }
    }
    this.handleDisconnect(targetId, true);
    return { ok: true };
  }

  updatePlayerProfile(playerId, rawName, rawColor) {
    const player = this.players.get(playerId);
    if (!player) return;
    if (rawName !== undefined) {
      player.name = sanitizeName(rawName, player.name);
    }
    if (rawColor !== undefined) {
      const c = sanitizeColor(rawColor);
      if (c) player.color = c;
    }
    this.broadcastRoomState();
  }

  updateSettings(requesterId, patch) {
    if (requesterId !== this.hostId) return { error: 'Chỉ chủ phòng mới được chỉnh cài đặt.' };
    const clean = sanitizeSettingsPatch(patch);
    this.settings = { ...this.settings, ...clean };
    this.engine.updateSettings(this.settings);
    this.lastActivityAt = Date.now();
    this.broadcastRoomState();
    return { ok: true };
  }

  startMatch(requesterId) {
    if (requesterId !== this.hostId) return { error: 'Chỉ chủ phòng mới được bắt đầu trận.' };
    const participants = this.getAllParticipants();
    if (participants.length < 2) {
      return { error: 'Cần ít nhất 2 người chơi (hoặc thêm 1 Bot Laika) để bắt đầu!' };
    }
    this.lastActivityAt = Date.now();
    this.engine.startMatch(participants);
    this.startSimulation();
    return { ok: true };
  }

  returnToLobby(requesterId) {
    if (requesterId !== this.hostId) return { error: 'Chỉ chủ phòng mới được về phòng chờ.' };
    this.stopSimulation();
    this.engine.phase = 'lobby';
    this.engine.lastRoundResult = null;
    this.engine.matchWinnerId = null;
    this.broadcastRoomState();
    return { ok: true };
  }

  handleInput(playerId, rawMsg) {
    const clean = sanitizeInputPacket(rawMsg);
    if (!clean) return;
    this.engine.setPlayerInput(playerId, clean);
  }

  handleChat(playerId, rawText) {
    const player = this.players.get(playerId);
    if (!player) return;
    const text = sanitizeChat(rawText);
    if (!text) return;
    const entry = {
      id: generateId('msg'),
      senderId: player.id,
      senderName: player.name,
      color: player.color,
      text,
      ts: Date.now(),
      system: false,
    };
    this.chat.push(entry);
    if (this.chat.length > 35) this.chat.shift();
    this.broadcast({ type: 'chat', message: entry });
  }

  pushSystemChat(text) {
    const entry = {
      id: generateId('sys'),
      senderId: 'system',
      senderName: 'Hệ thống',
      color: 'system',
      text,
      ts: Date.now(),
      system: true,
    };
    this.chat.push(entry);
    if (this.chat.length > 35) this.chat.shift();
    this.broadcast({ type: 'chat', message: entry });
  }

  startSimulation() {
    if (this.tickTimer) return;
    this.lastTickMs = Date.now();
    this.accumulator = 0;
    this.tickCounter = 0;

    this.tickTimer = setInterval(() => {
      const now = Date.now();
      const frameSec = Math.min(0.1, (now - this.lastTickMs) / 1000);
      this.lastTickMs = now;
      this.accumulator += frameSec;

      const participants = this.getAllParticipants();
      let stepped = false;

      while (this.accumulator >= TICK_DT) {
        this.engine.step(participants);
        this.accumulator -= TICK_DT;
        this.tickCounter++;
        stepped = true;

        if (this.engine.phase === 'lobby' || this.engine.phase === 'match_end') {
          this.broadcastSnapshots();
          this.broadcastRoomState();
          this.stopSimulation();
          return;
        }
      }

      if (stepped && this.tickCounter % BROADCAST_EVERY_N_TICKS === 0) {
        this.broadcastSnapshots();
      }
    }, 15);
  }

  stopSimulation() {
    if (this.tickTimer) {
      clearInterval(this.tickTimer);
      this.tickTimer = null;
    }
  }

  broadcastSnapshots() {
    for (const player of this.players.values()) {
      if (!player.connected || !player.ws) continue;
      // Per-viewer snapshot enforces Server-Side Fog of War for stealth mines!
      const snap = this.engine.buildSnapshotForViewer(player.id);
      safeSend(player.ws, snap);
    }
    this.engine.consumeEvents();
  }

  getRoomStatePayload() {
    const participants = [
      ...Array.from(this.players.values()).map((p) => ({
        id: p.id,
        name: p.name,
        color: p.color,
        score: p.score,
        isBot: false,
        isHost: p.id === this.hostId,
        connected: p.connected,
        ping: p.ping,
      })),
      ...this.bots.map((b) => ({
        id: b.id,
        name: b.name,
        color: b.color,
        score: b.score,
        isBot: true,
        isHost: false,
        connected: true,
        ping: 0,
      })),
    ];

    return {
      type: 'room_state',
      code: this.code,
      hostId: this.hostId,
      phase: this.engine.phase,
      round: this.engine.roundNumber,
      settings: this.settings,
      participants,
      lastRoundResult: this.engine.lastRoundResult,
      matchWinnerId: this.engine.matchWinnerId,
    };
  }

  broadcastRoomState() {
    this.broadcast(this.getRoomStatePayload());
  }

  broadcast(payload) {
    const raw = JSON.stringify(payload);
    for (const player of this.players.values()) {
      if (player.connected && player.ws && player.ws.readyState === 1) {
        player.ws.send(raw);
      }
    }
  }

  getPublicSummary() {
    const host = this.players.get(this.hostId);
    return {
      code: this.code,
      hostName: host ? host.name : 'Unknown',
      playersCount: this.players.size,
      botsCount: this.bots.length,
      maxPlayers: ROOM_LIMITS.maxPlayersPerRoom,
      phase: this.engine.phase,
      powerups: this.settings.powerups,
      winScore: this.settings.winScore,
    };
  }

  destroy() {
    this.stopSimulation();
    for (const p of this.players.values()) {
      if (p.disconnectTimer) clearTimeout(p.disconnectTimer);
    }
    this.players.clear();
    if (this.onEmpty) this.onEmpty(this.code);
  }
}

export class RoomManager {
  constructor() {
    this.rooms = new Map(); // code -> Room
  }

  createRoom(ws, { name, color, soloBot = false, isPublic = false } = {}) {
    if (this.rooms.size >= ROOM_LIMITS.maxRooms) {
      return { error: 'Server đang đạt giới hạn số phòng, vui lòng thử lại sau.' };
    }
    const code = generateRoomCode(this.rooms);
    const room = new Room(code, (emptyCode) => {
      this.rooms.delete(emptyCode);
    });
    if (typeof isPublic === 'boolean') {
      room.settings.isPublic = isPublic;
    }
    this.rooms.set(code, room);

    const joined = room.addHumanPlayer(ws, name, color);
    if (joined.error) {
      this.rooms.delete(code);
      return joined;
    }

    if (soloBot) {
      room.addBot(joined.player.id);
    }

    return { room, player: joined.player };
  }

  joinRoom(ws, rawCode, { name, color } = {}) {
    const code = sanitizeRoomCode(rawCode);
    const room = this.rooms.get(code);
    if (!room) return { error: `Không tìm thấy phòng "${code || '---'}".` };
    const res = room.addHumanPlayer(ws, name, color);
    if (res.error) return res;
    return { room, player: res.player };
  }

  reconnect(ws, rawCode, token) {
    const code = sanitizeRoomCode(rawCode);
    const room = this.rooms.get(code);
    if (!room || typeof token !== 'string') {
      return { error: 'Phòng không tồn tại hoặc đã đóng.' };
    }
    const res = room.reconnectPlayer(ws, token);
    if (res.error) return res;
    return { room, player: res.player };
  }

  getPublicRooms() {
    const list = [];
    for (const room of this.rooms.values()) {
      if (room.settings.isPublic && room.players.size > 0) {
        list.push(room.getPublicSummary());
      }
    }
    return list;
  }

  getStats() {
    let players = 0;
    for (const r of this.rooms.values()) players += r.players.size;
    return { rooms: this.rooms.size, players };
  }

  destroyAll() {
    for (const room of Array.from(this.rooms.values())) {
      room.destroy();
    }
  }
}
