// ============ VAN FALCON shared client ============
// Handles: socket join/reconnect, synthesized sound FX (zero audio files), screen wake lock.
const VF = (() => {
  const socket = io({ reconnection: true, reconnectionDelayMax: 4000 });
  let role = null;
  function join(r) { role = r; socket.emit("join", { role: r }); }
  socket.on("connect", () => { if (role) socket.emit("join", { role }); });

  // ---------- WebAudio synth ----------
  let ctx = null, droneNodes = null;
  function audio() {
    if (!ctx) ctx = new (window.AudioContext || window.webkitAudioContext)();
    if (ctx.state === "suspended") ctx.resume();
    return ctx;
  }
  function tone(freq, dur, { type = "square", vol = 0.15, slide = 0, at = 0 } = {}) {
    const c = audio(), o = c.createOscillator(), g = c.createGain();
    o.type = type; o.frequency.setValueAtTime(freq, c.currentTime + at);
    if (slide) o.frequency.exponentialRampToValueAtTime(Math.max(30, freq + slide), c.currentTime + at + dur);
    g.gain.setValueAtTime(vol, c.currentTime + at);
    g.gain.exponentialRampToValueAtTime(0.001, c.currentTime + at + dur);
    o.connect(g).connect(c.destination);
    o.start(c.currentTime + at); o.stop(c.currentTime + at + dur + 0.05);
  }
  const SFX = {
    pew:     () => tone(900, .18, { type: "sawtooth", slide: -700, vol: .12 }),
    boop:    () => tone(440, .09, { type: "square", vol: .08 }),
    click:   () => tone(220, .05, { type: "square", vol: .06 }),
    klaxon:  () => { for (let i = 0; i < 3; i++) tone(520, .3, { type: "sawtooth", vol: .18, at: i * .45, slide: -180 }); },
    alarm:   () => { for (let i = 0; i < 4; i++) tone(i % 2 ? 700 : 500, .2, { type: "square", vol: .15, at: i * .25 }); },
    buzz:    () => tone(110, .8, { type: "sawtooth", vol: .14, slide: -40 }),
    sonar:   () => { tone(1100, .5, { type: "sine", vol: .12, slide: -100 }); tone(1100, .5, { type: "sine", vol: .07, slide: -100, at: .8 }); },
    power:   () => tone(180, 1.1, { type: "sawtooth", vol: .14, slide: 700 }),
    charge:  () => { for (let i = 0; i < 6; i++) tone(300 + i * 140, .18, { type: "square", vol: .12, at: i * .18 }); },
    success: () => { [523, 659, 784, 1047].forEach((f, i) => tone(f, .22, { type: "triangle", vol: .16, at: i * .13 })); },
    boss:    () => { [98, 98, 92, 98].forEach((f, i) => tone(f, .4, { type: "sawtooth", vol: .2, at: i * .5 })); },
    launch:  () => { tone(70, 2.2, { type: "sawtooth", vol: .18, slide: 260 }); SFX.charge(); },
    calm:    () => { [784, 659, 523].forEach((f, i) => tone(f, .3, { type: "sine", vol: .1, at: i * .2 })); },
    victory: () => { [523, 523, 523, 659, 784, 1047, 784, 1047].forEach((f, i) => tone(f, .25, { type: "triangle", vol: .18, at: i * .18 })); },
    // per-mechanic "you did it" stingers — personal reward chime on the station that just cleared something
    lockin:  () => { tone(180, .14, { type: "square", vol: .16 }); tone(260, .18, { type: "triangle", vol: .16, at: .12 }); },
    lockon:  () => { tone(700, .12, { type: "sine", vol: .15 }); tone(1000, .16, { type: "sine", vol: .15, at: .1 }); },
    unlock:  () => { [440, 554, 659, 880].forEach((f, i) => tone(f, .14, { type: "triangle", vol: .14, at: i * .09 })); },
    drift:   () => { tone(300, .9, { type: "sine", vol: .1, slide: -150 }); tone(450, .7, { type: "sine", vol: .08, slide: -120, at: .3 }); },
  };
  function play(name) { if (SFX[name]) SFX[name](); }

  // Ambient engine drone (GM/car speakers) — two detuned saws through a lowpass.
  function droneStart() {
    if (droneNodes) return;
    const c = audio(), g = c.createGain(), f = c.createBiquadFilter();
    f.type = "lowpass"; f.frequency.value = 160; g.gain.value = 0.05;
    const os = [55, 55.7].map(fr => { const o = c.createOscillator(); o.type = "sawtooth"; o.frequency.value = fr; o.connect(f); o.start(); return o; });
    f.connect(g).connect(c.destination);
    droneNodes = { os, g };
  }
  function droneStop() { if (!droneNodes) return; droneNodes.g.gain.linearRampToValueAtTime(0, audio().currentTime + 1); setTimeout(() => { droneNodes.os.forEach(o => o.stop()); droneNodes = null; }, 1200); }

  // ---------- wake lock (iPad stays on mid-hyperspace) ----------
  async function wakeLock() {
    try {
      let lock = await navigator.wakeLock?.request("screen");
      document.addEventListener("visibilitychange", async () => {
        if (document.visibilityState === "visible") lock = await navigator.wakeLock?.request("screen");
      });
    } catch (e) { /* older iPadOS: no-op */ }
  }

  return { socket, join, play, droneStart, droneStop, wakeLock, audio };
})();
