/*
 * knobs.js: rotary knobs and channel faders that drive ordinary <input type="number"> fields.
 * The number field stays the source of truth: the control writes to it and fires "input",
 * and redraws itself whenever any field on the page changes.
 *
 * Knobs.attach(input, cfgFn)  cfgFn() returns
 *   { min, max, log?, step?, type?: "knob"|"fader", unit?, reset?, ticks?: [values] }
 *
 * Drag up or right to increase (hold Shift for fine moves). Double-click or double-tap to reset.
 * Focused controls also take the arrow keys, Page Up/Down, Home/End, and the mouse wheel.
 */
(function (root) {
  "use strict";
  var NS = "http://www.w3.org/2000/svg", list = [], queued = false;

  function clamp(x, a, b) { return Math.max(a, Math.min(b, x)); }
  function toP(c, v) {
    if (!isFinite(v)) return 0;
    if (c.log) return clamp(Math.log(Math.max(v, c.min) / c.min) / Math.log(c.max / c.min), 0, 1);
    return clamp((v - c.min) / (c.max - c.min), 0, 1);
  }
  function fromP(c, p) {
    var v = c.log ? c.min * Math.pow(c.max / c.min, p) : c.min + p * (c.max - c.min);
    v = c.step ? Math.round(v / c.step) * c.step : Number(v.toPrecision(3));
    return parseFloat(v.toFixed(6));
  }
  function bipolar(c) { return !c.log && c.min < 0 && c.max > 0; }

  /* ---------- Knob drawing ---------- */
  function pt(r, a) {
    var t = (a - 90) * Math.PI / 180;
    return (40 + r * Math.cos(t)).toFixed(2) + " " + (40 + r * Math.sin(t)).toFixed(2);
  }
  function arc(r, a0, a1) {
    if (a1 < a0) { var t = a0; a0 = a1; a1 = t; }
    if (a1 - a0 < 0.01) a1 = a0 + 0.01;
    return "M" + pt(r, a0) + " A" + r + " " + r + " 0 " + (a1 - a0 > 180 ? 1 : 0) + " 1 " + pt(r, a1);
  }
  function el(tag, attrs, parent) {
    var e = document.createElementNS(NS, tag);
    for (var k in attrs) e.setAttribute(k, attrs[k]);
    if (parent) parent.appendChild(e);
    return e;
  }
  var defsDone = false;
  function defs() {
    if (defsDone) return; defsDone = true;
    var s = el("svg", { width: 0, height: 0, "aria-hidden": "true", style: "position:absolute" });
    var g = el("radialGradient", { id: "knobGrad", cx: "38%", cy: "30%", r: "75%" }, el("defs", {}, s));
    el("stop", { offset: "0", "stop-color": "#5d6780" }, g);
    el("stop", { offset: "0.55", "stop-color": "#262c3b" }, g);
    el("stop", { offset: "1", "stop-color": "#11141d" }, g);
    document.body.appendChild(s);
  }
  function buildKnob() {
    defs();
    var s = el("svg", { viewBox: "0 0 80 80", class: "knob" });
    for (var i = 0; i <= 10; i++) {
      var a = -135 + i * 27, t = (a - 90) * Math.PI / 180;
      el("line", { x1: 40 + 36 * Math.cos(t), y1: 40 + 36 * Math.sin(t), x2: 40 + 39 * Math.cos(t), y2: 40 + 39 * Math.sin(t), class: "ktick" }, s);
    }
    el("path", { d: arc(32, -135, 135), class: "ktrack" }, s);
    var val = el("path", { class: "kval" }, s);
    el("circle", { cx: 40, cy: 40, r: 25, fill: "url(#knobGrad)", class: "kbody" }, s);
    el("circle", { cx: 40, cy: 40, r: 19, class: "kgrip" }, s);
    var ptr = el("line", { x1: 40, y1: 32, x2: 40, y2: 18, class: "kptr" }, s);
    return { node: s, draw: function (c, p) {
      var a = -135 + p * 270, a0 = bipolar(c) ? -135 + toP(c, 0) * 270 : -135;
      val.setAttribute("d", arc(32, a0, a));
      ptr.setAttribute("transform", "rotate(" + a.toFixed(2) + " 40 40)");
    } };
  }

  /* ---------- Fader drawing ---------- */
  function buildFader(c) {
    var f = document.createElement("div"); f.className = "fader";
    var tr = document.createElement("div"); tr.className = "ftrack";
    var fill = document.createElement("div"); fill.className = "ffill"; tr.appendChild(fill);
    var cap = document.createElement("div"); cap.className = "fcap";
    var sc = document.createElement("div"); sc.className = "fscale"; sc.setAttribute("aria-hidden", "true");
    (c.ticks || []).forEach(function (v) {
      var t = document.createElement("span"); t.textContent = (v > 0 ? "+" : "") + v;
      t.style.bottom = "calc(12px + (100% - 24px) * " + toP(c, v).toFixed(4) + ")";
      if (v === 0) t.className = "zero";
      sc.appendChild(t);
    });
    f.appendChild(tr); f.appendChild(sc); f.appendChild(cap);
    return { node: f, sens: function () { return Math.max(60, tr.clientHeight); }, draw: function (c, p) {
      var z = bipolar(c) ? toP(c, 0) : 0;
      cap.style.bottom = "calc(12px + (100% - 24px) * " + p.toFixed(4) + " - 13px)";
      fill.style.bottom = (Math.min(z, p) * 100).toFixed(2) + "%";
      fill.style.height = (Math.abs(p - z) * 100).toFixed(2) + "%";
    } };
  }

  /* ---------- Behaviour ---------- */
  function attach(input, cfgFn) {
    if (input.dataset.knob) return;
    input.dataset.knob = "1";
    var c0 = cfgFn(), isFader = c0.type === "fader";
    var ui = isFader ? buildFader(c0) : buildKnob();
    var ctl = ui.node;
    ctl.setAttribute("role", "slider");
    ctl.setAttribute("tabindex", "0");
    var lab = input.id && document.querySelector('label[for="' + input.id + '"]');
    ctl.setAttribute("aria-label", lab ? lab.textContent : "Value");
    input.parentNode.insertBefore(ctl, input);
    input.parentNode.classList.add(isFader ? "fadered" : "knobbed");

    var item = { input: input, ctl: ctl, cfg: cfgFn, ui: ui };
    list.push(item);

    function set(p) {
      var v = fromP(cfgFn(), clamp(p, 0, 1));
      if (String(v) === input.value) return;
      input.value = v;
      input.dispatchEvent(new Event("input", { bubbles: true }));
    }
    function current() { return toP(cfgFn(), parseFloat(input.value)); }
    function reset() {
      var c = cfgFn(), v = c.reset != null ? c.reset : parseFloat(input.defaultValue);
      if (isFinite(v)) { input.value = v; input.dispatchEvent(new Event("input", { bubbles: true })); }
    }

    var drag = null, lastTap = 0;
    ctl.addEventListener("pointerdown", function (e) {
      if (input.readOnly || e.button > 0) return;
      e.preventDefault();
      ctl.focus({ preventScroll: true });
      ctl.setPointerCapture(e.pointerId);
      drag = { x: e.clientX, y: e.clientY, p: current(), moved: false };
      ctl.classList.add("active");
    });
    ctl.addEventListener("pointermove", function (e) {
      if (!drag) return;
      var dx = e.clientX - drag.x, dy = e.clientY - drag.y;
      if (!drag.moved && Math.abs(dx) + Math.abs(dy) < 3) return;
      drag.moved = true;
      var sens = isFader ? ui.sens() : 300, fine = e.shiftKey ? 0.2 : 1;
      set(drag.p + ((isFader ? 0 : dx) - dy) / sens * fine);
    });
    function end() {
      if (!drag) return;
      ctl.classList.remove("active");
      if (!drag.moved) {
        var now = Date.now();
        if (now - lastTap < 350) { reset(); lastTap = 0; } else lastTap = now;
      }
      drag = null;
    }
    ctl.addEventListener("pointerup", end);
    ctl.addEventListener("pointercancel", end);
    ctl.addEventListener("keydown", function (e) {
      if (input.readOnly) return;
      var d = { ArrowUp: 1, ArrowRight: 1, ArrowDown: -1, ArrowLeft: -1, PageUp: 10, PageDown: -10 }[e.key];
      if (e.key === "Home") { set(0); e.preventDefault(); return; }
      if (e.key === "End") { set(1); e.preventDefault(); return; }
      if (!d) return;
      e.preventDefault();
      var c = cfgFn();
      if (c.step && !c.log) {
        // Linear controls move by whole steps (Shift: one step; otherwise at least 1% of the range).
        var unit = e.shiftKey ? c.step : Math.max(c.step, Math.round((c.max - c.min) / 100 / c.step) * c.step);
        var v = parseFloat(input.value) || 0, n = clamp(v + d * unit, c.min, c.max);
        input.value = parseFloat(n.toFixed(6));
        input.dispatchEvent(new Event("input", { bubbles: true }));
      } else set(current() + d * (e.shiftKey ? 0.002 : 0.01));
    });
    ctl.addEventListener("wheel", function (e) {
      if (document.activeElement !== ctl || input.readOnly) return;
      e.preventDefault();
      set(current() - e.deltaY / 1500);
    }, { passive: false });
    draw(item);
  }

  function draw(it) {
    var c = it.cfg(), v = parseFloat(it.input.value), p = toP(c, v), ro = it.input.readOnly;
    it.ui.draw(c, p);
    it.ctl.classList.toggle("ro", ro);
    it.ctl.setAttribute("aria-readonly", ro ? "true" : "false");
    it.ctl.setAttribute("aria-valuemin", c.min);
    it.ctl.setAttribute("aria-valuemax", c.max);
    it.ctl.setAttribute("aria-valuenow", isFinite(v) ? v : c.min);
    it.ctl.setAttribute("aria-valuetext", isFinite(v) ? v + (c.unit ? " " + c.unit : "") : "empty");
    it.ctl.title = ro ? "Calculated value" : "Drag to adjust. Double-click to reset.";
  }

  function sync() {
    if (queued) return;
    queued = true;
    requestAnimationFrame(function () {
      queued = false;
      list = list.filter(function (it) { return document.body.contains(it.input); });
      list.forEach(draw);
    });
  }
  ["input", "change", "click"].forEach(function (t) { document.addEventListener(t, sync); });

  root.Knobs = { attach: attach, sync: sync };
})(window);
