import {
  BARREL_LENGTH,
  BULLET_FIRE_COOLDOWN,
  BULLET_LIFETIME,
  BULLET_MAX_ACTIVE,
  BULLET_RADIUS,
  BULLET_SELF_HIT_GRACE,
  MAZE_SIZES,
  POWERUP_CONFIG,
  POWERUP_TYPES,
  ROUND_COUNTDOWN_SEC,
  ROUND_END_PAUSE_SEC,
  ROUND_GRACE_SEC,
  SPEED_PRESETS,
  TANK_RADIUS,
  TICK_DT,
} from './constants.js';
import { LaikaAI } from './ai.js';
import { cellCenter, findCellPath, generateMaze, pickSpawnCells, worldToCell } from './maze.js';
import {
  angleDiff,
  hasLineOfSight,
  normalizeAngle,
  raycastWalls,
  resolveCircleVsWalls,
  segmentCircleHit,
  traceBouncingRay,
} from './physics.js';

function r1(n) {
  return Math.round(n * 10) / 10;
}

function r3(n) {
  return Math.round(n * 1000) / 1000;
}

/**
 * 100% Server-Authoritative Game Engine for a single Room.
 * Clients NEVER touch physics, hits, scores, weapons, or maze generation.
 */
export class GameEngine {
  constructor(settings, callbacks = {}) {
    this.settings = { ...settings };
    this.callbacks = callbacks;
    this.phase = 'lobby'; // lobby | countdown | playing | grace | round_end | match_end
    this.phaseTimer = 0;
    this.roundNumber = 0;
    this.elapsed = 0;

    this.maze = null;
    this.tanks = [];
    this.bullets = [];
    this.pickups = [];
    this.mines = [];
    this.events = [];
    this.nextEntityId = 1;
    this.nextPickupSpawnAt = 0;

    this.lastRoundResult = null; // { winnerId, winnerName, isDraw, scores }
    this.matchWinnerId = null;

    this.ai = new LaikaAI(this.settings.botDifficulty);
  }

  updateSettings(newSettings) {
    this.settings = { ...this.settings, ...newSettings };
    this.ai.setDifficulty(this.settings.botDifficulty);
  }

  getMazeDimensions(participantCount) {
    if (this.settings.mazeSize !== 'auto' && MAZE_SIZES[this.settings.mazeSize]) {
      return MAZE_SIZES[this.settings.mazeSize];
    }
    if (participantCount <= 2) return { cols: 8, rows: 6 };
    if (participantCount <= 4) return { cols: 10, rows: 7 };
    return { cols: 12, rows: 8 };
  }

  startMatch(participants) {
    this.roundNumber = 0;
    this.matchWinnerId = null;
    this.lastRoundResult = null;
    for (const p of participants) {
      p.score = 0;
    }
    this.startNewRound(participants);
  }

  startNewRound(participants) {
    this.roundNumber++;
    this.elapsed = 0;
    this.bullets = [];
    this.pickups = [];
    this.mines = [];
    this.events = [];
    this.ai.reset();
    this.lastRoundResult = null;

    const dims = this.getMazeDimensions(participants.length);
    this.maze = generateMaze(dims.cols, dims.rows);

    const spawnCells = pickSpawnCells(this.maze, participants.length);
    this.tanks = participants.map((p, idx) => {
      const cell = spawnCells[idx] || { c: 0, r: 0 };
      const pos = cellCenter(this.maze, cell.c, cell.r);
      // Random cardinal or 45-deg spawn angle
      const startAngle = (Math.floor(Math.random() * 8) * Math.PI) / 4;
      return {
        id: p.id,
        name: p.name,
        color: p.color,
        isBot: Boolean(p.isBot),
        x: pos.x,
        y: pos.y,
        angle: startAngle,
        alive: true,
        input: { up: false, down: false, left: false, right: false, fire: false },
        prevFire: false,
        fireCooldown: 0,
        weapon: null, // 'laser' | 'missile' | 'frag' | 'gatling' | 'mine'
        weaponAmmo: 0,
        weaponExpireAt: 0,
        activeFragId: null,
        shieldUntil: 0,
        invulnUntil: 0,
        aimPath: null,
      };
    });

    this.phase = 'countdown';
    this.phaseTimer = ROUND_COUNTDOWN_SEC;
    this.scheduleNextPickup();

    if (this.callbacks.onRoundStart) {
      this.callbacks.onRoundStart(this.getMazePayload());
    }
  }

  scheduleNextPickup() {
    const min = POWERUP_CONFIG.spawnIntervalMin;
    const max = POWERUP_CONFIG.spawnIntervalMax;
    this.nextPickupSpawnAt = this.elapsed + min + Math.random() * (max - min);
  }

  setPlayerInput(playerId, cleanInput) {
    const tank = this.tanks.find((t) => t.id === playerId && !t.isBot);
    if (!tank) return;
    tank.input = {
      up: cleanInput.up,
      down: cleanInput.down,
      left: cleanInput.left,
      right: cleanInput.right,
      fire: cleanInput.fire,
    };
  }

  removeParticipantTank(playerId) {
    const tank = this.tanks.find((t) => t.id === playerId);
    if (tank && tank.alive) {
      tank.alive = false;
      this.pushEvent({ t: 'explode', x: r1(tank.x), y: r1(tank.y), c: tank.color });
    }
  }

  pushEvent(ev) {
    this.events.push(ev);
  }

  /**
   * Advances simulation by exactly 1 fixed tick (1/60s).
   */
  step(participants) {
    if (this.phase === 'lobby' || this.phase === 'match_end') return;

    const dt = TICK_DT;

    if (this.phase === 'countdown') {
      this.phaseTimer -= dt;
      if (this.phaseTimer <= 0) {
        this.phase = 'playing';
        this.phaseTimer = 0;
        this.pushEvent({ t: 'go' });
      }
      return;
    }

    if (this.phase === 'round_end') {
      this.phaseTimer -= dt;
      if (this.phaseTimer <= 0) {
        if (this.matchWinnerId) {
          this.phase = 'match_end';
        } else if (participants.length >= 2) {
          this.startNewRound(participants);
        } else {
          this.phase = 'lobby';
        }
      }
      return;
    }

    // Active combat phases: 'playing' or 'grace'
    this.elapsed += dt;
    const speedPreset = SPEED_PRESETS[this.settings.speed] || SPEED_PRESETS.normal;

    // 1. Update tanks (inputs, AI, movement, weapons)
    for (const tank of this.tanks) {
      if (!tank.alive) {
        tank.aimPath = null;
        continue;
      }

      if (tank.isBot) {
        tank.input = this.ai.computeInput(tank, this, dt);
      }

      this.updateTankMovement(tank, speedPreset, dt);
      this.updateTankWeapons(tank, speedPreset, dt);
    }

    // 2. Tank-to-Tank soft physical separation
    this.resolveTankCollisions();

    // 3. Update bullets (CCD ricochet + homing missile + frag fuse + tank hits)
    this.updateBullets(dt);

    // 4. Update mines (arming + stealth transition + proximity detonation)
    this.updateMines(dt);

    // 5. Update pickups (spawning + pickup collision)
    this.updatePickups();

    // 6. Round end & iconic 2.8s Tank Trouble grace window check
    const aliveTanks = this.tanks.filter((t) => t.alive);
    if (this.phase === 'playing') {
      if (aliveTanks.length <= 1) {
        this.phase = 'grace';
        this.phaseTimer = ROUND_GRACE_SEC;
      }
    } else if (this.phase === 'grace') {
      this.phaseTimer -= dt;
      // End early if everyone is already dead and no bullets left, or timer expired
      if (this.phaseTimer <= 0 || (aliveTanks.length === 0 && this.bullets.length === 0)) {
        this.finishRound(participants);
      }
    }
  }

  updateTankMovement(tank, speedPreset, dt) {
    const inp = tank.input;
    if (inp.left) tank.angle = normalizeAngle(tank.angle - speedPreset.tankTurn * dt);
    if (inp.right) tank.angle = normalizeAngle(tank.angle + speedPreset.tankTurn * dt);

    let moveSpeed = 0;
    if (inp.up) moveSpeed = speedPreset.tankFwd;
    else if (inp.down) moveSpeed = -speedPreset.tankRev;

    if (moveSpeed !== 0) {
      const nx = tank.x + Math.cos(tank.angle) * moveSpeed * dt;
      const ny = tank.y + Math.sin(tank.angle) * moveSpeed * dt;
      const resolved = resolveCircleVsWalls(nx, ny, TANK_RADIUS, this.maze);
      tank.x = resolved.x;
      tank.y = resolved.y;
    }
  }

  resolveTankCollisions() {
    const minSep = TANK_RADIUS * 2;
    const minSepSq = minSep * minSep;
    for (let i = 0; i < this.tanks.length; i++) {
      const a = this.tanks[i];
      if (!a.alive) continue;
      for (let j = i + 1; j < this.tanks.length; j++) {
        const b = this.tanks[j];
        if (!b.alive) continue;
        const dx = b.x - a.x;
        const dy = b.y - a.y;
        const d2 = dx * dx + dy * dy;
        if (d2 < minSepSq && d2 > 1e-6) {
          const d = Math.sqrt(d2);
          const overlap = (minSep - d) * 0.5;
          const nx = dx / d;
          const ny = dy / d;
          const ra = resolveCircleVsWalls(a.x - nx * overlap, a.y - ny * overlap, TANK_RADIUS, this.maze);
          const rb = resolveCircleVsWalls(b.x + nx * overlap, b.y + ny * overlap, TANK_RADIUS, this.maze);
          a.x = ra.x;
          a.y = ra.y;
          b.x = rb.x;
          b.y = rb.y;
        }
      }
    }
  }

  updateTankWeapons(tank, speedPreset, dt) {
    if (tank.fireCooldown > 0) tank.fireCooldown = Math.max(0, tank.fireCooldown - dt);

    // Expire unused special weapon
    if (tank.weapon && this.elapsed >= tank.weaponExpireAt) {
      tank.weapon = null;
      tank.weaponAmmo = 0;
      tank.aimPath = null;
    }

    // Update live laser sight polyline (computed server-side!)
    if (tank.weapon === 'laser') {
      const muzzle = this.computeSafeMuzzle(tank, 2);
      const trace = traceBouncingRay(
        muzzle.x,
        muzzle.y,
        muzzle.angle,
        POWERUP_CONFIG.laser.aimMaxLength,
        POWERUP_CONFIG.laser.aimMaxBounces,
        this.maze.segments,
        1.5
      );
      tank.aimPath = trace.points.map((pt) => [r1(pt.x), r1(pt.y)]);
    } else {
      tank.aimPath = null;
    }

    const firePressed = tank.input.fire;
    const fireJustPressed = firePressed && !tank.prevFire;
    tank.prevFire = firePressed;

    // Remote detonation of active Frag bomb on second tap
    if (fireJustPressed && tank.activeFragId) {
      const fragIdx = this.bullets.findIndex((b) => b.id === tank.activeFragId);
      if (fragIdx !== -1) {
        const frag = this.bullets[fragIdx];
        this.bullets.splice(fragIdx, 1);
        tank.activeFragId = null;
        this.detonateFrag(frag);
        return;
      }
      tank.activeFragId = null;
    }

    // Gatling allows holding fire; other weapons trigger on fresh press (or hold after cooldown)
    const wantsFire = tank.weapon === 'gatling' ? firePressed : fireJustPressed;
    if (!wantsFire || tank.fireCooldown > 0) return;

    if (tank.weapon === 'laser') {
      this.fireLaser(tank);
    } else if (tank.weapon === 'missile') {
      this.fireMissile(tank);
    } else if (tank.weapon === 'frag') {
      this.fireFrag(tank);
    } else if (tank.weapon === 'gatling') {
      this.fireGatling(tank);
    } else if (tank.weapon === 'mine') {
      this.plantMine(tank);
    } else {
      this.fireNormalBullet(tank, speedPreset);
    }
  }

  /**
   * Anti-Cheat / Anti-Exploit Muzzle Raycast:
   * Prevents shooting through walls when a tank presses its barrel into a wall.
   */
  computeSafeMuzzle(tank, bulletRadius) {
    const dx = Math.cos(tank.angle);
    const dy = Math.sin(tank.angle);
    const hit = raycastWalls(tank.x, tank.y, dx, dy, BARREL_LENGTH, this.maze.segments, bulletRadius);
    if (!hit) {
      return {
        x: tank.x + dx * BARREL_LENGTH,
        y: tank.y + dy * BARREL_LENGTH,
        angle: tank.angle,
        bouncedOnSpawn: false,
      };
    }
    // Wall blocks the barrel: reflect immediately at wall face!
    const dot = dx * hit.nx + dy * hit.ny;
    const rdx = dx - 2 * dot * hit.nx;
    const rdy = dy - 2 * dot * hit.ny;
    return {
      x: hit.x + hit.nx * 0.2,
      y: hit.y + hit.ny * 0.2,
      angle: Math.atan2(rdy, rdx),
      bouncedOnSpawn: true,
    };
  }

  fireNormalBullet(tank, speedPreset) {
    const activeCount = this.bullets.filter(
      (b) => b.ownerId === tank.id && b.type === 'normal'
    ).length;
    if (activeCount >= BULLET_MAX_ACTIVE) return;

    const muzzle = this.computeSafeMuzzle(tank, BULLET_RADIUS);
    this.bullets.push({
      id: this.nextEntityId++,
      ownerId: tank.id,
      type: 'normal',
      x: muzzle.x,
      y: muzzle.y,
      vx: Math.cos(muzzle.angle) * speedPreset.bulletSpeed,
      vy: Math.sin(muzzle.angle) * speedPreset.bulletSpeed,
      radius: BULLET_RADIUS,
      age: 0,
      lifetime: BULLET_LIFETIME,
      hasBounced: muzzle.bouncedOnSpawn,
    });
    tank.fireCooldown = BULLET_FIRE_COOLDOWN;
    this.pushEvent({ t: 'shoot', x: r1(muzzle.x), y: r1(muzzle.y), w: 'normal' });
  }

  fireLaser(tank) {
    const muzzle = this.computeSafeMuzzle(tank, 1.5);
    const trace = traceBouncingRay(
      muzzle.x,
      muzzle.y,
      muzzle.angle,
      POWERUP_CONFIG.laser.maxLength,
      POWERUP_CONFIG.laser.maxBounces,
      this.maze.segments,
      1.5
    );

    // Check every segment of the laser beam against every alive tank!
    const hitTankIds = new Set();
    for (let s = 0; s < trace.points.length - 1; s++) {
      const p1 = trace.points[s];
      const p2 = trace.points[s + 1];
      for (const target of this.tanks) {
        if (!target.alive || hitTankIds.has(target.id)) continue;
        // Shooter cannot hit self on segment 0 unless muzzle bounced right off a wall!
        if (target.id === tank.id && s === 0 && !muzzle.bouncedOnSpawn) continue;
        if (segmentCircleHit(p1.x, p1.y, p2.x, p2.y, target.x, target.y, TANK_RADIUS + 2) !== null) {
          hitTankIds.add(target.id);
        }
      }
    }

    this.pushEvent({
      t: 'laser',
      pts: trace.points.map((pt) => [r1(pt.x), r1(pt.y)]),
      c: tank.color,
    });

    for (const tid of hitTankIds) {
      const target = this.tanks.find((t) => t.id === tid);
      if (target) this.hitTank(target, tank.id, 'laser');
    }

    tank.weapon = null;
    tank.weaponAmmo = 0;
    tank.aimPath = null;
    tank.fireCooldown = 0.25;
  }

  fireMissile(tank) {
    const cfg = POWERUP_CONFIG.missile;
    const muzzle = this.computeSafeMuzzle(tank, cfg.radius);
    this.bullets.push({
      id: this.nextEntityId++,
      ownerId: tank.id,
      type: 'missile',
      x: muzzle.x,
      y: muzzle.y,
      vx: Math.cos(muzzle.angle) * cfg.speed,
      vy: Math.sin(muzzle.angle) * cfg.speed,
      radius: cfg.radius,
      age: 0,
      lifetime: cfg.lifetime,
      hasBounced: muzzle.bouncedOnSpawn,
      targetId: null,
      repathAt: 0,
      path: [],
    });
    tank.weapon = null;
    tank.weaponAmmo = 0;
    tank.fireCooldown = 0.25;
    this.pushEvent({ t: 'shoot', x: r1(muzzle.x), y: r1(muzzle.y), w: 'missile' });
  }

  fireFrag(tank) {
    const cfg = POWERUP_CONFIG.frag;
    const muzzle = this.computeSafeMuzzle(tank, cfg.radius);
    const id = this.nextEntityId++;
    this.bullets.push({
      id,
      ownerId: tank.id,
      type: 'frag',
      x: muzzle.x,
      y: muzzle.y,
      vx: Math.cos(muzzle.angle) * cfg.speed,
      vy: Math.sin(muzzle.angle) * cfg.speed,
      radius: cfg.radius,
      age: 0,
      lifetime: cfg.fuseTime,
      hasBounced: muzzle.bouncedOnSpawn,
    });
    tank.activeFragId = id;
    tank.weapon = null;
    tank.weaponAmmo = 0;
    tank.fireCooldown = 0.22;
    this.pushEvent({ t: 'shoot', x: r1(muzzle.x), y: r1(muzzle.y), w: 'frag' });
  }

  detonateFrag(frag) {
    const cfg = POWERUP_CONFIG.frag;
    this.pushEvent({ t: 'frag_boom', x: r1(frag.x), y: r1(frag.y) });

    // Direct splash kill inside 26px
    for (const target of this.tanks) {
      if (!target.alive) continue;
      if (Math.hypot(target.x - frag.x, target.y - frag.y) < TANK_RADIUS + 14) {
        this.hitTank(target, frag.ownerId, 'frag');
      }
    }

    // Spray 360-degree bouncing shrapnel!
    const offset = Math.random() * Math.PI * 2;
    for (let i = 0; i < cfg.shrapnelCount; i++) {
      const a = offset + (i / cfg.shrapnelCount) * Math.PI * 2 + (Math.random() - 0.5) * 0.08;
      const spd = cfg.shrapnelSpeed * (0.85 + Math.random() * 0.3);
      this.bullets.push({
        id: this.nextEntityId++,
        ownerId: frag.ownerId,
        type: 'shrapnel',
        x: frag.x,
        y: frag.y,
        vx: Math.cos(a) * spd,
        vy: Math.sin(a) * spd,
        radius: cfg.shrapnelRadius,
        age: 0,
        lifetime: cfg.shrapnelLifetime * (0.8 + Math.random() * 0.35),
        hasBounced: true, // Shrapnel can immediately kill anyone including shooter!
      });
    }
  }

  fireGatling(tank) {
    const cfg = POWERUP_CONFIG.gatling;
    const muzzle = this.computeSafeMuzzle(tank, cfg.radius);
    const spreadAngle = muzzle.angle + (Math.random() - 0.5) * cfg.spread * 2;
    this.bullets.push({
      id: this.nextEntityId++,
      ownerId: tank.id,
      type: 'gatling',
      x: muzzle.x,
      y: muzzle.y,
      vx: Math.cos(spreadAngle) * cfg.speed,
      vy: Math.sin(spreadAngle) * cfg.speed,
      radius: cfg.radius,
      age: 0,
      lifetime: cfg.lifetime,
      hasBounced: muzzle.bouncedOnSpawn,
    });
    tank.weaponAmmo--;
    tank.fireCooldown = cfg.cooldown;
    if (tank.weaponAmmo <= 0) {
      tank.weapon = null;
      tank.weaponAmmo = 0;
    }
    this.pushEvent({ t: 'shoot', x: r1(muzzle.x), y: r1(muzzle.y), w: 'gatling' });
  }

  plantMine(tank) {
    const cfg = POWERUP_CONFIG.mine;
    // Plant slightly behind center so tank can easily drive off it
    const px = tank.x - Math.cos(tank.angle) * 6;
    const py = tank.y - Math.sin(tank.angle) * 6;
    const safe = resolveCircleVsWalls(px, py, 8, this.maze);
    this.mines.push({
      id: this.nextEntityId++,
      ownerId: tank.id,
      x: safe.x,
      y: safe.y,
      age: 0,
      armed: false,
      lifetime: cfg.lifetime,
    });
    tank.weapon = null;
    tank.weaponAmmo = 0;
    tank.fireCooldown = 0.25;
    this.pushEvent({ t: 'mine_drop', x: r1(safe.x), y: r1(safe.y) });
  }

  updateBullets(dt) {
    const segments = this.maze.segments;

    for (let i = this.bullets.length - 1; i >= 0; i--) {
      const b = this.bullets[i];
      b.age += dt;

      if (b.age >= b.lifetime) {
        if (b.type === 'frag') {
          const owner = this.tanks.find((t) => t.id === b.ownerId);
          if (owner && owner.activeFragId === b.id) owner.activeFragId = null;
          this.bullets.splice(i, 1);
          this.detonateFrag(b);
        } else {
          if (b.type === 'missile') {
            this.pushEvent({ t: 'pop', x: r1(b.x), y: r1(b.y) });
          }
          this.bullets.splice(i, 1);
        }
        continue;
      }

      // Homing missile steering (BFS through maze cells!)
      if (b.type === 'missile' && b.age >= POWERUP_CONFIG.missile.armDelay) {
        this.steerHomingMissile(b, dt);
      }

      // Continuous Collision Detection (CCD) with multi-bounce handling in a single tick
      let remT = dt;
      let destroyed = false;

      for (let sub = 0; sub < 6 && remT > 1e-6; sub++) {
        const speed = Math.hypot(b.vx, b.vy);
        if (speed < 1e-4) break;
        const dx = b.vx / speed;
        const dy = b.vy / speed;
        const stepDist = speed * remT;

        const wallHit = raycastWalls(b.x, b.y, dx, dy, stepDist, segments, b.radius);
        const endX = wallHit ? wallHit.x : b.x + dx * stepDist;
        const endY = wallHit ? wallHit.y : b.y + dy * stepDist;

        // Check swept bullet-vs-tank hit along (b.x, b.y) -> (endX, endY)
        const tankHit = this.findEarliestTankHit(b, b.x, b.y, endX, endY);
        if (tankHit) {
          if (b.type === 'frag') {
            const owner = this.tanks.find((t) => t.id === b.ownerId);
            if (owner && owner.activeFragId === b.id) owner.activeFragId = null;
            b.x = tankHit.hx;
            b.y = tankHit.hy;
            this.bullets.splice(i, 1);
            this.detonateFrag(b);
          } else {
            this.bullets.splice(i, 1);
            this.hitTank(tankHit.tank, b.ownerId, b.type);
          }
          destroyed = true;
          break;
        }

        if (!wallHit) {
          b.x = endX;
          b.y = endY;
          break;
        }

        // Reflect off wall!
        const dot = b.vx * wallHit.nx + b.vy * wallHit.ny;
        b.vx = b.vx - 2 * dot * wallHit.nx;
        b.vy = b.vy - 2 * dot * wallHit.ny;
        b.x = wallHit.x + wallHit.nx * 0.08;
        b.y = wallHit.y + wallHit.ny * 0.08;
        b.hasBounced = true;

        if (b.type === 'normal' || b.type === 'frag') {
          this.pushEvent({ t: 'bounce', x: r1(wallHit.x), y: r1(wallHit.y) });
        }

        const usedTime = wallHit.t / speed;
        remT = Math.max(0, remT - usedTime);
      }

      if (destroyed) continue;
    }
  }

  steerHomingMissile(b, dt) {
    const cfg = POWERUP_CONFIG.missile;

    // Pick nearest alive target (prefer opponents; fallback to self if everyone else dead)
    let bestTarget = null;
    let bestDist = Infinity;
    for (const t of this.tanks) {
      if (!t.alive) continue;
      if (t.id === b.ownerId && this.tanks.some((o) => o.alive && o.id !== b.ownerId)) continue;
      const d = Math.hypot(t.x - b.x, t.y - b.y);
      if (d < bestDist) {
        bestDist = d;
        bestTarget = t;
      }
    }
    if (!bestTarget) return;

    let aimX = bestTarget.x;
    let aimY = bestTarget.y;

    // If no direct line of sight, navigate through maze via BFS!
    if (!hasLineOfSight(b.x, b.y, bestTarget.x, bestTarget.y, this.maze.segments, b.radius + 1)) {
      if (this.elapsed >= b.repathAt) {
        b.repathAt = this.elapsed + 0.16;
        const sc = worldToCell(this.maze, b.x, b.y);
        const gc = worldToCell(this.maze, bestTarget.x, bestTarget.y);
        b.path = findCellPath(this.maze, sc.c, sc.r, gc.c, gc.r);
        if (b.path.length > 1) b.path.shift();
      }
      if (b.path && b.path.length > 0) {
        const curCell = worldToCell(this.maze, b.x, b.y);
        while (b.path.length > 1 && b.path[0].c === curCell.c && b.path[0].r === curCell.r) {
          b.path.shift();
        }
        const wp = cellCenter(this.maze, b.path[0].c, b.path[0].r);
        aimX = wp.x;
        aimY = wp.y;
      }
    }

    const curAngle = Math.atan2(b.vy, b.vx);
    const desiredAngle = Math.atan2(aimY - b.y, aimX - b.x);
    const diff = angleDiff(curAngle, desiredAngle);
    const maxStep = cfg.turnRate * dt;
    const nextAngle = curAngle + Math.max(-maxStep, Math.min(maxStep, diff));
    b.vx = Math.cos(nextAngle) * cfg.speed;
    b.vy = Math.sin(nextAngle) * cfg.speed;
  }

  findEarliestTankHit(b, x1, y1, x2, y2) {
    let best = null;
    let bestT = 2;

    for (const tank of this.tanks) {
      if (!tank.alive) continue;
      if (tank.id === b.ownerId) {
        if (!b.hasBounced && b.age < BULLET_SELF_HIT_GRACE) continue;
        // If spawned from a wall-grazing bounce and moving away from self, don't self-hit on frame 0
        if (b.age < 0.08) {
          const towardSelf = (tank.x - x1) * b.vx + (tank.y - y1) * b.vy;
          if (towardSelf <= 0) continue;
        }
      }
      const hitRadius = TANK_RADIUS + b.radius - 1;
      const t = segmentCircleHit(x1, y1, x2, y2, tank.x, tank.y, hitRadius);
      if (t !== null && t < bestT) {
        bestT = t;
        best = {
          tank,
          hx: x1 + (x2 - x1) * t,
          hy: y1 + (y2 - y1) * t,
        };
      }
    }
    return best;
  }

  updateMines(dt) {
    const cfg = POWERUP_CONFIG.mine;
    for (let i = this.mines.length - 1; i >= 0; i--) {
      const m = this.mines[i];
      m.age += dt;
      if (m.age >= m.lifetime) {
        this.mines.splice(i, 1);
        continue;
      }
      if (!m.armed && m.age >= cfg.armDelay) {
        m.armed = true;
        this.pushEvent({ t: 'mine_armed', x: r1(m.x), y: r1(m.y) });
      }
      if (m.age < cfg.ownerClearDelay) continue;

      let triggered = false;
      for (const tank of this.tanks) {
        if (!tank.alive) continue;
        // Enemies trigger immediately once ownerClearDelay passes; owner only once armed
        if (tank.id === m.ownerId && !m.armed) continue;
        if (Math.hypot(tank.x - m.x, tank.y - m.y) <= cfg.triggerRadius + TANK_RADIUS * 0.5) {
          triggered = true;
          break;
        }
      }

      if (triggered) {
        this.mines.splice(i, 1);
        this.pushEvent({ t: 'mine_boom', x: r1(m.x), y: r1(m.y) });
        for (const tank of this.tanks) {
          if (!tank.alive) continue;
          if (Math.hypot(tank.x - m.x, tank.y - m.y) <= cfg.blastRadius + TANK_RADIUS) {
            this.hitTank(tank, m.ownerId, 'mine');
          }
        }
      }
    }
  }

  updatePickups() {
    if (!this.settings.powerups) return;

    // Spawn new random power-up on schedule
    if (
      this.phase === 'playing' &&
      this.elapsed >= this.nextPickupSpawnAt &&
      this.pickups.length < POWERUP_CONFIG.maxOnMap
    ) {
      this.spawnRandomPickup();
      this.scheduleNextPickup();
    }

    // Check tank pickup collisions
    const pickupDist = TANK_RADIUS + POWERUP_CONFIG.pickupRadius;
    for (let i = this.pickups.length - 1; i >= 0; i--) {
      const pk = this.pickups[i];
      for (const tank of this.tanks) {
        if (!tank.alive) continue;
        // Allow picking up shield anytime; weapon pickups only if no active weapon (or always replace? Tank Trouble: only when empty, except shield!)
        if (pk.type !== 'shield' && tank.weapon) continue;
        if (Math.hypot(tank.x - pk.x, tank.y - pk.y) <= pickupDist) {
          this.grantPowerup(tank, pk.type);
          this.pickups.splice(i, 1);
          break;
        }
      }
    }
  }

  spawnRandomPickup() {
    const candidates = [];
    for (let r = 0; r < this.maze.rows; r++) {
      for (let c = 0; c < this.maze.cols; c++) {
        const pt = cellCenter(this.maze, c, r);
        const nearTank = this.tanks.some(
          (t) => t.alive && Math.hypot(t.x - pt.x, t.y - pt.y) < this.maze.cellSize * 1.15
        );
        const nearPickup = this.pickups.some((p) => Math.hypot(p.x - pt.x, p.y - pt.y) < 30);
        if (!nearTank && !nearPickup) candidates.push(pt);
      }
    }
    if (candidates.length === 0) return;

    const pt = candidates[Math.floor(Math.random() * candidates.length)];
    const type = POWERUP_TYPES[Math.floor(Math.random() * POWERUP_TYPES.length)];
    this.pickups.push({
      id: this.nextEntityId++,
      type,
      x: pt.x,
      y: pt.y,
    });
    this.pushEvent({ t: 'pickup_spawn', x: r1(pt.x), y: r1(pt.y), k: type });
  }

  grantPowerup(tank, type) {
    this.pushEvent({ t: 'pickup', id: tank.id, x: r1(tank.x), y: r1(tank.y), k: type });
    if (type === 'shield') {
      tank.shieldUntil = this.elapsed + POWERUP_CONFIG.shield.duration;
      return;
    }
    const cfg = POWERUP_CONFIG[type];
    tank.weapon = type;
    tank.weaponAmmo = cfg.ammo;
    tank.weaponExpireAt = this.elapsed + cfg.expireAfter;
  }

  hitTank(target, killerId, cause) {
    if (!target.alive) return;
    if (this.elapsed < target.invulnUntil) return;

    // Shield absorbs 1 lethal hit!
    if (this.elapsed < target.shieldUntil) {
      target.shieldUntil = 0;
      target.invulnUntil = this.elapsed + POWERUP_CONFIG.shield.postBreakInvuln;
      this.pushEvent({ t: 'shield_break', x: r1(target.x), y: r1(target.y), id: target.id });
      return;
    }

    target.alive = false;
    target.aimPath = null;
    const killer = this.tanks.find((t) => t.id === killerId);
    const selfKill = killerId === target.id;
    this.pushEvent({
      t: 'explode',
      x: r1(target.x),
      y: r1(target.y),
      c: target.color,
      victimId: target.id,
      victimName: target.name,
      killerId,
      killerName: killer ? killer.name : '',
      selfKill,
      cause,
    });
  }

  finishRound(participants) {
    const aliveTanks = this.tanks.filter((t) => t.alive);
    let winnerId = null;
    let winnerName = null;
    let isDraw = false;

    if (aliveTanks.length === 1) {
      winnerId = aliveTanks[0].id;
      winnerName = aliveTanks[0].name;
      const p = participants.find((item) => item.id === winnerId);
      if (p) {
        p.score = (p.score || 0) + 1;
        if (this.settings.winScore > 0 && p.score >= this.settings.winScore) {
          this.matchWinnerId = p.id;
        }
      }
    } else {
      isDraw = true;
    }

    const scores = participants.map((p) => ({
      id: p.id,
      name: p.name,
      color: p.color,
      isBot: Boolean(p.isBot),
      score: p.score || 0,
    }));

    this.lastRoundResult = {
      roundNumber: this.roundNumber,
      winnerId,
      winnerName,
      isDraw,
      matchWinnerId: this.matchWinnerId,
      scores,
    };

    this.phase = 'round_end';
    this.phaseTimer = ROUND_END_PAUSE_SEC;

    if (this.callbacks.onRoundEnd) {
      this.callbacks.onRoundEnd(this.lastRoundResult);
    }
  }

  getMazePayload() {
    if (!this.maze) return null;
    return {
      round: this.roundNumber,
      cols: this.maze.cols,
      rows: this.maze.rows,
      cellSize: this.maze.cellSize,
      width: this.maze.width,
      height: this.maze.height,
      walls: this.maze.segments.map((s) => [s.x1, s.y1, s.x2, s.y2]),
    };
  }

  /**
   * Builds a per-viewer authoritative snapshot!
   * Implements TRUE Server-Side Fog of War:
   * Armed stealth mines are COMPLETELY OMITTED from snapshots sent to rival players,
   * so inspecting WebSocket traffic in DevTools cannot reveal enemy stealth mines!
   */
  buildSnapshotForViewer(viewerId) {
    const tanks = this.tanks.map((t) => [
      t.id,
      r1(t.x),
      r1(t.y),
      r3(t.angle),
      t.alive ? 1 : 0,
      t.weapon || '',
      t.weaponAmmo,
      this.elapsed < t.shieldUntil ? 1 : 0,
      t.aimPath,
    ]);

    const bullets = this.bullets.map((b) => [
      b.id,
      r1(b.x),
      r1(b.y),
      r1(b.vx),
      r1(b.vy),
      b.type,
      b.ownerId,
    ]);

    const pickups = this.pickups.map((p) => [p.id, r1(p.x), r1(p.y), p.type]);

    const visibleMines = [];
    for (const m of this.mines) {
      // Unarmed mines are visible to everyone; armed stealth mines ONLY to their owner!
      if (!m.armed || m.ownerId === viewerId) {
        visibleMines.push([m.id, r1(m.x), r1(m.y), m.armed ? 1 : 0, m.ownerId === viewerId ? 1 : 0]);
      }
    }

    return {
      type: 'state',
      t: Date.now(),
      ph: this.phase,
      pt: r1(Math.max(0, this.phaseTimer)),
      k: tanks,
      b: bullets,
      p: pickups,
      m: visibleMines,
      e: this.events,
    };
  }

  consumeEvents() {
    this.events = [];
  }
}
