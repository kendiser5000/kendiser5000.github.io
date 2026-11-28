/* SNAKE — September 21st.
 * Eat the 13 letters in order, then fill the "September 21st" outline
 * and trigger the celebration screen. Played by the bot (default ON,
 * press any move key to take over) or by a human via WASD / arrows.
 */
(function initGame() {
  "use strict";

  var canvas = document.getElementById("game");
  var ctx = canvas.getContext("2d");
  var helpCanvas = document.getElementById("help");
  var helpCtx = (helpCanvas && helpCanvas.getContext) ? helpCanvas.getContext("2d") : null;

  /* ---------- config ---------- */
  var CELL = 84; // world px per cell: 12x8 view = 1008x672 window
  var WORLD_COLS = 30;
  var WORLD_ROWS = 20;
  var VIEW_COLS = 12;
  var VIEW_ROWS = 8;
  var PHRASE = "September 21st";
  var TARGET = PHRASE.split(""); // length 14
  var TARGET_ROW = WORLD_ROWS - 3;
  var BEST_KEY = "snake-sept21-best";
  var BASE_TICK = 220;
  var MIN_TICK = 100;

  canvas.width = VIEW_COLS * CELL;
  canvas.height = VIEW_ROWS * CELL;

  /* ---------- state ---------- */
  var snake, dir, nextDir, food, phraseIndex, score, speed, state, tickMs;
  var lastTick, lastFrame, raf;
  var cameraX = 0, cameraY = 0;
  var obstacles = [];
  var borderBits = [];
  var borderFlipTimers = {};
  var targetPositions = [];
  var deathCause = null;
  var moveCount = 0; // ticks this run (win stat)
  var deathCount = 0; // deaths this page session (win stat)
  var runStartT = null; // wall-clock start of the current run
  var winStats = { ms: 0, moves: 0, deaths: 0 }; // frozen at win, shown on outro
  var fixedSeed = null; // ?seed= : replay the exact same layout on R
  var runSeed = null;

  /* Seeded RNG for deterministic tests. Null = Math.random. */
  var rngState = null;
  function rand() {
    if (rngState === null) return Math.random();
    rngState |= 0; rngState = (rngState + 0x6D2B79F5) | 0;
    var t = Math.imul(rngState ^ (rngState >>> 15), 1 | rngState);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }
  function setSeed(s) { rngState = s | 0; }
  function clearSeed() { rngState = null; }

  /* ---------- storage (guarded for file:// / headless) ---------- */
  var store = {
    get: function () {
      try { return Number(window.localStorage.getItem(BEST_KEY) || 0); }
      catch (e) { return 0; }
    },
    set: function (v) {
      try { window.localStorage.setItem(BEST_KEY, String(v)); } catch (e) {}
    }
  };
  var best = store.get();
  var MUTE_KEY = "snake-sept21-muted";
  var muted = false;
  try { muted = window.localStorage.getItem(MUTE_KEY) === "1"; } catch (e) {}
  function saveMuted() {
    try { window.localStorage.setItem(MUTE_KEY, muted ? "1" : "0"); } catch (e) {}
  }
  // Pace: SLOW / NORMAL / FAST, persisted. Humans play their setting;
  // the bot always runs FAST.
  var DIFF_KEY = "snake-sept21-difficulty";
  var DIFF_MULT = { SLOW: 1.6, NORMAL: 1.0, FAST: 0.7 };
  var difficulty = "NORMAL";
  try {
    var savedDiff = window.localStorage.getItem(DIFF_KEY);
    if (savedDiff === "SLOW" || savedDiff === "NORMAL" || savedDiff === "FAST") difficulty = savedDiff;
  } catch (e) {}
  function paceMult() { return botEnabled ? DIFF_MULT.FAST : DIFF_MULT[difficulty]; }
  function cycleDifficulty() {
    difficulty = difficulty === "SLOW" ? "NORMAL" : difficulty === "NORMAL" ? "FAST" : "SLOW";
    try { window.localStorage.setItem(DIFF_KEY, difficulty); } catch (e) {}
    updateHud();
  }

  /* ---------- audio: all 8-bit sound is synthesized inline, no files ---------- */
  var audioCtx = null;
  var noteLog = []; // test-mode record of every scheduled note
  function ensureAudio() {
    if (window.__SNAKE_TEST__) return;
    if (!audioCtx) {
      var AC = window.AudioContext || window.webkitAudioContext;
      if (AC) { try { audioCtx = new AC(); } catch (e) { audioCtx = null; } }
    }
    if (audioCtx && audioCtx.state === "suspended") audioCtx.resume();
  }
  function blip(freq, dur, type, vol, delay) {
    dur = dur || 0.09; type = type || "square"; vol = vol || 0.035; delay = delay || 0;
    if (window.__SNAKE_TEST__) { noteLog.push({ f: freq, d: dur, t: type, v: vol }); return; }
    if (!audioCtx || muted) return;
    try {
      var t = audioCtx.currentTime + delay;
      var osc = audioCtx.createOscillator();
      var gain = audioCtx.createGain();
      osc.type = type;
      osc.frequency.setValueAtTime(freq, t);
      gain.gain.setValueAtTime(vol, t);
      gain.gain.exponentialRampToValueAtTime(0.0001, t + dur);
      osc.connect(gain); gain.connect(audioCtx.destination);
      osc.start(t); osc.stop(t + dur + 0.02);
    } catch (e) {}
  }

  /* ---------- camera + zoom ---------- */
  var cellSize = CELL; // world px per cell; eases 84 -> 33.6 for the win zoom-out
  var zoomT = 0;
  var zoomFrom = null;
  var ZOOM_MS = 1600;
  var ZOOM_CELL = 33.6; // fits the whole 30x20 world in the 1008x672 canvas exactly
  function SZ(px) { return px * cellSize / CELL; } // scale world-space px with zoom
  function viewCols() { return canvas.width / cellSize; }
  function viewRows() { return canvas.height / cellSize; }
  function zoomTargetCam() {
    var vc = canvas.width / ZOOM_CELL, vr = canvas.height / ZOOM_CELL;
    return { x: (WORLD_COLS - vc) / 2, y: (WORLD_ROWS - vr) / 2 };
  }
  function applyZoom() {
    var k = zoomT * zoomT * (3 - 2 * zoomT); // smoothstep
    var target = zoomTargetCam();
    cellSize = zoomFrom.cell + (ZOOM_CELL - zoomFrom.cell) * k;
    cameraX = zoomFrom.cx + (target.x - zoomFrom.cx) * k;
    cameraY = zoomFrom.cy + (target.y - zoomFrom.cy) * k;
  }
  function updateCamera() {
    var head = snake[0];
    cameraX = Math.floor(head.x - viewCols() / 2);
    cameraY = Math.floor(head.y - viewRows() / 2);
    cameraX = Math.max(0, Math.min(cameraX, WORLD_COLS - viewCols()));
    cameraY = Math.max(0, Math.min(cameraY, WORLD_ROWS - viewRows()));
  }
  /* Opening pullback: reset() frames the head S huge, then the camera
   * eases out to the normal view over INTRO_MS before play begins. The
   * snake never moves during the intro, so the pullback target stays put. */
  var INTRO_MS = 6000, INTRO_CELL = 225, INTRO_STEP = Math.ceil(6000 / 17);
  var introT = 0;
  function applyIntro() {
    var k = Math.min(1, introT / INTRO_MS);
    // Hold tight on the head through the bit storm, pull back as the S forms.
    // The head stays screen-centered the whole way (pure zoom, no drift), so
    // the overlay S and the real head S sit exactly on top of each other.
    var ck = Math.max(0, Math.min(1, (k - 0.25) / 0.75));
    ck = ck * ck * (3 - 2 * ck); // smoothstep
    cellSize = INTRO_CELL + (CELL - INTRO_CELL) * ck;
    cameraX = snake[0].x - canvas.width / cellSize / 2;
    cameraY = snake[0].y - canvas.height / cellSize / 2;
  }
  function hash2(x, y) {
    var h = ((x * 73856093) ^ (y * 19349663)) >>> 0;
    return (h ^ (h >>> 13)) >>> 0;
  }
  /* Boot-up open: every unbooted world cell renders as a giant flickering
   * bit, so the grid, food, and borders visibly resolve from 0/1 noise in
   * a wave spreading from the head — the game assembles from scratch. The
   * S below forms first, then dissolves into the real head S (same pixels,
   * same spot) as its cell boots. Stateless hash flicker, no arrays. */
  function drawIntroMatrix(now) {
    var k = Math.min(1, introT / INTRO_MS);
    var hx = snake[0].x, hy = snake[0].y;
    var waveT0 = INTRO_MS * 0.3, waveSpan = INTRO_MS * 0.7;
    var R = introT < waveT0 ? -1 :
      (Math.max(viewCols(), viewRows()) / 2 + 1.5) * Math.min(1, (introT - waveT0) / waveSpan);
    var x0 = Math.floor(cameraX), y0 = Math.floor(cameraY);
    var x1 = Math.ceil(cameraX + viewCols()), y1 = Math.ceil(cameraY + viewRows());
    for (var wy = y0; wy <= y1; wy++) {
      for (var wx = x0; wx <= x1; wx++) {
        if (wx < 0 || wy < 0 || wx >= WORLD_COLS || wy >= WORLD_ROWS) continue;
        if (Math.max(Math.abs(wx - hx), Math.abs(wy - hy)) <= R) continue;
        var pos = worldToView(wx, wy);
        ctx.fillStyle = "#000";
        ctx.fillRect(pos.x, pos.y, cellSize + 0.5, cellSize + 0.5);
        h = hash2(wx * 3 + 11, wy * 7 + 5);
        step = Math.floor(now / (100 + (h % 4) * 50) + h);
        ch = (step + h) % 2 === 0 ? "0" : "1";
        var px = cellSize * 0.11;
        glyphBlit(GLYPHS[ch], pos.x + (cellSize - 5 * px) / 2,
          pos.y + (cellSize - 7 * px) / 2, px,
          ch === "1" ? "rgba(255,255,255,0.6)" : "rgba(255,255,255,0.45)");
      }
    }
    var fade = k < 0.7 ? 1 : 1 - (k - 0.7) / 0.3;
    var m = k < 0.3 ? 0 : Math.min(1, (k - 0.3) / 0.35);
    var G = cellSize / 8; // S-bit size tracks the head glyph exactly
    var hpos = worldToView(hx, hy);
    var ox = hpos.x + cellSize / 2 - 5 * G / 2;
    var oy = hpos.y + cellSize / 2 - 7 * G / 2;
    var sg = GLYPHS["S"];
    var h, step, ch, alpha;
    if (m > 0) {
      var bright = m < 0.7 ? 0.5 + 0.5 * (m / 0.7) : 1;
      for (var gy = 0; gy < 7; gy++) {
        for (var gx = 0; gx < 5; gx++) {
          if (sg[gy].charAt(gx) !== "#") continue;
          h = hash2(gx + 100, gy + 100);
          if (m < 1) {
            step = Math.floor(now / 500 + h);
            ch = (step + h) % 2 === 0 ? "0" : "1";
          } else { ch = h % 2 === 0 ? "0" : "1"; }
          alpha = bright * fade;
          if (alpha <= 0.02) continue;
          ctx.save();
          ctx.globalAlpha = Math.min(1, alpha);
          glyphBlit(GLYPHS[ch], ox + gx * G, oy + gy * G, G / 5, "#fff");
          ctx.restore();
        }
      }
    }
  }
  // Skip the cinematic to the title view. Callers then start() or wait.
  function endIntro() {
    cellSize = CELL;
    updateCamera();
    state = "idle";
    draw();
  }
  function postIntro() {
    // Cinematic done: bot plays out of the box, humans get the title.
    if (botEnabled && queryParam("bot") !== "0") start();
    else endIntro();
  }
  function worldToView(wx, wy) {
    return { x: (wx - cameraX) * cellSize, y: (wy - cameraY) * cellSize };
  }
  function isInView(wx, wy) {
    return wx >= cameraX && wx < cameraX + viewCols() &&
           wy >= cameraY && wy < cameraY + viewRows();
  }

  /* ---------- target outline: one slot per phrase char ----------
   * Hidden during food collection (clean board, clear goal from the title),
   * revealed in glowing cyan when the last food is eaten. Cyan is used
   * nowhere else in the world, so the outline can't be mistaken for the
   * snake, food, border, or obstacles. */
  var outlineVisible = false;
  function initTargetOutline() {
    targetPositions = [];
    var startX = Math.floor((WORLD_COLS - TARGET.length) / 2);
    for (var i = 0; i < TARGET.length; i++) {
      targetPositions.push({ x: startX + i, y: TARGET_ROW, char: TARGET[i] });
    }
  }
  function slotMatched(i) {
    var tp = targetPositions[i];
    var seg = snake[i];
    return !!seg && seg.x === tp.x && seg.y === tp.y;
  }
  function checkTargetMatch() {
    if (!snake || snake.length < targetPositions.length) return false;
    for (var i = 0; i < targetPositions.length; i++) {
      if (!slotMatched(i)) return false;
    }
    return true;
  }
  function drawTargetOutline(now) {
    if (!outlineVisible) return;
    for (var i = 0; i < targetPositions.length; i++) {
      var tp = targetPositions[i];
      if (!isInView(tp.x, tp.y)) continue;
      var pos = worldToView(tp.x, tp.y);
      var cx = pos.x + cellSize / 2;
      var cy = pos.y + cellSize / 2;
      var matched = slotMatched(i);

      ctx.fillStyle = "rgba(0,255,255,0.14)";
      ctx.fillRect(pos.x - 2, pos.y - 2, cellSize + 4, cellSize + 4);
      ctx.fillStyle = matched ? "rgba(255,255,255,0.22)" : "rgba(0,255,255,0.07)";
      ctx.fillRect(pos.x + 2, pos.y + 2, cellSize - 4, cellSize - 4);
      ctx.fillStyle = matched ? "#fff" : "rgba(0,255,255,0.6)";
      ctx.fillRect(pos.x + 2, pos.y + 2, cellSize - 4, 1);
      ctx.fillRect(pos.x + 2, pos.y + 2, 1, cellSize - 4);
      ctx.fillRect(pos.x + cellSize - 3, pos.y + 2, 1, cellSize - 4);
      ctx.fillRect(pos.x + 2, pos.y + cellSize - 3, cellSize - 4, 1);

      if (tp.char === " ") {
        ctx.fillStyle = matched ? "#fff" : "rgba(0,255,255,0.65)";
        ctx.fillRect(cx - SZ(5), cy + SZ(3), SZ(10), SZ(3));
      } else {
        drawPixelText(tp.char, cx, cy, SZ(2),
          matched ? "#fff" : "rgba(0,255,255,0.85)", "rgba(0,0,0,0.8)");
      }

      if (matched && Math.floor(now / 200) % 2 === 0) {
        ctx.fillStyle = "rgba(255,255,255,0.3)";
        ctx.fillRect(pos.x, pos.y, cellSize, cellSize);
      }
    }
  }

  /* ---------- border + obstacles ---------- */
  function isTargetCell(x, y) {
    for (var i = 0; i < targetPositions.length; i++) {
      if (targetPositions[i].x === x && targetPositions[i].y === y) return true;
    }
    return false;
  }
  function spawnObstacles() {
    obstacles = [];
    var numObstacles = 12 + Math.floor(phraseIndex / 2);
    var occupied = {};
    var i;
    for (i = 0; i < snake.length; i++) occupied[snake[i].x + "," + snake[i].y] = true;
    if (food) occupied[food.x + "," + food.y] = true;
    for (i = 0; i < targetPositions.length; i++) {
      occupied[targetPositions[i].x + "," + targetPositions[i].y] = true;
    }
    var head = snake[0];
    var guard = 0;
    while (obstacles.length < numObstacles && guard < 4000) {
      guard++;
      var x = Math.floor(rand() * WORLD_COLS);
      var y = Math.floor(rand() * WORLD_ROWS);
      var key = x + "," + y;
      if (occupied[key]) continue;
      if (isBorder(x, y)) continue;
      if (Math.abs(x - head.x) < 3 && Math.abs(y - head.y) < 3) continue;
      occupied[key] = true;
      obstacles.push({ x: x, y: y, char: rand() < 0.5 ? "0" : "1" });
    }
  }
  function initBorder() {
    borderBits = [];
    borderFlipTimers = {};
    var x, y;
    for (x = 0; x < WORLD_COLS; x++) {
      borderBits.push({ x: x, y: 0, char: "0" });
      borderBits.push({ x: x, y: WORLD_ROWS - 1, char: "0" });
    }
    for (y = 1; y < WORLD_ROWS - 1; y++) {
      borderBits.push({ x: 0, y: y, char: "0" });
      borderBits.push({ x: WORLD_COLS - 1, y: y, char: "0" });
    }
    for (var i = 0; i < borderBits.length; i++) {
      var bit = borderBits[i];
      bit.char = rand() < 0.5 ? "0" : "1";
      borderFlipTimers[bit.x + "," + bit.y] = rand() * 4900 + 100;
    }
  }
  function updateBorder(dtMs) {
    // Border and obstacles both shimmer 0 <-> 1, each on its own random
    // 0.1-5 s cadence.
    var i, key;
    for (i = 0; i < borderBits.length; i++) {
      var bit = borderBits[i];
      key = bit.x + "," + bit.y;
      borderFlipTimers[key] -= dtMs;
      if (borderFlipTimers[key] <= 0) {
        bit.char = bit.char === "0" ? "1" : "0";
        borderFlipTimers[key] = rand() * 4900 + 100;
      }
    }
    for (i = 0; i < obstacles.length; i++) {
      var obs = obstacles[i];
      key = "o" + obs.x + "," + obs.y;
      if (borderFlipTimers[key] === undefined) borderFlipTimers[key] = rand() * 4900 + 100;
      borderFlipTimers[key] -= dtMs;
      if (borderFlipTimers[key] <= 0) {
        obs.char = obs.char === "0" ? "1" : "0";
        borderFlipTimers[key] = rand() * 4900 + 100;
      }
    }
  }
  function isBorder(wx, wy) {
    return wx <= 0 || wy <= 0 || wx >= WORLD_COLS - 1 || wy >= WORLD_ROWS - 1;
  }
  function getBorderChar(wx, wy) {
    for (var i = 0; i < borderBits.length; i++) {
      if (borderBits[i].x === wx && borderBits[i].y === wy) return borderBits[i].char;
    }
    return null;
  }
  function isObstacle(wx, wy) {
    for (var i = 0; i < obstacles.length; i++) {
      if (obstacles[i].x === wx && obstacles[i].y === wy) return true;
    }
    return false;
  }

  /* ---------- setup / HUD ---------- */
  function updateHud() {
    paintHelp(); // score/best/speed/mode live in the pixel strip now
  }
  /* Pixel help strip below the tube, drawn with the same 5x7 glyphs as
   * the world so no DOM font is involved. Repainted on every HUD change. */
  var HELP_W = 1050, HELP_H = 84, HELP_PX = 3;
  var HELP_KEY = "#e8e8e8", HELP_DIM = "#5f5f5f", HELP_VAL = "#ffffff",
      HELP_BOT = "#00ffff", HELP_HUMAN = "#ffff00", HELP_BOX = "#3a3a3a";
  function helpLineWidth(segs) {
    var w = 0;
    for (var i = 0; i < segs.length; i++) {
      w += String(segs[i][0]).length * 6 * HELP_PX - HELP_PX;
      if (i) w += 4 * HELP_PX;
    }
    return w;
  }
  function helpBlitLine(segs, cy, flickBase) {
    var x = Math.round((HELP_W - helpLineWidth(segs)) / 2);
    for (var i = 0; i < segs.length; i++) {
      var text = String(segs[i][0]).toUpperCase();
      var w = text.length * 6 * HELP_PX - HELP_PX, h = 7 * HELP_PX;
      var y = Math.round(cy - h / 2);
      if (segs[i][2]) {
        ctx.fillStyle = HELP_BOX;
        ctx.fillRect(x - 4.5, y - 4.5, w + 9, 1.5);
        ctx.fillRect(x - 4.5, y + h + 3, w + 9, 1.5);
        ctx.fillRect(x - 4.5, y - 4.5, 1.5, h + 9);
        ctx.fillRect(x + w + 3, y - 4.5, 1.5, h + 9);
      }
      // Labels shimmer 0/1, values stay put so numbers stay readable.
      drawPixelText(text, x + w / 2, cy, HELP_PX, segs[i][1],
        undefined, undefined, undefined, undefined, segs[i][3] ? flickBase + i : undefined);
      x += w + 4 * HELP_PX;
    }
  }
  var helpPaintCount = 0;
  function paintHelp() {
    if (!helpCtx) return;
    helpPaintCount++;
    helpCanvas.width = HELP_W;
    helpCanvas.height = HELP_H;
    var main = ctx;
    ctx = helpCtx;
    ctx.fillStyle = "#000";
    ctx.fillRect(0, 0, HELP_W, HELP_H);
    helpBlitLine([
      ["WASD", HELP_KEY, true, 1], ["/", HELP_DIM, 0, 1], ["←↑↓→", HELP_KEY, true, 1],
      ["MOVE", HELP_DIM, 0, 1], ["SPACE", HELP_KEY, true, 1], ["PAUSE", HELP_DIM, 0, 1],
      ["B", HELP_KEY, true, 1], ["BOT", HELP_DIM, 0, 1],
      ["M", HELP_KEY, true, 1], ["MUTE", HELP_DIM, 0, 1],
      ["R", HELP_KEY, true, 1], ["REPLAY", HELP_DIM, 0, 1],
      ["F", HELP_KEY, true, 1], [difficulty, "#0ff"]
    ], 22, 300);
    helpBlitLine([
      ["SCORE", HELP_DIM, 0, 1], [String(score), HELP_VAL],
      ["BEST", HELP_DIM, 0, 1], [String(best), HELP_VAL],
      ["SPEED", HELP_DIM, 0, 1], [String(speed), HELP_VAL],
      [botEnabled ? "BOT" : "HUMAN", botEnabled ? HELP_BOT : HELP_HUMAN],
      ["SHARE ?SEED=" + runSeed, HELP_DIM, 0, 1]
    ], 62, 320);
    ctx = main;
  }
  function reset() {
    if (fixedSeed !== null) setSeed(fixedSeed); // ?seed= replays the same layout
    obstacles = []; // clear leftovers so spawnFood is purely seed-determined
    outlineVisible = false; // revealed with a glow when the last food is eaten
    moveCount = 0;
    runStartT = null;
    var startX = Math.floor(WORLD_COLS / 2);
    var startY = Math.floor(WORLD_ROWS / 2);
    snake = [{ x: startX, y: startY }];
    dir = { x: 1, y: 0 };
    nextDir = { x: 1, y: 0 };
    phraseIndex = 1;
    score = 0;
    speed = 1;
    tickMs = BASE_TICK;
    state = "idle";
    deathCause = null;
    celebrationState = null;
    celebrationTimer = 0;
    particles = [];
    botPath = [];
    cellSize = CELL;
    zoomT = 0;
    zoomFrom = null;
    noteLog = [];
    songStep = 0;
    songClock = 0;
    phase2Mode = "stage";
    phase2Stuck = 0;
    uncoilLeft = 0;
    phase2Stage = "approach";
    initBorder();
    initTargetOutline();
    food = null;
    spawnFood();
    spawnObstacles();
    updateCamera();
    var head = snake[0];
    cellSize = INTRO_CELL;
    cameraX = head.x - canvas.width / cellSize / 2;
    cameraY = head.y - canvas.height / cellSize / 2;
    introT = 0;
    state = "intro";
    updateHud();
    draw();
  }
  function spawnFood() {
    var free = [];
    for (var y = 0; y < WORLD_ROWS; y++) {
      for (var x = 0; x < WORLD_COLS; x++) {
        if (isBorder(x, y) || isObstacle(x, y) || isTargetCell(x, y)) continue;
        var onSnake = false;
        for (var i = 0; i < snake.length; i++) {
          if (snake[i].x === x && snake[i].y === y) { onSnake = true; break; }
        }
        if (!onSnake) free.push({ x: x, y: y });
      }
    }
    if (!free.length) { food = null; return; }
    var cell = free[Math.floor(rand() * free.length)];
    food = { x: cell.x, y: cell.y, char: TARGET[phraseIndex] || "*" };
  }

  /* ---------- main loop ---------- */
  function start() {
    if (state === "playing") return;
    if (state === "over" || state === "won" || state === "celebration" || state === "zoomout") reset();
    if (state === "intro") endIntro(); // skip the cinematic, play now
    ensureAudio();
    runStartT = performance.now();
    state = "playing";
    lastTick = performance.now();
    lastFrame = lastTick;
    cancelAnimationFrame(raf);
    raf = requestAnimationFrame(loop);
  }
  function loop(now) {
    if (state === "celebration" || state === "won") {
      var dtC = Math.min(50, now - (lastFrame || now));
      lastFrame = now;
      updateCelebration(dtC, now);
      drawCelebration(now);
      raf = requestAnimationFrame(loop);
      return;
    }
    if (state === "zoomout") {
      var dtZ = Math.min(50, now - (lastFrame || now));
      lastFrame = now;
      zoomT = Math.min(1, zoomT + dtZ / ZOOM_MS);
      applyZoom();
      updateBorder(dtZ);
      draw(now);
      if (zoomT >= 1) { beginCelebration(); return; }
      raf = requestAnimationFrame(loop);
      return;
    }
    if (state === "intro") {
      var dtI = Math.min(50, now - (lastFrame || now));
      lastFrame = now;
      introT += dtI;
      if (introT >= INTRO_MS) { postIntro(); return; }
      applyIntro();
      updateBorder(dtI);
      draw(now);
      raf = requestAnimationFrame(loop);
      return;
    }
    if (state !== "playing") { draw(now); return; }
    var dt = Math.min(50, now - (lastFrame || now));
    lastFrame = now;
    if (now - lastTick >= Math.max(60, tickMs * paceMult())) {
      lastTick = now;
      if (!food && checkTargetMatch()) { win(); return; }
      if (botEnabled) updateBot();
      step();
      if (state !== "playing") return;
      if (!food && checkTargetMatch()) { win(); return; }
    }
    updateCamera();
    updateBorder(dt);
    draw(now);
    raf = requestAnimationFrame(loop);
  }

  /* Synchronous single tick for tests and ?shot= snapshots. No RAF. */
  function stepOnce() {
    if (state === "zoomout") return finishZoom();
    if (state === "intro") {
      introT += INTRO_STEP;
      if (introT >= INTRO_MS) { postIntro(); return state; }
      applyIntro();
      draw();
      return state;
    }
    if (state !== "playing") return state;
    if (!food && checkTargetMatch()) { win(); return state; }
    if (botEnabled) updateBot();
    step();
    if (state === "playing" && !food && checkTargetMatch()) win();
    if (state === "playing") updateCamera();
    return state;
  }

  function step() {
    moveCount++;
    dir = { x: nextDir.x, y: nextDir.y };
    var nx = snake[0].x + dir.x;
    var ny = snake[0].y + dir.y;

    if (isBorder(nx, ny)) return gameOver("wall");
    if (isObstacle(nx, ny)) return gameOver("obstacle");

    var willEat = !!food && nx === food.x && ny === food.y;
    var checkLength = willEat ? snake.length : snake.length - 1;
    for (var i = 0; i < checkLength; i++) {
      if (snake[i].x === nx && snake[i].y === ny) return gameOver("self");
    }

    var tail = snake[snake.length - 1];
    var oldTail = { x: tail.x, y: tail.y };
    for (var j = snake.length - 1; j >= 1; j--) {
      snake[j].x = snake[j - 1].x;
      snake[j].y = snake[j - 1].y;
    }
    snake[0].x = nx;
    snake[0].y = ny;

    if (willEat) {
      phraseIndex++;
      score += 10 * speed;
      if (score > best) { best = score; store.set(best); }
      snake.push(oldTail);
      if (phraseIndex >= TARGET.length) {
        food = null;
        obstacles = []; // finale: the arena clears and the outline glows
        outlineVisible = true;
        blip(660, 0.09, "square", 0.04);
        blip(880, 0.12, "square", 0.04, 0.09);
        blip(1320, 0.16, "square", 0.04, 0.18);
      } else {
        speed = 1 + Math.floor(phraseIndex / 3);
        tickMs = Math.max(MIN_TICK, BASE_TICK - (speed - 1) * 20);
        blip(440 + phraseIndex * 35, 0.09, "square", 0.03);
        spawnFood();
        spawnObstacles();
        updateHud();
      }
    }
  }

  /* Death is terminal: overlay + R/Space to retry. No auto-restart. */
  function gameOver(cause) {
    deathCount++;
    state = "over";
    deathCause = cause || "unknown";
    cancelAnimationFrame(raf);
    blip(220, 0.18, "square", 0.035);
    blip(150, 0.28, "square", 0.035, 0.14);
    updateCamera();
    draw();
  }
  function win() {
    // Outline filled: reveal it on every path, zoom out, then celebrate.
    outlineVisible = true;
    cancelAnimationFrame(raf);
    score += 500;
    if (score > best) { best = score; store.set(best); }
    updateHud();
    winJingle();
    winStats = {
      ms: Math.max(0, performance.now() - (runStartT || performance.now())),
      moves: moveCount,
      deaths: deathCount
    };
    state = "zoomout";
    zoomT = 0;
    zoomFrom = { cell: cellSize, cx: cameraX, cy: cameraY };
    lastFrame = performance.now();
    if (!window.__SNAKE_TEST__) {
      raf = requestAnimationFrame(loop);
    }
  }
  function beginCelebration() {
    startCelebration();
    state = "celebration";
    lastFrame = performance.now();
    if (!window.__SNAKE_TEST__) {
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(loop);
    }
  }
  function finishZoom() {
    // Instant zoom for tests and snapshots: frame the world, then celebrate.
    if (state !== "zoomout") return state;
    zoomT = 1;
    applyZoom();
    draw(performance.now());
    beginCelebration();
    return state;
  }

  /* ---------- bot ---------- */
  var botEnabled = true;
  var botPath = [];
  var phase2Mode = "stage"; // "stage" | "uncoil"
  var phase2Stuck = 0;
  var uncoilLeft = 0;
  var phase2Stage = "approach"; // "approach" | "descend" | "run"
  var HOOK_TOP = 3;
  var HOOK_COLS = [WORLD_COLS - 2, WORLD_COLS - 3, WORLD_COLS - 4]; // 28, 27, 26
  function setBot(on) { botEnabled = !!on; updateHud(); }

  function bodyOccupied(x, y, includeTail) {
    var n = snake.length - (includeTail ? 0 : 1);
    for (var i = 0; i < n; i++) {
      if (snake[i].x === x && snake[i].y === y) return true;
    }
    return false;
  }
  function getAvoidFn() {
    return function (x, y) {
      if (isBorder(x, y)) return true;
      if (isObstacle(x, y)) return true;
      if (bodyOccupied(x, y, false)) return true; // tail moves away
      return false;
    };
  }
  function findPathToTarget(startX, startY, targetX, targetY, avoidFn) {
    if (startX === targetX && startY === targetY) return [];
    var key = function (x, y) { return x + "," + y; };
    var heuristic = function (x, y) { return Math.abs(x - targetX) + Math.abs(y - targetY); };
    var openSet = [key(startX, startY)];
    var closedSet = {};
    var cameFrom = {};
    var gScore = {};
    gScore[key(startX, startY)] = 0;
    var fScore = {};
    fScore[key(startX, startY)] = heuristic(startX, startY);
    var guard = 0;
    while (openSet.length > 0 && guard < 6000) {
      guard++;
      var bestIdx = 0;
      for (var i = 1; i < openSet.length; i++) {
        var fa = fScore[openSet[i]] === undefined ? Infinity : fScore[openSet[i]];
        var fb = fScore[openSet[bestIdx]] === undefined ? Infinity : fScore[openSet[bestIdx]];
        if (fa < fb) bestIdx = i;
      }
      var currentKey = openSet.splice(bestIdx, 1)[0];
      var parts = currentKey.split(",");
      var cx = Number(parts[0]), cy = Number(parts[1]);
      if (cx === targetX && cy === targetY) {
        var path = [];
        var curr = currentKey;
        while (cameFrom[curr] !== undefined) {
          var a = curr.split(","), b = cameFrom[curr].split(",");
          path.unshift({ dx: Number(a[0]) - Number(b[0]), dy: Number(a[1]) - Number(b[1]) });
          curr = cameFrom[curr];
        }
        return path;
      }
      closedSet[currentKey] = true;
      var neighbors = [
        { x: cx, y: cy - 1 }, { x: cx, y: cy + 1 },
        { x: cx - 1, y: cy }, { x: cx + 1, y: cy }
      ];
      for (var n = 0; n < neighbors.length; n++) {
        var nx = neighbors[n].x, ny = neighbors[n].y;
        if (nx < 0 || ny < 0 || nx >= WORLD_COLS || ny >= WORLD_ROWS) continue;
        var nKey = key(nx, ny);
        if (closedSet[nKey]) continue;
        if (avoidFn(nx, ny) && !(nx === targetX && ny === targetY)) continue;
        var tentativeG = (gScore[currentKey] || 0) + 1;
        var inOpen = openSet.indexOf(nKey) !== -1;
        if (!inOpen || tentativeG < (gScore[nKey] === undefined ? Infinity : gScore[nKey])) {
          cameFrom[nKey] = currentKey;
          gScore[nKey] = tentativeG;
          fScore[nKey] = tentativeG + heuristic(nx, ny);
          if (!inOpen) openSet.push(nKey);
        }
      }
    }
    return null;
  }
  function steerAlong(path) {
    if (path && path.length > 0) {
      var m = path[0];
      if (!(m.dx === -dir.x && m.dy === -dir.y)) { nextDir = { x: m.dx, y: m.dy }; return true; }
    }
    return false;
  }
  function getSafeMoveFallback(goalX, goalY) {
    var head = snake[0];
    var dirs = [{ x: 0, y: -1 }, { x: 0, y: 1 }, { x: -1, y: 0 }, { x: 1, y: 0 }];
    var bestDir = null, bestDist = Infinity;
    var d, nx, ny, dist;
    for (var pass = 0; pass < 2; pass++) {
      for (var i = 0; i < dirs.length; i++) {
        d = dirs[i];
        if (d.x === -dir.x && d.y === -dir.y) continue;
        nx = head.x + d.x; ny = head.y + d.y;
        if (isBorder(nx, ny) || isObstacle(nx, ny)) continue;
        // pass 0 avoids the body; pass 1 only avoids walls/obstacles
        if (pass === 0 && bodyOccupied(nx, ny, false)) continue;
        dist = Math.abs(nx - goalX) + Math.abs(ny - goalY);
        if (dist < bestDist) { bestDist = dist; bestDir = d; }
      }
      if (bestDir) return { x: bestDir.x, y: bestDir.y };
    }
    return { x: dir.x, y: dir.y };
  }
  function updateBot() {
    var head = snake[0];
    var avoidFn = getAvoidFn();
    if (food) {
      phase2Mode = "stage"; phase2Stuck = 0; uncoilLeft = 0; phase2Stage = "approach";
      var path = findPathToTarget(head.x, head.y, food.x, food.y, avoidFn);
      if (!steerAlong(path)) nextDir = getSafeMoveFallback(food.x, food.y);
      shield(head);
      return;
    }
    // Phase 2: no food left. Hook maneuver: descend a right-hand column in
    // one straight line (this lines the body up vertically behind the
    // head), then run straight left along the outline row. After 13+
    // straight moves the whole body trails on the head's path, so the head
    // lands on the leftmost slot with the body covering the rest.
    var leftmost = targetPositions[0];
    phase2Stuck++;

    if (phase2Mode === "uncoil") {
      var tail = snake[snake.length - 1];
      var tp = findPathToTarget(head.x, head.y, tail.x, tail.y, avoidFn);
      if (!steerAlong(tp)) nextDir = getSafeMoveFallback(tail.x, tail.y);
      if (--uncoilLeft <= 0) { phase2Mode = "stage"; phase2Stuck = 0; phase2Stage = "approach"; }
      return;
    }

    if (phase2Stage === "descend") {
      // Straight down the hook column; abort back to approach if blocked.
      if (head.y < TARGET_ROW && head.x >= HOOK_COLS[2] && head.x <= HOOK_COLS[0] &&
          cellFree(head.x, head.y + 1) && dir.x === 0 && dir.y === 1) {
        phase2Stuck = 0;
        nextDir = { x: 0, y: 1 };
        return;
      }
      if (head.y === TARGET_ROW && head.x >= HOOK_COLS[2] && head.x <= HOOK_COLS[0]) {
        phase2Stage = "run";
        phase2Stuck = 0;
      } else {
        phase2Stage = "approach";
      }
    }
    if (phase2Stage === "run") {
      // Straight left along the outline row into the slots.
      if (head.y === TARGET_ROW && head.x > leftmost.x &&
          cellFree(head.x - 1, head.y) && !(dir.x === 1 && dir.y === 0)) {
        phase2Stuck = 0;
        nextDir = { x: -1, y: 0 };
        return;
      }
      phase2Stage = "approach";
    }
    // Approach: get the head to the top of a hook column, moving down.
    var col = HOOK_COLS[0];
    var c;
    for (c = 0; c < HOOK_COLS.length; c++) {
      if (!bodyOccupied(HOOK_COLS[c], HOOK_TOP, false)) { col = HOOK_COLS[c]; break; }
    }
    var top = { x: col, y: HOOK_TOP };
    // Already sweeping down a hook column: keep going.
    if (head.y > HOOK_TOP && head.y < TARGET_ROW &&
        head.x >= HOOK_COLS[2] && head.x <= HOOK_COLS[0] &&
        dir.x === 0 && dir.y === 1 && cellFree(head.x, head.y + 1)) {
      phase2Stage = "descend";
      phase2Stuck = 0;
      nextDir = { x: 0, y: 1 };
      return;
    }
    if (head.x === top.x && head.y === top.y) {
      if (cellFree(head.x, head.y + 1) && !(dir.x === 0 && dir.y === -1)) {
        phase2Stage = "descend";
        phase2Stuck = 0;
        nextDir = { x: 0, y: 1 };
        return;
      }
    }
    var path2 = findPathToTarget(head.x, head.y, top.x, top.y, avoidFn);
    if (!steerAlong(path2)) nextDir = getSafeMoveFallback(top.x, top.y);
    if (phase2Stuck > 600) { phase2Mode = "uncoil"; uncoilLeft = 150; }
    shield(head);
  }
  // Last-resort shield for every bot move: never step into certain death
  // (wall, obstacle, or body) while any safe non-reversing move exists.
  function shield(head) {
    if (cellFree(head.x + nextDir.x, head.y + nextDir.y)) return;
    var opts = [{ x: 0, y: -1 }, { x: 0, y: 1 }, { x: -1, y: 0 }, { x: 1, y: 0 }];
    for (var i = 0; i < opts.length; i++) {
      var d = opts[i];
      if (d.x === -dir.x && d.y === -dir.y) continue;
      if (cellFree(head.x + d.x, head.y + d.y)) {
        nextDir = { x: d.x, y: d.y };
        return;
      }
    }
  }
  // True when a cell can be entered: no wall, obstacle, or body (the tail
  // cell counts as free since it vacates on the same step).
  function cellFree(x, y) {
    if (isBorder(x, y) || isObstacle(x, y)) return false;
    return !bodyOccupied(x, y, false);
  }

  /* ---------- celebration ---------- */
  var celebrationState = null;
  var celebrationTimer = 0;
  var discoColors = ["#ff0066", "#00ffff", "#ffff00", "#ff6600", "#66ff00", "#ff00ff", "#ffffff"];
  var discoColorIndex = 0;
  var particles = [];
  /* Original 8-bit celebration loop: square-wave lead over a triangle
   * bassline, sequenced live with the same blip synth as the rest of the
   * game. No audio files needed. */
  var SONG_STEP = 0.16;
  var songStep = 0;
  var songClock = 0;
  var LEAD = [523.25, 659.25, 783.99, 1046.50, 783.99, 1046.50, 1318.50, 1567.98];
  var BASS = [130.81, 196.00, 174.61, 196.00];
  function playSongStep() {
    var i = songStep % 8;
    blip(LEAD[i], 0.14, "square", 0.035);
    if (i % 2 === 0) blip(BASS[i / 2], 0.15, "triangle", 0.05);
  }
  function winJingle() {
    var arp = [392.00, 523.25, 659.25, 783.99, 1046.50];
    for (var a = 0; a < arp.length; a++) blip(arp[a], 0.12, "square", 0.04, a * 0.09);
  }
  function startCelebration() {
    celebrationState = "disco";
    celebrationTimer = 0;
    discoColorIndex = 0;
    songStep = 0;
    songClock = 0;
    particles = [];
    for (var i = 0; i < 80; i++) {
      if (i % 10 < 3) { particles.push(makeBalloon()); continue; }
      particles.push({
        x: rand() * canvas.width,
        y: rand() * canvas.height,
        vx: (rand() - 0.5) * 12,
        vy: (rand() - 0.5) * 12 - 3,
        size: rand() * 6 + 3,
        color: discoColors[Math.floor(rand() * discoColors.length)],
        life: rand() * 60 + 60,
        maxLife: 120,
        type: rand() < 0.5 ? "square" : "circle"
      });
    }
    blip(1046.50, 0.30, "square", 0.05);
    blip(130.81, 0.40, "triangle", 0.06);
  }
  // Blocky 8-bit balloon: crisp rect body with caps, knot, and string.
  function makeBalloon() {
    return {
      balloon: true,
      x: rand() * canvas.width,
      y: canvas.height + 15 + rand() * 90,
      vy: -(1.5 + rand() * 2.25),
      sway: rand() * Math.PI * 2,
      swayAmp: 1.5 + rand() * 3,
      w: 15 + rand() * 12,
      h: 19.5 + rand() * 15,
      color: discoColors[Math.floor(rand() * discoColors.length)],
      life: 500 + rand() * 300,
      maxLife: 800,
      type: "balloon"
    };
  }
  function updateCelebration(dtMs, now) {
    celebrationTimer += dtMs;
    updateBorder(dtMs); // border keeps oscillating through the outro
    songClock += dtMs / 1000;
    while (songClock >= SONG_STEP) {
      songClock -= SONG_STEP;
      playSongStep();
      songStep++;
    }
    for (var i = 0; i < particles.length; i++) {
      var p = particles[i];
      if (p.balloon) {
        p.sway += 0.06;
        p.x += Math.sin(p.sway) * p.swayAmp * 0.3;
        p.y += p.vy;
        p.life--;
      } else {
        p.x += p.vx; p.y += p.vy; p.vy += 0.225; p.life--;
      }
    }
    particles = particles.filter(function (p) { return p.life > 0 && p.y > -60; });
    if (rand() < 0.3) {
      for (var j = 0; j < 3; j++) {
        particles.push({
          x: rand() * canvas.width, y: canvas.height,
          vx: (rand() - 0.5) * 9, vy: -rand() * 12 - 6,
          size: rand() * 4.5 + 1.5,
          color: discoColors[Math.floor(rand() * discoColors.length)],
          life: rand() * 40 + 30, maxLife: 70,
          type: rand() < 0.5 ? "square" : "circle"
        });
      }
      if (rand() < 0.35) particles.push(makeBalloon());
    }
    discoColorIndex = Math.floor(now / 150) % discoColors.length;
    if (celebrationTimer > 5000) celebrationState = "text";
  }
  // Three disco balls hanging across the top of the outro, swaying with
  // rotating square glints.
  function drawDiscoBalls(now) {
    for (var i = 0; i < 3; i++) {
      var bx = canvas.width * (0.25 + 0.25 * i) + Math.sin(now / 900 + i * 2.1) * 15;
      var by = 96;
      ctx.fillStyle = "rgba(160,160,160,0.9)";
      ctx.fillRect(bx - 1.5, 0, 3, by - 27);
      ctx.fillStyle = "#3a3f46";
      ctx.beginPath(); ctx.arc(bx + 4.5, by + 4.5, 24, 0, Math.PI * 2); ctx.fill();
      ctx.fillStyle = "#aeb4bc";
      ctx.beginPath(); ctx.arc(bx, by, 24, 0, Math.PI * 2); ctx.fill();
      ctx.fillStyle = "#5b6169";
      for (var g = 0; g < 4; g++) {
        var a = now / 350 + i * 1.7 + g * (Math.PI / 2);
        ctx.fillRect(bx + Math.cos(a) * 13.5 - 2.25, by + Math.sin(a) * 13.5 - 2.25, 4.5, 4.5);
      }
      ctx.fillStyle = "rgba(255,255,255,0.9)";
      ctx.fillRect(bx - 12, by - 15, 6, 6);
      // Stepped 8-bit sparkle twinkles, staggered per ball and per sparkle.
      var SPARK = [[-40.5, -31.5], [34.5, -13.5], [-22.5, 28.5]];
      for (var s = 0; s < SPARK.length; s++) {
        if (Math.floor((now + i * 170 + s * 340) / 260) % 2 === 0) continue;
        var sx = bx + SPARK[s][0], sy = by + SPARK[s][1];
        ctx.fillStyle = "rgba(255,255,255,0.95)";
        ctx.fillRect(sx - 4.5, sy, 10.5, 1.5);
        ctx.fillRect(sx, sy - 4.5, 1.5, 10.5);
        ctx.fillRect(sx - 1.5, sy - 1.5, 4.5, 4.5);
      }
    }
  }
  function drawCelebration(now) {
    draw(now);
    ctx.fillStyle = "rgba(0, 0, 0, 0.7)";
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    drawDiscoBalls(now);

    for (var i = 0; i < particles.length; i++) {
      var p = particles[i];
      ctx.globalAlpha = Math.max(0, p.life / p.maxLife);
      if (p.balloon) {
        var bob = Math.sin(p.sway) * p.swayAmp;
        ctx.fillStyle = "rgba(255,255,255,0.7)";
        ctx.fillRect(p.x + bob - 0.75, p.y + p.h / 2 + 3, 1.5, 24);
        ctx.fillStyle = p.color;
        ctx.fillRect(p.x - p.w / 2 + bob, p.y - p.h / 2, p.w, p.h);
        ctx.fillRect(p.x - p.w / 2 + bob + 3, p.y - p.h / 2 - 3, p.w - 6, 3);
        ctx.fillRect(p.x - 3 + bob, p.y + p.h / 2, 6, 4.5);
        ctx.fillStyle = "rgba(255,255,255,0.55)";
        ctx.fillRect(p.x - p.w / 2 + bob + 3, p.y - p.h / 2 + 4.5, 4.5, 7.5);
        continue;
      }
      ctx.fillStyle = p.color;
      if (p.type === "square") ctx.fillRect(p.x - p.size / 2, p.y - p.size / 2, p.size, p.size);
      else { ctx.beginPath(); ctx.arc(p.x, p.y, p.size / 2, 0, Math.PI * 2); ctx.fill(); }
    }
    ctx.globalAlpha = 1;

    var numBars = 20, b;
    for (b = 0; b < numBars; b++) {
      var hue = (now / 100 + b * 30) % 360;
      ctx.fillStyle = "hsl(" + hue + ", 100%, 50%)";
      var barX = (b * canvas.width / numBars + now / 20) % canvas.width;
      ctx.fillRect(barX, canvas.height - 30 - (b % 3) * 9, canvas.width / numBars - 3, 6);
    }

    if (celebrationState === "text" || celebrationTimer > 1000) {
      var text = "SEPTEMBER 21ST";
      var cx = canvas.width / 2;
      var cy = canvas.height / 2 - 45;
      var pxT = 36 / 7, advT = 6 * pxT;
      for (var c = 0; c < text.length; c++) {
        var ch = text[c];
        if (ch === " ") continue;
        var h1 = (now / 50 + c * 25) % 360;
        var x1 = cx - (text.length * advT) / 2 + c * advT + advT / 2;
        drawPixelText(ch, x1, cy, pxT, "hsl(" + h1 + ", 100%, 60%)", "#000", 0,
          "hsl(" + h1 + ", 100%, 60%)", undefined, 200 + c);
      }
      var completeText = "COMPLETE!";
      var cy2 = cy + 60;
      var pxC = 24 / 7, advC = 6 * pxC;
      for (var k = 0; k < completeText.length; k++) {
        var h2 = (now / 50 + k * 30 + 180) % 360;
        var x2 = cx - (completeText.length * advC) / 2 + k * advC + advC / 2;
        drawPixelText(completeText[k], x2, cy2, pxC, "hsl(" + h2 + ", 100%, 70%)", "#000", 0,
          "hsl(" + h2 + ", 100%, 70%)", undefined, 210 + k);
      }
      var statLine = "TIME " + Math.round(winStats.ms / 1000) + "S  MOVES " + winStats.moves;
      drawPixelText(statLine, cx, cy2 + 45, 12 / 7, "#fff", "#000",
        undefined, undefined, undefined, 220);
      if (winStats.deaths > 0) {
        drawPixelText("DEATHS " + winStats.deaths, cx, cy2 + 66, 12 / 7, "#fff", "#000",
          undefined, undefined, undefined, 221);
      }
      if (Math.floor(now / 500) % 2 === 0) {
        drawPixelText("PRESS R TO REPLAY", cx, cy2 + 93, 15 / 7, "#fff", "#000",
          undefined, undefined, undefined, 222);
      }
    }
  }

  /* ---------- rendering ---------- */
  var frameNow = 0; // current frame time for UI bit-flicker
  function draw(now) {
    now = now === undefined ? performance.now() : now;
    frameNow = now;
    ctx.fillStyle = "#000";
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    var vc = viewCols(), vr = viewRows();
    var x0 = Math.floor(cameraX), y0 = Math.floor(cameraY);
    var x1 = Math.ceil(cameraX + vc), y1 = Math.ceil(cameraY + vr);
    for (var wy = y0; wy <= y1; wy++) {
      for (var wx = x0; wx <= x1; wx++) {
        if (wx < 0 || wy < 0 || wx >= WORLD_COLS || wy >= WORLD_ROWS) continue;
        var cell = worldToView(wx, wy);
        ctx.fillStyle = (wx + wy) % 2 === 0 ? "#000000" : "#080808";
        ctx.fillRect(cell.x, cell.y, cellSize + 0.5, cellSize + 0.5);
      }
    }
    ctx.fillStyle = "rgba(255,255,255,0.025)";
    for (var gx = x0; gx <= x1; gx++) ctx.fillRect((gx - cameraX) * cellSize, 0, 1, canvas.height);
    for (var gy = y0; gy <= y1; gy++) ctx.fillRect(0, (gy - cameraY) * cellSize, canvas.width, 1);

    drawBorder(now);
    drawObstacles(now);
    if (food && isInView(food.x, food.y)) drawFood(now, food);
    drawTargetOutline(now);
    drawSnake(now);

    if (state === "intro") drawIntroMatrix(now);
    // Title over the forming S would hide it: the panel joins on the fade.
    if (state === "idle" || (state === "intro" && introT >= INTRO_MS * 0.8)) drawCenterPanel("SNAKE", "EAT SEPT 21ST - FILL THE OUTLINE", botEnabled ? "BOT PLAYS - PRESS A KEY TO TAKE OVER" : "WASD / ARROWS - PRESS A KEY TO START", null, now, state === "intro" ? INTRO_MS * 0.8 : undefined);
    else if (state === "paused") drawCenterPanel("PAUSED", null, "SPACE TO RESUME", null, now, undefined);
    else if (state === "over") drawCenterPanel("GAME OVER", deathCause === "wall" ? "HIT THE WALL" : deathCause === "obstacle" ? "HIT AN OBSTACLE" : deathCause === "self" ? "BIT YOURSELF" : "", "PRESS R TO RETRY", "PROGRESS " + progressStr(), now, undefined);
  }
  function progressStr() {
    return TARGET.slice(0, snake.length).join("");
  }
  function drawCenterPanel(title, sub, hint, foot, now, lock0) {
    var cx = canvas.width / 2, cy = canvas.height / 2;
    ctx.fillStyle = "rgba(0,0,0,0.72)";
    ctx.fillRect(30, cy - 111, canvas.width - 60, 222);
    ctx.strokeStyle = "#fff";
    ctx.lineWidth = 3;
    ctx.strokeRect(30, cy - 111, canvas.width - 60, 222);
    var L = function (base, stagger, seed) {
      return lock0 === undefined ? undefined : { base: base, stagger: stagger, seed: seed, now: now };
    };
    drawPixelText(title, cx, cy - 48, 42 / 7, "#fff", "#000",
      undefined, undefined, L(lock0, 30, 11), 101);
    if (sub) {
      drawPixelText(sub, cx, cy + 3, 12 / 7, "#0ff", "#000", canvas.width - 105,
        undefined, L(lock0 + 80, 15, 12), 102);
    }
    if (hint) {
      var blink = Math.floor(performance.now() / 500) % 2 === 0;
      if (blink || window.__SNAKE_TEST__) drawPixelText(hint, cx, cy + 51, 12 / 7, "#fff", "#000", canvas.width - 105,
        undefined, L(lock0 + 230, 12, 13), 103);
    }
    if (foot) {
      drawPixelText(foot, cx, cy + 87, 12 / 7, "#888", "#000", canvas.width - 105,
        undefined, L(lock0 + 400, 12, 14), 104);
    }
  }
  function drawBorder(now) {
    for (var i = 0; i < borderBits.length; i++) {
      var bit = borderBits[i];
      if (!isInView(bit.x, bit.y)) continue;
      var pos = worldToView(bit.x, bit.y);
      var cx = pos.x + cellSize / 2;
      var cy = pos.y + cellSize / 2;
      var pulse = Math.sin(now / 200 + bit.x * 0.5 + bit.y * 0.3) * 0.5 + 0.5;
      var alpha = 0.4 + pulse * 0.4;
      drawPixelText(bit.char, cx, cy, SZ(18) / 7,
        "rgba(255, 255, 255, " + alpha.toFixed(3) + ")", "rgba(0, 0, 0, 0.9)");
    }
  }
  function drawObstacles() {
    for (var i = 0; i < obstacles.length; i++) {
      var obs = obstacles[i];
      if (!isInView(obs.x, obs.y)) continue;
      var pos = worldToView(obs.x, obs.y);
      var cx = pos.x + cellSize / 2;
      var cy = pos.y + cellSize / 2;
      drawPixelText(obs.char, cx, cy, SZ(16) / 7,
        "rgba(255, 255, 255, 0.5)", "rgba(0, 0, 0, 0.9)");
      ctx.fillStyle = "rgba(255,255,255,0.15)";
      ctx.fillRect(pos.x + SZ(4), pos.y + SZ(4), cellSize - SZ(8), cellSize - SZ(8));
    }
  }
  function drawFood(now, f) {
    var pos = worldToView(f.x, f.y);
    var x = pos.x, y = pos.y;
    var pulse = Math.sin(now / 160) * 3.75;
    var inset = Math.max(3, 8 - pulse);
    var cs = cellSize;
    // The frame stays fully on-screen: near the view edge only the letter
    // shows, so a half-clipped box never hangs off the canvas.
    if (x + inset - 3 >= 0 && y + inset - 3 >= 0 &&
        x + cs - inset + 3 <= canvas.width && y + cs - inset + 3 <= canvas.height) {
      ctx.fillStyle = "#000";
      ctx.fillRect(x + inset + 3, y + inset + 3, cs - inset * 2 - 6, cs - inset * 2 - 6);
      ctx.fillStyle = "#fff";
      ctx.fillRect(x + inset, y + inset, cs - inset * 2, 3);
      ctx.fillRect(x + inset, y + cs - inset - 3, cs - inset * 2, 3);
      ctx.fillRect(x + inset, y + inset, 3, cs - inset * 2);
      ctx.fillRect(x + cs - inset - 3, y + inset, 3, cs - inset * 2);
      if (Math.floor(now / 240) % 2 === 0) {
        ctx.fillStyle = "#fff";
        ctx.fillRect(x + inset - 3, y + inset - 3, 3, 3);
        ctx.fillRect(x + cs - inset, y + cs - inset, 3, 3);
        ctx.fillRect(x + cs - inset, y + inset - 3, 3, 3);
        ctx.fillRect(x + inset - 3, y + cs - inset, 3, 3);
      }
    }
    if (f.char === " ") {
      // The space letter: draw the same dash the body uses so it is visible.
      ctx.fillStyle = "#000";
      ctx.fillRect(x + cs / 2 - 10.5 + 1.5, y + cs / 2 + 7.5 + 1.5, 21, 7.5);
      ctx.fillStyle = "#fff";
      ctx.fillRect(x + cs / 2 - 10.5, y + cs / 2 + 7.5, 21, 7.5);
    } else {
      // Boot-up: the food letter assembles from bits just after its cell does.
      var fch = f.char, fcol = "#fff", fglow = "#fff";
      if (state === "intro") {
        var fdist = Math.max(Math.abs(f.x - snake[0].x), Math.abs(f.y - snake[0].y));
        if (introT < INTRO_MS * 0.3 + (INTRO_MS * 0.7 / 7.5) * fdist + 250) {
          var fh = hash2(f.x * 5 + 3 + Math.floor(now / 120), f.y * 11 + 7);
          fch = fh % 2 === 0 ? "0" : "1";
          fcol = "#bbb";
          fglow = undefined;
        }
      }
      drawPixelText(fch, x + cs / 2, y + cs / 2, SZ(20) / 7, fcol, "#000", 0, fglow);
    }
  }
  /* 8-bit pixel glyphs (5x7 blocks) for ALL canvas text. Lowercase
   * renders as uppercase. Unknown characters advance a blank. */
  var GLYPHS = {
    "A": [".###.", "#...#", "#...#", "#####", "#...#", "#...#", "#...#"],
    "B": ["####.", "#...#", "#...#", "####.", "#...#", "#...#", "####."],
    "C": [".####", "#....", "#....", "#....", "#....", "#....", ".####"],
    "D": ["####.", "#...#", "#...#", "#...#", "#...#", "#...#", "####."],
    "E": ["#####", "#....", "#....", "####.", "#....", "#....", "#####"],
    "F": ["#####", "#....", "#....", "####.", "#....", "#....", "#...."],
    "G": [".####", "#....", "#....", "#.###", "#...#", "#...#", ".###."],
    "H": ["#...#", "#...#", "#...#", "#####", "#...#", "#...#", "#...#"],
    "I": ["#####", "..#..", "..#..", "..#..", "..#..", "..#..", "#####"],
    "J": ["..###", "...#.", "...#.", "...#.", "...#.", "#..#.", ".##.."],
    "K": ["#...#", "#..#.", "#.#..", "##...", "#.#..", "#..#.", "#...#"],
    "L": ["#....", "#....", "#....", "#....", "#....", "#....", "#####"],
    "M": ["#...#", "##.##", "#.#.#", "#.#.#", "#...#", "#...#", "#...#"],
    "N": ["#...#", "##..#", "##..#", "#.#.#", "#..##", "#..##", "#...#"],
    "O": [".###.", "#...#", "#...#", "#...#", "#...#", "#...#", ".###."],
    "P": ["####.", "#...#", "#...#", "####.", "#....", "#....", "#...."],
    "Q": [".###.", "#...#", "#...#", "#...#", "#.#.#", "#..#.", ".##.#"],
    "R": ["####.", "#...#", "#...#", "####.", "#.#..", "#..#.", "#...#"],
    "S": [".###.", "#...#", "#....", ".###.", "....#", "#...#", ".###."],
    "T": ["#####", "..#..", "..#..", "..#..", "..#..", "..#..", "..#.."],
    "U": ["#...#", "#...#", "#...#", "#...#", "#...#", "#...#", ".###."],
    "V": ["#...#", "#...#", "#...#", "#...#", "#...#", ".#.#.", "..#.."],
    "W": ["#...#", "#...#", "#...#", "#.#.#", "#.#.#", "##.##", "#...#"],
    "X": ["#...#", "#...#", ".#.#.", "..#..", ".#.#.", "#...#", "#...#"],
    "Y": ["#...#", "#...#", ".#.#.", "..#..", "..#..", "..#..", "..#.."],
    "Z": ["#####", "....#", "...#.", "..#..", ".#...", "#....", "#####"],
    "0": [".###.", "#...#", "#..##", "#.#.#", "##..#", "#...#", ".###."],
    "1": ["..#..", ".##..", "..#..", "..#..", "..#..", "..#..", ".###."],
    "2": [".###.", "#...#", "....#", "...#.", "..#..", ".#...", "#####"],
    "3": ["####.", "....#", "....#", ".###.", "....#", "....#", "####."],
    "4": ["..#..", ".##..", "#.#..", "#..#.", "#####", "..#..", "..#.."],
    "5": ["#####", "#....", "####.", "....#", "....#", "#...#", ".###."],
    "6": [".###.", "#....", "#....", "####.", "#...#", "#...#", ".###."],
    "7": ["#####", "....#", "...#.", "..#..", ".#...", ".#...", ".#..."],
    "8": [".###.", "#...#", "#...#", ".###.", "#...#", "#...#", ".###."],
    "9": [".###.", "#...#", "#...#", ".####", "....#", "....#", ".###."],
    "!": ["..#..", "..#..", "..#..", "..#..", "..#..", ".....", "..#.."],
    "-": [".....", ".....", ".....", "#####", ".....", ".....", "....."],
    ".": [".....", ".....", ".....", ".....", ".....", ".##..", ".##.."],
    "/": ["....#", "....#", "...#.", "..#..", ".#...", "#....", "#...."],
    "?": [".###.", "#...#", "....#", "...#.", "..#..", ".....", "..#.."],
    "=": [".....", ".....", "#####", ".....", "#####", ".....", "....."],
    "←": [".....", "..#..", ".#...", "#####", ".#...", "..#..", "....."],
    "↑": ["..#..", ".###.", "#####", "..#..", "..#..", "..#..", "..#.."],
    "↓": ["..#..", "..#..", "..#..", "..#..", "#####", ".###.", "..#.."],
    "→": [".....", "..#..", "...#.", "#####", "...#.", "..#..", "....."]
  };
  function glyphBlit(g, x, y, px, color) {
    ctx.fillStyle = color;
    for (var r = 0; r < 7; r++) for (var c = 0; c < 5; c++) {
      if (g[r].charAt(c) === "#") ctx.fillRect(x + c * px, y + r * px, px + 0.5, px + 0.5);
    }
  }
  function drawGlyph(ch, cx, cy, color, shadow, glow) {
    var g = GLYPHS[ch];
    if (!g) return false;
    var px = Math.max(1, cellSize / 8);
    var ox = cx - (5 * px) / 2, oy = cy - (7 * px) / 2;
    var so = Math.max(1, Math.round(cellSize / 24));
    if (glow) { ctx.save(); ctx.shadowColor = glow; ctx.shadowBlur = 12; }
    if (shadow) glyphBlit(g, ox + so, oy + so, px, shadow);
    glyphBlit(g, ox, oy, px, color);
    if (glow) ctx.restore();
    return true;
  }
  // Pixel string, centered on (cx, cy), cap height 7*px. Shrinks to maxW.
  // Pass glow for phosphor bloom on hero text. Pass lock {base, stagger,
  // seed, now} to assemble the string from flickering bits left to right:
  // char i shows 0/1 noise until base + i*stagger, then locks in.
  // Pass flick (a number) and each char shimmers into 0/1 on its own hash
  // cadence — menu and celebration text only, never world text. Off in tests.
  function drawPixelText(str, cx, cy, px, color, shadow, maxW, glow, lock, flick) {
    str = String(str).toUpperCase();
    var n = str.length;
    if (!n) return;
    var w = n * 6 * px - px;
    if (maxW && w > maxW) {
      px *= maxW / w;
      w = n * 6 * px - px;
    }
    var x = cx - w / 2, y = cy - (7 * px) / 2;
    var so = Math.max(0.5, px * 0.3);
    if (glow) { ctx.save(); ctx.shadowColor = glow; ctx.shadowBlur = 10; }
    for (var i = 0; i < n; i++) {
      var c = str.charAt(i);
      var g = GLYPHS[c];
      if (g && lock && lock.now < lock.base + i * lock.stagger) {
        var lh = hash2(lock.seed + i * 31, Math.floor(lock.now / 120));
        c = lh % 2 === 0 ? "0" : "1";
        g = GLYPHS[c];
      } else if (g && flick !== undefined && !window.__SNAKE_TEST__) {
        var fh2 = hash2(flick + i * 29, Math.floor(frameNow / 240));
        if (fh2 % 25 < 1) {
          c = fh2 % 2 === 0 ? "0" : "1";
          g = GLYPHS[c];
        }
      }
      if (g) {
        if (shadow) glyphBlit(g, x + so, y + so, px, shadow);
        glyphBlit(g, x, y, px, color);
      }
      x += 6 * px;
    }
    if (glow) ctx.restore();
  }
  function drawSnake(now) {
    for (var i = snake.length - 1; i >= 1; i--) {
      var seg = snake[i];
      if (!isInView(seg.x, seg.y)) continue;
      var pos = worldToView(seg.x, seg.y);
      var cx = pos.x + cellSize / 2;
      var cy = pos.y + cellSize / 2;
      var ch = TARGET[i];
      if (!ch) continue;
      if (ch === " ") {
        var shade = 1 - i / (snake.length + 1);
        ctx.fillStyle = "rgba(255, 255, 255, " + (0.25 + shade * 0.5).toFixed(3) + ")";
        ctx.fillRect(cx - SZ(7), cy + SZ(5), SZ(14), SZ(5));
        continue;
      }
      var v = Math.round(160 + 95 * (1 - i / (snake.length + 1)));
      drawGlyph(ch.toUpperCase(), cx, cy,
        "rgb(" + v + ", " + v + ", " + v + ")", "rgba(0, 0, 0, 0.95)");
    }
    drawHead(now);
  }
  function drawHead(now) {
    var seg = snake[0];
    if (!isInView(seg.x, seg.y)) return;
    var pos = worldToView(seg.x, seg.y);
    var cx = pos.x + cellSize / 2;
    var cy = pos.y + cellSize / 2;
    drawGlyph("S", cx, cy, "#fff", "#000");
  }

  /* ---------- input: WASD + arrows, human takeover disables bot ---------- */
  var KEYS = {
    ArrowUp: { x: 0, y: -1 }, KeyW: { x: 0, y: -1 },
    ArrowDown: { x: 0, y: 1 }, KeyS: { x: 0, y: 1 },
    ArrowLeft: { x: -1, y: 0 }, KeyA: { x: -1, y: 0 },
    ArrowRight: { x: 1, y: 0 }, KeyD: { x: 1, y: 0 }
  };
  function pressMove(d) {
    if (botEnabled) setBot(false); // human takes over
    if (state === "paused") return;
    if (state !== "playing") start();
    if (!(d.x === -dir.x && d.y === -dir.y)) nextDir = { x: d.x, y: d.y };
  }
  // Touch: swipe to steer (shared with the swipe test hook), tap to start.
  function swipe(x1, y1, x2, y2) {
    var dx = x2 - x1, dy = y2 - y1;
    if (Math.abs(dx) < 24 && Math.abs(dy) < 24) {
      if (state !== "playing") start();
      return;
    }
    if (Math.abs(dx) > Math.abs(dy)) pressMove(dx > 0 ? { x: 1, y: 0 } : { x: -1, y: 0 });
    else pressMove(dy > 0 ? { x: 0, y: 1 } : { x: 0, y: -1 });
  }
  var touchStart = null;
  canvas.addEventListener("touchstart", function (e) {
    ensureAudio();
    var t = e.changedTouches[0];
    touchStart = { x: t.clientX, y: t.clientY };
    if (e.cancelable) e.preventDefault();
  }, { passive: false });
  canvas.addEventListener("touchend", function (e) {
    if (touchStart) {
      var t = e.changedTouches[0];
      swipe(touchStart.x, touchStart.y, t.clientX, t.clientY);
      touchStart = null;
    }
    if (e.cancelable) e.preventDefault();
  }, { passive: false });
  document.addEventListener("keydown", function (e) {
    var d = KEYS[e.code];
    if (d) {
      e.preventDefault();
      pressMove(d);
      return;
    }
    if (e.code === "Space") {
      e.preventDefault();
      if (state === "playing") {
        state = "paused";
        cancelAnimationFrame(raf);
        draw();
      } else if (state === "paused") {
        state = "playing";
        lastTick = performance.now();
        lastFrame = lastTick;
        raf = requestAnimationFrame(loop);
      } else {
        start();
      }
      return;
    }
    if (e.code === "KeyB") { setBot(!botEnabled); if (state !== "playing") start(); return; }
    if (e.code === "KeyM") {
      muted = !muted;
      saveMuted();
      if (!muted) { ensureAudio(); blip(660, 0.06); }
      return;
    }
    if (e.code === "KeyF") { cycleDifficulty(); return; }
    if (e.code === "KeyR" || e.code === "Enter") {
      reset();
      start();
    }
  });

  /* ---------- test + automation API ---------- */
  window.SnakeGame = {
    config: function () {
      return { CELL: CELL, WORLD_COLS: WORLD_COLS, WORLD_ROWS: WORLD_ROWS,
        VIEW_COLS: VIEW_COLS, VIEW_ROWS: VIEW_ROWS, PHRASE: PHRASE, TARGET_ROW: TARGET_ROW };
    },
    snapshot: function () {
      return {
        state: state, score: score, speed: speed, tickMs: tickMs,
        phraseIndex: phraseIndex, botEnabled: botEnabled, deathCause: deathCause,
        snake: snake.map(function (s) { return { x: s.x, y: s.y }; }),
        dir: { x: dir.x, y: dir.y }, nextDir: { x: nextDir.x, y: nextDir.y },
        food: food ? { x: food.x, y: food.y, char: food.char } : null,
        targets: targetPositions.map(function (t) { return { x: t.x, y: t.y, char: t.char }; }),
        celebration: celebrationState, celebrationTimer: celebrationTimer,
        phase: phase2Mode + "/" + phase2Stage + "/" + phase2Stuck,
        cell: Math.round(cellSize * 10) / 10,
        cam: { x: Math.round(cameraX * 100) / 100, y: Math.round(cameraY * 100) / 100 },
        notes: noteLog.length, song: songStep,
        audio: audioCtx ? audioCtx.state : "none",
        stats: { moves: moveCount, deaths: deathCount },
        outline: outlineVisible,
        progress: progressStr(),
        muted: muted,
        difficulty: difficulty,
        pace: Math.max(60, tickMs * paceMult()),
        seed: runSeed,
        particles: particles.length,
        balloons: particles.filter(function (p) { return p.balloon; }).length,
        border: borderBits.map(function (b) { return b.char; }).join(""),
        obstacles: obstacles.map(function (o) { return { x: o.x, y: o.y, char: o.char }; })
      };
    },
    drawAt: function (t) { draw(t === undefined ? performance.now() : t); },
    tickVisual: function (ms) { updateBorder(ms === undefined ? 16 : ms); draw(performance.now()); },
    glyphChars: function () {
      var list = [];
      for (var k in GLYPHS) list.push(k);
      return list.sort().join("");
    },
    setSeed: setSeed, clearSeed: clearSeed,
    setBot: setBot, pressMove: pressMove, cycleDifficulty: cycleDifficulty,
    helpPaints: function () { return helpPaintCount; },
    swipe: swipe,
    toIdle: function () { reset(); endIntro(); },
    beginIntro: function () { reset(); return state; },
    resetForTest: function (seed) {
      seed = seed === undefined ? 1 : seed;
      setSeed(seed);
      runSeed = seed;
      reset();
      endIntro(); // tests start at full size, skipping the cinematic
      state = "playing";
    },
    stepOnce: stepOnce,
    runToCompletion: function (maxSteps) {
      maxSteps = maxSteps || 20000;
      var steps = 0, eaten = 0;
      var lastLen = snake.length;
      while ((state === "playing" || state === "zoomout" || state === "intro") && steps < maxSteps) {
        if (state === "intro") { endIntro(); start(); }
        stepOnce();
        steps++;
        if (snake.length > lastLen) { eaten++; lastLen = snake.length; }
      }
      return { steps: steps, eaten: eaten, state: state };
    },
    finishZoom: finishZoom,
    noteRange: function () {
      var lo = Infinity, hi = -Infinity, types = {}, i, t;
      for (i = 0; i < noteLog.length; i++) {
        if (noteLog[i].f < lo) lo = noteLog[i].f;
        if (noteLog[i].f > hi) hi = noteLog[i].f;
        types[noteLog[i].t] = true;
      }
      var list = [];
      for (t in types) list.push(t);
      return { n: noteLog.length, lo: lo, hi: hi, types: list };
    },
    advanceCelebration: function (ms) {
      if (!celebrationState) return { state: celebrationState, timer: celebrationTimer };
      var t = 0;
      while (celebrationState !== "text" && t < (ms || 20000)) {
        updateCelebration(16, t);
        t += 16;
      }
      drawCelebration(t);
      return { state: celebrationState, timer: celebrationTimer };
    },
    start: start,
    debugPlace: function (spec) {
      if (spec.snake) snake = spec.snake.map(function (s) { return { x: s.x, y: s.y }; });
      if (spec.dir) { dir = { x: spec.dir.x, y: spec.dir.y }; nextDir = { x: spec.dir.x, y: spec.dir.y }; }
      if (spec.food === null) food = null;
      else if (spec.food) food = { x: spec.food.x, y: spec.food.y, char: spec.food.char };
      if (spec.obstacles) obstacles = spec.obstacles.map(function (o) { return { x: o.x, y: o.y, char: o.char || "0" }; });
      if (spec.phraseIndex !== undefined) phraseIndex = spec.phraseIndex;
      if (spec.state) state = spec.state;
      updateCamera();
      draw();
    }
  };

  /* ---------- boot ---------- */
  function queryParam(name) {
    var m = new RegExp("[?&]" + name + "(=([^&]*))?").exec(window.location.search || "");
    return m ? decodeURIComponent(m[2] || "") : null;
  }
  var seedParam = queryParam("seed");
  if (seedParam !== null && seedParam !== "") {
    fixedSeed = parseInt(seedParam, 10) | 0;
  }
  runSeed = fixedSeed !== null ? fixedSeed : ((Math.random() * 1000000000) | 0);
  setSeed(runSeed);
  if (queryParam("bot") === "0") setBot(false);
  if (window.__SNAKE_TEST__) {
    reset(); // idle; the harness drives via window.SnakeGame
  } else if (queryParam("shot") === "play" || queryParam("shot") === "win") {
    setSeed(7);
    reset();
    state = "playing";
    setBot(true);
    if (queryParam("shot") === "play") {
      for (var s = 0; s < 120 && state === "playing"; s++) stepOnce();
      draw(1000);
    } else {
      window.SnakeGame.runToCompletion(20000);
      window.SnakeGame.advanceCelebration(20000);
    }
  } else {
    // reset() opens the pullback intro; postIntro starts the bot or waits.
    reset();
    if (queryParam("bot") === "0") setBot(false);
    lastFrame = performance.now();
    raf = requestAnimationFrame(loop);
  }
  // Scale the whole cabinet down to fit short windows (projectors vary);
  // never scales up, so the pixels stay 1:1 when there is room.
  function fitWindow() {
    if (typeof window.innerWidth !== "number" || !document.body || !document.body.style) return;
    var s = Math.min(1, window.innerWidth / 1080, window.innerHeight / 860);
    if ("zoom" in document.body.style) {
      document.body.style.zoom = s === 1 ? "" : s;
      document.body.style.transform = "";
    } else {
      // No CSS zoom (older Firefox): shrink with transform instead. The
      // body is flex-centered with hidden overflow, so this stays put.
      document.body.style.transform = s === 1 ? "" : "scale(" + s + ")";
    }
  }
  if (typeof window.addEventListener !== "undefined") {
    window.addEventListener("resize", fitWindow);
    fitWindow();
  }
  // Timers run after every definition above, so paints see live glyphs.
  // They shimmer the help labels and repaint static screens so menu 0/1
  // flicker stays alive. Test harnesses stub no timers and assert pixel
  // output, so all of this stays browser-only.
  if (!window.__SNAKE_TEST__ && typeof setInterval !== "undefined") {
    setInterval(paintHelp, 240);
    setInterval(function () {
      if (state === "idle" || state === "over" || state === "paused") {
        updateBorder(240);
        draw();
      }
    }, 240);
  }
})();
