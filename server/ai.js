import { BARREL_LENGTH, TANK_RADIUS } from './constants.js';
import { cellCenter, findCellPath, worldToCell } from './maze.js';
import { angleDiff, hasLineOfSight, segmentCircleHit, traceBouncingRay } from './physics.js';

const DIFFICULTY_PROFILES = {
  easy: {
    decisionInterval: 0.28,
    aimTolerance: 0.16,
    maxRicochetBounces: 0,
    dodgeRadius: 95,
    fireCooldown: 0.95,
    aimScanSteps: 0,
    jitter: 0.12,
  },
  normal: {
    decisionInterval: 0.14,
    aimTolerance: 0.09,
    maxRicochetBounces: 1,
    dodgeRadius: 145,
    fireCooldown: 0.48,
    aimScanSteps: 18,
    jitter: 0.04,
  },
  hard: {
    decisionInterval: 0.08,
    aimTolerance: 0.055,
    maxRicochetBounces: 2,
    dodgeRadius: 185,
    fireCooldown: 0.28,
    aimScanSteps: 30,
    jitter: 0.015,
  },
};

/**
 * 100% Server-Side Laika AI Controller.
 * Computes pure boolean tank inputs { up, down, left, right, fire } —
 * obeying the EXACT same physics and weapon constraints as human players!
 */
export class LaikaAI {
  constructor(difficulty = 'normal') {
    this.setDifficulty(difficulty);
    this.stateByTank = new Map();
  }

  setDifficulty(difficulty) {
    this.difficulty = DIFFICULTY_PROFILES[difficulty] ? difficulty : 'normal';
    this.profile = DIFFICULTY_PROFILES[this.difficulty];
  }

  reset() {
    this.stateByTank.clear();
  }

  getTankMemory(tankId) {
    let mem = this.stateByTank.get(tankId);
    if (!mem) {
      mem = {
        nextThinkAt: 0,
        lastFireAt: 0,
        path: [],
        aimAngle: null,
        wantsFire: false,
        lastX: 0,
        lastY: 0,
        stuckTimer: 0,
        unstuckUntil: 0,
        unstuckTurn: 1,
      };
      this.stateByTank.set(tankId, mem);
    }
    return mem;
  }

  computeInput(tank, engine, dt) {
    const out = { up: false, down: false, left: false, right: false, fire: false };
    if (!tank.alive) return out;

    const mem = this.getTankMemory(tank.id);
    const now = engine.elapsed;
    const p = this.profile;

    // 1. Detect if bot is stuck against a wall corner
    const movedDist = Math.hypot(tank.x - mem.lastX, tank.y - mem.lastY);
    mem.lastX = tank.x;
    mem.lastY = tank.y;
    if (movedDist < 0.35 && now > mem.unstuckUntil) {
      mem.stuckTimer += dt;
      if (mem.stuckTimer > 0.65) {
        mem.stuckTimer = 0;
        mem.unstuckUntil = now + 0.45;
        mem.unstuckTurn = Math.random() < 0.5 ? 1 : -1;
      }
    } else {
      mem.stuckTimer = Math.max(0, mem.stuckTimer - dt * 2);
    }

    if (now < mem.unstuckUntil) {
      out.down = true;
      if (mem.unstuckTurn > 0) out.right = true;
      else out.left = true;
      return out;
    }

    // 2. Remote-detonate active Frag bomb if close to an enemy and safe from self
    if (tank.activeFragId) {
      const frag = engine.bullets.find((b) => b.id === tank.activeFragId);
      if (frag) {
        const selfDist = Math.hypot(frag.x - tank.x, frag.y - tank.y);
        const enemyNear = engine.tanks.some(
          (other) =>
            other.alive &&
            other.id !== tank.id &&
            Math.hypot(frag.x - other.x, frag.y - other.y) < 105
        );
        if (enemyNear && selfDist > 75) {
          out.fire = true;
          return out;
        }
      }
    }

    // 3. Urgent Bullet Evasion (highest priority!)
    const dodge = this.findThreatBullet(tank, engine);
    if (dodge) {
      const perpAngle1 = Math.atan2(dodge.vy, dodge.vx) + Math.PI / 2;
      const perpAngle2 = perpAngle1 - Math.PI;
      const d1 = Math.abs(angleDiff(tank.angle, perpAngle1));
      const d2 = Math.abs(angleDiff(tank.angle, perpAngle2));
      const desired = d1 < d2 ? perpAngle1 : perpAngle2;
      const diff = angleDiff(tank.angle, desired);

      if (Math.abs(diff) > 0.18) {
        if (diff > 0) out.right = true;
        else out.left = true;
      }
      if (Math.abs(diff) < Math.PI / 2) out.up = true;
      else out.down = true;
      return out;
    }

    // 4. Periodic tactical thinking (pathfinding + ricochet shot analysis)
    if (now >= mem.nextThinkAt) {
      mem.nextThinkAt = now + p.decisionInterval * (0.85 + Math.random() * 0.3);
      this.planTactics(tank, mem, engine);
    }

    // 5. Execute aiming & firing if we have a firing solution
    if (mem.aimAngle !== null) {
      const diff = angleDiff(tank.angle, mem.aimAngle);
      if (Math.abs(diff) > p.aimTolerance) {
        if (diff > 0) out.right = true;
        else out.left = true;
      } else if (mem.wantsFire && now - mem.lastFireAt >= p.fireCooldown) {
        if (this.isSafeToFire(tank, engine)) {
          out.fire = true;
          mem.lastFireAt = now;
          mem.wantsFire = false;
        }
      }
      // Subtle micro-movement while aiming if far from target
      if (mem.path.length > 2 && Math.abs(diff) < 0.5) {
        out.up = true;
      }
      return out;
    }

    // 6. Follow BFS navigation waypoints
    if (mem.path.length > 0) {
      const myCell = worldToCell(engine.maze, tank.x, tank.y);
      while (mem.path.length > 1 && mem.path[0].c === myCell.c && mem.path[0].r === myCell.r) {
        mem.path.shift();
      }
      const next = mem.path[0];
      const targetPt = cellCenter(engine.maze, next.c, next.r);
      const targetAngle = Math.atan2(targetPt.y - tank.y, targetPt.x - tank.x);
      const diff = angleDiff(tank.angle, targetAngle);

      if (Math.abs(diff) > 0.14) {
        if (diff > 0) out.right = true;
        else out.left = true;
      }
      if (Math.abs(diff) < 0.85) {
        out.up = true;
      }

      // Drop Stealth Mine when carrying one and enemy is chasing nearby
      if (tank.weapon === 'mine' && now - mem.lastFireAt > 1.2) {
        const nearest = this.findNearestEnemy(tank, engine);
        if (nearest && nearest.dist < 220 && nearest.dist > 80) {
          out.fire = true;
          mem.lastFireAt = now;
        }
      }
    }

    return out;
  }

  findThreatBullet(tank, engine) {
    const maxR = this.profile.dodgeRadius;
    let worst = null;
    let worstTime = 0.72;

    for (let i = 0; i < engine.bullets.length; i++) {
      const b = engine.bullets[i];
      if (b.ownerId === tank.id && !b.hasBounced && b.age < 0.25) continue;
      const rx = tank.x - b.x;
      const ry = tank.y - b.y;
      const dist = Math.hypot(rx, ry);
      if (dist > maxR) continue;

      const v2 = b.vx * b.vx + b.vy * b.vy;
      if (v2 < 1) continue;
      const tCpa = (rx * b.vx + ry * b.vy) / v2;
      if (tCpa < 0 || tCpa > worstTime) continue;

      const cpx = b.x + b.vx * tCpa;
      const cpy = b.y + b.vy * tCpa;
      const missDist = Math.hypot(tank.x - cpx, tank.y - cpy);
      if (missDist < TANK_RADIUS + 14) {
        worstTime = tCpa;
        worst = b;
      }
    }
    return worst;
  }

  findNearestEnemy(tank, engine) {
    let best = null;
    let bestDist = Infinity;
    for (const other of engine.tanks) {
      if (!other.alive || other.id === tank.id) continue;
      const d = Math.hypot(other.x - tank.x, other.y - tank.y);
      if (d < bestDist) {
        bestDist = d;
        best = other;
      }
    }
    return best ? { tank: best, dist: bestDist } : null;
  }

  planTactics(tank, mem, engine) {
    const enemyInfo = this.findNearestEnemy(tank, engine);
    mem.aimAngle = null;
    mem.wantsFire = false;

    if (!enemyInfo) {
      mem.path = [];
      return;
    }

    const enemy = enemyInfo.tank;
    const maze = engine.maze;
    const myCell = worldToCell(maze, tank.x, tank.y);

    // Check if there is a nearby power-up worth grabbing (if we don't already have a special weapon)
    let goalCell = worldToCell(maze, enemy.x, enemy.y);
    if (!tank.weapon && engine.pickups.length > 0 && enemyInfo.dist > 130) {
      let bestPickup = null;
      let bestPDist = Infinity;
      for (const pk of engine.pickups) {
        const d = Math.hypot(pk.x - tank.x, pk.y - tank.y);
        if (d < bestPDist && d < enemyInfo.dist * 0.85) {
          bestPDist = d;
          bestPickup = pk;
        }
      }
      if (bestPickup) {
        goalCell = worldToCell(maze, bestPickup.x, bestPickup.y);
      }
    }

    mem.path = findCellPath(maze, myCell.c, myCell.r, goalCell.c, goalCell.r);
    if (mem.path.length > 1) mem.path.shift();

    // Check if carrying homing missile: fire immediately if path to enemy is open ahead!
    if (tank.weapon === 'missile') {
      if (mem.path.length > 0) {
        const pt = cellCenter(maze, mem.path[0].c, mem.path[0].r);
        mem.aimAngle = Math.atan2(pt.y - tank.y, pt.x - tank.x);
        mem.wantsFire = true;
        return;
      }
    }

    // 1. Direct line-of-sight shot check
    if (
      tank.weapon !== 'mine' &&
      hasLineOfSight(tank.x, tank.y, enemy.x, enemy.y, maze.segments, 4)
    ) {
      const directAngle = Math.atan2(enemy.y - tank.y, enemy.x - tank.x);
      mem.aimAngle = directAngle + (Math.random() - 0.5) * this.profile.jitter;
      mem.wantsFire = true;
      return;
    }

    // 2. Wall-bounce ricochet shot solver (signature Laika trick shots!)
    if (
      tank.weapon !== 'mine' &&
      this.profile.maxRicochetBounces > 0 &&
      enemyInfo.dist < 520
    ) {
      const trickAngle = this.findRicochetShot(tank, enemy, engine);
      if (trickAngle !== null) {
        mem.aimAngle = trickAngle + (Math.random() - 0.5) * this.profile.jitter;
        mem.wantsFire = true;
      }
    }
  }

  findRicochetShot(tank, enemy, engine) {
    const steps = this.profile.aimScanSteps;
    const maxBounces = tank.weapon === 'laser' ? 3 : this.profile.maxRicochetBounces;
    const maxLen = tank.weapon === 'laser' ? 950 : 540;
    const segments = engine.maze.segments;

    for (let i = 0; i < steps; i++) {
      const angle = (i / steps) * Math.PI * 2;
      const mx = tank.x + Math.cos(angle) * BARREL_LENGTH;
      const my = tank.y + Math.sin(angle) * BARREL_LENGTH;
      if (!hasLineOfSight(tank.x, tank.y, mx, my, segments, 4)) continue;

      const trace = traceBouncingRay(mx, my, angle, maxLen, maxBounces, segments, 4);
      let hitsEnemy = false;
      let hitsSelf = false;

      for (let s = 0; s < trace.points.length - 1; s++) {
        const p1 = trace.points[s];
        const p2 = trace.points[s + 1];
        if (s > 0 && segmentCircleHit(p1.x, p1.y, p2.x, p2.y, tank.x, tank.y, TANK_RADIUS + 4) !== null) {
          hitsSelf = true;
          break;
        }
        if (segmentCircleHit(p1.x, p1.y, p2.x, p2.y, enemy.x, enemy.y, TANK_RADIUS - 2) !== null) {
          hitsEnemy = true;
          break;
        }
      }

      if (hitsEnemy && !hitsSelf) {
        return angle;
      }
    }
    return null;
  }

  isSafeToFire(tank, engine) {
    // Don't shoot point-blank directly into a perpendicular wall that will bounce back into our face
    const mx = tank.x + Math.cos(tank.angle) * (BARREL_LENGTH + 8);
    const my = tank.y + Math.sin(tank.angle) * (BARREL_LENGTH + 8);
    return hasLineOfSight(tank.x, tank.y, mx, my, engine.maze.segments, 4.5);
  }
}
