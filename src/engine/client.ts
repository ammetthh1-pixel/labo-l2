import type { RunResult, WorkerRequest, WorkerResponse } from "./types";

/** Temps laissé au téléchargement du moteur (connexion lente). */
const LOAD_TIMEOUT_MS = 90_000;

type Pending = {
  timeoutMs: number;
  resolve: (result: RunResult) => void;
  timer: ReturnType<typeof setTimeout>;
};

/**
 * Façade côté interface : envoie le code au Web Worker et attend la trace.
 * Si le worker ne répond pas dans le délai, on le tue et on en recrée un au prochain appel.
 */
export class EngineClient {
  private worker: Worker | null = null;
  private nextId = 1;
  private readonly pending = new Map<number, Pending>();

  run(source: string, stdin = "", timeoutMs = 5000): Promise<RunResult> {
    const worker = this.ensureWorker();
    const id = this.nextId++;

    return new Promise<RunResult>((resolve) => {
      const timer = setTimeout(() => {
        this.killWorker("Le moteur n'a pas pu se charger : vérifie ta connexion puis relance.");
      }, LOAD_TIMEOUT_MS);
      this.pending.set(id, { resolve, timer, timeoutMs });
      const request: WorkerRequest = { id, source, stdin };
      worker.postMessage(request);
    });
  }

  dispose(): void {
    this.killWorker("Moteur arrêté.");
  }

  private ensureWorker(): Worker {
    if (this.worker !== null) return this.worker;
    const worker = new Worker(new URL("./worker.ts", import.meta.url), { type: "module" });
    worker.addEventListener("message", (event: MessageEvent<WorkerResponse>) => {
      const message = event.data;
      const entry = this.pending.get(message.id);
      if (entry === undefined) return;
      clearTimeout(entry.timer);
      if ("started" in message) {
        // Le délai d'exécution ne commence qu'une fois le moteur prêt.
        entry.timer = setTimeout(() => this.killWorker("Délai dépassé : le programme a été arrêté."), entry.timeoutMs);
        return;
      }
      this.pending.delete(message.id);
      entry.resolve(
        "fatal" in message
          ? this.failure(`Erreur interne du moteur : ${message.fatal}`)
          : message.result,
      );
    });
    // Le script du worker lui-même peut échouer à se télécharger.
    worker.addEventListener("error", () => this.killWorker("Le moteur n'a pas pu se charger : vérifie ta connexion puis relance."));
    this.worker = worker;
    return worker;
  }

  /** Arrête le worker et répond à toutes les exécutions en attente par un diagnostic. */
  private killWorker(reason: string): void {
    this.worker?.terminate();
    this.worker = null;
    for (const [id, entry] of this.pending) {
      clearTimeout(entry.timer);
      entry.resolve(this.failure(reason));
      this.pending.delete(id);
    }
  }

  private failure(message: string): RunResult {
    return { ok: false, diagnostics: [{ line: 1, column: 1, message }] };
  }
}