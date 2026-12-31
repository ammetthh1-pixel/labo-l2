import { describe, it, expect } from "vitest";
import { fileURLToPath } from "node:url";
import { runC } from "../src/engine/run";

const config = {
  languageWasm: fileURLToPath(new URL("../node_modules/tree-sitter-wasms/out/tree-sitter-c.wasm", import.meta.url)),
};
const run = async (src: string) => {
  const r = await runC(src, config);
  if (!r.ok) return { diag: r.diagnostics[0].message, out: "", error: undefined };
  const last = r.trace.snapshots[r.trace.snapshots.length - 1];
  const error = last.events.find((e) => e.type === "ERROR");
  return { diag: "", out: last.stdout.join(""), error: error?.type === "ERROR" ? error.code : undefined };
};

describe("pointeurs", () => {
  it("passage par adresse, **pp et (*p)++", async () => {
    const r = await run(`void echange(int *x, int *y) { int t = *x; *x = *y; *y = t; }
int main() { int a = 1, b = 2; echange(&a, &b); int *p = &a; int **pp = &p; **pp += 5; (*p)++;
printf("%d %d", a, b); return 0; }`);
    expect(r.out).toBe("8 1");
  });
  it("NULL, pointeur pendant, non initialisé", async () => {
    expect((await run("int main() { int *p = NULL; return *p; }")).error).toBe("NULL_DEREFERENCE");
    expect((await run("int main() { int *p; { int x = 1; p = &x; } return *p; }")).error).toBe("DANGLING_POINTER");
    expect((await run("int main() { int *p; *p = 1; return 0; }")).error).toBe("UNINITIALIZED_READ");
  });
  it("refuse les types incompatibles et le calcul sur pointeurs", async () => {
    expect((await run("int main() { int a = 1; int *p = a; return 0; }")).diag).toContain("incompatibles");
    expect((await run("int main() { int a = 1; int *p = &a; p = p * 2; return 0; }")).diag).toContain("pas encore supporté");
    expect((await run("int main() { int a = 1; int *p = &a; p++; return 0; }")).error).toBe("OUT_OF_BOUNDS");
  });
});