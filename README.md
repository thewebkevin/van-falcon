# 🚐 Van Falcon

Turn the minivan into a starship. Two kid crew stations (iPads), one Mission Control (co-pilot's phone), sound through the car speakers.

## Deploy to Railway

1. Push this folder to a GitHub repo (delete `node_modules` first if present — Railway installs its own).
2. In Railway: **New Project → Deploy from GitHub repo** → pick the repo.
3. Railway auto-detects Node and runs `npm start`. No env vars needed.
4. Under **Settings → Networking**, click **Generate Domain**. That URL is your ship.

Local test first: `npm install && npm start` → open http://localhost:3000 in three browser tabs.

## In the van

| Who | Device | URL |
|---|---|---|
| 6-year-old | iPad | `your-app.up.railway.app/pilot.html` |
| 4-year-old | iPad | `your-app.up.railway.app/gunner.html` |
| Co-pilot | Phone (Bluetooth → car) | `your-app.up.railway.app/gm.html` |

**iPad setup (do once):** open the URL in Safari → Share → **Add to Home Screen**. Launching from the icon gives full-screen, no browser chrome. Guided Access (triple-click side button) stops little fingers from escaping to YouTube.

**Mission Control flow:** connect phone Bluetooth to car → tap **ENABLE** on car-speaker audio → enable GPS → pick Short/Medium/Long trip → let auto-pilot run → tap fun events whenever → **BEGIN FINAL APPROACH** when you see the exit → victory lands as you park.

Kids tap the boarding screen once when they get in (iOS requires a tap before sound plays — it's styled as boarding the ship).

## How the rubber-band mission works

`OPENING (guided launch checklist, ~1.5-2 min) → LOOP (elastic — encounters auto-fire, pacing set by trip length) → FINALE (GM-triggered, fixed ~3-4 min) → DEBRIEF (medals)`

Every step/encounter resolves as a success within its forgiving time cap no matter what — no failure states at ages 4 and 6. Hull dips for drama during LOOP/FINALE (never during the opening checklist) but can't go below 55.

### Station mechanics

Encounters aren't all the same button-mash — each has a `kind` that decides what the crew physically does:

| kind | what happens | used by |
|---|---|---|
| `mash` | tap the flashing control N times | Asteroid Field, TIE Fighters |
| `hold` | press and hold; hold-time accumulates across presses | Nebula Drift |
| `steady` | keep a slider inside a highlighted zone for a stretch of time | Imperial Scan |
| `sequence` | switches light up one at a time — flip them in order | Engine Trouble |
| `coop` | both crew hit their control within the same beat | Reactor Boost |
| `countdown` | cosmetic, no input — just a ticking number | launch-only |

Every resolution fires an `encounter:cleared` event: the station involved gets a "CLEARED!" stamp flash plus a mechanic-specific stinger sound (distinct from the shared success chime on the car speakers), and a small icon trail on the HUD shows encounters cleared so far this trip.

### Opening sequence

`OPENING` used to be a silent 2.5-minute timer with nothing to do. It's now a 5-step guided checklist (`OPENING_STEPS` in `server.js`) that reuses the same mechanics engine as regular encounters — ignite the core (hold), deploy the wings (sequence), calibrate nav (steady), raise shields (hold), then a countdown to liftoff. Each step is always doing something and auto-advances (forgivingly) if ignored, so it never feels stuck.

## Known limits (v1)

- **Medal persistence:** profiles save to `data/profiles.json`, which is wiped on each Railway redeploy. Fine while you iterate; add a Railway **Volume** mounted at `/app/data` (or Postgres) when ranks start mattering to the boys.
- **Single ship:** one family room, no room codes. Anyone with the URL joins your ship — keep the URL private or we add a 4-digit code later.
- **GPS speed** comes from the GM phone's browser; Safari needs location permission and works best with the screen on.

## Ideas already wired for

Encounters and opening steps are both data (`ENCOUNTERS` / `OPENING_STEPS` in `server.js`) — add a new one by adding an object with a `kind`, no new client code needed unless you invent a new mechanic. New missions = new encounter pools + names.
