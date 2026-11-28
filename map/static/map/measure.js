// MeasureTool -- "Measure": draw a line, circle, rectangle or freehand shape
// on the map and read off its length / area in metres.
//
// Opened from the Tools tab (tools.js) or the search bar. It lives in the
// right tool dock like every other tool (panels.js), and keeps its
// measurements in memory while closed, so reopening it brings them back.
//
// Every gesture runs on pointer events on the map container, so one code path
// serves mouse, pen and touch:
//   Line      -- click to add vertices; double-click / Enter / clicking the
//                last vertex finishes, clicking the FIRST vertex closes it
//                into a polygon (which then also has an area). Panning with
//                a drag keeps working, because a drag is never a click.
//   Circle    -- drag centre -> edge, or click the centre then the edge.
//   Rectangle -- drag corner -> corner, or click both corners.
//   Freehand  -- hold and draw; ending near the start closes the shape.
// The three drag shapes need the left-drag, so the map's own drag-to-pan is
// off while one is armed -- hold Space to pan meanwhile (see onKeyDown).
//
// The world -> map projection is one uniform scale with no rotation (see
// network.js and rust_parser/core/src/mapdata/geometry.rs), so lengths and
// areas are computed in map pixels and scaled once at the end.

var MeasureTool = {};

(function() {
  "use strict";

  var el = UI.el;

  // ---- Scale -----------------------------------------------------------------
  // Same constants as network.js / editor.js.
  var SCALE = 22.887;
  var DESCALE = 20;
  var TO_HIGHRES = 8192 / (36864 / DESCALE - 4096 / DESCALE); // 5
  var METERS_PER_PIXEL = 1 / ((1 / SCALE / DESCALE) * TO_HIGHRES * 100); // ~0.9155 m
  var FOUNDATION_M = 8; // A standard foundation is 8 m x 8 m -- the unit players actually plan in.

  // ---- Look ------------------------------------------------------------------
  // Lime: not used by anything else on the map (network cyan, find-item
  // pink, editor amber, category colours), so a measurement never reads as
  // part of the save. Dark casing underneath for contrast on pale ground.
  var COLOR = "#c8ff3d";
  var CASING = "#16200a";
  var WEIGHT = 2.5;
  var CASING_WEIGHT = 5.5;
  var CLICK_SLOP_PX = 5;       // Pointer travel under this is a click, not a drag.
  var CLOSE_SNAP_PX = 12;      // Near the first vertex / start point -> close the shape.
  var FREEHAND_STEP_PX = 3;    // Minimum screen travel between freehand samples.
  var DOUBLE_CLICK_MS = 500;
  var PANE = "measurePane";

  var SHAPES = {
    line: {
      label: "Line",
      hint: "Click to add points. Double-click, Enter, Esc or Finish line keeps the line as it is; click the first point instead to close it into an area. Backspace removes the last point, Shift snaps to 45°.",
      dragShape: false,
    },
    circle: {
      label: "Circle",
      hint: "Drag from the centre outwards — or click the centre, then the edge. Hold Space to pan.",
      dragShape: true,
    },
    rect: {
      label: "Rectangle",
      hint: "Drag from corner to corner — or click two corners. Shift makes a square. Hold Space to pan.",
      dragShape: true,
    },
    freehand: {
      label: "Freehand",
      hint: "Hold and draw. Finish near where you started to close the shape and measure its area. Hold Space to pan.",
      dragShape: true,
    },
  };

  // ---- State -----------------------------------------------------------------

  var open = false;
  var armed = false;
  var shape = "line";
  var draft = null;        // In-progress shape (see the gesture handlers).
  var down = null;         // {x, y, id} screen position of the current press.
  var measurements = [];   // {id, kind, name, geom, layers: [], label}
  var counters = { line: 0, circle: 0, rect: 0, freehand: 0 };
  var nextId = 1;
  var spaceHeld = false;
  var shiftHeld = false;
  var lastCursor = null;   // Last pointer position in map px, for re-rendering on Shift.
  var saved = null;        // The map handlers' enabled state before arming.
  var lastLineFinish = null; // {time, p} of the click that finished the last line.

  var dom = null;
  var group = null;        // Finished measurements.
  var draftGroup = null;   // The in-progress shape + its live label.
  var liveLabel = null;

  // ---- Geometry ----------------------------------------------------------------

  function dist(a, b) {
    return Math.hypot(b.x - a.x, b.y - a.y);
  }

  function pathLength(pts, closed) {
    var total = 0;
    for (var i = 1; i < pts.length; i++) {
      total += dist(pts[i - 1], pts[i]);
    }
    if (closed && pts.length > 2) {
      total += dist(pts[pts.length - 1], pts[0]);
    }
    return total;
  }

  function polygonArea(pts) {
    var sum = 0;
    for (var i = 0, j = pts.length - 1; i < pts.length; j = i++) {
      sum += (pts[j].x * pts[i].y) - (pts[i].x * pts[j].y);
    }
    return Math.abs(sum) / 2;
  }

  // Area-weighted centroid -- where a closed shape's label sits. Falls back
  // to the vertex mean for a degenerate (zero-area) polygon.
  function centroid(pts) {
    var a = 0, cx = 0, cy = 0;
    for (var i = 0, j = pts.length - 1; i < pts.length; j = i++) {
      var f = pts[j].x * pts[i].y - pts[i].x * pts[j].y;
      a += f;
      cx += (pts[j].x + pts[i].x) * f;
      cy += (pts[j].y + pts[i].y) * f;
    }
    if (Math.abs(a) < 1e-9) {
      var sx = 0, sy = 0;
      pts.forEach(function(p) { sx += p.x; sy += p.y; });
      return { x: sx / pts.length, y: sy / pts.length };
    }
    return { x: cx / (3 * a), y: cy / (3 * a) };
  }

  function rectCorners(a, b) {
    return [{ x: a.x, y: a.y }, { x: b.x, y: a.y }, { x: b.x, y: b.y }, { x: a.x, y: b.y }];
  }

  // Shift on a line segment: keep the length, snap the direction to the
  // nearest multiple of 45°.
  function snapAngle(from, to) {
    var dx = to.x - from.x, dy = to.y - from.y;
    var len = Math.hypot(dx, dy);
    if (len === 0) {
      return to;
    }
    var step = Math.PI / 4;
    var angle = Math.round(Math.atan2(dy, dx) / step) * step;
    return { x: from.x + Math.cos(angle) * len, y: from.y + Math.sin(angle) * len };
  }

  // Shift on a rectangle: square, sized by the longer side.
  function snapSquare(a, b) {
    var dx = b.x - a.x, dy = b.y - a.y;
    var side = Math.max(Math.abs(dx), Math.abs(dy));
    return { x: a.x + (dx < 0 ? -side : side), y: a.y + (dy < 0 ? -side : side) };
  }

  // ---- Formatting --------------------------------------------------------------

  function formatLength(m) {
    if (m < 100) {
      return m.toFixed(1) + " m";
    }
    if (m < 10000) {
      return Math.round(m).toLocaleString() + " m";
    }
    return (m / 1000).toFixed(2) + " km";
  }

  function formatArea(m2) {
    if (m2 < 1e6) {
      return Math.round(m2).toLocaleString() + " m²";
    }
    return (m2 / 1e6).toFixed(2) + " km²";
  }

  function formatCount(n) {
    return n < 100 ? n.toFixed(1) : Math.round(n).toLocaleString();
  }

  // Everything a measurement says about itself: the map label (one or two
  // short lines) and the panel's detail rows. `geom` is in map pixels.
  function describe(kind, geom) {
    var mpp = METERS_PER_PIXEL;
    var rows = [];
    var label;
    if (kind === "circle") {
      var r = dist(geom.center, geom.edge) * mpp;
      var area = Math.PI * r * r;
      rows.push(["Radius", formatLength(r)]);
      rows.push(["Diameter", formatLength(2 * r)]);
      rows.push(["Circumference", formatLength(2 * Math.PI * r)]);
      rows.push(["Area", formatArea(area)]);
      rows.push(["Foundations", "≈ " + formatCount(area / (FOUNDATION_M * FOUNDATION_M))]);
      label = ["r " + formatLength(r), formatArea(area)];
    } else if (kind === "rect") {
      var w = Math.abs(geom.b.x - geom.a.x) * mpp;
      var h = Math.abs(geom.b.y - geom.a.y) * mpp;
      rows.push(["Width (X)", formatLength(w)]);
      rows.push(["Height (Y)", formatLength(h)]);
      rows.push(["Diagonal", formatLength(Math.hypot(w, h))]);
      rows.push(["Perimeter", formatLength(2 * (w + h))]);
      rows.push(["Area", formatArea(w * h)]);
      rows.push(["Foundations", formatCount(w / FOUNDATION_M) + " × " + formatCount(h / FOUNDATION_M)]);
      label = [formatLength(w).replace(" m", "") + " × " + formatLength(h), formatArea(w * h)];
    } else {
      // line and freehand share a shape: a vertex list, open or closed.
      var pts = geom.pts;
      var closed = !!geom.closed;
      var len = pathLength(pts, closed) * mpp;
      if (closed) {
        var polyArea = polygonArea(pts) * mpp * mpp;
        rows.push(["Perimeter", formatLength(len)]);
        rows.push(["Area", formatArea(polyArea)]);
        rows.push(["Foundations", "≈ " + formatCount(polyArea / (FOUNDATION_M * FOUNDATION_M))]);
        if (kind === "line") {
          rows.push(["Sides", String(pts.length)]);
        }
        label = [formatArea(polyArea), formatLength(len) + " around"];
      } else {
        rows.push(["Length", formatLength(len)]);
        if (pts.length > 1) {
          var first = pts[0], last = pts[pts.length - 1];
          if (kind === "line" && pts.length > 2) {
            rows.push(["Segments", String(pts.length - 1)]);
          }
          if (kind === "freehand" || pts.length > 2) {
            rows.push(["Start → end", formatLength(dist(first, last) * mpp)]);
          }
          rows.push(["ΔX / ΔY", formatLength(Math.abs(last.x - first.x) * mpp) + " / " +
            formatLength(Math.abs(last.y - first.y) * mpp)]);
        }
        rows.push(["Foundations", "≈ " + formatCount(len / FOUNDATION_M) + " in a row"]);
        label = [formatLength(len)];
      }
    }
    return { label: label, rows: rows };
  }

  // ---- Map layers --------------------------------------------------------------

  function map() {
    return MapApp.map;
  }

  function ll(p) {
    return [p.y, p.x];
  }

  function ensureLayers() {
    if (group) {
      return;
    }
    if (!map().getPane(PANE)) {
      // Above the save's own layers (overlayPane, 400) and markers, below
      // tooltips -- and click-through, since nothing drawn here is clickable.
      var pane = map().createPane(PANE);
      pane.style.zIndex = 620;
      pane.style.pointerEvents = "none";
    }
    group = L.layerGroup().addTo(map());
    draftGroup = L.layerGroup().addTo(map());
  }

  function removeLayers() {
    if (!group) {
      return;
    }
    map().removeLayer(group);
    map().removeLayer(draftGroup);
    group = null;
    draftGroup = null;
    liveLabel = null;
    measurements.forEach(function(m) { m.layers = []; m.label = null; });
  }

  // Casing + bright stroke, for any geometry kind. Returns the layers so a
  // measurement can restyle (hover highlight) or remove them later.
  function shapeLayers(kind, geom, opts) {
    opts = opts || {};
    var layers = [];
    var base = { pane: PANE, interactive: false, lineJoin: "round", lineCap: "round" };
    function make(style) {
      var o = L.extend({}, base, style);
      if (kind === "circle") {
        return L.circle(ll(geom.center), L.extend(o, { radius: dist(geom.center, geom.edge) }));
      }
      if (kind === "rect") {
        return L.polygon(rectCorners(geom.a, geom.b).map(ll), o);
      }
      return geom.closed ? L.polygon(geom.pts.map(ll), o) : L.polyline(geom.pts.map(ll), o);
    }
    var filled = kind === "circle" || kind === "rect" || geom.closed;
    layers.push(make({ color: CASING, weight: CASING_WEIGHT, opacity: 0.75, fill: false }));
    layers.push(make({
      color: COLOR,
      weight: WEIGHT,
      dashArray: opts.dashed ? "6 6" : null,
      fill: filled,
      fillColor: COLOR,
      fillOpacity: filled ? 0.12 : 0,
    }));
    return layers;
  }

  function labelAnchor(kind, geom) {
    if (kind === "circle") {
      return { at: geom.center, direction: "center", offset: [0, 0] };
    }
    if (kind === "rect") {
      return { at: { x: (geom.a.x + geom.b.x) / 2, y: (geom.a.y + geom.b.y) / 2 }, direction: "center", offset: [0, 0] };
    }
    if (geom.closed) {
      return { at: centroid(geom.pts), direction: "center", offset: [0, 0] };
    }
    return { at: geom.pts[geom.pts.length - 1], direction: "right", offset: [10, 0] };
  }

  function labelHtml(lines, name) {
    var html = name ? '<div class="measureLabelName">' + name + "</div>" : "";
    html += '<div class="measureLabelMain">' + lines[0] + "</div>";
    if (lines[1]) {
      html += '<div class="measureLabelSub">' + lines[1] + "</div>";
    }
    return html;
  }

  function makeLabel(kind, geom, html, extraClass) {
    var anchor = labelAnchor(kind, geom);
    return L.tooltip({
      permanent: true,
      interactive: false,
      direction: anchor.direction,
      offset: anchor.offset,
      className: "measureLabel" + (extraClass ? " " + extraClass : ""),
    }).setLatLng(ll(anchor.at)).setContent(html);
  }

  function drawMeasurement(m) {
    if (!group) {
      return;
    }
    m.layers = shapeLayers(m.kind, m.geom);
    m.layers.forEach(function(layer) { group.addLayer(layer); });
    var info = describe(m.kind, m.geom);
    m.label = makeLabel(m.kind, m.geom, labelHtml(info.label, m.name));
    group.addLayer(m.label);
  }

  function undrawMeasurement(m) {
    if (group) {
      m.layers.forEach(function(layer) { group.removeLayer(layer); });
      if (m.label) {
        group.removeLayer(m.label);
      }
    }
    m.layers = [];
    m.label = null;
  }

  function setHighlighted(m, on) {
    if (m.layers[1]) {
      m.layers[1].setStyle({ weight: on ? WEIGHT + 2 : WEIGHT, fillOpacity: m.layers[1].options.fill ? (on ? 0.25 : 0.12) : 0 });
    }
    if (m.label && m.label.getElement()) {
      m.label.getElement().classList.toggle("measureLabel--hot", on);
    }
  }

  // ---- Draft rendering ---------------------------------------------------------

  // The draft's geometry as it should look right now, cursor included.
  function draftGeom() {
    if (!draft) {
      return null;
    }
    if (draft.kind === "circle") {
      return { center: draft.a, edge: draft.b };
    }
    if (draft.kind === "rect") {
      return { a: draft.a, b: draft.b };
    }
    if (draft.kind === "line") {
      var pts = draft.pts.slice();
      if (draft.hover && !draft.closing) {
        pts.push(draft.hover);
      }
      return { pts: pts, closed: draft.closing };
    }
    return { pts: draft.pts, closed: draft.closing };
  }

  function renderDraft() {
    if (!draftGroup) {
      return;
    }
    draftGroup.clearLayers();
    liveLabel = null;
    var geom = draftGeom();
    if (!geom) {
      renderLiveReadout(null);
      return;
    }
    var drawable = geom.pts ? geom.pts.length > 1 : true;
    if (drawable) {
      shapeLayers(draft.kind, geom, { dashed: draft.kind === "line" }).forEach(function(layer) {
        draftGroup.addLayer(layer);
      });
    }
    if (draft.kind === "line") {
      draft.pts.forEach(function(p, i) {
        var isCloseTarget = i === 0 && draft.closing;
        draftGroup.addLayer(L.circleMarker(ll(p), {
          pane: PANE,
          interactive: false,
          radius: isCloseTarget ? 7 : 4,
          color: CASING,
          weight: 2,
          fillColor: isCloseTarget ? "#ffffff" : COLOR,
          fillOpacity: 1,
        }));
      });
    }
    var info = drawable ? describe(draft.kind, geom) : null;
    if (info) {
      liveLabel = makeLabel(draft.kind, geom, labelHtml(info.label), "measureLabel--live");
      draftGroup.addLayer(liveLabel);
    }
    renderLiveReadout(info);
  }

  // ---- Gestures ------------------------------------------------------------------

  function eventPoint(e) {
    var latlng = map().mouseEventToLatLng(e);
    return { x: latlng.lng, y: latlng.lat };
  }

  function screenDist(a, b) {
    return map().latLngToContainerPoint(ll(a)).distanceTo(map().latLngToContainerPoint(ll(b)));
  }

  function isOnControl(e) {
    return !!(e.target && e.target.closest && e.target.closest(".leaflet-control-container"));
  }

  function onPointerDown(e) {
    if (!armed || spaceHeld || e.button !== 0 || isOnControl(e)) {
      return;
    }
    down = { x: e.clientX, y: e.clientY, id: e.pointerId };
    var p = eventPoint(e);
    if (!SHAPES[shape].dragShape) {
      return; // Lines act on the click (pointerup); a drag in between pans the map.
    }
    e.preventDefault();
    try {
      map().getContainer().setPointerCapture(e.pointerId);
    } catch (err) { /* Not fatal: moves outside the map are just missed. */ }
    if (draft && draft.awaitingSecond) {
      return; // Second click of click-click mode: finished on pointerup.
    }
    if (shape === "freehand") {
      draft = { kind: "freehand", pts: [p], closing: false };
    } else {
      draft = { kind: shape, a: p, b: p, awaitingSecond: false };
    }
    renderDraft();
  }

  function onPointerMove(e) {
    if (!armed || spaceHeld) {
      return;
    }
    var p = eventPoint(e);
    lastCursor = p;
    if (!draft) {
      return;
    }
    updateDraftWithCursor(p);
  }

  function updateDraftWithCursor(p) {
    if (draft.kind === "line") {
      var last = draft.pts[draft.pts.length - 1];
      draft.closing = draft.pts.length >= 3 && screenDist(p, draft.pts[0]) < CLOSE_SNAP_PX;
      draft.hover = shiftHeld && last ? snapAngle(last, p) : p;
    } else if (draft.kind === "freehand") {
      if (!down) {
        return; // Freehand only draws while the button is held.
      }
      var tail = draft.pts[draft.pts.length - 1];
      if (screenDist(tail, p) >= FREEHAND_STEP_PX) {
        draft.pts.push(p);
      }
      draft.closing = draft.pts.length > 4 && screenDist(p, draft.pts[0]) < CLOSE_SNAP_PX * 2;
    } else if (draft.kind === "rect") {
      draft.b = shiftHeld ? snapSquare(draft.a, p) : p;
    } else {
      draft.b = p;
    }
    renderDraft();
  }

  function onPointerUp(e) {
    if (!down || e.pointerId !== down.id) {
      return;
    }
    var moved = Math.hypot(e.clientX - down.x, e.clientY - down.y) > CLICK_SLOP_PX;
    down = null;
    try {
      map().getContainer().releasePointerCapture(e.pointerId);
    } catch (err) { /* Never captured (a line click). */ }
    if (!armed) {
      return;
    }
    var p = eventPoint(e);
    if (shape === "line") {
      if (!moved) {
        lineClick(p);
      }
      return;
    }
    if (!draft) {
      return;
    }
    if (draft.kind === "freehand") {
      finishDraft();
    } else if (draft.awaitingSecond || moved) {
      updateDraftWithCursor(p);
      finishDraft();
    } else {
      draft.awaitingSecond = true; // A click, not a drag: the next click sets the edge / far corner.
    }
  }

  function lineClick(p) {
    if (!draft) {
      // The second click of the double-click that just finished a line must
      // not start a new one on the same spot.
      if (lastLineFinish && Date.now() - lastLineFinish.time < DOUBLE_CLICK_MS &&
          screenDist(p, lastLineFinish.p) < CLICK_SLOP_PX + 1) {
        lastLineFinish = null;
        return;
      }
      draft = { kind: "line", pts: [p], hover: null, closing: false };
      renderDraft();
      return;
    }
    var last = draft.pts[draft.pts.length - 1];
    if (draft.pts.length >= 3 && screenDist(p, draft.pts[0]) < CLOSE_SNAP_PX) {
      draft.closing = true;
      lastLineFinish = { time: Date.now(), p: p };
      finishDraft();
      return;
    }
    if (screenDist(p, last) < CLICK_SLOP_PX + 1) {
      // A click on the last vertex -- which is also the second half of a
      // double-click -- finishes the line.
      if (draft.pts.length >= 2) {
        lastLineFinish = { time: Date.now(), p: p };
        finishDraft();
      }
      return;
    }
    draft.pts.push(shiftHeld ? snapAngle(last, p) : p);
    draft.hover = null;
    renderDraft();
  }

  function finishDraft() {
    if (!draft) {
      return;
    }
    var kind = draft.kind;
    var geom;
    if (kind === "line") {
      geom = { pts: draft.pts.slice(), closed: draft.closing && draft.pts.length >= 3 };
    } else if (kind === "freehand") {
      geom = { pts: draft.pts.slice(), closed: draft.closing };
    } else if (kind === "circle") {
      geom = { center: draft.a, edge: draft.b };
    } else {
      geom = { a: draft.a, b: draft.b };
    }
    draft = null;
    renderDraft();
    if (isDegenerate(kind, geom)) {
      return;
    }
    counters[kind] += 1;
    var m = {
      id: nextId++,
      kind: kind,
      name: SHAPES[kind].label + " " + counters[kind],
      geom: geom,
      layers: [],
      label: null,
    };
    measurements.push(m);
    drawMeasurement(m);
    renderList();
  }

  function isDegenerate(kind, geom) {
    if (kind === "circle") {
      return dist(geom.center, geom.edge) === 0;
    }
    if (kind === "rect") {
      return geom.a.x === geom.b.x || geom.a.y === geom.b.y;
    }
    return geom.pts.length < 2 || pathLength(geom.pts, false) === 0;
  }

  function cancelDraft() {
    draft = null;
    down = null;
    renderDraft();
  }

  // Stopping (Escape, the Finish button, switching shape, putting the pencil
  // down, closing the tool) keeps a line that already has a segment, as an
  // open line -- an area is never required. Anything not yet measurable (a
  // single point, a half-placed circle or rectangle) is dropped.
  function commitDraft() {
    if (draft && draft.kind === "line" && draft.pts.length >= 2) {
      draft.closing = false;
      draft.hover = null;
      finishDraft();
    } else {
      cancelDraft();
    }
  }

  // ---- Keyboard ----------------------------------------------------------------

  function isTyping(e) {
    var t = e.target;
    return t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.tagName === "SELECT" || t.isContentEditable);
  }

  function onKeyDown(e) {
    if (!open || !armed || isTyping(e)) {
      return;
    }
    if (e.key === "Shift" && !shiftHeld) {
      shiftHeld = true;
      if (draft && lastCursor) {
        updateDraftWithCursor(lastCursor);
      }
    } else if (e.key === " " || e.code === "Space") {
      e.preventDefault(); // No page scroll, no "click" on a focused button.
      if (!spaceHeld) {
        spaceHeld = true;
        map().dragging.enable();
        map().getContainer().classList.add("measurePanning");
      }
    } else if (e.key === "Enter" && draft && draft.kind === "line") {
      e.preventDefault();
      commitDraft();
    } else if ((e.key === "Backspace" || e.key === "Delete") && draft && draft.kind === "line") {
      e.preventDefault();
      draft.pts.pop();
      if (draft.pts.length === 0) {
        cancelDraft();
      } else {
        renderDraft();
      }
    }
  }

  function onKeyUp(e) {
    if (e.key === "Shift") {
      shiftHeld = false;
      if (open && draft && lastCursor) {
        updateDraftWithCursor(lastCursor);
      }
    } else if ((e.key === " " || e.code === "Space") && spaceHeld) {
      e.preventDefault();
      spaceHeld = false;
      map().getContainer().classList.remove("measurePanning");
      if (armed && SHAPES[shape].dragShape) {
        map().dragging.disable();
      }
    }
  }

  // ---- Arming: what the map's own handlers may do while measuring ---------------

  function applyMapHandlers() {
    var m = map();
    if (!armed) {
      if (saved) {
        if (saved.dragging) { m.dragging.enable(); }
        if (saved.doubleClickZoom) { m.doubleClickZoom.enable(); }
        if (saved.boxZoom) { m.boxZoom.enable(); }
        saved = null;
      }
      m.getContainer().classList.remove("measureArmed", "measurePanning");
      return;
    }
    if (!saved) {
      saved = {
        dragging: m.dragging.enabled(),
        doubleClickZoom: m.doubleClickZoom.enabled(),
        boxZoom: m.boxZoom.enabled(),
      };
    }
    // Double-click finishes a line, and Shift-drag is the square snap --
    // neither may zoom the map underneath.
    m.doubleClickZoom.disable();
    m.boxZoom.disable();
    if (SHAPES[shape].dragShape && !spaceHeld) {
      m.dragging.disable();
    } else if (saved.dragging) {
      m.dragging.enable();
    }
    m.getContainer().classList.add("measureArmed");
  }

  function setArmed(on) {
    if (!on) {
      commitDraft();
    }
    armed = on;
    applyMapHandlers();
    if (on && window.Tooltip) {
      Tooltip.hide(); // An object tooltip left up from before would sit over the drawing.
    }
    renderShapePicker();
  }

  function setShape(kind) {
    if (draft && draft.kind !== kind) {
      commitDraft();
    }
    shape = kind;
    setArmed(true);
  }

  // ---- Panel ---------------------------------------------------------------------

  function ensureDom() {
    if (dom) {
      return;
    }
    dom = {
      panel: document.getElementById("measurePanel"),
      shapes: document.getElementById("measureShapes"),
      hint: document.getElementById("measureHint"),
      live: document.getElementById("measureLive"),
      list: document.getElementById("measureList"),
      count: document.getElementById("measureCount"),
      clear: document.getElementById("measureClearBtn"),
      empty: document.getElementById("measureEmpty"),
    };
    Array.prototype.forEach.call(dom.shapes.querySelectorAll("[data-shape]"), function(btn) {
      btn.addEventListener("click", function() {
        var kind = btn.getAttribute("data-shape");
        if (armed && shape === kind) {
          setArmed(false); // Clicking the lit shape again puts the pencil down.
        } else {
          setShape(kind);
        }
      });
    });
    dom.clear.addEventListener("click", function() {
      measurements.forEach(undrawMeasurement);
      measurements = [];
      counters = { line: 0, circle: 0, rect: 0, freehand: 0 };
      renderList();
    });
    document.getElementById("measurePanelClose").addEventListener("click", function() { MeasureTool.close(); });
    document.getElementById("measurePanelBack").addEventListener("click", function() {
      MeasureTool.close();
      if (window.Tools) {
        Tools.openLauncher();
      }
    });
    Panels.registerTool(dom.panel, function() { MeasureTool.close(); });
  }

  function renderShapePicker() {
    if (!dom) {
      return;
    }
    Array.prototype.forEach.call(dom.shapes.querySelectorAll("[data-shape]"), function(btn) {
      var active = armed && btn.getAttribute("data-shape") === shape;
      btn.classList.toggle("active", active);
      btn.setAttribute("aria-pressed", String(active));
    });
    dom.hint.textContent = armed
      ? SHAPES[shape].hint
      : "Pick a shape to start measuring. Your measurements stay on the map until you remove them.";
  }

  function detailTable(rows) {
    var table = el("dl", "measureDetails");
    rows.forEach(function(row) {
      table.appendChild(el("dt", null, row[0]));
      table.appendChild(el("dd", null, row[1]));
    });
    return table;
  }

  function renderLiveReadout(info) {
    if (!dom) {
      return;
    }
    dom.live.innerHTML = "";
    if (!info) {
      dom.live.style.display = "none";
      return;
    }
    dom.live.style.display = "";
    dom.live.appendChild(el("div", "kicker", "Drawing · " + SHAPES[draft ? draft.kind : shape].label));
    dom.live.appendChild(detailTable(info.rows));
    if (draft && draft.kind === "line") {
      var finish = el("button", "btn btn-primary btn-block measureFinishBtn", "Finish line");
      finish.type = "button";
      finish.disabled = draft.pts.length < 2;
      finish.title = "Keep this line as it is (Enter / Esc)";
      finish.addEventListener("click", commitDraft);
      dom.live.appendChild(finish);
    }
  }

  var SHAPE_ICON_IDS = { line: "measureIconLine", circle: "measureIconCircle", rect: "measureIconRect", freehand: "measureIconFreehand" };

  function shapeIcon(kind) {
    var source = document.querySelector("#" + SHAPE_ICON_IDS[kind] + " svg");
    return source ? source.cloneNode(true) : el("span");
  }

  function boundsOf(m) {
    if (m.kind === "circle") {
      var r = dist(m.geom.center, m.geom.edge);
      return L.latLngBounds([m.geom.center.y - r, m.geom.center.x - r], [m.geom.center.y + r, m.geom.center.x + r]);
    }
    var pts = m.kind === "rect" ? [m.geom.a, m.geom.b] : m.geom.pts;
    return L.latLngBounds(pts.map(ll));
  }

  function renderList() {
    if (!dom) {
      return;
    }
    dom.list.innerHTML = "";
    dom.count.textContent = measurements.length ? String(measurements.length) : "";
    dom.clear.style.display = measurements.length ? "" : "none";
    dom.empty.style.display = measurements.length ? "none" : "";
    // Newest first: the one just drawn is the one being looked at.
    measurements.slice().reverse().forEach(function(m) {
      var info = describe(m.kind, m.geom);
      var card = el("div", "measureCard");
      var head = el("div", "measureCardHead");
      var icon = el("span", "measureCardIcon");
      icon.appendChild(shapeIcon(m.kind));
      head.appendChild(icon);
      var titles = el("div", "measureCardTitles");
      titles.appendChild(el("span", "measureCardName", m.name));
      titles.appendChild(el("span", "measureCardValue", info.label.join(" · ")));
      head.appendChild(titles);

      var zoom = el("button", "btn btn-ghost btn-icon");
      zoom.type = "button";
      zoom.title = "Zoom to " + m.name;
      zoom.setAttribute("aria-label", zoom.title);
      zoom.innerHTML = '<svg viewBox="0 0 24 24" width="15" height="15" aria-hidden="true"><circle cx="11" cy="11" r="6" fill="none" stroke="currentColor" stroke-width="2"/><path d="m20 20-4.5-4.5" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>';
      zoom.addEventListener("click", function() {
        var dockWidth = document.getElementById("toolPanels").getBoundingClientRect().width || 0;
        map().fitBounds(boundsOf(m), {
          paddingTopLeft: [60, 90],
          paddingBottomRight: [dockWidth + 60, 60],
          maxZoom: 5,
        });
      });
      head.appendChild(zoom);

      var remove = el("button", "btn btn-ghost btn-icon measureRemove");
      remove.type = "button";
      remove.title = "Remove " + m.name;
      remove.setAttribute("aria-label", remove.title);
      remove.innerHTML = '<svg viewBox="0 0 24 24" width="15" height="15" aria-hidden="true"><path d="M6 6 18 18M18 6 6 18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>';
      remove.addEventListener("click", function() {
        undrawMeasurement(m);
        measurements = measurements.filter(function(other) { return other !== m; });
        renderList();
      });
      head.appendChild(remove);

      card.appendChild(head);
      card.appendChild(detailTable(info.rows));
      card.addEventListener("mouseenter", function() { setHighlighted(m, true); });
      card.addEventListener("mouseleave", function() { setHighlighted(m, false); });
      dom.list.appendChild(card);
    });
  }

  // ---- Open / close --------------------------------------------------------------

  var listenersBound = false;

  function bindListeners() {
    if (listenersBound) {
      return;
    }
    listenersBound = true;
    var container = map().getContainer();
    container.addEventListener("pointerdown", onPointerDown);
    container.addEventListener("pointermove", onPointerMove);
    container.addEventListener("pointerup", onPointerUp);
    container.addEventListener("pointercancel", function() { down = null; });
    document.addEventListener("keydown", onKeyDown);
    document.addEventListener("keyup", onKeyUp);
    window.addEventListener("blur", function() {
      shiftHeld = false;
      if (spaceHeld) {
        spaceHeld = false;
        if (open) {
          applyMapHandlers();
        }
      }
    });
  }

  MeasureTool.open = function() {
    if (!window.MapApp || !MapApp.map) {
      return;
    }
    ensureDom();
    Panels.openTool(dom.panel);
    if (open) {
      return;
    }
    open = true;
    ensureLayers();
    bindListeners();
    measurements.forEach(drawMeasurement);
    // Opening Measure is an explicit "I want to measure", unlike the network
    // finder's picking -- so the last-used shape is armed straight away.
    setArmed(true);
    renderList();
  };

  MeasureTool.close = function() {
    if (!open) {
      return;
    }
    setArmed(false);
    open = false;
    spaceHeld = false;
    shiftHeld = false;
    Panels.closeTool(dom.panel);
    removeLayers();
  };

  MeasureTool.isOpen = function() { return open; };
  // map.js checks this: while measuring, a click is part of a shape, not a
  // tooltip pin or a Ctrl+click selection, and hover tooltips stay quiet.
  MeasureTool.isArmed = function() { return open && armed; };

  // Escape: stop the shape in progress (a line is kept, see commitDraft), then
  // put the pencil down, then (the tool layer) close the panel -- one press
  // per step.
  UI.onEscape(UI.LAYER.placement, function() {
    if (!open || !armed) {
      return false;
    }
    if (draft) {
      commitDraft();
    } else {
      setArmed(false);
    }
    return true;
  });

  UI.onEscape(UI.LAYER.tool, function() {
    if (!open) {
      return false;
    }
    MeasureTool.close();
    return true;
  });
})();
