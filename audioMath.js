/*
 * audioMath.js: pure helper functions for the DSP, live sound and post tools.
 * No DOM access here, so every function can be tested on its own.
 * Works as a browser global (window.AudioMath) and as a CommonJS module.
 */
(function (root) {
  "use strict";

  /* ---------- Basics ---------- */

  /** Speed of sound in dry air, m/s, at a temperature in °C. */
  function speedOfSound(tempC) {
    return 331.3 * Math.sqrt(1 + tempC / 273.15);
  }

  function msToSamples(ms, fs) { return (ms * fs) / 1000; }
  function samplesToMs(samples, fs) { return (samples * 1000) / fs; }

  /** Time for sound to cover a distance, in ms. */
  function distanceToMs(meters, c) { return (meters / c) * 1000; }

  var M_TO_FT = 3.28084;

  /* ---------- Live sound ---------- */

  /**
   * Delay for a fill or delay speaker so it lines up with the mains at a listener.
   * opts: { mainDist, fillDist (m), tempC, haasMs, fs }
   */
  function delayAlignment(opts) {
    var c = speedOfSound(opts.tempC);
    var path = opts.mainDist - opts.fillDist;
    var acousticMs = distanceToMs(path, c);
    var totalMs = acousticMs + opts.haasMs;
    return {
      c: c,
      pathDiff: path,
      pathDiffFt: path * M_TO_FT,
      acousticMs: acousticMs,
      totalMs: totalMs,
      samples: Math.round(msToSamples(totalMs, opts.fs))
    };
  }

  /**
   * Comb filtering from two mics picking up one source at different distances.
   * opts: { distA, distB (m), tempC, fs }
   */
  function combFilter(opts) {
    var c = speedOfSound(opts.tempC);
    var path = Math.abs(opts.distB - opts.distA);
    var t = path / c; // seconds
    var notches = [];
    if (t > 0) {
      for (var k = 0; k < 6; k++) notches.push((2 * k + 1) / (2 * t));
    }
    return {
      c: c,
      pathDiff: path,
      delayMs: t * 1000,
      samples: Math.round(msToSamples(t * 1000, opts.fs)),
      firstNotchHz: t > 0 ? 1 / (2 * t) : Infinity,
      spacingHz: t > 0 ? 1 / t : Infinity,
      notches: notches
    };
  }

  var NOTE_VALUES = [
    ["1/1", 4], ["1/2", 2], ["1/4", 1], ["1/8", 0.5], ["1/16", 0.25], ["1/32", 0.125]
  ];

  /** Tempo-synced delay times for straight, dotted and triplet note values. */
  function tempoDelays(bpm, fs) {
    var quarter = 60000 / bpm;
    return NOTE_VALUES.map(function (n) {
      var straight = quarter * n[1];
      return {
        note: n[0],
        straightMs: straight,
        dottedMs: straight * 1.5,
        tripletMs: (straight * 2) / 3,
        straightSamples: Math.round(msToSamples(straight, fs)),
        hz: 1000 / straight
      };
    });
  }

  /* ---------- Post ---------- */

  /** Frame rates: nominal frames counted per timecode second, and the real rate. */
  var FRAME_RATES = {
    "23.976": { nominal: 24, rate: 24000 / 1001 },
    "24": { nominal: 24, rate: 24 },
    "25": { nominal: 25, rate: 25 },
    "29.97": { nominal: 30, rate: 30000 / 1001 },
    "30": { nominal: 30, rate: 30 },
    "50": { nominal: 50, rate: 50 },
    "59.94": { nominal: 60, rate: 60000 / 1001 },
    "60": { nominal: 60, rate: 60 }
  };

  function samplesPerFrame(fs, fpsKey) { return fs / FRAME_RATES[fpsKey].rate; }

  /** Parse HH:MM:SS:FF (":" ";" or "." as separators). Returns null if invalid. */
  function parseTimecode(tc, fpsKey) {
    var fr = FRAME_RATES[fpsKey];
    var m = /^\s*(\d{1,2})[:;.](\d{1,2})[:;.](\d{1,2})[:;.](\d{1,3})\s*$/.exec(tc || "");
    if (!m || !fr) return null;
    var h = +m[1], mi = +m[2], s = +m[3], f = +m[4];
    if (mi > 59 || s > 59 || f >= fr.nominal) return null;
    return { h: h, m: mi, s: s, f: f };
  }

  /** Non-drop-frame timecode to a sample position. */
  function timecodeToSamples(tc, fpsKey, fs) {
    var p = parseTimecode(tc, fpsKey);
    if (!p) return null;
    var fr = FRAME_RATES[fpsKey];
    var frames = ((p.h * 60 + p.m) * 60 + p.s) * fr.nominal + p.f;
    var seconds = frames / fr.rate;
    return { frames: frames, seconds: seconds, samples: seconds * fs };
  }

  function pad(n, w) { n = String(n); while (n.length < w) n = "0" + n; return n; }

  /** Sample position to non-drop-frame timecode, plus samples left over inside the frame. */
  function samplesToTimecode(samples, fpsKey, fs) {
    var fr = FRAME_RATES[fpsKey];
    if (!fr || !(samples >= 0) || !(fs > 0)) return null;
    var frames = Math.floor((samples / fs) * fr.rate + 1e-9);
    var ff = frames % fr.nominal;
    var total = Math.floor(frames / fr.nominal);
    var tc = pad(Math.floor(total / 3600), 2) + ":" + pad(Math.floor(total / 60) % 60, 2) + ":" +
      pad(total % 60, 2) + ":" + pad(ff, fr.nominal > 99 ? 3 : 2);
    return { timecode: tc, frames: frames, remainder: samples - (frames * fs) / fr.rate };
  }

  /** Latency of one audio buffer, in ms. */
  function bufferLatency(bufferSize, fs) {
    var one = samplesToMs(bufferSize, fs);
    return { oneWayMs: one, roundTripMs: one * 2 };
  }

  /** Size of uncompressed PCM audio, in bytes. */
  function pcmBytes(fs, bits, channels, seconds) {
    return fs * (bits / 8) * channels * seconds;
  }

  var AudioMath = {
    speedOfSound: speedOfSound,
    msToSamples: msToSamples,
    samplesToMs: samplesToMs,
    distanceToMs: distanceToMs,
    delayAlignment: delayAlignment,
    combFilter: combFilter,
    tempoDelays: tempoDelays,
    FRAME_RATES: FRAME_RATES,
    samplesPerFrame: samplesPerFrame,
    parseTimecode: parseTimecode,
    timecodeToSamples: timecodeToSamples,
    samplesToTimecode: samplesToTimecode,
    bufferLatency: bufferLatency,
    pcmBytes: pcmBytes,
    M_TO_FT: M_TO_FT
  };

  if (typeof module === "object" && module.exports) module.exports = AudioMath;
  else root.AudioMath = AudioMath;
})(typeof window !== "undefined" ? window : this);
