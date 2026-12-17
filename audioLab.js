/*
 * audioLab.js: load audio files and hear what gain, drive and clipping do to them.
 * Everything runs in the browser with the Web Audio API; files never leave the device.
 *
 * Signal chain:
 *   file → trim → drive → [clipper at ceiling] → output → speakers   (processed)
 *   file → speakers                                                  (bypass)
 * Meters read the signal going into the clipper and the signal you hear.
 */
(function (root) {
  "use strict";
  var A = root.AudioMath, K = root.Knobs;
  var panel, ctx = null, N = null, tracks = [], cur = -1, src = null;
  var playing = false, t0 = 0, off = 0, bypass = false, raf = 0, lastFrame = 0;
  var clipUntil = 0, clipEvents = 0, wasOver = false, cols = null, lastCeil = null;
  var MAX_BYTES = 250 * 1024 * 1024;

  function $(s) { return panel.querySelector(s); }
  function lin(d) { return Math.pow(10, d / 20); }
  function dB(x) { return 20 * Math.log10(x); }
  function num(id) { var v = parseFloat($("#" + id).value); return isFinite(v) ? v : 0; }
  function f(x, d) {
    if (!isFinite(x)) return x > 0 ? "+∞" : "−∞";
    return x.toFixed(d == null ? 1 : d).replace("-", "−");
  }
  function tm(s) { s = Math.max(0, (s || 0) + 0.01); var m = Math.floor(s / 60), r = Math.floor(s % 60); return m + ":" + (r < 10 ? "0" : "") + r; }
  function esc(s) { return String(s).replace(/[&<>"]/g, function (c) { return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]; }); }
  function cell(v, l, h) { return '<div class="cell' + (h ? " hero" : "") + '"><b>' + v + "</b><span>" + l + "</span></div>"; }
  function field(id, l, v) { return '<div><label for="' + id + '">' + l + '</label><input id="' + id + '" type="number" step="any" value="' + v + '"></div>'; }
  function settings() {
    var drive = num("alDrive");
    return { trim: num("alTrim"), drive: drive, ceil: Math.min(0, num("alCeil")), out: num("alOut") - ($("#alMatch").checked ? drive : 0) };
  }

  /* ---------- Markup ---------- */
  function meterRow(id, label, led) {
    return '<div class="mrow"><span class="mlab">' + label + '</span><div class="mtr" id="' + id + '"><div class="mrms"></div><div class="mpk"></div><div class="mhold"></div>' +
      (led ? '<div class="mceil"></div>' : "") + '</div><span class="mval" id="' + id + 'V">−∞</span>' +
      (led ? '<span class="led" id="alLed">CLIP</span>' : "<span></span>") + "</div>";
  }
  function render() {
    var ticks = [-60, -48, -36, -24, -12, -6, 0, 6].map(function (d) {
      return '<span style="left:' + pct(d) + '%">' + (d > 0 ? "+" : "") + d + "</span>";
    }).join("");
    panel.innerHTML =
      '<div class="drop" id="alDrop">' +
      '<input type="file" id="alFile" accept="audio/*,.wav,.mp3,.m4a,.aac,.flac,.aif,.aiff,.ogg,.opus" multiple class="vh">' +
      '<label for="alFile" class="dropbtn">Add audio files</label>' +
      "<p>or drop them here. WAV, MP3, AAC/M4A and FLAC work in every current browser.</p>" +
      '<p class="small">Files are decoded in your browser and never leave your device.</p></div>' +
      '<div class="tracks" id="alTracks"></div><p class="verdict" id="alMsg" role="status"></p>' +
      '<div id="alMain" hidden>' +
      '<div class="transport"><button type="button" class="tbtn play" id="alPlay">Play</button>' +
      '<button type="button" class="tbtn" id="alBy" aria-pressed="false">Bypass</button>' +
      '<label class="chk"><input type="checkbox" id="alLoop" checked> Loop</label>' +
      '<span class="ttime" id="alTime">0:00 / 0:00</span></div>' +
      '<canvas id="alWave" class="alwave" role="img" aria-label="Waveform of the track. Tap to jump to a point."></canvas>' +
      '<div class="legend">Red marks what the current settings push past the clip ceiling. Tap or click the waveform to jump there.</div>' +
      "<h2>Processing</h2>" +
      '<div class="row">' + field("alTrim", "Input trim (dB)", 0) + field("alDrive", "Drive (dB)", 0) + field("alCeil", "Clip ceiling (dBFS)", 0) + field("alOut", "Output (dB)", 0) + "</div>" +
      '<label class="chk"><input type="checkbox" id="alMatch" checked> Level-match output (turn output down by the drive amount)</label>' +
      "<h2>Meters</h2>" +
      '<div class="meters">' + meterRow("mPre", "Into clipper", true) + meterRow("mPost", "You hear", false) +
      '<div class="mrow mscale-row"><span></span><div class="mscale">' + ticks + "</div><span></span><span></span></div></div>" +
      '<div class="legend">Bar: peak. Dark band: RMS. Line: peak hold. Red marker: clip ceiling. The clip light counts how often the signal hits the ceiling.</div>' +
      "<h2>Track analysis</h2>" +
      '<div class="out" id="alStats"></div><p class="verdict" id="alVer"></p>' +
      '<p class="note">Sample peak is the highest single sample; RMS is the average level (a full-scale sine reads −3 dBFS). Crest factor is the gap between them: dynamic acoustic recordings are often 15 dB or more, loud modern masters 8 dB or less. Level-match keeps the loudness about the same when you add drive, so you hear the distortion rather than just a louder track; use Bypass to compare with the original.</p>' +
      "</div>";
  }

  /* ---------- Audio graph ---------- */
  function ensureCtx() {
    if (ctx) return ctx;
    var AC = root.AudioContext || root.webkitAudioContext;
    if (!AC) throw new Error("This browser has no Web Audio support.");
    ctx = new AC();
    try { if (navigator.audioSession) navigator.audioSession.type = "playback"; } catch (e) { /* older Safari */ }
    function g() { return ctx.createGain(); }
    function an() { var a = ctx.createAnalyser(); a.fftSize = 2048; return a; }
    N = { trim: g(), drive: g(), clip: ctx.createWaveShaper(), out: g(), wet: g(), dry: g(), master: g(), sink: g(),
      preSplit: ctx.createChannelSplitter(2), postSplit: ctx.createChannelSplitter(2), pre: [an(), an()], post: [an(), an()] };
    N.sink.gain.value = 0;
    N.trim.connect(N.drive); N.drive.connect(N.clip); N.clip.connect(N.out); N.out.connect(N.wet); N.wet.connect(N.master);
    N.dry.connect(N.master); N.master.connect(ctx.destination);
    N.drive.connect(N.preSplit); N.master.connect(N.postSplit);
    [0, 1].forEach(function (i) {
      N.preSplit.connect(N.pre[i], i); N.postSplit.connect(N.post[i], i);
      N.pre[i].connect(N.sink); N.post[i].connect(N.sink);
    });
    N.sink.connect(ctx.destination);
    apply(true);
    return ctx;
  }
  function ramp(p, v, now) {
    if (now) { p.value = v; return; }
    p.setTargetAtTime(v, ctx.currentTime, 0.015);
  }
  function apply(now) {
    if (!ctx) return;
    var s = settings();
    ramp(N.trim.gain, lin(s.trim), now); ramp(N.drive.gain, lin(s.drive), now); ramp(N.out.gain, lin(s.out), now);
    ramp(N.wet.gain, bypass ? 0 : 1, now); ramp(N.dry.gain, bypass ? 1 : 0, now);
    if (s.ceil !== lastCeil) { N.clip.curve = A.clipCurve(lin(s.ceil)); lastCeil = s.ceil; }
  }

  /* ---------- Loading ---------- */
  function decode(ab) {
    return new Promise(function (res, rej) {
      var p = ctx.decodeAudioData(ab, res, rej);
      if (p && p.then) p.then(res, rej);
    });
  }
  function msg(t, cls) { var m = $("#alMsg"); m.textContent = t || ""; m.className = "verdict " + (cls || ""); }
  function addFiles(list) {
    try { ensureCtx(); } catch (e) { msg(e.message, "bd"); return; }
    var files = Array.prototype.slice.call(list || []);
    var chain = Promise.resolve(), added = 0, failed = [];
    files.forEach(function (file) {
      chain = chain.then(function () {
        if (file.size > MAX_BYTES) { failed.push(file.name + " (over 250 MB)"); return; }
        msg("Decoding " + file.name + "…");
        return file.arrayBuffer().then(decode).then(function (buf) {
          return new Promise(function (res) {
            setTimeout(function () {
              var chs = [];
              for (var c = 0; c < buf.numberOfChannels; c++) chs.push(buf.getChannelData(c));
              tracks.push({ name: file.name, buf: buf, stats: A.analyzeChannels(chs) });
              added++;
              res();
            }, 20);
          });
        }).catch(function () { failed.push(file.name); });
      });
    });
    chain.then(function () {
      if (added) select(tracks.length - added); // show the first new track
      var t = failed.length ? "Couldn't open " + failed.join(", ") + ". Try WAV or MP3." : "";
      msg(t, failed.length ? "wn" : "");
      drawTracks();
    });
  }

  function drawTracks() {
    $("#alTracks").innerHTML = tracks.map(function (t, i) {
      return '<div class="trk' + (i === cur ? " on" : "") + '"><button type="button" class="tsel" data-sel="' + i + '" aria-pressed="' + (i === cur) + '"><span class="tname">' + esc(t.name) +
        '</span><span class="tdur">' + tm(t.buf.duration) + '</span></button><button type="button" class="tdel" data-del="' + i + '" aria-label="Remove ' + esc(t.name) + '">✕</button></div>';
    }).join("");
  }

  function select(i) {
    stop();
    cur = i; off = 0; cols = null;
    $("#alMain").hidden = cur < 0;
    drawTracks();
    if (cur < 0) return;
    resetMeters();
    update();
  }

  function remove(i) {
    if (i === cur) { stop(); cur = -1; }
    tracks.splice(i, 1);
    if (cur > i) cur--;
    if (cur < 0 && tracks.length) cur = 0;
    select(cur);
  }

  /* ---------- Transport ---------- */
  function position() {
    if (cur < 0) return 0;
    var d = tracks[cur].buf.duration;
    if (!playing) return off;
    var p = off + ctx.currentTime - t0;
    return src && src.loop ? p % d : Math.min(p, d);
  }
  function stopSource() {
    if (!src) return;
    src.onended = null;
    try { src.stop(); } catch (e) { /* already stopped */ }
    src.disconnect(); src = null;
  }
  function play() {
    if (cur < 0) return;
    ensureCtx();
    if (ctx.state === "suspended") ctx.resume();
    stopSource();
    var t = tracks[cur], s = ctx.createBufferSource();
    s.buffer = t.buf;
    s.loop = $("#alLoop").checked;
    s.connect(N.trim); s.connect(N.dry);
    s.onended = function () { if (src === s) { playing = false; src = null; off = 0; transport(); } };
    if (off >= t.buf.duration) off = 0;
    t0 = ctx.currentTime;
    s.start(0, off);
    src = s; playing = true;
    transport(); loop();
  }
  function pause() { off = position(); stopSource(); playing = false; transport(); }
  function stop() { stopSource(); playing = false; off = 0; if (panel) transport(); }
  function seek(p) { off = Math.max(0, p); if (playing) play(); else { drawWave(); transport(); } }

  function transport() {
    var b = $("#alPlay"), by = $("#alBy");
    if (!b) return;
    b.textContent = playing ? "Pause" : "Play";
    b.setAttribute("aria-label", playing ? "Pause" : "Play");
    by.setAttribute("aria-pressed", bypass);
    by.textContent = bypass ? "Bypass on" : "Bypass";
    if (cur >= 0) $("#alTime").textContent = tm(position()) + " / " + tm(tracks[cur].buf.duration);
  }

  /* ---------- Waveform ---------- */
  function buildCols(w) {
    var b = tracks[cur].buf, n = b.length, out = new Float32Array(w), chs = [];
    for (var c = 0; c < b.numberOfChannels; c++) chs.push(b.getChannelData(c));
    for (var x = 0; x < w; x++) {
      var a = Math.floor(x * n / w), e = Math.floor((x + 1) * n / w), m = 0;
      for (var k = 0; k < chs.length; k++) {
        var d = chs[k];
        for (var i = a; i < e; i++) { var v = d[i] < 0 ? -d[i] : d[i]; if (v > m) m = v; }
      }
      out[x] = m;
    }
    return { w: w, v: out };
  }
  function drawWave() {
    var cv = $("#alWave");
    if (!cv || cur < 0) return;
    var w = cv.clientWidth, h = cv.clientHeight;
    if (!w) return;
    var dpr = root.devicePixelRatio || 1;
    if (cv.width !== Math.round(w * dpr) || cv.height !== Math.round(h * dpr)) { cv.width = Math.round(w * dpr); cv.height = Math.round(h * dpr); }
    if (!cols || cols.w !== Math.round(w)) cols = buildCols(Math.round(w));
    var c = cv.getContext("2d"), cs = getComputedStyle(panel);
    var acc = cs.getPropertyValue("--acc").trim() || "#2563eb", line = cs.getPropertyValue("--line").trim(), ink = cs.getPropertyValue("--ink").trim();
    c.setTransform(dpr, 0, 0, dpr, 0, 0);
    c.clearRect(0, 0, w, h);
    var s = settings(), mid = h / 2, H = h / 2 - 6;
    var thr = bypass ? Infinity : lin(s.ceil) / lin(s.trim + s.drive); // ceiling in the file's own units
    var scale = Math.max(1, Math.min(thr, 1.05));
    c.strokeStyle = line; c.lineWidth = 1;
    c.beginPath(); c.moveTo(0, mid); c.lineTo(w, mid); c.stroke();
    for (var x = 0; x < cols.w; x++) {
      var a = cols.v[x] / scale, t = thr / scale, ok = Math.min(a, t);
      c.fillStyle = acc;
      c.fillRect(x, mid - ok * H, 1, Math.max(1, ok * 2 * H));
      if (a > t) {
        c.fillStyle = "#dc2626";
        c.fillRect(x, mid - a * H, 1, (a - t) * H);
        c.fillRect(x, mid + t * H, 1, (a - t) * H);
      }
    }
    if (thr < scale * 1.001) {
      c.strokeStyle = "#dc2626"; c.setLineDash([5, 4]); c.beginPath();
      var y = (thr / scale) * H;
      c.moveTo(0, mid - y); c.lineTo(w, mid - y); c.moveTo(0, mid + y); c.lineTo(w, mid + y); c.stroke(); c.setLineDash([]);
    }
    var px = position() / tracks[cur].buf.duration * w;
    c.strokeStyle = ink; c.lineWidth = 2; c.beginPath(); c.moveTo(px, 0); c.lineTo(px, h); c.stroke();
  }

  /* ---------- Meters ---------- */
  var M = { pre: null, post: null }, tbuf = new Float32Array(2048);
  function pct(d) { return Math.max(0, Math.min(100, (d + 60) / 66 * 100)); }
  function resetMeters() {
    M.pre = { pk: -120, rms: -120, hold: -120, holdT: 0 }; M.post = { pk: -120, rms: -120, hold: -120, holdT: 0 };
    clipEvents = 0; clipUntil = 0; wasOver = false;
    paintMeter("mPre", M.pre); paintMeter("mPost", M.post); led(0);
  }
  function readMeter(ans, m, dt, now) {
    var pk = 0, sum = 0, n = 0;
    ans.forEach(function (an) {
      an.getFloatTimeDomainData(tbuf);
      for (var i = 0; i < tbuf.length; i++) { var v = tbuf[i], a = v < 0 ? -v : v; if (a > pk) pk = a; sum += v * v; }
      n += tbuf.length;
    });
    var p = pk > 0 ? dB(pk) : -120, r = sum > 0 ? 10 * Math.log10(sum / n) : -120;
    m.pk = p >= m.pk ? p : Math.max(p, m.pk - dt * 26);
    m.rms = r >= m.rms ? m.rms + (r - m.rms) * Math.min(1, dt * 10) : Math.max(r, m.rms - dt * 18);
    if (p >= m.hold || now - m.holdT > 1.5) { m.hold = p; m.holdT = now; }
    return p;
  }
  function paintMeter(id, m) {
    var el = $("#" + id); if (!el) return;
    el.querySelector(".mpk").style.width = (100 - pct(m.pk)) + "%"; // dark cover over the unlit part of the scale
    el.querySelector(".mrms").style.width = pct(m.rms) + "%";
    el.querySelector(".mhold").style.left = "calc(" + pct(m.hold) + "% - 1px)";
    el.classList.toggle("over", m.pk > settings().ceil + 0.05 && id === "mPre");
    $("#" + id + "V").textContent = m.hold <= -119 ? "−∞" : f(m.hold, 1);
    var ce = el.querySelector(".mceil"); if (ce) ce.style.left = "calc(" + pct(settings().ceil) + "% - 1px)";
  }
  function led(on) {
    var l = $("#alLed"); if (!l) return;
    l.classList.toggle("on", !!on);
    l.textContent = clipEvents ? "CLIP " + clipEvents : "CLIP";
  }
  function loop() {
    if (raf) return;
    lastFrame = performance.now();
    raf = requestAnimationFrame(function step(ts) {
      var dt = Math.min(0.1, (ts - lastFrame) / 1000); lastFrame = ts;
      var now = ts / 1000;
      if (ctx && cur >= 0) {
        var pre = readMeter(N.pre, M.pre, dt, now);
        readMeter(N.post, M.post, dt, now);
        var over = playing && !bypass && pre > settings().ceil + 0.05;
        if (over && !wasOver) clipEvents++;
        wasOver = over;
        if (over) clipUntil = now + 0.8;
        paintMeter("mPre", M.pre); paintMeter("mPost", M.post); led(now < clipUntil);
        drawWave(); transport();
      }
      var quiet = M.pre.pk < -100 && M.post.pk < -100;
      if (playing || !quiet) raf = requestAnimationFrame(step); else raf = 0;
    });
  }

  /* ---------- Analysis ---------- */
  function update() {
    apply();
    if (cur < 0) return;
    var t = tracks[cur], st = t.stats, s = settings(), g = s.trim + s.drive;
    var into = st.peakDb + g, over = into - s.ceil, frac = A.fractionAbove(st, s.ceil - g);
    var b = t.buf;
    $("#alStats").innerHTML =
      cell(f(st.peakDb, 1) + " dBFS", "Sample peak in the file", 1) +
      cell(f(st.rmsDb, 1) + " dBFS", "RMS level") +
      cell(f(st.crestDb, 1) + " dB", "Crest factor (peak to RMS)") +
      cell(f(-st.peakDb, 1) + " dB", "Headroom in the file") +
      cell(f(into, 1) + " dBFS", "Peak into the clipper") +
      cell((frac * 100 < 0.01 && frac > 0 ? "< 0.01" : f(frac * 100, frac * 100 < 1 ? 2 : 1)) + " %", "Samples clipped by your settings") +
      cell(st.fullScale.toLocaleString("en-US"), "Samples already at full scale") +
      cell(tm(b.duration) + " · " + (b.numberOfChannels === 1 ? "mono" : b.numberOfChannels === 2 ? "stereo" : b.numberOfChannels + " ch") + " · " + f(b.sampleRate / 1000, 1) + " kHz", "Length, channels, decoded rate");
    var v = $("#alVer");
    if (bypass) { v.textContent = "Bypass is on: you're hearing the file as it is."; v.className = "verdict"; }
    else if (over > 0.05) { v.textContent = "Clipping: peaks hit the ceiling by " + f(over, 1) + " dB, and about " + f(frac * 100, frac * 100 < 1 ? 2 : 1) + "% of samples are flattened. Lower the trim or drive by " + f(over, 1) + " dB to stay clean."; v.className = "verdict bd"; }
    else if (over > -1) { v.textContent = "Right at the edge: less than 1 dB of headroom below the ceiling."; v.className = "verdict wn"; }
    else { v.textContent = "Clean: " + f(-over, 1) + " dB of headroom below the ceiling."; v.className = "verdict ok"; }
    if (st.fullScale > 10 && !bypass) v.textContent += " The file itself already has " + st.fullScale.toLocaleString("en-US") + " samples at full scale, so it was probably clipped or hard-limited when it was made.";
    drawWave(); paintMeter("mPre", M.pre || { pk: -120, rms: -120, hold: -120 });
  }

  /* ---------- Wiring ---------- */
  function init(el) {
    panel = el;
    render();
    resetMeters();
    var fileIn = $("#alFile"), drop = $("#alDrop");
    fileIn.addEventListener("change", function () { addFiles(fileIn.files); fileIn.value = ""; });
    ["dragenter", "dragover"].forEach(function (t) { drop.addEventListener(t, function (e) { e.preventDefault(); drop.classList.add("hover"); }); });
    ["dragleave", "drop"].forEach(function (t) { drop.addEventListener(t, function () { drop.classList.remove("hover"); }); });
    drop.addEventListener("drop", function (e) { e.preventDefault(); if (e.dataTransfer) addFiles(e.dataTransfer.files); });
    $("#alTracks").addEventListener("click", function (e) {
      var b = e.target.closest("button"); if (!b) return;
      if (b.dataset.sel != null) select(+b.dataset.sel);
      else if (b.dataset.del != null) remove(+b.dataset.del);
    });
    $("#alPlay").addEventListener("click", function () { playing ? pause() : play(); });
    $("#alBy").addEventListener("click", function () { bypass = !bypass; transport(); update(); });
    $("#alLoop").addEventListener("change", function () { if (src) src.loop = $("#alLoop").checked; });
    $("#alMatch").addEventListener("change", update);
    ["alTrim", "alDrive", "alCeil", "alOut"].forEach(function (id) { $("#" + id).addEventListener("input", update); });
    $("#alWave").addEventListener("pointerdown", function (e) {
      if (cur < 0) return;
      var r = e.currentTarget.getBoundingClientRect();
      seek((e.clientX - r.left) / r.width * tracks[cur].buf.duration);
    });
    var cfg = function (min, max, unit) { var o = { min: min, max: max, step: 0.5, unit: unit, reset: 0 }; return function () { return o; }; };
    if (K) {
      K.attach($("#alTrim"), cfg(-24, 24, "dB"));
      K.attach($("#alDrive"), cfg(0, 36, "dB"));
      K.attach($("#alCeil"), cfg(-24, 0, "dBFS"));
      K.attach($("#alOut"), cfg(-30, 12, "dB"));
    }
    root.addEventListener("resize", function () { cols = null; drawWave(); });
  }

  root.AudioLab = { init: init, onShow: function () { cols = null; drawWave(); }, _state: function () { return { tracks: tracks.length, cur: cur, playing: playing, bypass: bypass, clipEvents: clipEvents, ctx: ctx && ctx.state }; } };
})(window);
