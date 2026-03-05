// ============================================================
// LOVE BOMB 💣❤️ — game.js
// Multiplayer physics-based bomb game using PeerJS (WebRTC)
// ============================================================

(() => {
  'use strict';

  // ===== CONSTANTS =====
  const BOMB_RADIUS = 28;
  const CATCH_RADIUS = BOMB_RADIUS * 2.2;
  const TIMER_START = 30.0;
  const TIMER_MISS_PENALTY = 0.10; // 10% reduction on miss
  const HEARTS_TOTAL = 3;
  const DAMPING = 0.995;
  const BOUNCE_DAMPING = 0.85;
  const MIN_SPEED = 15;
  const DRIFT_SPEED = 60;
  const SYNC_INTERVAL = 50; // ms (20 Hz)
  const TRAIL_LENGTH = 12;

  // ===== GAME STATES =====
  const State = {
    LOBBY: 'LOBBY',
    WAITING: 'WAITING',
    ROUND_START: 'ROUND_START',
    PLAYING: 'PLAYING',
    EXPLOSION: 'EXPLOSION',
    ROUND_RESULT: 'ROUND_RESULT',
    MATCH_RESULT: 'MATCH_RESULT',
  };

  // ===== GLOBAL GAME DATA =====
  const G = {
    state: State.LOBBY,
    isHost: false,
    selfHearts: HEARTS_TOTAL,
    opponentHearts: HEARTS_TOTAL,
    bombHolder: 'self', // 'self' or 'opponent'
    timer: TIMER_START,
    roundNum: 0,
    bomb: { x: 0, y: 0, vx: 0, vy: 0 },
    trail: [],
    particles: [],
    bounceFlashes: [],
    canvasW: 0,
    canvasH: 0,
    lastTime: 0,
    dragging: false,
    dragStart: { x: 0, y: 0, t: 0 },
    dragCurrent: { x: 0, y: 0 },
    soundEnabled: true,
    connected: false,
    peerReady: false,
  };

  // ===== DOM =====
  const $ = (sel) => document.querySelector(sel);
  const screens = {
    title: $('#screen-title'),
    lobby: $('#screen-lobby'),
    game: $('#screen-game'),
    result: $('#screen-result'),
  };
  const canvas = $('#game-canvas');
  const ctx = canvas.getContext('2d');
  const roomCodeEl = $('#room-code');
  const gameMsg = $('#game-message');
  const missIndicator = $('#miss-indicator');
  const disconnectOverlay = $('#overlay-disconnect');

  // ===== NETWORK MODULE =====
  const Network = (() => {
    let peer = null;
    let conn = null;
    let syncTimer = null;

    function generateCode() {
      const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
      let code = '';
      for (let i = 0; i < 5; i++) code += chars[Math.floor(Math.random() * chars.length)];
      return code;
    }

    function createRoom() {
      const code = generateCode();
      G.isHost = true;

      peer = new Peer('lovebomb-' + code, {
        debug: 0,
      });

      peer.on('open', () => {
        roomCodeEl.textContent = code;
        showScreen('lobby');
        G.state = State.WAITING;
      });

      peer.on('connection', (c) => {
        conn = c;
        setupConnection();
      });

      peer.on('error', (err) => {
        console.error('Peer error:', err);
        if (err.type === 'unavailable-id') {
          // Code taken, try again
          createRoom();
        }
      });
    }

    function joinRoom(code) {
      G.isHost = false;
      code = code.toUpperCase().trim();

      peer = new Peer(undefined, { debug: 0 });

      peer.on('open', () => {
        conn = peer.connect('lovebomb-' + code, { reliable: true });
        conn.on('open', () => {
          setupConnection();
        });
        conn.on('error', (err) => console.error('Connection error:', err));
      });

      peer.on('error', (err) => {
        console.error('Peer error:', err);
        gameMsg.textContent = 'Could not connect. Check the code.';
        showScreen('title');
      });
    }

    function setupConnection() {
      G.connected = true;
      G.peerReady = false;
      conn.on('data', onReceive);
      conn.on('close', onDisconnect);

      // Send READY to the other side
      // Small delay to ensure the data listener is attached on both ends
      setTimeout(() => {
        send('READY', {});
      }, 300);
    }

    function send(type, payload = {}) {
      if (conn && conn.open) {
        conn.send({ type, payload });
      }
    }

    function onReceive(data) {
      const { type, payload } = data;
      switch (type) {
        case 'READY':
          receiveReady();
          break;
        case 'ROUND_START':
          receiveRoundStart(payload);
          break;
        case 'THROW_BOMB':
          receiveThrow(payload);
          break;
        case 'CATCH_BOMB':
          receiveCatch(payload);
          break;
        case 'MISS_TAP':
          receiveMissTap(payload);
          break;
        case 'EXPLODE':
          receiveExplode(payload);
          break;
        case 'SYNC_STATE':
          receiveSyncState(payload);
          break;
        case 'REMATCH':
          receiveRematch();
          break;
      }
    }

    function onDisconnect() {
      G.connected = false;
      stopSync();
      disconnectOverlay.classList.remove('hidden');
    }

    function startSync() {
      stopSync();
      if (G.isHost) {
        syncTimer = setInterval(() => {
          send('SYNC_STATE', {
            bx: G.bomb.x, by: G.bomb.y,
            bvx: G.bomb.vx, bvy: G.bomb.vy,
            timer: G.timer,
            holder: G.bombHolder,
          });
        }, SYNC_INTERVAL);
      }
    }

    function stopSync() {
      if (syncTimer) { clearInterval(syncTimer); syncTimer = null; }
    }

    function destroy() {
      stopSync();
      if (conn) conn.close();
      if (peer) peer.destroy();
      conn = null;
      peer = null;
      G.connected = false;
    }

    return { createRoom, joinRoom, send, startSync, stopSync, destroy, generateCode };
  })();

  // ===== SOUND MODULE =====
  const Sound = (() => {
    let audioCtx = null;

    function getCtx() {
      if (!audioCtx) audioCtx = new (window.AudioContext || window.webkitAudioContext)();
      if (audioCtx.state === 'suspended') audioCtx.resume();
      return audioCtx;
    }

    function play(name) {
      if (!G.soundEnabled) return;
      try {
        const ctx = getCtx();
        switch (name) {
          case 'tick': tick(ctx); break;
          case 'pass': pass(ctx); break;
          case 'catch': catchSound(ctx); break;
          case 'miss': missSound(ctx); break;
          case 'explosion': explosion(ctx); break;
          case 'bounce': bounce(ctx); break;
          case 'win': winSound(ctx); break;
          case 'lose': loseSound(ctx); break;
          case 'round': roundStart(ctx); break;
        }
      } catch (e) { /* ignore audio errors */ }
    }

    function tick(ctx) {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.connect(gain); gain.connect(ctx.destination);
      const ratio = G.timer / TIMER_START;
      osc.frequency.value = 400 + (1 - ratio) * 800;
      osc.type = 'sine';
      gain.gain.setValueAtTime(0.12, ctx.currentTime);
      gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.08);
      osc.start(); osc.stop(ctx.currentTime + 0.08);
    }

    function pass(ctx) {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.connect(gain); gain.connect(ctx.destination);
      osc.frequency.setValueAtTime(300, ctx.currentTime);
      osc.frequency.exponentialRampToValueAtTime(900, ctx.currentTime + 0.12);
      osc.type = 'sawtooth';
      gain.gain.setValueAtTime(0.15, ctx.currentTime);
      gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.15);
      osc.start(); osc.stop(ctx.currentTime + 0.15);
    }

    function catchSound(ctx) {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.connect(gain); gain.connect(ctx.destination);
      osc.frequency.setValueAtTime(600, ctx.currentTime);
      osc.frequency.exponentialRampToValueAtTime(800, ctx.currentTime + 0.08);
      osc.type = 'triangle';
      gain.gain.setValueAtTime(0.2, ctx.currentTime);
      gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.12);
      osc.start(); osc.stop(ctx.currentTime + 0.12);
    }

    function missSound(ctx) {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.connect(gain); gain.connect(ctx.destination);
      osc.frequency.setValueAtTime(200, ctx.currentTime);
      osc.frequency.exponentialRampToValueAtTime(100, ctx.currentTime + 0.2);
      osc.type = 'square';
      gain.gain.setValueAtTime(0.15, ctx.currentTime);
      gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.25);
      osc.start(); osc.stop(ctx.currentTime + 0.25);
    }

    function explosion(ctx) {
      // Noise burst
      const bufSize = ctx.sampleRate * 0.5;
      const buf = ctx.createBuffer(1, bufSize, ctx.sampleRate);
      const data = buf.getChannelData(0);
      for (let i = 0; i < bufSize; i++) data[i] = (Math.random() * 2 - 1);
      const noise = ctx.createBufferSource();
      noise.buffer = buf;
      const noiseGain = ctx.createGain();
      noise.connect(noiseGain); noiseGain.connect(ctx.destination);
      noiseGain.gain.setValueAtTime(0.35, ctx.currentTime);
      noiseGain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.5);
      noise.start(); noise.stop(ctx.currentTime + 0.5);

      // Low boom
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.connect(gain); gain.connect(ctx.destination);
      osc.frequency.setValueAtTime(80, ctx.currentTime);
      osc.frequency.exponentialRampToValueAtTime(20, ctx.currentTime + 0.4);
      osc.type = 'sine';
      gain.gain.setValueAtTime(0.4, ctx.currentTime);
      gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.5);
      osc.start(); osc.stop(ctx.currentTime + 0.5);
    }

    function bounce(ctx) {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.connect(gain); gain.connect(ctx.destination);
      osc.frequency.value = 250;
      osc.type = 'triangle';
      gain.gain.setValueAtTime(0.08, ctx.currentTime);
      gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.06);
      osc.start(); osc.stop(ctx.currentTime + 0.06);
    }

    function winSound(ctx) {
      [0, 0.12, 0.24].forEach((t, i) => {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.connect(gain); gain.connect(ctx.destination);
        osc.frequency.value = [523, 659, 784][i];
        osc.type = 'sine';
        gain.gain.setValueAtTime(0, ctx.currentTime + t);
        gain.gain.linearRampToValueAtTime(0.2, ctx.currentTime + t + 0.05);
        gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + t + 0.3);
        osc.start(ctx.currentTime + t);
        osc.stop(ctx.currentTime + t + 0.3);
      });
    }

    function loseSound(ctx) {
      [0, 0.15].forEach((t, i) => {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.connect(gain); gain.connect(ctx.destination);
        osc.frequency.value = [300, 200][i];
        osc.type = 'sine';
        gain.gain.setValueAtTime(0, ctx.currentTime + t);
        gain.gain.linearRampToValueAtTime(0.2, ctx.currentTime + t + 0.05);
        gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + t + 0.4);
        osc.start(ctx.currentTime + t);
        osc.stop(ctx.currentTime + t + 0.4);
      });
    }

    function roundStart(ctx) {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.connect(gain); gain.connect(ctx.destination);
      osc.frequency.value = 440;
      osc.type = 'sine';
      gain.gain.setValueAtTime(0.15, ctx.currentTime);
      gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.3);
      osc.start(); osc.stop(ctx.currentTime + 0.3);
    }

    return { play };
  })();

  // ===== PHYSICS MODULE =====
  const Physics = (() => {

    function update(dt) {
      const b = G.bomb;

      // Apply velocity
      b.x += b.vx * dt;
      b.y += b.vy * dt;

      // Damping
      b.vx *= Math.pow(DAMPING, dt * 60);
      b.vy *= Math.pow(DAMPING, dt * 60);

      // Wall bounces
      const r = BOMB_RADIUS;
      let bounced = false;

      if (b.x - r < 0) {
        b.x = r;
        b.vx = Math.abs(b.vx) * BOUNCE_DAMPING;
        bounced = true;
      } else if (b.x + r > G.canvasW) {
        b.x = G.canvasW - r;
        b.vx = -Math.abs(b.vx) * BOUNCE_DAMPING;
        bounced = true;
      }

      if (b.y - r < 0) {
        b.y = r;
        b.vy = Math.abs(b.vy) * BOUNCE_DAMPING;
        bounced = true;
      } else if (b.y + r > G.canvasH) {
        b.y = G.canvasH - r;
        b.vy = -Math.abs(b.vy) * BOUNCE_DAMPING;
        bounced = true;
      }

      if (bounced) {
        Sound.play('bounce');
        G.bounceFlashes.push({ x: b.x, y: b.y, life: 1.0 });
      }

      // If speed is very low and bomb is "in flight" (opponent's turn to catch), drift back to center
      const speed = Math.sqrt(b.vx * b.vx + b.vy * b.vy);
      if (speed < MIN_SPEED && G.bombHolder === 'opponent') {
        // Bomb was thrown but slowed down — drift toward center
        const cx = G.canvasW / 2;
        const cy = G.canvasH / 2;
        const dx = cx - b.x;
        const dy = cy - b.y;
        const dist = Math.sqrt(dx * dx + dy * dy);
        if (dist > 5) {
          b.vx = (dx / dist) * DRIFT_SPEED;
          b.vy = (dy / dist) * DRIFT_SPEED;
        }
      }

      // Trail
      G.trail.push({ x: b.x, y: b.y });
      if (G.trail.length > TRAIL_LENGTH) G.trail.shift();
    }

    function hitTest(px, py) {
      const dx = px - G.bomb.x;
      const dy = py - G.bomb.y;
      return Math.sqrt(dx * dx + dy * dy) <= CATCH_RADIUS;
    }

    return { update, hitTest };
  })();

  // ===== RENDERER MODULE =====
  const Renderer = (() => {
    let tickAccum = 0;

    function resize() {
      const wrapper = $('.canvas-wrapper');
      const maxW = Math.min(window.innerWidth - 16, 520);
      const maxH = window.innerHeight - 160;
      const size = Math.min(maxW, maxH);
      canvas.width = size;
      canvas.height = size;
      G.canvasW = size;
      G.canvasH = size;
    }

    function draw(dt) {
      ctx.clearRect(0, 0, G.canvasW, G.canvasH);

      // Background grid
      drawGrid();

      if (G.state === State.PLAYING || G.state === State.ROUND_START) {
        drawTrail();
        drawBounceFlashes(dt);
        drawBomb(dt);
        drawTimerRing();
        if (G.bombHolder === 'opponent') {
          drawCatchZone();
        }

        // Tick sound
        tickAccum += dt;
        const tickInterval = 0.15 + (G.timer / TIMER_START) * 0.5;
        if (tickAccum >= tickInterval && G.state === State.PLAYING) {
          Sound.play('tick');
          tickAccum = 0;
        }
      }

      if (G.state === State.EXPLOSION) {
        drawParticles(dt);
      }

      drawBounceFlashes(dt);
    }

    function drawGrid() {
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.03)';
      ctx.lineWidth = 1;
      const spacing = 40;
      for (let x = spacing; x < G.canvasW; x += spacing) {
        ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, G.canvasH); ctx.stroke();
      }
      for (let y = spacing; y < G.canvasH; y += spacing) {
        ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(G.canvasW, y); ctx.stroke();
      }
    }

    function drawTrail() {
      for (let i = 0; i < G.trail.length; i++) {
        const t = G.trail[i];
        const alpha = (i / G.trail.length) * 0.25;
        const size = BOMB_RADIUS * (0.3 + (i / G.trail.length) * 0.5);
        ctx.beginPath();
        ctx.arc(t.x, t.y, size, 0, Math.PI * 2);
        ctx.fillStyle = `rgba(255, 100, 50, ${alpha})`;
        ctx.fill();
      }
    }

    function drawBomb(dt) {
      const b = G.bomb;
      const ratio = Math.max(0, G.timer / TIMER_START);

      // Pulse
      const pulse = 1 + Math.sin(Date.now() * 0.008) * 0.06 * (1 - ratio);
      const r = BOMB_RADIUS * pulse;

      // Color: green → yellow → red
      const color = timerColor(ratio);

      // Glow
      ctx.save();
      ctx.shadowColor = color;
      ctx.shadowBlur = 15 + (1 - ratio) * 25;

      // Main body
      const grad = ctx.createRadialGradient(b.x - r * 0.3, b.y - r * 0.3, r * 0.1, b.x, b.y, r);
      grad.addColorStop(0, lightenColor(color, 40));
      grad.addColorStop(1, color);
      ctx.beginPath();
      ctx.arc(b.x, b.y, r, 0, Math.PI * 2);
      ctx.fillStyle = grad;
      ctx.fill();
      ctx.restore();

      // Outline
      ctx.beginPath();
      ctx.arc(b.x, b.y, r, 0, Math.PI * 2);
      ctx.strokeStyle = 'rgba(255,255,255,0.15)';
      ctx.lineWidth = 2;
      ctx.stroke();

      // Fuse
      const fuseLen = r * 0.9;
      const fuseX = b.x + Math.cos(-Math.PI / 4) * r;
      const fuseY = b.y + Math.sin(-Math.PI / 4) * r;
      const fuseEndX = fuseX + Math.cos(-Math.PI / 4) * fuseLen;
      const fuseEndY = fuseY + Math.sin(-Math.PI / 4) * fuseLen;

      ctx.beginPath();
      ctx.moveTo(fuseX, fuseY);
      ctx.lineTo(fuseEndX, fuseEndY);
      ctx.strokeStyle = '#8B4513';
      ctx.lineWidth = 3;
      ctx.stroke();

      // Spark
      const sparkT = (Date.now() % 500) / 500;
      const sparkMax = ratio; // spark moves down fuse as timer decreases
      const sx = fuseX + (fuseEndX - fuseX) * sparkMax;
      const sy = fuseY + (fuseEndY - fuseY) * sparkMax;

      for (let i = 0; i < 4; i++) {
        const angle = Math.random() * Math.PI * 2;
        const dist = 3 + Math.random() * 6;
        ctx.beginPath();
        ctx.arc(sx + Math.cos(angle) * dist, sy + Math.sin(angle) * dist, 1.5 + Math.random() * 2, 0, Math.PI * 2);
        ctx.fillStyle = `hsla(${30 + Math.random() * 30}, 100%, ${60 + Math.random() * 30}%, ${0.5 + Math.random() * 0.5})`;
        ctx.fill();
      }

      // Bomb emoji/face when holding
      if (G.bombHolder === 'self') {
        ctx.font = `${r * 0.7}px serif`;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText('😰', b.x, b.y + 2);
      } else {
        ctx.font = `${r * 0.7}px serif`;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText('💣', b.x, b.y + 2);
      }

      // Dragging indicator
      if (G.dragging && G.bombHolder === 'self') {
        ctx.beginPath();
        ctx.moveTo(b.x, b.y);
        ctx.lineTo(G.dragCurrent.x, G.dragCurrent.y);
        ctx.strokeStyle = 'rgba(255, 255, 255, 0.3)';
        ctx.lineWidth = 2;
        ctx.setLineDash([5, 5]);
        ctx.stroke();
        ctx.setLineDash([]);
      }
    }

    function drawTimerRing() {
      const b = G.bomb;
      const ratio = Math.max(0, G.timer / TIMER_START);
      const color = timerColor(ratio);

      ctx.beginPath();
      ctx.arc(b.x, b.y, BOMB_RADIUS + 8, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * ratio);
      ctx.strokeStyle = color;
      ctx.lineWidth = 4;
      ctx.lineCap = 'round';
      ctx.stroke();

      // Timer text
      ctx.font = '600 14px Outfit, sans-serif';
      ctx.textAlign = 'center';
      ctx.fillStyle = 'rgba(255,255,255,0.8)';
      ctx.fillText(G.timer.toFixed(1) + 's', b.x, b.y + BOMB_RADIUS + 26);
    }

    function drawCatchZone() {
      const b = G.bomb;
      const pulse = 0.4 + Math.sin(Date.now() * 0.005) * 0.15;
      ctx.beginPath();
      ctx.arc(b.x, b.y, CATCH_RADIUS, 0, Math.PI * 2);
      ctx.strokeStyle = `rgba(124, 77, 255, ${pulse})`;
      ctx.lineWidth = 2;
      ctx.setLineDash([6, 4]);
      ctx.stroke();
      ctx.setLineDash([]);
    }

    function drawBounceFlashes(dt) {
      for (let i = G.bounceFlashes.length - 1; i >= 0; i--) {
        const f = G.bounceFlashes[i];
        f.life -= dt * 3;
        if (f.life <= 0) { G.bounceFlashes.splice(i, 1); continue; }
        ctx.beginPath();
        ctx.arc(f.x, f.y, 15 * f.life, 0, Math.PI * 2);
        ctx.fillStyle = `rgba(255, 255, 255, ${f.life * 0.5})`;
        ctx.fill();
      }
    }

    function spawnExplosion() {
      G.particles = [];
      const b = G.bomb;
      for (let i = 0; i < 50; i++) {
        const angle = Math.random() * Math.PI * 2;
        const speed = 100 + Math.random() * 300;
        G.particles.push({
          x: b.x, y: b.y,
          vx: Math.cos(angle) * speed,
          vy: Math.sin(angle) * speed,
          life: 0.6 + Math.random() * 0.6,
          maxLife: 0.6 + Math.random() * 0.6,
          radius: 3 + Math.random() * 6,
          hue: Math.random() < 0.5 ? 10 + Math.random() * 40 : 0,
        });
      }
    }

    function drawParticles(dt) {
      for (let i = G.particles.length - 1; i >= 0; i--) {
        const p = G.particles[i];
        p.x += p.vx * dt;
        p.y += p.vy * dt;
        p.vy += 200 * dt; // gravity
        p.vx *= 0.98;
        p.life -= dt;

        if (p.life <= 0) { G.particles.splice(i, 1); continue; }

        const alpha = p.life / p.maxLife;
        ctx.beginPath();
        ctx.arc(p.x, p.y, p.radius * alpha, 0, Math.PI * 2);
        ctx.fillStyle = `hsla(${p.hue}, 100%, 55%, ${alpha})`;
        ctx.fill();
      }
    }

    // Helpers
    function timerColor(ratio) {
      // green → yellow → red
      const hue = ratio * 120; // 120=green, 60=yellow, 0=red
      return `hsl(${hue}, 100%, 50%)`;
    }

    function lightenColor(hslStr, amount) {
      // rough lighten for gradient
      return hslStr.replace('50%', `${50 + amount}%`);
    }

    return { resize, draw, spawnExplosion };
  })();

  // ===== UI MODULE =====
  const UI = (() => {
    function updateHearts() {
      const makeHearts = (n) => {
        let s = '';
        for (let i = 0; i < HEARTS_TOTAL; i++) {
          s += i < n ? '❤️' : '🖤';
        }
        return s;
      };
      $('#hearts-self').textContent = makeHearts(G.selfHearts);
      $('#hearts-opponent').textContent = makeHearts(G.opponentHearts);
    }

    function setMessage(text) {
      gameMsg.textContent = text;
    }

    function showMiss() {
      missIndicator.classList.remove('hidden', 'show');
      void missIndicator.offsetWidth; // force reflow
      missIndicator.classList.add('show');
      setTimeout(() => { missIndicator.classList.remove('show'); missIndicator.classList.add('hidden'); }, 900);
    }

    function shake() {
      document.body.classList.add('shake');
      setTimeout(() => document.body.classList.remove('shake'), 500);
    }

    return { updateHearts, setMessage, showMiss, shake };
  })();

  // ===== GAME LOGIC =====

  function showScreen(name) {
    Object.values(screens).forEach(s => s.classList.remove('active'));
    if (screens[name]) screens[name].classList.add('active');
  }

  function receiveReady() {
    G.peerReady = true;
    // Both sides connected — host starts the match
    if (G.isHost) {
      startMatch();
    }
  }

  function startMatch() {
    G.selfHearts = HEARTS_TOTAL;
    G.opponentHearts = HEARTS_TOTAL;
    G.roundNum = 0;
    UI.updateHearts();
    showScreen('game');
    startRound();
  }

  function startRound() {
    G.roundNum++;
    G.timer = TIMER_START;
    G.trail = [];
    G.particles = [];
    G.bounceFlashes = [];
    G.bomb.x = G.canvasW / 2;
    G.bomb.y = G.canvasH / 2;
    G.bomb.vx = 0;
    G.bomb.vy = 0;

    // Host decides who holds bomb
    if (G.isHost) {
      G.bombHolder = Math.random() < 0.5 ? 'self' : 'opponent';
      // Send round start — for the guest, their 'self' and 'opponent' are flipped
      Network.send('ROUND_START', {
        holder: G.bombHolder === 'self' ? 'opponent' : 'self',
        timer: G.timer,
        bx: G.bomb.x, by: G.bomb.y,
      });
    }

    G.state = State.ROUND_START;
    UI.setMessage('Round ' + G.roundNum + '!');
    Sound.play('round');
    UI.updateHearts();

    setTimeout(() => {
      if (G.state === State.ROUND_START) {
        G.state = State.PLAYING;
        updateMessage();
        Network.startSync();
      }
    }, 1200);
  }

  function receiveRoundStart(payload) {
    G.roundNum++;
    G.timer = payload.timer;
    G.bombHolder = payload.holder;
    G.bomb.x = payload.bx;
    G.bomb.y = payload.by;
    G.bomb.vx = 0;
    G.bomb.vy = 0;
    G.trail = [];
    G.particles = [];
    G.bounceFlashes = [];

    showScreen('game');
    G.state = State.ROUND_START;
    UI.setMessage('Round ' + G.roundNum + '!');
    Sound.play('round');
    UI.updateHearts();

    setTimeout(() => {
      if (G.state === State.ROUND_START) {
        G.state = State.PLAYING;
        updateMessage();
      }
    }, 1200);
  }

  function updateMessage() {
    if (G.bombHolder === 'self') {
      UI.setMessage('🔥 Swipe the bomb to throw it!');
    } else {
      UI.setMessage('👆 Tap the bomb to catch it!');
    }
  }

  function throwBomb(vx, vy) {
    if (G.state !== State.PLAYING || G.bombHolder !== 'self') return;

    G.bomb.vx = vx;
    G.bomb.vy = vy;
    G.bombHolder = 'opponent'; // now opponent needs to catch
    Sound.play('pass');

    Network.send('THROW_BOMB', {
      bx: G.bomb.x, by: G.bomb.y,
      bvx: vx, bvy: vy,
      timer: G.timer,
    });

    updateMessage();
  }

  function receiveThrow(payload) {
    G.bomb.x = payload.bx;
    G.bomb.y = payload.by;
    G.bomb.vx = payload.bvx;
    G.bomb.vy = payload.bvy;
    G.timer = payload.timer;
    G.bombHolder = 'self'; // I need to catch it!
    G.trail = [];
    Sound.play('pass');
    updateMessage();
  }

  function catchBomb() {
    if (G.state !== State.PLAYING || G.bombHolder !== 'self') return;

    // Catching stops the bomb
    G.bomb.vx = 0;
    G.bomb.vy = 0;
    G.bombHolder = 'self'; // we now hold it and can throw
    Sound.play('catch');

    Network.send('CATCH_BOMB', {
      bx: G.bomb.x, by: G.bomb.y,
      timer: G.timer,
    });

    updateMessage();
  }

  function receiveCatch(payload) {
    G.bomb.x = payload.bx;
    G.bomb.y = payload.by;
    G.bomb.vx = 0;
    G.bomb.vy = 0;
    G.bombHolder = 'opponent'; // opponent caught it, now they hold
    G.timer = payload.timer;
    Sound.play('catch');
    updateMessage();
  }

  function handleMissTap() {
    if (G.state !== State.PLAYING) return;

    // Reduce timer by 10%
    G.timer = Math.max(0.1, G.timer * (1 - TIMER_MISS_PENALTY));
    Sound.play('miss');
    UI.showMiss();

    Network.send('MISS_TAP', { timer: G.timer });
  }

  function receiveMissTap(payload) {
    G.timer = payload.timer;
    // Opponent missed — we can see it but no action needed
  }

  function explode() {
    G.state = State.EXPLOSION;
    Network.stopSync();
    Renderer.spawnExplosion();
    Sound.play('explosion');
    UI.shake();

    // Determine loser
    if (G.bombHolder === 'self') {
      G.selfHearts--;
    } else {
      G.opponentHearts--;
    }
    UI.updateHearts();

    if (G.isHost) {
      Network.send('EXPLODE', {
        loser: G.bombHolder === 'self' ? 'host' : 'guest',
      });
    }

    setTimeout(() => {
      if (G.selfHearts <= 0 || G.opponentHearts <= 0) {
        showMatchResult();
      } else {
        G.state = State.ROUND_RESULT;
        UI.setMessage(G.bombHolder === 'self' ? '💥 You got bombed!' : '💥 They got bombed!');
        setTimeout(() => {
          if (G.isHost && G.state === State.ROUND_RESULT) {
            startRound();
          }
        }, 2000);
      }
    }, 1500);
  }

  function receiveExplode(payload) {
    G.state = State.EXPLOSION;
    Network.stopSync();
    Renderer.spawnExplosion();
    Sound.play('explosion');
    UI.shake();

    const iLost = (payload.loser === 'host' && !G.isHost) || (payload.loser === 'guest' && G.isHost);
    // Wait — loser is from host's perspective
    // host sends loser='host' if host lost, loser='guest' if guest lost
    if (payload.loser === 'host') {
      // Host lost
      if (G.isHost) {
        G.selfHearts--;
      } else {
        G.opponentHearts--;
      }
    } else {
      // Guest lost
      if (G.isHost) {
        G.opponentHearts--;
      } else {
        G.selfHearts--;
      }
    }
    UI.updateHearts();

    setTimeout(() => {
      if (G.selfHearts <= 0 || G.opponentHearts <= 0) {
        showMatchResult();
      } else {
        G.state = State.ROUND_RESULT;
        if (payload.loser === 'host') {
          UI.setMessage(G.isHost ? '💥 You got bombed!' : '💥 They got bombed!');
        } else {
          UI.setMessage(G.isHost ? '💥 They got bombed!' : '💥 You got bombed!');
        }
      }
    }, 1500);
  }

  function receiveSyncState(payload) {
    if (G.state !== State.PLAYING) return;
    // Only guests receive sync from host
    G.bomb.x = payload.bx;
    G.bomb.y = payload.by;
    G.bomb.vx = payload.bvx;
    G.bomb.vy = payload.bvy;
    G.timer = payload.timer;

    // Flip holder perspective
    if (payload.holder === 'self') {
      G.bombHolder = 'opponent';
    } else {
      G.bombHolder = 'self';
    }
  }

  function showMatchResult() {
    G.state = State.MATCH_RESULT;
    const won = G.selfHearts > 0;
    $('#result-title').textContent = won ? '🎉 You Win!' : '💔 You Lose!';
    $('#result-subtitle').textContent = won ? 'The bomb chose wisely.' : 'Better luck next time!';
    Sound.play(won ? 'win' : 'lose');
    showScreen('result');
  }

  function receiveRematch() {
    if (G.isHost) {
      startMatch();
    }
  }

  // ===== INPUT HANDLING =====

  function getCanvasPos(e) {
    const rect = canvas.getBoundingClientRect();
    const clientX = e.touches ? e.touches[0].clientX : e.clientX;
    const clientY = e.touches ? e.touches[0].clientY : e.clientY;
    return {
      x: (clientX - rect.left) * (canvas.width / rect.width),
      y: (clientY - rect.top) * (canvas.height / rect.height),
    };
  }

  function onPointerDown(e) {
    if (G.state !== State.PLAYING) return;
    e.preventDefault();
    const pos = getCanvasPos(e);

    if (G.bombHolder === 'self') {
      // Check if touching the bomb to start drag
      const dx = pos.x - G.bomb.x;
      const dy = pos.y - G.bomb.y;
      if (Math.sqrt(dx * dx + dy * dy) <= CATCH_RADIUS) {
        G.dragging = true;
        G.dragStart = { x: pos.x, y: pos.y, t: performance.now() };
        G.dragCurrent = { x: pos.x, y: pos.y };
      }
    } else {
      // Opponent's bomb is flying — try to catch
      if (Physics.hitTest(pos.x, pos.y)) {
        // Caught!
        catchBomb();
      } else {
        // Missed!
        handleMissTap();
      }
    }
  }

  function onPointerMove(e) {
    if (!G.dragging) return;
    e.preventDefault();
    const pos = getCanvasPos(e);
    G.dragCurrent = { x: pos.x, y: pos.y };
  }

  function onPointerUp(e) {
    if (!G.dragging) return;
    e.preventDefault();

    const pos = getCanvasPos(e.changedTouches ? e.changedTouches[0] : e);
    const dt = (performance.now() - G.dragStart.t) / 1000;
    const dx = pos.x - G.dragStart.x;
    const dy = pos.y - G.dragStart.y;
    const dist = Math.sqrt(dx * dx + dy * dy);

    G.dragging = false;

    if (dist > 15 && dt > 0) {
      // Calculate throw velocity — clamp to reasonable speed
      const speed = Math.min(dist / dt, 800);
      const angle = Math.atan2(dy, dx);
      throwBomb(Math.cos(angle) * speed, Math.sin(angle) * speed);
    }
  }

  // Attach input
  canvas.addEventListener('mousedown', onPointerDown);
  canvas.addEventListener('mousemove', onPointerMove);
  canvas.addEventListener('mouseup', onPointerUp);
  canvas.addEventListener('touchstart', onPointerDown, { passive: false });
  canvas.addEventListener('touchmove', onPointerMove, { passive: false });
  canvas.addEventListener('touchend', (e) => {
    e.preventDefault();
    if (G.dragging) {
      // Use last known position for touch end
      const fakeEvent = { changedTouches: e.changedTouches };
      onPointerUp(fakeEvent);
    }
  }, { passive: false });

  // ===== MAIN LOOP =====
  function gameLoop(now) {
    const dt = Math.min((now - G.lastTime) / 1000, 0.05);
    G.lastTime = now;

    if (G.state === State.PLAYING) {
      Physics.update(dt);

      // Timer countdown (host authoritative)
      if (G.isHost) {
        G.timer -= dt;
        if (G.timer <= 0) {
          G.timer = 0;
          explode();
        }
      }
    }

    Renderer.draw(dt);
    requestAnimationFrame(gameLoop);
  }

  // ===== BUTTON HANDLERS =====
  $('#btn-create').addEventListener('click', () => {
    Sound.play('catch'); // click feedback
    Network.createRoom();
  });

  $('#btn-join-show').addEventListener('click', () => {
    Sound.play('catch');
    $('#join-form').classList.remove('hidden');
    $('#btn-join-show').classList.add('hidden');
    $('#input-room').focus();
  });

  $('#btn-join').addEventListener('click', () => {
    const code = $('#input-room').value.trim();
    if (code.length >= 4) {
      Sound.play('catch');
      Network.joinRoom(code);
      showScreen('lobby');
      UI.setMessage('');
      roomCodeEl.textContent = code.toUpperCase();
      $('#screen-lobby h2').textContent = 'Connecting…';
    }
  });

  $('#input-room').addEventListener('keyup', (e) => {
    if (e.key === 'Enter') $('#btn-join').click();
  });

  $('#btn-copy').addEventListener('click', () => {
    const code = roomCodeEl.textContent;
    navigator.clipboard.writeText(code).then(() => {
      $('#btn-copy').textContent = 'Copied!';
      setTimeout(() => { $('#btn-copy').textContent = 'Copy Code'; }, 1500);
    });
  });

  $('#btn-back-lobby').addEventListener('click', () => {
    Network.destroy();
    showScreen('title');
    resetTitle();
  });

  $('#btn-rematch').addEventListener('click', () => {
    Sound.play('catch');
    if (G.isHost) {
      startMatch();
    } else {
      Network.send('REMATCH', {});
      UI.setMessage('Waiting for host…');
    }
  });

  $('#btn-quit').addEventListener('click', () => {
    Network.destroy();
    showScreen('title');
    resetTitle();
  });

  $('#btn-back-title').addEventListener('click', () => {
    disconnectOverlay.classList.add('hidden');
    Network.destroy();
    showScreen('title');
    resetTitle();
  });

  $('#btn-sound').addEventListener('click', () => {
    G.soundEnabled = !G.soundEnabled;
    $('#btn-sound').textContent = G.soundEnabled ? '🔊' : '🔇';
    $('#btn-sound').classList.toggle('muted', !G.soundEnabled);
  });

  function resetTitle() {
    G.state = State.LOBBY;
    G.selfHearts = HEARTS_TOTAL;
    G.opponentHearts = HEARTS_TOTAL;
    G.roundNum = 0;
    $('#join-form').classList.add('hidden');
    $('#btn-join-show').classList.remove('hidden');
    $('#screen-lobby h2').textContent = 'Waiting for Player…';
  }

  // ===== URL ROOM JOIN =====
  function checkURLRoom() {
    const params = new URLSearchParams(window.location.search);
    const room = params.get('room');
    if (room) {
      $('#input-room').value = room;
      Network.joinRoom(room);
      showScreen('lobby');
      roomCodeEl.textContent = room.toUpperCase();
      $('#screen-lobby h2').textContent = 'Connecting…';
    }
  }

  // ===== INIT =====
  function init() {
    Renderer.resize();
    window.addEventListener('resize', Renderer.resize);
    G.lastTime = performance.now();
    requestAnimationFrame(gameLoop);
    checkURLRoom();
  }

  init();
})();
