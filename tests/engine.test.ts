import { describe, it, expect } from "vitest";
import { fileURLToPath } from "node:url";
import { runC } from "../src/engine/run";
import type { RunResult } from "../src/engine/types";
import type { Snapshot, Trace, TraceEvent } from "../src/trace/trace";

const config = {
  languageWasm: fileURLToPath(
    new URL("../node_modules/tree-sitter-wasms/out/tree-sitter-c.wasm", import.meta.url),
  ),
};

/** Exécute et exige une trace (échoue avec les diagnostics sinon). */
async function trace(source: string): Promise<Trace> {
  const result = await runC(source, config);
  if (!result.ok) throw new Error(`Diagnostics : ${JSON.stringify(result.diagnostics)}`);
  return result.trace;
}

const last = (t: Trace): Snapshot => t.snapshots[t.snapshots.length - 1];
const output = (t: Trace): string => last(t).stdout.join("");
const events = (t: Trace): TraceEvent[] => t.snapshots.flatMap((s) => s.events);
const failure = (r: RunResult) => {
  if (r.ok) throw new Error("une erreur était attendue");
  return r.diagnostics;
};

describe("trace d'or (programme minimal)", () => {
  it("produit exactement la trace attendue, ligne par ligne", async () => {
    const t = await trace(
      ["int main() {", "    int x = 5;", "    x = x + 1;", "    return 0;", "}"].join("\n"),
    );

    expect(t.snapshots.map((s) => s.line)).toEqual([1, 2, 3, 4]);
    expect(t.snapshots[0].events).toEqual([{ type: "CALL", functionName: "main", frameId: 1 }]);
    expect(t.snapshots[1].events).toEqual([
      { type: "WRITE", target: { location: "stack", frameId: 1, name: "x" }, value: { kind: "int", value: 5 } },
    ]);
    expect(t.snapshots[2].stack[0].variables).toEqual({ x: { kind: "int", value: 6 } });
    expect(t.snapshots[3].events).toEqual([
      { type: "RETURN", functionName: "main", frameId: 1, returnValue: { kind: "int", value: 0 } },
    ]);
    expect(t.snapshots[3].stack).toEqual([]);
  });
});

describe("exécution normale", () => {
  it("printf avec formats et séquences d'échappement", async () => {
    const t = await trace(
      '#include <stdio.h>\nint main() {\n printf("Bonjour %s, %d+%d=%03d%%\\n", "monde", 2, 3, 5);\n return 0;\n}',
    );
    expect(output(t)).toBe("Bonjour monde, 2+3=005%\n");
  });

  it("boucle for : somme de 1 à 5", async () => {
    const t = await trace(
      'int main() { int s = 0; for (int i = 1; i <= 5; i++) { s += i; } printf("%d", s); return 0; }',
    );
    expect(output(t)).toBe("15");
  });

  it("while, if / else if / else, break et continue", async () => {
    const t = await trace(`int main() {
  int i = 0;
  while (1) {
    i++;
    if (i % 2 == 0) continue;
    if (i > 7) break;
    else if (i == 5) printf("cinq ");
    else printf("%d ", i);
  }
  return 0;
}`);
    expect(output(t)).toBe("1 3 cinq 7 ");
  });

  it("do-while s'exécute au moins une fois", async () => {
    const t = await trace('int main() { int n = 10; do { printf("x"); n++; } while (n < 3); return 0; }');
    expect(output(t)).toBe("x");
  });

  it("char : affichage et arithmétique", async () => {
    const t = await trace('int main() { char c = \'A\'; c++; printf("%c%d", c, c); return 0; }');
    expect(output(t)).toBe("B66");
    expect(last(t).stack).toEqual([]);
    expect(t.snapshots[2].stack[0].variables.c).toEqual({ kind: "char", value: "B" });
  });

  it("int 32 bits : le dépassement boucle", async () => {
    const t = await trace('int main() { int x = 2147483647; x = x + 1; printf("%d", x); return 0; }');
    expect(output(t)).toBe("-2147483648");
  });

  it("division et modulo entiers à la C", async () => {
    const t = await trace('int main() { printf("%d %d %d", -7 / 2, -7 % 3, 7 / 2); return 0; }');
    expect(output(t)).toBe("-3 -1 3");
  });

  it("une variable interne masque la variable externe", async () => {
    const t = await trace(
      'int main() { int a = 1; { int a = 2; printf("%d", a); } printf("%d", a); return 0; }',
    );
    expect(output(t)).toBe("21");
  });

  it("main sans return : RETURN implicite à l'accolade fermante", async () => {
    const t = await trace("int main() {\n int a = 1;\n}");
    expect(last(t).line).toBe(3);
    expect(last(t).events[0]).toMatchObject({ type: "RETURN", returnValue: { kind: "int", value: 0 } });
  });

  it("déclaration sans valeur : la case est « uninit »", async () => {
    const t = await trace("int main() { int x; x = 3; return 0; }");
    expect(t.snapshots[1].stack[0].variables.x).toEqual({ kind: "uninit" });
    expect(t.snapshots[2].stack[0].variables.x).toEqual({ kind: "int", value: 3 });
  });
});

describe("erreurs d'exécution (dans la trace)", () => {
  it("division par zéro", async () => {
    const t = await trace("int main() {\n int a = 0;\n int b = 5 / a;\n return 0;\n}");
    expect(last(t).line).toBe(3);
    expect(last(t).events.at(-1)).toMatchObject({ type: "ERROR", code: "DIVISION_BY_ZERO" });
  });

  it("lecture d'une variable non initialisée", async () => {
    const t = await trace("int main() {\n int a;\n int b = a + 1;\n return 0;\n}");
    expect(last(t).events.at(-1)).toMatchObject({ type: "ERROR", code: "UNINITIALIZED_READ" });
  });

  it("boucle infinie : STEP_LIMIT, sans bloquer", async () => {
    const t = await trace("int main() { while (1) { } return 0; }");
    expect(last(t).events.at(-1)).toMatchObject({ type: "ERROR", code: "STEP_LIMIT" });
    expect(t.snapshots.length).toBeLessThanOrEqual(5001);
  });

  it("boucle vide sans condition visible : arrêtée par le compteur d'opérations", async () => {
    const t = await trace("int main() { for (;;) ; return 0; }");
    expect(last(t).events.at(-1)).toMatchObject({ type: "ERROR", code: "STEP_LIMIT" });
  });
});

describe("diagnostics (avant exécution)", () => {
  it("erreur de syntaxe avec numéro de ligne", async () => {
    const d = failure(await runC("int main() {\n int x = ;\n return 0;\n}", config));
    expect(d[0].line).toBe(2);
  });

  it("variable non déclarée", async () => {
    const d = failure(await runC("int main() {\n y = 3;\n return 0;\n}", config));
    expect(d[0]).toMatchObject({ line: 2 });
    expect(d[0].message).toContain("« y »");
  });

  it("redéclaration dans le même bloc", async () => {
    const d = failure(await runC("int main() { int a = 1; int a = 2; return 0; }", config));
    expect(d[0].message).toContain("déjà déclarée");
  });

  it("fonctionnalités des étapes suivantes : message clair", async () => {
    const pointer = failure(await runC("int main() { int *p = 0; return 0; }", config));
    expect(pointer[0].message).toContain("pas encore supporté");
    const global = failure(await runC("int g = 1;\nint main() { return 0; }", config));
    expect(global[0].message).toContain("variables globales");
  });

  it("absence de main", async () => {
    const d = failure(await runC("int x;", config));
    expect(d.length).toBe(1);
  });
});

describe("contrat de trace", () => {
  it("numérotation continue et JSON pur", async () => {
    const t = await trace(
      'int main() { int s = 0; for (int i = 0; i < 3; i++) { s += i; } printf("%d", s); return 0; }',
    );
    t.snapshots.forEach((s, i) => expect(s.step).toBe(i));
    expect(JSON.parse(JSON.stringify(t))).toEqual(t);
    expect(events(t)[0]).toMatchObject({ type: "CALL" });
  });

  it("deux snapshots ne partagent aucun objet (retour en arrière sûr)", async () => {
    const t = await trace("int main() { int x = 1; x = 2; return 0; }");
    expect(t.snapshots[1].stack[0].variables.x).toEqual({ kind: "int", value: 1 });
    expect(t.snapshots[2].stack[0].variables.x).toEqual({ kind: "int", value: 2 });
  });
});

describe("fonctions et pile d'appels", () => {
  it("trace d'or : un appel de fonction, ligne par ligne", async () => {
    const t = await trace(
      [
        "int double_it(int n) {",
        "    return n * 2;",
        "}",
        "int main() {",
        "    int r = double_it(4);",
        "    return r;",
        "}",
      ].join("\n"),
    );

    expect(t.snapshots.map((s) => s.line)).toEqual([4, 1, 2, 5, 6]);

    // Entrée dans la fonction : deux cadres sur la pile, paramètre déjà initialisé.
    const enter = t.snapshots[1];
    expect(enter.events).toEqual([
      { type: "CALL", functionName: "double_it", frameId: 2 },
      { type: "WRITE", target: { location: "stack", frameId: 2, name: "n" }, value: { kind: "int", value: 4 } },
    ]);
    expect(enter.stack.map((f) => f.name)).toEqual(["main", "double_it"]);
    expect(enter.stack[0]).toMatchObject({ line: 5, variables: { r: { kind: "uninit" } } });

    // Retour : le cadre de double_it disparaît, la valeur n'est pas encore rangée dans r.
    const back = t.snapshots[2];
    expect(back.events).toEqual([
      { type: "RETURN", functionName: "double_it", frameId: 2, returnValue: { kind: "int", value: 8 } },
    ]);
    expect(back.stack.map((f) => f.name)).toEqual(["main"]);
    expect(back.stack[0].variables.r).toEqual({ kind: "uninit" });

    // L'appelant termine sa ligne : r reçoit 8.
    expect(t.snapshots[3].stack[0].variables.r).toEqual({ kind: "int", value: 8 });
    expect(last(t).events[0]).toMatchObject({ type: "RETURN", returnValue: { kind: "int", value: 8 } });
  });

  it("récursivité : factorielle de 4, cadres indépendants", async () => {
    const t = await trace(`int fact(int n) {
  if (n <= 1) return 1;
  return n * fact(n - 1);
}
int main() {
  printf("%d", fact(4));
  return 0;
}`);
    expect(output(t)).toBe("24");

    const depth = Math.max(...t.snapshots.map((s) => s.stack.length));
    expect(depth).toBe(5); // main + fact(4), fact(3), fact(2), fact(1)

    const calls = events(t).filter((e) => e.type === "CALL");
    const ids = calls.map((e) => (e.type === "CALL" ? e.frameId : -1));
    expect(new Set(ids).size).toBe(ids.length); // un identifiant unique par appel

    // Au plus profond, chaque cadre fact possède SA propre variable n.
    const deepest = t.snapshots.find((s) => s.stack.length === depth);
    expect(deepest?.stack.slice(1).map((f) => f.variables.n)).toEqual([
      { kind: "int", value: 4 },
      { kind: "int", value: 3 },
      { kind: "int", value: 2 },
      { kind: "int", value: 1 },
    ]);
  });

  it("Fibonacci récursif", async () => {
    const t = await trace(`int fib(int n) {
  if (n < 2) return n;
  return fib(n - 1) + fib(n - 2);
}
int main() { printf("%d", fib(10)); return 0; }`);
    expect(output(t)).toBe("55");
  });

  it("passage par valeur : modifier le paramètre ne change pas l'appelant", async () => {
    const t = await trace(`void tente(int x) { x = 99; }
int main() {
  int a = 1;
  tente(a);
  printf("%d", a);
  return 0;
}`);
    expect(output(t)).toBe("1");
  });

  it("fonction void appelée comme instruction, avec printf à l'intérieur", async () => {
    const t = await trace(`void salue(int fois) {
  for (int i = 0; i < fois; i++) printf("hop ");
}
int main() { salue(3); return 0; }`);
    expect(output(t)).toBe("hop hop hop ");
    const ret = events(t).find((e) => e.type === "RETURN" && e.functionName === "salue");
    expect(ret).toEqual({ type: "RETURN", functionName: "salue", frameId: 2 });
  });

  it("prototype : récursion mutuelle", async () => {
    const t = await trace(`int est_impair(int n);
int est_pair(int n) { if (n == 0) return 1; return est_impair(n - 1); }
int est_impair(int n) { if (n == 0) return 0; return est_pair(n - 1); }
int main() { printf("%d%d", est_pair(6), est_impair(6)); return 0; }`);
    expect(output(t)).toBe("10");
  });

  it("char en paramètre et en retour", async () => {
    const t = await trace(`char suivant(char c) { return c + 1; }
int main() { printf("%c", suivant('A')); return 0; }`);
    expect(output(t)).toBe("B");
  });

  it("l'appel affiche d'abord les effets déjà produits par la ligne appelante", async () => {
    const t = await trace(`int un() { return 1; }
int main() {
  int a = 0;
  a = a++ + un();
  return 0;
}`);
    // a++ a déjà écrit : un snapshot de la ligne 4 précède l'entrée dans un().
    expect(t.snapshots.map((s) => s.line)).toEqual([2, 3, 4, 1, 1, 4, 5]);
    expect(t.snapshots[2].events).toEqual([
      { type: "WRITE", target: { location: "stack", frameId: 1, name: "a" }, value: { kind: "int", value: 1 } },
    ]);
    expect(t.snapshots[2].stack.map((f) => f.name)).toEqual(["main"]);
    expect(t.snapshots[3].stack.map((f) => f.name)).toEqual(["main", "un"]);
  });

  it("récursion infinie : STACK_OVERFLOW", async () => {
    const t = await trace("int boucle(int n) { return boucle(n + 1); }\nint main() { return boucle(0); }");
    expect(last(t).events.at(-1)).toMatchObject({ type: "ERROR", code: "STACK_OVERFLOW" });
    expect(last(t).stack.length).toBe(200);
  });

  it("fonction int sans return dont la valeur est utilisée : UNINITIALIZED_READ", async () => {
    const t = await trace("int oups() { }\nint main() { int a = oups(); return 0; }");
    expect(last(t).events.at(-1)).toMatchObject({ type: "ERROR", code: "UNINITIALIZED_READ" });
  });

  it("diagnostics sur les fonctions", async () => {
    const msg = async (src: string) => failure(await runC(src, config))[0].message;
    expect(await msg("int f(int a) { return a; }\nint main() { return f(1, 2); }")).toContain("attend 1");
    expect(await msg("void v() { }\nint main() { int a = v(); return 0; }")).toContain("void");
    expect(await msg("int main() { return g(); }")).toContain("n'est pas déclarée");
    expect(await msg("int main() { return g(); }\nint g() { return 1; }")).toContain("avant d'être déclarée");
    expect(await msg("int f(int a) { int a = 2; return a; }\nint main() { return f(1); }")).toContain("déjà déclarée");
    expect(await msg("int f() { return 1; }\nint f() { return 2; }\nint main() { return 0; }")).toContain("deux fois");
    expect(await msg("int f(int a);\nint main() { return f(1); }")).toContain("jamais définie");
    expect(await msg("void f() { return 1; }\nint main() { f(); return 0; }")).toContain("void");
  });
});