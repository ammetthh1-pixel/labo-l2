import type { Trace } from "../trace/trace";

/** Problème détecté AVANT l'exécution (syntaxe, construction non supportée, erreur de compilation). */
export type Diagnostic = {
  /** Numéros 1-based, comme dans l'éditeur. */
  line: number;
  column: number;
  message: string;
};

/** Résultat d'une tentative d'exécution : soit une trace, soit des diagnostics. */
export type RunResult =
  | { ok: true; trace: Trace }
  | { ok: false; diagnostics: Diagnostic[] };

/** Limites de sécurité de l'interpréteur. */
export type RunOptions = {
  /** Nombre maximal de snapshots (pas visibles) avant erreur STEP_LIMIT. */
  maxSnapshots?: number;
  /** Nombre maximal d'opérations internes (filet de sécurité contre les boucles vides). */
  maxTicks?: number;
  /** Nombre maximal d'appels de fonctions imbriqués avant erreur STACK_OVERFLOW. */
  maxDepth?: number;
  /** Ce qui a été tapé au clavier (une ligne par saisie). */
  stdin?: string;
};

/** Messages échangés entre l'interface et le Web Worker. */
export type WorkerRequest = { id: number; source: string; stdin?: string };
export type WorkerResponse =
  | { id: number; started: true } // parseur chargé : l'exécution commence
  | { id: number; result: RunResult }
  | { id: number; fatal: string };