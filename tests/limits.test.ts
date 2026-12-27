import { describe, it, expect } from "vitest";
import { fileURLToPath } from "node:url";
import { runC } from "../src/engine/run";

const config = {
  languageWasm: fileURLToPath(new URL("../node_modules/tree-sitter-wasms/out/tree-sitter-c.wasm", import.meta.url)),
};

describe("limites de mémoire", () => {
  it("arrête une trace trop grosse avant de saturer le navigateur", async () => {
    const r = await runC("int G[100][100]; int main() { for (int i = 0; i < 1000; i++) G[0][0] = i; return 0; }", config);
    if (!r.ok) throw new Error(r.diagnostics[0].message);
    const error = r.trace.snapshots.at(-1)!.events.find((e) => e.type === "ERROR");
    expect(error).toMatchObject({ code: "STEP_LIMIT" });
    expect(r.trace.snapshots.length).toBeLessThan(200);
  });
});