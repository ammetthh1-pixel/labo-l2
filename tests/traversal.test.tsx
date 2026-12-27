import { describe, it, expect } from "vitest";
import { fileURLToPath } from "node:url";
import { renderToStaticMarkup } from "react-dom/server";
import { runC } from "../src/engine/run";
import { EXAMPLES } from "../src/ui/examples";
import { GraphPanel } from "../src/ui/GraphPanel";
import { layoutMemory } from "../src/ui/memoryLayout";
import { visitOrder, waiting } from "../src/ui/traversal";

const config = {
  languageWasm: fileURLToPath(new URL("../node_modules/tree-sitter-wasms/out/tree-sitter-c.wasm", import.meta.url)),
};
async function snapshots(source: string) {
  const r = await runC(source, config);
  if (!r.ok) throw new Error(JSON.stringify(r.diagnostics));
  return r.trace.snapshots;
}
const example = (id: string) => snapshots(EXAMPLES.find((e) => e.id === id)!.code);
const output = (all: Awaited<ReturnType<typeof snapshots>>) => all.at(-1)!.stdout.join("").trim();

describe("variables globales", () => {
  it("valent 0 ou NULL, sont partagées et peuvent être masquées", async () => {
    const all = await snapshots(`#include <stdlib.h>
int compteur; int t[3] = {7}; int *tete;
void plus(void) { compteur++; }
int main() { plus(); plus(); printf("%d %d %d %d ", compteur, t[0], t[2], tete == NULL);
int compteur = 9; tete = malloc(sizeof(int)); *tete = compteur; printf("%d", *tete); free(tete); return 0; }`);
    expect(output(all)).toBe("2 7 0 1 9");
    expect(all[0].globals?.variables.compteur).toEqual({ kind: "int", value: 0 });
    const boxes = all.flatMap((s) => layoutMemory(s).boxes);
    expect(boxes.some((b) => b.title === "globales")).toBe(true);
    expect(boxes.filter((b) => b.state === "lost")).toEqual([]);
  });
});

describe("parcours de graphe", () => {
  it("DFS : ordre de visite et pile des appels", async () => {
    const all = await example("dfs");
    expect(output(all)).toBe("0 1 3 4 2 5");
    expect(visitOrder(all)).toEqual([0, 1, 3, 4, 2, 5]);
    expect(all.map((s) => waiting(s)?.vertices.join()).includes("0,1,4")).toBe(true);
  });

  it("BFS : la file suit debut et fin", async () => {
    const all = await example("bfs");
    expect(output(all)).toBe("0 1 2 3 4 5");
    expect(visitOrder(all)).toEqual([0, 1, 2, 3, 4, 5]);
    const step = all.findIndex((s) => waiting(s)?.vertices.join() === "2,3,4");
    expect(step).toBeGreaterThan(0);
    const html = renderToStaticMarkup(<GraphPanel snapshot={all[step]} history={all.slice(0, step + 1)} />);
    expect(html).toContain("File (la tête est à gauche)");
    expect(html).toContain("vertex visited waiting");
  });

  it("les repères debut et fin ne vont que sous la file", async () => {
    const all = await example("bfs");
    const step = all.findIndex((s) => waiting(s)?.vertices.join() === "2,3,4");
    const globals = layoutMemory(all[step]).boxes.find((b) => b.title === "globales")!;
    expect(globals.slots.flatMap((c) => c.marks).sort()).toEqual(["debut", "fin"]);
  });
});