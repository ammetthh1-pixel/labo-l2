import { describe, it, expect } from "vitest";
import { fileURLToPath } from "node:url";
import { renderToStaticMarkup } from "react-dom/server";
import { runC } from "../src/engine/run";
import { EXAMPLES } from "../src/ui/examples";
import { findGraph } from "../src/ui/graph";
import { GraphPanel } from "../src/ui/GraphPanel";
import { layoutMemory } from "../src/ui/memoryLayout";

const config = {
  languageWasm: fileURLToPath(new URL("../node_modules/tree-sitter-wasms/out/tree-sitter-c.wasm", import.meta.url)),
};
const exec = async (src: string) => {
  const r = await runC(src, config);
  if (!r.ok) return { diag: r.diagnostics[0].message, out: "", error: undefined, snapshots: [] };
  const last = r.trace.snapshots.at(-1)!;
  const error = last.events.find((e) => e.type === "ERROR");
  return { diag: "", out: last.stdout.join(""), error: error?.type === "ERROR" ? error.code : undefined, snapshots: r.trace.snapshots };
};
const example = (id: string) => exec(EXAMPLES.find((e) => e.id === id)!.code);

describe("tableaux à deux dimensions", () => {
  it("accolades, paramètres, struct et sizeof", async () => {
    const r = await exec(`#define N 3
typedef struct { int n; int adj[N][N]; } Graphe;
int trace(int m[][N]) { int s = 0; for (int i = 0; i < N; i++) s += m[i][i]; return s; }
void relier(Graphe *g, int a, int b) { g->adj[a][b] = 1; }
int main() { int m[2][3] = { {1, 2, 3}, {4} }; int c[N][N] = {{1}, {0, 2}, {0, 0, 3}}; Graphe g; g.n = 3; relier(&g, 1, 2);
printf("%d %d %d %d %d %d", m[1][0] + m[1][2] + m[0][2], trace(c), g.adj[1][2], sizeof(m), sizeof(m[0]), sizeof(Graphe)); return 0; }`);
    expect([r.diag, r.out, r.error]).toEqual(["", "7 6 1 24 12 40", undefined]);
  });

  it.each(["int m[2][3]; m[0][3] = 1;", "int m[2][3]; m[2][0] = 1;", "int m[2][3]; m[-1][0] = 1;"])("%s déborde", async (body) => {
    expect((await exec(`int main() { ${body} return 0; }`)).error).toBe("OUT_OF_BOUNDS");
  });

  it("une matrice est dessinée en grille", async () => {
    const { snapshots } = await example("graphe-matrice");
    const slots = layoutMemory(snapshots.at(-2)!).boxes.find((b) => b.title === "main()")!.slots;
    expect(slots).toHaveLength(25);
    expect(new Set(slots.map((s) => s.y)).size).toBe(5);
    expect(new Set(slots.map((s) => s.x)).size).toBe(5);
  });
});

describe("dessin des graphes", () => {
  it("matrice : graphe non orienté", async () => {
    const r = await example("graphe-matrice");
    expect(r.out).toContain("sommet 0 : 2");
    const g = findGraph(r.snapshots.at(-2)!)!;
    expect([g.size, g.directed, g.edges.length]).toEqual([5, false, 5]);
    expect(renderToStaticMarkup(<GraphPanel snapshot={r.snapshots.at(-2)!} />)).toContain("non orienté");
  });

  it("listes : graphe orienté, qui suit les ajouts et les libérations", async () => {
    const r = await example("graphe-listes");
    expect(r.error).toBeUndefined();
    const counts = r.snapshots.map((s) => findGraph(s)?.edges.length ?? 0);
    expect(Math.max(...counts)).toBe(5);
    expect(counts.at(-2)).toBe(0);
    expect(findGraph(r.snapshots[counts.indexOf(5)])!.directed).toBe(true);
  });

  it("une matrice ordinaire n'est pas prise pour un graphe", async () => {
    const r = await exec("int main() { int notes[2][2] = {{1, 2}, {3, 4}}; return 0; }");
    expect(findGraph(r.snapshots.at(-2)!)).toBeNull();
  });
});