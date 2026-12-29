(() => {
  'use strict';

  /* ══════════════════════════════════════════════════════════════════
   *  ENGINE CORE
   *  Reusable, DPR-aware responsive HTML5 Canvas 2D game engine.
   *  - Fixed-timestep simulation loop with clamped delta time
   *  - ResizeObserver viewport management (logical CSS px + DPR cap)
   *  - Unified keyboard, pointer, and virtual-joystick input manager
   *  - Camera with trauma-based screen shake
   *  - Lightweight particle system & collision helpers
   *  - Procedural Web Audio synthesizer (no external assets)
   * ══════════════════════════════════════════════════════════════════ */

  const clamp = (value, min, max) => Math.max(min, Math.min(max, value));
  const lerp = (a, b, t) => a + (b - a) * t;
  const rand = (min, max) => min + Math.random() * (max - min);
  const randInt = (min, max) => Math.floor(rand(min, max + 1));

  const Collision = {
    circleCircle(ax, ay, ar, bx, by, br) {
      const dx = ax - bx;
      const dy = ay - by;
      const r = ar + br;
      return dx * dx + dy * dy <= r * r;
    },
    aabb(ax, ay, aw, ah, bx, by, bw, bh) {
      return ax < bx + bw && ax + aw > bx && ay < by + bh && ay + ah > by;
    },
    circleAABB(cx, cy, cr, rx, ry, rw, rh) {
      const closestX = clamp(cx, rx, rx + rw);
      const closestY = clamp(cy, ry, ry + rh);
      const dx = cx - closestX;
      const dy = cy - closestY;
      return dx * dx + dy * dy <= cr * cr;
    },
  };

  class Storage {
    static getNumber(key, fallback = 0) {
      try {
        const raw = window.localStorage.getItem(key);
        const parsed = Number(raw);
        return Number.isFinite(parsed) ? parsed : fallback;
      } catch {
        return fallback;
      }
    }

    static setNumber(key, value) {
      try {
        window.localStorage.setItem(key, String(Math.floor(value)));
      } catch {
        // Ignore storage quota or privacy-mode errors
      }
    }
  }

  class AudioSynth {
    constructor() {
      this.ctx = null;
      this.muted = false;
    }

    unlock() {
      if (this.muted) return;
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      if (!AudioCtx) return;
      if (!this.ctx) {
        this.ctx = new AudioCtx();
      }
      if (this.ctx.state === 'suspended') {
        this.ctx.resume().catch(() => {});
      }
    }

    toggleMute() {
      this.muted = !this.muted;
      return this.muted;
    }

    playTone({ type = 'sine', freq = 440, endFreq = null, duration = 0.12, gain = 0.08 }) {
      if (this.muted || !this.ctx || this.ctx.state !== 'running') return;
      const now = this.ctx.currentTime;
      const osc = this.ctx.createOscillator();
      const amp = this.ctx.createGain();
      osc.type = type;
      osc.frequency.setValueAtTime(freq, now);
      if (endFreq !== null) {
        osc.frequency.exponentialRampToValueAtTime(Math.max(20, endFreq), now + duration);
      }
      amp.gain.setValueAtTime(0.0001, now);
      amp.gain.linearRampToValueAtTime(gain, now + 0.01);
      amp.gain.exponentialRampToValueAtTime(0.0001, now + duration);
      osc.connect(amp);
      amp.connect(this.ctx.destination);
      osc.start(now);
      osc.stop(now + duration + 0.02);
    }

    pickup(combo = 1) {
      const pitch = 520 + Math.min(combo, 12) * 48;
      this.playTone({ type: 'triangle', freq: pitch, endFreq: pitch * 1.45, duration: 0.11, gain: 0.075 });
    }

    dash() {
      this.playTone({ type: 'sawtooth', freq: 260, endFreq: 720, duration: 0.14, gain: 0.045 });
    }

    hit() {
      this.playTone({ type: 'sawtooth', freq: 170, endFreq: 55, duration: 0.24, gain: 0.11 });
    }

    start() {
      this.playTone({ type: 'triangle', freq: 330, endFreq: 660, duration: 0.18, gain: 0.07 });
    }

    gameOver() {
      this.playTone({ type: 'sawtooth', freq: 240, endFreq: 48, duration: 0.45, gain: 0.095 });
    }
  }

  class Camera {
    constructor() {
      this.trauma = 0;
      this.offsetX = 0;
      this.offsetY = 0;
    }

    addShake(amount) {
      this.trauma = clamp(this.trauma + amount, 0, 1);
    }

    update(dt) {
      if (this.trauma > 0) {
        this.trauma = Math.max(0, this.trauma - dt * 2.4);
        const power = this.trauma * this.trauma * 16;
        this.offsetX = rand(-power, power);
        this.offsetY = rand(-power, power);
      } else {
        this.offsetX = 0;
        this.offsetY = 0;
      }
    }

    apply(ctx) {
      if (this.offsetX !== 0 || this.offsetY !== 0) {
        ctx.translate(this.offsetX, this.offsetY);
      }
    }
  }

  class ParticleSystem {
    constructor(maxParticles = 240) {
      this.maxParticles = maxParticles;
      this.particles = [];
    }

    spawn({ x, y, vx, vy, life, size, color, drag = 0.96, glow = false }) {
      if (this.particles.length >= this.maxParticles) {
        this.particles.shift();
      }
      this.particles.push({
        x,
        y,
        vx,
        vy,
        life,
        maxLife: life,
        size,
        color,
        drag,
        glow,
      });
    }

    burst(x, y, count, { color = '#38e8ff', minSpeed = 50, maxSpeed = 240, minSize = 2, maxSize = 5, life = 0.45, glow = true } = {}) {
      for (let i = 0; i < count; i += 1) {
        const angle = rand(0, Math.PI * 2);
        const speed = rand(minSpeed, maxSpeed);
        this.spawn({
          x,
          y,
          vx: Math.cos(angle) * speed,
          vy: Math.sin(angle) * speed,
          life: rand(life * 0.55, life),
          size: rand(minSize, maxSize),
          color,
          drag: 0.94,
          glow,
        });
      }
    }

    update(dt) {
      for (let i = this.particles.length - 1; i >= 0; i -= 1) {
        const p = this.particles[i];
        p.life -= dt;
        if (p.life <= 0) {
          this.particles.splice(i, 1);
          continue;
        }
        p.x += p.vx * dt;
        p.y += p.vy * dt;
        const damping = Math.pow(p.drag, dt * 60);
        p.vx *= damping;
        p.vy *= damping;
      }
    }

    draw(ctx) {
      ctx.save();
      for (let i = 0; i < this.particles.length; i += 1) {
        const p = this.particles[i];
        const alpha = clamp(p.life / p.maxLife, 0, 1);
        ctx.globalAlpha = alpha;
        ctx.fillStyle = p.color;
        if (p.glow) {
          ctx.shadowColor = p.color;
          ctx.shadowBlur = p.size * 2.5;
        } else {
          ctx.shadowBlur = 0;
        }
        ctx.beginPath();
        ctx.arc(p.x, p.y, p.size * (0.4 + 0.6 * alpha), 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.restore();
    }

    clear() {
      this.particles.length = 0;
    }
  }

  class InputManager {
    constructor(canvas, joystickEl, joystickKnobEl, dashBtnEl) {
      this.canvas = canvas;
      this.keys = new Set();
      this.justPressed = new Set();
      this.pointer = { x: 0, y: 0, down: false, active: false };
      this.touchVec = { x: 0, y: 0 };
      this.dashQueued = false;
      this.joystickPointerId = null;
      this.joystickCenter = { x: 0, y: 0 };
      this.joystickMaxRadius = 36;
      this.isTouchCapable = window.matchMedia('(pointer: coarse)').matches || navigator.maxTouchPoints > 0;

      this.joystickEl = joystickEl;
      this.joystickKnobEl = joystickKnobEl;
      this.dashBtnEl = dashBtnEl;

      this._bindEvents();
    }

    _bindEvents() {
      const preventCodes = new Set(['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Space']);

      window.addEventListener('keydown', (e) => {
        if (preventCodes.has(e.code)) {
          e.preventDefault();
        }
        if (!this.keys.has(e.code)) {
          this.justPressed.add(e.code);
          if (e.code === 'Space' || e.code === 'ShiftLeft' || e.code === 'ShiftRight') {
            this.dashQueued = true;
          }
        }
        this.keys.add(e.code);
      });

      window.addEventListener('keyup', (e) => {
        this.keys.delete(e.code);
      });

      window.addEventListener('blur', () => {
        this.keys.clear();
        this.justPressed.clear();
        this.dashQueued = false;
        this._resetJoystick();
      });

      this.canvas.addEventListener('pointerdown', (e) => {
        this.pointer.active = true;
        this.pointer.down = true;
        this._updatePointerCoords(e);
      });

      this.canvas.addEventListener('pointermove', (e) => {
        this._updatePointerCoords(e);
      });

      window.addEventListener('pointerup', () => {
        this.pointer.down = false;
      });

      if (this.joystickEl && this.joystickKnobEl) {
        this.joystickEl.addEventListener('pointerdown', (e) => {
          e.preventDefault();
          e.stopPropagation();
          this.joystickEl.setPointerCapture(e.pointerId);
          this.joystickPointerId = e.pointerId;
          const rect = this.joystickEl.getBoundingClientRect();
          this.joystickCenter.x = rect.left + rect.width / 2;
          this.joystickCenter.y = rect.top + rect.height / 2;
          this._updateJoystick(e.clientX, e.clientY);
        });

        this.joystickEl.addEventListener('pointermove', (e) => {
          if (e.pointerId !== this.joystickPointerId) return;
          e.preventDefault();
          this._updateJoystick(e.clientX, e.clientY);
        });

        const endJoy = (e) => {
          if (e.pointerId !== this.joystickPointerId) return;
          this._resetJoystick();
        };
        this.joystickEl.addEventListener('pointerup', endJoy);
        this.joystickEl.addEventListener('pointercancel', endJoy);
      }

      if (this.dashBtnEl) {
        this.dashBtnEl.addEventListener('pointerdown', (e) => {
          e.preventDefault();
          e.stopPropagation();
          this.dashQueued = true;
        });
      }
    }

    _updatePointerCoords(e) {
      const rect = this.canvas.getBoundingClientRect();
      this.pointer.x = e.clientX - rect.left;
      this.pointer.y = e.clientY - rect.top;
    }

    _updateJoystick(clientX, clientY) {
      const dx = clientX - this.joystickCenter.x;
      const dy = clientY - this.joystickCenter.y;
      const dist = Math.hypot(dx, dy);
      const clamped = Math.min(dist, this.joystickMaxRadius);
      const angle = Math.atan2(dy, dx);
      const ox = Math.cos(angle) * clamped;
      const oy = Math.sin(angle) * clamped;
      this.touchVec.x = dist > 4 ? ox / this.joystickMaxRadius : 0;
      this.touchVec.y = dist > 4 ? oy / this.joystickMaxRadius : 0;
      if (this.joystickKnobEl) {
        this.joystickKnobEl.style.transform = `translate(calc(-50% + ${ox}px), calc(-50% + ${oy}px))`;
      }
    }

    _resetJoystick() {
      this.joystickPointerId = null;
      this.touchVec.x = 0;
      this.touchVec.y = 0;
      if (this.joystickKnobEl) {
        this.joystickKnobEl.style.transform = 'translate(-50%, -50%)';
      }
    }

    isDown(code) {
      return this.keys.has(code);
    }

    wasPressed(code) {
      return this.justPressed.has(code);
    }

    getMoveVector() {
      let x = 0;
      let y = 0;
      if (this.isDown('ArrowLeft') || this.isDown('KeyA')) x -= 1;
      if (this.isDown('ArrowRight') || this.isDown('KeyD')) x += 1;
      if (this.isDown('ArrowUp') || this.isDown('KeyW')) y -= 1;
      if (this.isDown('ArrowDown') || this.isDown('KeyS')) y += 1;

      if (x === 0 && y === 0) {
        x = this.touchVec.x;
        y = this.touchVec.y;
      }

      const len = Math.hypot(x, y);
      if (len > 1) {
        x /= len;
        y /= len;
      }
      return { x, y };
    }

    consumeDash() {
      const queued = this.dashQueued;
      this.dashQueued = false;
      return queued;
    }

    clearDashQueue() {
      this.dashQueued = false;
    }

    endFrame() {
      this.justPressed.clear();
    }
  }

  class GameEngine {
    constructor(canvas, { fixedStep = 1 / 60, maxDelta = 0.05, maxDpr = 2 } = {}) {
      this.canvas = canvas;
      this.ctx = canvas.getContext('2d');
      this.fixedStep = fixedStep;
      this.maxDelta = maxDelta;
      this.maxDpr = maxDpr;

      this.width = 0;
      this.height = 0;
      this.dpr = 1;
      this.scale = 1;

      this.state = 'menu'; // 'menu' | 'playing' | 'paused' | 'gameover'
      this.debug = false;
      this.fps = 60;
      this._fpsFrames = 0;
      this._fpsTimer = 0;

      this._rafId = 0;
      this._lastTime = 0;
      this._accumulator = 0;
      this._running = false;

      this.camera = new Camera();
      this.particles = new ParticleSystem();
      this.audio = new AudioSynth();
      this.hooks = {
        onResize: () => {},
        onUpdate: () => {},
        onRender: () => {},
        onStateChange: () => {},
        onInput: () => {},
        onEndFrame: () => {},
        onFps: () => {},
      };

      this._resizeObserver = null;
      this._setupResizeHandling();
    }

    _setupResizeHandling() {
      const updateSize = () => {
        const parent = this.canvas.parentElement;
        const rect = parent ? parent.getBoundingClientRect() : this.canvas.getBoundingClientRect();
        const width = Math.max(1, Math.floor(rect.width));
        const height = Math.max(1, Math.floor(rect.height));
        const dpr = Math.min(window.devicePixelRatio || 1, this.maxDpr);

        if (width === this.width && height === this.height && dpr === this.dpr) {
          return;
        }

        this.width = width;
        this.height = height;
        this.dpr = dpr;
        // Responsive unit scale relative to a 1280×720 reference viewport
        this.scale = clamp(Math.min(width / 960, height / 640), 0.72, 1.35);

        this.canvas.width = Math.floor(width * dpr);
        this.canvas.height = Math.floor(height * dpr);
        this.canvas.style.width = `${width}px`;
        this.canvas.style.height = `${height}px`;
        this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

        this.hooks.onResize(this.width, this.height, this.dpr, this.scale);
      };

      updateSize();

      if (typeof ResizeObserver !== 'undefined' && this.canvas.parentElement) {
        this._resizeObserver = new ResizeObserver(updateSize);
        this._resizeObserver.observe(this.canvas.parentElement);
      }
      window.addEventListener('resize', updateSize);
      window.addEventListener('orientationchange', updateSize);
    }

    setState(nextState) {
      if (this.state === nextState) return;
      const prev = this.state;
      this.state = nextState;
      this.hooks.onStateChange(nextState, prev);
    }

    start() {
      if (this._running) return;
      this._running = true;
      this._lastTime = performance.now();
      const tick = (now) => {
        if (!this._running) return;
        const rawDt = (now - this._lastTime) / 1000;
        this._lastTime = now;
        const frameDt = clamp(rawDt, 0, this.maxDelta);

        this._fpsFrames += 1;
        this._fpsTimer += rawDt;
        if (this._fpsTimer >= 0.4) {
          this.fps = Math.round(this._fpsFrames / this._fpsTimer);
          this._fpsFrames = 0;
          this._fpsTimer = 0;
          this.hooks.onFps(this.fps);
        }

        this.hooks.onInput();

        if (this.state !== 'paused') {
          this._accumulator += frameDt;
          while (this._accumulator >= this.fixedStep) {
            this.camera.update(this.fixedStep);
            this.particles.update(this.fixedStep);
            this.hooks.onUpdate(this.fixedStep);
            this._accumulator -= this.fixedStep;
          }
        } else {
          this._accumulator = 0;
        }

        this.hooks.onEndFrame();

        this.ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
        this.ctx.clearRect(0, 0, this.width, this.height);
        this.ctx.save();
        this.camera.apply(this.ctx);
        this.hooks.onRender(this.ctx);
        this.particles.draw(this.ctx);
        this.ctx.restore();

        this._rafId = window.requestAnimationFrame(tick);
      };
      this._rafId = window.requestAnimationFrame(tick);
    }

    stop() {
      this._running = false;
      window.cancelAnimationFrame(this._rafId);
      if (this._resizeObserver) {
        this._resizeObserver.disconnect();
      }
    }
  }

  /* ══════════════════════════════════════════════════════════════════
   *  DEMO GAME: "Aether Drift"
   *  Swap this section out to build any 2D game on top of GameEngine.
   * ══════════════════════════════════════════════════════════════════ */

  const BEST_SCORE_KEY = 'aether_drift_best_score_v1';

  const dom = {
    canvas: document.getElementById('gameCanvas'),
    scoreValue: document.getElementById('scoreValue'),
    bestValue: document.getElementById('bestValue'),
    comboStat: document.getElementById('comboStat'),
    comboValue: document.getElementById('comboValue'),
    livesDisplay: document.getElementById('livesDisplay'),
    fpsBadge: document.getElementById('fpsBadge'),
    debugBtn: document.getElementById('debugBtn'),
    muteBtn: document.getElementById('muteBtn'),
    pauseBtn: document.getElementById('pauseBtn'),
    menuOverlay: document.getElementById('menuOverlay'),
    pauseOverlay: document.getElementById('pauseOverlay'),
    gameOverOverlay: document.getElementById('gameOverOverlay'),
    newBestBadge: document.getElementById('newBestBadge'),
    finalScore: document.getElementById('finalScore'),
    finalBest: document.getElementById('finalBest'),
    finalTime: document.getElementById('finalTime'),
    startBtn: document.getElementById('startBtn'),
    resumeBtn: document.getElementById('resumeBtn'),
    restartFromPauseBtn: document.getElementById('restartFromPauseBtn'),
    retryBtn: document.getElementById('retryBtn'),
    touchControls: document.getElementById('touchControls'),
    joystick: document.getElementById('joystick'),
    joystickKnob: document.getElementById('joystickKnob'),
    dashTouchBtn: document.getElementById('dashTouchBtn'),
    dashCooldownBar: document.getElementById('dashCooldownBar'),
  };

  const engine = new GameEngine(dom.canvas);
  const input = new InputManager(dom.canvas, dom.joystick, dom.joystickKnob, dom.dashTouchBtn);

  const world = {
    score: 0,
    bestScore: Storage.getNumber(BEST_SCORE_KEY, 0),
    elapsed: 0,
    combo: 1,
    comboTimer: 0,
    spawnTimer: 0,
    shardTimer: 0,
    stars: [],
    hazards: [],
    shards: [],
    floatingTexts: [],
    player: {
      x: 0,
      y: 0,
      vx: 0,
      vy: 0,
      angle: -Math.PI / 2,
      radius: 16,
      lives: 3,
      maxLives: 3,
      invulnTimer: 0,
      dashTimer: 0,
      dashCooldown: 0,
      dashMaxCooldown: 1.5,
      trail: [],
    },
  };

  function initStars() {
    const count = clamp(Math.floor((engine.width * engine.height) / 14000), 45, 130);
    world.stars = Array.from({ length: count }, () => {
      const layer = randInt(1, 3);
      return {
        x: rand(0, engine.width),
        y: rand(0, engine.height),
        size: layer * 0.75 + rand(0.2, 0.7),
        speed: layer * 24 + rand(8, 22),
        alpha: 0.25 + layer * 0.22,
      };
    });
  }

  function resetGame() {
    world.score = 0;
    world.elapsed = 0;
    world.combo = 1;
    world.comboTimer = 0;
    world.spawnTimer = 0.55;
    world.shardTimer = 0.4;
    world.hazards = [];
    world.shards = [];
    world.floatingTexts = [];
    engine.particles.clear();

    const p = world.player;
    p.radius = 15 * engine.scale;
    p.x = engine.width * 0.5;
    p.y = engine.height * 0.62;
    p.vx = 0;
    p.vy = 0;
    p.angle = -Math.PI / 2;
    p.lives = p.maxLives;
    p.invulnTimer = 1.0;
    p.dashTimer = 0;
    p.dashCooldown = 0;
    p.trail = [];

    // Spawn a couple of welcoming shards immediately
    for (let i = 0; i < 3; i += 1) {
      spawnShard();
    }

    syncHud();
  }

  function syncHud() {
    dom.scoreValue.textContent = String(Math.floor(world.score));
    dom.bestValue.textContent = String(Math.floor(world.bestScore));

    if (world.combo > 1) {
      dom.comboStat.hidden = false;
      dom.comboValue.textContent = `×${world.combo}`;
    } else {
      dom.comboStat.hidden = true;
    }

    if (dom.livesDisplay.childElementCount !== world.player.maxLives) {
      dom.livesDisplay.innerHTML = '';
      for (let i = 0; i < world.player.maxLives; i += 1) {
        const pip = document.createElement('span');
        pip.className = 'integrity__pip';
        dom.livesDisplay.appendChild(pip);
      }
    }
    const pips = dom.livesDisplay.children;
    for (let i = 0; i < pips.length; i += 1) {
      pips[i].classList.toggle('integrity__pip--lost', i >= world.player.lives);
    }

    if (dom.dashCooldownBar) {
      const ratio = clamp(world.player.dashCooldown / world.player.dashMaxCooldown, 0, 1);
      dom.dashCooldownBar.style.transform = `scaleY(${ratio})`;
    }
  }

  function spawnFloatingText(x, y, text, color = '#ffd166') {
    world.floatingTexts.push({ x, y, text, color, life: 0.75, maxLife: 0.75 });
  }

  function spawnShard() {
    const pad = 42 * engine.scale;
    const x = rand(pad, Math.max(pad + 1, engine.width - pad));
    const y = rand(pad + 56, Math.max(pad + 60, engine.height - pad));
    // Avoid spawning right on top of the player
    if (Math.hypot(x - world.player.x, y - world.player.y) < 90 * engine.scale) {
      return;
    }
    world.shards.push({
      x,
      y,
      radius: 10 * engine.scale,
      pulse: rand(0, Math.PI * 2),
      life: 10,
    });
  }

  function spawnHazard() {
    const difficulty = 1 + Math.min(world.elapsed / 35, 2.4);
    const radius = rand(15, 32) * engine.scale;
    const edge = randInt(0, 3);
    let x = 0;
    let y = 0;

    if (edge === 0) {
      x = rand(0, engine.width);
      y = -radius - 8;
    } else if (edge === 1) {
      x = engine.width + radius + 8;
      y = rand(0, engine.height);
    } else if (edge === 2) {
      x = rand(0, engine.width);
      y = engine.height + radius + 8;
    } else {
      x = -radius - 8;
      y = rand(0, engine.height);
    }

    // Aim loosely toward the player's current vicinity
    const targetX = world.player.x + rand(-140, 140) * engine.scale;
    const targetY = world.player.y + rand(-120, 120) * engine.scale;
    const angle = Math.atan2(targetY - y, targetX - x);
    const speed = rand(110, 195) * difficulty * engine.scale;

    const vertices = [];
    const sides = randInt(7, 10);
    for (let i = 0; i < sides; i += 1) {
      const a = (i / sides) * Math.PI * 2;
      const r = radius * rand(0.76, 1.12);
      vertices.push({ x: Math.cos(a) * r, y: Math.sin(a) * r });
    }

    world.hazards.push({
      x,
      y,
      vx: Math.cos(angle) * speed,
      vy: Math.sin(angle) * speed,
      radius: radius * 0.88,
      rotation: rand(0, Math.PI * 2),
      spin: rand(-2.2, 2.2),
      vertices,
    });
  }

  function updateStars(dt, driftBoost = 1) {
    for (let i = 0; i < world.stars.length; i += 1) {
      const s = world.stars[i];
      s.y += s.speed * driftBoost * dt;
      if (s.y > engine.height + 4) {
        s.y = -4;
        s.x = rand(0, engine.width);
      }
    }
  }

  function triggerGameOver() {
    engine.audio.gameOver();
    engine.camera.addShake(0.7);
    const finalScore = Math.floor(world.score);
    const isNewBest = finalScore > world.bestScore;
    if (isNewBest) {
      world.bestScore = finalScore;
      Storage.setNumber(BEST_SCORE_KEY, world.bestScore);
    }
    dom.newBestBadge.hidden = !isNewBest;
    dom.finalScore.textContent = String(finalScore);
    dom.finalBest.textContent = String(Math.floor(world.bestScore));
    dom.finalTime.textContent = `${Math.floor(world.elapsed)}s`;
    syncHud();
    engine.setState('gameover');
  }

  function updatePlaying(dt) {
    const p = world.player;
    world.elapsed += dt;
    world.score += dt * 10;

    if (world.comboTimer > 0) {
      world.comboTimer -= dt;
      if (world.comboTimer <= 0) {
        world.combo = 1;
      }
    }

    if (p.invulnTimer > 0) p.invulnTimer -= dt;
    if (p.dashTimer > 0) p.dashTimer -= dt;
    if (p.dashCooldown > 0) p.dashCooldown = Math.max(0, p.dashCooldown - dt);

    const move = input.getMoveVector();
    const accel = 1650 * engine.scale;
    const maxSpeed = 370 * engine.scale;

    if (move.x !== 0 || move.y !== 0) {
      p.vx += move.x * accel * dt;
      p.vy += move.y * accel * dt;
      p.angle = Math.atan2(move.y, move.x);
    }

    // Dash impulse
    if (input.consumeDash() && p.dashCooldown <= 0) {
      const dirX = move.x !== 0 || move.y !== 0 ? move.x : Math.cos(p.angle);
      const dirY = move.x !== 0 || move.y !== 0 ? move.y : Math.sin(p.angle);
      const dashSpeed = 760 * engine.scale;
      p.vx = dirX * dashSpeed;
      p.vy = dirY * dashSpeed;
      p.dashTimer = 0.18;
      p.invulnTimer = Math.max(p.invulnTimer, 0.24);
      p.dashCooldown = p.dashMaxCooldown;
      engine.audio.dash();
      engine.camera.addShake(0.18);
      engine.particles.burst(p.x, p.y, 14, { color: '#38e8ff', minSpeed: 40, maxSpeed: 220, life: 0.35 });
    }

    // Smooth damping when not dashing
    const damping = p.dashTimer > 0 ? 0.96 : 0.88;
    p.vx *= Math.pow(damping, dt * 60);
    p.vy *= Math.pow(damping, dt * 60);

    const speed = Math.hypot(p.vx, p.vy);
    const speedCap = p.dashTimer > 0 ? 820 * engine.scale : maxSpeed;
    if (speed > speedCap) {
      p.vx = (p.vx / speed) * speedCap;
      p.vy = (p.vy / speed) * speedCap;
    }

    p.x += p.vx * dt;
    p.y += p.vy * dt;

    // Keep player inside responsive viewport bounds
    const pad = p.radius + 6;
    if (p.x < pad) {
      p.x = pad;
      p.vx = Math.abs(p.vx) * 0.35;
    } else if (p.x > engine.width - pad) {
      p.x = engine.width - pad;
      p.vx = -Math.abs(p.vx) * 0.35;
    }
    if (p.y < pad + 52) {
      p.y = pad + 52;
      p.vy = Math.abs(p.vy) * 0.35;
    } else if (p.y > engine.height - pad) {
      p.y = engine.height - pad;
      p.vy = -Math.abs(p.vy) * 0.35;
    }

    // Motion trail
    p.trail.push({ x: p.x, y: p.y, life: p.dashTimer > 0 ? 0.32 : 0.18 });
    for (let i = p.trail.length - 1; i >= 0; i -= 1) {
      p.trail[i].life -= dt;
      if (p.trail[i].life <= 0) {
        p.trail.splice(i, 1);
      }
    }

    // Spawn shards
    world.shardTimer -= dt;
    if (world.shardTimer <= 0 && world.shards.length < 5) {
      spawnShard();
      world.shardTimer = rand(1.4, 2.3);
    }

    // Spawn hazards with smooth difficulty ramp
    const spawnInterval = clamp(1.15 - world.elapsed * 0.015, 0.36, 1.15);
    world.spawnTimer -= dt;
    if (world.spawnTimer <= 0) {
      spawnHazard();
      world.spawnTimer = spawnInterval;
    }

    // Update shards & pickups
    for (let i = world.shards.length - 1; i >= 0; i -= 1) {
      const s = world.shards[i];
      s.pulse += dt * 4.5;
      s.life -= dt;
      if (s.life <= 0) {
        world.shards.splice(i, 1);
        continue;
      }

      // Gentle magnetic pull when close
      const dist = Math.hypot(p.x - s.x, p.y - s.y);
      const magnetRange = 105 * engine.scale;
      if (dist < magnetRange && dist > 1) {
        const pull = (1 - dist / magnetRange) * 320 * engine.scale;
        s.x += ((p.x - s.x) / dist) * pull * dt;
        s.y += ((p.y - s.y) / dist) * pull * dt;
      }

      if (Collision.circleCircle(p.x, p.y, p.radius + 4, s.x, s.y, s.radius)) {
        const pts = 100 * world.combo;
        world.score += pts;
        world.combo = Math.min(world.combo + 1, 10);
        world.comboTimer = 4.2;
        engine.audio.pickup(world.combo);
        engine.particles.burst(s.x, s.y, 16, { color: '#ffd166', minSpeed: 60, maxSpeed: 210, life: 0.42 });
        spawnFloatingText(s.x, s.y - 10, `+${pts}`, '#ffd166');
        world.shards.splice(i, 1);
      }
    }

    // Update hazards & collisions
    const cullPad = 90 * engine.scale;
    for (let i = world.hazards.length - 1; i >= 0; i -= 1) {
      const h = world.hazards[i];
      h.x += h.vx * dt;
      h.y += h.vy * dt;
      h.rotation += h.spin * dt;

      if (
        h.x < -cullPad ||
        h.x > engine.width + cullPad ||
        h.y < -cullPad ||
        h.y > engine.height + cullPad
      ) {
        world.hazards.splice(i, 1);
        continue;
      }

      if (Collision.circleCircle(p.x, p.y, p.radius * 0.82, h.x, h.y, h.radius)) {
        if (p.invulnTimer <= 0) {
          p.lives -= 1;
          p.invulnTimer = 1.45;
          world.combo = 1;
          world.comboTimer = 0;
          engine.audio.hit();
          engine.camera.addShake(0.55);
          engine.particles.burst(p.x, p.y, 26, { color: '#ff5d7a', minSpeed: 80, maxSpeed: 300, life: 0.55 });
          world.hazards.splice(i, 1);
          if (p.lives <= 0) {
            triggerGameOver();
            return;
          }
        } else if (p.dashTimer > 0) {
          // Dashing through a hazard shatters it for bonus score!
          world.score += 150;
          engine.audio.pickup(4);
          engine.camera.addShake(0.22);
          engine.particles.burst(h.x, h.y, 18, { color: '#7c6bff', minSpeed: 80, maxSpeed: 260, life: 0.45 });
          spawnFloatingText(h.x, h.y, '+150', '#38e8ff');
          world.hazards.splice(i, 1);
        }
      }
    }

    // Update floating score popups
    for (let i = world.floatingTexts.length - 1; i >= 0; i -= 1) {
      const f = world.floatingTexts[i];
      f.life -= dt;
      f.y -= 42 * dt;
      if (f.life <= 0) {
        world.floatingTexts.splice(i, 1);
      }
    }

    syncHud();
  }

  function drawGrid(ctx) {
    const step = Math.round(56 * engine.scale);
    ctx.save();
    ctx.strokeStyle = 'rgba(114, 152, 230, 0.065)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (let x = step; x < engine.width; x += step) {
      ctx.moveTo(x, 0);
      ctx.lineTo(x, engine.height);
    }
    for (let y = step; y < engine.height; y += step) {
      ctx.moveTo(0, y);
      ctx.lineTo(engine.width, y);
    }
    ctx.stroke();
    ctx.restore();
  }

  function drawStars(ctx) {
    ctx.save();
    for (let i = 0; i < world.stars.length; i += 1) {
      const s = world.stars[i];
      ctx.globalAlpha = s.alpha;
      ctx.fillStyle = '#d9e8ff';
      ctx.beginPath();
      ctx.arc(s.x, s.y, s.size, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();
  }

  function drawShards(ctx) {
    ctx.save();
    for (let i = 0; i < world.shards.length; i += 1) {
      const s = world.shards[i];
      const scale = 1 + Math.sin(s.pulse) * 0.16;
      const r = s.radius * scale;
      ctx.save();
      ctx.translate(s.x, s.y);
      ctx.rotate(s.pulse * 0.45);
      ctx.shadowColor = '#ffd166';
      ctx.shadowBlur = 16;
      ctx.fillStyle = '#ffd166';
      ctx.beginPath();
      ctx.moveTo(0, -r * 1.25);
      ctx.lineTo(r * 0.85, 0);
      ctx.lineTo(0, r * 1.25);
      ctx.lineTo(-r * 0.85, 0);
      ctx.closePath();
      ctx.fill();

      ctx.fillStyle = '#fff8dc';
      ctx.beginPath();
      ctx.moveTo(0, -r * 0.55);
      ctx.lineTo(r * 0.38, 0);
      ctx.lineTo(0, r * 0.55);
      ctx.lineTo(-r * 0.38, 0);
      ctx.closePath();
      ctx.fill();
      ctx.restore();
    }
    ctx.restore();
  }

  function drawHazards(ctx) {
    ctx.save();
    for (let i = 0; i < world.hazards.length; i += 1) {
      const h = world.hazards[i];
      ctx.save();
      ctx.translate(h.x, h.y);
      ctx.rotate(h.rotation);

      ctx.beginPath();
      h.vertices.forEach((v, idx) => {
        if (idx === 0) ctx.moveTo(v.x, v.y);
        else ctx.lineTo(v.x, v.y);
      });
      ctx.closePath();

      ctx.fillStyle = 'rgba(34, 24, 52, 0.92)';
      ctx.strokeStyle = '#ff5d7a';
      ctx.lineWidth = 2;
      ctx.shadowColor = 'rgba(255, 93, 122, 0.55)';
      ctx.shadowBlur = 12;
      ctx.fill();
      ctx.stroke();
      ctx.restore();
    }
    ctx.restore();
  }

  function drawPlayer(ctx) {
    const p = world.player;

    // Motion trail
    for (let i = 0; i < p.trail.length; i += 1) {
      const t = p.trail[i];
      const alpha = clamp(t.life / 0.32, 0, 1) * 0.45;
      ctx.save();
      ctx.globalAlpha = alpha;
      ctx.fillStyle = p.dashTimer > 0 ? '#38e8ff' : '#7c6bff';
      ctx.beginPath();
      ctx.arc(t.x, t.y, p.radius * 0.45 * alpha + 3, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }

    // Blink during invulnerability frames
    if (p.invulnTimer > 0 && Math.floor(p.invulnTimer * 14) % 2 === 0 && p.dashTimer <= 0) {
      return;
    }

    ctx.save();
    ctx.translate(p.x, p.y);
    ctx.rotate(p.angle);

    // Subtle shield halo when invulnerable/dashing
    if (p.dashTimer > 0 || p.invulnTimer > 0.2) {
      ctx.strokeStyle = p.dashTimer > 0 ? 'rgba(56, 232, 255, 0.75)' : 'rgba(255, 255, 255, 0.35)';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(0, 0, p.radius * 1.45, 0, Math.PI * 2);
      ctx.stroke();
    }

    // Ship body
    const r = p.radius;
    ctx.shadowColor = '#38e8ff';
    ctx.shadowBlur = p.dashTimer > 0 ? 28 : 16;
    ctx.fillStyle = '#eef8ff';
    ctx.strokeStyle = '#38e8ff';
    ctx.lineWidth = 2.2;
    ctx.beginPath();
    ctx.moveTo(r * 1.25, 0);
    ctx.lineTo(-r * 0.85, -r * 0.82);
    ctx.lineTo(-r * 0.42, 0);
    ctx.lineTo(-r * 0.85, r * 0.82);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();

    // Engine core
    ctx.fillStyle = '#38e8ff';
    ctx.beginPath();
    ctx.arc(-r * 0.12, 0, r * 0.28, 0, Math.PI * 2);
    ctx.fill();

    ctx.restore();
  }

  function drawFloatingTexts(ctx) {
    ctx.save();
    ctx.font = `700 ${Math.round(14 * engine.scale)}px "JetBrains Mono", ui-monospace, monospace`;
    ctx.textAlign = 'center';
    for (let i = 0; i < world.floatingTexts.length; i += 1) {
      const f = world.floatingTexts[i];
      ctx.globalAlpha = clamp(f.life / f.maxLife, 0, 1);
      ctx.fillStyle = f.color;
      ctx.fillText(f.text, f.x, f.y);
    }
    ctx.restore();
  }

  function drawDebugOverlay(ctx) {
    ctx.save();
    ctx.strokeStyle = 'rgba(56, 232, 255, 0.55)';
    ctx.lineWidth = 1;
    // Player hitbox
    ctx.beginPath();
    ctx.arc(world.player.x, world.player.y, world.player.radius * 0.82, 0, Math.PI * 2);
    ctx.stroke();

    // Hazard hitboxes
    ctx.strokeStyle = 'rgba(255, 93, 122, 0.55)';
    for (let i = 0; i < world.hazards.length; i += 1) {
      const h = world.hazards[i];
      ctx.beginPath();
      ctx.arc(h.x, h.y, h.radius, 0, Math.PI * 2);
      ctx.stroke();
    }

    ctx.fillStyle = 'rgba(56, 232, 255, 0.9)';
    ctx.font = '11px ui-monospace, monospace';
    ctx.fillText(
      `VP ${engine.width}×${engine.height} @${engine.dpr.toFixed(1)}x | scale ${engine.scale.toFixed(2)} | hazards ${world.hazards.length} | particles ${engine.particles.particles.length}`,
      14,
      engine.height - 14
    );
    ctx.restore();
  }

  /* ── Wire Engine Hooks ───────────────────────────────────────────── */

  engine.hooks.onResize = (width, height, _dpr, scale) => {
    world.player.radius = 15 * scale;
    world.player.x = clamp(world.player.x || width * 0.5, 24, width - 24);
    world.player.y = clamp(world.player.y || height * 0.62, 68, height - 24);
    initStars();
  };

  engine.hooks.onStateChange = (nextState) => {
    dom.menuOverlay.hidden = nextState !== 'menu';
    dom.pauseOverlay.hidden = nextState !== 'paused';
    dom.gameOverOverlay.hidden = nextState !== 'gameover';
    dom.pauseBtn.disabled = nextState !== 'playing' && nextState !== 'paused';
    dom.pauseBtn.textContent = nextState === 'paused' ? '▶' : 'II';
    dom.touchControls.classList.toggle('is-visible', nextState === 'playing' && input.isTouchCapable);
  };

  engine.hooks.onFps = (fps) => {
    dom.fpsBadge.textContent = `${fps} FPS`;
  };

  engine.hooks.onInput = () => {
    if (input.wasPressed('KeyM')) {
      const muted = engine.audio.toggleMute();
      dom.muteBtn.setAttribute('aria-pressed', String(muted));
      dom.muteBtn.textContent = muted ? 'OFF' : 'SFX';
    }
    if (input.wasPressed('F3')) {
      toggleDebug();
    }
    if (input.wasPressed('KeyP') || input.wasPressed('Escape')) {
      togglePause();
    }
    if (engine.state === 'menu' && input.wasPressed('Enter')) {
      startGame();
    }
    if (engine.state === 'gameover' && (input.wasPressed('KeyR') || input.wasPressed('Enter'))) {
      startGame();
    }
  };

  engine.hooks.onUpdate = (dt) => {
    updateStars(dt, engine.state === 'playing' ? 1.5 : 0.75);
    if (engine.state === 'playing') {
      updatePlaying(dt);
    }
  };

  engine.hooks.onEndFrame = () => {
    input.endFrame();
  };

  engine.hooks.onRender = (ctx) => {
    drawGrid(ctx);
    drawStars(ctx);
    if (engine.state !== 'menu') {
      drawShards(ctx);
      drawHazards(ctx);
      drawPlayer(ctx);
      drawFloatingTexts(ctx);
    }
    if (engine.debug) {
      drawDebugOverlay(ctx);
    }
  };

  /* ── UI Actions ──────────────────────────────────────────────────── */

  function startGame() {
    engine.audio.unlock();
    engine.audio.start();
    input.clearDashQueue();
    resetGame();
    engine.setState('playing');
    dom.canvas.focus();
  }

  function togglePause() {
    if (engine.state === 'playing') {
      engine.setState('paused');
    } else if (engine.state === 'paused') {
      input.clearDashQueue();
      engine._accumulator = 0;
      engine.setState('playing');
      dom.canvas.focus();
    }
  }

  function toggleDebug() {
    engine.debug = !engine.debug;
    dom.fpsBadge.hidden = !engine.debug;
    dom.debugBtn.setAttribute('aria-pressed', String(engine.debug));
  }

  dom.startBtn.addEventListener('click', startGame);
  dom.retryBtn.addEventListener('click', startGame);
  dom.resumeBtn.addEventListener('click', togglePause);
  dom.restartFromPauseBtn.addEventListener('click', startGame);
  dom.pauseBtn.addEventListener('click', togglePause);
  dom.debugBtn.addEventListener('click', toggleDebug);
  dom.muteBtn.addEventListener('click', () => {
    engine.audio.unlock();
    const muted = engine.audio.toggleMute();
    dom.muteBtn.setAttribute('aria-pressed', String(muted));
    dom.muteBtn.textContent = muted ? 'OFF' : 'SFX';
  });

  // Auto-pause when tab loses visibility
  document.addEventListener('visibilitychange', () => {
    if (document.hidden && engine.state === 'playing') {
      engine.setState('paused');
    }
  });

  initStars();
  syncHud();
  engine.start();
})();
