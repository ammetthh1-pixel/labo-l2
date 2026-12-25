/// <reference lib="webworker" />
import { runC } from "./run";
import type { WorkerRequest, WorkerResponse } from "./types";

const base = import.meta.env.BASE_URL;
const config = {
  languageWasm: `${base}wasm/tree-sitter-c.wasm`,
  locateFile: (name: string) => `${base}wasm/${name}`,
};

self.addEventListener("message", async (event: MessageEvent<WorkerRequest>) => {
  const { id, source } = event.data;
  let response: WorkerResponse;
  try {
    response = { id, result: await runC(source, config) };
  } catch (e) {
    response = { id, fatal: e instanceof Error ? e.message : String(e) };
  }
  self.postMessage(response);
});