import Parser from "web-tree-sitter";

/** Où trouver les deux fichiers .wasm (différent entre le navigateur et Node). */
export type ParserConfig = {
  /** Chemin ou URL de tree-sitter-c.wasm. */
  languageWasm: string;
  /** Résout l'emplacement de tree-sitter.wasm (le moteur d'analyse). Inutile sous Node. */
  locateFile?: (name: string) => string;
};

let parserPromise: Promise<Parser> | null = null;

/** Crée le parseur une seule fois (le chargement des .wasm est coûteux). */
export function getParser(config: ParserConfig): Promise<Parser> {
  if (parserPromise === null) {
    parserPromise = (async () => {
      await Parser.init(config.locateFile ? { locateFile: config.locateFile } : {});
      const parser = new Parser();
      parser.setLanguage(await Parser.Language.load(config.languageWasm));
      return parser;
    })();
    // Si le chargement échoue, on autorise une nouvelle tentative.
    parserPromise.catch(() => {
      parserPromise = null;
    });
  }
  return parserPromise;
}