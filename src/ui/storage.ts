const KEY = "labo-l2:code";

/** Lit le dernier code sauvegardé. Le stockage peut être indisponible : on ne plante jamais. */
export function loadCode(): string | null {
  try {
    return localStorage.getItem(KEY);
  } catch {
    return null;
  }
}

export function saveCode(code: string): void {
  try {
    localStorage.setItem(KEY, code);
  } catch {
    // Stockage plein ou interdit : la sauvegarde automatique est simplement ignorée.
  }
}