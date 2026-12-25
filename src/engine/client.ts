import type { RunResult, WorkerRequest, WorkerResponse } from "./types";

type Pending = {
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

  run(source: string, timeoutMs = 5000): Promise<RunResult> {
    const worker = this.ensureWorker();
    const id = this.nextId++;

    return new Promise<RunResult>((resolve) => {
      const timer = setTimeout(() => {
        this.killWorker("Délai dépassé : le programme a été arrêté.");
      }, timeoutMs);
      this.pending.set(id, { resolve, timer });
      const request: WorkerRequest = { id, source };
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
      this.pending.delete(message.id);
      entry.resolve(
        "fatal" in message
          ? this.failure(`Erreur interne du moteur : ${message.fatal}`)
          : message.result,
      );
    });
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