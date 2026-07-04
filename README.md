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

`OPENING (fixed ~2.5 min) → LOOP (elastic — encounters auto-fire, pacing set by trip length) → FINALE (GM-triggered, fixed ~3-4 min) → DEBRIEF (medals)`

Every encounter resolves as a success within 50s no matter what — no failure states at ages 4 and 6. Hull dips for drama but can't go below 55.

## Known limits (v1)

- **Medal persistence:** profiles save to `data/profiles.json`, which is wiped on each Railway redeploy. Fine while you iterate; add a Railway **Volume** mounted at `/app/data` (or Postgres) when ranks start mattering to the boys.
- **Single ship:** one family room, no room codes. Anyone with the URL joins your ship — keep the URL private or we add a 4-digit code later.
- **GPS speed** comes from the GM phone's browser; Safari needs location permission and works best with the screen on.

## Ideas already wired for

Encounters are data (`ENCOUNTERS` in `server.js`) — add a new one by adding an object, no new client code. New missions = new encounter pools + names.
