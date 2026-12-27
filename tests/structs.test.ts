import { describe, it, expect } from "vitest";
import { fileURLToPath } from "node:url";
import { runC } from "../src/engine/run";
import { layoutMemory } from "../src/ui/memoryLayout";

const config = {
  languageWasm: fileURLToPath(new URL("../node_modules/tree-sitter-wasms/out/tree-sitter-c.wasm", import.meta.url)),
};
const run = async (src: string) => {
  const r = await runC(src, config);
  if (!r.ok) return { diag: r.diagnostics[0].message, out: "", error: undefined, snapshots: [] };
  const last = r.trace.snapshots[r.trace.snapshots.length - 1];
  const error = last.events.find((e) => e.type === "ERROR");
  return { diag: "", out: last.stdout.join(""), error: error?.type === "ERROR" ? error.code : undefined, snapshots: r.trace.snapshots };
};

describe("typedef et struct sur la pile", () => {
  it("toutes les formes de typedef, avec sizeof et cast", async () => {
    const r = await run(`typedef int Element;
typedef struct Node Node;
struct Node { Element val; Node *next; };
typedef Node *Liste;
typedef struct Pile { Liste sommet; int taille; } Pile;
Node *creer(Element v);
Node *creer(Element v) { Node *n = (Node*)malloc(sizeof(Node)); n->val = v; n->next = NULL; return n; }
int main() { Pile p = {NULL}; p.sommet = creer(7); p.taille++;
printf("%d %d %d", p.sommet->val, p.taille, sizeof(Pile)); free(p.sommet); return 0; }`);
    expect([r.diag, r.out, r.error]).toEqual(["", "7 1 16", undefined]);
  });

  it("&s, (*p).champ, &s.champ et &p->champ", async () => {
    const r = await run(`struct P { int x; int y; };
int main() { struct P s; s.x = 1; s.y = 2; struct P *p = &s; (*p).x = 5; int *q = &s.y; *q = 9;
struct P *h = malloc(sizeof *h); h->y = 3; int *k = &h->y; *k += 1;
printf("%d %d %d", s.x, s.y, h->y); free(h); return 0; }`);
    expect([r.diag, r.out, r.error]).toEqual(["", "5 9 4", undefined]);
  });

  it("un pointeur vers un champ garde le bloc atteignable", async () => {
    const r = await run(`struct P { int x; int y; };
int main() { struct P *h = malloc(sizeof(struct P)); int *k = &h->y; h = NULL; *k = 1; return 0; }`);
    const layout = layoutMemory(r.snapshots[r.snapshots.length - 2]);
    expect(layout.boxes.map((b) => b.state)).not.toContain("lost");
    expect(layout.edges[0].bad).toBe(false);
  });

  it("erreurs : champ libéré, struct disparue, champ non initialisé", async () => {
    const T = "typedef struct { int x; int y; } P;\n";
    expect((await run(T + "int main() { P *h = malloc(sizeof(P)); int *k = &h->y; free(h); *k = 1; return 0; }")).error).toBe("USE_AFTER_FREE");
    expect((await run(T + "int main() { P *p; { P s; p = &s; } p->x = 1; return 0; }")).error).toBe("DANGLING_POINTER");
    expect((await run(T + "int main() { P s; return s.x; }")).error).toBe("UNINITIALIZED_READ");
  });

  it("refuse la copie d'une struct entière", async () => {
    const r = await run("typedef struct { int x; } P;\nint main() { P a = {1}; P b; b = a; return 0; }");
    expect(r.diag).toContain("pas encore supporté");
  });
});