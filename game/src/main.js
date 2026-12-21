// Sky Courier — Ring Run
// An original browser flight game: chase view over patchwork fields and a river,
// thread the glowing delivery rings, grab coins, dodge birds and towers.
// Controls: Arrows / WASD steer and climb, mouse steers too, Shift = boost,
// Space = barrel roll (briefly invulnerable), P pause, M mute, R restart.

const cv = document.getElementById('cv');
const ctx = cv.getContext('2d');
const W = cv.width, H = cv.height;
const params = new URLSearchParams(location.search);
const SHOT = params.get('shot'); // start | play | end (screenshot poses)

// Deterministic RNG so screenshot poses and runs can be seeded.
let seed = (parseInt(params.get('seed') || '7', 10) >>> 0) || 7;
function rnd() { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296; }
function rr(a, b) { return a + rnd() * (b - a); }

const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const lerp = (a, b, t) => a + (b - a) * t;

const G = {
  state: 'title', // title | play | over
  paused: false,
  t: 0,
  score: 0, coins: 0, rings: 0, lives: 3, level: 1,
  dist: 0, combo: 0, bestCombo: 0,
  msg: '', msgT: 0,
  shake: 0, flash: 0,
  muted: false,
};

const plane = {
  x: 0,        // lateral position, -1..1
  alt: 0.45,   // altitude, 0 (ground) .. 1 (ceiling)
  vx: 0, vy: 0,
  bank: 0, pitch: 0,
  speed: 0,    // knots, for the HUD
  roll: 0,     // barrel-roll progress 0..1, 0 = not rolling
  invuln: 0,
  prop: 0,
};

let objects = [];   // {kind:'ring'|'coin'|'bird'|'tower', x, y, z, passed, flap}
let particles = []; // {x,y,vx,vy,life,max,color,size}
let clouds = [];
let spawnT = 0, ringT = 0;
let wind = 0, windT = 0;

for (let i = 0; i < 26; i++) clouds.push({ x: rr(-1.4, 1.4), y: rr(0.02, 0.42), z: rr(0.15, 1), s: rr(0.6, 1.6) });

const keys = {};
let mouse = null;
addEventListener('keydown', (e) => {
  keys[e.key.toLowerCase()] = true;
  if (['arrowup', 'arrowdown', 'arrowleft', 'arrowright', ' '].includes(e.key.toLowerCase())) e.preventDefault();
  if (e.key === 'Enter' && G.state !== 'play') startGame();
  if (e.key.toLowerCase() === 'r' && G.state !== 'title') startGame();
  if (e.key.toLowerCase() === 'p' && G.state === 'play') G.paused = !G.paused;
  if (e.key.toLowerCase() === 'm') { G.muted = !G.muted; if (engineGain) engineGain.gain.value = G.muted ? 0 : 0.035; }
  if (e.key === ' ' && G.state === 'play' && plane.roll === 0) { plane.roll = 0.0001; beep(520, 0.18, 'sine', 0.05, 900); }
  ensureAudio();
});
addEventListener('keyup', (e) => { keys[e.key.toLowerCase()] = false; });
cv.addEventListener('pointermove', (e) => {
  const r = cv.getBoundingClientRect();
  mouse = { x: ((e.clientX - r.left) / r.width) * 2 - 1, y: (e.clientY - r.top) / r.height };
});
cv.addEventListener('pointerdown', (e) => {
  ensureAudio();
  if (G.state !== 'play') { startGame(); return; }
  const r = cv.getBoundingClientRect();
  mouse = { x: ((e.clientX - r.left) / r.width) * 2 - 1, y: (e.clientY - r.top) / r.height };
});

// ---------- tiny WebAudio sound set (no assets) ----------
let AC = null, engineOsc = null, engineGain = null;
function ensureAudio() {
  if (AC || SHOT) return;
  try {
    AC = new (window.AudioContext || window.webkitAudioContext)();
    engineOsc = AC.createOscillator(); engineOsc.type = 'sawtooth'; engineOsc.frequency.value = 72;
    const f = AC.createBiquadFilter(); f.type = 'lowpass'; f.frequency.value = 320;
    engineGain = AC.createGain(); engineGain.gain.value = G.muted ? 0 : 0.035;
    engineOsc.connect(f).connect(engineGain).connect(AC.destination);
    engineOsc.start();
  } catch (_) { AC = null; }
}
function beep(freq, dur, type = 'sine', vol = 0.06, slideTo = null) {
  if (!AC || G.muted) return;
  const o = AC.createOscillator(), g = AC.createGain();
  o.type = type; o.frequency.setValueAtTime(freq, AC.currentTime);
  if (slideTo) o.frequency.exponentialRampToValueAtTime(slideTo, AC.currentTime + dur);
  g.gain.setValueAtTime(vol, AC.currentTime);
  g.gain.exponentialRampToValueAtTime(0.0001, AC.currentTime + dur);
  o.connect(g).connect(AC.destination); o.start(); o.stop(AC.currentTime + dur);
}
const sCoin = () => { beep(1180, 0.09, 'sine', 0.05); setTimeout(() => beep(1560, 0.12, 'sine', 0.05), 60); };
const sRing = () => { beep(660, 0.14, 'triangle', 0.08); setTimeout(() => beep(990, 0.2, 'triangle', 0.08), 90); };
const sCrash = () => beep(160, 0.4, 'sawtooth', 0.1, 40);
const sMiss = () => beep(300, 0.18, 'sine', 0.045, 210);

// ---------- game flow ----------
function startGame() {
  G.state = 'play'; G.paused = false;
  G.score = 0; G.coins = 0; G.rings = 0; G.lives = 3; G.level = 1;
  G.dist = 0; G.combo = 0; G.bestCombo = 0; G.t = 0; G.shake = 0; G.flash = 0;
  plane.x = 0; plane.alt = 0.18; plane.vx = 0; plane.vy = 0; plane.roll = 0; plane.invuln = 0;
  objects = []; particles = []; spawnT = 0.6; ringT = 1.4; wind = 0; windT = 6;
  say('TAKEOFF! Thread the rings', 2.2);
  beep(440, 0.15, 'triangle', 0.07, 880);
}
function gameOver() {
  G.state = 'over';
  say('', 0);
  beep(392, 0.3, 'triangle', 0.08); setTimeout(() => beep(311, 0.3, 'triangle', 0.08), 260);
  setTimeout(() => beep(262, 0.55, 'triangle', 0.08), 520);
}
function say(text, secs) { G.msg = text; G.msgT = secs; }

function spawn(kind) {
  const o = { kind, x: rr(-0.85, 0.85), y: rr(0.18, 0.88), z: 1, passed: false, flap: rr(0, 6) };
  if (kind === 'tower') { o.y = 0; o.x = rr(-0.95, 0.95); }
  if (kind === 'coin') { // a short arc of coins
    for (let i = 0; i < 4; i++) objects.push({ kind, x: o.x, y: clamp(o.y + Math.sin(i / 3 * Math.PI) * 0.12, 0.1, 0.95), z: 1 + i * 0.045, passed: false, flap: 0 });
    return;
  }
  objects.push(o);
}

function burst(sx, sy, color, n = 16, spread = 130) {
  for (let i = 0; i < n; i++) {
    const a = rnd() * Math.PI * 2, sp = rr(0.25, 1) * spread;
    particles.push({ x: sx, y: sy, vx: Math.cos(a) * sp, vy: Math.sin(a) * sp - 30, life: 0, max: rr(0.4, 0.9), color, size: rr(2, 5) });
  }
}

// Project a world object to screen space. z: 1 = far, 0 = at the plane.
function project(o) {
  const s = 1 / (0.12 + o.z * 1.5);            // perspective scale
  const horizon = H * 0.42 + (plane.alt - 0.45) * 90;
  const sx = W / 2 + (o.x - plane.x * 0.55) * s * 150;
  const sy = horizon + (plane.alt - o.y) * s * 150 + s * 26;
  return { sx, sy, s, horizon };
}

function update(dt) {
  G.t += dt;
  if (G.msgT > 0) G.msgT -= dt;
  plane.prop += dt * (14 + plane.speed * 0.12);
  for (const c of clouds) { c.z -= dt * 0.03; if (c.z < 0.05) { c.z = 1; c.x = rr(-1.4, 1.4); c.y = rr(0.02, 0.42); } }
  particles = particles.filter(p => (p.life += dt) < p.max);
  for (const p of particles) { p.x += p.vx * dt; p.y += p.vy * dt; p.vy += 160 * dt; }
  if (G.state !== 'play' || G.paused) { plane.speed = lerp(plane.speed, G.state === 'title' ? 96 : 0, dt * 1.5); return; }

  // --- steering ---
  const left = keys['arrowleft'] || keys['a'], right = keys['arrowright'] || keys['d'];
  const up = keys['arrowup'] || keys['w'], down = keys['arrowdown'] || keys['s'];
  let ax = (right ? 1 : 0) - (left ? 1 : 0);
  let ay = (up ? 1 : 0) - (down ? 1 : 0);
  if (mouse && !ax && !ay) { ax = clamp((mouse.x - plane.x) * 2.2, -1, 1); ay = clamp((0.62 - mouse.y) * 2.4 - (plane.alt - 0.45), -1, 1); }
  windT -= dt;
  if (windT <= 0) { wind = G.level >= 2 ? rr(-0.35, 0.35) : 0; windT = rr(4, 8); if (Math.abs(wind) > 0.22) say(wind > 0 ? 'Crosswind →' : '← Crosswind', 1.4); }
  plane.vx = lerp(plane.vx, ax * 1.15 + wind, dt * 4.5);
  plane.vy = lerp(plane.vy, ay * 0.62, dt * 4.5);
  plane.x = clamp(plane.x + plane.vx * dt, -1, 1);
  plane.alt = clamp(plane.alt + plane.vy * dt, 0.04, 1);
  plane.bank = lerp(plane.bank, clamp(-plane.vx * 0.55, -0.85, 0.85), dt * 6);
  plane.pitch = lerp(plane.pitch, clamp(plane.vy * 0.35, -0.3, 0.3), dt * 6);
  if (plane.roll > 0) { plane.roll += dt / 0.65; if (plane.roll >= 1) plane.roll = 0; }
  if (plane.invuln > 0) plane.invuln -= dt;

  const boost = keys['shift'] ? 1.55 : 1;
  const cruise = (92 + G.level * 9) * boost;
  plane.speed = lerp(plane.speed, cruise, dt * 1.8);
  if (engineOsc) engineOsc.frequency.value = 55 + plane.speed * 0.35;
  const dz = dt * (0.16 + G.level * 0.014) * boost;
  G.dist += plane.speed * dt * 0.02;
  G.score += dt * 6 * boost;

  // --- spawning ---
  ringT -= dt; spawnT -= dt;
  if (ringT <= 0) { spawn('ring'); ringT = Math.max(1.5, 2.6 - G.level * 0.12); }
  if (spawnT <= 0) {
    const roll = rnd();
    spawn(roll < 0.42 ? 'coin' : roll < 0.78 ? 'bird' : 'tower');
    spawnT = Math.max(0.55, 1.25 - G.level * 0.07) * rr(0.7, 1.3);
  }

  // --- objects approach & resolve ---
  for (const o of objects) {
    o.z -= dz; o.flap += dt * 10;
    if (o.kind === 'bird') o.x += Math.sin(o.flap * 0.7) * dt * 0.12;
    if (!o.passed && o.z <= 0.02) {
      o.passed = true;
      const dx = Math.abs(o.x - plane.x), dy = Math.abs(o.y - plane.alt);
      const { sx, sy } = project(o);
      if (o.kind === 'ring') {
        if (dx < 0.34 && dy < 0.34) {
          G.rings++; G.combo++; G.bestCombo = Math.max(G.bestCombo, G.combo);
          const pts = (100 + G.combo * 25) * (boost > 1 ? 2 : 1);
          G.score += pts; say(`RING +${pts}${G.combo > 1 ? '  combo ×' + G.combo : ''}`, 1.3);
          burst(sx, sy, '#ffd94d', 22, 170); sRing();
          if (G.rings % 8 === 0) { G.level++; say(`LEVEL ${G.level} — faster!`, 1.8); beep(523, 0.16, 'triangle', 0.08); setTimeout(() => beep(784, 0.24, 'triangle', 0.08), 130); }
        } else { G.combo = 0; say('Ring missed', 1.1); sMiss(); }
      } else if (o.kind === 'coin') {
        if (dx < 0.3 && dy < 0.3) { G.coins++; G.score += 25; burst(sx, sy, '#ffe98a', 10, 100); sCoin(); }
      } else { // bird / tower = hazard
        const hit = o.kind === 'tower' ? (dx < 0.22 && plane.alt < 0.34) : (dx < 0.24 && dy < 0.24);
        if (hit && plane.invuln <= 0 && plane.roll === 0) {
          G.lives--; G.combo = 0; G.shake = 0.5; G.flash = 0.35; plane.invuln = 1.6;
          burst(W / 2, H * 0.68, '#ff8a5c', 26, 200); sCrash();
          say(o.kind === 'tower' ? 'Clipped a tower!' : 'Bird strike!', 1.6);
          if (G.lives <= 0) { gameOver(); return; }
        }
      }
    }
  }
  objects = objects.filter(o => o.z > -0.08);

  // ground scrape
  if (plane.alt <= 0.045 && plane.invuln <= 0 && G.t > 3) {
    G.lives--; G.shake = 0.5; G.flash = 0.35; plane.invuln = 1.6; plane.alt = 0.22; plane.vy = 0.4;
    burst(W / 2, H * 0.78, '#c9b18a', 22, 170); sCrash(); say('Ground scrape! Climb!', 1.6);
    if (G.lives <= 0) gameOver();
  }
  if (G.shake > 0) G.shake -= dt;
  if (G.flash > 0) G.flash -= dt;
}

// ---------- drawing ----------
function drawSky(horizon) {
  const g = ctx.createLinearGradient(0, 0, 0, horizon);
  g.addColorStop(0, '#2e6fb8'); g.addColorStop(0.55, '#7db8e8'); g.addColorStop(1, '#cfe9f7');
  ctx.fillStyle = g; ctx.fillRect(0, 0, W, horizon + 2);
  // sun
  const sunX = W * 0.78 - plane.x * 26, sunY = H * 0.14;
  const sg = ctx.createRadialGradient(sunX, sunY, 4, sunX, sunY, 90);
  sg.addColorStop(0, 'rgba(255,244,190,0.95)'); sg.addColorStop(0.25, 'rgba(255,230,150,0.55)'); sg.addColorStop(1, 'rgba(255,230,150,0)');
  ctx.fillStyle = sg; ctx.beginPath(); ctx.arc(sunX, sunY, 90, 0, 7); ctx.fill();
  ctx.fillStyle = '#fff3c4'; ctx.beginPath(); ctx.arc(sunX, sunY, 26, 0, 7); ctx.fill();
  // far mountains (parallax with lateral position)
  ctx.fillStyle = '#5d84ad';
  ctx.beginPath(); ctx.moveTo(0, horizon);
  for (let i = 0; i <= 12; i++) {
    const x = (i / 12) * W;
    const peak = horizon - 34 - Math.abs(Math.sin(i * 2.3 + plane.x * 1.6)) * 74;
    ctx.lineTo(x - W / 24, peak); ctx.lineTo(x, horizon - 12 - (i % 3) * 7);
  }
  ctx.lineTo(W, horizon); ctx.closePath(); ctx.fill();
  ctx.fillStyle = 'rgba(255,255,255,0.75)';
  for (let i = 0; i < 6; i++) {
    const x = (i / 6) * W + W / 12 - plane.x * 30, y = horizon - 88 - Math.abs(Math.sin(i * 4.6)) * 30;
    ctx.beginPath(); ctx.moveTo(x - 17, y + 20); ctx.lineTo(x, y); ctx.lineTo(x + 17, y + 20); ctx.lineTo(x + 6, y + 15); ctx.lineTo(x, y + 21); ctx.lineTo(x - 7, y + 14); ctx.closePath(); ctx.fill();
  }
  // clouds
  for (const c of clouds) {
    const s = 1 / (0.25 + c.z * 1.6);
    const x = W / 2 + (c.x - plane.x * 0.4) * s * 330, y = c.y * horizon + (plane.alt - 0.45) * 40 * s;
    const r = 15 * s * c.s;
    if (x < -160 || x > W + 160) continue;
    ctx.fillStyle = 'rgba(255,255,255,0.88)';
    for (const [ox, oy, orr] of [[0, 0, 1], [-0.9, 0.18, 0.7], [0.9, 0.16, 0.75], [0.25, -0.35, 0.65]]) {
      ctx.beginPath(); ctx.ellipse(x + ox * r, y + oy * r, r * orr * 1.5, r * orr * 0.62, 0, 0, 7); ctx.fill();
    }
  }
}

function drawGround(horizon) {
  const g = ctx.createLinearGradient(0, horizon, 0, H);
  g.addColorStop(0, '#8fbf6a'); g.addColorStop(0.4, '#6da34e'); g.addColorStop(1, '#4c7d38');
  ctx.fillStyle = g; ctx.fillRect(0, horizon, W, H - horizon);
  // patchwork fields rushing past (perspective bands + converging seams)
  const bands = 14;
  const phase = (G.dist * 0.55) % 1;
  for (let i = bands - 1; i >= 0; i--) {
    const t0 = Math.pow((i + phase) / bands, 2.1), t1 = Math.pow((i + 1 + phase) / bands, 2.1);
    const y0 = horizon + t0 * (H - horizon), y1 = horizon + t1 * (H - horizon);
    const row = Math.floor(G.dist * 0.55) + i;
    for (let col = -3; col < 4; col++) {
      const shade = ['#79b356', '#93c46d', '#c9b96a', '#6aa84f', '#a8c46a'][(Math.abs(row * 7 + col * 3)) % 5];
      const spread = (yy) => (yy - horizon) * 2.6;
      const cx0 = W / 2 - plane.x * spread(y0) * 0.55, cx1 = W / 2 - plane.x * spread(y1) * 0.55;
      ctx.fillStyle = shade;
      ctx.beginPath();
      ctx.moveTo(cx0 + col * spread(y0) * 0.42, y0); ctx.lineTo(cx0 + (col + 1) * spread(y0) * 0.42, y0);
      ctx.lineTo(cx1 + (col + 1) * spread(y1) * 0.42, y1); ctx.lineTo(cx1 + col * spread(y1) * 0.42, y1);
      ctx.closePath(); ctx.fill();
    }
  }
  // winding river
  ctx.strokeStyle = 'rgba(90,170,225,0.9)'; ctx.lineCap = 'round';
  for (let i = 0; i < 22; i++) {
    const t0 = i / 22, t1 = (i + 1) / 22;
    const y0 = horizon + Math.pow(t0, 2) * (H - horizon), y1 = horizon + Math.pow(t1, 2) * (H - horizon);
    const bend = (tt) => Math.sin((G.dist * 0.22) + tt * 5.2) * 0.5;
    const x0 = W / 2 + (bend(t0) - plane.x * 0.55) * (y0 - horizon) * 1.5;
    const x1 = W / 2 + (bend(t1) - plane.x * 0.55) * (y1 - horizon) * 1.5;
    ctx.lineWidth = 2 + t1 * 26;
    ctx.beginPath(); ctx.moveTo(x0, y0); ctx.lineTo(x1, y1); ctx.stroke();
  }
  // runway right after takeoff
  if (G.state === 'play' && G.dist < 7) {
    const a = clamp(1 - G.dist / 7, 0, 1);
    ctx.save(); ctx.globalAlpha = a;
    const topY = horizon + 6, botY = H;
    const cxT = W / 2 - plane.x * 30, cxB = W / 2 - plane.x * (H - horizon) * 1.4;
    ctx.fillStyle = '#3c4148';
    ctx.beginPath(); ctx.moveTo(cxT - 26, topY); ctx.lineTo(cxT + 26, topY); ctx.lineTo(cxB + 190, botY); ctx.lineTo(cxB - 190, botY); ctx.closePath(); ctx.fill();
    ctx.fillStyle = '#f5f7fa';
    for (let i = 0; i < 7; i++) {
      const t = ((i / 7) + (G.dist * 0.35) % (1 / 7));
      const y = lerp(topY, botY, Math.pow(t, 1.7)), wdt = lerp(3, 15, t), len = lerp(5, 42, t);
      const x = lerp(cxT, cxB, Math.pow(t, 1.7));
      ctx.fillRect(x - wdt / 2, y, wdt, len);
    }
    ctx.restore();
  }
}

function drawObject(o) {
  const { sx, sy, s } = project(o);
  if (sx < -220 || sx > W + 220 || sy < -220 || sy > H + 220) return;
  if (o.kind === 'ring') {
    const r = s * 46;
    const pulse = 1 + Math.sin(G.t * 5 + o.z * 8) * 0.045;
    ctx.save();
    ctx.shadowColor = 'rgba(255,190,40,0.9)'; ctx.shadowBlur = Math.min(26, s * 9);
    ctx.strokeStyle = '#ffb52e'; ctx.lineWidth = Math.max(2, s * 7);
    ctx.beginPath(); ctx.arc(sx, sy, r * pulse, 0, 7); ctx.stroke();
    ctx.strokeStyle = '#ffe9a8'; ctx.lineWidth = Math.max(1, s * 2.4);
    ctx.beginPath(); ctx.arc(sx, sy, r * pulse, 0, 7); ctx.stroke();
    ctx.restore();
    // guide chevrons on the next ring
    if (o === objects.find(q => q.kind === 'ring' && !q.passed)) {
      ctx.fillStyle = 'rgba(255,220,120,0.95)';
      const bob = Math.sin(G.t * 6) * 4;
      ctx.beginPath(); ctx.moveTo(sx - 10, sy - r - 22 + bob); ctx.lineTo(sx + 10, sy - r - 22 + bob); ctx.lineTo(sx, sy - r - 9 + bob); ctx.closePath(); ctx.fill();
    }
  } else if (o.kind === 'coin') {
    const r = s * 13, sq = Math.abs(Math.sin(G.t * 4 + o.z * 20)) * 0.75 + 0.25;
    ctx.save(); ctx.translate(sx, sy); ctx.scale(sq, 1);
    ctx.fillStyle = '#ffd94d'; ctx.beginPath(); ctx.arc(0, 0, r, 0, 7); ctx.fill();
    ctx.fillStyle = '#f5a623'; ctx.beginPath(); ctx.arc(0, 0, r * 0.72, 0, 7); ctx.fill();
    ctx.fillStyle = '#ffe98a'; ctx.font = `bold ${Math.max(8, r)}px system-ui`; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.fillText('¢', 0, 1);
    ctx.restore();
  } else if (o.kind === 'bird') {
    const r = s * 20, flap = Math.sin(o.flap) * r * 0.55;
    ctx.strokeStyle = '#33404f'; ctx.lineWidth = Math.max(2, s * 3.4); ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(sx - r, sy - flap); ctx.quadraticCurveTo(sx - r * 0.4, sy + r * 0.25, sx, sy);
    ctx.quadraticCurveTo(sx + r * 0.4, sy + r * 0.25, sx + r, sy - flap);
    ctx.stroke();
    ctx.fillStyle = '#46586b'; ctx.beginPath(); ctx.ellipse(sx, sy + r * 0.08, r * 0.34, r * 0.2, 0, 0, 7); ctx.fill();
    ctx.fillStyle = '#f5a623'; ctx.beginPath(); ctx.moveTo(sx + r * 0.3, sy); ctx.lineTo(sx + r * 0.52, sy + r * 0.08); ctx.lineTo(sx + r * 0.3, sy + r * 0.16); ctx.closePath(); ctx.fill();
  } else if (o.kind === 'tower') {
    const horizon = H * 0.42 + (plane.alt - 0.45) * 90;
    const baseY = horizon + plane.alt * s * 150 + s * 26;
    const topY = sy - s * 62, wdt = s * 17;
    ctx.fillStyle = '#8a4b3a';
    ctx.beginPath(); ctx.moveTo(sx - wdt, baseY); ctx.lineTo(sx - wdt * 0.45, topY); ctx.lineTo(sx + wdt * 0.45, topY); ctx.lineTo(sx + wdt, baseY); ctx.closePath(); ctx.fill();
    ctx.fillStyle = '#e8e2d4';
    for (let i = 0; i < 3; i++) { const y = lerp(topY, baseY, 0.22 + i * 0.26); ctx.fillRect(sx - wdt * (0.62 + i * 0.13), y, wdt * (1.24 + i * 0.26), Math.max(2, s * 6)); }
    ctx.fillStyle = (Math.sin(G.t * 6) > 0 ? '#ff4444' : '#8c1f1f');
    ctx.beginPath(); ctx.arc(sx, topY - s * 5, Math.max(2, s * 4.5), 0, 7); ctx.fill();
  }
}

function drawPlane() {
  const px = W / 2 + plane.x * 120;
  const py = H * 0.7 - (plane.alt - 0.45) * 130 + Math.sin(G.t * 2.2) * 3;
  // soft shadow on the ground far below
  ctx.fillStyle = 'rgba(20,40,20,0.28)';
  ctx.beginPath(); ctx.ellipse(px + 26, H * 0.94, 64 - plane.alt * 22, 11 - plane.alt * 4, 0, 0, 7); ctx.fill();
  if (plane.invuln > 0 && Math.sin(G.t * 26) > 0.35 && G.state === 'play') return; // blink while invulnerable
  ctx.save();
  ctx.translate(px, py);
  ctx.rotate(plane.bank + (plane.roll > 0 ? plane.roll * Math.PI * 2 : 0));
  ctx.scale(1, 1 - Math.abs(plane.pitch) * 0.35);
  // contrails
  ctx.strokeStyle = 'rgba(255,255,255,0.5)'; ctx.lineWidth = 5; ctx.lineCap = 'round';
  for (const side of [-1, 1]) {
    ctx.beginPath(); ctx.moveTo(side * 118, 16);
    ctx.quadraticCurveTo(side * 128, 52, side * 112, 92 + Math.sin(G.t * 7 + side) * 5); ctx.stroke();
  }
  // wings
  const wingGrad = ctx.createLinearGradient(-130, 0, 130, 0);
  wingGrad.addColorStop(0, '#d94f30'); wingGrad.addColorStop(0.5, '#f2704d'); wingGrad.addColorStop(1, '#d94f30');
  ctx.fillStyle = wingGrad;
  ctx.beginPath();
  ctx.moveTo(-128, 22); ctx.quadraticCurveTo(-70, 2, -16, 6); ctx.lineTo(16, 6);
  ctx.quadraticCurveTo(70, 2, 128, 22); ctx.quadraticCurveTo(70, 30, 16, 24); ctx.lineTo(-16, 24);
  ctx.quadraticCurveTo(-70, 30, -128, 22); ctx.closePath(); ctx.fill();
  ctx.fillStyle = '#fff4e0';
  ctx.fillRect(-128, 18, 20, 7); ctx.fillRect(108, 18, 20, 7);
  // tail
  ctx.fillStyle = '#c74327';
  ctx.beginPath(); ctx.moveTo(-44, 44); ctx.lineTo(44, 44); ctx.lineTo(30, 56); ctx.lineTo(-30, 56); ctx.closePath(); ctx.fill();
  ctx.beginPath(); ctx.moveTo(0, 8); ctx.lineTo(9, 48); ctx.lineTo(-9, 48); ctx.closePath(); ctx.fill();
  // fuselage (seen from behind-above)
  const body = ctx.createLinearGradient(0, -58, 0, 58);
  body.addColorStop(0, '#fdfdfd'); body.addColorStop(0.55, '#e8edf2'); body.addColorStop(1, '#b9c4d0');
  ctx.fillStyle = body;
  ctx.beginPath(); ctx.ellipse(0, 2, 25, 60, 0, 0, 7); ctx.fill();
  ctx.fillStyle = '#e8542f'; ctx.beginPath(); ctx.ellipse(0, 40, 17, 20, 0, 0, Math.PI); ctx.fill();
  // canopy
  const can = ctx.createLinearGradient(-14, -34, 14, 6);
  can.addColorStop(0, '#bfe6ff'); can.addColorStop(1, '#2e6fb8');
  ctx.fillStyle = can;
  ctx.beginPath(); ctx.ellipse(0, -16, 15, 27, 0, 0, 7); ctx.fill();
  ctx.fillStyle = 'rgba(255,255,255,0.75)';
  ctx.beginPath(); ctx.ellipse(-5, -28, 5, 12, -0.35, 0, 7); ctx.fill();
  // nose + propeller blur ahead
  ctx.fillStyle = '#39424e'; ctx.beginPath(); ctx.ellipse(0, -56, 9, 8, 0, 0, 7); ctx.fill();
  ctx.save(); ctx.translate(0, -60); ctx.rotate(plane.prop);
  ctx.fillStyle = 'rgba(40,48,58,0.35)';
  ctx.beginPath(); ctx.ellipse(0, 0, 46, 6.5, 0, 0, 7); ctx.fill();
  ctx.beginPath(); ctx.ellipse(0, 0, 6.5, 20, 0, 0, 7); ctx.fill();
  ctx.restore();
  ctx.restore();
}

function panel(x, y, w, h) {
  ctx.fillStyle = 'rgba(8,24,42,0.62)';
  ctx.beginPath(); ctx.roundRect(x, y, w, h, 10); ctx.fill();
  ctx.strokeStyle = 'rgba(160,210,255,0.35)'; ctx.lineWidth = 1; ctx.stroke();
}

function drawHUD() {
  const altFt = Math.round(plane.alt * 4200);
  const hdg = Math.round(((plane.x * 38 + 360) % 360));
  ctx.textBaseline = 'middle';
  // left instruments
  panel(14, 14, 168, 92);
  ctx.textAlign = 'left';
  ctx.fillStyle = '#9fd0ff'; ctx.font = 'bold 11px system-ui';
  ctx.fillText('ALTITUDE', 28, 32); ctx.fillText('AIRSPEED', 28, 58); ctx.fillText('HEADING', 28, 84);
  ctx.fillStyle = '#ffffff'; ctx.font = 'bold 19px ui-monospace,monospace';
  ctx.fillText(`${altFt} ft`, 104, 33);
  ctx.fillText(`${Math.round(plane.speed)} kt`, 104, 59);
  ctx.fillText(`${String(hdg).padStart(3, '0')}°`, 104, 85);
  // compass strip
  panel(W / 2 - 150, 14, 300, 34);
  ctx.save(); ctx.beginPath(); ctx.rect(W / 2 - 142, 16, 284, 30); ctx.clip();
  ctx.font = 'bold 13px system-ui'; ctx.textAlign = 'center';
  const hdgGrid = Math.round(hdg / 15) * 15;
  for (let d = -60; d <= 60; d += 15) {
    const deg = ((hdgGrid + d) % 360 + 360) % 360;
    const x = W / 2 + (d - (hdg - hdgGrid)) * 2.3;
    ctx.fillStyle = deg % 90 === 0 ? '#ffd94d' : '#cfe6ff';
    const label = deg === 0 ? 'N' : deg === 90 ? 'E' : deg === 180 ? 'S' : deg === 270 ? 'W' : String(deg / 10);
    ctx.fillText(label, x, 32);
  }
  ctx.restore();
  ctx.fillStyle = '#ffd94d';
  ctx.beginPath(); ctx.moveTo(W / 2 - 6, 48); ctx.lineTo(W / 2 + 6, 48); ctx.lineTo(W / 2, 40); ctx.closePath(); ctx.fill();
  // right score block
  panel(W - 196, 14, 182, 92);
  ctx.textAlign = 'right';
  ctx.fillStyle = '#9fd0ff'; ctx.font = 'bold 11px system-ui';
  ctx.fillText('SCORE', W - 28, 32); ctx.fillText('RINGS · COINS', W - 28, 58); ctx.fillText('LEVEL', W - 28, 84);
  ctx.textAlign = 'left'; ctx.fillStyle = '#ffffff'; ctx.font = 'bold 19px ui-monospace,monospace';
  ctx.fillText(String(Math.floor(G.score)).padStart(6, '0'), W - 182, 33);
  ctx.fillText(`${G.rings} · ${G.coins}`, W - 182, 59);
  ctx.fillText(String(G.level), W - 182, 85);
  // lives
  ctx.font = '20px system-ui'; ctx.textAlign = 'left';
  for (let i = 0; i < 3; i++) { ctx.fillStyle = i < G.lives ? '#ff5c6e' : 'rgba(255,255,255,0.25)'; ctx.fillText('♥', 18 + i * 26, H - 26); }
  // altitude tape on the right edge
  panel(W - 44, 150, 30, 300);
  const ay = 150 + 300 - plane.alt * 300;
  ctx.fillStyle = '#ffd94d'; ctx.beginPath(); ctx.moveTo(W - 46, ay); ctx.lineTo(W - 34, ay - 7); ctx.lineTo(W - 34, ay + 7); ctx.closePath(); ctx.fill();
  ctx.fillStyle = '#cfe6ff'; ctx.font = 'bold 10px system-ui'; ctx.textAlign = 'center';
  ctx.fillText('ALT', W - 29, 140);
  // next-ring direction arrow
  const next = objects.find(o => o.kind === 'ring' && !o.passed);
  if (next && G.state === 'play') {
    const dx = next.x - plane.x, dy = next.y - plane.alt;
    if (Math.abs(dx) > 0.32 || Math.abs(dy) > 0.32) {
      const ang = Math.atan2(-dy, dx);
      const axp = W / 2 + Math.cos(ang) * 120, ayp = H * 0.62 + Math.sin(ang) * 86;
      ctx.save(); ctx.translate(axp, ayp); ctx.rotate(ang);
      ctx.fillStyle = 'rgba(255,217,77,0.92)';
      ctx.beginPath(); ctx.moveTo(16, 0); ctx.lineTo(-8, -9); ctx.lineTo(-3, 0); ctx.lineTo(-8, 9); ctx.closePath(); ctx.fill();
      ctx.restore();
    }
  }
  if (G.msgT > 0 && G.msg) {
    ctx.textAlign = 'center'; ctx.font = 'bold 30px system-ui';
    ctx.fillStyle = 'rgba(8,24,42,0.55)';
    const wdt = ctx.measureText(G.msg).width + 44;
    ctx.beginPath(); ctx.roundRect(W / 2 - wdt / 2, 118, wdt, 46, 12); ctx.fill();
    ctx.fillStyle = '#ffe9a8'; ctx.fillText(G.msg, W / 2, 142);
  }
  if (G.paused) {
    ctx.fillStyle = 'rgba(6,18,32,0.55)'; ctx.fillRect(0, 0, W, H);
    ctx.fillStyle = '#fff'; ctx.font = 'bold 44px system-ui'; ctx.textAlign = 'center';
    ctx.fillText('PAUSED', W / 2, H / 2);
    ctx.font = '17px system-ui'; ctx.fillText('Press P to resume', W / 2, H / 2 + 40);
  }
}

function drawTitle() {
  ctx.fillStyle = 'rgba(6,20,38,0.42)'; ctx.fillRect(0, 0, W, H);
  ctx.textAlign = 'center';
  ctx.fillStyle = '#ffd94d'; ctx.font = 'bold 20px system-ui';
  ctx.fillText('✈  THE COURIER ROUTE IS OPEN  ✈', W / 2, 118);
  ctx.fillStyle = '#ffffff'; ctx.font = '900 76px system-ui';
  ctx.shadowColor = 'rgba(0,0,0,0.45)'; ctx.shadowBlur = 18; ctx.shadowOffsetY = 4;
  ctx.fillText('SKY COURIER', W / 2, 186);
  ctx.shadowBlur = 0; ctx.shadowOffsetY = 0;
  ctx.fillStyle = '#ffe9a8'; ctx.font = 'bold 30px system-ui';
  ctx.fillText('— R I N G   R U N —', W / 2, 232);
  panel(W / 2 - 300, 262, 600, 148);
  ctx.fillStyle = '#eaf4ff'; ctx.font = '17px system-ui';
  const lines = [
    'Thread the golden rings, scoop the coins, dodge birds & towers.',
    'Arrows / WASD / mouse — steer & climb      Shift — boost (2× ring points)',
    'Space — barrel roll (invulnerable)      P — pause      M — mute',
    'Three hearts. Every 8 rings the route gets faster. How far can you fly?',
  ];
  lines.forEach((l, i) => ctx.fillText(l, W / 2, 296 + i * 30));
  const pulse = 1 + Math.sin(G.t * 4) * 0.03;
  ctx.save(); ctx.translate(W / 2, 472); ctx.scale(pulse, pulse);
  ctx.fillStyle = '#e8542f'; ctx.beginPath(); ctx.roundRect(-168, -30, 336, 60, 30); ctx.fill();
  ctx.fillStyle = '#fff'; ctx.font = 'bold 24px system-ui';
  ctx.fillText('▶  PRESS ENTER TO FLY', 0, 1);
  ctx.restore();
}

function drawOver() {
  ctx.fillStyle = 'rgba(20,8,10,0.52)'; ctx.fillRect(0, 0, W, H);
  ctx.textAlign = 'center';
  ctx.fillStyle = '#ff8a7a'; ctx.font = '900 64px system-ui';
  ctx.fillText('FLIGHT OVER', W / 2, 150);
  ctx.fillStyle = '#ffe9a8'; ctx.font = 'bold 20px system-ui';
  ctx.fillText('The courier walks home this time.', W / 2, 192);
  panel(W / 2 - 240, 224, 480, 196);
  ctx.font = '18px system-ui'; ctx.fillStyle = '#9fd0ff'; ctx.textAlign = 'left';
  const rows = [['Final score', Math.floor(G.score)], ['Rings threaded', G.rings], ['Coins collected', G.coins], ['Best combo', '×' + G.bestCombo], ['Distance flown', G.dist.toFixed(1) + ' km'], ['Level reached', G.level]];
  rows.forEach(([k, v], i) => {
    ctx.fillStyle = '#9fd0ff'; ctx.fillText(k, W / 2 - 200, 256 + i * 29);
    ctx.fillStyle = '#ffffff'; ctx.font = 'bold 19px ui-monospace,monospace'; ctx.textAlign = 'right';
    ctx.fillText(String(v), W / 2 + 200, 256 + i * 29);
    ctx.textAlign = 'left'; ctx.font = '18px system-ui';
  });
  const pulse = 1 + Math.sin(G.t * 4) * 0.03;
  ctx.save(); ctx.translate(W / 2, 486); ctx.scale(pulse, pulse);
  ctx.fillStyle = '#e8542f'; ctx.beginPath(); ctx.roundRect(-178, -30, 356, 60, 30); ctx.fill();
  ctx.fillStyle = '#fff'; ctx.font = 'bold 24px system-ui'; ctx.textAlign = 'center';
  ctx.fillText('↻  PRESS R TO FLY AGAIN', 0, 1);
  ctx.restore();
}

function draw() {
  ctx.save();
  if (G.shake > 0) ctx.translate(rr(-1, 1) * G.shake * 14, rr(-1, 1) * G.shake * 10);
  const horizon = H * 0.42 + (plane.alt - 0.45) * 90;
  drawSky(horizon);
  drawGround(horizon);
  const sorted = [...objects].sort((a, b) => b.z - a.z);
  for (const o of sorted) drawObject(o);
  drawPlane();
  for (const p of particles) {
    ctx.globalAlpha = 1 - p.life / p.max;
    ctx.fillStyle = p.color;
    ctx.beginPath(); ctx.arc(p.x, p.y, p.size, 0, 7); ctx.fill();
  }
  ctx.globalAlpha = 1;
  ctx.restore();
  if (G.flash > 0) { ctx.fillStyle = `rgba(255,60,40,${G.flash * 0.55})`; ctx.fillRect(0, 0, W, H); }
  if (G.state === 'play') drawHUD();
  else if (G.state === 'title') { drawHUD(); drawTitle(); }
  else { drawHUD(); drawOver(); }
}

// ---------- screenshot poses (real renders of this same code) ----------
function pose() {
  if (SHOT === 'play') {
    startGame();
    G.score = 1840; G.rings = 9; G.coins = 14; G.level = 2; G.lives = 3; G.combo = 3; G.dist = 21;
    plane.x = -0.18; plane.alt = 0.56; plane.bank = 0.34; plane.speed = 118;
    objects = [
      { kind: 'ring', x: 0.05, y: 0.6, z: 0.42, passed: false, flap: 0 },
      { kind: 'ring', x: -0.3, y: 0.42, z: 0.85, passed: false, flap: 0 },
      { kind: 'coin', x: -0.42, y: 0.62, z: 0.3, passed: false, flap: 0 },
      { kind: 'coin', x: -0.42, y: 0.7, z: 0.38, passed: false, flap: 0 },
      { kind: 'coin', x: -0.42, y: 0.62, z: 0.46, passed: false, flap: 0 },
      { kind: 'bird', x: 0.55, y: 0.78, z: 0.55, passed: false, flap: 2 },
      { kind: 'bird', x: 0.72, y: 0.7, z: 0.72, passed: false, flap: 4 },
      { kind: 'tower', x: 0.62, y: 0, z: 0.6, passed: false, flap: 0 },
    ];
    say('RING +175  combo ×3', 99);
    G.state = 'play';
  } else if (SHOT === 'end') {
    startGame();
    G.score = 4260; G.rings = 17; G.coins = 31; G.level = 3; G.lives = 0; G.bestCombo = 6; G.dist = 48.6;
    plane.x = 0.12; plane.alt = 0.3; plane.bank = -0.2; plane.speed = 0;
    objects = [{ kind: 'ring', x: -0.2, y: 0.55, z: 0.7, passed: false, flap: 0 }];
    G.state = 'over';
  } else if (SHOT === 'start') {
    plane.x = 0; plane.alt = 0.45; plane.speed = 96;
    objects = [
      { kind: 'ring', x: 0.1, y: 0.58, z: 0.55, passed: false, flap: 0 },
      { kind: 'coin', x: -0.5, y: 0.66, z: 0.4, passed: false, flap: 0 },
      { kind: 'tower', x: -0.7, y: 0, z: 0.8, passed: false, flap: 0 },
    ];
  }
}
pose();

let last = performance.now();
function frame(now) {
  const dt = Math.min(0.05, (now - last) / 1000);
  last = now;
  if (!SHOT) update(dt);
  else { G.t += dt; plane.prop += dt * 16; }
  draw();
  requestAnimationFrame(frame);
}
requestAnimationFrame(frame);
