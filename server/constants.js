export const TICK_RATE = 60;
export const TICK_DT = 1 / TICK_RATE;
export const BROADCAST_EVERY_N_TICKS = 2; // 30 Hz authoritative snapshots

export const CELL_SIZE = 90;
export const WALL_THICKNESS = 6;
export const WALL_HALF = WALL_THICKNESS / 2;

export const TANK_WIDTH = 28;
export const TANK_LENGTH = 34;
export const TANK_RADIUS = 14.5;
export const BARREL_LENGTH = 23;

export const SPEED_PRESETS = {
  normal: {
    tankFwd: 158,
    tankRev: 106,
    tankTurn: 3.45,
    bulletSpeed: 290,
  },
  fast: {
    tankFwd: 196,
    tankRev: 132,
    tankTurn: 4.1,
    bulletSpeed: 350,
  },
};

export const BULLET_RADIUS = 4.2;
export const BULLET_LIFETIME = 8.5; // seconds
export const BULLET_MAX_ACTIVE = 5;
export const BULLET_FIRE_COOLDOWN = 0.16; // seconds
export const BULLET_SELF_HIT_GRACE = 0.18; // can hit self immediately if bounced, or after grace

export const POWERUP_TYPES = ['laser', 'missile', 'frag', 'gatling', 'shield', 'mine'];

export const POWERUP_CONFIG = {
  spawnIntervalMin: 5.5,
  spawnIntervalMax: 9.0,
  maxOnMap: 4,
  pickupRadius: 18,
  laser: {
    maxBounces: 4,
    maxLength: 1700,
    aimMaxBounces: 3,
    aimMaxLength: 1000,
    ammo: 1,
    expireAfter: 18,
  },
  missile: {
    speed: 235,
    turnRate: 7.4,
    armDelay: 0.55,
    lifetime: 9.0,
    radius: 5.5,
    ammo: 1,
    expireAfter: 20,
  },
  frag: {
    speed: 225,
    radius: 6.8,
    fuseTime: 2.1,
    shrapnelCount: 14,
    shrapnelSpeed: 325,
    shrapnelLifetime: 3.0,
    shrapnelRadius: 3.1,
    ammo: 1,
    expireAfter: 20,
  },
  gatling: {
    ammo: 14,
    cooldown: 0.075,
    speed: 355,
    spread: 0.11,
    lifetime: 4.2,
    radius: 3.2,
    expireAfter: 20,
  },
  shield: {
    duration: 14,
    postBreakInvuln: 0.45,
  },
  mine: {
    ammo: 1,
    armDelay: 1.5, // visible to everyone for 1.5s, then hidden server-side from enemies
    ownerClearDelay: 0.85,
    triggerRadius: 20,
    blastRadius: 34,
    lifetime: 35,
    expireAfter: 24,
  },
};

export const MAZE_SIZES = {
  small: { cols: 7, rows: 5 },
  medium: { cols: 10, rows: 7 },
  large: { cols: 13, rows: 9 },
};

export const ROUND_COUNTDOWN_SEC = 2.2;
export const ROUND_GRACE_SEC = 2.8; // Iconic Tank Trouble grace window for mutual-kill DRAW!
export const ROUND_END_PAUSE_SEC = 2.6;

export const TANK_COLORS = [
  { id: 'green', name: 'Xanh lá', body: '#19c424', dark: '#0d7e14', turret: '#39f044' },
  { id: 'red', name: 'Đỏ', body: '#e02f2f', dark: '#8d1616', turret: '#ff5c5c' },
  { id: 'blue', name: 'Xanh dương', body: '#2678e8', dark: '#14448d', turret: '#59a2ff' },
  { id: 'orange', name: 'Cam', body: '#f08716', dark: '#9a4f07', turret: '#ffb347' },
  { id: 'purple', name: 'Tím', body: '#9a3ae8', dark: '#591a8e', turret: '#c278ff' },
  { id: 'cyan', name: 'Ngọc', body: '#14b8b8', dark: '#0a6d6d', turret: '#4ce6e6' },
];

export const BOT_COLOR = {
  id: 'laika',
  name: 'Laika',
  body: '#525252',
  dark: '#2b2b2b',
  turret: '#787878',
};

export const ROOM_LIMITS = {
  maxRooms: 120,
  maxPlayersPerRoom: 6,
  maxBotsPerRoom: 4,
  maxNameLength: 16,
  maxChatLength: 140,
  chatCooldownMs: 900,
  reconnectGraceMs: 15000,
  maxWsPayloadBytes: 2048,
  maxInputMsgPerSec: 90,
  maxGeneralMsgPerSec: 25,
};

export const DEFAULT_ROOM_SETTINGS = {
  mazeSize: 'auto', // 'auto' | 'small' | 'medium' | 'large'
  winScore: 10, // 5 | 10 | 15 | 20 | 0 (infinite)
  powerups: true,
  speed: 'normal', // 'normal' | 'fast'
  botDifficulty: 'normal', // 'easy' | 'normal' | 'hard'
  isPublic: false,
};
