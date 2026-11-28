// Correctness + quality gate for map/static/map/steiner.js.
//
// The Steiner tree is a heuristic (the exact problem is NP-hard), so unlike
// check_emst.js this cannot demand the optimum everywhere. What it demands:
//
//   Always   -- the result is a tree (nodes - 1 edges, connected) spanning
//               every input point, the reported lengths and total match the
//               geometry, every junction has degree >= 3, and the total is
//               never longer than the plain minimum spanning tree.
//   Exact    -- the textbook cases come out optimal: three points (one Fermat
//               / median junction) and the square (two 120-degree junctions).
//   Near     -- on small random sets, X / Y results are compared against the
//               true optimum, found by brute force over the Hanan grid
//               (Hanan 1966: some optimal rectilinear Steiner tree only uses
//               junctions on the grid through the points' own X and Y lines).
//
// Then it prints the average saving over the spanning tree on larger random
// sets, plus timings, as a quality/performance report.
//
//   node tools/check_steiner.js [iterations]

"use strict";

const fs = require("fs");
const path = require("path");
const vm = require("vm");

const sandbox = {};
vm.createContext(sandbox);
for (const file of ["emst.js", "steiner.js"]) {
  const source = fs.readFileSync(path.join(__dirname, "..", "map", "static", "map", file), "utf8");
  vm.runInContext(source, sandbox, { filename: file });
}
vm.runInContext("this.Emst = Emst; this.Steiner = Steiner;", sandbox);
const { Emst, Steiner } = sandbox;

const iterations = parseInt(process.argv[2], 10) || 60;
let failures = 0;

function fail(message) {
  failures++;
  console.log("FAIL " + message);
}

const DIST = {
  euclidean: (ax, ay, bx, by) => Math.hypot(ax - bx, ay - by),
  rectilinear: (ax, ay, bx, by) => Math.abs(ax - bx) + Math.abs(ay - by),
};

// Deterministic PRNG so a failure reproduces.
let seed = 12345;
function rand() {
  seed = (seed * 1103515245 + 12345) & 0x7fffffff;
  return seed / 0x7fffffff;
}

// ---- Structural check ---------------------------------------------------------

function checkTree(name, xs, ys, metric, result) {
  const n = xs.length;
  const N = result.xs.length;
  const tol = 1e-6 * Math.max(1, result.mstTotal);
  for (let i = 0; i < n; i++) {
    if (result.xs[i] !== xs[i] || result.ys[i] !== ys[i]) {
      fail(name + ": terminal " + i + " moved");
      return;
    }
  }
  if (result.junctions !== N - n) {
    fail(name + ": junction count " + result.junctions + " != " + (N - n));
  }
  if (result.edges.length !== N - 1) {
    fail(name + ": " + result.edges.length + " edges for " + N + " nodes");
    return;
  }
  const parent = Array.from({ length: N }, (_, i) => i);
  const find = (x) => (parent[x] === x ? x : (parent[x] = find(parent[x])));
  const degree = new Array(N).fill(0);
  let total = 0;
  for (const edge of result.edges) {
    const len = DIST[metric](result.xs[edge.a], result.ys[edge.a], result.xs[edge.b], result.ys[edge.b]);
    if (Math.abs(len - edge.len) > 1e-6) {
      fail(name + ": edge length " + edge.len + " != geometry " + len);
    }
    total += len;
    degree[edge.a]++;
    degree[edge.b]++;
    parent[find(edge.a)] = find(edge.b);
  }
  const root = find(0);
  for (let i = 1; i < N; i++) {
    if (find(i) !== root) {
      fail(name + ": node " + i + " not connected");
      return;
    }
  }
  for (let s = n; s < N; s++) {
    if (degree[s] < 3) {
      fail(name + ": junction " + s + " has degree " + degree[s]);
    }
  }
  if (Math.abs(total - result.total) > tol) {
    fail(name + ": total " + result.total + " != sum " + total);
  }
  const mst = (metric === "rectilinear" ? Emst.rectilinear : Emst.euclidean)(xs, ys).total;
  if (Math.abs(mst - result.mstTotal) > tol) {
    fail(name + ": mstTotal " + result.mstTotal + " != MST " + mst);
  }
  if (result.total > mst + tol) {
    fail(name + ": Steiner " + result.total + " longer than MST " + mst);
  }
}

function solveChecked(name, xs, ys, metric) {
  const result = Steiner.solve(xs, ys, metric);
  checkTree(name, xs, ys, metric, result);
  return result;
}

function expectTotal(name, xs, ys, metric, expected) {
  const result = solveChecked(name, xs, ys, metric);
  if (Math.abs(result.total - expected) > 1e-6 * expected) {
    fail(name + ": total " + result.total + ", expected " + expected);
  } else {
    console.log("ok   " + name + " = " + result.total.toFixed(6));
  }
}

// ---- Exact rectilinear optimum (Hanan grid brute force) -----------------------

function rectilinearOptimum(xs, ys) {
  const n = xs.length;
  const gx = [...new Set(xs)].sort((a, b) => a - b);
  const gy = [...new Set(ys)].sort((a, b) => a - b);
  const taken = new Set(xs.map((x, i) => x + "," + ys[i]));
  const grid = [];
  for (const x of gx) {
    for (const y of gy) {
      if (!taken.has(x + "," + y)) {
        grid.push([x, y]);
      }
    }
  }
  let best = Emst.rectilinear(xs, ys).total;
  // An optimal tree needs at most n - 2 junctions.
  const chosen = [];
  function recurse(start) {
    if (chosen.length) {
      const ax = xs.concat(chosen.map((p) => p[0]));
      const ay = ys.concat(chosen.map((p) => p[1]));
      best = Math.min(best, Emst.rectilinear(ax, ay).total);
    }
    if (chosen.length === n - 2) {
      return;
    }
    for (let i = start; i < grid.length; i++) {
      chosen.push(grid[i]);
      recurse(i + 1);
      chosen.pop();
    }
  }
  recurse(0);
  return best;
}

// ---- Cases ---------------------------------------------------------------------

console.log("Exact cases");
// Equilateral triangle, side 100: one 120-degree junction, total 100 * sqrt(3).
expectTotal("euclidean equilateral triangle", [0, 100, 50], [0, 0, 50 * Math.sqrt(3)], "euclidean", 100 * Math.sqrt(3));
// Square, side 100: two junctions, total 100 * (1 + sqrt(3)).
expectTotal("euclidean square", [0, 100, 100, 0], [0, 0, 100, 100], "euclidean", 100 * (1 + Math.sqrt(3)));
// Obtuse (>120 degrees) triangle: no junction helps, equals the MST.
expectTotal("euclidean obtuse triangle", [0, 100, 50], [0, 0, 10], "euclidean", Emst.euclidean([0, 100, 50], [0, 0, 10]).total);
// Three points, X / Y: half the bounding-box perimeter.
expectTotal("rectilinear three points", [0, 100, 30], [0, 40, 90], "rectilinear", 100 + 90);
// Plus sign of 4 points around a centre: one junction in the middle.
expectTotal("rectilinear plus", [0, 100, 50, 50], [50, 50, 0, 100], "rectilinear", 200);
// Degenerate inputs.
solveChecked("duplicates", [5, 5, 5, 80, 80], [5, 5, 5, 20, 20], "euclidean");
solveChecked("duplicates L1", [5, 5, 5, 80, 80], [5, 5, 5, 20, 20], "rectilinear");
solveChecked("collinear", [0, 10, 20, 30, 40], [0, 0, 0, 0, 0], "euclidean");
solveChecked("collinear L1", [0, 10, 20, 30, 40], [0, 5, 10, 15, 20], "rectilinear");
solveChecked("two points", [0, 10], [0, 10], "euclidean");

console.log("\nX / Y vs exact optimum (Hanan brute force)");
for (const n of [4, 5, 6]) {
  let worst = 0, sum = 0, runs = Math.max(10, iterations >> (n - 3));
  for (let it = 0; it < runs; it++) {
    const xs = [], ys = [];
    for (let i = 0; i < n; i++) {
      xs.push(Math.round(rand() * 100));
      ys.push(Math.round(rand() * 100));
    }
    const result = solveChecked("random L1 n=" + n, xs, ys, "rectilinear");
    const optimum = rectilinearOptimum(xs, ys);
    if (result.total < optimum - 1e-6) {
      fail("n=" + n + ": below the brute-force optimum?! " + result.total + " < " + optimum);
    }
    const excess = result.total / optimum - 1;
    worst = Math.max(worst, excess);
    sum += excess;
  }
  console.log("n=" + n + ": " + runs + " sets, average " + (100 * sum / runs).toFixed(2)
    + "% over optimum, worst " + (100 * worst).toFixed(2) + "%");
  if (worst > 0.12) {
    fail("n=" + n + ": worst case " + (100 * worst).toFixed(1) + "% over the optimum");
  }
}

console.log("\nSaving over the spanning tree, random uniform points (map-sized coordinates)");
for (const metric of ["euclidean", "rectilinear"]) {
  for (const n of [10, 40, 100, 1000, 10000]) {
    const runs = n >= 10000 ? 1 : n >= 1000 ? 3 : Math.max(5, iterations >> 2);
    let saving = 0, ms = 0, junctions = 0, rounds = 0;
    for (let it = 0; it < runs; it++) {
      const xs = [], ys = [];
      for (let i = 0; i < n; i++) {
        xs.push(rand() * 8192);
        ys.push(rand() * 8192);
      }
      const started = process.hrtime.bigint();
      const result = Steiner.solve(xs, ys, metric);
      ms += Number(process.hrtime.bigint() - started) / 1e6;
      if (n <= 1000) {
        checkTree(metric + " random n=" + n, xs, ys, metric, result);
      }
      saving += 1 - result.total / result.mstTotal;
      junctions += result.junctions;
      rounds += result.rounds;
    }
    console.log(metric.padEnd(12) + " n=" + String(n).padEnd(6) + (100 * saving / runs).toFixed(2).padStart(6)
      + "% shorter, " + Math.round(junctions / runs) + " junctions, "
      + (rounds / runs).toFixed(1) + " rounds, " + (ms / runs).toFixed(1) + " ms");
  }
}

// Grid of points (lots of ties / co-circular sets).
const gx = [], gy = [];
for (let i = 0; i < 12; i++) {
  for (let j = 0; j < 12; j++) {
    gx.push(i * 50);
    gy.push(j * 50);
  }
}
solveChecked("grid", gx, gy, "euclidean");
solveChecked("grid L1", gx, gy, "rectilinear");

console.log(failures ? "\n" + failures + " FAILURE(S)" : "\nAll Steiner checks passed.");
process.exit(failures ? 1 : 0);
