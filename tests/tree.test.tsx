import { describe, it, expect } from "vitest";
import { fileURLToPath } from "node:url";
import { renderToStaticMarkup } from "react-dom/server";
import { runC } from "../src/engine/run";
import { EXAMPLES } from "../src/ui/examples";
import { layoutMemory, type Box } from "../src/ui/memoryLayout";
import { MemoryPanel } from "../src/ui/MemoryPanel";

const config = {
  languageWasm: fileURLToPath(new URL("../node_modules/tree-sitter-wasms/out/tree-sitter-c.wasm", import.meta.url)),
};
async function snapshots(source: string) {
  const r = await runC(source, config);
  if (!r.ok) throw new Error(JSON.stringify(r.diagnostics));
  return r.trace.snapshots;
}
const abr = () => snapshots(EXAMPLES.find((e) => e.id === "abr")!.code);
const nodes = (boxes: Box[]) => boxes.filter((b) => b.ports !== undefined);
const val = (b: Box) => Number(b.rows.find((r) => r.name === "val")!.text);

describe("dessin des arbres", () => {
  it("ABR : racine en haut, valeurs triées de gauche à droite", async () => {
    const all = await abr();
    expect(all.at(-1)!.stdout.join("")).toBe("20 30 40 50 60 70 ");
    const full = all.find((s) => s.heap.length === 6 && s.stack.length === 1 && s.stack[0].line > 41)!;
    const boxes = nodes(layoutMemory(full).boxes);
    expect(boxes).toHaveLength(6);
    expect([...boxes].sort((a, b) => a.x - b.x).map(val)).toEqual([20, 30, 40, 50, 60, 70]);
    const root = boxes.find((b) => val(b) === 50)!;
    expect(boxes.every((b) => b === root || b.y > root.y)).toBe(true);
    expect(new Set(boxes.map((b) => b.y)).size).toBe(3);
    expect(renderToStaticMarkup(<MemoryPanel snapshot={full} />)).toContain("∅");
  });

  it("aucun nœud perdu ni superposé pendant tout le programme", async () => {
    for (const s of await abr()) {
      const boxes = nodes(layoutMemory(s).boxes);
      expect(boxes.filter((b) => b.state === "lost")).toEqual([]);
      expect(new Set(boxes.map((b) => b.x)).size).toBe(boxes.length);
    }
  });

  it("un fils unique reste du bon côté ; une liste n'est pas prise pour un arbre", async () => {
    const tree = await snapshots(`struct N { int val; struct N *left; struct N *right; };
int main() { struct N *a = malloc(sizeof(struct N)); struct N *b = malloc(sizeof(struct N));
a->val = 1; a->left = NULL; a->right = b; b->val = 2; b->left = NULL; b->right = NULL; return 0; }`);
    const [a, b] = nodes(layoutMemory(tree.at(-2)!).boxes).sort((p, q) => val(p) - val(q));
    expect(b.x).toBeGreaterThan(a.x);
    const list = await snapshots(EXAMPLES.find((e) => e.id === "liste")!.code);
    expect(list.every((s) => nodes(layoutMemory(s).boxes).length === 0)).toBe(true);
  });
});