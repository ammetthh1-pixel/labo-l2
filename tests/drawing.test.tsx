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
const code = (id: string) => EXAMPLES.find((e) => e.id === id)!.code;
const output = (all: Awaited<ReturnType<typeof snapshots>>) => all.at(-1)!.stdout.join("").match(/\d+/g);

describe("dessin des tableaux", () => {
  it("pile : cases en ligne, repère « sommet », cases libres grisées", async () => {
    const all = await snapshots(code("pile-tableau"));
    expect(output(all)).toEqual(["30", "20", "10"]);
    const full = all.find((s) => s.stack[0]?.variables["maPile.sommet"] && JSON.stringify(s.stack[0].variables["maPile.sommet"]).includes("2"))!;
    const main = layoutMemory(full).boxes.find((b) => b.title === "main()")!;
    expect(main.slots).toHaveLength(5);
    expect(new Set(main.slots.map((s) => s.y)).size).toBe(1);
    expect(main.slots[2].marks).toEqual(["sommet"]);
    expect(renderToStaticMarkup(<MemoryPanel snapshot={full} />)).toContain("slot-mark");
  });

  it("file circulaire : les cases occupées suivent debut et nb", async () => {
    const all = await snapshots(code("file-circulaire"));
    expect(output(all)).toEqual(["10", "20", "30", "40", "50", "60", "70"]);
    const states = all.map((s) => layoutMemory(s).boxes.find((b) => b.title === "main()")?.slots ?? []);
    // Après 2 défilements et 1 ajout : les cases 2 et 3 sont occupées, 0, 1 et 4 sont libres.
    expect(states.some((s) => s.map((c) => c.state).join() === "free,free,used,used,free")).toBe(true);
  });

  it.each([
    [3, "3"],
    [-1, "-1"],
  ])("débordement à l'indice %i : une case rouge en plus", async (index, shown) => {
    const all = await snapshots(`int main() { int t[3] = {1, 2, 3}; t[${index}] = 0; return 0; }`);
    const slots = layoutMemory(all.at(-1)!).boxes[0].slots;
    const bad = slots.find((s) => s.state === "overflow")!;
    expect(String(bad.index)).toBe(shown);
    expect(new Set(slots.map((s) => s.x)).size).toBe(4);
  });
});