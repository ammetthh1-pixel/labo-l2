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

describe("tableaux", () => {
  it("initialisation, sizeof, passage à une fonction, &t[i]", async () => {
    const r = await run(`int somme(int[], int);
int somme(int t[], int n) { int s = 0; for (int i = 0; i < n; i++) s += t[i]; return s; }
int main() { int a[] = {1, 2, 3}; int b[4] = {5}; int *p = &a[1]; p[1] = 10; *a = 7;
printf("%d %d %d %d", somme(a, 3), somme(b, 4), sizeof(a) / sizeof(a[0]), p[-1]); return 0; }`);
    expect(r).toEqual({ diag: "", out: "19 5 3 7", error: undefined });
  });

  it("pile sur tableau dans une struct, avec #define", async () => {
    const r = await run(`#define MAX 3 // capacité
typedef struct { int data[MAX]; int sommet; } Pile;
void init(Pile *p) { p->sommet = -1; }
void empiler(Pile *p, int v) { p->data[++p->sommet] = v; }
int depiler(Pile *p) { return p->data[p->sommet--]; }
int main() { Pile p; init(&p); empiler(&p, 4); empiler(&p, 8); int x = depiler(&p);
Pile *h = malloc(sizeof(Pile)); init(h); empiler(h, 1);
printf("%d %d %d %d %d", x, p.data[0], h->data[0], sizeof(Pile), MAX); free(h); return 0; }`);
    expect(r).toEqual({ diag: "", out: "8 4 1 16 3", error: undefined });
  });

  it("tableau dynamique et tableau de pointeurs", async () => {
    const r = await run(`struct N { int v; };
int main() { int n = 3; char *c = malloc(n * sizeof(char)); c[2] = 'z';
struct N **t = malloc(2 * sizeof(struct N *)); t[0] = malloc(sizeof(struct N)); t[0]->v = 6;
printf("%c %d", c[2], t[0]->v); free(t[0]); free(t); free(c); return 0; }`);
    expect(r).toEqual({ diag: "", out: "z 6", error: undefined });
  });

  it.each([
    ["int t[3]; t[3] = 1;", "OUT_OF_BOUNDS"],
    ["int t[3]; t[-1] = 1;", "OUT_OF_BOUNDS"],
    ["int x = 1; int *p = &x; p[1] = 2;", "OUT_OF_BOUNDS"],
    ["int *p = malloc(2 * sizeof(int)); p[2] = 1;", "OUT_OF_BOUNDS"],
    ["int *p = malloc(2 * sizeof(int)); free(p); p[1] = 1;", "USE_AFTER_FREE"],
    ["int *p = NULL; p[0] = 1;", "NULL_DEREFERENCE"],
    ["int *p; { int t[2]; p = t; } p[0] = 1;", "DANGLING_POINTER"],
    ["int t[2]; int x = t[0];", "UNINITIALIZED_READ"],
  ])("%s donne %s", async (body, code) => {
    expect((await run(`int main() { ${body} return 0; }`)).error).toBe(code);
  });

  it("refuse d'affecter un tableau entier", async () => {
    expect((await run("int main() { int a[2]; int b[2]; a = b; return 0; }")).diag).toContain("pas encore supporté");
  });
});