// Steiner trees for the "Optimal network finder" (see network.js): the
// shortest network joining a set of points when the network may ALSO branch
// at new junctions of its own -- a splitter or merger on a belt, a rail
// junction, a power pole -- rather than only at the given points.
//
// A minimum spanning tree (emst.js) may only meet at the given points, so
// three machines in a triangle get two sides of the triangle; the Steiner
// tree meets in a "Y" in the middle. The saving over the spanning tree is
// bounded: at most ~13.4% for straight links (the Steiner ratio, sqrt(3)/2)
// and at most 1/3 for X / Y only links, where it is also largest in practice
// (two L-shaped links leaving one point along the same leg pay for that
// stretch twice; a junction lets them share it).
//
// Finding the optimum is NP-hard in both metrics, so this is a heuristic --
// but a monotone one built on the exact spanning tree, so it can only ever
// return something SHORTER than (or equal to) the spanning tree, never longer:
//
//   repeat:
//     1. tree := exact MST over terminals + current junctions (emst.js)
//        -- never longer than the tree the previous round ended with, since
//        that is one of the spanning trees it chooses among;
//     2. drop junctions left with degree <= 2 (by the triangle inequality,
//        joining their neighbours directly is never longer), and merge any
//        junction sitting on top of a neighbour;
//     3. move every junction to the best spot for its neighbours -- the
//        coordinate-wise median for X / Y (exact), the geometric median for
//        straight links (Fermat point at degree 3, Weiszfeld otherwise);
//     4. for every pair of links sharing an endpoint, the junction that would
//        replace them with a "Y" (the median of the three ends / their Fermat
//        point) and what it would save; insert the best such junctions that
//        do not share a link. None left -> done.
//
// Step 4 is the classic "overlap" move of rectilinear Steiner heuristics and
// the Fermat-point move of the Euclidean ones; steps 1-3 are what let a
// junction found in one round be re-wired and re-placed by the next. Every
// round is O(n log n) (the MST dominates), so this runs on the same
// tens-of-thousands of points the spanning tree does.
//
// tools/check_steiner.js gates it: always a valid tree, never longer than the
// MST, and within a small margin of the exact optimum on brute-forced cases.
//
// Steiner.solve(xs, ys, metric) with metric "euclidean" | "rectilinear":
//   { xs, ys,          -- terminals first (same indices as the input), then
//                         the junctions
//     junctions,       -- how many junction nodes were added
//     edges: [{a, b, len}], total,
//     mstTotal,        -- the plain spanning tree's length, for comparison
//     rounds }

var Steiner = {};

(function() {
  "use strict";

  var MAX_ROUNDS = 60;
  var RELOCATE_SWEEPS = 6;
  var WEISZFELD_STEPS = 60;
  var EPS = 1e-7; // Map pixels: far below anything visible, far above float noise.

  // ---- Metrics ---------------------------------------------------------------

  function l1(ax, ay, bx, by) {
    return Math.abs(ax - bx) + Math.abs(ay - by);
  }

  function l2(ax, ay, bx, by) {
    return Math.hypot(ax - bx, ay - by);
  }

  function median3(a, b, c) {
    return Math.max(Math.min(a, b), Math.min(Math.max(a, b), c));
  }

  function medianOf(values) {
    var sorted = values.slice().sort(function(p, q) { return p - q; });
    var mid = sorted.length >> 1;
    // Any value between the two middle ones is optimal for an even count;
    // the midpoint is just the deterministic choice.
    return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
  }

  // Fermat point of a triangle: the point minimising the summed distance to
  // its corners. If any angle is >= 120 degrees it is that corner; otherwise
  // it is the point seeing every side at 120 degrees, whose barycentric
  // coordinates are (a / sin(A + 60deg) : b / sin(B + 60deg) : c / sin(C + 60deg)).
  function fermat3(ax, ay, bx, by, cx, cy) {
    var a = l2(bx, by, cx, cy); // Side opposite A.
    var b = l2(ax, ay, cx, cy);
    var c = l2(ax, ay, bx, by);
    if (a < EPS || b < EPS || c < EPS) {
      // Two corners coincide: the doubled corner is optimal.
      return a < EPS ? [bx, by] : (b < EPS ? [ax, ay] : [ax, ay]);
    }
    var cosA = (b * b + c * c - a * a) / (2 * b * c);
    var cosB = (a * a + c * c - b * b) / (2 * a * c);
    var cosC = (a * a + b * b - c * c) / (2 * a * b);
    if (cosA <= -0.5) { return [ax, ay]; }
    if (cosB <= -0.5) { return [bx, by]; }
    if (cosC <= -0.5) { return [cx, cy]; }
    var third = Math.PI / 3;
    var wa = a / Math.sin(Math.acos(cosA) + third);
    var wb = b / Math.sin(Math.acos(cosB) + third);
    var wc = c / Math.sin(Math.acos(cosC) + third);
    var w = wa + wb + wc;
    return [(wa * ax + wb * bx + wc * cx) / w, (wa * ay + wb * by + wc * cy) / w];
  }

  // Geometric median (Weiszfeld), started from the current position. Used
  // for straight-link junctions of degree 4+; degree 3 has the closed form.
  function weiszfeld(px, py, nx, ny) {
    var x = px, y = py;
    for (var step = 0; step < WEISZFELD_STEPS; step++) {
      var sx = 0, sy = 0, sw = 0;
      for (var i = 0; i < nx.length; i++) {
        var d = l2(x, y, nx[i], ny[i]);
        if (d < EPS) {
          return [nx[i], ny[i]]; // Sitting on a neighbour: a merge for step 2.
        }
        sx += nx[i] / d;
        sy += ny[i] / d;
        sw += 1 / d;
      }
      var nxp = sx / sw, nyp = sy / sw;
      var moved = l2(x, y, nxp, nyp);
      x = nxp;
      y = nyp;
      if (moved < EPS) {
        break;
      }
    }
    return [x, y];
  }

  var METRICS = {
    euclidean: {
      dist: l2,
      mst: function(xs, ys) { return Emst.euclidean(xs, ys); },
      point3: fermat3,
      relocate: function(px, py, nx, ny) {
        return nx.length === 3
          ? fermat3(nx[0], ny[0], nx[1], ny[1], nx[2], ny[2])
          : weiszfeld(px, py, nx, ny);
      },
    },
    rectilinear: {
      dist: l1,
      mst: function(xs, ys) { return Emst.rectilinear(xs, ys); },
      point3: function(ax, ay, bx, by, cx, cy) {
        return [median3(ax, bx, cx), median3(ay, by, cy)];
      },
      relocate: function(px, py, nx, ny) {
        return [medianOf(nx), medianOf(ny)];
      },
    },
  };

  // ---- Tree bookkeeping --------------------------------------------------------

  function adjacencyOf(count, edges) {
    var adj = new Array(count);
    for (var i = 0; i < count; i++) {
      adj[i] = new Set();
    }
    edges.forEach(function(edge) {
      if (edge.a !== edge.b) {
        adj[edge.a].add(edge.b);
        adj[edge.b].add(edge.a);
      }
    });
    return adj;
  }

  // Step 2: junctions of degree <= 2 go (degree 2 -> its neighbours joined
  // directly), junctions on top of a neighbour are merged into it. Terminals
  // (index < n) are never removed. Returns compacted node arrays + edges.
  function simplify(n, xs, ys, adj, dist) {
    var count = xs.length;
    var alive = new Uint8Array(count).fill(1);
    var queue = [];
    for (var s = n; s < count; s++) {
      queue.push(s);
    }
    while (queue.length) {
      var v = queue.pop();
      if (v < n || !alive[v]) {
        continue;
      }
      var neighbours = Array.from(adj[v]);
      var target = -1;
      for (var k = 0; k < neighbours.length; k++) {
        if (dist(xs[v], ys[v], xs[neighbours[k]], ys[neighbours[k]]) < EPS) {
          // Prefer merging into a terminal: it stays put.
          if (target === -1 || neighbours[k] < n) {
            target = neighbours[k];
          }
        }
      }
      if (target === -1 && neighbours.length > 2) {
        continue;
      }
      alive[v] = 0;
      neighbours.forEach(function(u) { adj[u].delete(v); });
      if (target !== -1) {
        neighbours.forEach(function(u) {
          if (u !== target) {
            adj[u].add(target);
            adj[target].add(u);
          }
        });
        queue.push(target);
      } else if (neighbours.length === 2) {
        adj[neighbours[0]].add(neighbours[1]);
        adj[neighbours[1]].add(neighbours[0]);
      }
      neighbours.forEach(function(u) { queue.push(u); });
      adj[v].clear();
    }

    var remap = new Int32Array(count).fill(-1);
    var outX = [], outY = [];
    for (var i = 0; i < count; i++) {
      if (alive[i]) {
        remap[i] = outX.length;
        outX.push(xs[i]);
        outY.push(ys[i]);
      }
    }
    var edges = [];
    for (i = 0; i < count; i++) {
      if (!alive[i]) {
        continue;
      }
      adj[i].forEach(function(j) {
        if (i < j && alive[j]) {
          edges.push({ a: remap[i], b: remap[j] });
        }
      });
    }
    return { xs: outX, ys: outY, edges: edges };
  }

  function totalLength(xs, ys, edges, dist) {
    var total = 0;
    edges.forEach(function(edge) {
      edge.len = dist(xs[edge.a], ys[edge.a], xs[edge.b], ys[edge.b]);
      total += edge.len;
    });
    return total;
  }

  // Step 3: Gauss-Seidel sweeps, each junction moved to the optimum for its
  // current neighbours. Each move can only shorten the tree.
  function relocate(n, xs, ys, adj, metric) {
    for (var sweep = 0; sweep < RELOCATE_SWEEPS; sweep++) {
      var moved = 0;
      for (var s = n; s < xs.length; s++) {
        var nx = [], ny = [];
        adj[s].forEach(function(u) {
          nx.push(xs[u]);
          ny.push(ys[u]);
        });
        if (nx.length < 3) {
          continue;
        }
        var p = metric.relocate(xs[s], ys[s], nx, ny);
        moved = Math.max(moved, Math.abs(p[0] - xs[s]) + Math.abs(p[1] - ys[s]));
        xs[s] = p[0];
        ys[s] = p[1];
      }
      if (moved < EPS) {
        break;
      }
    }
  }

  // Step 4: for every pair of links meeting at a node, the junction that
  // would turn them into a "Y" and what it saves; the best ones not sharing
  // a link are returned as new junction coordinates.
  function findJunctions(xs, ys, adj, metric) {
    var dist = metric.dist;
    var candidates = [];
    for (var v = 0; v < xs.length; v++) {
      var nb = Array.from(adj[v]);
      for (var i = 0; i < nb.length; i++) {
        for (var j = i + 1; j < nb.length; j++) {
          var u = nb[i], w = nb[j];
          var p = metric.point3(xs[v], ys[v], xs[u], ys[u], xs[w], ys[w]);
          var gain = dist(xs[v], ys[v], xs[u], ys[u]) + dist(xs[v], ys[v], xs[w], ys[w])
            - dist(p[0], p[1], xs[v], ys[v]) - dist(p[0], p[1], xs[u], ys[u]) - dist(p[0], p[1], xs[w], ys[w]);
          if (gain > EPS) {
            candidates.push({ v: v, u: u, w: w, x: p[0], y: p[1], gain: gain });
          }
        }
      }
    }
    candidates.sort(function(a, b) { return b.gain - a.gain; });
    var used = new Set();
    var count = xs.length;
    function key(a, b) {
      return a < b ? a * count + b : b * count + a;
    }
    var picked = [];
    candidates.forEach(function(c) {
      var k1 = key(c.v, c.u), k2 = key(c.v, c.w);
      if (used.has(k1) || used.has(k2)) {
        return;
      }
      used.add(k1);
      used.add(k2);
      picked.push(c);
    });
    return picked;
  }

  // ---- Small X / Y networks: batched iterated 1-Steiner -----------------------
  //
  // On a handful of points the local moves above can miss a junction that
  // only pays off between links that do not touch. For X / Y links, some
  // optimal tree only ever branches on the HANAN GRID -- the crossings of
  // every point's own X and Y lines (Hanan 1966) -- so for small inputs it is
  // affordable to simply try every grid crossing: add whichever ones shorten
  // the spanning tree, best first, drop junctions that end up with degree
  // <= 2, and repeat until no crossing helps (Kahng & Robins' batched
  // iterated 1-Steiner). That is O(n^2) candidates, each priced with an
  // O(N log N) Kruskal (see totalWithPoint), so it is capped at
  // HANAN_MAX_POINTS.
  var HANAN_MAX_POINTS = 40;
  var HANAN_MAX_PASSES = 12;

  // Length of the MST of the current nodes plus one extra point at (x, y).
  // The new MST only ever uses the current tree's edges plus edges to the
  // new point (any other edge is the longest on some cycle of the old tree),
  // so it is a Kruskal over 2N - 1 edges instead of a fresh N^2 Prim.
  function treeEdgesSorted(xs, ys, metric) {
    return metric.mst(xs, ys).edges.slice().sort(function(a, b) { return a.len - b.len; });
  }

  function totalWithPoint(xs, ys, treeEdges, x, y) {
    var count = xs.length;
    var star = new Array(count);
    for (var i = 0; i < count; i++) {
      star[i] = { a: i, b: count, len: l1(xs[i], ys[i], x, y) };
    }
    star.sort(function(a, b) { return a.len - b.len; });
    var parent = new Int32Array(count + 1);
    for (i = 0; i <= count; i++) {
      parent[i] = i;
    }
    function find(v) {
      while (parent[v] !== v) {
        parent[v] = parent[parent[v]];
        v = parent[v];
      }
      return v;
    }
    var total = 0, joined = 0, ti = 0, si = 0;
    while (joined < count) {
      var edge = (si >= star.length || (ti < treeEdges.length && treeEdges[ti].len <= star[si].len))
        ? treeEdges[ti++] : star[si++];
      var ra = find(edge.a), rb = find(edge.b);
      if (ra !== rb) {
        parent[ra] = rb;
        total += edge.len;
        joined++;
      }
    }
    return total;
  }

  function hananRefine(n, xs, ys, metric) {
    var gx = Array.from(new Set(xs.slice(0, n))).sort(function(a, b) { return a - b; });
    var gy = Array.from(new Set(ys.slice(0, n))).sort(function(a, b) { return a - b; });
    for (var pass = 0; pass < HANAN_MAX_PASSES; pass++) {
      var occupied = new Set();
      for (var i = 0; i < xs.length; i++) {
        occupied.add(xs[i] + "," + ys[i]);
      }
      var treeEdges = treeEdgesSorted(xs, ys, metric);
      var base = 0;
      treeEdges.forEach(function(edge) { base += edge.len; });
      var gains = [];
      gx.forEach(function(x) {
        gy.forEach(function(y) {
          if (occupied.has(x + "," + y)) {
            return;
          }
          var gain = base - totalWithPoint(xs, ys, treeEdges, x, y);
          if (gain > EPS) {
            gains.push({ x: x, y: y, gain: gain });
          }
        });
      });
      if (!gains.length) {
        break;
      }
      gains.sort(function(a, b) { return b.gain - a.gain; });
      // Batched: walk the list best-first, keeping each crossing only if it
      // still helps given the ones already kept.
      var current = base;
      gains.forEach(function(c) {
        var withIt = totalWithPoint(xs, ys, treeEdges, c.x, c.y);
        if (withIt < current - EPS) {
          xs.push(c.x);
          ys.push(c.y);
          treeEdges = treeEdgesSorted(xs, ys, metric);
          current = withIt;
        }
      });
      var tree = metric.mst(xs, ys);
      var simple = simplify(n, xs, ys, adjacencyOf(xs.length, tree.edges), metric.dist);
      xs = simple.xs;
      ys = simple.ys;
    }
    return { xs: xs, ys: ys };
  }

  // ---- Entry point ----------------------------------------------------------------

  Steiner.solve = function(inputXs, inputYs, metricName) {
    var metric = METRICS[metricName === "rectilinear" ? "rectilinear" : "euclidean"];
    var n = inputXs.length;
    var xs = Array.prototype.slice.call(inputXs);
    var ys = Array.prototype.slice.call(inputYs);
    if (n < 3) {
      var small = metric.mst(xs, ys);
      return { xs: xs, ys: ys, junctions: 0, edges: small.edges, total: small.total,
               mstTotal: small.total, rounds: 0 };
    }

    var mstTotal = 0;
    var best = null;
    var rounds = 0;
    for (; rounds < MAX_ROUNDS; rounds++) {
      var tree = metric.mst(xs, ys);
      if (rounds === 0) {
        mstTotal = tree.total;
      }
      var simple = simplify(n, xs, ys, adjacencyOf(xs.length, tree.edges), metric.dist);
      xs = simple.xs;
      ys = simple.ys;
      var adj = adjacencyOf(xs.length, simple.edges);
      relocate(n, xs, ys, adj, metric);
      // Relocation can land a junction on a neighbour (or leave it pointless);
      // tidy up before measuring so the snapshot is a clean tree.
      simple = simplify(n, xs, ys, adj, metric.dist);
      xs = simple.xs;
      ys = simple.ys;
      var total = totalLength(xs, ys, simple.edges, metric.dist);

      var improved = !best || total < best.total - EPS * Math.max(1, best.total) * 1e-3;
      if (!best || total < best.total) {
        best = { xs: xs.slice(), ys: ys.slice(), edges: simple.edges, total: total };
      }
      if (!improved && rounds > 0) {
        break;
      }

      var picked = findJunctions(xs, ys, adjacencyOf(xs.length, simple.edges), metric);
      if (!picked.length) {
        break;
      }
      picked.forEach(function(c) {
        xs.push(c.x);
        ys.push(c.y);
      });
    }

    if (metric === METRICS.rectilinear && n <= HANAN_MAX_POINTS) {
      var refined = hananRefine(n, best.xs.slice(), best.ys.slice(), metric);
      var refinedTree = metric.mst(refined.xs, refined.ys);
      var tidy = simplify(n, refined.xs, refined.ys, adjacencyOf(refined.xs.length, refinedTree.edges), metric.dist);
      var refinedTotal = totalLength(tidy.xs, tidy.ys, tidy.edges, metric.dist);
      if (refinedTotal < best.total) {
        best = { xs: tidy.xs, ys: tidy.ys, edges: tidy.edges, total: refinedTotal };
      }
    }

    // The heuristic is monotone, but guard anyway: never hand back something
    // longer than the plain spanning tree.
    if (best.total > mstTotal) {
      var mst = metric.mst(inputXs, inputYs);
      return { xs: Array.prototype.slice.call(inputXs), ys: Array.prototype.slice.call(inputYs),
               junctions: 0, edges: mst.edges, total: mst.total, mstTotal: mst.total, rounds: rounds };
    }
    return {
      xs: best.xs,
      ys: best.ys,
      junctions: best.xs.length - n,
      edges: best.edges,
      total: best.total,
      mstTotal: mstTotal,
      rounds: rounds,
    };
  };
})();
