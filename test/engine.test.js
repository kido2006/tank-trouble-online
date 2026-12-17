import test from 'node:test';
import assert from 'node:assert/strict';
import WebSocket from 'ws';
import { DEFAULT_ROOM_SETTINGS, POWERUP_CONFIG, TANK_RADIUS, WALL_HALF } from '../server/constants.js';
import { findCellPath, generateMaze } from '../server/maze.js';
import { raycastWalls, resolveCircleVsWalls } from '../server/physics.js';
import { ClientRateLimiter, sanitizeInputPacket } from '../server/security.js';
import { GameEngine } from '../server/gameEngine.js';
import { createAppServer } from '../server/index.js';

test('Maze generator guarantees 100% reachability across all cells', () => {
  for (let trial = 0; trial < 15; trial++) {
    const maze = generateMaze(10, 7);
    for (let r = 0; r < maze.rows; r++) {
      for (let c = 0; c < maze.cols; c++) {
        const path = findCellPath(maze, 0, 0, c, r);
        assert.ok(path.length > 0, `Cell (${c},${r}) unreachable on trial ${trial}`);
      }
    }
  }
});

test('CCD raycastWalls reflects cleanly without tunneling through thin walls', () => {
  const segments = [{ o: 'v', x1: 100, y1: 0, x2: 100, y2: 200 }];
  // Bullet moving right from x=50 to x=250 in one giant step MUST hit x = 100 - (WALL_HALF + radius)
  const bulletR = 4;
  const hit = raycastWalls(50, 100, 1, 0, 200, segments, bulletR);
  assert.ok(hit, 'Expected raycast hit on vertical wall');
  assert.equal(hit.nx, -1);
  assert.equal(hit.ny, 0);
  assert.ok(Math.abs(hit.x - (100 - WALL_HALF - bulletR)) < 1e-4);
});

test('Anti-cheat: sanitizeInputPacket strips spoofed coordinates, speed, and score', () => {
  const malicious = {
    type: 'i',
    u: 1,
    d: 1, // contradictory buttons
    l: 0,
    r: 1,
    f: 1,
    s: 42,
    x: 9999,
    y: 9999,
    speed: 99999,
    weapon: 'laser',
    score: 999,
    godMode: true,
  };
  const clean = sanitizeInputPacket(malicious);
  assert.deepEqual(Object.keys(clean).sort(), ['down', 'fire', 'left', 'right', 'seq', 'up']);
  assert.equal(clean.up, false, 'Contradictory up+down must cancel out');
  assert.equal(clean.down, false);
  assert.equal(clean.right, true);
  assert.equal(clean.fire, true);
  assert.equal(clean.x, undefined);
});

test('Anti-cheat: ClientRateLimiter blocks high-frequency packet floods', () => {
  const limiter = new ClientRateLimiter();
  const now = 100000;
  let allowed = 0;
  for (let i = 0; i < 150; i++) {
    if (limiter.allowInput(now)) allowed++;
  }
  assert.equal(allowed, 90);
  assert.equal(limiter.isAbusive(), true);
});

test('Anti-cheat: Barrel wall-clip prevention stops shooting through walls', () => {
  const participants = [
    { id: 'p1', name: 'P1', color: 'green', score: 0, isBot: false },
    { id: 'p2', name: 'P2', color: 'red', score: 0, isBot: false },
  ];
  const engine = new GameEngine({ ...DEFAULT_ROOM_SETTINGS, mazeSize: 'small', powerups: false });
  engine.startMatch(participants);
  engine.phase = 'playing';

  // Case 1: Oblique angle (120 deg) hugging left wall -> bullet reflects cleanly INSIDE arena without clipping
  const p1 = engine.tanks[0];
  const safePos = resolveCircleVsWalls(5, 45, TANK_RADIUS, engine.maze);
  p1.x = safePos.x;
  p1.y = safePos.y;
  p1.angle = (120 * Math.PI) / 180;

  engine.setPlayerInput('p1', { up: false, down: false, left: false, right: false, fire: true });
  engine.step(participants);

  assert.equal(engine.bullets.length, 1, 'Expected 1 reflected bullet inside arena');
  const b = engine.bullets[0];
  assert.ok(b.x >= WALL_HALF, 'Bullet must remain inside arena, never clipped outside wall');
  assert.ok(b.vx > 0, 'Bullet fired obliquely into left wall must bounce back right (+vx)');
  assert.equal(b.hasBounced, true);
  assert.equal(p1.alive, true, 'Grazing bank shot away from tank must not unfairly self-kill');

  // Case 2: Jamming barrel straight 90 deg into left wall -> bounces back into own hull (no wall clip!)
  p1.prevFire = false;
  p1.fireCooldown = 0;
  p1.angle = Math.PI;
  engine.setPlayerInput('p1', { up: false, down: false, left: false, right: false, fire: true });
  engine.step(participants);
  assert.equal(p1.alive, false, 'Point-blank perpendicular wall shot must reflect into shooter');
});

test('Anti-cheat Fog-of-War: Armed stealth mine is stripped from enemy network snapshots', () => {
  const participants = [
    { id: 'p1', name: 'P1', color: 'green', score: 0, isBot: false },
    { id: 'p2', name: 'P2', color: 'red', score: 0, isBot: false },
  ];
  const engine = new GameEngine({ ...DEFAULT_ROOM_SETTINGS, mazeSize: 'small', powerups: true });
  engine.startMatch(participants);
  engine.phase = 'playing';

  // Give P1 a mine and plant it
  const p1 = engine.tanks[0];
  engine.grantPowerup(p1, 'mine');
  engine.setPlayerInput('p1', { up: false, down: false, left: false, right: false, fire: true });
  engine.step(participants);

  assert.equal(engine.mines.length, 1);

  // Before arming: BOTH owner and enemy can see the blinking arming mine
  const snapEnemyBefore = engine.buildSnapshotForViewer('p2');
  assert.equal(snapEnemyBefore.m.length, 1, 'Unarmed mine should be visible while arming');

  // Advance past armDelay (1.5s = 90+ ticks) while P1 moves slightly away or stays clear
  engine.setPlayerInput('p1', { up: false, down: false, left: false, right: false, fire: false });
  // Move P1 far from mine so P1 doesn't trigger it when armed
  p1.x = engine.maze.width - 45;
  p1.y = engine.maze.height - 45;
  const ticks = Math.ceil((POWERUP_CONFIG.mine.armDelay + 0.1) * 60);
  for (let i = 0; i < ticks; i++) {
    engine.step(participants);
  }

  assert.equal(engine.mines[0].armed, true);

  // After arming: Owner sees own stealth mine, Enemy receives ZERO mine coordinates!
  const snapOwner = engine.buildSnapshotForViewer('p1');
  const snapEnemy = engine.buildSnapshotForViewer('p2');
  assert.equal(snapOwner.m.length, 1, 'Owner should see own stealth mine');
  assert.equal(snapEnemy.m.length, 0, 'Enemy snapshot MUST omit armed stealth mine (Fog of War)');
});

test('End-to-end WebSocket multiplayer room, host privilege guard, and live state sync', async () => {
  const app = createAppServer({ port: 0, host: '127.0.0.1' });
  const { port } = await app.start();
  const baseUrl = `http://127.0.0.1:${port}`;
  const wsUrl = `ws://127.0.0.1:${port}`;

  const connectClient = () =>
    new Promise((resolve, reject) => {
      const ws = new WebSocket(wsUrl);
      const queue = [];
      const waiters = [];
      ws.on('message', (data) => {
        const msg = JSON.parse(data.toString());
        const idx = waiters.findIndex((w) => w.pred(msg));
        if (idx !== -1) {
          const [w] = waiters.splice(idx, 1);
          clearTimeout(w.timer);
          w.resolve(msg);
        } else {
          queue.push(msg);
        }
      });
      const nextMsg = (pred, timeoutMs = 3000) => {
        const idx = queue.findIndex(pred);
        if (idx !== -1) return Promise.resolve(queue.splice(idx, 1)[0]);
        return new Promise((res, rej) => {
          const timer = setTimeout(() => rej(new Error('Timed out waiting for WS message')), timeoutMs);
          waiters.push({ pred, resolve: res, timer });
        });
      };
      ws.on('open', () => resolve({ ws, nextMsg }));
      ws.on('error', reject);
    });

  try {
    // Check health endpoint
    const healthRes = await fetch(`${baseUrl}/health`);
    assert.equal(healthRes.status, 200);
    const healthJson = await healthRes.json();
    assert.equal(healthJson.ok, true);

    const c1 = await connectClient();
    const c2 = await connectClient();

    // C1 creates a public room
    c1.ws.send(JSON.stringify({ type: 'create_room', name: 'HostPlayer', color: 'green', isPublic: true }));
    const w1 = await c1.nextMsg((m) => m.type === 'welcome');
    assert.ok(w1.roomCode && w1.token);

    // Public rooms API should list it
    const roomsJson = await (await fetch(`${baseUrl}/api/rooms`)).json();
    assert.equal(roomsJson.rooms.length, 1);
    assert.equal(roomsJson.rooms[0].code, w1.roomCode);

    // C2 joins via room code
    c2.ws.send(JSON.stringify({ type: 'join_room', code: w1.roomCode, name: 'Friend', color: 'red' }));
    const w2 = await c2.nextMsg((m) => m.type === 'welcome');
    assert.equal(w2.roomCode, w1.roomCode);

    // Anti-cheat: Non-host C2 tries to hijack host commands (start_match & update_settings)
    c2.ws.send(JSON.stringify({ type: 'start_match' }));
    const errStart = await c2.nextMsg((m) => m.type === 'error');
    assert.match(errStart.message, /chủ phòng/i);

    c2.ws.send(JSON.stringify({ type: 'update_settings', settings: { winScore: 5 } }));
    const errSet = await c2.nextMsg((m) => m.type === 'error');
    assert.match(errSet.message, /chủ phòng/i);

    // Host C1 starts the match -> both clients receive round_start maze & state snapshots
    c1.ws.send(JSON.stringify({ type: 'start_match' }));
    const [r1, r2] = await Promise.all([
      c1.nextMsg((m) => m.type === 'round_start'),
      c2.nextMsg((m) => m.type === 'round_start'),
    ]);
    assert.ok(r1.maze.walls.length > 10);
    assert.equal(r1.maze.cols, r2.maze.cols);

    const stateSnap = await c2.nextMsg((m) => m.type === 'state');
    assert.equal(stateSnap.k.length, 2, 'Snapshot should contain both authoritative tanks');

    c1.ws.close();
    c2.ws.close();
  } finally {
    await app.close();
  }
});
