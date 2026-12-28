/// <reference lib="webworker" />
import { getParser } from "./parser";
import { runC } from "./run";
import type { WorkerRequest, WorkerResponse } from "./types";

const base = import.meta.env.BASE_URL;
const config = {
  languageWasm: `${base}wasm/tree-sitter-c.wasm`,
  locateFile: (name: string) => `${base}wasm/${name}`,
};

self.addEventListener("message", async (event: MessageEvent<WorkerRequest>) => {
  const { id, source, stdin } = event.data;
  let response: WorkerResponse;
  try {
    // Le premier chargement du parseur peut être long sur une connexion lente : il est signalé à part.
    await getParser(config);
    self.postMessage({ id, started: true } satisfies WorkerResponse);
    response = { id, result: await runC(source, config, { stdin }) };
  } catch (e) {
    response = { id, fatal: e instanceof Error ? e.message : String(e) };
  }
  self.postMessage(response);
});