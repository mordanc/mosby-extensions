// Tests for the parts of index.js that touch no DOM. Run from the repo's
// folder: node --test tests/plan-map/index.test.js
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { blockers, checkPlan, completeParents, layoutPlan, parseMarkdown, toggleDone, topLevelPlans } from "../../extensions/plan-map/index.js";

const subSample = JSON.parse(readFileSync(new URL("./plans/dino-run-demo-player.json", import.meta.url), "utf8"));

const sample = JSON.parse(readFileSync(new URL("./plans/dino-run-demo.json", import.meta.url), "utf8"));
const plan = (nodes) => ({ type: "plan", title: "T", nodes });

// Every edge bends only in gaps, and no straight part along a lane crosses a
// box: the property the layout promises.
function assertNoEdgeBehindABox(layout) {
  const boxes = new Set([...layout.nodes.values()].map((n) => `${n.lane}:${n.col}`));
  for (const e of layout.edges) {
    const pts = e.points;
    assert.deepEqual([pts[0].x, pts[0].y], [layout.nodes.get(e.from).col, layout.nodes.get(e.from).lane]);
    const end = pts[pts.length - 1];
    assert.deepEqual([end.x, end.y], [layout.nodes.get(e.to).col, layout.nodes.get(e.to).lane]);
    for (let i = 1; i < pts.length; i++) {
      const a = pts[i - 1], b = pts[i];
      assert.ok(a.x === b.x || a.y === b.y, `${e.from}→${e.to} has a slanted part`);
      if (a.x === b.x) {
        if (a.y !== b.y) assert.ok(!Number.isInteger(a.x), `${e.from}→${e.to} turns inside a column`);
        continue;
      }
      if (!Number.isInteger(a.y)) continue; // a gutter between lanes
      const [lo, hi] = [Math.min(a.x, b.x), Math.max(a.x, b.x)];
      for (let c = Math.floor(lo) + 1; c < hi; c++) {
        if (c > lo) assert.ok(!boxes.has(`${a.y}:${c}`), `${e.from}→${e.to} passes behind the box at lane ${a.y}, column ${c}`);
      }
    }
  }
}

test("the sample plan checks clean", () => {
  const { plan: p, errors } = checkPlan(sample);
  assert.deepEqual(errors, []);
  assert.equal(p.start, "scene");
  assert.equal(p.goal, "goal");
});

test("the sample reads left to right: start alone first, goal alone last, optional steps off the main lane", () => {
  const { plan: p } = checkPlan(sample);
  const layout = layoutPlan(p);
  const at = [...layout.nodes];
  assert.deepEqual(at.filter(([, n]) => n.col === 0).map(([id]) => id), ["scene"]);
  assert.deepEqual(at.filter(([, n]) => n.col === layout.cols - 1).map(([id]) => id), ["goal"]);
  for (const [id, n] of at) assert.equal(n.lane === 0, !p.nodes.get(id).optional, id);
  // Branches go both up and down.
  assert.ok(layout.minLane < 0 && layout.maxLane > 0);
  assertNoEdgeBehindABox(layout);
});

test("a branch continues in its own lane and rejoins", () => {
  const { plan: p } = checkPlan(sample);
  const { nodes } = layoutPlan(p);
  assert.equal(nodes.get("duck").lane, nodes.get("flyers").lane);
  assert.equal(nodes.get("flyers").col, nodes.get("duck").col + 1);
});

test("two errors at once: two goals and a next to nowhere", () => {
  const broken = structuredClone(sample);
  broken.nodes.find((n) => n.id === "score").next = [];
  broken.nodes.find((n) => n.id === "input").next = ["nowhere"];
  const { plan: p, errors } = checkPlan(broken);
  assert.equal(p, null);
  assert.ok(errors.some((e) => e.includes('"nowhere"')), errors.join("\n"));
  broken.nodes.find((n) => n.id === "input").next = ["player"];
  const again = checkPlan(broken).errors;
  assert.ok(again.some((e) => e.includes("2 goals") && e.includes('"score"') && e.includes('"goal"')), again.join("\n"));
});

test("checking names what's wrong", () => {
  assert.deepEqual(checkPlan([]).errors, ["The file isn't a JSON object."]);
  assert.ok(checkPlan({ type: "plan", nodes: [] }).errors[0].includes('"nodes"'));
  const dup = checkPlan(plan([{ id: "a", label: "A", next: ["b"] }, { id: "b", label: "B" }, { id: "b", label: "B2" }]));
  assert.ok(dup.errors.some((e) => e.includes('Two nodes have the id "b"')), dup.errors.join("\n"));
  const unlabelled = checkPlan(plan([{ id: "a", next: ["b"] }, { id: "b", label: "B" }]));
  assert.ok(unlabelled.errors.some((e) => e.includes('"a" has no "label"')));
  const starts = checkPlan(plan([{ id: "a", label: "A", next: ["c"] }, { id: "b", label: "B", next: ["c"] }, { id: "c", label: "C" }]));
  assert.ok(starts.errors.some((e) => e.includes('2 starts') && e.includes('"a", "b"')), starts.errors.join("\n"));
  const marker = checkPlan({ nodes: [{ id: "a", label: "A" }] });
  assert.ok(marker.errors.some((e) => e.includes('"type": "plan"')));
});

test("a cycle is named", () => {
  const { errors } = checkPlan(
    plan([
      { id: "s", label: "S", next: ["a"] },
      { id: "a", label: "A", next: ["b"] },
      { id: "b", label: "B", next: ["a", "g"] },
      { id: "g", label: "G" },
    ]),
  );
  assert.ok(errors.some((e) => e.includes('"a" → "b" → "a"')), errors.join("\n"));
});

test("a shortcut past a box on the same lane goes round it", () => {
  const { plan: p } = checkPlan(
    plan([
      { id: "a", label: "A", next: ["b", "c"] },
      { id: "b", label: "B", next: ["c"] },
      { id: "c", label: "C" },
    ]),
  );
  const layout = layoutPlan(p);
  assert.deepEqual([...layout.nodes.values()].map((n) => n.lane), [0, 0, 0]);
  const shortcut = layout.edges.find((e) => e.from === "a" && e.to === "c");
  assert.ok(shortcut.points.some((q) => !Number.isInteger(q.y)), "it should use a gutter");
  assertNoEdgeBehindABox(layout);
});

test("random plans never put an edge behind a box", () => {
  let seed = 7;
  const rand = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);
  for (let round = 0; round < 300; round++) {
    const n = 2 + Math.floor(rand() * 14);
    const nodes = Array.from({ length: n }, (_, i) => ({ id: `n${i}`, label: `N${i}`, next: new Set(), optional: rand() < 0.3 }));
    for (let i = 1; i < n; i++) nodes[Math.floor(rand() * i)].next.add(`n${i}`);
    for (let i = 0; i < n - 1; i++) nodes[i].next.add(`n${i + 1 + Math.floor(rand() * (n - 1 - i))}`);
    for (let k = 0; k < n; k++) {
      const i = Math.floor(rand() * (n - 1));
      nodes[i].next.add(`n${i + 1 + Math.floor(rand() * (n - 1 - i))}`);
    }
    const { plan: p, errors } = checkPlan(plan(nodes.map((x) => ({ ...x, next: [...x.next] }))));
    assert.deepEqual(errors, [], `round ${round}`);
    const layout = layoutPlan(p);
    assert.equal(layout.nodes.size, n);
    assertNoEdgeBehindABox(layout);
    // No two steps share a place.
    assert.equal(new Set([...layout.nodes.values()].map((q) => `${q.lane}:${q.col}`)).size, n);
  }
});

test("markdown: blocks", () => {
  const blocks = parseMarkdown("# Title\n\nOne\nline.\n\n- a\n- b\n  more\n\n1. x\n2. y\n\n```\ncode *not* parsed\n```");
  assert.deepEqual(
    blocks.map((b) => b.type),
    ["h", "p", "ul", "ol", "code"],
  );
  assert.deepEqual(blocks[1].inline, [{ type: "text", text: "One line." }]);
  assert.deepEqual(blocks[2].items[1], [{ type: "text", text: "b more" }]);
  assert.equal(blocks[4].text, "code *not* parsed");
});

test("markdown: inline", () => {
  const [p] = parseMarkdown("Use `jump`, **bold _both_**, *it*, a snake_case_name and [docs](https://x.y) or [a file](project.godot).");
  assert.deepEqual(p.inline, [
    { type: "text", text: "Use " },
    { type: "code", text: "jump" },
    { type: "text", text: ", " },
    { type: "b", children: [{ type: "text", text: "bold " }, { type: "i", children: [{ type: "text", text: "both" }] }] },
    { type: "text", text: ", " },
    { type: "i", children: [{ type: "text", text: "it" }] },
    { type: "text", text: ", a snake_case_name and " },
    { type: "link", href: "https://x.y", children: [{ type: "text", text: "docs" }] },
    { type: "text", text: " or " },
    { type: "link", href: "project.godot", children: [{ type: "text", text: "a file" }] },
    { type: "text", text: "." },
  ]);
});

test("toggleDone marks a step complete, then incomplete", () => {
  assert.deepEqual(toggleDone([], "b"), ["b"]);
  assert.deepEqual(toggleDone(["c", "a"], "b"), ["a", "b", "c"]);
  assert.deepEqual(toggleDone(["a", "b"], "a"), ["b"]);
  assert.deepEqual(toggleDone(["a", "a"], "b"), ["a", "b"]);
  const ids = ["a"];
  toggleDone(ids, "b");
  assert.deepEqual(ids, ["a"], "leaves the list it was given alone");
});

test("blockers lists the required steps leading to a step that aren't complete", () => {
  // a → b → d, a → c (optional) → d, d → e
  const { plan: p } = checkPlan(plan([
    { id: "a", label: "A", next: ["b", "c"] },
    { id: "b", label: "B", next: ["d"] },
    { id: "c", label: "C", next: ["d"], optional: true },
    { id: "d", label: "D", next: ["e"] },
    { id: "e", label: "E" },
  ]));
  assert.deepEqual(blockers(p, [], "a"), []);
  assert.deepEqual(blockers(p, [], "e"), ["a", "b", "d"]);
  assert.deepEqual(blockers(p, ["a"], "d"), ["b"]);
  assert.deepEqual(blockers(p, ["a", "b"], "d"), [], "an optional step left undone doesn't block");
  assert.deepEqual(blockers(p, ["b", "d"], "e"), ["a"], "steps further back count too");
  assert.deepEqual(blockers(p, [], "c"), ["a"]);
});

test("completeParents marks a step complete once its sub map's required steps are", () => {
  const entry = (path, nodes) => ({ path, title: path, json: plan(nodes) });
  const plans = [
    entry("plans/top.json", [{ id: "x", label: "X", next: ["y"], submap: "plans/mid.json" }, { id: "y", label: "Y" }]),
    entry("plans/mid.json", [{ id: "m", label: "M", next: ["n"] }, { id: "n", label: "N", submap: "plans/sub.json" }]),
    entry("plans/sub.json", [{ id: "a", label: "A", next: ["b"] }, { id: "b", label: "B", next: ["c"], optional: true }, { id: "c", label: "C" }]),
    { path: "plans/bad.json", title: "bad", error: "x" },
  ];
  const before = { "plans/sub.json": ["a"] };
  assert.deepEqual(completeParents(before, plans, "plans/sub.json"), before, "not while a required step is left");
  assert.deepEqual(completeParents({ "plans/sub.json": ["a", "c"] }, plans, "plans/sub.json"), {
    "plans/sub.json": ["a", "c"],
    "plans/mid.json": ["n"],
  }, "an optional step needn't be complete; mid still has m left");
  const all = { "plans/sub.json": ["a", "c"], "plans/mid.json": ["m"] };
  assert.deepEqual(completeParents(all, plans, "plans/sub.json"), {
    "plans/sub.json": ["a", "c"],
    "plans/mid.json": ["m", "n"],
    "plans/top.json": ["x"],
  }, "and on up");
  assert.deepEqual(all, { "plans/sub.json": ["a", "c"], "plans/mid.json": ["m"] }, "leaves what it was given alone");
});

test("a step's sub map is kept, and the sample's sub map checks clean", () => {
  const { plan: p, errors } = checkPlan(sample);
  assert.deepEqual(errors, []);
  assert.equal(p.nodes.get("player").submap, "plans/dino-run-demo-player.json");
  assert.equal(p.nodes.get("scene").submap, null);
  assert.deepEqual(checkPlan(subSample).errors, []);
});

test("a sub map must be a .json file in plans/", () => {
  for (const submap of ["other/x.json", "plans/x.txt", 3, ""]) {
    const { plan: p, errors } = checkPlan(plan([{ id: "a", label: "A", next: ["b"], submap }, { id: "b", label: "B" }]));
    assert.equal(p, null);
    assert.deepEqual(errors, ['"a": "submap" isn\'t the path of a .json file in plans/.']);
  }
});

test("topLevelPlans hides sub maps, but not every plan when they only open each other", () => {
  const entry = (path, ...subs) => ({ path, title: path, json: plan(subs.map((s, i) => ({ id: `n${i}`, label: "N", submap: s }))) });
  const found = [entry("plans/a.json", "plans/b.json"), entry("plans/b.json", "plans/c.json"), entry("plans/c.json"), { path: "plans/bad.json", title: "bad", error: "x" }];
  assert.deepEqual(topLevelPlans(found).map((p) => p.path), ["plans/a.json", "plans/bad.json"]);
  const loop = [entry("plans/a.json", "plans/b.json"), entry("plans/b.json", "plans/a.json")];
  assert.deepEqual(topLevelPlans(loop).map((p) => p.path), ["plans/a.json", "plans/b.json"]);
  // A plan that opens itself is still offered.
  assert.deepEqual(topLevelPlans([entry("plans/a.json", "plans/a.json")]).map((p) => p.path), ["plans/a.json"]);
});
