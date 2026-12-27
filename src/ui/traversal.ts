import type { Snapshot, Value } from "../trace/trace";
import { groupArrays, isArray, type Item } from "./arrays";

const VISITED = ["visite", "visites", "visited", "vu", "marque", "marques"];
const QUEUE = ["file", "queue", "f"];
const STACK = ["pile", "stack", "p"];
const VERTEX = ["s", "u", "sommet", "courant"];
const HEAD = ["debut", "tete"];
const TAIL = ["fin", "queue"];
const DFS_NAME = /dfs|profondeur|parcours/i;

const short = (name: string): string => name.slice(name.lastIndexOf(".") + 1).toLowerCase();
const int = (v: Value | undefined): number | undefined => (v?.kind === "int" ? v.value : undefined);
const toItems = (variables: Record<string, Value>): Item[] => Object.entries(variables).map(([name, value]) => ({ name, value }));

/** Les zones de la mémoire : globales, puis chaque cadre. */
const places = (s: Snapshot): Item[][] => [...(s.globals ? [s.globals] : []), ...s.stack].map((f) => toItems(f.variables));

/** Sommets marqués dans le tableau « visite » (null s'il n'y en a pas). */
export function visitedSet(snapshot: Snapshot): number[] | null {
  for (const items of places(snapshot)) {
    const array = groupArrays(items).filter(isArray).find((a) => VISITED.includes(short(a.name)));
    if (array) return array.cells.flatMap((c, i) => ((int(c.value) ?? 0) !== 0 ? [i] : []));
  }
  return null;
}

/** Ordre dans lequel les sommets ont été marqués, depuis le début jusqu'au pas affiché. */
export function visitOrder(history: Snapshot[]): number[] {
  const order: number[] = [];
  for (const snapshot of history) {
    for (const s of visitedSet(snapshot) ?? []) if (!order.includes(s)) order.push(s);
  }
  return order;
}

export type Waiting = { kind: "file" | "pile" | "recursion"; vertices: number[] };

/**
 * Ce qui attend : la file d'un BFS, la pile d'un DFS itératif, ou les appels d'un DFS récursif.
 * Conventions lues : file = cases [debut, fin[ (ou nb cases à partir de debut) ; pile = cases 0 à sommet.
 */
export function waiting(snapshot: Snapshot): Waiting | null {
  for (const items of places(snapshot)) {
    for (const array of groupArrays(items).filter(isArray)) {
      const own = short(array.name);
      const prefix = array.name.slice(0, array.name.lastIndexOf(".") + 1);
      // Dans une struct (« f.data »), c'est le nom de la struct qui compte.
      const owner = prefix === "" ? own : short(prefix.slice(0, -1));
      const read = (names: string[]) =>
        int(items.find((i) => i.name.startsWith(prefix) && names.includes(i.name.slice(prefix.length).toLowerCase()))?.value);
      const at = (i: number) => int(array.cells[i]?.value);
      const length = array.cells.length;
      const defined = (v: number | undefined): v is number => v !== undefined;

      const head = read(HEAD);
      const tail = read(TAIL);
      const count = read(["nb"]);
      if ((QUEUE.includes(own) || QUEUE.includes(owner)) && head !== undefined) {
        const size = count ?? (tail === undefined ? 0 : tail - head);
        const vertices = Array.from({ length: Math.max(0, Math.min(size, length)) }, (_, i) => at((head + i) % length));
        return { kind: "file", vertices: vertices.filter(defined) };
      }
      const top = read(["sommet", "top"]);
      if ((STACK.includes(own) || STACK.includes(owner)) && top !== undefined) {
        const vertices = Array.from({ length: Math.max(0, Math.min(top + 1, length)) }, (_, i) => at(i));
        return { kind: "pile", vertices: vertices.filter(defined) };
      }
    }
  }
  const calls = snapshot.stack
    .filter((f) => DFS_NAME.test(f.name))
    .flatMap((f) => {
      const v = int(toItems(f.variables).find((i) => VERTEX.includes(i.name))?.value);
      return v === undefined ? [] : [v];
    });
  return calls.length > 0 ? { kind: "recursion", vertices: calls } : null;
}

/** Sommet en cours de traitement : la variable s ou u de la fonction la plus récente. */
export function currentVertex(snapshot: Snapshot): number | null {
  for (const frame of [...snapshot.stack].reverse()) {
    const found = toItems(frame.variables).find((i) => VERTEX.includes(i.name) && i.value.kind === "int");
    if (found) return int(found.value) ?? null;
  }
  return null;
}