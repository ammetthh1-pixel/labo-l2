import type Parser from "web-tree-sitter";
import { CompileIssue, Interpreter } from "./interpreter";
import { getParser, type ParserConfig } from "./parser";
import type { Diagnostic, RunOptions, RunResult } from "./types";

/** Parcourt l'arbre et relève les erreurs de syntaxe repérées par tree-sitter. */
function collectSyntaxErrors(root: Parser.SyntaxNode): Diagnostic[] {
  const found: Diagnostic[] = [];
  const visit = (node: Parser.SyntaxNode): void => {
    if (found.length >= 5 || !node.hasError) return;
    if (node.type === "ERROR" || node.isMissing) {
      found.push({
        line: node.startPosition.row + 1,
        column: node.startPosition.column + 1,
        message: node.isMissing
          ? `Symbole manquant : « ${node.type} ».`
          : `Erreur de syntaxe près de « ${node.text.slice(0, 30).split("\n")[0]} ».`,
      });
      return; // inutile de descendre dans un nœud déjà fautif
    }
    for (const child of node.children) visit(child);
  };
  visit(root);
  return found;
}

/** Analyse puis exécute un programme C. Ne lève jamais d'exception pour une faute de l'étudiant. */
export async function runC(
  source: string,
  config: ParserConfig,
  options?: RunOptions,
): Promise<RunResult> {
  const parser = await getParser(config);
  const tree = parser.parse(source);
  try {
    const syntaxErrors = collectSyntaxErrors(tree.rootNode);
    if (syntaxErrors.length > 0) return { ok: false, diagnostics: syntaxErrors };

    const trace = new Interpreter(options).run(tree.rootNode);
    return { ok: true, trace };
  } catch (e) {
    if (e instanceof CompileIssue) return { ok: false, diagnostics: [e.toDiagnostic()] };
    throw e;
  } finally {
    tree.delete(); // libère la mémoire WebAssembly de l'arbre
  }
}