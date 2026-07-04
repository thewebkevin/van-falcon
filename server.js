// ============================================================
//  VAN FALCON — family starship server
//  Phases: LOBBY → OPENING → LOOP → FINALE → DEBRIEF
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

// ---------- encounter catalog ----------
// targets: which crew panels light up. taps: combined taps to resolve (scaled by intensity).
// pilotCtl / gunnerCtl: which control on that dashboard flashes.
const ENCOUNTERS = {
  asteroids:    { name: "Asteroid Field",  icon: "☄️", targets: ["pilot", "gunner"], taps: 14, pilotCtl: "stabilizer", gunnerCtl: "fire",     sound: "klaxon" },
  ties:         { name: "TIE Fighters",    icon: "🛸", targets: ["pilot", "gunner"], taps: 16, pilotCtl: "shield",     gunnerCtl: "fire",     sound: "alarm"  },
  engine:       { name: "Engine Trouble",  icon: "🔧", targets: ["gunner"],          taps: 6,  gunnerCtl: "switches",                          sound: "buzz"   },
  scan:         { name: "Imperial Scan",   icon: "📡", targets: ["pilot"],           taps: 8,  pilotCtl: "throttle",                           sound: "sonar"  },
  nebula:       { name: "Nebula Drift",    icon: "🌌", targets: ["pilot"],           taps: 8,  pilotCtl: "stabilizer",                         sound: "sonar"  },
  coop:         { name: "Reactor Boost",   icon: "⚡", targets: ["pilot", "gunner"], taps: 2,  pilotCtl: "boost",      gunnerCtl: "boost",    sound: "power", coop: true },
};
const LOOP_POOL = ["asteroids", "ties", "engine", "scan", "nebula", "coop"];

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
    encounter: null,          // { id, name, icon, targets, tapsNeeded, tapsDone, coopSeen:{} }
    finaleStep: null,         // CHASE | HYPERSPACE | VICTORY
    startedAt: null,
    mph: 0,
    medalsEarned: { pilot: [], gunner: [] },
    stats: { encountersCleared: 0, taps: { pilot: 0, gunner: 0 } },
    lastEncounterId: null,
  };
}
G = freshGame();

let loopTimer = null, encounterTimer = null, phaseTimer = null;
function clearTimers() {
  [loopTimer, encounterTimer, phaseTimer].forEach(t => t && clearTimeout(t));
  loopTimer = encounterTimer = phaseTimer = null;
}

const roles = { gm: null, pilot: null, gunner: null }; // socket ids

function publicState() {
  return {
    phase: G.phase, tripLength: G.tripLength, autopilot: G.autopilot,
    hull: G.hull, encounter: G.encounter, finaleStep: G.finaleStep,
    mph: G.mph, stats: G.stats,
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
  // Opening is fixed-length ritual (~2.5 min): clients run the launch sequence, then loop begins.
  phaseTimer = setTimeout(beginLoop, 150000);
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

function triggerEncounter(id) {
  const def = ENCOUNTERS[id];
  if (!def || G.encounter) return;
  G.lastEncounterId = id;
  G.encounter = {
    id, name: def.name, icon: def.icon, targets: def.targets,
    pilotCtl: def.pilotCtl || null, gunnerCtl: def.gunnerCtl || null,
    coop: !!def.coop,
    tapsNeeded: def.taps, tapsDone: 0, coopSeen: {},
  };
  G.hull = Math.max(55, G.hull - (5 + Math.floor(Math.random() * 10))); // drama, never fatal
  fx(def.sound, "all");
  sync();
  // Forgiving cap: every encounter resolves as a success within 50s no matter what.
  encounterTimer = setTimeout(() => resolveEncounter(), 50000);
}

function resolveEncounter() {
  if (!G.encounter) return;
  if (encounterTimer) { clearTimeout(encounterTimer); encounterTimer = null; }
  G.encounter = null;
  G.stats.encountersCleared++;
  G.hull = Math.min(100, G.hull + 12); // repairs after every win
  fx("success", "all");
  sync();
  if (G.phase === "LOOP") scheduleNext();
  if (G.phase === "FINALE" && G.finaleStep === "CHASE") beginHyperspace();
}

function crewTap(role) {
  if (!G.encounter) return;
  const e = G.encounter;
  if (!e.targets.includes(role)) return;
  G.stats.taps[role]++;
  if (e.coop) {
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
  socket.on("gm:skipOpening", () => beginLoop());
  socket.on("gm:reset", () => { clearTimers(); G = freshGame(); sync(); });
  socket.on("gm:gps", ({ mph }) => {
    G.mph = Math.max(0, Math.round(mph || 0));
    io.emit("speed", { mph: G.mph });
  });

  // Crew inputs
  socket.on("crew:tap", () => crewTap(socket.data.role));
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
