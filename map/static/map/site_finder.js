// Resource site finder -- a Tools-tab panel. The user lists resource rates
// ("2400 coal, 400 iron, 700 copper"); the tool finds the places where nodes
// that can supply all of them sit closest together, and draws the best few
// on the map.
//
// Works on the resource nodes already in the payload (a real save's, which
// carries Node Randomization moves and the mined/unmined split, or the
// no-save world's vanilla placement), so it needs no worker round-trip and
// works before any save is loaded.
//
// Per-node output is the extractor's base rate x purity x clock speed,
// capped by the single belt / pipe leaving it:
//   Miner Mk.1/2/3   60/120/240 items/min    (normal node, 100%)
//   Oil Extractor    120 m3/min
//   Resource Well    60 m3/min per satellite (Well Extractor; the
//                    Pressurizer's clock sets every satellite's)
//   purity           impure x0.5, normal x1, pure x2
// Defaults come from the save's progression (payload.progression.extraction,
// see the rust core's extraction_unlocks): the highest unlocked miner, belt
// and pipe, at 250% (fully sharded). Without a save: everything unlocked.
// Water is left out (lakes are not countable nodes), as are geysers.
//
// Search: for a fixed centre, the smallest circle meeting every rate is found
// exactly by taking each resource's nodes nearest-first until its rate is
// met. Every candidate node is tried as a centre; each result is then
// re-centred on the minimum enclosing circle of the nodes it picked (and
// re-run from there) a few times, which tightens it. Sites are ranked by
// that circle's radius; near-duplicates of a better site are dropped.

var SiteFinder = {};

(function() {
  "use strict";

  var el = UI.el;

  // Same constants as measure.js / network.js.
  var SCALE = 22.887;
  var DESCALE = 20;
  var TO_HIGHRES = 8192 / (36864 / DESCALE - 4096 / DESCALE);
  var METERS_PER_PIXEL = 1 / ((1 / SCALE / DESCALE) * TO_HIGHRES * 100); // ~0.9155 m

  var MINER_RATES = { 1: 60, 2: 120, 3: 240 };
  var OIL_EXTRACTOR_RATE = 120;
  var WELL_EXTRACTOR_RATE = 60;
  var BELT_RATES = { 1: 60, 2: 120, 3: 270, 4: 480, 5: 780, 6: 1200 };
  var PIPE_RATES = { 1: 300, 2: 600 };
  var PURITY_MULTIPLIER = { IMPURE: 0.5, NORMAL: 1, PURE: 2 };
  var EXCLUDED_RESOURCES = { Desc_Water_C: true, Desc_Geyser_C: true };
  var FLUID_RESOURCES = { Desc_LiquidOil_C: true, Desc_NitrogenGas_C: true };
  var MAX_SITES = 5;
  var RECENTER_PASSES = 4;
  var SITE_COLORS = ["#5ee08a", "#25e0ff", "#ffd166", "#c792ea", "#ff8f6b"];

  var dom = {
    panel: document.getElementById("siteFinderPanel"),
    requests: document.getElementById("siteFinderRequests"),
    addBtn: document.getElementById("siteFinderAddBtn"),
    miner: document.getElementById("siteFinderMiner"),
    clock: document.getElementById("siteFinderClock"),
    belt: document.getElementById("siteFinderBelt"),
    pipe: document.getElementById("siteFinderPipe"),
    skipMinedRow: document.getElementById("siteFinderSkipMinedRow"),
    skipMined: document.getElementById("siteFinderSkipMined"),
    findBtn: document.getElementById("siteFinderFindBtn"),
    status: document.getElementById("siteFinderStatus"),
    results: document.getElementById("siteFinderResults"),
  };

  // resourceType -> {label, fluid, nodes: [{x, y, z, purity, kind, mined, id}]}
  var resources = {};
  var resourceOrder = []; // resourceTypes, by label
  var hasSaveProgression = false;
  var requests = [];      // [{resourceType, amount}]
  var sites = [];         // last search's results
  var activeSite = -1;
  var layer = null;       // Leaflet layer group for the drawn sites

  // ---- Payload -> node table --------------------------------------------------

  SiteFinder.build = function(payload) {
    resources = {};
    var groups = (payload && payload.resourceNodes && payload.resourceNodes.byResourceType) || [];
    groups.forEach(function(group) {
      var type = group.resourceType;
      if (EXCLUDED_RESOURCES[type]) {
        return;
      }
      var entry = resources[type];
      if (!entry) {
        // Oil nodes and oil wells share Desc_LiquidOil_C; label the merged
        // entry by its node label ("Crude Oil"), dropping the well suffix.
        entry = resources[type] = {
          label: group.label.replace(/ \(Resource Well\)$/, ""),
          fluid: !!FLUID_RESOURCES[type],
          hasWells: false,
          hasNodes: false,
          nodes: [],
        };
      }
      if (group.isWell) {
        entry.hasWells = true;
      } else {
        entry.hasNodes = true;
      }
      var kind = group.isWell ? "well" : (entry.fluid ? "oil" : "miner");
      ["unmined", "mined"].forEach(function(state) {
        var byPurity = (group[state] && group[state].byPurity) || {};
        Object.keys(byPurity).forEach(function(purity) {
          var bucket = byPurity[purity];
          for (var i = 0; i * 3 < bucket.points.length; i++) {
            entry.nodes.push({
              x: bucket.points[i * 3],
              y: bucket.points[i * 3 + 1],
              z: bucket.points[i * 3 + 2],
              purity: PURITY_MULTIPLIER[purity] ? purity : "NORMAL", // UNKNOWN -> normal
              kind: kind,
              mined: state === "mined",
              id: bucket.ids[i],
            });
          }
        });
      });
    });
    resourceOrder = Object.keys(resources).sort(function(a, b) {
      return resources[a].label.localeCompare(resources[b].label);
    });

    var extraction = payload && payload.progression ? payload.progression.extraction : null;
    hasSaveProgression = !!extraction;
    applyDefaults(extraction);
    dom.skipMinedRow.style.display = payload && !payload.noSave && hasSaveProgression ? "" : "none";

    // Requests survive a reload when their resource still exists.
    requests = requests.filter(function(r) { return resources[r.resourceType]; });
    clearResults();
    renderRequests();
  };

  function applyDefaults(extraction) {
    dom.miner.value = String(extraction && extraction.minerMk ? extraction.minerMk : 3);
    dom.belt.value = String(BELT_RATES[extraction && extraction.beltMk] || BELT_RATES[6]);
    dom.pipe.value = String(PIPE_RATES[extraction && extraction.pipeMk] || PIPE_RATES[2]);
    dom.clock.value = "250";
  }

  // ---- Rates ------------------------------------------------------------------

  function settings() {
    var clock = parseFloat(dom.clock.value);
    if (!(clock > 0)) {
      clock = 100;
    }
    clock = Math.min(250, Math.max(1, clock)) / 100;
    return {
      minerRate: MINER_RATES[dom.miner.value] || 240,
      clock: clock,
      beltCap: positiveOr(dom.belt.value, BELT_RATES[6]),
      pipeCap: positiveOr(dom.pipe.value, PIPE_RATES[2]),
      skipMined: dom.skipMinedRow.style.display !== "none" && dom.skipMined.checked,
    };
  }

  // Belt / pipe limits are free-form numbers (the tiers are only suggestions).
  function positiveOr(text, fallback) {
    var value = parseFloat(text);
    return value > 0 ? value : fallback;
  }

  function nodeRate(node, s) {
    var mult = PURITY_MULTIPLIER[node.purity] * s.clock;
    if (node.kind === "miner") {
      return Math.min(s.minerRate * mult, s.beltCap);
    }
    var base = node.kind === "oil" ? OIL_EXTRACTOR_RATE : WELL_EXTRACTOR_RATE;
    return Math.min(base * mult, s.pipeCap);
  }

  function formatRate(value, fluid) {
    var rounded = Math.round(value * 10) / 10;
    return rounded.toLocaleString() + (fluid ? " m³/min" : "/min");
  }

  function formatMeters(px) {
    var m = px * METERS_PER_PIXEL;
    return m < 10000 ? Math.round(m).toLocaleString() + " m" : (m / 1000).toFixed(2) + " km";
  }

  // ---- Geometry -----------------------------------------------------------------

  function dist(a, b) {
    return Math.hypot(a.x - b.x, a.y - b.y);
  }

  function circleFrom2(a, b) {
    var c = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
    return { x: c.x, y: c.y, r: dist(a, b) / 2 };
  }

  function circleFrom3(a, b, c) {
    var bx = b.x - a.x, by = b.y - a.y, cx = c.x - a.x, cy = c.y - a.y;
    var d = 2 * (bx * cy - by * cx);
    if (Math.abs(d) < 1e-9) {
      // Collinear: the widest pair's circle.
      var pairs = [circleFrom2(a, b), circleFrom2(a, c), circleFrom2(b, c)];
      return pairs.reduce(function(best, p) { return p.r > best.r ? p : best; });
    }
    var ux = (cy * (bx * bx + by * by) - by * (cx * cx + cy * cy)) / d;
    var uy = (bx * (cx * cx + cy * cy) - cx * (bx * bx + by * by)) / d;
    var center = { x: ux + a.x, y: uy + a.y };
    return { x: center.x, y: center.y, r: dist(center, a) };
  }

  function inCircle(circle, p) {
    return dist(circle, p) <= circle.r + 1e-6;
  }

  // Minimum enclosing circle (incremental Welzl; inputs are a few dozen nodes).
  function enclosingCircle(points) {
    if (points.length === 0) {
      return null;
    }
    var pts = points.slice();
    for (var s = pts.length - 1; s > 0; s--) { // shuffle: expected linear time
      var j = Math.floor(Math.random() * (s + 1));
      var t = pts[s]; pts[s] = pts[j]; pts[j] = t;
    }
    var c = { x: pts[0].x, y: pts[0].y, r: 0 };
    for (var i = 1; i < pts.length; i++) {
      if (inCircle(c, pts[i])) continue;
      c = { x: pts[i].x, y: pts[i].y, r: 0 };
      for (var k = 0; k < i; k++) {
        if (inCircle(c, pts[k])) continue;
        c = circleFrom2(pts[i], pts[k]);
        for (var m = 0; m < k; m++) {
          if (!inCircle(c, pts[m])) {
            c = circleFrom3(pts[i], pts[k], pts[m]);
          }
        }
      }
    }
    return c;
  }

  // ---- Search -----------------------------------------------------------------

  // Nodes nearest `center` first, per requested resource, until each rate is
  // met. Returns null when some resource can't be met at all.
  function pickAround(center, pools) {
    var picked = [];
    for (var r = 0; r < pools.length; r++) {
      var pool = pools[r];
      var ordered = pool.nodes.slice().sort(function(a, b) { return dist(a, center) - dist(b, center); });
      var total = 0;
      var chosen = [];
      for (var i = 0; i < ordered.length && total < pool.amount - 1e-9; i++) {
        total += ordered[i].rate;
        chosen.push(ordered[i]);
      }
      if (total < pool.amount - 1e-9) {
        return null;
      }
      picked.push({ pool: pool, nodes: chosen, total: total });
    }
    return picked;
  }

  function siteFrom(picked) {
    var all = [];
    picked.forEach(function(p) { all = all.concat(p.nodes); });
    return { picked: picked, nodes: all, circle: enclosingCircle(all) };
  }

  function search(pools) {
    var candidates = [];
    pools.forEach(function(pool) { candidates = candidates.concat(pool.nodes); });
    var found = [];
    candidates.forEach(function(center) {
      var picked = pickAround(center, pools);
      if (!picked) {
        return;
      }
      var site = siteFrom(picked);
      for (var pass = 0; pass < RECENTER_PASSES; pass++) {
        var again = pickAround(site.circle, pools);
        if (!again) {
          break;
        }
        var better = siteFrom(again);
        if (better.circle.r >= site.circle.r - 1e-6) {
          break;
        }
        site = better;
      }
      found.push(site);
    });
    found.sort(function(a, b) { return a.circle.r - b.circle.r; });

    // Distinct sites only: drop any whose centre lies inside a better one's
    // circle (the same cluster found from another starting node).
    var kept = [];
    for (var i = 0; i < found.length && kept.length < MAX_SITES; i++) {
      var site = found[i];
      var duplicate = kept.some(function(k) {
        return dist(k.circle, site.circle) < Math.max(k.circle.r, 1);
      });
      if (!duplicate) {
        kept.push(site);
      }
    }
    return kept;
  }

  function runSearch() {
    var s = settings();
    var pools = [];
    var problems = [];
    // Merge duplicate rows of one resource into one demand.
    var demand = {};
    requests.forEach(function(r) {
      if (r.amount > 0) {
        demand[r.resourceType] = (demand[r.resourceType] || 0) + r.amount;
      }
    });
    Object.keys(demand).forEach(function(type) {
      var res = resources[type];
      var nodes = res.nodes
        .filter(function(n) { return !(s.skipMined && n.mined); })
        .map(function(n) {
          return { x: n.x, y: n.y, z: n.z, purity: n.purity, kind: n.kind, mined: n.mined, id: n.id, rate: nodeRate(n, s), type: type };
        });
      var available = nodes.reduce(function(sum, n) { return sum + n.rate; }, 0);
      if (available < demand[type]) {
        problems.push(res.label + ": only " + formatRate(available, res.fluid) + " on the whole map with these settings");
      }
      pools.push({ type: type, label: res.label, fluid: res.fluid, amount: demand[type], nodes: nodes });
    });

    clearResults();
    if (pools.length === 0) {
      dom.status.textContent = "Add at least one resource and an amount.";
      return;
    }
    if (problems.length > 0) {
      dom.status.textContent = "Can't be met anywhere. " + problems.join("; ") + ".";
      return;
    }
    sites = search(pools);
    if (sites.length === 0) {
      dom.status.textContent = "No site found.";
      return;
    }
    dom.status.textContent = "Best " + (sites.length === 1 ? "site" : sites.length + " sites") + ", tightest first";
    renderResults();
    drawSites();
    focusSite(0);
  }

  // ---- Map drawing --------------------------------------------------------------

  function ensureLayer() {
    if (!layer && window.MapApp && MapApp.map) {
      layer = L.layerGroup().addTo(MapApp.map);
    }
    return layer;
  }

  function drawSites() {
    if (!ensureLayer()) {
      return;
    }
    layer.clearLayers();
    // Inactive sites first so the active one draws on top.
    var order = sites.map(function(_, i) { return i; }).sort(function(a, b) {
      return (a === activeSite) - (b === activeSite);
    });
    order.forEach(function(i) {
      var site = sites[i];
      var color = SITE_COLORS[i % SITE_COLORS.length];
      var active = i === activeSite;
      var c = site.circle;
      L.circle([c.y, c.x], {
        radius: Math.max(c.r, 4),
        color: color,
        weight: active ? 2.5 : 1.5,
        opacity: active ? 1 : 0.55,
        fillColor: color,
        fillOpacity: active ? 0.08 : 0.03,
        dashArray: active ? null : "6 6",
        interactive: false,
      }).addTo(layer);
      if (!active) {
        return;
      }
      // Each picked node gets a ring plus a small permanent label -- the
      // resource-node layer may well be switched off, and "which ring is the
      // pure coal" is the whole answer.
      site.nodes.forEach(function(n) {
        var res = resources[n.type];
        L.circleMarker([n.y, n.x], {
          radius: 7,
          color: color,
          weight: 2.5,
          fillOpacity: 0,
          interactive: false,
        }).bindTooltip(
          nodeLabel(n) + " · " + n.purity.toLowerCase() + " · " + formatRate(n.rate, res.fluid),
          { permanent: true, direction: "top", offset: [0, -8], className: "siteFinderNodeLabel" }
        ).addTo(layer);
      });
    });
  }

  function focusSite(index) {
    activeSite = index;
    drawSites();
    renderResults();
    var site = sites[index];
    if (site && window.MapApp && MapApp.map) {
      var c = site.circle;
      var r = Math.max(c.r, 40);
      MapApp.map.fitBounds(L.latLngBounds([c.y - r, c.x - r], [c.y + r, c.x + r]), { padding: [60, 60], maxZoom: 4 });
    }
  }

  function clearResults() {
    sites = [];
    activeSite = -1;
    dom.results.innerHTML = "";
    dom.status.textContent = "";
    if (layer) {
      layer.clearLayers();
    }
  }

  // ---- Panel ------------------------------------------------------------------

  function renderRequests() {
    dom.requests.innerHTML = "";
    if (resourceOrder.length === 0) {
      dom.requests.appendChild(el("p", "toolHint", "No resource nodes in the loaded world."));
      dom.addBtn.disabled = true;
      dom.findBtn.disabled = true;
      return;
    }
    dom.addBtn.disabled = false;
    dom.findBtn.disabled = requests.length === 0;
    requests.forEach(function(request, index) {
      var row = el("div", "siteFinderRequest");
      var amount = el("input", "field siteFinderAmount");
      amount.type = "number";
      amount.min = "0";
      amount.step = "10";
      amount.value = String(request.amount);
      amount.setAttribute("aria-label", "Rate per minute");
      amount.addEventListener("input", function() {
        request.amount = parseFloat(amount.value) || 0;
      });
      amount.addEventListener("keydown", function(e) {
        if (e.key === "Enter") {
          runSearch();
        }
      });
      var select = el("select", "field siteFinderResource");
      select.setAttribute("aria-label", "Resource");
      resourceOrder.forEach(function(type) {
        var option = el("option", null, resources[type].label);
        option.value = type;
        select.appendChild(option);
      });
      select.value = request.resourceType;
      var unit = el("span", "siteFinderUnit", resources[request.resourceType].fluid ? "m³/min" : "/min");
      select.addEventListener("change", function() {
        request.resourceType = select.value;
        unit.textContent = resources[request.resourceType].fluid ? "m³/min" : "/min";
      });
      var remove = el("button", "btn btn-ghost btn-icon btn-sm");
      remove.type = "button";
      remove.title = "Remove";
      remove.setAttribute("aria-label", "Remove resource");
      remove.innerHTML = '<svg viewBox="0 0 24 24" width="14" height="14" aria-hidden="true"><path d="M6 6 18 18M18 6 6 18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>';
      remove.addEventListener("click", function() {
        requests.splice(index, 1);
        renderRequests();
      });
      row.appendChild(amount);
      row.appendChild(unit);
      row.appendChild(select);
      row.appendChild(remove);
      dom.requests.appendChild(row);
    });
  }

  // A well satellite reads "Crude Oil (Well)" wherever the resource also has
  // regular nodes, since the two need different extractors. Nitrogen only
  // exists in wells and keeps its plain name.
  function isMixedWell(n) {
    var res = resources[n.type];
    return n.kind === "well" && res.hasNodes;
  }

  function nodeLabel(n) {
    var label = resources[n.type].label.replace(/ Ore$/, "");
    return isMixedWell(n) ? label + " (Well)" : label;
  }

  function purityCounts(nodes) {
    var counts = { PURE: 0, NORMAL: 0, IMPURE: 0 };
    nodes.forEach(function(n) { counts[n.purity]++; });
    var parts = [];
    if (counts.PURE) parts.push(counts.PURE + " pure");
    if (counts.NORMAL) parts.push(counts.NORMAL + " normal");
    if (counts.IMPURE) parts.push(counts.IMPURE + " impure");
    return parts.join(", ");
  }

  // One result line per extraction kind: "Crude Oil" and "Crude Oil (Well)"
  // when a site uses both.
  function pickedLines(p) {
    var regular = p.nodes.filter(function(n) { return !isMixedWell(n); });
    var wells = p.nodes.filter(isMixedWell);
    var lines = [];
    [[regular, p.pool.label], [wells, p.pool.label + " (Well)"]].forEach(function(pair) {
      if (pair[0].length === 0) {
        return;
      }
      var total = pair[0].reduce(function(sum, n) { return sum + n.rate; }, 0);
      lines.push({ label: pair[1], text: formatRate(total, p.pool.fluid) + " · " + purityCounts(pair[0]) });
    });
    return lines;
  }

  function renderResults() {
    dom.results.innerHTML = "";
    sites.forEach(function(site, index) {
      var card = el("button", "siteFinderSite" + (index === activeSite ? " is-active" : ""));
      card.type = "button";
      card.style.setProperty("--site-color", SITE_COLORS[index % SITE_COLORS.length]);
      var head = el("div", "siteFinderSiteHead");
      head.appendChild(el("span", "siteFinderSiteIndex", String(index + 1)));
      head.appendChild(el("span", "siteFinderSiteRadius", formatMeters(site.circle.r * 2) + " across"));
      head.appendChild(el("span", "siteFinderSiteNodes", site.nodes.length + " node" + (site.nodes.length === 1 ? "" : "s")));
      card.appendChild(head);
      site.picked.forEach(function(p) {
        pickedLines(p).forEach(function(info) {
          var line = el("div", "siteFinderSiteLine");
          line.appendChild(el("span", "siteFinderSiteRes", info.label));
          line.appendChild(el("span", "siteFinderSiteAmt", info.text));
          card.appendChild(line);
        });
      });
      card.addEventListener("click", function() { focusSite(index); });
      dom.results.appendChild(card);
    });
  }

  dom.addBtn.addEventListener("click", function() {
    // Default the new row to a resource not requested yet.
    var used = {};
    requests.forEach(function(r) { used[r.resourceType] = true; });
    var type = resourceOrder.filter(function(t) { return !used[t]; })[0] || resourceOrder[0];
    requests.push({ resourceType: type, amount: resources[type].fluid ? 300 : 480 });
    renderRequests();
    var amounts = dom.requests.querySelectorAll(".siteFinderAmount");
    if (amounts.length) {
      amounts[amounts.length - 1].focus();
      amounts[amounts.length - 1].select();
    }
  });

  dom.findBtn.addEventListener("click", runSearch);

  // ---- Belt / pipe tier menu -----------------------------------------------
  //
  // The limit fields take any number; this menu offers the game's tiers. A
  // native <datalist> filters by what is typed (so a filled field hides the
  // other tiers) and places its popup wherever the browser likes, so this is
  // a small custom one: every tier, always, aligned under the field. It is
  // position:fixed on <body> so the scrolling panel body can't clip it.

  var tierMenu = el("div", "siteFinderTierMenu");
  tierMenu.setAttribute("role", "listbox");
  tierMenu.style.display = "none";
  document.body.appendChild(tierMenu);
  var tierInput = null; // the field the menu is open for
  var tierIndex = -1;   // keyboard-highlighted row

  function tierItems() {
    return tierMenu.querySelectorAll(".siteFinderTierItem");
  }

  function highlightTier(index) {
    var items = tierItems();
    tierIndex = index;
    for (var i = 0; i < items.length; i++) {
      items[i].classList.toggle("is-active", i === index);
    }
  }

  function placeTierMenu() {
    var rect = tierInput.getBoundingClientRect();
    tierMenu.style.left = rect.left + "px";
    tierMenu.style.width = rect.width + "px";
    var below = window.innerHeight - rect.bottom;
    if (below < tierMenu.offsetHeight + 8 && rect.top > below) {
      tierMenu.style.top = (rect.top - tierMenu.offsetHeight - 4) + "px";
    } else {
      tierMenu.style.top = (rect.bottom + 4) + "px";
    }
  }

  function openTierMenu(input, rates) {
    tierInput = input;
    tierMenu.innerHTML = "";
    var current = parseFloat(input.value);
    var selected = -1;
    Object.keys(rates).forEach(function(mk, i) {
      var item = el("div", "siteFinderTierItem");
      item.setAttribute("role", "option");
      item.appendChild(el("span", "siteFinderTierMk", "Mk." + mk));
      item.appendChild(el("span", "siteFinderTierRate", rates[mk].toLocaleString()));
      // mousedown, not click: keep focus in the field (no blur -> close).
      item.addEventListener("mousedown", function(e) {
        e.preventDefault();
        pickTier(rates[mk]);
      });
      item.addEventListener("mousemove", function() { highlightTier(i); });
      tierMenu.appendChild(item);
      if (rates[mk] === current) {
        selected = i;
      }
    });
    tierMenu.style.display = "";
    highlightTier(selected);
    placeTierMenu();
  }

  function closeTierMenu() {
    tierMenu.style.display = "none";
    tierInput = null;
    tierIndex = -1;
  }

  function pickTier(rate) {
    tierInput.value = String(rate);
    closeTierMenu();
  }

  function attachTierMenu(input, rates) {
    function open() {
      if (tierInput !== input) {
        openTierMenu(input, rates);
      }
    }
    input.addEventListener("focus", open);
    input.addEventListener("click", open);
    input.addEventListener("blur", function() {
      if (tierInput === input) {
        closeTierMenu();
      }
    });
    input.addEventListener("keydown", function(e) {
      if (tierInput !== input) {
        if (e.key === "ArrowDown" && e.altKey) {
          openTierMenu(input, rates);
          e.preventDefault();
        }
        return;
      }
      var count = tierItems().length;
      if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        // Arrows walk the tiers instead of nudging the number by 1.
        var step = e.key === "ArrowDown" ? 1 : -1;
        highlightTier(tierIndex < 0 ? (step > 0 ? 0 : count - 1) : (tierIndex + step + count) % count);
        e.preventDefault();
      } else if (e.key === "Enter" && tierIndex >= 0) {
        pickTier(rates[Object.keys(rates)[tierIndex]]);
        e.preventDefault();
      } else if (e.key !== "Escape" && e.key !== "Tab" && e.key !== "Shift") {
        // Typing a custom number: get the menu out of the way.
        closeTierMenu();
      }
    });
  }

  attachTierMenu(dom.belt, BELT_RATES);
  attachTierMenu(dom.pipe, PIPE_RATES);

  // The field moves when the panel scrolls or the window resizes.
  document.addEventListener("scroll", function() {
    if (tierInput) {
      placeTierMenu();
    }
  }, true);
  window.addEventListener("resize", function() {
    if (tierInput) {
      placeTierMenu();
    }
  });

  UI.onEscape(UI.LAYER.menu, function() {
    if (!tierInput) {
      return false;
    }
    closeTierMenu();
    return true;
  });

  SiteFinder.open = function() {
    Panels.openTool(dom.panel);
    ensureLayer();
    if (requests.length === 0 && resourceOrder.length > 0) {
      dom.addBtn.click();
    }
    drawSites();
  };

  SiteFinder.close = function() {
    closeTierMenu();
    Panels.closeTool(dom.panel);
  };

  // tools.js loads after this file, so resolve Tools at click time.
  document.getElementById("siteFinderPanelBack").addEventListener("click", function() {
    Tools.openLauncher();
  });
  document.getElementById("siteFinderPanelClose").addEventListener("click", SiteFinder.close);

  // Leaving the dock hides the drawn sites; reopening redraws the last search.
  Panels.registerTool(dom.panel, function() {
    closeTierMenu();
    if (layer) {
      layer.clearLayers();
    }
  });

  UI.onEscape(UI.LAYER.tool, function() {
    if (!Panels.isToolOpen(dom.panel)) {
      return false;
    }
    SiteFinder.close();
    return true;
  });
})();
