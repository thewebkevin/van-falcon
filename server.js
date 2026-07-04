// ============================================================
//  VAN FALCON — family starship server
//  Phases: LOBBY → OPENING (guided checklist) → LOOP → FINALE → DEBRIEF
// ============================================================
const path = require("path");
const fs = require("fs");
const express = require("express");
const http = require("http");
const { Server } = require("socket.io");

const app = express();
const server = http.createServer(app);
const io = new Server(server);
app.use(express.static(path.join(__dirname, "public")));

const PORT = process.env.PORT || 3000;

// ---------- persistent pilot profiles (medals / ranks) ----------
const DATA_FILE = path.join(__dirname, "data", "profiles.json");
const RANKS = ["Cadet", "Ensign", "Pilot", "Ace", "Commander", "Captain", "Legend"];
let profiles = { pilot: blankProfile(), gunner: blankProfile() };
function blankProfile() { return { missions: 0, medals: [] }; }
try { profiles = Object.assign(profiles, JSON.parse(fs.readFileSync(DATA_FILE, "utf8"))); } catch (e) {}
function saveProfiles() {
  try { fs.writeFileSync(DATA_FILE, JSON.stringify(profiles, null, 2)); } catch (e) {}
}
function rankFor(missions) { return RANKS[Math.min(RANKS.length - 1, Math.floor(missions / 3))]; }

// ---------- station mechanics ----------
// Every encounter/step has a `kind` that decides what the crew must physically do:
//   mash     — tap the flashing control N times (asteroids-style, unchanged)
//   hold     — press and hold the control; hold-time accumulates across presses
//   steady   — keep a slider inside a highlighted zone for a stretch of time
//   sequence — a set of switches light up one at a time, flip them in order
//   coop     — both crew hit their control within the same beat
//   countdown— cosmetic, no input, just a ticking number before it auto-resolves
function shuffledIndices(n) {
  const arr = Array.from({ length: n }, (_, i) => i);
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

// ---------- encounter catalog ----------
// targets: which crew panels light up. pilotCtl / gunnerCtl: which control on that dashboard flashes.
const ENCOUNTERS = {
  asteroids: { name: "Asteroid Field",  icon: "☄️", targets: ["pilot", "gunner"], kind: "mash",     taps: 14, pilotCtl: "stabilizer", gunnerCtl: "fire",     sound: "klaxon" },
  ties:      { name: "TIE Fighters",    icon: "🛸", targets: ["pilot", "gunner"], kind: "mash",     taps: 16, pilotCtl: "shield",     gunnerCtl: "fire",     sound: "alarm"  },
  engine:    { name: "Engine Trouble",  icon: "🔧", targets: ["gunner"],          kind: "sequence", gunnerCtl: "switches", seqLen: 2, timeout: 40000,        sound: "buzz"   },
  scan:      { name: "Imperial Scan",   icon: "📡", targets: ["pilot"],           kind: "steady",   pilotCtl: "throttle", steadyMs: 2500, zoneMin: 55, zoneMax: 85, timeout: 45000, sound: "sonar" },
  nebula:    { name: "Nebula Drift",    icon: "🌌", targets: ["pilot"],           kind: "hold",     pilotCtl: "stabilizer", holdMs: 1800, timeout: 40000,      sound: "drift"  },
  coop:      { name: "Reactor Boost",   icon: "⚡", targets: ["pilot", "gunner"], kind: "coop",     taps: 2,  pilotCtl: "boost",      gunnerCtl: "boost",    sound: "power"  },
};
const LOOP_POOL = ["asteroids", "ties", "engine", "scan", "nebula", "coop"];

// ---------- opening checklist (replaces the old silent 2.5min timer) ----------
// Same mechanics engine as encounters — each step must be cleared (or times out) before the next fires.
const OPENING_STEPS = [
  { id: "core",      name: "Ignite Power Core",        icon: "🔋", targets: ["gunner"],          kind: "hold",     gunnerCtl: "boost",    holdMs: 1200, timeout: 18000, sound: "power" },
  { id: "wings",     name: "Deploy Wing Panels",        icon: "🪽", targets: ["gunner"],          kind: "sequence", gunnerCtl: "switches", seq: [0, 1, 2], timeout: 20000, sound: "click" },
  { id: "nav",       name: "Calibrate Nav Computer",    icon: "🧭", targets: ["pilot"],           kind: "steady",   pilotCtl: "throttle",  steadyMs: 2000, zoneMin: 40, zoneMax: 70, timeout: 22000, sound: "sonar" },
  { id: "shields",   name: "Raise Deflector Shields",   icon: "🛡️", targets: ["pilot"],           kind: "hold",     pilotCtl: "shield",    holdMs: 1200, timeout: 18000, sound: "power" },
  { id: "countdown", name: "Countdown To Launch",       icon: "🚀", targets: ["pilot", "gunner"], kind: "countdown", timeout: 10000,       sound: "charge" },
];

// Pacing per trip length: gap between encounters shrinks from start→end (rubber-band middle).
const PACING = {
  short:  { gapStart: 25000, gapEnd: 12000, ramp: 8 * 60000 },
  medium: { gapStart: 40000, gapEnd: 18000, ramp: 20 * 60000 },
  long:   { gapStart: 60000, gapEnd: 22000, ramp: 40 * 60000 },
};

// ---------- game state (single family room) ----------
let G;
function freshGame() {
  return {
    phase: "LOBBY",           // LOBBY | OPENING | LOOP | FINALE | DEBRIEF
    tripLength: "medium",
    autopilot: true,
    hull: 100,
    encounter: null,          // { id, name, icon, kind, targets, ...kind-specific fields }
    openingStep: 0,
    finaleStep: null,         // CHASE | HYPERSPACE | VICTORY
    startedAt: null,
    mph: 0,
    medalsEarned: { pilot: [], gunner: [] },
    stats: { encountersCleared: 0, taps: { pilot: 0, gunner: 0 } },
    clearedLog: [],           // icons of recently cleared encounters, for the HUD trail
    lastEncounterId: null,
  };
}
G = freshGame();

let loopTimer = null, encounterTimer = null, phaseTimer = null, encounterTicker = null;
function clearEncounterTicker() { if (encounterTicker) { clearInterval(encounterTicker); encounterTicker = null; } }
function clearTimers() {
  [loopTimer, encounterTimer, phaseTimer].forEach(t => t && clearTimeout(t));
  loopTimer = encounterTimer = phaseTimer = null;
  clearEncounterTicker();
}

const roles = { gm: null, pilot: null, gunner: null }; // socket ids

function publicState() {
  return {
    phase: G.phase, tripLength: G.tripLength, autopilot: G.autopilot,
    hull: G.hull, encounter: G.encounter, finaleStep: G.finaleStep,
    openingStep: G.openingStep, openingTotal: OPENING_STEPS.length,
    mph: G.mph, stats: G.stats, clearedLog: G.clearedLog,
    crew: { pilot: !!roles.pilot, gunner: !!roles.gunner, gm: !!roles.gm },
    profiles: {
      pilot: { ...profiles.pilot, rank: rankFor(profiles.pilot.missions) },
      gunner: { ...profiles.gunner, rank: rankFor(profiles.gunner.missions) },
    },
    medalsEarned: G.medalsEarned,
  };
}
function sync() { io.emit("state", publicState()); }
function fx(sound, target = "gm") { io.emit("fx", { sound, target }); }

// ---------- mission flow ----------
function startMission(tripLength) {
  clearTimers();
  G = freshGame();
  G.tripLength = PACING[tripLength] ? tripLength : "medium";
  G.phase = "OPENING";
  G.startedAt = Date.now();
  fx("launch", "all");
  sync();
  // Brief beat after the launch fanfare, then the guided checklist begins.
  phaseTimer = setTimeout(() => triggerEncounterDef(OPENING_STEPS[0]), 1800);
}

function advanceOpening() {
  G.openingStep++;
  sync();
  phaseTimer = setTimeout(() => {
    if (G.phase !== "OPENING") return;
    if (G.openingStep < OPENING_STEPS.length) triggerEncounterDef(OPENING_STEPS[G.openingStep]);
    else beginLoop();
  }, 1100);
}

function beginLoop() {
  if (G.phase !== "OPENING") return;
  G.phase = "LOOP";
  sync();
  scheduleNext(8000); // first encounter comes quickly so the loop announces itself
}

function currentGap() {
  const p = PACING[G.tripLength];
  const t = Math.min(1, (Date.now() - G.startedAt) / p.ramp);
  return Math.round(p.gapStart + (p.gapEnd - p.gapStart) * t);
}

function scheduleNext(overrideMs) {
  if (loopTimer) clearTimeout(loopTimer);
  if (!G.autopilot || G.phase !== "LOOP") return;
  loopTimer = setTimeout(() => {
    if (G.phase === "LOOP" && !G.encounter) triggerEncounter(pickEncounter());
    else scheduleNext();
  }, overrideMs || currentGap());
}

function pickEncounter() {
  const pool = LOOP_POOL.filter(id => id !== G.lastEncounterId);
  return pool[Math.floor(Math.random() * pool.length)];
}

// ---------- encounter engine (shared by OPENING steps and LOOP/FINALE encounters) ----------
function buildEncounterState(def) {
  const kind = def.kind || "mash";
  const e = {
    id: def.id || null, name: def.name, icon: def.icon,
    targets: def.targets, pilotCtl: def.pilotCtl || null, gunnerCtl: def.gunnerCtl || null,
    kind, coop: kind === "coop",
    at: Date.now(), timeout: def.timeout || 50000,
  };
  if (kind === "mash" || kind === "coop") { e.tapsNeeded = def.taps; e.tapsDone = 0; e.coopSeen = {}; }
  if (kind === "hold") { e.holdTarget = def.holdMs; e.holdDone = 0; e.holding = {}; }
  if (kind === "steady") { e.steadyTarget = def.steadyMs; e.inZoneMs = 0; e.zoneMin = def.zoneMin; e.zoneMax = def.zoneMax; e.lastValue = null; }
  if (kind === "sequence") { e.seq = def.seq || shuffledIndices(3).slice(0, def.seqLen || 2); e.seqPos = 0; }
  return e;
}

function triggerEncounterDef(def) {
  if (!def || G.encounter) return;
  G.lastEncounterId = def.id || G.lastEncounterId;
  G.encounter = buildEncounterState(def);
  if (G.phase !== "OPENING") G.hull = Math.max(55, G.hull - (5 + Math.floor(Math.random() * 10))); // drama, never fatal
  fx(def.sound, "all");
  sync();
  clearEncounterTicker();
  if (G.encounter.kind === "hold" || G.encounter.kind === "steady") encounterTicker = setInterval(tickEncounter, 250);
  // Forgiving cap: every step/encounter resolves as a success no matter what.
  encounterTimer = setTimeout(resolveEncounter, G.encounter.timeout);
}

function triggerEncounter(id) {
  const def = ENCOUNTERS[id];
  if (!def) return;
  triggerEncounterDef({ ...def, id });
}

function tickEncounter() {
  const e = G.encounter;
  if (!e) return;
  const TICK = 250;
  if (e.kind === "hold") {
    let progressed = false;
    e.targets.forEach(r => { if (e.holding[r]) { e.holdDone += TICK; progressed = true; } });
    if (progressed) {
      io.emit("encounter:progress", { pct: Math.min(100, Math.round((e.holdDone / e.holdTarget) * 100)) });
      if (e.holdDone >= e.holdTarget) resolveEncounter();
    }
  } else if (e.kind === "steady") {
    if (e.lastValue != null && e.lastValue >= e.zoneMin && e.lastValue <= e.zoneMax) {
      e.inZoneMs += TICK;
      io.emit("encounter:progress", { pct: Math.min(100, Math.round((e.inZoneMs / e.steadyTarget) * 100)) });
      if (e.inZoneMs >= e.steadyTarget) resolveEncounter();
    }
  }
}

function resolveEncounter() {
  if (!G.encounter) return;
  const cleared = G.encounter;
  if (encounterTimer) { clearTimeout(encounterTimer); encounterTimer = null; }
  clearEncounterTicker();
  G.encounter = null;
  const isRealEncounter = G.phase === "LOOP" || (G.phase === "FINALE" && G.finaleStep === "CHASE");
  if (isRealEncounter) {
    G.stats.encountersCleared++;
    G.hull = Math.min(100, G.hull + 12); // repairs after every win
    G.clearedLog.push(cleared.icon);
    if (G.clearedLog.length > 6) G.clearedLog.shift();
  }
  io.emit("encounter:cleared", { id: cleared.id, name: cleared.name, icon: cleared.icon, kind: cleared.kind, targets: cleared.targets });
  fx("success", "all");
  sync();
  if (G.phase === "OPENING") return advanceOpening();
  if (G.phase === "LOOP") scheduleNext();
  if (G.phase === "FINALE" && G.finaleStep === "CHASE") beginHyperspace();
}

function crewTap(role) {
  const e = G.encounter;
  if (!e || !e.targets.includes(role)) return;
  if (e.kind !== "mash" && e.kind !== "coop") return;
  G.stats.taps[role]++;
  if (e.kind === "coop") {
    e.coopSeen[role] = Date.now();
    const other = role === "pilot" ? "gunner" : "pilot";
    // forgiving co-op: both pressed within 4s of each other (or solo crew member counts alone)
    const solo = !roles[other];
    if (solo || (e.coopSeen[other] && Math.abs(e.coopSeen[role] - e.coopSeen[other]) < 4000)) {
      return resolveEncounter();
    }
    io.emit("encounter:progress", { pct: 50, waitingFor: other });
    return;
  }
  e.tapsDone++;
  io.emit("encounter:progress", { pct: Math.min(100, Math.round((e.tapsDone / e.tapsNeeded) * 100)) });
  if (e.tapsDone >= e.tapsNeeded) resolveEncounter();
}

function crewHold(role, down) {
  const e = G.encounter;
  if (!e || e.kind !== "hold" || !e.targets.includes(role)) return;
  e.holding[role] = !!down;
}

function crewSteady(role, value) {
  const e = G.encounter;
  if (!e || e.kind !== "steady" || !e.targets.includes(role)) return;
  e.lastValue = Math.max(0, Math.min(100, Number(value) || 0));
}

function crewSequence(role, index) {
  const e = G.encounter;
  if (!e || e.kind !== "sequence" || !e.targets.includes(role)) return;
  if (e.seq[e.seqPos] === index) {
    e.seqPos++;
    io.emit("encounter:progress", { pct: Math.round((e.seqPos / e.seq.length) * 100) });
    if (e.seqPos >= e.seq.length) resolveEncounter();
  }
}

// ---------- finale ----------
function beginFinale() {
  clearTimers();
  if (G.encounter) { G.encounter = null; }
  G.phase = "FINALE";
  G.finaleStep = "CHASE";
  fx("boss", "all");
  sync();
  // Boss chase = one intense combined encounter
  triggerEncounter("ties");
  if (G.encounter) { G.encounter.name = "Boss Chase!"; G.encounter.icon = "💀"; G.encounter.tapsNeeded = 24; sync(); }
}

function beginHyperspace() {
  G.finaleStep = "HYPERSPACE";
  fx("charge", "all");
  sync();
  // Pilot pulls the hyperspace lever (crew:hyperspace) — or it auto-fires after 45s. Always succeeds.
  phaseTimer = setTimeout(victory, 45000);
}

function victory() {
  if (G.phase !== "FINALE") return;
  clearTimers();
  G.finaleStep = "VICTORY";
  fx("victory", "all");
  sync();
  phaseTimer = setTimeout(debrief, 12000);
}

function debrief() {
  G.phase = "DEBRIEF";
  // Award medals — everyone earns something, every trip.
  const award = (role, medal) => {
    G.medalsEarned[role].push(medal);
    profiles[role].missions++;
    profiles[role].medals.push(medal);
  };
  award("pilot", G.stats.taps.pilot >= G.stats.taps.gunner ? "🥇 Star Navigator" : "🛡️ Shield Master");
  award("gunner", G.stats.taps.gunner >= G.stats.taps.pilot ? "🥇 Sharpshooter" : "🔧 Chief Engineer");
  if (G.stats.encountersCleared >= 8) { award("pilot", "🌟 Long Hauler"); award("gunner", "🌟 Long Hauler"); }
  saveProfiles();
  sync();
}

// ---------- sockets ----------
io.on("connection", (socket) => {
  socket.on("join", ({ role }) => {
    if (!["gm", "pilot", "gunner"].includes(role)) return;
    roles[role] = socket.id;
    socket.data.role = role;
    sync();
  });

  // GM controls
  socket.on("gm:start", ({ tripLength }) => startMission(tripLength));
  socket.on("gm:event", ({ type }) => {
    if (type === "calm") { // everything settles down
      if (encounterTimer) clearTimeout(encounterTimer);
      clearEncounterTicker();
      G.encounter = null; if (loopTimer) clearTimeout(loopTimer);
      fx("calm", "all"); sync();
      if (G.autopilot && G.phase === "LOOP") scheduleNext(90000); // long breather
      return;
    }
    if (G.phase === "LOOP" && ENCOUNTERS[type]) {
      if (G.encounter) resolveEncounter();
      triggerEncounter(type);
    }
  });
  socket.on("gm:autopilot", ({ on }) => {
    G.autopilot = !!on;
    if (G.autopilot && G.phase === "LOOP" && !G.encounter) scheduleNext();
    if (!G.autopilot && loopTimer) clearTimeout(loopTimer);
    sync();
  });
  socket.on("gm:finale", () => { if (["OPENING", "LOOP"].includes(G.phase)) beginFinale(); });
  socket.on("gm:skipOpening", () => {
    if (G.phase !== "OPENING") return;
    clearTimers();
    G.encounter = null;
    beginLoop();
  });
  socket.on("gm:reset", () => { clearTimers(); G = freshGame(); sync(); });
  socket.on("gm:gps", ({ mph }) => {
    G.mph = Math.max(0, Math.round(mph || 0));
    io.emit("speed", { mph: G.mph });
  });

  // Crew inputs
  socket.on("crew:tap", () => crewTap(socket.data.role));
  socket.on("crew:hold", ({ down }) => crewHold(socket.data.role, down));
  socket.on("crew:steady", ({ value }) => crewSteady(socket.data.role, value));
  socket.on("crew:sequence", ({ index }) => crewSequence(socket.data.role, index));
  socket.on("crew:hyperspace", () => {
    if (G.phase === "FINALE" && G.finaleStep === "HYPERSPACE") victory();
  });
  socket.on("crew:fx", ({ sound }) => fx(sound, "gm")); // cosmetic taps echo on car speakers

  socket.on("disconnect", () => {
    const r = socket.data.role;
    if (r && roles[r] === socket.id) { roles[r] = null; sync(); }
  });

  socket.emit("state", publicState());
});

server.listen(PORT, () => console.log(`Van Falcon flying on :${PORT}`));
