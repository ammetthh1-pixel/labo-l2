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

const N = "struct N { int v; struct N *s; };\nint main() { struct N *p = malloc(sizeof(struct N)); ";

describe("tas", () => {
  it("écrit les champs, puis libère", async () => {
    const r = await run(N + 'p->v = 3; (*p).v++; p->s = NULL; printf("%d %d", p->v, (int)0 == 0); free(p); return 0; }'.replace(", (int)0 == 0", ", sizeof(struct N)"));
    expect(r).toEqual({ diag: "", out: "4 16", error: undefined });
  });
  it.each([
    ["return 0; }", "LEAK"],
    ["free(p); free(p); return 0; }", "DOUBLE_FREE"],
    ["free(p); p->v = 1; return 0; }", "USE_AFTER_FREE"],
    ["int x = 1; int *q = &x; free(q); return 0; }", "INVALID_FREE"],
    ["p->s = NULL; p->s->v = 1; return 0; }", "NULL_DEREFERENCE"],
  ])("%s donne %s", async (end, code) => {
    expect((await run(N + end)).error).toBe(code);
  });
});