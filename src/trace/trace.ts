// =====================================================================
// Contrat de trace — Laboratoire L2
// Tout ce que le moteur produit et tout ce que les visualiseurs lisent.
// Règle : uniquement des données JSON pures (pas de classes, pas de fonctions),
// pour pouvoir sérialiser, stocker, rejouer ou envoyer à un tuteur IA.
// =====================================================================

/** Adresse mémoire simulée. Le pointeur nul n'est pas une adresse : voir Value. */
export type Address = number;

/** Valeur typée stockée dans une variable ou un champ. */
export type Value =
  | { kind: "uninit" }
  | { kind: "int"; value: number }
  | { kind: "char"; value: string }
  | { kind: "float"; value: number }
  | { kind: "pointer"; address: Address | null };

/** Une case nommée d'un bloc du tas : champ de struct ("val", "next") ou élément de tableau ("[0]"). */
export type Cell = {
  name: string;
  value: Value;
  /** Adresse simulée de la case (cible possible d'un pointeur, ex. : &p->val). */
  address?: Address;
};

/** Cadre d'activation d'un appel de fonction (pile d'appels). */
export type Frame = {
  id: number;
  name: string;
  variables: Record<string, Value>;
  /** Ligne source en cours d'exécution dans CE cadre. */
  line: number;
  /** Adresse simulée de chaque variable (cible des pointeurs). */
  addresses?: Record<string, Address>;
};

/** Bloc réservé par malloc. Conservé après free (freed = true) pour révéler les pointeurs fous. */
export type HeapBlock = {
  address: Address;
  /** Taille en octets. */
  size: number;
  /** Nom du type C ("Node", "int"...). */
  typeName: string;
  cells: Cell[];
  freed: boolean;
};

/** Où une écriture a lieu. `offset` est l'index dans HeapBlock.cells. */
export type WriteTarget =
  | { location: "stack"; frameId: number; name: string }
  | { location: "heap"; address: Address; offset: number };

export type ErrorCode =
  | "NULL_DEREFERENCE"
  | "DANGLING_POINTER"
  | "USE_AFTER_FREE"
  | "DOUBLE_FREE"
  | "INVALID_FREE"
  | "OUT_OF_BOUNDS"
  | "LEAK"
  | "STEP_LIMIT"
  | "DIVISION_BY_ZERO"
  | "UNINITIALIZED_READ"
  | "STACK_OVERFLOW"
  | "READ_ONLY_WRITE";

/** Événement atomique : « pourquoi » la mémoire a changé. */
export type TraceEvent =
  | { type: "CALL"; functionName: string; frameId: number }
  | {
      type: "RETURN";
      functionName: string;
      frameId: number;
      returnValue?: Value;
      /** Type de la struct renvoyée par valeur, et les adresses qu'elle contient. */
      struct?: string;
      pointers?: Address[];
    }
  | { type: "WRITE"; target: WriteTarget; value: Value }
  | { type: "ALLOC"; address: Address; size: number; typeName: string }
  | { type: "FREE"; address: Address }
  | { type: "STDOUT"; text: string }
  | { type: "INPUT"; text: string }
  | { type: "INPUT_WAIT" }
  | { type: "ERROR"; code: ErrorCode; message: string; addresses?: Address[] };

/** Photographie complète de l'état APRÈS l'exécution d'une ligne. */
export type Snapshot = {
  step: number;
  /** Ligne source qui vient d'être exécutée. */
  line: number;
  /** Une ligne peut produire plusieurs événements (ex. : a->next = malloc(...)). */
  events: TraceEvent[];
  stack: Frame[];
  /** Variables globales (cadre n°0), absentes s'il n'y en a pas. */
  globals?: Frame;
  heap: HeapBlock[];
  stdout: string[];
};

/** Résultat complet d'une exécution. */
export type Trace = {
  snapshots: Snapshot[];
};