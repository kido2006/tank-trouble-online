import { WALL_HALF } from './constants.js';

export function clamp(v, min, max) {
  return v < min ? min : v > max ? max : v;
}

export function normalizeAngle(a) {
  let r = a % (Math.PI * 2);
  if (r > Math.PI) r -= Math.PI * 2;
  if (r < -Math.PI) r += Math.PI * 2;
  return r;
}

export function angleDiff(from, to) {
  return normalizeAngle(to - from);
}

/**
 * Resolves a moving circle (tank) against all maze wall capsules + arena bounds.
 * Iterative relaxation ensures smooth wall sliding and zero corner-snagging.
 */
export function resolveCircleVsWalls(x, y, radius, maze) {
  const minDist = radius + WALL_HALF;
  const minDistSq = minDist * minDist;
  let rx = x;
  let ry = y;
  const segments = maze.segments;

  for (let iter = 0; iter < 3; iter++) {
    for (let i = 0; i < segments.length; i++) {
      const s = segments[i];
      let cx;
      let cy;
      if (s.o === 'h') {
        cx = clamp(rx, s.x1, s.x2);
        cy = s.y1;
      } else {
        cx = s.x1;
        cy = clamp(ry, s.y1, s.y2);
      }
      const dx = rx - cx;
      const dy = ry - cy;
      const distSq = dx * dx + dy * dy;
      if (distSq < minDistSq) {
        if (distSq > 1e-8) {
          const dist = Math.sqrt(distSq);
          const push = minDist - dist;
          rx += (dx / dist) * push;
          ry += (dy / dist) * push;
        } else {
          if (s.o === 'h') ry += minDist;
          else rx += minDist;
        }
      }
    }
    rx = clamp(rx, minDist, maze.width - minDist);
    ry = clamp(ry, minDist, maze.height - minDist);
  }

  return { x: rx, y: ry };
}

/**
 * Exact continuous raycast of a circle of `radius` moving from (ox, oy)
 * along unit vector (dx, dy) up to `maxDist` against all maze wall capsules.
 * Returns null or { t, x, y, nx, ny }.
 */
export function raycastWalls(ox, oy, dx, dy, maxDist, segments, radius = 0) {
  const R = WALL_HALF + radius;
  const R2 = R * R;
  let bestT = maxDist + 1e-6;
  let bestNx = 0;
  let bestNy = 0;
  let hit = false;

  const testCircle = (cx, cy) => {
    const ocx = ox - cx;
    const ocy = oy - cy;
    const b = ocx * dx + ocy * dy;
    if (b >= 0) return; // Moving away from endpoint circle center
    const c = ocx * ocx + ocy * ocy - R2;
    if (c < -1e-4) {
      // Already slightly inside endpoint circle while approaching -> immediate bounce
      const dist = Math.hypot(ocx, ocy);
      if (dist > 1e-6) {
        const nx = ocx / dist;
        const ny = ocy / dist;
        if (dx * nx + dy * ny < 0 && 0 < bestT) {
          bestT = 0;
          bestNx = nx;
          bestNy = ny;
          hit = true;
        }
      }
      return;
    }
    const disc = b * b - c;
    if (disc < 0) return;
    const t = -b - Math.sqrt(disc);
    if (t >= 0 && t < bestT) {
      const hx = ox + dx * t;
      const hy = oy + dy * t;
      const nx = (hx - cx) / R;
      const ny = (hy - cy) / R;
      if (dx * nx + dy * ny < 0) {
        bestT = t;
        bestNx = nx;
        bestNy = ny;
        hit = true;
      }
    }
  };

  for (let i = 0; i < segments.length; i++) {
    const s = segments[i];
    if (s.o === 'h') {
      const y = s.y1;
      if (dy > 1e-8) {
        const t = (y - R - oy) / dy;
        if (t >= 0 && t < bestT) {
          const hx = ox + dx * t;
          if (hx >= s.x1 && hx <= s.x2) {
            bestT = t;
            bestNx = 0;
            bestNy = -1;
            hit = true;
          }
        }
      } else if (dy < -1e-8) {
        const t = (y + R - oy) / dy;
        if (t >= 0 && t < bestT) {
          const hx = ox + dx * t;
          if (hx >= s.x1 && hx <= s.x2) {
            bestT = t;
            bestNx = 0;
            bestNy = 1;
            hit = true;
          }
        }
      }
      testCircle(s.x1, y);
      testCircle(s.x2, y);
    } else {
      const x = s.x1;
      if (dx > 1e-8) {
        const t = (x - R - ox) / dx;
        if (t >= 0 && t < bestT) {
          const hy = oy + dy * t;
          if (hy >= s.y1 && hy <= s.y2) {
            bestT = t;
            bestNx = -1;
            bestNy = 0;
            hit = true;
          }
        }
      } else if (dx < -1e-8) {
        const t = (x + R - ox) / dx;
        if (t >= 0 && t < bestT) {
          const hy = oy + dy * t;
          if (hy >= s.y1 && hy <= s.y2) {
            bestT = t;
            bestNx = 1;
            bestNy = 0;
            hit = true;
          }
        }
      }
      testCircle(x, s.y1);
      testCircle(x, s.y2);
    }
  }

  if (!hit || bestT > maxDist) return null;

  return {
    t: bestT,
    x: ox + dx * bestT,
    y: oy + dy * bestT,
    nx: bestNx,
    ny: bestNy,
  };
}

/**
 * Swept segment (x1, y1) -> (x2, y2) intersection against circle (cx, cy, r).
 * Returns earliest normalized t in [0, 1], or null if no intersection.
 */
export function segmentCircleHit(x1, y1, x2, y2, cx, cy, r) {
  const sx = x2 - x1;
  const sy = y2 - y1;
  const fx = x1 - cx;
  const fy = y1 - cy;
  const a = sx * sx + sy * sy;
  const r2 = r * r;

  if (fx * fx + fy * fy <= r2) return 0;
  if (a < 1e-10) return null;

  const b = 2 * (fx * sx + fy * sy);
  const c = fx * fx + fy * fy - r2;
  const disc = b * b - 4 * a * c;
  if (disc < 0) return null;

  const t = (-b - Math.sqrt(disc)) / (2 * a);
  if (t >= 0 && t <= 1) return t;
  return null;
}

/**
 * Traces a bouncing ray (used for Laser sight, Laser beam, and Laika AI ricochet solver).
 */
export function traceBouncingRay(ox, oy, angle, maxLength, maxBounces, segments, radius = 1) {
  let x = ox;
  let y = oy;
  let dx = Math.cos(angle);
  let dy = Math.sin(angle);
  let remaining = maxLength;
  let bounces = 0;
  const points = [{ x, y }];

  while (remaining > 0.5 && bounces <= maxBounces) {
    const hit = raycastWalls(x, y, dx, dy, remaining, segments, radius);
    if (!hit) {
      x += dx * remaining;
      y += dy * remaining;
      points.push({ x, y });
      break;
    }

    points.push({ x: hit.x, y: hit.y });
    remaining -= hit.t;

    if (bounces >= maxBounces) break;

    const dot = dx * hit.nx + dy * hit.ny;
    dx = dx - 2 * dot * hit.nx;
    dy = dy - 2 * dot * hit.ny;
    const len = Math.hypot(dx, dy) || 1;
    dx /= len;
    dy /= len;

    // Slight nudge along outward normal to avoid self-intersection on next step
    x = hit.x + hit.nx * 0.08;
    y = hit.y + hit.ny * 0.08;
    bounces++;
  }

  return { points, bounces };
}

/**
 * Checks whether a point is strictly inside the arena and not embedded in walls.
 */
export function hasLineOfSight(x1, y1, x2, y2, segments, radius = 2) {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const dist = Math.hypot(dx, dy);
  if (dist < 1e-6) return true;
  const hit = raycastWalls(x1, y1, dx / dist, dy / dist, dist, segments, radius);
  return hit === null;
}
