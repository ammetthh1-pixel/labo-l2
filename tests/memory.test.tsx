import { describe, it, expect } from "vitest";
import { fileURLToPath } from "node:url";
import { renderToStaticMarkup } from "react-dom/server";
import { runC } from "../src/engine/run";
import { EXAMPLES } from "../src/ui/examples";
import { layoutMemory } from "../src/ui/memoryLayout";
import { MemoryPanel } from "../src/ui/MemoryPanel";

const config = {
  languageWasm: fileURLToPath(new URL("../node_modules/tree-sitter-wasms/out/tree-sitter-c.wasm", import.meta.url)),
};
async function snapshots(source: string) {
  const r = await runC(source, config);
  if (!r.ok) throw new Error(JSON.stringify(r.diagnostics));
  return r.trace.snapshots;
}

describe("schéma mémoire", () => {
  it("aligne les maillons d'une liste", async () => {
    const all = await snapshots(EXAMPLES.find((e) => e.id === "liste")!.code);
    const full = all.find((s) => s.heap.length === 3 && s.stack.length === 1)!;
    const blocks = layoutMemory(full).boxes.filter((b) => b.state === "heap");
    expect(blocks).toHaveLength(3);
    expect(new Set(blocks.map((b) => b.y)).size).toBe(1);
    expect(renderToStaticMarkup(<MemoryPanel snapshot={full} />)).toContain("Node 0x");
  });
  it("signale bloc perdu et pointeur vers un bloc libéré", async () => {
    const lost = (await snapshots("int main() { int *p = malloc(sizeof(int)); p = NULL; return 0; }")).at(-1)!;
    expect(layoutMemory(lost).boxes.map((b) => b.state)).toContain("lost");
    const freed = await snapshots("int main() {\n int *p = malloc(sizeof(int));\n free(p);\n return 0;\n}");
    expect(layoutMemory(freed[2]).edges[0].bad).toBe(true);
  });
});