const COLOR_PALETTE = {
  green: { body: '#19c424', dark: '#0c6b12', turret: '#4aff55', light: '#6dff76' },
  red: { body: '#e02f2f', dark: '#7c1212', turret: '#ff6666', light: '#ff8a8a' },
  blue: { body: '#2678e8', dark: '#103c7d', turret: '#63a9ff', light: '#8cc0ff' },
  orange: { body: '#f08716', dark: '#8d4705', turret: '#ffba52', light: '#ffd085' },
  purple: { body: '#9a3ae8', dark: '#4f1580', turret: '#c780ff', light: '#dba8ff' },
  cyan: { body: '#14b8b8', dark: '#085f5f', turret: '#52eeee', light: '#8cf7f7' },
  laika: { body: '#525252', dark: '#272727', turret: '#888888', light: '#aaaaaa' },
};

const POWERUP_META = {
  laser: { bg: '#ffe0e0', border: '#d92626', color: '#d92626', label: 'LASER' },
  missile: { bg: '#ffe8d1', border: '#e66b00', color: '#e66b00', label: 'MISSILE' },
  frag: { bg: '#fff0c2', border: '#d48200', color: '#d48200', label: 'FRAG' },
  gatling: { bg: '#e4ecff', border: '#2a5ad7', color: '#2a5ad7', label: 'GATLING' },
  shield: { bg: '#d6fbff', border: '#0097a7', color: '#0097a7', label: 'SHIELD' },
  mine: { bg: '#efe0ff', border: '#7c2bd9', color: '#7c2bd9', label: 'MINE' },
};

function lerp(a, b, t) {
  return a + (b - a) * t;
}

function lerpAngle(a, b, t) {
  let diff = ((b - a + Math.PI) % (Math.PI * 2)) - Math.PI;
  if (diff < -Math.PI) diff += Math.PI * 2;
  return a + diff * t;
}

export class GameRenderer {
  constructor(canvas, soundFx) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.sound = soundFx;

    this.maze = null;
    this.participantsById = new Map();
    this.myPlayerId = null;

    this.snapshots = []; // [{ recvAt, state }]
    this.interpDelayMs = 46;

    // Purely visual client-side effects (never authoritative!)
    this.particles = [];
    this.lasers = [];
    this.scorchMarks = [];
    this.treads = [];
    this.lastTankPos = new Map();
    this.shake = 0;

    this.rafId = null;
    this.lastFrameAt = performance.now();
    this.onResizeBound = () => this.resizeCanvas();
    window.addEventListener('resize', this.onResizeBound);
    if (typeof ResizeObserver !== 'undefined' && this.canvas.parentElement) {
      this.resizeObserver = new ResizeObserver(() => this.resizeCanvas());
      this.resizeObserver.observe(this.canvas.parentElement);
    }
  }

  setMyPlayerId(id) {
    this.myPlayerId = id;
  }

  setParticipants(list) {
    this.participantsById.clear();
    for (const p of list || []) {
      this.participantsById.set(p.id, p);
    }
  }

  setMaze(maze) {
    this.maze = maze;
    this.snapshots = [];
    this.particles = [];
    this.lasers = [];
    this.scorchMarks = [];
    this.treads = [];
    this.lastTankPos.clear();
    this.shake = 0;
    this.resizeCanvas();
  }

  resizeCanvas() {
    if (!this.maze) return;
    const stage = this.canvas.parentElement;
    if (!stage) return;

    const style = window.getComputedStyle(stage);
    const padX = (parseFloat(style.paddingLeft) || 0) + (parseFloat(style.paddingRight) || 0) + 4;
    const padY = (parseFloat(style.paddingTop) || 0) + (parseFloat(style.paddingBottom) || 0) + 4;
    const availW = Math.max(200, stage.clientWidth - padX);
    const availH = Math.max(160, stage.clientHeight - padY);

    const worldW = this.maze.width + 16;
    const worldH = this.maze.height + 16;
    const scale = Math.min(availW / worldW, availH / worldH);

    const cssW = Math.floor(worldW * scale);
    const cssH = Math.floor(worldH * scale);
    const dpr = Math.min(window.devicePixelRatio || 1, 2);

    this.canvas.style.width = `${cssW}px`;
    this.canvas.style.height = `${cssH}px`;
    this.canvas.width = Math.floor(cssW * dpr);
    this.canvas.height = Math.floor(cssH * dpr);
    this.renderScale = scale * dpr;
    this.worldOffset = 8;
  }

  pushSnapshot(state, onGameEvent) {
    const now = performance.now();
    this.snapshots.push({ recvAt: now, state });
    if (this.snapshots.length > 6) this.snapshots.shift();

    if (Array.isArray(state.e)) {
      for (const ev of state.e) {
        this.handleVisualEvent(ev);
        if (onGameEvent) onGameEvent(ev);
      }
    }
  }

  handleVisualEvent(ev) {
    switch (ev.t) {
      case 'shoot':
        this.sound.shoot(ev.w);
        this.spawnBurst(ev.x, ev.y, 5, '#666', 45, 0.22, 3.2);
        break;
      case 'bounce':
        this.sound.bounce();
        this.spawnBurst(ev.x, ev.y, 4, '#555', 65, 0.18, 2.2);
        break;
      case 'laser':
        this.sound.laser();
        this.shake = Math.max(this.shake, 7);
        this.lasers.push({ pts: ev.pts, color: ev.c, age: 0, duration: 0.36 });
        if (ev.pts) {
          for (let i = 1; i < ev.pts.length; i++) {
            this.spawnBurst(ev.pts[i][0], ev.pts[i][1], 6, '#ff4545', 90, 0.25, 3);
          }
        }
        break;
      case 'explode': {
        this.sound.explode();
        this.shake = Math.max(this.shake, 11);
        const pal = COLOR_PALETTE[ev.c] || COLOR_PALETTE.laika;
        this.scorchMarks.push({ x: ev.x, y: ev.y, r: 22 });
        this.spawnBurst(ev.x, ev.y, 16, pal.body, 170, 0.65, 5.5, true);
        this.spawnBurst(ev.x, ev.y, 14, '#ff7722', 140, 0.45, 5);
        this.spawnBurst(ev.x, ev.y, 10, '#333333', 95, 0.7, 7);
        break;
      }
      case 'frag_boom':
        this.sound.fragBoom();
        this.shake = Math.max(this.shake, 8);
        this.spawnBurst(ev.x, ev.y, 18, '#ff9800', 165, 0.45, 4.5);
        break;
      case 'mine_boom':
        this.sound.explode();
        this.shake = Math.max(this.shake, 12);
        this.scorchMarks.push({ x: ev.x, y: ev.y, r: 26 });
        this.spawnBurst(ev.x, ev.y, 24, '#ff3d00', 190, 0.6, 5.5);
        this.spawnBurst(ev.x, ev.y, 12, '#8e24aa', 130, 0.55, 5);
        break;
      case 'mine_drop':
        this.sound.mineDrop();
        break;
      case 'shield_break':
        this.sound.shieldBreak();
        this.shake = Math.max(this.shake, 5);
        this.spawnBurst(ev.x, ev.y, 16, '#26e8ff', 150, 0.45, 4);
        break;
      case 'pickup':
        this.sound.pickup();
        this.spawnBurst(ev.x, ev.y, 10, '#ffd54f', 110, 0.38, 3.5);
        break;
      case 'pop':
        this.spawnBurst(ev.x, ev.y, 8, '#ff8f00', 80, 0.3, 3.5);
        break;
      case 'go':
        this.sound.go();
        break;
      default:
        break;
    }
  }

  spawnBurst(x, y, count, color, speed, life, size, isDebris = false) {
    for (let i = 0; i < count; i++) {
      const a = Math.random() * Math.PI * 2;
      const spd = speed * (0.25 + Math.random() * 0.85);
      this.particles.push({
        x,
        y,
        vx: Math.cos(a) * spd,
        vy: Math.sin(a) * spd,
        life,
        maxLife: life,
        size: size * (0.65 + Math.random() * 0.6),
        color,
        isDebris,
        rot: Math.random() * Math.PI * 2,
        vrot: (Math.random() - 0.5) * 10,
      });
    }
  }

  start() {
    if (this.rafId) return;
    this.lastFrameAt = performance.now();
    const loop = (now) => {
      const dt = Math.min(0.05, (now - this.lastFrameAt) / 1000);
      this.lastFrameAt = now;
      this.updateEffects(dt);
      this.render(now);
      this.rafId = requestAnimationFrame(loop);
    };
    this.rafId = requestAnimationFrame(loop);
  }

  stop() {
    if (this.rafId) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
  }

  updateEffects(dt) {
    if (this.shake > 0) this.shake = Math.max(0, this.shake - dt * 28);

    for (let i = this.particles.length - 1; i >= 0; i--) {
      const p = this.particles[i];
      p.life -= dt;
      if (p.life <= 0) {
        this.particles.splice(i, 1);
        continue;
      }
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      p.vx *= 0.93;
      p.vy *= 0.93;
      p.rot += p.vrot * dt;
    }

    for (let i = this.lasers.length - 1; i >= 0; i--) {
      const l = this.lasers[i];
      l.age += dt;
      if (l.age >= l.duration) this.lasers.splice(i, 1);
    }

    for (let i = this.treads.length - 1; i >= 0; i--) {
      this.treads[i].life -= dt;
      if (this.treads[i].life <= 0) this.treads.splice(i, 1);
    }
  }

  getInterpolatedState(now) {
    if (this.snapshots.length === 0) return null;
    if (this.snapshots.length === 1) return this.snapshots[0].state;

    const renderAt = now - this.interpDelayMs;
    let s0 = this.snapshots[0];
    let s1 = this.snapshots[this.snapshots.length - 1];

    for (let i = 0; i < this.snapshots.length - 1; i++) {
      if (this.snapshots[i].recvAt <= renderAt && this.snapshots[i + 1].recvAt >= renderAt) {
        s0 = this.snapshots[i];
        s1 = this.snapshots[i + 1];
        break;
      }
    }

    if (renderAt >= s1.recvAt) {
      return s1.state;
    }
    if (renderAt <= s0.recvAt) {
      return s0.state;
    }

    const span = Math.max(1, s1.recvAt - s0.recvAt);
    const alpha = Math.max(0, Math.min(1, (renderAt - s0.recvAt) / span));

    const prevTanks = new Map(s0.state.k.map((t) => [t[0], t]));
    const interpTanks = s1.state.k.map((t1) => {
      const t0 = prevTanks.get(t1[0]);
      if (!t0 || !t0[4] || !t1[4]) return t1;
      return [
        t1[0],
        lerp(t0[1], t1[1], alpha),
        lerp(t0[2], t1[2], alpha),
        lerpAngle(t0[3], t1[3], alpha),
        t1[4],
        t1[5],
        t1[6],
        t1[7],
        t1[8],
      ];
    });

    const prevBullets = new Map(s0.state.b.map((b) => [b[0], b]));
    const interpBullets = s1.state.b.map((b1) => {
      const b0 = prevBullets.get(b1[0]);
      if (!b0) return b1;
      // Only interpolate smoothly if bullet didn't teleport/bounce massively
      const dist = Math.hypot(b1[1] - b0[1], b1[2] - b0[2]);
      if (dist > 45) return b1;
      return [b1[0], lerp(b0[1], b1[1], alpha), lerp(b0[2], b1[2], alpha), b1[3], b1[4], b1[5], b1[6]];
    });

    return {
      ...s1.state,
      k: interpTanks,
      b: interpBullets,
    };
  }

  render(now) {
    if (!this.maze) return;
    const ctx = this.ctx;
    const scale = this.renderScale || 1;

    ctx.save();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.fillStyle = '#e6e6e6';
    ctx.fillRect(0, 0, this.canvas.width, this.canvas.height);

    const sx = this.shake > 0 ? (Math.random() - 0.5) * this.shake : 0;
    const sy = this.shake > 0 ? (Math.random() - 0.5) * this.shake : 0;
    ctx.scale(scale, scale);
    ctx.translate(this.worldOffset + sx, this.worldOffset + sy);

    this.drawFloorAndGrid(ctx);
    this.drawScorchMarks(ctx);
    this.drawTreads(ctx);

    const state = this.getInterpolatedState(now);
    if (state) {
      this.drawPickups(ctx, state.p, now);
      this.drawMines(ctx, state.m, now);
      this.drawLaserAimPaths(ctx, state.k, now);
      this.drawBullets(ctx, state.b, now);
      this.drawTanks(ctx, state.k, now);
    }

    this.drawWalls(ctx);
    this.drawLasers(ctx);
    this.drawParticles(ctx);

    // Draw floating player names ON TOP of walls so names are never obscured (matches screenshot!)
    if (state) {
      this.drawTankLabels(ctx, state.k);
    }

    ctx.restore();
  }

  drawFloorAndGrid(ctx) {
    const { width, height, cellSize, cols, rows } = this.maze;
    ctx.fillStyle = '#e7e7e7';
    ctx.fillRect(0, 0, width, height);

    // Very subtle tile hint
    ctx.strokeStyle = 'rgba(0, 0, 0, 0.03)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (let c = 1; c < cols; c++) {
      ctx.moveTo(c * cellSize, 0);
      ctx.lineTo(c * cellSize, height);
    }
    for (let r = 1; r < rows; r++) {
      ctx.moveTo(0, r * cellSize);
      ctx.lineTo(width, r * cellSize);
    }
    ctx.stroke();
  }

  drawWalls(ctx) {
    const walls = this.maze.walls;

    // Subtle soft shadow
    ctx.save();
    ctx.strokeStyle = 'rgba(0, 0, 0, 0.11)';
    ctx.lineWidth = 7;
    ctx.lineCap = 'square';
    ctx.beginPath();
    for (let i = 0; i < walls.length; i++) {
      const [x1, y1, x2, y2] = walls[i];
      ctx.moveTo(x1 + 2, y1 + 2.5);
      ctx.lineTo(x2 + 2, y2 + 2.5);
    }
    ctx.stroke();

    // Crisp classic Tank Trouble dark gray walls
    ctx.strokeStyle = '#4d4d4d';
    ctx.lineWidth = 6;
    ctx.lineCap = 'square';
    ctx.beginPath();
    for (let i = 0; i < walls.length; i++) {
      const [x1, y1, x2, y2] = walls[i];
      ctx.moveTo(x1, y1);
      ctx.lineTo(x2, y2);
    }
    ctx.stroke();
    ctx.restore();
  }

  drawScorchMarks(ctx) {
    for (const s of this.scorchMarks) {
      const grad = ctx.createRadialGradient(s.x, s.y, 2, s.x, s.y, s.r);
      grad.addColorStop(0, 'rgba(30, 30, 30, 0.34)');
      grad.addColorStop(0.6, 'rgba(50, 50, 50, 0.14)');
      grad.addColorStop(1, 'rgba(50, 50, 50, 0)');
      ctx.fillStyle = grad;
      ctx.beginPath();
      ctx.arc(s.x, s.y, s.r, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  drawTreads(ctx) {
    for (const tr of this.treads) {
      const alpha = Math.max(0, (tr.life / 2.6) * 0.18);
      ctx.save();
      ctx.translate(tr.x, tr.y);
      ctx.rotate(tr.a);
      ctx.fillStyle = `rgba(60, 60, 60, ${alpha.toFixed(3)})`;
      ctx.fillRect(-3, -11, 5, 3);
      ctx.fillRect(-3, 8, 5, 3);
      ctx.restore();
    }
  }

  drawPickups(ctx, pickups, now) {
    if (!pickups) return;
    const pulse = Math.sin(now * 0.0055) * 2.2;

    for (const pk of pickups) {
      const [, x, y, type] = pk;
      const meta = POWERUP_META[type] || POWERUP_META.laser;

      ctx.save();
      ctx.translate(x, y + pulse);

      // Soft shadow
      ctx.fillStyle = 'rgba(0,0,0,0.14)';
      ctx.beginPath();
      ctx.roundRect(-14, -12, 28, 28, 6);
      ctx.fill();

      // Crate body
      ctx.fillStyle = meta.bg;
      ctx.strokeStyle = meta.border;
      ctx.lineWidth = 2.4;
      ctx.beginPath();
      ctx.roundRect(-14, -14, 28, 28, 6);
      ctx.fill();
      ctx.stroke();

      // Crisp vector icon inside crate
      ctx.strokeStyle = meta.color;
      ctx.fillStyle = meta.color;
      ctx.lineWidth = 2.2;
      ctx.lineCap = 'round';

      if (type === 'laser') {
        ctx.beginPath();
        ctx.moveTo(-8, 6);
        ctx.lineTo(0, -6);
        ctx.lineTo(8, 2);
        ctx.stroke();
        ctx.beginPath();
        ctx.arc(8, 2, 2.5, 0, Math.PI * 2);
        ctx.fill();
      } else if (type === 'missile') {
        ctx.beginPath();
        ctx.moveTo(-7, 7);
        ctx.lineTo(6, -6);
        ctx.stroke();
        ctx.beginPath();
        ctx.moveTo(8, -8);
        ctx.lineTo(1, -6);
        ctx.lineTo(6, -1);
        ctx.closePath();
        ctx.fill();
      } else if (type === 'frag') {
        ctx.beginPath();
        ctx.arc(0, 2, 6.5, 0, Math.PI * 2);
        ctx.fill();
        ctx.beginPath();
        ctx.moveTo(2, -5);
        ctx.lineTo(6, -9);
        ctx.stroke();
      } else if (type === 'gatling') {
        ctx.fillRect(-7, -6, 14, 3);
        ctx.fillRect(-7, -1.5, 14, 3);
        ctx.fillRect(-7, 3, 14, 3);
      } else if (type === 'shield') {
        ctx.beginPath();
        ctx.moveTo(0, -8);
        ctx.lineTo(7, -5);
        ctx.lineTo(6, 3);
        ctx.lineTo(0, 9);
        ctx.lineTo(-6, 3);
        ctx.lineTo(-7, -5);
        ctx.closePath();
        ctx.stroke();
      } else if (type === 'mine') {
        ctx.beginPath();
        ctx.arc(0, 0, 5.5, 0, Math.PI * 2);
        ctx.fill();
        ctx.beginPath();
        ctx.arc(0, 0, 9, 0, Math.PI * 2);
        ctx.stroke();
      }

      ctx.restore();
    }
  }

  drawMines(ctx, mines, now) {
    if (!mines) return;
    const blink = Math.floor(now / 150) % 2 === 0;

    for (const m of mines) {
      const [, x, y, armed, isOwner] = m;
      ctx.save();
      ctx.translate(x, y);

      if (armed) {
        // Only owner ever receives armed stealth mines from the backend!
        ctx.globalAlpha = isOwner ? 0.42 : 0;
        ctx.strokeStyle = '#7c2bd9';
        ctx.setLineDash([3, 3]);
        ctx.lineWidth = 1.8;
        ctx.beginPath();
        ctx.arc(0, 0, 14, 0, Math.PI * 2);
        ctx.stroke();
        ctx.setLineDash([]);
        ctx.fillStyle = '#5e17ab';
        ctx.beginPath();
        ctx.arc(0, 0, 6, 0, Math.PI * 2);
        ctx.fill();
      } else {
        // Arming phase (visible to everyone for 1.5s)
        ctx.fillStyle = '#333';
        ctx.beginPath();
        ctx.arc(0, 0, 8, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = blink ? '#ff2a2a' : '#800000';
        ctx.beginPath();
        ctx.arc(0, 0, 4, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.restore();
    }
  }

  drawLaserAimPaths(ctx, tanks, now) {
    if (!tanks) return;
    const pulse = 0.35 + Math.sin(now * 0.015) * 0.18;

    for (const t of tanks) {
      const alive = t[4];
      const aimPath = t[8];
      if (!alive || !aimPath || aimPath.length < 2) continue;

      ctx.save();
      ctx.strokeStyle = `rgba(235, 35, 35, ${pulse.toFixed(2)})`;
      ctx.lineWidth = 2;
      ctx.setLineDash([7, 7]);
      ctx.beginPath();
      ctx.moveTo(aimPath[0][0], aimPath[0][1]);
      for (let i = 1; i < aimPath.length; i++) {
        ctx.lineTo(aimPath[i][0], aimPath[i][1]);
      }
      ctx.stroke();
      ctx.restore();
    }
  }

  drawTanks(ctx, tanks, now) {
    if (!tanks) return;

    for (const t of tanks) {
      const [id, x, y, angle, alive, weapon, , hasShield] = t;
      if (!alive) continue;

      // Record faint tread mark when tank moves
      const prev = this.lastTankPos.get(id);
      if (!prev || Math.hypot(x - prev.x, y - prev.y) > 9) {
        this.treads.push({ x, y, a: angle, life: 2.6 });
        if (this.treads.length > 260) this.treads.shift();
        this.lastTankPos.set(id, { x, y });
      }

      const meta = this.participantsById.get(id);
      const pal = COLOR_PALETTE[meta?.color] || COLOR_PALETTE.green;

      ctx.save();
      ctx.translate(x, y);
      ctx.rotate(angle);

      // Ground shadow
      ctx.fillStyle = 'rgba(0, 0, 0, 0.18)';
      ctx.beginPath();
      ctx.roundRect(-16, -12, 34, 28, 3);
      ctx.fill();

      // Chassis body (authentic beveled Tank Trouble look matching screenshot!)
      const bodyGrad = ctx.createLinearGradient(-17, -14, 17, 14);
      bodyGrad.addColorStop(0, pal.turret);
      bodyGrad.addColorStop(0.5, pal.body);
      bodyGrad.addColorStop(1, pal.dark);

      ctx.fillStyle = bodyGrad;
      ctx.strokeStyle = pal.dark;
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.roundRect(-17, -14, 34, 28, 3);
      ctx.fill();
      ctx.stroke();

      // Subtle side track accents
      ctx.fillStyle = 'rgba(0,0,0,0.16)';
      ctx.fillRect(-16, -13.5, 32, 3.5);
      ctx.fillRect(-16, 10, 32, 3.5);

      // Barrel (changes style slightly by equipped special weapon!)
      if (weapon === 'gatling') {
        ctx.fillStyle = '#383838';
        ctx.strokeStyle = '#1d1d1d';
        ctx.lineWidth = 1.2;
        ctx.fillRect(6, -5.5, 19, 3);
        ctx.fillRect(6, -1.5, 20, 3);
        ctx.fillRect(6, 2.5, 19, 3);
      } else if (weapon === 'frag') {
        ctx.fillStyle = '#e67e00';
        ctx.strokeStyle = '#7c3c00';
        ctx.lineWidth = 1.6;
        ctx.fillRect(4, -4.8, 19, 9.6);
        ctx.strokeRect(4, -4.8, 19, 9.6);
      } else if (weapon === 'laser') {
        ctx.fillStyle = '#d92626';
        ctx.strokeStyle = '#6e0d0d';
        ctx.lineWidth = 1.6;
        ctx.fillRect(5, -3.5, 20, 7);
        ctx.strokeRect(5, -3.5, 20, 7);
        ctx.fillStyle = '#ff9c9c';
        ctx.beginPath();
        ctx.arc(24, 0, 2.5, 0, Math.PI * 2);
        ctx.fill();
      } else if (weapon === 'missile') {
        ctx.fillStyle = '#444';
        ctx.strokeStyle = '#1f1f1f';
        ctx.lineWidth = 1.6;
        ctx.fillRect(3, -4.5, 18, 9);
        ctx.strokeRect(3, -4.5, 18, 9);
        ctx.fillStyle = '#ff6d00';
        ctx.beginPath();
        ctx.moveTo(25, 0);
        ctx.lineTo(19, -4);
        ctx.lineTo(19, 4);
        ctx.closePath();
        ctx.fill();
      } else {
        // Classic Tank Trouble straight barrel
        ctx.fillStyle = pal.body;
        ctx.strokeStyle = pal.dark;
        ctx.lineWidth = 1.8;
        ctx.fillRect(4, -3.4, 19.5, 6.8);
        ctx.strokeRect(4, -3.4, 19.5, 6.8);
      }

      // Raised circular turret dome with radial lighting highlight (just like screenshot!)
      const turretGrad = ctx.createRadialGradient(-2, -2, 1.5, 0, 0, 10);
      turretGrad.addColorStop(0, pal.light);
      turretGrad.addColorStop(0.65, pal.body);
      turretGrad.addColorStop(1, pal.dark);

      ctx.fillStyle = turretGrad;
      ctx.strokeStyle = pal.dark;
      ctx.lineWidth = 1.8;
      ctx.beginPath();
      ctx.arc(-1, 0, 9.5, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();

      // Active Shield energy ring
      if (hasShield) {
        const pulse = 0.65 + Math.sin(now * 0.012) * 0.2;
        ctx.strokeStyle = `rgba(0, 225, 255, ${pulse.toFixed(2)})`;
        ctx.fillStyle = 'rgba(0, 225, 255, 0.14)';
        ctx.lineWidth = 2.6;
        ctx.beginPath();
        ctx.arc(0, 0, 22, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
      }

      ctx.restore();
    }
  }

  drawTankLabels(ctx, tanks) {
    ctx.save();
    ctx.font = '600 13px "Segoe UI", Arial, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'bottom';

    for (const t of tanks) {
      const [id, x, y, , alive, weapon, ammo] = t;
      if (!alive) continue;
      const meta = this.participantsById.get(id);
      const label = meta ? (meta.isBot ? `🤖 ${meta.name}` : meta.name) : 'Tank';

      // Soft halo for readability even over walls (just like screenshot's Player 1 text)
      ctx.lineWidth = 3;
      ctx.strokeStyle = 'rgba(232, 232, 232, 0.88)';
      ctx.strokeText(label, x, y - 22);
      ctx.fillStyle = id === this.myPlayerId ? '#1a1a1a' : '#444444';
      ctx.fillText(label, x, y - 22);

      if (weapon) {
        const wMeta = POWERUP_META[weapon];
        const wText = weapon === 'gatling' ? `${wMeta.label} (${ammo})` : wMeta.label;
        ctx.font = '800 9.5px "Segoe UI", Arial, sans-serif';
        ctx.fillStyle = wMeta ? wMeta.color : '#222';
        ctx.strokeText(wText, x, y + 32);
        ctx.fillText(wText, x, y + 32);
        ctx.font = '600 13px "Segoe UI", Arial, sans-serif';
      }
    }
    ctx.restore();
  }

  drawBullets(ctx, bullets, now) {
    if (!bullets) return;
    for (const b of bullets) {
      const [, x, y, vx, vy, type] = b;
      ctx.save();
      ctx.translate(x, y);

      if (type === 'missile') {
        const angle = Math.atan2(vy, vx);
        ctx.rotate(angle);
        // Flame trail
        const fl = 6 + (Math.sin(now * 0.06) + 1) * 3;
        ctx.fillStyle = '#ff9100';
        ctx.beginPath();
        ctx.moveTo(-7, -3);
        ctx.lineTo(-7 - fl, 0);
        ctx.lineTo(-7, 3);
        ctx.closePath();
        ctx.fill();

        // Rocket body
        ctx.fillStyle = '#333';
        ctx.beginPath();
        ctx.roundRect(-7, -3.5, 12, 7, 2);
        ctx.fill();
        ctx.fillStyle = '#ff3d00';
        ctx.beginPath();
        ctx.moveTo(9, 0);
        ctx.lineTo(4, -3.5);
        ctx.lineTo(4, 3.5);
        ctx.closePath();
        ctx.fill();
      } else if (type === 'frag') {
        const blink = Math.floor(now / 110) % 2 === 0;
        ctx.fillStyle = blink ? '#ff6d00' : '#262626';
        ctx.strokeStyle = '#111';
        ctx.lineWidth = 1.6;
        ctx.beginPath();
        ctx.arc(0, 0, 6.8, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
        ctx.fillStyle = '#ffe082';
        ctx.beginPath();
        ctx.arc(-2, -2, 2.2, 0, Math.PI * 2);
        ctx.fill();
      } else if (type === 'shrapnel') {
        ctx.fillStyle = '#ff5722';
        ctx.beginPath();
        ctx.arc(0, 0, 3.1, 0, Math.PI * 2);
        ctx.fill();
      } else if (type === 'gatling') {
        ctx.fillStyle = '#263238';
        ctx.beginPath();
        ctx.arc(0, 0, 3.2, 0, Math.PI * 2);
        ctx.fill();
      } else {
        // Classic Tank Trouble cannonball
        ctx.fillStyle = '#222222';
        ctx.beginPath();
        ctx.arc(0, 0, 4.3, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = 'rgba(255,255,255,0.45)';
        ctx.beginPath();
        ctx.arc(-1.3, -1.3, 1.3, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.restore();
    }
  }

  drawLasers(ctx) {
    for (const l of this.lasers) {
      if (!l.pts || l.pts.length < 2) continue;
      const alpha = Math.max(0, 1 - l.age / l.duration);
      ctx.save();
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';

      // Outer crimson glow
      ctx.strokeStyle = `rgba(255, 40, 40, ${(alpha * 0.65).toFixed(2)})`;
      ctx.lineWidth = 10 * alpha + 3;
      ctx.beginPath();
      ctx.moveTo(l.pts[0][0], l.pts[0][1]);
      for (let i = 1; i < l.pts.length; i++) ctx.lineTo(l.pts[i][0], l.pts[i][1]);
      ctx.stroke();

      // Inner white-hot core
      ctx.strokeStyle = `rgba(255, 245, 245, ${alpha.toFixed(2)})`;
      ctx.lineWidth = 3.5 * alpha + 1;
      ctx.stroke();
      ctx.restore();
    }
  }

  drawParticles(ctx) {
    for (const p of this.particles) {
      const alpha = Math.max(0, p.life / p.maxLife);
      ctx.save();
      ctx.globalAlpha = alpha;
      ctx.translate(p.x, p.y);
      ctx.fillStyle = p.color;
      if (p.isDebris) {
        ctx.rotate(p.rot);
        ctx.fillRect(-p.size * 0.6, -p.size * 0.4, p.size * 1.2, p.size * 0.8);
      } else {
        ctx.beginPath();
        ctx.arc(0, 0, p.size * alpha + 0.8, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.restore();
    }
  }
}
