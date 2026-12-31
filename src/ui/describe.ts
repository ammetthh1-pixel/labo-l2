import type { ErrorCode, Snapshot, TraceEvent, Value } from "../trace/trace";

/** Rend un caractère lisible (les caractères invisibles sont écrits avec leur séquence C). */
function visibleChar(c: string): string {
  switch (c) {
    case "\n":
      return "\\n";
    case "\t":
      return "\\t";
    case "\r":
      return "\\r";
    case "\0":
      return "\\0";
    default:
      return c;
  }
}

/** Affiche une valeur de la trace comme la montrerait un cours de C. */
export function formatValue(value: Value): string {
  switch (value.kind) {
    case "uninit":
      return "?";
    case "int":
      return String(value.value);
    case "float": {
      const short = String(Number(value.value.toPrecision(6)));
      return /^-?\d+$/.test(short) ? `${short}.0` : short;
    }
    case "char":
      return `'${visibleChar(value.value)}' (${value.value.charCodeAt(0)})`;
    case "pointer":
      return value.address === null ? "NULL" : `→ 0x${value.address.toString(16)}`;
  }
}

const ERROR_TITLES: Record<ErrorCode, string> = {
  NULL_DEREFERENCE: "Déréférencement d'un pointeur NULL",
  DANGLING_POINTER: "Pointeur pendant (variable disparue)",
  USE_AFTER_FREE: "Utilisation d'un bloc déjà libéré",
  DOUBLE_FREE: "Double libération (double free)",
  INVALID_FREE: "Libération d'une adresse invalide",
  OUT_OF_BOUNDS: "Accès hors des limites",
  LEAK: "Fuite mémoire",
  STEP_LIMIT: "Programme trop long (boucle infinie ?)",
  DIVISION_BY_ZERO: "Division par zéro",
  UNINITIALIZED_READ: "Lecture d'une valeur non initialisée",
  STACK_OVERFLOW: "Dépassement de pile (récursion infinie ?)",
  READ_ONLY_WRITE: "Écriture dans une chaîne en lecture seule",
};

export function errorTitle(code: ErrorCode): string {
  return ERROR_TITLES[code];
}

const hex = (n: number): string => `0x${n.toString(16)}`;

/** Phrase en français expliquant ce qu'un événement vient de faire. */
export function describeEvent(event: TraceEvent): string {
  switch (event.type) {
    case "CALL":
      return `Appel de ${event.functionName}() : un nouveau cadre (n°${event.frameId}) est empilé.`;
    case "RETURN":
      if (event.struct) return `${event.functionName}() renvoie une copie d'une ${event.struct}. Son cadre est dépilé.`;
      return event.returnValue === undefined
        ? `${event.functionName}() se termine sans valeur. Son cadre est dépilé.`
        : `${event.functionName}() se termine et renvoie ${formatValue(event.returnValue)}. Son cadre est dépilé.`;
    case "WRITE": {
      const where =
        event.target.location === "stack"
          ? event.target.name
          : `la case n°${event.target.offset} du bloc ${hex(event.target.address)}`;
      return event.value.kind === "uninit"
        ? `${where} est déclarée, sans valeur pour l'instant.`
        : `${where} reçoit la valeur ${formatValue(event.value)}.`;
    }
    case "ALLOC":
      return `malloc réserve ${event.size} octets (${event.typeName}) à l'adresse ${hex(event.address)}.`;
    case "FREE":
      return `free libère le bloc ${hex(event.address)}.`;
    case "STDOUT":
      return `printf affiche « ${event.text.replace(/\n/g, "↵")} ».`;
    case "INPUT":
      return `scanf lit « ${event.text} » au clavier.`;
    case "INPUT_WAIT":
      return "Le programme attend une saisie au clavier.";
    case "ERROR":
      return `${errorTitle(event.code)} : ${event.message}`;
  }
}

/**
 * Variables qui viennent de changer entre deux pas (ou qui viennent d'apparaître).
 * Clé = « idDuCadre:nom », pour distinguer les cadres d'une même fonction récursive.
 */
export function changedVariables(previous: Snapshot | undefined, current: Snapshot): Set<string> {
  const changed = new Set<string>();
  for (const frame of current.globals ? [current.globals, ...current.stack] : current.stack) {
    const before = frame.id === 0 ? previous?.globals : previous?.stack.find((f) => f.id === frame.id);
    for (const [name, value] of Object.entries(frame.variables)) {
      const old = before?.variables[name];
      if (old === undefined || JSON.stringify(old) !== JSON.stringify(value)) {
        changed.add(`${frame.id}:${name}`);
      }
    }
  }
  return changed;
}

/** Version courte pour une case de tableau, où la place manque. */
export function formatCell(value: Value): string {
  if (value.kind === "char") return `'${visibleChar(value.value)}'`;
  if (value.kind === "float") return String(Number(value.value.toPrecision(4)));
  return formatValue(value);
}