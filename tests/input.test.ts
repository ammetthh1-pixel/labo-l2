import { describe, it, expect } from "vitest";
import { fileURLToPath } from "node:url";
import { runC } from "../src/engine/run";
import { EXAMPLES } from "../src/ui/examples";

const config = {
  languageWasm: fileURLToPath(new URL("../node_modules/tree-sitter-wasms/out/tree-sitter-c.wasm", import.meta.url)),
};
const run = async (src: string, stdin = "") => {
  const r = await runC(src, config, { stdin });
  if (!r.ok) return { diag: r.diagnostics[0].message, out: "", error: undefined, waits: false, last: undefined };
  const last = r.trace.snapshots.at(-1)!;
  const error = last.events.find((e) => e.type === "ERROR");
  return {
    diag: "",
    out: last.stdout.join(""),
    error: error?.type === "ERROR" ? error.code : undefined,
    waits: last.events.some((e) => e.type === "INPUT_WAIT"),
    last,
  };
};
const main = (body: string) => `#include <string.h>\nint main() { ${body} return 0; }`;
const code = (id: string) => EXAMPLES.find((e) => e.id === id)!.code;

describe("scanf", () => {
  it("attend, puis reprend avec la saisie, comme un terminal", async () => {
    expect((await run(code("saisie"))).waits).toBe(true);
    const mid = await run(code("saisie"), "Awa\n2\n12\n");
    expect([mid.waits, mid.out.endsWith("Note 2 : ")]).toEqual([true, true]);
    const end = await run(code("saisie"), "Awa\n2\n12\n15.5\n");
    expect(end.waits).toBe(false);
    expect(end.out).toBe("Ton nom : Awa\nCombien de notes ? 2\nNote 1 : 12\nNote 2 : 15.5\nAwa, ta moyenne est 13.75\n");
  });

  it("menu : switch dans un do-while", async () => {
    const r = await run(code("menu"), "1\n9\n0\n");
    expect(r.out).toContain("49");
    expect(r.out).toContain("Choix inconnu");
    expect(r.out).toContain("Au revoir");
  });

  it("plusieurs valeurs, tableaux, champs, double, ligne entière", async () => {
    const r = await run(
      `struct E { char nom[20]; int age; };
int main() { int t[2]; double d; char c; struct E e; scanf("%d %d", &t[0], &t[1]); scanf("%lf", &d); scanf(" %c", &c);
scanf(" %[^\\n]", e.nom); scanf("%d", &e.age); printf("[%d %.1f %c %s %d]", t[0] + t[1], d, c, e.nom, e.age); return 0; }`,
      "3 4\n2.5\nz\nAwa Diop\n20\n",
    );
    expect([r.diag, r.out.match(/\[.*\]/)?.[0]]).toEqual(["", "[7 2.5 z Awa Diop 20]"]);
  });

  it("le piège du %c après %d, une saisie invalide, getchar et fgets", async () => {
    const trap = await run(main('int n; char c; scanf("%d", &n); scanf("%c", &c); printf("<%d>", c);'), "5\n");
    expect(trap.out).toContain("<10>");
    expect((await run(main('int n = 7; int ok = scanf("%d", &n); printf("%d %d", ok, n);'), "abc\n")).out).toContain("0 7");
    const r = await run(main('char s[10]; int c = getchar(); fflush(stdin); fgets(s, 10, stdin); printf("%c|%s|", c, s);'), "xyz\nbonjour\n");
    expect(r.out).toContain("x|bonjour\n|");
  });

  it("explique l'oubli du & et le mauvais format", async () => {
    expect((await run(main('int n; scanf("%d", n);'))).diag).toContain("&n");
    expect((await run(main('double d; scanf("%f", &d);'))).diag).toContain("double*");
    expect((await run(main('char s[3]; scanf("%s", s);'), "abcdef\n")).error).toBe("OUT_OF_BOUNDS");
  });
});

describe("float, switch et chaînes", () => {
  it("division réelle, conversions, math", async () => {
    const r = await run(main('int a = 7, b = 2; float x = a / b; double y = (double)a / b; int z = 3.9; printf("%.1f %.2f %d %.1f %d %d", x, y, z, sqrt(16.0) + pow(2, 3), (int)-2.7, sizeof(double));'));
    expect([r.diag, r.out]).toEqual(["", "3.0 3.50 3 12.0 -2 8"]);
    expect((await run(main('float f = 1; printf("%d", f);'))).diag).toContain("%f");
  });

  it("switch : chute d'un cas à l'autre, char, return", async () => {
    const r = await run(`int f(char c) { switch (c) { case 'a': case 'b': return 1; case 'c': printf("c"); default: printf("d"); } return 0; }
int main() { printf("%d%d", f('a'), f('b')); f('c'); f('z'); return 0; }`);
    expect(r.out).toBe("11cdd");
  });

  it("fonctions de chaînes, struct et tableau de noms", async () => {
    const r = await run(`#include <string.h>
typedef struct { char nom[10]; int age; } P;
void maj(char *s) { for (int i = 0; s[i] != '\\0'; i++) if (s[i] >= 'a') s[i] -= 32; }
int main() { char s[20] = "Bon"; strcat(s, "jour"); P p = {"Awa", 20}; char noms[2][5] = {"ab", "cd"}; char *q = "fin";
maj(p.nom); printf("%s %d %s %d %s %s", s, strlen(s), p.nom, strcmp(noms[0], noms[1]), noms[1], q); return 0; }`);
    expect([r.diag, r.out]).toEqual(["", "Bonjour 7 AWA -1 cd fin"]);
  });

  it("erreurs de chaînes", async () => {
    expect((await run(main('char *p = "abc"; p[0] = 1;'))).error).toBe("READ_ONLY_WRITE");
    expect((await run(main('char s[3]; strcpy(s, "trop long");'))).error).toBe("OUT_OF_BOUNDS");
    expect((await run(main('char s[3] = "abc"; int n = strlen(s);'))).error).toBe("OUT_OF_BOUNDS");
  });

  it("une erreur dans une boucle garde la variable de boucle à l'écran", async () => {
    const r = await run(main("int t[2]; for (int i = 0; i < 5; i++) t[i] = i;"));
    expect(r.last!.stack[0].variables.i).toEqual({ kind: "int", value: 2 });
  });
});