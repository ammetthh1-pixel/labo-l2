import type { Address, Snapshot, Value } from "../trace/trace";
import { groupArrays, isArray, type ArrayGroup, type Item } from "./arrays";

export type GraphEdge = { from: number; to: number; weight: number };
export type Graph = { name: string; size: number; edges: GraphEdge[]; directed: boolean };

/** Seuls ces noms sont pris pour des graphes : toute matrice n'en est pas un. */
const GRAPH_NAMES = ["g", "graphe", "graph", "adj", "adjacence", "listes", "liste_adj", "listeadj", "matadj", "mat_adj"];
const COUNT_NAMES = ["n", "nb", "ns", "nbsommets", "nb_sommets", "nbs"];
const VERTEX_FIELDS = ["sommet", "dest", "voisin", "s", "v", "val", "num"];
const NEXT_FIELDS = ["suivant", "suiv", "next"];

const lastName = (name: string): string => name.slice(name.lastIndexOf(".") + 1).toLowerCase();
const intOf = (v: Value | undefined): number | null => (v?.kind === "int" ? v.value : null);

/** Nombre de sommets : un champ ou une variable « n » voisine, sinon la taille du tableau. */
function vertexCount(items: Item[], length: number): number {
  const found = items.find((i) => COUNT_NAMES.includes(lastName(i.name)));
  const n = intOf(found?.value);
  return n !== null && n > 0 && n <= length ? n : length;
}

function finish(name: string, size: number, edges: GraphEdge[]): Graph {
  const has = new Set(edges.map((e) => `${e.from}>${e.to}:${e.weight}`));
  const directed = edges.some((e) => !has.has(`${e.to}>${e.from}:${e.weight}`));
  return { name, size, edges: directed ? edges : edges.filter((e) => e.from <= e.to), directed };
}

/** Cherche un graphe (matrice ou listes d'adjacence) dans la pile puis dans le tas. */
export function findGraph(snapshot: Snapshot): Graph | null {
  const heap = new Map(snapshot.heap.filter((b) => !b.freed).map((b) => [b.address, b]));
  const places: Item[][] = [
    ...[...(snapshot.globals ? [snapshot.globals] : []), ...snapshot.stack].map((f) => Object.entries(f.variables).map(([name, value]) => ({ name, value }))),
    ...[...heap.values()].map((b) => b.cells),
  ];

  for (const items of places) {
    const groups = groupArrays(items).filter(isArray);

    // Matrice : des lignes « G[0] », « G[1] »... aussi longues qu'il y a de lignes.
    const matrices = new Map<string, ArrayGroup[]>();
    for (const g of groups) {
      const row = g.name.match(/^(.*)\[\d+\]$/);
      if (row !== null) matrices.set(row[1], [...(matrices.get(row[1]) ?? []), g]);
    }
    for (const [name, rows] of matrices) {
      if (!GRAPH_NAMES.includes(lastName(name)) || rows.some((r) => r.cells.length !== rows.length)) continue;
      const size = vertexCount(items, rows.length);
      const edges: GraphEdge[] = [];
      for (let from = 0; from < size; from++) {
        for (let to = 0; to < size; to++) {
          const weight = intOf(rows[from].cells[to].value);
          if (weight !== null && weight !== 0) edges.push({ from, to, weight });
        }
      }
      return finish(name, size, edges);
    }

    // Listes d'adjacence : un tableau de pointeurs vers des maillons (sommet, suivant).
    for (const g of groups) {
      if (!GRAPH_NAMES.includes(lastName(g.name)) || !g.cells.every((c) => c.value.kind === "pointer" || c.value.kind === "uninit")) continue;
      const size = vertexCount(items, g.cells.length);
      const edges: GraphEdge[] = [];
      for (let from = 0; from < size; from++) {
        const seen = new Set<Address>();
        let value: Value | undefined = g.cells[from].value;
        while (value?.kind === "pointer" && value.address !== null && !seen.has(value.address)) {
          seen.add(value.address);
          const cells: Item[] = heap.get(value.address)?.cells ?? [];
          const to = intOf(cells.find((c) => VERTEX_FIELDS.includes(c.name.toLowerCase()))?.value);
          const weight = intOf(cells.find((c) => c.name.toLowerCase() === "poids")?.value) ?? 1;
          if (to !== null && to >= 0 && to < size) edges.push({ from, to, weight });
          value = cells.find((c) => NEXT_FIELDS.includes(c.name.toLowerCase()))?.value;
        }
      }
      return finish(g.name, size, edges);
    }
  }
  return null;
}