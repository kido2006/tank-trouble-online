import crypto from 'node:crypto';
import { ROOM_LIMITS, TANK_COLORS } from './constants.js';

const ROOM_CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const VALID_COLOR_IDS = new Set(TANK_COLORS.map((c) => c.id));

export function generateToken(bytes = 24) {
  return crypto.randomBytes(bytes).toString('hex');
}

export function generateId(prefix = 'p') {
  return `${prefix}_${crypto.randomBytes(6).toString('hex')}`;
}

export function generateRoomCode(existingCodes) {
  for (let attempt = 0; attempt < 50; attempt++) {
    const bytes = crypto.randomBytes(4);
    let code = '';
    for (let i = 0; i < 4; i++) {
      code += ROOM_CODE_ALPHABET[bytes[i] % ROOM_CODE_ALPHABET.length];
    }
    if (!existingCodes.has(code)) return code;
  }
  return crypto.randomBytes(3).toString('hex').toUpperCase();
}

export function sanitizeName(raw, fallback = 'Player') {
  if (typeof raw !== 'string') return fallback;
  // Strip control characters and collapse whitespace
  const cleaned = raw
    .replace(/[\u0000-\u001F\u007F<>]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, ROOM_LIMITS.maxNameLength);
  return cleaned.length > 0 ? cleaned : fallback;
}

export function sanitizeChat(raw) {
  if (typeof raw !== 'string') return '';
  return raw
    .replace(/[\u0000-\u001F\u007F]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, ROOM_LIMITS.maxChatLength);
}

export function sanitizeColor(raw) {
  if (typeof raw === 'string' && VALID_COLOR_IDS.has(raw)) {
    return raw;
  }
  return null;
}

export function sanitizeRoomCode(raw) {
  if (typeof raw !== 'string') return '';
  return raw.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 6);
}

/**
 * Strictly validates & normalizes client input packet.
 * Rejects/ignores any spoofed fields (x, y, angle, speed, damage, etc.).
 */
export function sanitizeInputPacket(msg) {
  if (!msg || typeof msg !== 'object') return null;
  const up = Boolean(msg.u);
  const down = Boolean(msg.d);
  const left = Boolean(msg.l);
  const right = Boolean(msg.r);
  const fire = Boolean(msg.f);
  const seq = Number.isInteger(msg.s) && msg.s >= 0 && msg.s <= 1e9 ? msg.s : 0;

  return {
    up: up && !down,
    down: down && !up,
    left: left && !right,
    right: right && !left,
    fire,
    seq,
  };
}

export function sanitizeSettingsPatch(patch) {
  if (!patch || typeof patch !== 'object') return {};
  const out = {};
  if (['auto', 'small', 'medium', 'large'].includes(patch.mazeSize)) {
    out.mazeSize = patch.mazeSize;
  }
  if ([0, 5, 10, 15, 20].includes(patch.winScore)) {
    out.winScore = patch.winScore;
  }
  if (typeof patch.powerups === 'boolean') {
    out.powerups = patch.powerups;
  }
  if (['normal', 'fast'].includes(patch.speed)) {
    out.speed = patch.speed;
  }
  if (['easy', 'normal', 'hard'].includes(patch.botDifficulty)) {
    out.botDifficulty = patch.botDifficulty;
  }
  if (typeof patch.isPublic === 'boolean') {
    out.isPublic = patch.isPublic;
  }
  return out;
}

/**
 * Sliding-window token bucket rate limiter per WebSocket client.
 * Prevents spam floods and DoS attempts.
 */
export class ClientRateLimiter {
  constructor() {
    this.inputWindowStart = Date.now();
    this.inputCount = 0;
    this.generalWindowStart = Date.now();
    this.generalCount = 0;
    this.violations = 0;
    this.lastChatAt = 0;
  }

  allowInput(now = Date.now()) {
    if (now - this.inputWindowStart >= 1000) {
      this.inputWindowStart = now;
      this.inputCount = 0;
    }
    this.inputCount++;
    if (this.inputCount > ROOM_LIMITS.maxInputMsgPerSec) {
      this.violations++;
      return false;
    }
    return true;
  }

  allowGeneral(now = Date.now()) {
    if (now - this.generalWindowStart >= 1000) {
      this.generalWindowStart = now;
      this.generalCount = 0;
    }
    this.generalCount++;
    if (this.generalCount > ROOM_LIMITS.maxGeneralMsgPerSec) {
      this.violations++;
      return false;
    }
    return true;
  }

  allowChat(now = Date.now()) {
    if (now - this.lastChatAt < ROOM_LIMITS.chatCooldownMs) {
      return false;
    }
    this.lastChatAt = now;
    return true;
  }

  isAbusive() {
    return this.violations > 40;
  }
}
