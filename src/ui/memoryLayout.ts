import type { Address, Snapshot, Value } from "../trace/trace";
import { groupArrays, isArray, readIndexes, type Item } from "./arrays";
import { formatValue } from "./describe";

export const ROW = 22;
export const WIDTH = 170;
export const CELL = 44;
export const PER_LINE = 10;
/** Hauteur d'une ligne de cases : indice, case, repères (sommet, debut, fin). */
export const LINE = 58;
const GAP = 60;

export type Slot = {
  x: number;
  y: number;
  index: number;
  text: string;
  marks: string[];
  state: "used" | "free" | "overflow";
};
export type Box = {
  key: string;
  x: number;
  y: number;
  width: number;
  height: number;
  title: string;
  rows: { name: string; text: string; y: number }[];
  slots: Slot[];
  state: "stack" | "heap" | "freed" | "lost";
};
export type Edge = { key: string; d: string; bad: boolean };
export type Layout = { boxes: Box[]; edges: Edge[]; width: number; height: number };

const target = (v: Value): Address | null => (v.kind === "pointer" ? v.address : null);
type Cell = Item & { address?: Address };
type Anchor = { x: number; y: number; from: "right" | "left" | "top" };
type Pointer = { key: string; x: number; y: number; to: Address };

/** Construit une boîte (cadre ou bloc) en position (x, y) et note ses flèches et ses cibles. */
function makeBox(
  head: Pick<Box, "key" | "x" | "y" | "title" | "state">,
  cells: Cell[],
  overflow: number[],
  anchors: Map<Address, Anchor>,
  pointers: Pointer[],
): Box {
  const entries = groupArrays(cells);
  const addresses = new Map(cells.map((c) => [c.name, c.address]));
  const rows: Box["rows"] = [];
  const slots: Slot[] = [];
  const side = head.state === "stack" ? "right" : "left";
  // Une case fautive prolonge le tableau d'un cran, à gauche ou à droite.
  const [start, attempted] = overflow;
  const spill = (first: Item) => addresses.get(first.name) === start && attempted !== undefined;

  let width = WIDTH;
  for (const e of entries) {
    if (!isArray(e)) continue;
    const extra = spill(e.cells[0]) ? 1 : 0;
    width = Math.max(width, Math.min(e.cells.length + extra, PER_LINE + extra) * CELL + 16);
  }
  const edge = head.x + (side === "right" ? width : 0);

  const link = (item: Item, x: number, y: number) => {
    const to = target(item.value);
    if (to !== null) pointers.push({ key: `${head.key}.${item.name}`, x, y, to });
    return to !== null ? "●" : formatValue(item.value);
  };

  let y = head.y + ROW;
  for (const e of entries) {
    if (!isArray(e)) {
      const address = addresses.get(e.name);
      if (address !== undefined) anchors.set(address, { x: edge, y: y + ROW / 2, from: side });
      rows.push({ name: e.name, text: link(e, head.x + width - 12, y + ROW / 2), y });
      y += ROW;
      continue;
    }
    if (e.name !== "") {
      rows.push({ name: `${e.name}[ ]`, text: "", y });
      y += ROW;
    }
    const { used, marks } = readIndexes(e, cells);
    const before = spill(e.cells[0]) && attempted < start ? 1 : 0;
    e.cells.forEach((item, i) => {
      const x = head.x + 8 + ((i % PER_LINE) + before) * CELL;
      const top = y + Math.floor(i / PER_LINE) * LINE;
      const address = addresses.get(item.name);
      if (address !== undefined) {
        anchors.set(address, { x: x + CELL / 2, y: top + 13, from: "top" });
      }
      const text = link(item, x + CELL / 2, top + 24);
      slots.push({ x, y: top, index: i, text, marks: marks(i), state: used(i) ? "used" : "free" });
    });
    const lines = Math.ceil(e.cells.length / PER_LINE);
    if (spill(e.cells[0])) {
      const second = addresses.get(e.cells[1]?.name ?? "");
      const index = second === undefined ? (attempted < start ? -1 : 1) : (attempted - start) / (second - start);
      const column = before ? 0 : ((e.cells.length - 1) % PER_LINE) + 1;
      slots.push({ x: head.x + 8 + column * CELL, y: y + (before ? 0 : lines - 1) * LINE, index, text: "✗", marks: [], state: "overflow" });
    }
    y += lines * LINE;
  }
  return { ...head, width, height: y - head.y, rows, slots };
}

/** Calcule la position des cadres, des blocs et des flèches (fonction pure, sans React). */
export function layoutMemory(snapshot: Snapshot): Layout {
  const heap = new Map(snapshot.heap.map((b) => [b.address, b]));
  // Un pointeur vers un champ (&p->val) désigne le bloc qui contient ce champ.
  const owner = new Map<Address, Address>();
  for (const b of snapshot.heap) for (const c of b.cells) if (c.address !== undefined) owner.set(c.address, b.address);
  const blockOf = (a: Address | null): Address | null => (a === null ? null : (owner.get(a) ?? a));
  const place = new Map<Address, { col: number; row: number }>();
  let row = 0;

  // Le 1er pointeur d'un bloc reste sur la même ligne (liste), les suivants descendent (arbre).
  const visit = (raw: Address | null, col: number): boolean => {
    const address = blockOf(raw);
    const block = address === null ? undefined : heap.get(address);
    if (address === null || block === undefined || place.has(address)) return false;
    place.set(address, { col, row });
    let placedChild = false;
    for (const cell of block.cells) {
      const next = blockOf(target(cell.value));
      if (next === null || !heap.has(next) || place.has(next)) continue;
      if (placedChild) row++;
      placedChild = visit(next, col + 1) || placedChild;
    }
    return true;
  };

  // Une adresse en cours de retour (pas encore rangée chez l'appelant) n'est pas perdue.
  for (const event of snapshot.events) {
    if (event.type === "RETURN" && event.returnValue !== undefined && visit(target(event.returnValue), 0)) row++;
  }
  for (const frame of snapshot.stack) {
    for (const value of Object.values(frame.variables)) if (visit(target(value), 0)) row++;
  }
  const reachable = new Set(place.keys());
  for (const address of heap.keys()) if (visit(address, 0)) row++;

  const fault = snapshot.events.find((e) => e.type === "ERROR" && e.code === "OUT_OF_BOUNDS");
  const overflow = fault?.type === "ERROR" ? (fault.addresses ?? []) : [];
  const boxes: Box[] = [];
  const anchors = new Map<Address, Anchor>();
  const pointers: Pointer[] = [];

  let y = 0;
  for (const frame of [...snapshot.stack].reverse()) {
    const cells = Object.entries(frame.variables).map(([name, value]) => ({ name, value, address: frame.addresses?.[name] }));
    const box = makeBox({ key: `f${frame.id}`, x: 0, y, title: `${frame.name}()`, state: "stack" }, cells, overflow, anchors, pointers);
    boxes.push(box);
    y += box.height + 12;
  }
  const stackWidth = Math.max(WIDTH, ...boxes.map((b) => b.width));

  // Les blocs sont d'abord mesurés (en 0,0), puis placés : la largeur d'une colonne dépend de ses tableaux.
  const widths: number[] = [];
  const heights: number[] = [];
  const measured = [...place].flatMap(([address, p]) => {
    const block = heap.get(address);
    if (block === undefined) return [];
    const size = makeBox({ key: "", x: 0, y: 0, title: "", state: "heap" }, block.cells, overflow, new Map(), []);
    widths[p.col] = Math.max(widths[p.col] ?? WIDTH, size.width);
    heights[p.row] = Math.max(heights[p.row] ?? 0, size.height);
    return [{ address, block, p }];
  });
  for (const { address, block, p } of measured) {
    const x = stackWidth + GAP + widths.slice(0, p.col).reduce((sum, w) => sum + (w ?? WIDTH) + GAP, 0);
    const top = heights.slice(0, p.row).reduce((sum, h) => sum + (h ?? 0) + 16, 0);
    const state = block.freed ? "freed" : reachable.has(address) ? "heap" : "lost";
    const note = state === "freed" ? " libéré" : state === "lost" ? " perdu !" : "";
    const title = `${block.typeName} 0x${address.toString(16)}${note}`;
    boxes.push(makeBox({ key: `b${address}`, x, y: top, title, state }, block.cells, overflow, anchors, pointers));
    anchors.set(address, { x, y: top + ROW / 2, from: "left" });
  }

  const edges = pointers.map(({ key, x, y: from, to }): Edge => {
    const a = anchors.get(to);
    // Cible disparue : petite flèche rouge qui ne mène nulle part.
    if (a === undefined) return { key, d: `M${x} ${from} h30`, bad: true };
    const c2 = a.from === "right" ? `${a.x + 50} ${a.y}` : a.from === "left" ? `${a.x - 40} ${a.y}` : `${a.x} ${a.y - 40}`;
    return { key, d: `M${x} ${from} C${x + 50} ${from} ${c2} ${a.x} ${a.y}`, bad: heap.get(blockOf(to) ?? to)?.freed === true };
  });

  return {
    boxes,
    edges,
    width: Math.max(WIDTH, ...boxes.map((b) => b.x + b.width)) + 60,
    height: Math.max(ROW, ...boxes.map((b) => b.y + b.height)) + 8,
  };
}