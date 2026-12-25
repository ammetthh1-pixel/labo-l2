import { describe, it, expect } from "vitest";
import { fileURLToPath } from "node:url";
import { renderToStaticMarkup } from "react-dom/server";
import { runC } from "../src/engine/run";
import type { Snapshot, Trace } from "../src/trace/trace";
import { changedVariables, describeEvent, errorTitle, formatValue } from "../src/ui/describe";
import { EXAMPLES } from "../src/ui/examples";
import { initialPlayer, playerReducer } from "../src/ui/player";
import { CallStackPanel, ConsolePanel, EventsPanel } from "../src/ui/Panels";

const config = {
  languageWasm: fileURLToPath(
    new URL("../node_modules/tree-sitter-wasms/out/tree-sitter-c.wasm", import.meta.url),
  ),
};

async function trace(source: string): Promise<Trace> {
  const result = await runC(source, config);
  if (!result.ok) throw new Error(JSON.stringify(result.diagnostics));
  return result.trace;
}

describe("formatValue et describeEvent", () => {
  it("formate chaque sorte de valeur", () => {
    expect(formatValue({ kind: "uninit" })).toBe("?");
    expect(formatValue({ kind: "int", value: -3 })).toBe("-3");
    expect(formatValue({ kind: "char", value: "A" })).toBe("'A' (65)");
    expect(formatValue({ kind: "char", value: "\n" })).toBe("'\\n' (10)");
    expect(formatValue({ kind: "pointer", address: null })).toBe("NULL");
    expect(formatValue({ kind: "pointer", address: 4096 })).toBe("→ 0x1000");
  });

  it("décrit les événements en français", () => {
    expect(describeEvent({ type: "CALL", functionName: "fact", frameId: 2 })).toContain("nouveau cadre (n°2)");
    expect(
      describeEvent({ type: "WRITE", target: { location: "stack", frameId: 1, name: "x" }, value: { kind: "int", value: 5 } }),
    ).toBe("x reçoit la valeur 5.");
    expect(
      describeEvent({ type: "WRITE", target: { location: "stack", frameId: 1, name: "x" }, value: { kind: "uninit" } }),
    ).toContain("déclarée");
    expect(describeEvent({ type: "STDOUT", text: "ok\n" })).toContain("ok↵");
    expect(describeEvent({ type: "RETURN", functionName: "f", frameId: 2 })).toContain("sans valeur");
    expect(errorTitle("STACK_OVERFLOW")).toContain("pile");
  });

  it("repère les variables modifiées à un pas donné", async () => {
    const t = await trace("int main() {\n int x = 1;\n x = 2;\n return 0;\n}");
    const changed = changedVariables(t.snapshots[1], t.snapshots[2]);
    expect([...changed]).toEqual(["1:x"]);
    expect(changedVariables(t.snapshots[2], t.snapshots[2]).size).toBe(0);
  });
});

describe("lecteur pas-à-pas", () => {
  it("navigue en restant dans les bornes", () => {
    let s = playerReducer(initialPlayer, { type: "reset", last: 3 });
    expect(s).toEqual({ step: 0, last: 3 });
    s = playerReducer(s, { type: "prev" });
    expect(s.step).toBe(0);
    s = playerReducer(s, { type: "next" });
    s = playerReducer(s, { type: "next" });
    expect(s.step).toBe(2);
    s = playerReducer(s, { type: "last" });
    expect(s.step).toBe(3);
    s = playerReducer(s, { type: "next" });
    expect(s.step).toBe(3);
    s = playerReducer(s, { type: "goto", step: 99 });
    expect(s.step).toBe(3);
    s = playerReducer(s, { type: "first" });
    expect(s.step).toBe(0);
  });

  it("sans trace, reste à 0", () => {
    const s = playerReducer(playerReducer(initialPlayer, { type: "reset", last: -1 }), { type: "next" });
    expect(s.step).toBe(0);
  });
});

describe("panneaux (rendu statique)", () => {
  it("affiche les cadres de la récursivité avec leur propre n", async () => {
    const fact = EXAMPLES.find((e) => e.id === "factorielle");
    if (fact === undefined) throw new Error("exemple manquant");
    const t = await trace(fact.code);
    const deepest = t.snapshots.reduce<Snapshot>((best, s) => (s.stack.length > best.stack.length ? s : best), t.snapshots[0]);
    const html = renderToStaticMarkup(<CallStackPanel snapshot={deepest} previous={undefined} />);
    expect(html).toContain("fact()");
    expect(html.match(/cadre n°/g)?.length).toBe(deepest.stack.length);
    expect(html).toContain("en cours");
    expect(html).toContain("en pause");
  });

  it("affiche la console et le commentaire de l'erreur", async () => {
    const t = await trace('int main() { printf("salut"); int a = 0; return 1 / a; }');
    const last = t.snapshots[t.snapshots.length - 1];
    expect(renderToStaticMarkup(<ConsolePanel snapshot={last} />)).toContain("salut");
    const events = renderToStaticMarkup(<EventsPanel snapshot={last} total={t.snapshots.length} />);
    expect(events).toContain("Division par zéro");
    expect(events).toContain("Le programme s&#x27;arrête ici.");
  });
});

describe("exemples fournis", () => {
  for (const example of EXAMPLES) {
    it(`« ${example.title} » s'exécute comme annoncé`, async () => {
      const t = await trace(example.code);
      const lastEvents = t.snapshots[t.snapshots.length - 1].events;
      const error = lastEvents.find((e) => e.type === "ERROR");
      if (example.expectedError === undefined) {
        expect(error).toBeUndefined();
      } else {
        expect(error).toMatchObject({ code: example.expectedError });
      }
    });
  }
});