import type { Value } from "../trace/trace";

export type Item = { name: string; value: Value };
export type ArrayGroup = { name: string; cells: Item[] };
export type Entry = Item | ArrayGroup;

export const isArray = (e: Entry): e is ArrayGroup => "cells" in e;

/** Regroupe les cases « data[0] », « data[1] »... en un seul tableau « data ». */
export function groupArrays(items: Item[]): Entry[] {
  const out: Entry[] = [];
  for (const item of items) {
    const match = item.name.match(/^(.*)\[\d+\]$/);
    if (match === null) {
      out.push(item);
      continue;
    }
    const last = out[out.length - 1];
    if (last !== undefined && isArray(last) && last.name === match[1]) last.cells.push(item);
    else out.push({ name: match[1], cells: [item] });
  }
  return out;
}

const CONTAINERS = ["pile", "stack", "p", "file", "queue", "f", "data"];
const INDEX_NAMES = ["sommet", "top", "debut", "tete", "fin", "queue", "nb"];

/**
 * Lit, à côté d'un tableau, les champs qui lui servent d'indices (même préfixe : « p.sommet » pour « p.data »).
 * C'est une convention de noms : le C ne dit pas quelles variables indexent un tableau.
 */
export function readIndexes(array: ArrayGroup, items: Item[]) {
  const prefix = array.name.slice(0, array.name.lastIndexOf(".") + 1);
  const found = new Map<string, number>();
  // Hors d'une struct, seuls une pile ou une file reconnues à leur nom reçoivent des repères
  // (sinon « debut » et « fin » s'afficheraient aussi sous « visite » ou sous une matrice).
  const related = prefix !== "" || CONTAINERS.includes(array.name.toLowerCase());
  for (const { name, value } of items) {
    const short = name.slice(prefix.length);
    if (related && name.startsWith(prefix) && INDEX_NAMES.includes(short) && value.kind === "int") found.set(short, value.value);
  }
  const length = array.cells.length;
  const top = found.get("sommet") ?? found.get("top");
  const head = found.get("debut") ?? found.get("tete");
  const count = found.get("nb");

  /** La case fait-elle partie de la pile ou de la file ? (true si on ne sait pas) */
  const used = (i: number): boolean => {
    if (top !== undefined) return i <= top;
    if (head !== undefined && count !== undefined) return (i - head + length) % length < count;
    return true;
  };
  const marks = (i: number): string[] => [...found].filter(([k, v]) => k !== "nb" && v === i).map(([k]) => k);
  return { used, marks };
}