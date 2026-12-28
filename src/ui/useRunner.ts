import { useCallback, useRef, useState } from "react";
import { EngineClient } from "../engine/client";
import type { Diagnostic } from "../engine/types";
import type { Trace } from "../trace/trace";

/** Un seul moteur (donc un seul Web Worker) pour toute l'application. */
const engine = new EngineClient();

export type RunnerState = {
  status: "idle" | "running" | "done";
  trace: Trace | null;
  diagnostics: Diagnostic[];
  /** Le code qui a produit la trace affichée (sert à détecter qu'elle est périmée). */
  ranSource: string | null;
};

const initial: RunnerState = { status: "idle", trace: null, diagnostics: [], ranSource: null };

export function useRunner(): RunnerState & { run: (source: string, stdin?: string) => Promise<void> } {
  const [state, setState] = useState<RunnerState>(initial);
  const lastRun = useRef(0);

  const run = useCallback(async (source: string, stdin = "") => {
    const id = ++lastRun.current;
    setState((s) => ({ ...s, status: "running" }));
    const result = await engine.run(source, stdin);
    if (id !== lastRun.current) return; // une exécution plus récente a pris la place
    setState(
      result.ok
        ? { status: "done", trace: result.trace, diagnostics: [], ranSource: source }
        : { status: "done", trace: null, diagnostics: result.diagnostics, ranSource: source },
    );
  }, []);

  return { ...state, run };
}