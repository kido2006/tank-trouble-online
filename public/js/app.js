import { SoundFX } from './audio.js';
import { InputController } from './input.js';
import { GameRenderer } from './renderer.js';

const COLOR_OPTIONS = [
  { id: 'green', name: 'Xanh lá', hex: '#19c424' },
  { id: 'red', name: 'Đỏ', hex: '#e02f2f' },
  { id: 'blue', name: 'Xanh dương', hex: '#2678e8' },
  { id: 'orange', name: 'Cam', hex: '#f08716' },
  { id: 'purple', name: 'Tím', hex: '#9a3ae8' },
  { id: 'cyan', name: 'Ngọc', hex: '#14b8b8' },
];

const COLOR_HEX_MAP = Object.fromEntries([
  ...COLOR_OPTIONS.map((c) => [c.id, c.hex]),
  ['laika', '#525252'],
]);

const WEAPON_NAMES = {
  laser: '⚡ Tia Laser',
  missile: '🚀 Tên lửa tầm nhiệt',
  frag: '💣 Bom chùm (Bấm bắn lần 2 để nổ!)',
  gatling: '🔥 Súng máy',
  mine: '☢️ Mìn tàng hình',
};

const CAUSE_LABELS = {
  normal: 'đạn nảy tường',
  laser: 'tia Laser',
  missile: 'tên lửa tầm nhiệt',
  frag: 'bom chùm',
  shrapnel: 'mảnh bom',
  gatling: 'súng máy',
  mine: 'mìn tàng hình',
};

const $ = (id) => document.getElementById(id);

class TankTroubleApp {
  constructor() {
    this.ws = null;
    this.wsReady = false;
    this.pendingAction = null;

    this.myPlayerId = null;
    this.sessionToken = null;
    this.roomCode = null;
    this.roomState = null;
    this.lastSnap = null;
    this.selectedColor = localStorage.getItem('tt_color') || 'green';
    this.unreadChat = 0;
    this.arenaChatOpen = false;
    this.lastPingRtt = 0;
    this.pingTimer = null;

    this.sound = new SoundFX();
    this.renderer = new GameRenderer($('game-canvas'), this.sound);
    this.input = new InputController((pkt) => this.send(pkt));
    this.input.bindTouchContainer($('touch-controls'));

    this.initUI();
    this.connectWebSocket();
    this.refreshPublicRooms();
    this.autoDetectTouch();
  }

  initUI() {
    // Load saved player name
    const savedName = localStorage.getItem('tt_name') || '';
    $('input-name').value = savedName;
    $('input-name').addEventListener('input', () => {
      localStorage.setItem('tt_name', $('input-name').value.trim());
    });

    // Check URL invite code (?room=XXXX)
    const params = new URLSearchParams(window.location.search);
    const inviteCode = params.get('room');
    if (inviteCode) {
      const clean = inviteCode.toUpperCase().slice(0, 6);
      $('input-room-code').value = clean;
      setTimeout(() => {
        this.toast(`Link mời phòng ${clean} đã sẵn sàng — chọn tên rồi bấm Vào Phòng!`);
      }, 250);
    }

    // Build color pickers
    this.buildColorPicker($('home-color-picker'), (colorId) => {
      this.selectedColor = colorId;
      localStorage.setItem('tt_color', colorId);
      this.syncColorPickers();
    });
    this.buildColorPicker($('lobby-color-picker'), (colorId) => {
      this.selectedColor = colorId;
      localStorage.setItem('tt_color', colorId);
      this.syncColorPickers();
      this.send({ type: 'update_profile', color: colorId });
    });
    this.syncColorPickers();

    // Home buttons
    $('btn-create-room').addEventListener('click', () => {
      this.sound.ensureContext();
      this.sendOrQueue({
        type: 'create_room',
        name: this.getPlayerName(),
        color: this.selectedColor,
      });
    });

    $('btn-join-room').addEventListener('click', () => {
      this.sound.ensureContext();
      const code = $('input-room-code').value.trim().toUpperCase();
      if (!code) return this.toast('Vui lòng nhập mã phòng!', true);
      this.sendOrQueue({
        type: 'join_room',
        code,
        name: this.getPlayerName(),
        color: this.selectedColor,
      });
    });

    $('input-room-code').addEventListener('keydown', (e) => {
      if (e.key === 'Enter') $('btn-join-room').click();
    });

    $('btn-solo-laika').addEventListener('click', () => {
      this.sound.ensureContext();
      this.sendOrQueue({
        type: 'create_room',
        name: this.getPlayerName(),
        color: this.selectedColor,
        soloBot: true,
      });
    });

    $('btn-refresh-rooms').addEventListener('click', () => this.refreshPublicRooms());

    // Topbar buttons
    $('btn-leave-room').addEventListener('click', () => {
      this.send({ type: 'leave_room' });
      this.clearSessionStorage();
      this.enterHomeView();
    });

    $('btn-copy-invite').addEventListener('click', () => this.copyInviteLink());

    $('btn-toggle-mute').textContent = this.sound.muted ? '🔇' : '🔊';
    $('btn-toggle-mute').addEventListener('click', () => {
      const muted = this.sound.toggleMute();
      $('btn-toggle-mute').textContent = muted ? '🔇' : '🔊';
      this.toast(muted ? 'Đã tắt âm thanh' : 'Đã bật âm thanh');
    });

    $('btn-toggle-touch').addEventListener('click', () => {
      $('touch-controls').classList.toggle('hidden');
    });

    $('btn-toggle-chat').addEventListener('click', () => {
      this.arenaChatOpen = !this.arenaChatOpen;
      $('arena-chat-drawer').classList.toggle('hidden', !this.arenaChatOpen);
      if (this.arenaChatOpen) {
        this.unreadChat = 0;
        this.updateChatBadge();
        $('arena-chat-input').focus();
      }
    });

    $('btn-close-arena-chat').addEventListener('click', () => {
      this.arenaChatOpen = false;
      $('arena-chat-drawer').classList.add('hidden');
    });

    // Lobby buttons
    $('btn-add-bot').addEventListener('click', () => this.send({ type: 'add_bot' }));
    $('btn-start-match').addEventListener('click', () => {
      this.sound.ensureContext();
      this.send({ type: 'start_match' });
    });

    // Room settings listeners (Host only; backend still validates hostId!)
    const pushSettings = () => {
      this.send({
        type: 'update_settings',
        settings: {
          mazeSize: $('set-maze-size').value,
          winScore: Number($('set-win-score').value),
          speed: $('set-speed').value,
          botDifficulty: $('set-bot-diff').value,
          powerups: $('set-powerups').checked,
          isPublic: $('set-public').checked,
        },
      });
    };

    ['set-maze-size', 'set-win-score', 'set-speed', 'set-bot-diff', 'set-powerups', 'set-public'].forEach((id) => {
      $(id).addEventListener('change', pushSettings);
    });

    // Chat forms
    const bindChatForm = (formId, inputId) => {
      $(formId).addEventListener('submit', (e) => {
        e.preventDefault();
        const text = $(inputId).value.trim();
        if (!text) return;
        this.send({ type: 'chat', text });
        $(inputId).value = '';
      });
    };
    bindChatForm('lobby-chat-form', 'lobby-chat-input');
    bindChatForm('arena-chat-form', 'arena-chat-input');
  }

  autoDetectTouch() {
    const isTouch = 'ontouchstart' in window || navigator.maxTouchPoints > 0;
    if (isTouch) {
      $('touch-controls').classList.remove('hidden');
    }
  }

  buildColorPicker(container, onSelect) {
    container.innerHTML = '';
    for (const c of COLOR_OPTIONS) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'color-swatch';
      btn.dataset.color = c.id;
      btn.title = c.name;
      btn.style.background = c.hex;
      btn.addEventListener('click', () => onSelect(c.id));
      container.appendChild(btn);
    }
  }

  syncColorPickers() {
    document.querySelectorAll('.color-swatch').forEach((el) => {
      el.classList.toggle('selected', el.dataset.color === this.selectedColor);
    });
  }

  getPlayerName() {
    const raw = $('input-name').value.trim();
    return raw || 'Player 1';
  }

  connectWebSocket() {
    const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const wsUrl = `${proto}//${window.location.host}`;
    this.ws = new WebSocket(wsUrl);

    this.ws.addEventListener('open', () => {
      this.wsReady = true;
      this.startPingLoop();

      // Auto-reconnect if page was refreshed within grace window
      const saved = this.loadSessionStorage();
      if (saved && !this.pendingAction) {
        this.send({ type: 'reconnect', code: saved.code, token: saved.token });
      } else if (this.pendingAction) {
        this.send(this.pendingAction);
        this.pendingAction = null;
      }
    });

    this.ws.addEventListener('message', (ev) => {
      let msg;
      try {
        msg = JSON.parse(ev.data);
      } catch {
        return;
      }
      this.handleServerMessage(msg);
    });

    this.ws.addEventListener('close', () => {
      this.wsReady = false;
      this.stopPingLoop();
      this.input.setEnabled(false);
      // Try to reconnect socket automatically after 1.5s
      setTimeout(() => this.connectWebSocket(), 1500);
    });
  }

  send(obj) {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify(obj));
    }
  }

  sendOrQueue(obj) {
    if (this.wsReady) this.send(obj);
    else {
      this.pendingAction = obj;
      this.toast('Đang kết nối tới server...');
    }
  }

  startPingLoop() {
    this.stopPingLoop();
    const doPing = () => {
      this.send({ type: 'ping', t: Date.now(), rtt: this.lastPingRtt });
    };
    doPing();
    this.pingTimer = setInterval(doPing, 2000);
  }

  stopPingLoop() {
    if (this.pingTimer) {
      clearInterval(this.pingTimer);
      this.pingTimer = null;
    }
  }

  saveSessionStorage(code, token) {
    try {
      sessionStorage.setItem('tt_session', JSON.stringify({ code, token }));
    } catch {
      // ignore
    }
  }

  loadSessionStorage() {
    try {
      const raw = sessionStorage.getItem('tt_session');
      return raw ? JSON.parse(raw) : null;
    } catch {
      return null;
    }
  }

  clearSessionStorage() {
    try {
      sessionStorage.removeItem('tt_session');
    } catch {
      // ignore
    }
  }

  handleServerMessage(msg) {
    switch (msg.type) {
      case 'pong': {
        this.lastPingRtt = Math.max(1, Date.now() - Number(msg.t || Date.now()));
        $('hud-ping').textContent = `${this.lastPingRtt} ms`;
        break;
      }

      case 'error':
        this.toast(msg.message || 'Có lỗi xảy ra', true);
        break;

      case 'reconnect_failed':
        this.clearSessionStorage();
        break;

      case 'kicked':
        this.toast(msg.reason || 'Bạn đã bị mời khỏi phòng.', true);
        this.clearSessionStorage();
        this.enterHomeView();
        break;

      case 'welcome': {
        this.myPlayerId = msg.playerId;
        this.sessionToken = msg.token;
        this.roomCode = msg.roomCode;
        this.saveSessionStorage(msg.roomCode, msg.token);
        this.renderer.setMyPlayerId(msg.playerId);

        // Update browser URL cleanly with ?room=CODE for easy sharing
        const nextUrl = `${window.location.pathname}?room=${encodeURIComponent(msg.roomCode)}`;
        window.history.replaceState({}, '', nextUrl);

        this.enterRoomView();
        this.renderChatHistory(msg.chat || []);
        if (msg.reconnected) {
          this.toast('Đã kết nối lại vào phòng!');
        }
        break;
      }

      case 'room_state':
        this.roomState = msg;
        this.renderer.setParticipants(msg.participants);
        this.renderRoomUI();
        break;

      case 'round_start':
        this.renderer.setMaze(msg.maze);
        $('kill-feed').innerHTML = '';
        this.updateOverlayForPhase('countdown', 2.2);
        break;

      case 'round_end':
        if (msg.result && !msg.result.isDraw) {
          this.sound.roundWin();
        }
        this.renderRoundEndOverlay(msg.result);
        break;

      case 'state':
        this.lastSnap = msg;
        this.renderer.pushSnapshot(msg, (ev) => this.handleKillFeedEvent(ev));
        this.updateLiveHud(msg);
        break;

      case 'chat':
        this.appendChatMessage(msg.message);
        break;

      default:
        break;
    }
  }

  enterHomeView() {
    this.roomCode = null;
    this.roomState = null;
    this.lastSnap = null;
    this.input.setEnabled(false);
    this.input.stopHeartbeat();
    this.renderer.stop();
    $('view-room').classList.remove('active', 'in-arena');
    $('view-home').classList.add('active');
    window.history.replaceState({}, '', window.location.pathname);
    this.refreshPublicRooms();
  }

  enterRoomView() {
    $('view-home').classList.remove('active');
    $('view-room').classList.add('active');
    $('hud-room-code').textContent = this.roomCode || '----';
    this.renderer.start();
    this.input.startHeartbeat();
  }

  renderRoomUI() {
    const rs = this.roomState;
    if (!rs) return;
    const isHost = rs.hostId === this.myPlayerId;
    const inLobby = rs.phase === 'lobby';

    $('hud-room-code').textContent = rs.code;
    $('view-room').classList.toggle('in-arena', !inLobby);
    $('panel-lobby').classList.toggle('hidden', !inLobby);
    $('panel-arena').classList.toggle('hidden', inLobby);
    $('btn-toggle-chat').classList.toggle('hidden', inLobby);

    if (inLobby) {
      $('hud-round-info').textContent = 'Phòng chờ';
      $('hud-weapon-chip').classList.add('hidden');
      this.input.setEnabled(false);
      this.renderLobby(rs, isHost);
    } else {
      const targetStr = rs.settings.winScore > 0 ? ` • Mục tiêu ${rs.settings.winScore}` : '';
      $('hud-round-info').textContent = `Vòng ${rs.round}${targetStr}`;
      this.renderer.resizeCanvas();
      requestAnimationFrame(() => this.renderer.resizeCanvas());
      this.renderScoreboard(rs);

      if (rs.phase === 'match_end') {
        this.input.setEnabled(false);
        this.renderMatchEndOverlay(rs, isHost);
      }
    }
  }

  renderLobby(rs, isHost) {
    $('lobby-player-count').textContent = String(rs.participants.length);

    // Show/hide host-only elements
    document.querySelectorAll('.host-only').forEach((el) => el.classList.toggle('hidden', !isHost));
    document.querySelectorAll('.guest-only').forEach((el) => el.classList.toggle('hidden', isHost));
    document.querySelectorAll('.host-control').forEach((el) => {
      el.disabled = !isHost;
    });
    $('settings-role-hint').textContent = isHost ? 'Bạn là chủ phòng' : 'Chỉ chủ phòng được sửa';

    // Sync settings UI from server state
    $('set-maze-size').value = rs.settings.mazeSize;
    $('set-win-score').value = String(rs.settings.winScore);
    $('set-speed').value = rs.settings.speed;
    $('set-bot-diff').value = rs.settings.botDifficulty;
    $('set-powerups').checked = Boolean(rs.settings.powerups);
    $('set-public').checked = Boolean(rs.settings.isPublic);

    // Sync my color swatch
    const me = rs.participants.find((p) => p.id === this.myPlayerId);
    if (me) {
      this.selectedColor = me.color;
      this.syncColorPickers();
    }

    // Players list
    const listEl = $('lobby-players-list');
    listEl.innerHTML = '';
    for (const p of rs.participants) {
      const row = document.createElement('div');
      row.className = `player-row${p.id === this.myPlayerId ? ' me' : ''}`;

      const left = document.createElement('div');
      left.className = 'player-left';

      const dot = document.createElement('span');
      dot.className = 'tank-dot';
      dot.style.background = COLOR_HEX_MAP[p.color] || '#525252';

      const nameEl = document.createElement('span');
      nameEl.className = 'player-name';
      nameEl.textContent = p.name + (p.id === this.myPlayerId ? ' (Bạn)' : '');

      left.append(dot, nameEl);

      if (p.isHost) {
        const tag = document.createElement('span');
        tag.className = 'tag host';
        tag.textContent = '👑 Chủ phòng';
        left.appendChild(tag);
      }
      if (p.isBot) {
        const tag = document.createElement('span');
        tag.className = 'tag bot';
        tag.textContent = '🤖 Bot AI';
        left.appendChild(tag);
      }
      if (!p.connected) {
        const tag = document.createElement('span');
        tag.className = 'tag offline';
        tag.textContent = 'Mất kết nối...';
        left.appendChild(tag);
      }

      const right = document.createElement('div');
      right.style.display = 'flex';
      right.style.alignItems = 'center';
      right.style.gap = '6px';

      if (!p.isBot && p.ping > 0) {
        const pingTag = document.createElement('span');
        pingTag.className = 'tag';
        pingTag.textContent = `${p.ping}ms`;
        right.appendChild(pingTag);
      }

      if (isHost && p.isBot) {
        const rmBtn = document.createElement('button');
        rmBtn.className = 'btn btn-ghost btn-sm';
        rmBtn.textContent = '✕ Gỡ';
        rmBtn.addEventListener('click', () => this.send({ type: 'remove_bot', botId: p.id }));
        right.appendChild(rmBtn);
      } else if (isHost && !p.isBot && p.id !== this.myPlayerId) {
        const kickBtn = document.createElement('button');
        kickBtn.className = 'btn btn-ghost btn-sm';
        kickBtn.textContent = 'Đuổi';
        kickBtn.addEventListener('click', () => this.send({ type: 'kick_player', targetId: p.id }));
        right.appendChild(kickBtn);
      }

      row.append(left, right);
      listEl.appendChild(row);
    }

    $('btn-start-match').disabled = rs.participants.length < 2;
  }

  updateLiveHud(snap) {
    const phase = snap.ph;
    const myTank = snap.k.find((t) => t[0] === this.myPlayerId);
    const canDrive = (phase === 'playing' || phase === 'grace') && Boolean(myTank && myTank[4]);
    this.input.setEnabled(canDrive);

    // Spectator notice if I joined mid-round and don't have a tank in this round
    const isSpectating = !myTank && (phase === 'playing' || phase === 'countdown' || phase === 'grace');
    $('spectator-banner').classList.toggle('hidden', !isSpectating);

    // Weapon chip
    const wChip = $('hud-weapon-chip');
    if (myTank && myTank[4] && myTank[5]) {
      const wName = WEAPON_NAMES[myTank[5]] || myTank[5];
      wChip.textContent = myTank[5] === 'gatling' ? `${wName} (${myTank[6]})` : wName;
      wChip.classList.remove('hidden');
    } else if (myTank && myTank[4] && myTank[7]) {
      wChip.textContent = '🛡️ Đang bật Khiên';
      wChip.classList.remove('hidden');
    } else {
      wChip.classList.add('hidden');
    }

    // Update alive/dead status on scoreboard cards
    const aliveMap = new Map(snap.k.map((t) => [t[0], Boolean(t[4])]));
    document.querySelectorAll('.score-card[data-pid]').forEach((card) => {
      const pid = card.dataset.pid;
      const alive = aliveMap.has(pid) ? aliveMap.get(pid) : false;
      card.classList.toggle('dead', !alive && phase !== 'round_end' && phase !== 'match_end');
    });

    if (phase === 'countdown') {
      this.updateOverlayForPhase('countdown', snap.pt);
    } else if (phase === 'playing' || phase === 'grace') {
      $('arena-overlay').classList.add('hidden');
      $('arena-overlay').classList.remove('interactive');
    }
  }

  updateOverlayForPhase(phase, timerSec) {
    const overlay = $('arena-overlay');
    const card = $('overlay-card');
    if (phase === 'countdown') {
      const num = Math.max(1, Math.ceil(timerSec));
      overlay.classList.remove('hidden', 'interactive');
      card.innerHTML = `
        <div class="overlay-countdown">${num}</div>
        <p class="overlay-sub">Vòng ${this.roomState?.round || 1} — Chuẩn bị chiến đấu!</p>
      `;
    }
  }

  renderRoundEndOverlay(result) {
    if (!result) return;
    const overlay = $('arena-overlay');
    const card = $('overlay-card');
    overlay.classList.remove('hidden', 'interactive');

    if (result.isDraw) {
      card.innerHTML = `
        <h2 class="overlay-title">💥 HÒA NHAU!</h2>
        <p class="overlay-sub">Không ai sống sót sau vòng ${result.roundNumber} — không cộng điểm!</p>
      `;
    } else {
      card.innerHTML = `
        <h2 class="overlay-title">🏆 ${this.escapeHtml(result.winnerName)} THẮNG VÒNG!</h2>
        <p class="overlay-sub">+1 điểm • Vòng tiếp theo sắp bắt đầu...</p>
      `;
    }
  }

  renderMatchEndOverlay(rs, isHost) {
    const overlay = $('arena-overlay');
    const card = $('overlay-card');
    overlay.classList.remove('hidden');
    overlay.classList.add('interactive');

    const sorted = [...rs.participants].sort((a, b) => b.score - a.score);
    const champ = sorted[0];

    const podiumHtml = sorted
      .map(
        (p, idx) => `
      <div class="podium-row">
        <span>${idx === 0 ? '🥇' : idx === 1 ? '🥈' : idx === 2 ? '🥉' : `#${idx + 1}`} ${this.escapeHtml(p.name)}</span>
        <span>${p.score} điểm</span>
      </div>`
      )
      .join('');

    const actionsHtml = isHost
      ? `
        <div class="overlay-actions">
          <button id="btn-rematch" class="btn btn-primary">🔄 Chơi Lại Ngay</button>
          <button id="btn-back-lobby" class="btn btn-ghost">🏠 Về Phòng Chờ</button>
        </div>`
      : `<p class="overlay-sub" style="margin-top:12px;">Đang chờ chủ phòng bắt đầu ván mới...</p>`;

    card.innerHTML = `
      <h2 class="overlay-title">👑 ${this.escapeHtml(champ?.name || 'Chiến thắng')} VÔ ĐỊCH!</h2>
      <p class="overlay-sub">Kết quả chung cuộc sau ${rs.round} vòng đấu</p>
      <div class="podium-list">${podiumHtml}</div>
      ${actionsHtml}
    `;

    if (isHost) {
      $('btn-rematch')?.addEventListener('click', () => this.send({ type: 'start_match' }));
      $('btn-back-lobby')?.addEventListener('click', () => this.send({ type: 'return_lobby' }));
    }
  }

  renderScoreboard(rs) {
    const bar = $('scoreboard');
    bar.innerHTML = '';
    const maxScore = Math.max(0, ...rs.participants.map((p) => p.score));

    for (const p of rs.participants) {
      const card = document.createElement('div');
      card.className = `score-card${p.id === this.myPlayerId ? ' me' : ''}`;
      card.dataset.pid = p.id;

      const dot = document.createElement('span');
      dot.className = 'tank-dot';
      dot.style.background = COLOR_HEX_MAP[p.color] || '#525252';

      const info = document.createElement('div');
      info.className = 'score-info';

      const name = document.createElement('span');
      name.className = 'score-name';
      const crown = maxScore > 0 && p.score === maxScore ? '👑 ' : '';
      name.textContent = `${crown}${p.name}`;

      const sub = document.createElement('span');
      sub.className = 'score-sub';
      sub.textContent = p.isBot ? 'Bot AI' : p.id === this.myPlayerId ? 'Bạn' : p.ping ? `${p.ping}ms` : 'Online';

      info.append(name, sub);

      const val = document.createElement('span');
      val.className = 'score-value';
      val.textContent = String(p.score);

      card.append(dot, info, val);
      bar.appendChild(card);
    }
  }

  handleKillFeedEvent(ev) {
    if (ev.t !== 'explode' || !ev.victimName) return;
    const feed = $('kill-feed');
    const item = document.createElement('div');
    item.className = 'kill-item';
    const causeText = CAUSE_LABELS[ev.cause] || 'đạn';

    if (ev.selfKill) {
      item.textContent = `😅 ${ev.victimName} tự hủy bằng ${causeText}!`;
    } else if (ev.killerName) {
      item.textContent = `💥 ${ev.killerName} hạ ${ev.victimName} (${causeText})`;
    } else {
      item.textContent = `💥 ${ev.victimName} bị tiêu diệt!`;
    }
    feed.appendChild(item);
    setTimeout(() => item.remove(), 4500);
  }

  renderChatHistory(messages) {
    $('lobby-chat-log').innerHTML = '';
    $('arena-chat-log').innerHTML = '';
    for (const m of messages) {
      this.appendChatMessage(m, true);
    }
  }

  appendChatMessage(m, silent = false) {
    const buildNode = () => {
      const div = document.createElement('div');
      div.className = `chat-msg${m.system ? ' system' : ''}`;
      if (m.system) {
        div.textContent = `• ${m.text}`;
      } else {
        const strong = document.createElement('strong');
        strong.style.color = COLOR_HEX_MAP[m.color] || '#333';
        strong.textContent = `${m.senderName}: `;
        div.append(strong, document.createTextNode(m.text));
      }
      return div;
    };

    ['lobby-chat-log', 'arena-chat-log'].forEach((id) => {
      const box = $(id);
      box.appendChild(buildNode());
      box.scrollTop = box.scrollHeight;
    });

    if (!silent && !m.system && this.roomState?.phase !== 'lobby' && !this.arenaChatOpen) {
      this.unreadChat++;
      this.updateChatBadge();
    }
  }

  updateChatBadge() {
    const badge = $('chat-badge');
    badge.textContent = String(this.unreadChat);
    badge.classList.toggle('hidden', this.unreadChat <= 0);
  }

  async copyInviteLink() {
    const url = `${window.location.origin}${window.location.pathname}?room=${encodeURIComponent(this.roomCode || '')}`;
    try {
      await navigator.clipboard.writeText(url);
      this.toast(`Đã copy link mời phòng ${this.roomCode}!`);
    } catch {
      window.prompt('Copy link mời gửi cho bạn bè:', url);
    }
  }

  async refreshPublicRooms() {
    const container = $('public-rooms-list');
    try {
      const res = await fetch('/api/rooms');
      const data = await res.json();
      const rooms = data.rooms || [];
      if (rooms.length === 0) {
        container.innerHTML = '<div class="empty-note">Chưa có phòng công khai nào. Hãy tạo phòng và mời bạn bè!</div>';
        return;
      }
      container.innerHTML = '';
      for (const r of rooms) {
        const row = document.createElement('div');
        row.className = 'public-room-item';

        const info = document.createElement('div');
        info.innerHTML = `
          <div><strong>Phòng ${this.escapeHtml(r.code)}</strong> — Chủ: ${this.escapeHtml(r.hostName)}</div>
          <div class="public-room-meta">👥 ${r.playersCount}/${r.maxPlayers} người${r.botsCount ? ` • 🤖 ${r.botsCount} Bot` : ''} • ${r.phase === 'lobby' ? 'Đang chờ' : 'Đang đấu'}</div>
        `;

        const joinBtn = document.createElement('button');
        joinBtn.className = 'btn btn-primary btn-sm';
        joinBtn.textContent = 'Vào';
        joinBtn.addEventListener('click', () => {
          this.sound.ensureContext();
          this.sendOrQueue({
            type: 'join_room',
            code: r.code,
            name: this.getPlayerName(),
            color: this.selectedColor,
          });
        });

        row.append(info, joinBtn);
        container.appendChild(row);
      }
    } catch {
      container.innerHTML = '<div class="empty-note">Không tải được danh sách phòng.</div>';
    }
  }

  toast(text, isError = false) {
    const el = document.createElement('div');
    el.className = `toast${isError ? ' error' : ''}`;
    el.textContent = text;
    $('toast-container').appendChild(el);
    setTimeout(() => el.remove(), 3400);
  }

  escapeHtml(str) {
    return String(str || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }
}

window.addEventListener('DOMContentLoaded', () => {
  new TankTroubleApp();
});
