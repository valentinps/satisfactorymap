// Bottleneck finder -- a Tools-tab panel listing every mixed-mark conveyor
// line in the save (the rust core's conveyor_bottlenecks: the belt tooltip's
// per-line check, run over every FGConveyorChainActor). Worst lines first;
// clicking one hands it to Bottleneck.show, which traces the whole run and
// frames it. Optionally every limiting segment of every line is pinned at
// once, so the overall picture reads straight off the map.
//
// The scan is per save: it runs the first time the panel opens after a load
// and is cached until Filters.build / Filters.clear call reset() (a reload,
// an edit, an unload).

var BottleneckFinder = {};

(function() {
  "use strict";

  var el = UI.el;
  var PINS_BUCKET_KEY = "bottleneck-finder-pins";
  // Rows rendered per "Show more" step -- a big save has 1000+ lines.
  var ROW_STEP = 150;

  var dom = {
    panel: document.getElementById("bottleneckFinderPanel"),
    noSave: document.getElementById("bottleneckFinderNoSave"),
    status: document.getElementById("bottleneckFinderStatus"),
    pinsRow: document.getElementById("bottleneckFinderPinsRow"),
    pins: document.getElementById("bottleneckFinderPins"),
    list: document.getElementById("bottleneckFinderList"),
  };

  var result = null;    // {chainCount, bottlenecks: [...]} for the loaded save
  var scanning = false; // a scan is in flight
  var generation = 0;   // bumped by reset() so a stale scan's reply is dropped
  var rowsShown = ROW_STEP;
  var activeIndex = -1;

  function hasSave() {
    return !!(window.MapApp && MapApp.currentFile);
  }

  function plural(n, word) {
    return n.toLocaleString() + " " + word + (n === 1 ? "" : "s");
  }

  // "Conveyor Lift Mk.3", or "Conveyor Belt Mk.3 + 1 other kind" when a
  // line's limiting segments are of more than one kind (a Mk.3 belt and a
  // Mk.3 lift).
  function limitingLabel(bottleneck) {
    var labels = [];
    bottleneck.limitingSegments.forEach(function(seg) {
      if (labels.indexOf(seg.label) < 0) {
        labels.push(seg.label);
      }
    });
    if (labels.length <= 1) {
      return labels[0] || "Segment";
    }
    return labels[0] + " + " + (labels.length - 1) + " other kind" + (labels.length > 2 ? "s" : "");
  }

  // ---- Map pins ---------------------------------------------------------------

  function removePins() {
    if (window.MapApp && MapApp.layer) {
      MapApp.layer.removeBucketByKey(PINS_BUCKET_KEY);
      MapApp.layer.requestRedraw();
    }
  }

  function addPins() {
    removePins();
    if (!result || !dom.pins.checked || !window.MapApp || !MapApp.layer) {
      return;
    }
    // One pin per slow stretch, not per segment (Bottleneck.markerRuns).
    var segments = []; // each run's anchor segment
    var runs = [];
    var owner = [];    // pin index -> its line
    result.bottlenecks.forEach(function(bottleneck) {
      Bottleneck.markerRuns(bottleneck).forEach(function(run) {
        segments.push(run.anchor);
        runs.push(run);
        owner.push(bottleneck);
      });
    });
    if (segments.length === 0) {
      return;
    }
    var positions = Bottleneck.segmentPinPositions(segments);
    var points = new Float32Array(segments.length * 3);
    var ids = [];
    positions.forEach(function(p, i) {
      points[i * 3] = p[0];
      points[i * 3 + 1] = p[1];
      points[i * 3 + 2] = p[2];
      ids.push(segments[i].instanceName);
    });
    MapApp.layer.addBucket({
      key: PINS_BUCKET_KEY,
      label: "Bottleneck",
      color: Bottleneck.LIMITING_COLOR,
      visible: true,
      renderType: "icon",
      pointStride: 3,
      points: points,
      ids: ids,
      // Same static + server tooltip mix as Bottleneck.show's pins: the
      // segment's own /api/instance detail, with the cap as the callout.
      tooltipKind: "static",
      tooltipInfo: function(index) {
        var seg = segments[index];
        return { title: seg.label, rows: [], position: seg.worldPosition };
      },
      tooltipServerId: function(index) {
        return ids[index];
      },
      tooltipExtraRows: function(index) {
        return Bottleneck.markerRows(owner[index], runs[index]);
      },
      iconUrl: Bottleneck.WARNING_ICON_URL,
      iconOpacity: 0.85,
    });
    MapApp.layer.requestRedraw();
  }

  // ---- Panel ------------------------------------------------------------------

  function renderRow(bottleneck, index) {
    var row = el("button", "bottleneckFinderRow");
    row.type = "button";
    row.setAttribute("role", "listitem");
    row.classList.toggle("is-active", index === activeIndex && Bottleneck.isShowing(bottleneck));
    var rate = el("span", "bottleneckFinderRate", String(bottleneck.limitPerMinute));
    rate.appendChild(el("small", null, "of " + bottleneck.fastestPerMinute + "/min"));
    row.appendChild(rate);
    var text = el("span", "bottleneckFinderText");
    text.appendChild(el("span", "bottleneckFinderLabel", limitingLabel(bottleneck)));
    text.appendChild(el("span", "bottleneckFinderDetail",
      bottleneck.limitingSegmentCount + " of " + plural(bottleneck.segmentCount, "segment") + " limiting"));
    row.appendChild(text);
    row.addEventListener("click", function() {
      if (Bottleneck.isShowing(bottleneck)) {
        Bottleneck.clear();
        activeIndex = -1;
      } else {
        Bottleneck.show(bottleneck);
        activeIndex = index;
      }
      render();
    });
    return row;
  }

  function render() {
    var loaded = hasSave();
    dom.noSave.style.display = loaded ? "none" : "";
    dom.list.innerHTML = "";
    dom.pinsRow.style.display = result && result.bottlenecks.length > 0 ? "" : "none";
    if (!loaded) {
      dom.status.textContent = "";
      return;
    }
    if (!result) {
      dom.status.textContent = scanning ? "Scanning belt lines…" : "";
      return;
    }
    var found = result.bottlenecks.length;
    dom.status.textContent = found === 0
      ? "No bottlenecks: all " + plural(result.chainCount, "belt line") + " run one mark end to end."
      : plural(found, "line") + " slowed down, out of " + result.chainCount.toLocaleString();
    var shown = Math.min(found, rowsShown);
    for (var i = 0; i < shown; i++) {
      dom.list.appendChild(renderRow(result.bottlenecks[i], i));
    }
    if (shown < found) {
      var more = el("button", "btn btn-ghost btn-block",
        "Show " + Math.min(ROW_STEP, found - shown) + " more (" + (found - shown).toLocaleString() + " left)");
      more.type = "button";
      more.addEventListener("click", function() {
        rowsShown += ROW_STEP;
        render();
      });
      dom.list.appendChild(more);
    }
  }

  function scan() {
    if (result || scanning || !hasSave()) {
      return;
    }
    var mine = generation;
    scanning = true;
    render();
    SaveClient.conveyorBottlenecks().then(function(data) {
      if (mine !== generation) {
        return; // The save changed while scanning; reset() already cleared up.
      }
      scanning = false;
      result = data;
      rowsShown = ROW_STEP;
      activeIndex = -1;
      if (Panels.isToolOpen(dom.panel)) {
        addPins();
      }
      render();
    }, function(error) {
      if (mine !== generation) {
        return;
      }
      scanning = false;
      render();
      dom.status.textContent = "Scan failed: " + (error && error.message ? error.message : error);
    });
  }

  BottleneckFinder.open = function() {
    Panels.openTool(dom.panel);
    render();
    if (result) {
      addPins();
    } else {
      scan();
    }
  };

  BottleneckFinder.close = function() {
    Panels.closeTool(dom.panel);
  };

  // The loaded save changed (reload, edit, unload): the cached scan no longer
  // describes it. The pin bucket itself goes with Filters.build's clear.
  BottleneckFinder.reset = function() {
    generation++;
    result = null;
    scanning = false;
    activeIndex = -1;
    if (Panels.isToolOpen(dom.panel)) {
      // Rescan the new save once Filters.build (mid-way through when this
      // runs) has built the buckets the pins resolve against.
      setTimeout(function() {
        if (Panels.isToolOpen(dom.panel)) {
          scan();
        }
      }, 0);
    }
    render();
  };

  // The map's "Hide bottlenecks" banner (bottleneck.js) takes these too.
  BottleneckFinder.hidePins = function() {
    if (dom.pins.checked) {
      dom.pins.checked = false;
      removePins();
    }
  };

  dom.pins.addEventListener("change", function() {
    if (dom.pins.checked) {
      addPins();
    } else {
      removePins();
    }
  });

  // tools.js loads after this file, so resolve Tools at click time.
  document.getElementById("bottleneckFinderPanelBack").addEventListener("click", function() {
    Tools.openLauncher();
  });
  document.getElementById("bottleneckFinderPanelClose").addEventListener("click", BottleneckFinder.close);

  // Leaving the dock (closed, or swapped for another tool) takes the pins and
  // any traced line with it; reopening redraws them from the cached scan.
  Panels.registerTool(dom.panel, function() {
    removePins();
    Bottleneck.clear();
    activeIndex = -1;
  });

  UI.onEscape(UI.LAYER.tool, function() {
    if (!Panels.isToolOpen(dom.panel)) {
      return false;
    }
    BottleneckFinder.close();
    return true;
  });
})();
