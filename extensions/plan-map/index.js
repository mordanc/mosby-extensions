// Plan map: draws a plan, a JSON file in plans/ with "type": "plan", as a
// graph that reads left to right, from its one start to its goal. The main
// path runs along the middle lane; each branch goes up or down into a lane of
// its own and rejoins. Clicking a step slides in a drawer with its details.
// A step can have a sub map, another plan file, which double-clicking it opens
// in place, drawn and working just as its parent does.
//
// Plain ES module, no build. checkPlan, layoutPlan and parseMarkdown touch no
// DOM, so Node can import this file and run them, as can topLevelPlans; only
// mount() draws.

// ---------------------------------------------------------------- checking

// A plan's JSON, checked. `errors` lists what's wrong, naming the nodes; when
// it's empty, `plan` is { title, nodes: Map<id, node>, parents: Map<id, id[]>,
// start, goal }, each node { id, label, details, next, optional, files,
// submap, index }; submap is a plan file's path in plans/, or null.
export function checkPlan(json) {
  if (!json || typeof json !== "object" || Array.isArray(json)) {
    return { plan: null, errors: ["The file isn't a JSON object."] };
  }
  const errors = [];
  if (json.type !== "plan") errors.push('It has no "type": "plan".');
  if (json.title !== undefined && typeof json.title !== "string") errors.push('"title" isn\'t text.');
  if (!Array.isArray(json.nodes) || json.nodes.length === 0) {
    errors.push('It has no "nodes" list, or the list is empty.');
    return { plan: null, errors };
  }
  const nodes = new Map();
  json.nodes.forEach((n, i) => {
    const where = `Node ${i + 1}`;
    if (!n || typeof n !== "object" || Array.isArray(n)) return errors.push(`${where} isn't an object.`);
    if (typeof n.id !== "string" || !n.id.trim()) return errors.push(`${where} has no "id".`);
    const name = `"${n.id}"`;
    if (nodes.has(n.id)) return errors.push(`Two nodes have the id ${name}.`);
    if (typeof n.label !== "string" || !n.label.trim()) errors.push(`${name} has no "label".`);
    if (n.details !== undefined && typeof n.details !== "string") errors.push(`${name}: "details" isn't text.`);
    if (n.optional !== undefined && typeof n.optional !== "boolean") errors.push(`${name}: "optional" isn't true or false.`);
    const submap = n.submap === undefined || (typeof n.submap === "string" && n.submap.startsWith(FOLDER) && n.submap.endsWith(".json"));
    if (!submap) errors.push(`${name}: "submap" isn't the path of a .json file in ${FOLDER}.`);
    const list = (key) => {
      if (n[key] === undefined) return [];
      if (Array.isArray(n[key]) && n[key].every((v) => typeof v === "string")) return [...new Set(n[key])];
      errors.push(`${name}: "${key}" isn't a list of text.`);
      return [];
    };
    nodes.set(n.id, {
      id: n.id,
      label: typeof n.label === "string" ? n.label : "",
      details: typeof n.details === "string" ? n.details : "",
      next: list("next"),
      optional: n.optional === true,
      files: list("files"),
      submap: typeof n.submap === "string" && submap ? n.submap : null,
      index: i,
    });
  });
  for (const n of nodes.values()) {
    for (const t of n.next) if (!nodes.has(t)) errors.push(`"${n.id}" leads to "${t}", but no node has that id.`);
  }
  if (errors.length) return { plan: null, errors };

  const parents = new Map([...nodes.keys()].map((id) => [id, []]));
  for (const n of nodes.values()) for (const t of n.next) parents.get(t).push(n.id);

  const cycle = findCycle(nodes);
  if (cycle) {
    errors.push(`The steps go round in a circle: ${[...cycle, cycle[0]].map((id) => `"${id}"`).join(" → ")}.`);
  }
  const quote = (ids) => ids.map((id) => `"${id}"`).join(", ");
  const starts = [...nodes.keys()].filter((id) => parents.get(id).length === 0);
  const goals = [...nodes.values()].filter((n) => n.next.length === 0).map((n) => n.id);
  if (starts.length === 0 && !cycle) errors.push("No step is the start: every node has another leading to it.");
  if (starts.length > 1) errors.push(`There are ${starts.length} starts, nodes nothing leads to: ${quote(starts)}. A plan has one.`);
  if (goals.length === 0 && !cycle) errors.push('No step is the goal: every node has a "next".');
  if (goals.length > 1) errors.push(`There are ${goals.length} goals, nodes with no "next": ${quote(goals)}. A plan has one.`);
  if (errors.length) return { plan: null, errors };

  const title = typeof json.title === "string" && json.title.trim() ? json.title : "";
  return { plan: { title, nodes, parents, start: starts[0], goal: goals[0] }, errors: [] };
}

// One cycle's nodes, in order, or null when there's none. A depth-first
// search: an edge back to a node still on the stack closes a cycle.
function findCycle(nodes) {
  const state = new Map(); // 1 on the stack, 2 done
  const stack = [];
  const visit = (id) => {
    state.set(id, 1);
    stack.push(id);
    for (const t of nodes.get(id).next) {
      if (state.get(t) === 1) return stack.slice(stack.indexOf(t));
      if (!state.has(t)) {
        const found = visit(t);
        if (found) return found;
      }
    }
    stack.pop();
    state.set(id, 2);
    return null;
  };
  for (const id of nodes.keys()) {
    if (!state.has(id)) {
      const found = visit(id);
      if (found) return found;
    }
  }
  return null;
}

// ------------------------------------------------------------------ layout

// Where each step goes, in grid units. `nodes` maps an id to { col, lane }:
// the column is the longest path from the start, so every edge goes right;
// lane 0 is the main path, negative lanes are above it, positive below.
// `edges` are { from, to, points }, each point { x, y, dx }: x is a column
// (the source's right side first, the target's left side last) or a column
// and a half (the gap after it), y a lane or a lane and a half (the gutter
// between two lanes), dx the track, in the gap, of a vertical part, from the
// gap's middle, and tracks how many tracks that gap has.
// No box is ever in the way of an edge.
export function layoutPlan(plan) {
  const { nodes, parents, start, goal } = plan;
  const byIndex = (a, b) => nodes.get(a).index - nodes.get(b).index;

  // Topological order, ties in file order.
  const order = [];
  const waiting = new Map([...nodes.keys()].map((id) => [id, parents.get(id).length]));
  let ready = [start];
  while (ready.length) {
    const id = ready.shift();
    order.push(id);
    for (const t of nodes.get(id).next) {
      waiting.set(t, waiting.get(t) - 1);
      if (waiting.get(t) === 0) ready = [...ready, t].sort(byIndex);
    }
  }

  const col = new Map();
  for (const id of order) col.set(id, Math.max(-1, ...parents.get(id).map((p) => col.get(p))) + 1);
  const byCol = (a, b) => col.get(a) - col.get(b) || byIndex(a, b);

  // The main path: from start to goal through the most required steps, and
  // then the fewest optional ones, so optional steps become branches.
  const best = new Map();
  for (const id of order) {
    let b = { req: 0, opt: 0, prev: null };
    for (const p of parents.get(id)) {
      const s = best.get(p);
      if (b.prev === null || s.req > b.req || (s.req === b.req && s.opt < b.opt)) b = { ...s, prev: p };
    }
    const optional = nodes.get(id).optional;
    best.set(id, { req: b.req + (optional ? 0 : 1), opt: b.opt + (optional ? 1 : 0), prev: b.prev });
  }
  const spine = [];
  for (let id = goal; id !== null; id = best.get(id).prev) spine.unshift(id);

  // Lanes. Each chain of steps is laid in one lane, and reserves the stretch
  // of it its edges to steps already placed run along: from the gap after a
  // parent to the gap before a child. Chains whose stretches overlap take
  // different lanes, the nearest free one, trying away from the main path
  // first (up from it).
  const lane = new Map();
  const chainOf = new Map();
  const taken = new Map(); // lane -> [lo, hi][]
  const take = (l, lo, hi) => taken.set(l, [...(taken.get(l) || []), [lo, hi]]);
  const free = (l, lo, hi) => !(taken.get(l) || []).some(([a, b]) => a <= hi && lo <= b);
  spine.forEach((id) => {
    lane.set(id, 0);
    chainOf.set(id, 0);
  });
  take(0, 0, col.get(goal));
  const rest = [...nodes.keys()].filter((id) => !lane.has(id)).sort(byCol);
  let chains = 0;
  for (const first of rest) {
    if (lane.has(first)) continue;
    const chain = [first];
    const inChain = new Set(chain);
    for (let cur = first; ; ) {
      const next = nodes.get(cur).next.filter((t) => !lane.has(t) && !inChain.has(t)).sort(byCol)[0];
      if (!next) break;
      chain.push(next);
      inChain.add(next);
      cur = next;
    }
    let lo = col.get(first);
    let hi = col.get(chain[chain.length - 1]);
    for (const id of chain) {
      for (const p of parents.get(id)) if (lane.has(p)) lo = Math.min(lo, col.get(p) + 0.5);
      for (const t of nodes.get(id).next) if (lane.has(t)) hi = Math.max(hi, col.get(t) - 0.5);
    }
    const anchor = lane.get(parents.get(first).find((p) => lane.has(p)));
    const away = anchor > 0 ? 1 : -1;
    let l = anchor;
    for (let k = 1; ; k++) {
      if (free(anchor + away * k, lo, hi)) l = anchor + away * k;
      else if (free(anchor - away * k, lo, hi)) l = anchor - away * k;
      else continue;
      break;
    }
    take(l, lo, hi);
    chains++;
    for (const id of chain) {
      lane.set(id, l);
      chainOf.set(id, chains);
    }
  }

  // Edges. The straight part runs along the lane of the later chain of the
  // two ends (the one that reserved room for it); if a box is in the way
  // there, along the other end's lane; failing both, along the gutter next
  // to the source's lane.
  const boxAt = new Set([...nodes.keys()].map((id) => `${lane.get(id)}:${col.get(id)}`));
  const clear = (l, c1, c2) => {
    for (let c = c1 + 1; c < c2; c++) if (boxAt.has(`${l}:${c}`)) return false;
    return true;
  };
  const edges = [];
  for (const from of order) {
    for (const to of [...nodes.get(from).next].sort(byIndex)) {
      const cs = col.get(from), ls = lane.get(from), ct = col.get(to), lt = lane.get(to);
      const p = (x, y) => ({ x, y, dx: 0 });
      const viaTarget = () => (ls === lt ? [p(cs, ls), p(ct, lt)] : [p(cs, ls), p(cs + 0.5, ls), p(cs + 0.5, lt), p(ct, lt)]);
      const viaSource = () => [p(cs, ls), p(ct - 0.5, ls), p(ct - 0.5, lt), p(ct, lt)];
      const tries = chainOf.get(to) >= chainOf.get(from) ? ["t", "s"] : ["s", "t"];
      let points = null;
      for (const t of tries) {
        if (t === "t" && clear(lt, cs, ct)) points = viaTarget();
        if (t === "s" && clear(ls, cs, ct)) points = viaSource();
        if (points) break;
      }
      if (!points) {
        const g = ls + (lt > ls ? 0.5 : lt < ls ? -0.5 : ls > 0 ? 0.5 : -0.5);
        points = [p(cs, ls), p(cs + 0.5, ls), p(cs + 0.5, g), p(ct - 0.5, g), p(ct - 0.5, lt), p(ct, lt)];
      }
      edges.push({ from, to, points });
    }
  }

  // Tracks: vertical parts in the same gap that overlap or meet get
  // side-by-side tracks, unless they leave the same step or enter the same
  // one, which then share a line, as a fork or a join.
  const gaps = new Map();
  for (const e of edges) {
    for (let i = 1; i < e.points.length; i++) {
      const a = e.points[i - 1], b = e.points[i];
      if (a.x !== b.x || a.y === b.y) continue;
      const key = a.x === col.get(e.from) + 0.5 ? `out:${e.from}` : `in:${e.to}`;
      const seg = { a, b, key, lo: Math.min(a.y, b.y), hi: Math.max(a.y, b.y) };
      gaps.set(a.x, [...(gaps.get(a.x) || []), seg]);
    }
  }
  for (const segs of gaps.values()) {
    const tracks = [];
    for (const s of segs.sort((u, v) => u.lo - v.lo || u.hi - v.hi)) {
      let t = tracks.findIndex((track) => track.every((o) => o.key === s.key || o.hi < s.lo || s.hi < o.lo));
      if (t < 0) t = tracks.push([]) - 1;
      tracks[t].push(s);
      s.track = t;
    }
    for (const s of segs) {
      s.a.dx = s.b.dx = s.track - (tracks.length - 1) / 2;
      s.a.tracks = s.b.tracks = tracks.length;
    }
  }

  const lanes = [...lane.values()];
  return {
    nodes: new Map(order.map((id) => [id, { col: col.get(id), lane: lane.get(id) }])),
    edges,
    spine,
    cols: col.get(goal) + 1,
    minLane: Math.min(...lanes),
    maxLane: Math.max(...lanes),
  };
}

// The completed steps' ids after marking `id` complete, or incomplete if it
// already is. Sorted and without repeats, so what's stored doesn't churn.
export function toggleDone(ids, id) {
  const set = new Set(ids);
  if (set.has(id)) set.delete(id);
  else set.add(id);
  return [...set].sort();
}

// The required steps, in file order, that lead to `id`, directly or through
// other steps, and aren't in `doneIds`: what must be completed before it can
// be. Optional steps are never required, but the steps before them still are.
export function blockers(plan, doneIds, id) {
  const done = new Set(doneIds);
  const seen = new Set();
  const stack = [...plan.parents.get(id)];
  while (stack.length) {
    const p = stack.pop();
    if (seen.has(p)) continue;
    seen.add(p);
    stack.push(...plan.parents.get(p));
  }
  return [...seen]
    .filter((p) => !plan.nodes.get(p).optional && !done.has(p))
    .sort((a, b) => plan.nodes.get(a).index - plan.nodes.get(b).index);
}

// `done` (plan path -> completed steps' ids) after the plan at `path` has had
// a step marked complete: when every required step of a plan is complete, the
// steps that open it as their sub map are marked complete too, in every plan
// in `plans` (what findPlans found), and so on up. Optional steps needn't be
// complete. Returns a new object; `done` is left alone.
export function completeParents(done, plans, path) {
  const out = { ...done };
  const checked = new Map();
  const check = (p) => {
    if (!checked.has(p)) checked.set(p, checkPlan(plans.find((x) => x.path === p)?.json).plan);
    return checked.get(p);
  };
  const queue = [path];
  while (queue.length) {
    const p = queue.shift();
    const plan = check(p);
    if (!plan) continue;
    const ids = new Set(out[p] ?? []);
    const nodes = [...plan.nodes.values()];
    if (!ids.size || !nodes.every((n) => n.optional || ids.has(n.id))) continue;
    for (const q of plans) {
      const parent = q.json && check(q.path);
      if (!parent) continue;
      for (const n of parent.nodes.values()) {
        if (n.submap !== p || (out[q.path] ?? []).includes(n.id)) continue;
        out[q.path] = toggleDone(out[q.path] ?? [], n.id);
        queue.push(q.path);
      }
    }
  }
  return out;
}

// The plans the picker offers, from what findPlans found: those no other plan
// opens as a sub map. Read from the raw JSON, so a sub map is hidden even when
// its parent has errors. Plans that are only each other's sub maps would all
// be hidden, so then every plan is offered.
export function topLevelPlans(plans) {
  const used = new Set();
  for (const p of plans) {
    if (!Array.isArray(p.json?.nodes)) continue;
    for (const n of p.json.nodes) if (typeof n?.submap === "string" && n.submap !== p.path) used.add(n.submap);
  }
  const top = plans.filter((p) => !used.has(p.path));
  return top.length ? top : plans;
}

// ---------------------------------------------------------------- markdown

// A small Markdown subset, as blocks: { type: "p" | "h", level?, inline },
// { type: "ul" | "ol", items: inline[] }, { type: "code", text }. Inline is a
// list of { type: "text" | "code", text } and { type: "b" | "i", children },
// { type: "link", href, children }.
export function parseMarkdown(text) {
  const blocks = [];
  const lines = String(text).replace(/\r\n?/g, "\n").split("\n");
  let para = null;
  let list = null;
  const end = () => {
    if (para) blocks.push({ type: "p", inline: parseInline(para.join(" ")) });
    if (list) blocks.push({ type: list.type, items: list.items.map(parseInline) });
    para = list = null;
  };
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    let m;
    if (/^\s*```/.test(line)) {
      end();
      const code = [];
      while (++i < lines.length && !/^\s*```/.test(lines[i])) code.push(lines[i]);
      blocks.push({ type: "code", text: code.join("\n") });
    } else if (!line.trim()) {
      end();
    } else if ((m = /^(#{1,3})\s+(.*)$/.exec(line))) {
      end();
      blocks.push({ type: "h", level: m[1].length, inline: parseInline(m[2]) });
    } else if ((m = /^\s*(?:([-*])|\d+[.)])\s+(.*)$/.exec(line))) {
      const type = m[1] ? "ul" : "ol";
      if (para || (list && list.type !== type)) end();
      if (!list) list = { type, items: [] };
      list.items.push(m[2]);
    } else if (list && /^\s+\S/.test(line)) {
      list.items[list.items.length - 1] += " " + line.trim();
    } else {
      if (list) end();
      (para ||= []).push(line.trim());
    }
  }
  end();
  return blocks;
}

const INLINE = /`([^`]+)`|\*\*(.+?)\*\*|(?<![\w*])\*(?![\s*])(.+?)\*(?![\w*])|(?<!\w)_(?![\s_])(.+?)_(?!\w)|\[([^\]]+)\]\(([^)\s]+)\)/;

function parseInline(s) {
  const out = [];
  while (s) {
    const m = INLINE.exec(s);
    if (!m) {
      out.push({ type: "text", text: s });
      break;
    }
    if (m.index) out.push({ type: "text", text: s.slice(0, m.index) });
    if (m[1] !== undefined) out.push({ type: "code", text: m[1] });
    else if (m[2] !== undefined) out.push({ type: "b", children: parseInline(m[2]) });
    else if (m[3] !== undefined || m[4] !== undefined) out.push({ type: "i", children: parseInline(m[3] ?? m[4]) });
    else out.push({ type: "link", href: m[6], children: parseInline(m[5]) });
    s = s.slice(m.index + m[0].length);
  }
  return out;
}

// -------------------------------------------------------------------- page

const BOX_W = 184; // a step's width; its height is measured
const GAP_X = 80; // between columns
const GAP_Y = 48; // between lanes, at the tallest step
const TRACK = 8; // between vertical tracks in a gap, closer when many share one
const PAD = 24;
const ZOOM_MIN = 0.25;
const ZOOM_MAX = 2;
const ZOOM_STEP = 1.25; // each press of + or −
const DRAG_SLOP = 4; // px a press moves before it's a drag, not a click
const CORNER = 8;
const MARKER = '"type"\\s*:\\s*"plan"';
const FOLDER = "plans/";

const CSS = `
.pm-root { position: absolute; inset: 0; min-height: 320px; display: flex; flex-direction: column; color: var(--text); font-size: 13px; }
.pm-bar { flex: none; display: flex; align-items: center; gap: 6px; min-height: 30px; padding: 8px 12px; border-bottom: 1px solid var(--line); background: var(--bg); }
.pm-pick { position: relative; flex: 0 1 auto; min-width: 0; }
.pm-pick select { appearance: none; box-sizing: border-box; height: 30px; max-width: 42ch; width: 100%; padding: 0 30px 0 10px; font: inherit; font-weight: 600; color: var(--text); background: var(--panel); border: 1px solid var(--line); border-radius: 6px; cursor: pointer; text-overflow: ellipsis; }
.pm-pick select:hover:not(:disabled) { border-color: var(--muted); }
.pm-pick select:disabled { opacity: 0.45; cursor: default; }
.pm-pick select option { background: var(--panel); color: var(--text); font-weight: normal; }
.pm-pick .pm-icon { position: absolute; right: 9px; top: 50%; margin-top: -7px; width: 14px; height: 14px; color: var(--muted); pointer-events: none; }
.pm-crumbs { flex: 0 1 auto; min-width: 0; display: flex; align-items: center; gap: 6px; overflow: hidden; white-space: nowrap; font-weight: 600; }
.pm-crumbs[hidden] { display: none; }
.pm-crumbs > * { flex: 0 1 auto; min-width: 0; overflow: hidden; text-overflow: ellipsis; }
.pm-crumbs .pm-crumb-sep { flex: none; color: var(--muted); font-weight: normal; }
.pm-path { flex: 1; min-width: 0; padding-left: 4px; color: var(--muted); font-family: var(--mono); font-size: 12px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.pm-icon { display: block; width: 15px; height: 15px; fill: none; stroke: currentColor; stroke-width: 2; stroke-linecap: round; stroke-linejoin: round; }
.pm-quiet { flex: none; display: grid; place-items: center; box-sizing: border-box; width: 30px; height: 30px; padding: 0; color: var(--muted); background: none; border: 1px solid transparent; border-radius: 6px; cursor: pointer; }
.pm-quiet:hover:not(:disabled) { color: var(--text); background: var(--panel-2); border-color: transparent; }
.pm-sep { flex: none; width: 1px; height: 18px; margin: 0 4px; background: var(--line); }
.pm-zoom { flex: none; display: flex; align-items: stretch; height: 30px; box-sizing: border-box; background: var(--panel); border: 1px solid var(--line); border-radius: 6px; overflow: hidden; }
.pm-zoom button { display: grid; place-items: center; min-width: 28px; padding: 0 6px; font: inherit; color: var(--muted); background: none; border: 0; border-radius: 0; cursor: pointer; }
.pm-zoom button + button { border-left: 1px solid var(--line); }
.pm-zoom button:hover:not(:disabled) { color: var(--text); background: var(--panel-2); border-color: var(--line); }
.pm-zoom .pm-icon { width: 14px; height: 14px; }
.pm-zoom .pm-pct { min-width: 52px; padding: 0 8px; font-size: 12px; color: var(--text); font-variant-numeric: tabular-nums; }
.pm-pick select:focus-visible, .pm-quiet:focus-visible, .pm-zoom button:focus-visible, .pm-node:focus-visible, .pm-link:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; }
.pm-zoom button:focus-visible { outline-offset: -2px; }
.pm-body { position: relative; flex: 1; min-height: 0; overflow: hidden; }
.pm-scroll { position: absolute; inset: 0; overflow: auto; }
.pm-sizer { position: relative; }
.pm-graph { position: absolute; left: 0; top: 0; transform-origin: 0 0; cursor: grab; user-select: none; }
.pm-scroll.pm-dragging, .pm-scroll.pm-dragging .pm-node { cursor: grabbing; }
.pm-svg { position: absolute; left: 0; top: 0; overflow: visible; pointer-events: none; }
.pm-edge { fill: none; stroke: var(--muted); stroke-width: 1.5; }
.pm-edge.pm-dash { stroke-dasharray: 5 4; }
.pm-edge.pm-lit { stroke: var(--accent); stroke-width: 2; }
.pm-head { fill: var(--muted); }
.pm-head-lit { fill: var(--accent); }
.pm-node { position: absolute; box-sizing: border-box; width: ${BOX_W}px; padding: 8px 10px; text-align: left; font: inherit; line-height: 1.35; color: var(--text); background: var(--panel); border: 1px solid var(--line); border-radius: 8px; cursor: pointer; }
.pm-node:hover { border-color: var(--muted); }
.pm-node.pm-optional { border-style: dashed; }
.pm-node.pm-start, .pm-node.pm-goal { border-color: var(--accent); box-shadow: inset 0 0 0 1px var(--accent); }
.pm-node.pm-done, .pm-node.pm-done:hover { border-color: var(--done); box-shadow: inset 0 0 0 1px var(--done); }
.pm-node.pm-picked { background: var(--panel-2); outline: 2px solid var(--accent); outline-offset: 2px; }
.pm-node.pm-done.pm-picked { outline: none; }
.pm-tags { display: flex; gap: 4px; margin-bottom: 4px; }
.pm-tags:empty { display: none; }
.pm-tag { font-size: 10.5px; text-transform: uppercase; letter-spacing: 0.04em; padding: 0 6px; border: 1px solid currentColor; border-radius: 999px; color: var(--muted); }
.pm-tag-start, .pm-tag-goal { color: var(--accent); }
.pm-tag-sub { color: var(--text); }
.pm-msg { padding: 24px; color: var(--muted); max-width: 70ch; line-height: 1.5; }
.pm-msg code, .pm-md code { font-family: var(--mono); font-size: 12px; background: var(--panel-2); border-radius: 4px; padding: 0 4px; }
.pm-msg h3 { color: var(--text); margin: 0 0 8px; font-size: 15px; }
.pm-errors { color: var(--blocked); padding-left: 20px; }
.pm-drawer { position: absolute; top: 0; right: 0; bottom: 0; width: min(380px, 90%); box-sizing: border-box; overflow: auto; padding: 16px 18px 24px; background: var(--panel); border-left: 1px solid var(--line); transform: translateX(100%); visibility: hidden; transition: transform 200ms ease, visibility 0s linear 200ms; }
.pm-drawer.pm-open { transform: none; visibility: visible; transition: transform 200ms ease; }
.pm-drawer:focus { outline: none; }
.pm-drawer-top { display: flex; align-items: flex-start; gap: 8px; }
.pm-drawer h2 { flex: 1; margin: 0 0 8px; font-size: 16px; line-height: 1.3; }
.pm-drawer .pm-quiet { width: 26px; height: 26px; margin: -3px -6px 0 0; }
.pm-drawer h4 { margin: 16px 0 6px; font-size: 11px; text-transform: uppercase; letter-spacing: 0.05em; color: var(--muted); }
.pm-drawer ul.pm-links { list-style: none; margin: 0; padding: 0; }
.pm-drawer ul.pm-links li { margin: 2px 0; }
.pm-link { font: inherit; color: var(--accent); background: none; border: 0; padding: 0; cursor: pointer; text-align: left; }
.pm-link:hover { text-decoration: underline; }
.pm-link.pm-file { font-family: var(--mono); font-size: 12px; }
.pm-md { line-height: 1.5; }
.pm-md p, .pm-md ul, .pm-md ol, .pm-md pre { margin: 0 0 10px; }
.pm-md ul, .pm-md ol { padding-left: 20px; }
.pm-md h1, .pm-md h2, .pm-md h3 { font-size: 13px; margin: 14px 0 6px; }
.pm-md pre { font-family: var(--mono); font-size: 12px; background: var(--panel-2); border: 1px solid var(--line); border-radius: 6px; padding: 8px 10px; overflow: auto; }
.pm-md a { color: var(--accent); }
.pm-menu { position: absolute; z-index: 10; min-width: 160px; box-sizing: border-box; padding: 4px; background: var(--panel); border: 1px solid var(--line); border-radius: 6px; box-shadow: 0 6px 20px rgba(0, 0, 0, 0.25); }
.pm-menu[hidden] { display: none; }
.pm-menu button { display: block; width: 100%; padding: 6px 10px; font: inherit; text-align: left; color: var(--text); background: none; border: 0; border-radius: 4px; cursor: pointer; }
.pm-menu button:hover, .pm-menu button:focus-visible { background: var(--panel-2); outline: none; }
.pm-menu button[aria-disabled="true"] { color: var(--muted); cursor: default; }
.pm-menu-note { max-width: 240px; margin: 0; padding: 2px 10px 6px; font-size: 12px; line-height: 1.4; color: var(--muted); }
.pm-menu-note[hidden] { display: none; }
`;

export function mount(el, ctx) {
  const h = (tag, props = {}, ...kids) => {
    const node = document.createElement(tag);
    for (const [k, v] of Object.entries(props)) {
      if (k === "class") node.className = v;
      else if (k.startsWith("on")) node.addEventListener(k.slice(2), v);
      else node.setAttribute(k, v);
    }
    node.append(...kids.flat().filter((k) => k !== null && k !== undefined && k !== false));
    return node;
  };
  const svg = (tag, attrs = {}) => {
    const node = document.createElementNS("http://www.w3.org/2000/svg", tag);
    for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v);
    return node;
  };

  // The root fills the page's visible part, and the graph scrolls inside it,
  // so the drawer stays on screen. el only has a min-height, which a child's
  // height: 100% can't follow: el is made the root's containing block instead.
  // Arrowhead ids are unique to this mount, so two pages can't clash.
  const uid = Math.random().toString(36).slice(2, 8);
  const oldPosition = el.style.position;
  el.style.position = "relative";

  const select = h("select", {
    "aria-label": "Plan",
    onchange: () => {
      pick(select.value);
      ctx.storage.set("lastPlan", select.value).catch((e) => console.error("plan-map: storing the pick failed:", e));
    },
  });
  const path = h("span", { class: "pm-path" });
  // The way down from the picked plan to the sub map drawn, each step a link up.
  const crumbs = h("nav", { class: "pm-crumbs", "aria-label": "Sub maps", hidden: "" });
  const scroll = h("div", { class: "pm-scroll" });
  const pct = h("button", { class: "pm-pct", title: "Back to 100% (0)", onclick: () => setZoom(1) }, "100%");
  // Line icons drawn as lucide's are, which Mosby's own buttons use.
  const ICONS = {
    chevron: ["m6 9 6 6 6-6"],
    refresh: ["M21 12a9 9 0 1 1-2.64-6.36L21 8", "M21 3v5h-5"],
    minus: ["M5 12h14"],
    plus: ["M5 12h14", "M12 5v14"],
    fit: ["M8 3H5a2 2 0 0 0-2 2v3", "M21 8V5a2 2 0 0 0-2-2h-3", "M3 16v3a2 2 0 0 0 2 2h3", "M16 21h3a2 2 0 0 0 2-2v-3"],
    close: ["M18 6 6 18", "M6 6l12 12"],
  };
  const icon = (name) => {
    const s = svg("svg", { class: "pm-icon", viewBox: "0 0 24 24", "aria-hidden": "true" });
    for (const d of ICONS[name]) s.append(svg("path", { d }));
    return s;
  };
  const quiet = (name, label, onclick) => h("button", { class: "pm-quiet", title: label, "aria-label": label, onclick }, icon(name));
  const drawer = h("aside", { class: "pm-drawer", tabindex: "-1", "aria-hidden": "true" });
  // A step's right-click menu, with its one action. Marking a step complete
  // is refused, with a note naming what's left, until the required steps
  // leading to it are complete.
  const menuItem = h("button", {
    role: "menuitem",
    onclick: () => {
      if (menuFor === null || menuItem.getAttribute("aria-disabled") === "true") return;
      toggleStep(menuFor);
      closeMenu(true);
    },
  });
  const menuNote = h("p", { class: "pm-menu-note", hidden: "" });
  const menu = h(
    "div",
    { class: "pm-menu", role: "menu", "aria-label": "Step", hidden: "", onfocusout: (e) => !menu.contains(e.relatedTarget) && closeMenu() },
    menuItem,
    menuNote,
  );
  const root = h(
    "div",
    { class: "pm-root" },
    h("style", {}, CSS),
    h(
      "div",
      { class: "pm-bar" },
      h("div", { class: "pm-pick" }, select, icon("chevron")),
      crumbs,
      path,
      quiet("refresh", "Look for plans again", () => refresh()),
      h("span", { class: "pm-sep" }),
      h(
        "div",
        { class: "pm-zoom", role: "group", "aria-label": "Zoom" },
        h("button", { title: "Zoom out (−)", "aria-label": "Zoom out", onclick: () => setZoom(zoom / ZOOM_STEP) }, icon("minus")),
        pct,
        h("button", { title: "Zoom in (+)", "aria-label": "Zoom in", onclick: () => setZoom(zoom * ZOOM_STEP) }, icon("plus")),
      ),
      quiet("fit", "Fit the whole plan", () => fit()),
    ),
    h("div", { class: "pm-body" }, scroll, drawer),
    menu,
  );
  el.append(root);

  let plans = []; // { path, title, json?, error? }
  let current = null; // { path, plan, layout } when a plan is drawn
  let trail = []; // { path, from } from the picked plan down to the one shown; from is the step whose sub map it is
  let picked = null; // the step shown in the drawer
  let boxes = new Map(); // id -> its button
  let finding = 0;
  let zoom = 1; // the graph's scale, kept across plans while the page is open
  let sizer = null; // the graph's scaled size, which is what scrolls
  let size = null; // { width, height } of the graph unscaled
  let done = null; // plan path -> its completed steps' ids, once read from storage
  let menuFor = null; // the step the open menu is for

  const isDone = (id) => (done?.[current?.path] ?? []).includes(id);

  const message = (...kids) => {
    current = null;
    closeMenu();
    closeDrawer();
    scroll.replaceChildren(h("div", { class: "pm-msg" }, ...kids));
  };

  async function refresh() {
    const run = ++finding;
    if (!plans.length) message("Looking for plans…");
    let found;
    try {
      found = await findPlans(ctx);
    } catch (e) {
      console.error("plan-map: finding plans failed:", e);
      if (run === finding) message(h("h3", {}, "Couldn't look for plans"), e?.message || String(e));
      return;
    }
    if (run !== finding) return;
    plans = found;
    const top = topLevelPlans(plans);
    select.replaceChildren(...top.map((p) => h("option", { value: p.path, title: p.path }, p.title)));
    select.disabled = plans.length === 0;
    if (!plans.length) {
      path.textContent = "";
      trail = [];
      drawCrumbs();
      message(
        h("h3", {}, "No plans yet"),
        h("p", {}, "A plan is a JSON file in ", h("code", {}, FOLDER), " with ", h("code", {}, '"type": "plan"'), " and a list of ", h("code", {}, "nodes"), "."),
        h("p", {}, "Each node has an ", h("code", {}, "id"), " and a ", h("code", {}, "label"), ", and may have ", h("code", {}, "details"), " (Markdown), ", h("code", {}, "next"), " (the ids it leads to), ", h("code", {}, "optional"), ", ", h("code", {}, "files"), " and ", h("code", {}, "submap"), " (another plan in ", h("code", {}, FOLDER), ", opened by double-clicking the step). One node has nothing leading to it, the start; one has no next, the goal."),
        h("p", {}, "Add one and press Refresh."),
      );
      return;
    }
    const last = trail.length ? null : await ctx.storage.get("lastPlan").catch(() => null);
    if (done === null) {
      const stored = await ctx.storage.get("done").catch((e) => console.error("plan-map: reading completed steps failed:", e));
      done ??= stored && typeof stored === "object" ? stored : {};
    }
    if (run !== finding) return;
    // The sub map shown stays shown, if the plan it's under is still offered.
    if (trail.length && top.some((p) => p.path === trail[0].path)) show(true);
    else pick(top.some((p) => p.path === last) ? last : top[0].path, true);
  }

  function pick(p, keepDrawer = false) {
    if (!plans.some((x) => x.path === p)) return;
    trail = [{ path: p, from: null }];
    show(keepDrawer);
  }

  // Draws the plan at the end of the trail, which may be a sub map.
  function show(keepDrawer = false) {
    const p = trail[trail.length - 1].path;
    const entry = plans.find((x) => x.path === p) ?? { path: p, error: `It isn't a plan: no .json file in ${FOLDER} with "type": "plan" has that path.` };
    select.value = trail[0].path;
    path.textContent = p;
    drawCrumbs();
    const stillPicked = keepDrawer && current?.path === p ? picked : null;
    if (entry.error) return showErrors(entry, [entry.error]);
    const { plan, errors } = checkPlan(entry.json);
    if (!plan) return showErrors(entry, errors);
    current = { path: p, plan, layout: layoutPlan(plan) };
    draw();
    if (stillPicked && plan.nodes.has(stillPicked)) openDrawer(stillPicked, false);
    else closeDrawer();
  }

  // Opens a step's sub map. One already on the trail, a plan's own parent,
  // goes back up to it rather than round again.
  function openSubmap(id) {
    const sub = current?.plan.nodes.get(id)?.submap;
    if (!sub) return;
    const at = trail.findIndex((t) => t.path === sub);
    if (at >= 0) return goUp(at);
    closeDrawer();
    trail = [...trail, { path: sub, from: id }];
    show();
    scroll.scrollTo({ left: 0, top: 0, behavior: "instant" });
  }

  // Goes back up the trail to its ith plan, with the step it was left from
  // focused and in view.
  function goUp(i) {
    if (i < 0 || i >= trail.length - 1) return;
    const from = trail[i + 1].from;
    trail = trail.slice(0, i + 1);
    show();
    const box = boxes.get(from);
    if (current && box) {
      box.focus({ preventScroll: true });
      reveal(box);
    }
  }

  function drawCrumbs() {
    crumbs.hidden = trail.length < 2;
    if (crumbs.hidden) return crumbs.replaceChildren();
    const title = (p) => plans.find((x) => x.path === p)?.title ?? p.split("/").pop();
    crumbs.replaceChildren(
      ...trail.flatMap((t, i) => [
        i > 0 && h("span", { class: "pm-crumb-sep", "aria-hidden": "true" }, "›"),
        i < trail.length - 1
          ? h("button", { class: "pm-link", title: `Back to ${t.path} (Backspace goes up one)`, onclick: () => goUp(i) }, title(t.path))
          : h("span", { "aria-current": "page", title: t.path }, title(t.path)),
      ]),
    );
  }

  function showErrors(entry, errors) {
    message(
      h("h3", {}, `${entry.path} can't be drawn`),
      h("ul", { class: "pm-errors" }, errors.map((e) => h("li", {}, e))),
    );
  }

  // A step's Start, Goal and Optional tags, on its box and in the drawer.
  function tags(n) {
    const { plan } = current;
    return h(
      "div",
      { class: "pm-tags" },
      n.id === plan.start && h("span", { class: "pm-tag pm-tag-start" }, "Start"),
      n.id === plan.goal && h("span", { class: "pm-tag pm-tag-goal" }, "Goal"),
      n.optional && h("span", { class: "pm-tag" }, "Optional"),
      n.submap && h("span", { class: "pm-tag pm-tag-sub" }, "Sub map"),
    );
  }

  function draw() {
    const { plan } = current;
    closeMenu();
    boxes = new Map();
    const graph = h("div", { class: "pm-graph" });
    for (const n of plan.nodes.values()) {
      const cls = ["pm-node", n.optional && "pm-optional", n.id === plan.start && "pm-start", n.id === plan.goal && "pm-goal", isDone(n.id) && "pm-done"];
      const box = h(
        "button",
        {
          class: cls.filter(Boolean).join(" "),
          title: n.submap ? `${n.id}: double-click to open its sub map` : n.id,
          onclick: () => openDrawer(n.id),
          ondblclick: () => openSubmap(n.id),
          oncontextmenu: (e) => openMenu(e, n.id),
        },
        tags(n),
        h("div", {}, n.label),
      );
      boxes.set(n.id, box);
      graph.append(box);
    }
    sizer = h("div", { class: "pm-sizer" }, graph);
    scroll.replaceChildren(sizer);
    place();
  }

  // Puts the boxes and edges in pixels, from the boxes' measured heights. A
  // page that isn't showing measures nothing: the resize when it shows again
  // places it then.
  function place() {
    if (!current || !sizer) return;
    const { layout, plan } = current;
    const graph = sizer.firstChild;
    const heights = new Map([...boxes].map(([id, b]) => [id, b.offsetHeight]));
    const tallest = Math.max(...heights.values());
    if (!tallest) return;
    const laneH = tallest + GAP_Y;
    const colX = (c) => PAD + c * (BOX_W + GAP_X);
    const laneY = (l) => PAD + (l - layout.minLane) * laneH + laneH / 2;
    for (const [id, { col, lane }] of layout.nodes) {
      const b = boxes.get(id);
      b.style.left = `${colX(col)}px`;
      b.style.top = `${laneY(lane) - heights.get(id) / 2}px`;
    }
    const width = colX(layout.cols) - GAP_X + PAD;
    const height = PAD * 2 + (layout.maxLane - layout.minLane + 1) * laneH;
    graph.style.width = `${width}px`;
    graph.style.height = `${height}px`;
    size = { width, height };
    scale();

    const s = svg("svg", { class: "pm-svg", width, height, "aria-hidden": "true" });
    const defs = svg("defs");
    for (const [id, cls] of [["pm-arrow", "pm-head"], ["pm-arrow-lit", "pm-head-lit"]]) {
      const m = svg("marker", { id: `${id}-${uid}`, viewBox: "0 0 10 10", refX: "9", refY: "5", markerWidth: "8", markerHeight: "8", orient: "auto-start-reverse" });
      m.append(svg("path", { d: "M0,1 L10,5 L0,9 z", class: cls }));
      defs.append(m);
    }
    s.append(defs);
    // Dashed edges first, so where one shares a line with a solid one, as
    // it leaves a fork, the solid one shows.
    const dashed = (e) => (plan.nodes.get(e.to).optional ? 0 : 1);
    for (const e of [...layout.edges].sort((a, b) => dashed(a) - dashed(b))) {
      const last = e.points.length - 1;
      const pts = e.points.map((p, i) => ({
        x: i === 0 ? colX(p.x) + BOX_W : i === last ? colX(p.x) - 1 : colX(Math.floor(p.x)) + BOX_W + GAP_X / 2 + p.dx * trackGap(p.tracks),
        y: laneY(p.y),
      }));
      const lit = picked !== null && (e.from === picked || e.to === picked);
      const dash = plan.nodes.get(e.to).optional;
      s.append(
        svg("path", {
          d: roundedPath(pts),
          class: ["pm-edge", dash && "pm-dash", lit && "pm-lit"].filter(Boolean).join(" "),
          "marker-end": `url(#${lit ? "pm-arrow-lit" : "pm-arrow"}-${uid})`,
          "data-from": e.from,
          "data-to": e.to,
        }),
      );
    }
    graph.querySelector(".pm-svg")?.remove();
    graph.prepend(s);
  }

  // Opens the drawer on a step. It takes the focus, so Escape closes it
  // whatever was clicked, unless it's only kept open across a refresh.
  function openDrawer(id, focus = true) {
    const { plan } = current;
    const n = plan.nodes.get(id);
    picked = id;
    for (const [bid, b] of boxes) b.classList.toggle("pm-picked", bid === id);
    lightEdges();
    const step = (sid) => h("li", {}, h("button", { class: "pm-link", onclick: () => openDrawer(sid) }, plan.nodes.get(sid).label));
    const before = plan.parents.get(id);
    const parts = [
      h(
        "div",
        { class: "pm-drawer-top" },
        h("h2", {}, n.label),
        quiet("close", "Close (Esc)", () => closeDrawer()),
      ),
      tags(n),
      n.details ? renderMarkdown(n.details) : h("p", { class: "pm-path" }, "No details."),
      n.submap && [
        h("h4", {}, "Sub map"),
        h("ul", { class: "pm-links" }, h("li", {}, h("button", { class: "pm-link", title: `Open ${n.submap} (or double-click the step)`, onclick: () => openSubmap(id) }, plans.find((x) => x.path === n.submap)?.title ?? n.submap))),
      ],
      n.files.length > 0 && [h("h4", {}, "Files"), h("ul", { class: "pm-links" }, n.files.map((f) => h("li", {}, fileLink(f, "pm-link pm-file", f))))],
      before.length > 0 && [h("h4", {}, "Before"), h("ul", { class: "pm-links" }, before.map(step))],
      n.next.length > 0 && [h("h4", {}, "After"), h("ul", { class: "pm-links" }, n.next.map(step))],
    ];
    drawer.replaceChildren(...parts.flat().filter(Boolean));
    drawer.classList.add("pm-open");
    drawer.setAttribute("aria-hidden", "false");
    drawer.scrollTop = 0;
    if (focus) drawer.focus({ preventScroll: true });
    // Room past the last column, so a step there can scroll clear of the drawer.
    sizer.style.paddingRight = `${drawer.offsetWidth}px`;
    reveal(boxes.get(id));
  }

  // Scales the graph to the zoom, and the sizer around it to match, so the
  // scrollbars cover the scaled graph.
  function scale() {
    pct.textContent = `${Math.round(zoom * 100)}%`;
    if (!sizer || !size) return;
    sizer.firstChild.style.transform = zoom === 1 ? "" : `scale(${zoom})`;
    sizer.style.width = `${size.width * zoom}px`;
    sizer.style.height = `${size.height * zoom}px`;
  }

  // Zooms to z, keeping the graph's point under (ax, ay), a place in the
  // visible area, where it is: the pointer for the wheel, else the middle.
  function setZoom(z, ax = scroll.clientWidth / 2, ay = scroll.clientHeight / 2) {
    z = Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, z));
    if (Math.abs(z - zoom) < 0.001) return;
    const gx = (scroll.scrollLeft + ax) / zoom;
    const gy = (scroll.scrollTop + ay) / zoom;
    zoom = z;
    scale();
    scroll.scrollTo({ left: gx * zoom - ax, top: gy * zoom - ay, behavior: "instant" });
  }

  // Zooms so the whole plan shows, never past 100%.
  function fit() {
    if (!size) return;
    const room = drawer.classList.contains("pm-open") ? drawer.offsetWidth : 0;
    setZoom(Math.min(1, (scroll.clientWidth - room) / size.width, scroll.clientHeight / size.height));
    scroll.scrollTo({ left: 0, top: 0, behavior: "instant" });
  }

  // Scrolls the graph so the box shows to the left of the drawer.
  function reveal(box) {
    const m = 24;
    const right = scroll.clientWidth - drawer.offsetWidth - m;
    const bottom = scroll.clientHeight - m;
    let { scrollLeft: x, scrollTop: y } = scroll;
    const [l, t] = [box.offsetLeft * zoom, box.offsetTop * zoom];
    const [w, ht] = [box.offsetWidth * zoom, box.offsetHeight * zoom];
    if (l + w > x + right) x = l + w - right;
    if (l < x + m) x = l - m;
    if (t + ht > y + bottom) y = t + ht - bottom;
    if (t < y + m) y = t - m;
    if (x !== scroll.scrollLeft || y !== scroll.scrollTop) scroll.scrollTo({ left: Math.max(0, x), top: Math.max(0, y), behavior: "smooth" });
  }

  // Closes the drawer. Focus in it goes back to the step it showed.
  function closeDrawer() {
    if (picked === null && !drawer.classList.contains("pm-open")) return;
    if (drawer.contains(document.activeElement)) boxes.get(picked)?.focus({ preventScroll: true });
    if (sizer) sizer.style.paddingRight = "";
    picked = null;
    for (const b of boxes.values()) b.classList.remove("pm-picked");
    lightEdges();
    drawer.classList.remove("pm-open");
    drawer.setAttribute("aria-hidden", "true");
  }

  // Opens a step's menu where it was right-clicked, kept inside the page. The
  // context-menu key gives no point, so then it opens under the step.
  function openMenu(e, id) {
    e.preventDefault();
    menuFor = id;
    menuItem.textContent = isDone(id) ? "Mark incomplete" : "Mark complete";
    const left = isDone(id) ? [] : blockers(current.plan, done?.[current.path] ?? [], id);
    menuItem.setAttribute("aria-disabled", String(left.length > 0));
    menuNote.hidden = left.length === 0;
    menuNote.textContent = left.length ? `First complete: ${left.map((p) => current.plan.nodes.get(p).label).join(", ")}` : "";
    menu.hidden = false;
    const area = root.getBoundingClientRect();
    let { clientX: x, clientY: y } = e;
    if (!x && !y) {
      const r = boxes.get(id).getBoundingClientRect();
      x = r.left;
      y = r.bottom;
    }
    menu.style.left = `${Math.max(0, Math.min(x - area.left, area.width - menu.offsetWidth))}px`;
    menu.style.top = `${Math.max(0, Math.min(y - area.top, area.height - menu.offsetHeight))}px`;
    menuItem.focus({ preventScroll: true });
    document.addEventListener("pointerdown", outsideMenu, true);
    scroll.addEventListener("scroll", dismissMenu);
    window.addEventListener("blur", dismissMenu);
  }

  // Closes the menu; with focusBack, focus in it goes back to its step.
  function closeMenu(focusBack = false) {
    if (menuFor === null) return;
    if (focusBack && menu.contains(document.activeElement)) boxes.get(menuFor)?.focus({ preventScroll: true });
    menuFor = null;
    menu.hidden = true;
    document.removeEventListener("pointerdown", outsideMenu, true);
    scroll.removeEventListener("scroll", dismissMenu);
    window.removeEventListener("blur", dismissMenu);
  }
  function dismissMenu() {
    closeMenu();
  }
  function outsideMenu(e) {
    if (!menu.contains(e.target)) closeMenu();
  }

  // Marks a step of the drawn plan complete, or incomplete, and stores it.
  // Completing the last required step of a plan completes the steps whose
  // sub map it is, in every plan, and on up.
  function toggleStep(id) {
    if (!current) return;
    if (!isDone(id) && blockers(current.plan, done?.[current.path] ?? [], id).length) return;
    done ??= {};
    const ids = toggleDone(done[current.path] ?? [], id);
    if (ids.length) done[current.path] = ids;
    else delete done[current.path];
    if (ids.includes(id)) done = completeParents(done, plans, current.path);
    for (const [step, box] of boxes) box.classList.toggle("pm-done", isDone(step));
    ctx.storage.set("done", done).catch((e) => console.error("plan-map: storing completed steps failed:", e));
  }

  function lightEdges() {
    for (const p of scroll.querySelectorAll(".pm-edge")) {
      const lit = picked !== null && (p.dataset.from === picked || p.dataset.to === picked);
      p.classList.toggle("pm-lit", lit);
      p.setAttribute("marker-end", `url(#${lit ? "pm-arrow-lit" : "pm-arrow"}-${uid})`);
    }
  }

  // A button that opens a project file in Mosby's file viewer.
  function fileLink(file, className, ...label) {
    return h(
      "button",
      {
        class: className,
        title: `Open ${file}`,
        onclick: () => ctx.openFile(file).catch((e) => console.error("plan-map: opening", file, "failed:", e)),
      },
      label,
    );
  }

  function renderMarkdown(text) {
    const inline = (items) =>
      items.map((it) => {
        if (it.type === "text") return document.createTextNode(it.text);
        if (it.type === "code") return h("code", {}, it.text);
        if (it.type === "b") return h("strong", {}, inline(it.children));
        if (it.type === "i") return h("em", {}, inline(it.children));
        if (/^(https?:|mailto:)/i.test(it.href)) {
          return h("a", { href: it.href, target: "_blank", rel: "noopener noreferrer" }, inline(it.children));
        }
        return fileLink(it.href, "pm-link", inline(it.children));
      });
    return h(
      "div",
      { class: "pm-md" },
      parseMarkdown(text).map((b) => {
        if (b.type === "p") return h("p", {}, inline(b.inline));
        if (b.type === "h") return h(`h${b.level}`, {}, inline(b.inline));
        if (b.type === "code") return h("pre", {}, h("code", {}, b.text));
        return h(b.type, {}, b.items.map((it) => h("li", {}, inline(it))));
      }),
    );
  }

  // The wheel zooms around the pointer, and so does a trackpad's pinch,
  // which comes as a wheel with Ctrl and smaller steps. Dragging and the
  // scrollbars move the map; a wheel that only goes sideways still scrolls.
  scroll.addEventListener(
    "wheel",
    (e) => {
      if (!e.deltaY) return;
      e.preventDefault();
      const px = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? scroll.clientHeight : 1;
      const rate = e.ctrlKey ? 0.01 : 0.002;
      const r = scroll.getBoundingClientRect();
      setZoom(zoom * Math.exp(-e.deltaY * px * rate), e.clientX - r.left, e.clientY - r.top);
    },
    { passive: false },
  );

  // Dragging with the mouse anywhere on the graph, steps included, pans it.
  // A press that moves less than DRAG_SLOP stays a click. Touch scrolls the
  // graph natively, so only a mouse or pen drags.
  let drag = null; // { id, x, y, left, top, moved }
  let dragged = false; // the click that ends a drag isn't a click
  scroll.addEventListener("pointerdown", (e) => {
    if (e.button !== 0 || e.pointerType === "touch" || !e.target.closest(".pm-sizer")) return;
    drag = { id: e.pointerId, x: e.clientX, y: e.clientY, left: scroll.scrollLeft, top: scroll.scrollTop, moved: false };
    dragged = false;
  });
  scroll.addEventListener("pointermove", (e) => {
    if (!drag || e.pointerId !== drag.id) return;
    const dx = e.clientX - drag.x, dy = e.clientY - drag.y;
    if (!drag.moved) {
      if (Math.hypot(dx, dy) < DRAG_SLOP) return;
      // Captured only once it's a drag, so a plain click still lands on its step.
      drag.moved = true;
      try {
        scroll.setPointerCapture(drag.id);
      } catch {
        // The pointer is already gone: the drag still runs while it's over the graph.
      }
      scroll.classList.add("pm-dragging");
    }
    scroll.scrollTo({ left: drag.left - dx, top: drag.top - dy, behavior: "instant" });
  });
  const endDrag = (e) => {
    if (!drag || e.pointerId !== drag.id) return;
    dragged = drag.moved;
    drag = null;
    // The click comes right after pointerup, if at all: don't swallow a later one.
    setTimeout(() => (dragged = false));
    scroll.classList.remove("pm-dragging");
  };
  scroll.addEventListener("pointerup", endDrag);
  scroll.addEventListener("pointercancel", endDrag);
  // Swallows the click a drag ends with, before a step or the background
  // sees it.
  scroll.addEventListener(
    "click",
    (e) => {
      if (!dragged) return;
      dragged = false;
      e.stopPropagation();
      e.preventDefault();
    },
    true,
  );

  // Clicking the graph's background closes the drawer; Escape anywhere in
  // the page does too.
  scroll.addEventListener("click", (e) => {
    if (!e.target.closest(".pm-node")) closeDrawer();
  });
  root.addEventListener("keydown", (e) => {
    if (menuFor !== null && e.key === "Escape") {
      e.preventDefault();
      closeMenu(true);
      return;
    }
    // − and + zoom, 0 goes back to 100%, unless typing in the select.
    if (!e.ctrlKey && !e.metaKey && !e.altKey && e.target !== select) {
      const z = { "-": zoom / ZOOM_STEP, _: zoom / ZOOM_STEP, "+": zoom * ZOOM_STEP, "=": zoom * ZOOM_STEP, 0: 1 }[e.key];
      if (z !== undefined) {
        e.preventDefault();
        setZoom(z);
        return;
      }
    }
    if (e.key === "Escape" && picked !== null) {
      e.preventDefault();
      closeDrawer();
      return;
    }
    // Backspace goes up out of a sub map.
    if (e.key === "Backspace" && trail.length > 1 && e.target !== select) {
      e.preventDefault();
      goUp(trail.length - 2);
    }
  });

  const resized = new ResizeObserver(() => place());
  resized.observe(scroll);
  const stopFiles = ctx.on("files", () => refresh());
  refresh();

  return () => {
    finding++; // a refresh still running stops at its next step
    closeMenu();
    stopFiles();
    resized.disconnect();
    root.remove();
    el.style.position = oldPosition;
  };
}

// The plans: each .json file in plans/ with the marker, read and parsed. A
// file that can't be read or parsed is listed with why, so picking it says so.
async function findPlans(ctx) {
  const { hits } = await ctx.searchText(MARKER, { regex: true });
  const paths = [...new Set(hits.map((hit) => hit.path))].filter((p) => p.startsWith(FOLDER) && p.endsWith(".json")).sort();
  return Promise.all(
    paths.map(async (p) => {
      const name = p.split("/").pop();
      let text;
      try {
        text = await ctx.readFile(p);
      } catch (e) {
        console.error("plan-map: reading", p, "failed:", e);
        return { path: p, title: name, error: `It can't be read: ${e?.message || e}` };
      }
      try {
        const json = JSON.parse(text);
        const title = json && typeof json.title === "string" && json.title.trim() ? json.title : name;
        return { path: p, title, json };
      } catch (e) {
        console.error("plan-map: parsing", p, "failed:", e);
        return { path: p, title: name, error: `It isn't valid JSON: ${e.message}` };
      }
    }),
  );
}

// The space between a gap's tracks: TRACK, or less so they all fit clear of
// the boxes on either side.
function trackGap(tracks) {
  return tracks > 1 ? Math.min(TRACK, (GAP_X - 4 * CORNER) / (tracks - 1)) : 0;
}

// An SVG path through the points, with right-angle bends rounded off.
function roundedPath(pts) {
  let d = `M${pts[0].x},${pts[0].y}`;
  for (let i = 1; i < pts.length - 1; i++) {
    const [a, b, c] = [pts[i - 1], pts[i], pts[i + 1]];
    const r = Math.min(CORNER, Math.hypot(b.x - a.x, b.y - a.y) / 2, Math.hypot(c.x - b.x, c.y - b.y) / 2);
    const toward = (p, q) => {
      const len = Math.hypot(q.x - p.x, q.y - p.y) || 1;
      return { x: p.x + ((q.x - p.x) / len) * r, y: p.y + ((q.y - p.y) / len) * r };
    };
    const s = toward(b, a);
    const e = toward(b, c);
    d += ` L${s.x},${s.y} Q${b.x},${b.y} ${e.x},${e.y}`;
  }
  const z = pts[pts.length - 1];
  return `${d} L${z.x},${z.y}`;
}
