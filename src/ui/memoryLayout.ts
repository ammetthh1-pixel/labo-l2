import type { Address, Snapshot, Value } from "../trace/trace";
import { formatValue } from "./describe";

export const ROW = 22;
export const WIDTH = 150;
const GAP = 60;

export type Box = {
  key: string;
  x: number;
  y: number;
  title: string;
  rows: { name: string; text: string }[];
  state: "stack" | "heap" | "freed" | "lost";
};
export type Edge = { key: string; d: string; bad: boolean };
export type Layout = { boxes: Box[]; edges: Edge[]; width: number; height: number };

const target = (v: Value): Address | null => (v.kind === "pointer" ? v.address : null);

/** Calcule la position des cadres, des blocs et des flèches (fonction pure, sans React). */
export function layoutMemory(snapshot: Snapshot): Layout {
  const heap = new Map(snapshot.heap.map((b) => [b.address, b]));
  const place = new Map<Address, { col: number; row: number }>();
  let row = 0;

  // Le 1er pointeur d'un bloc reste sur la même ligne (liste), les suivants descendent (arbre).
  const visit = (address: Address | null, col: number): boolean => {
    const block = address === null ? undefined : heap.get(address);
    if (address === null || block === undefined || place.has(address)) return false;
    place.set(address, { col, row });
    let placedChild = false;
    for (const cell of block.cells) {
      const next = target(cell.value);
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

  const boxes: Box[] = [];
  const anchors = new Map<Address, { x: number; y: number; stack: boolean }>();
  const pointers: { key: string; x: number; y: number; to: Address }[] = [];

  const addBox = (box: Omit<Box, "rows">, cells: { name: string; value: Value }[]) => {
    const rows = cells.map((cell, i) => {
      const to = target(cell.value);
      if (to !== null) {
        pointers.push({ key: `${box.key}.${cell.name}`, x: box.x + WIDTH - 12, y: box.y + ROW * (i + 1) + ROW / 2, to });
      }
      return { name: cell.name, text: to !== null ? "●" : formatValue(cell.value) };
    });
    boxes.push({ ...box, rows });
  };

  let y = 0;
  for (const frame of [...snapshot.stack].reverse()) {
    const cells = Object.entries(frame.variables).map(([name, value]) => ({ name, value }));
    cells.forEach((c, i) => {
      const address = frame.addresses?.[c.name];
      if (address !== undefined) anchors.set(address, { x: WIDTH, y: y + ROW * (i + 1) + ROW / 2, stack: true });
    });
    addBox({ key: `f${frame.id}`, x: 0, y, title: `${frame.name}()`, state: "stack" }, cells);
    y += ROW * (cells.length + 1) + 12;
  }

  const rowHeights: number[] = [];
  for (const [address, p] of place) {
    const height = ROW * ((heap.get(address)?.cells.length ?? 0) + 1);
    rowHeights[p.row] = Math.max(rowHeights[p.row] ?? 0, height);
  }
  for (const [address, p] of place) {
    const block = heap.get(address);
    if (block === undefined) continue;
    const x = (WIDTH + GAP) * (p.col + 1);
    const top = rowHeights.slice(0, p.row).reduce((sum, h) => sum + (h ?? 0) + 16, 0);
    anchors.set(address, { x, y: top + ROW / 2, stack: false });
    const state = block.freed ? "freed" : reachable.has(address) ? "heap" : "lost";
    const note = state === "freed" ? " libéré" : state === "lost" ? " perdu !" : "";
    addBox({ key: `b${address}`, x, y: top, title: `${block.typeName} 0x${address.toString(16)}${note}`, state }, block.cells);
  }

  const edges = pointers.map(({ key, x, y: from, to }): Edge => {
    const a = anchors.get(to);
    // Cible disparue : petite flèche rouge qui ne mène nulle part.
    if (a === undefined) return { key, d: `M${x} ${from} h30`, bad: true };
    const c2 = a.stack ? a.x + 50 : a.x - 40;
    return { key, d: `M${x} ${from} C${x + 50} ${from} ${c2} ${a.y} ${a.x} ${a.y}`, bad: heap.get(to)?.freed === true };
  });

  return {
    boxes,
    edges,
    width: Math.max(...boxes.map((b) => b.x + WIDTH), WIDTH) + 60,
    height: Math.max(...boxes.map((b) => b.y + ROW * (b.rows.length + 1)), ROW) + 8,
  };
}