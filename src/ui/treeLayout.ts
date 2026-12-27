import type { Address, HeapBlock } from "../trace/trace";

/** Paires de noms de champs qui désignent les deux fils d'un nœud. */
const PAIRS = [
  ["gauche", "droite"],
  ["left", "right"],
  ["fg", "fd"],
  ["sag", "sad"],
  ["filsg", "filsd"],
  ["filsgauche", "filsdroit"],
  ["g", "d"],
];

/** Noms des champs « fils gauche » et « fils droit » d'un bloc, ou null si ce n'est pas un nœud d'arbre binaire. */
export function childFields(block: HeapBlock): [string, string] | null {
  const byName = new Map(
    block.cells
      .filter((c) => c.value.kind === "pointer" || c.value.kind === "uninit")
      .map((c) => [c.name.replace(/_/g, "").toLowerCase(), c.name]),
  );
  for (const [l, r] of PAIRS) {
    const left = byName.get(l);
    const right = byName.get(r);
    if (left !== undefined && right !== undefined) return [left, right];
  }
  return null;
}

export type TreePlace = { column: number; depth: number };

/**
 * Place les nœuds : la colonne suit le parcours infixe (gauche, racine, droite), la profondeur donne la hauteur.
 * Ainsi un fils gauche est toujours à gauche de son père, et un ABR se lit trié de gauche à droite.
 */
export function placeTrees(blocks: HeapBlock[]): Map<Address, TreePlace> {
  const nodes = new Map(blocks.filter((b) => childFields(b) !== null).map((b) => [b.address, b]));

  // Chaque nœud n'a qu'un père sur le dessin. Les blocs vivants choisissent avant les blocs libérés.
  const children = new Map<Address, [Address | null, Address | null]>();
  const claimed = new Set<Address>();
  const ordered = [...nodes.values()].sort((a, b) => Number(a.freed) - Number(b.freed));
  for (const block of ordered) {
    const pick = childFields(block)!.map((name) => {
      const value = block.cells.find((c) => c.name === name)!.value;
      const child = value.kind === "pointer" ? value.address : null;
      if (child === null || child === block.address || !nodes.has(child) || claimed.has(child)) return null;
      claimed.add(child);
      return child;
    });
    children.set(block.address, [pick[0], pick[1]]);
  }

  const places = new Map<Address, TreePlace>();
  let column = 0;
  const walk = (address: Address, depth: number): void => {
    if (places.has(address)) return;
    const [left, right] = children.get(address)!;
    if (left !== null) walk(left, depth + 1);
    places.set(address, { column: column++, depth });
    if (right !== null) walk(right, depth + 1);
  };
  // D'abord les vraies racines, puis ce qui resterait (pointeurs formant un cycle).
  for (const address of nodes.keys()) if (!claimed.has(address)) walk(address, 0);
  for (const address of nodes.keys()) walk(address, 0);
  return places;
}