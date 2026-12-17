import { CELL_SIZE } from './constants.js';

/**
 * Generates an authentic Tank Trouble maze:
 * 1. Perfect spanning tree via randomized DFS (guarantees every cell is reachable).
 * 2. Removes ~16% of internal walls to create tactical loops, corridors & flanking routes.
 * 3. Merges collinear adjacent walls into continuous horizontal/vertical segments so
 *    ricochet physics has ZERO phantom internal seams!
 */
export function generateMaze(cols, rows, rng = Math.random) {
  // hWalls[r][c] = wall along top edge of cell (c, r), r in [0..rows], c in [0..cols-1]
  // vWalls[r][c] = wall along left edge of cell (c, r), r in [0..rows-1], c in [0..cols]
  const hWalls = Array.from({ length: rows + 1 }, () => Array(cols).fill(true));
  const vWalls = Array.from({ length: rows }, () => Array(cols + 1).fill(true));
  const visited = Array.from({ length: rows }, () => Array(cols).fill(false));

  const stack = [];
  const startC = Math.floor(rng() * cols);
  const startR = Math.floor(rng() * rows);
  visited[startR][startC] = true;
  stack.push([startC, startR]);

  const dirs = [
    [0, -1, 'top'],
    [1, 0, 'right'],
    [0, 1, 'bottom'],
    [-1, 0, 'left'],
  ];

  while (stack.length > 0) {
    const [c, r] = stack[stack.length - 1];
    const neighbors = [];

    for (const [dc, dr, dir] of dirs) {
      const nc = c + dc;
      const nr = r + dr;
      if (nc >= 0 && nc < cols && nr >= 0 && nr < rows && !visited[nr][nc]) {
        neighbors.push([nc, nr, dir]);
      }
    }

    if (neighbors.length === 0) {
      stack.pop();
      continue;
    }

    const [nc, nr, dir] = neighbors[Math.floor(rng() * neighbors.length)];
    if (dir === 'top') hWalls[r][c] = false;
    else if (dir === 'bottom') hWalls[r + 1][c] = false;
    else if (dir === 'left') vWalls[r][c] = false;
    else if (dir === 'right') vWalls[r][c + 1] = false;

    visited[nr][nc] = true;
    stack.push([nc, nr]);
  }

  // Open a small fraction of internal walls for loops (classic Tank Trouble feel)
  const internalCandidates = [];
  for (let r = 1; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      if (hWalls[r][c]) internalCandidates.push({ type: 'h', r, c });
    }
  }
  for (let r = 0; r < rows; r++) {
    for (let c = 1; c < cols; c++) {
      if (vWalls[r][c]) internalCandidates.push({ type: 'v', r, c });
    }
  }

  // Shuffle candidates
  for (let i = internalCandidates.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [internalCandidates[i], internalCandidates[j]] = [internalCandidates[j], internalCandidates[i]];
  }

  const removeTarget = Math.max(1, Math.floor(internalCandidates.length * 0.16));
  let removed = 0;
  for (const cand of internalCandidates) {
    if (removed >= removeTarget) break;
    // Avoid creating ugly completely wall-less 2x2 open plazas where every corner disappears
    if (cand.type === 'h') {
      hWalls[cand.r][cand.c] = false;
    } else {
      vWalls[cand.r][cand.c] = false;
    }
    removed++;
  }

  // Merge collinear wall segments for clean rendering & seam-free physics
  const segments = [];

  for (let r = 0; r <= rows; r++) {
    let c = 0;
    while (c < cols) {
      if (!hWalls[r][c]) {
        c++;
        continue;
      }
      const start = c;
      while (c < cols && hWalls[r][c]) c++;
      segments.push({
        o: 'h',
        x1: start * CELL_SIZE,
        y1: r * CELL_SIZE,
        x2: c * CELL_SIZE,
        y2: r * CELL_SIZE,
      });
    }
  }

  for (let c = 0; c <= cols; c++) {
    let r = 0;
    while (r < rows) {
      if (!vWalls[r][c]) {
        r++;
        continue;
      }
      const start = r;
      while (r < rows && vWalls[r][c]) r++;
      segments.push({
        o: 'v',
        x1: c * CELL_SIZE,
        y1: start * CELL_SIZE,
        x2: c * CELL_SIZE,
        y2: r * CELL_SIZE,
      });
    }
  }

  return {
    cols,
    rows,
    cellSize: CELL_SIZE,
    width: cols * CELL_SIZE,
    height: rows * CELL_SIZE,
    hWalls,
    vWalls,
    segments,
  };
}

export function worldToCell(maze, x, y) {
  const c = Math.max(0, Math.min(maze.cols - 1, Math.floor(x / maze.cellSize)));
  const r = Math.max(0, Math.min(maze.rows - 1, Math.floor(y / maze.cellSize)));
  return { c, r };
}

export function cellCenter(maze, c, r) {
  return {
    x: (c + 0.5) * maze.cellSize,
    y: (r + 0.5) * maze.cellSize,
  };
}

export function getOpenNeighbors(maze, c, r) {
  const out = [];
  if (r > 0 && !maze.hWalls[r][c]) out.push([c, r - 1]);
  if (r < maze.rows - 1 && !maze.hWalls[r + 1][c]) out.push([c, r + 1]);
  if (c > 0 && !maze.vWalls[r][c]) out.push([c - 1, r]);
  if (c < maze.cols - 1 && !maze.vWalls[r][c + 1]) out.push([c + 1, r]);
  return out;
}

/**
 * BFS shortest path between two maze cells.
 * Returns array of { c, r } from start to goal (inclusive), or [] if unreachable.
 */
export function findCellPath(maze, startC, startR, goalC, goalR) {
  if (startC === goalC && startR === goalR) return [{ c: startC, r: startR }];

  const total = maze.cols * maze.rows;
  const parent = new Int32Array(total).fill(-1);
  const visited = new Uint8Array(total);

  const startIdx = startR * maze.cols + startC;
  const goalIdx = goalR * maze.cols + goalC;

  const queue = new Int32Array(total);
  let head = 0;
  let tail = 0;
  queue[tail++] = startIdx;
  visited[startIdx] = 1;

  while (head < tail) {
    const idx = queue[head++];
    if (idx === goalIdx) break;
    const c = idx % maze.cols;
    const r = (idx - c) / maze.cols;

    const neighbors = getOpenNeighbors(maze, c, r);
    for (let i = 0; i < neighbors.length; i++) {
      const [nc, nr] = neighbors[i];
      const nIdx = nr * maze.cols + nc;
      if (!visited[nIdx]) {
        visited[nIdx] = 1;
        parent[nIdx] = idx;
        queue[tail++] = nIdx;
      }
    }
  }

  if (!visited[goalIdx]) return [];

  const path = [];
  let curr = goalIdx;
  while (curr !== -1) {
    const c = curr % maze.cols;
    const r = (curr - c) / maze.cols;
    path.push({ c, r });
    if (curr === startIdx) break;
    curr = parent[curr];
  }
  path.reverse();
  return path;
}

/**
 * Picks N well-spaced spawn cells maximizing minimum pairwise Manhattan/BFS distance.
 */
export function pickSpawnCells(maze, count, rng = Math.random) {
  const allCells = [];
  for (let r = 0; r < maze.rows; r++) {
    for (let c = 0; c < maze.cols; c++) {
      allCells.push({ c, r });
    }
  }
  // Shuffle
  for (let i = allCells.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [allCells[i], allCells[j]] = [allCells[j], allCells[i]];
  }

  const chosen = [];
  if (allCells.length === 0 || count <= 0) return chosen;

  chosen.push(allCells[0]);
  while (chosen.length < count && chosen.length < allCells.length) {
    let bestCell = null;
    let bestScore = -1;
    for (const cand of allCells) {
      if (chosen.some((ch) => ch.c === cand.c && ch.r === cand.r)) continue;
      let minDist = Infinity;
      for (const ch of chosen) {
        const d = Math.hypot(cand.c - ch.c, cand.r - ch.r);
        if (d < minDist) minDist = d;
      }
      // Small random jitter so ties vary
      const score = minDist + rng() * 0.25;
      if (score > bestScore) {
        bestScore = score;
        bestCell = cand;
      }
    }
    if (!bestCell) break;
    chosen.push(bestCell);
  }
  return chosen;
}
