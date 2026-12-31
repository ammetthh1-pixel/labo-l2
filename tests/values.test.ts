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
  const last = r.trace.snapshots.at(-1)!;
  const error = last.events.find((e) => e.type === "ERROR");
  return { diag: "", out: last.stdout.join(""), error: error?.type === "ERROR" ? error.code : undefined, snapshots: r.trace.snapshots };
};
const main = (body: string) => `int main() { ${body} return 0; }`;

describe("struct par valeur", () => {
  it("paramètre, retour, affectation, tableau contenu dans la struct", async () => {
    const r = await run(`typedef struct { int data[3]; int n; } Pile;
Pile vide(void) { Pile p; p.n = 0; return p; }
Pile ajoute(Pile p, int v) { p.data[p.n++] = v; return p; }
int main() { Pile a = vide(); Pile b = ajoute(a, 7); Pile c; c = b; c.data[0] = 1; Pile *q = &c; Pile d = *q;
printf("%d %d %d %d %d", a.n, b.n, b.data[0], c.data[0], d.data[0]); return 0; }`);
    expect([r.diag, r.out, r.error]).toEqual(["", "0 1 7 1 1", undefined]);
  });

  it("un pointeur dans une struct renvoyée n'est jamais « perdu »", async () => {
    const r = await run(`typedef struct { int *d; } V;
V creer() { V v; v.d = malloc(2 * sizeof(int)); v.d[0] = 1; return v; }
int main() { V v = creer(); free(v.d); return 0; }`);
    expect(r.error).toBeUndefined();
    expect(r.snapshots.flatMap((s) => layoutMemory(s).boxes).filter((b) => b.state === "lost")).toEqual([]);
  });

  it("refuse de mélanger deux types", async () => {
    const r = await run("typedef struct { int x; } A; typedef struct { int x; } B;\n" + main("A a = {1}; B b; b = a;"));
    expect(r.diag).toContain("incompatibles");
  });
});

describe("tableaux de struct", () => {
  it("pile, tas, fonctions, sizeof", async () => {
    const r = await run(`#include <string.h>
typedef struct { char nom[8]; int age; } E;
void vieillir(E *t, int n) { for (int i = 0; i < n; i++) (t + i)->age++; }
int main() { E t[2] = {{"Awa", 19}, {"Ali", 21}}; vieillir(t, 2); E *h = malloc(2 * sizeof(E)); h[1] = t[0]; strcpy(h->nom, "Sy"); E *p = &t[1];
printf("%s %d %s %d %s %d", h[1].nom, h[1].age, p->nom, p->age, h[0].nom, sizeof(t) / sizeof(t[0])); free(h); return 0; }`);
    expect([r.diag, r.out, r.error]).toEqual(["", "Awa 20 Ali 22 Sy 2", undefined]);
  });
});

describe("calcul sur les pointeurs", () => {
  it("parcours, différence, *(t+i), chaînes, struct", async () => {
    const r = await run(`typedef struct { int v; } S;
int longueur(char *s) { char *p = s; while (*p) p++; return p - s; }
int main() { int t[4] = {1, 2, 3, 4}; int s = 0; for (int *p = t; p < t + 4; ++p) s += *p;
int *q = t + 3; q -= 2; *(q + 1) = 30; char mot[] = "lab"; S a[2] = {{5}, {6}}; S *x = a; x++;
printf("%d %d %d %d %d %d", s, *q, t[2], longueur(mot), x->v, x - a); return 0; }`);
    expect([r.diag, r.out, r.error]).toEqual(["", "10 2 30 3 6 1", undefined]);
  });

  it.each([
    ["int t[3]; int *p = t + 4;", "OUT_OF_BOUNDS"],
    ["int t[3]; int *p = t - 1;", "OUT_OF_BOUNDS"],
    ["int t[3]; int x = 1; *(t + 3) = x;", "OUT_OF_BOUNDS"],
    ["int t[3]; int x = 1; int *p = t + 3; *p = x;", "OUT_OF_BOUNDS"],
    ["int *h = malloc(4 * sizeof(int)); int *p = h + 4; *p = 1;", "OUT_OF_BOUNDS"],
    ["int *p = NULL; p++;", "NULL_DEREFERENCE"],
  ])("%s donne %s", async (body, code) => {
    expect((await run(main(body))).error).toBe(code);
  });
});