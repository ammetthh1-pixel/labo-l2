import type Parser from "web-tree-sitter";
import type {
  ErrorCode,
  Frame,
  Snapshot,
  Trace,
  TraceEvent,
  Value,
} from "../trace/trace";
import type { Diagnostic, RunOptions } from "./types";

type SyntaxNode = Parser.SyntaxNode;
type CType = "int" | "char";
type FnType = CType | "void";

/** Variable locale. `value === null` signifie « déclarée mais jamais initialisée ». */
type Variable = { type: CType; value: number | null };

/** Comment une instruction se termine : permet break / continue / return sans exceptions. */
type Flow = "normal" | "break" | "continue" | "return";

type Param = { name: string; type: CType };

/** Ce que le moteur sait d'une fonction C (définie ou seulement annoncée par un prototype). */
type FunctionInfo = {
  name: string;
  returnType: FnType;
  params: Param[];
  body: SyntaxNode | null;
  headerLine: number;
  /** Position dans le fichier de la première déclaration (prototype ou définition). */
  declaredAt: number;
};

/** Un appel de fonction en cours : un cadre de la pile d'appels. */
type FrameState = {
  id: number;
  fn: FunctionInfo;
  scopes: Map<string, Variable>[];
  line: number;
};

/** Problème « à la compilation » : le programme ne peut pas être exécuté du tout. */
export class CompileIssue extends Error {
  readonly line: number;
  readonly column: number;
  constructor(message: string, node: SyntaxNode) {
    super(message);
    this.line = node.startPosition.row + 1;
    this.column = node.startPosition.column + 1;
  }
  toDiagnostic(): Diagnostic {
    return { line: this.line, column: this.column, message: this.message };
  }
}

/** Erreur « à l'exécution » : elle fait partie de la trace (événement ERROR) et arrête le programme. */
class RuntimeFault extends Error {
  readonly code: ErrorCode;
  readonly line: number;
  constructor(code: ErrorCode, message: string, node: SyntaxNode | null, fallbackLine: number) {
    super(message);
    this.code = code;
    this.line = node ? node.startPosition.row + 1 : fallbackLine;
  }
}

const unsupported = (what: string, node: SyntaxNode): CompileIssue =>
  new CompileIssue(`${what} n'est pas encore supporté par le laboratoire.`, node);

const isCType = (text: string | undefined): text is CType => text === "int" || text === "char";

export class Interpreter {
  private readonly maxSnapshots: number;
  private readonly maxTicks: number;
  private readonly maxDepth: number;

  private functions = new Map<string, FunctionInfo>();
  /** La pile d'appels : le dernier élément est la fonction en cours d'exécution. */
  private frames: FrameState[] = [];
  private nextFrameId = 1;
  /** Valeur renvoyée par le dernier appel terminé (null : void, ou aucun return). */
  private lastReturn: number | null = null;

  private snapshots: Snapshot[] = [];
  private pending: TraceEvent[] = [];
  private stdout: string[] = [];
  private ticks = 0;
  private line = 1;

  constructor(options: RunOptions = {}) {
    this.maxSnapshots = options.maxSnapshots ?? 5000;
    this.maxTicks = options.maxTicks ?? 200_000;
    this.maxDepth = options.maxDepth ?? 200;
  }

  // ===================================================================
  // Point d'entrée
  // ===================================================================
  run(root: SyntaxNode): Trace {
    this.functions = this.collectFunctions(root);
    const main = this.functions.get("main");
    if (main === undefined || main.body === null) {
      throw new CompileIssue("Aucune fonction main trouvée.", root);
    }
    if (main.returnType !== "int") throw new CompileIssue("main doit retourner int.", main.body);
    if (main.params.length > 0) throw unsupported("Les paramètres de main (argc, argv)", main.body);

    try {
      this.invoke(main, [], main.headerLine);
    } catch (e) {
      if (!(e instanceof RuntimeFault)) throw e;
      this.pending.push({ type: "ERROR", code: e.code, message: e.message });
      this.emit(e.line, { force: true });
    }
    return { snapshots: this.snapshots };
  }

  // ===================================================================
  // Fonctions : repérage et appels
  // ===================================================================

  /** Repère toutes les fonctions et prototypes du fichier. Les variables globales ne sont pas supportées. */
  private collectFunctions(root: SyntaxNode): Map<string, FunctionInfo> {
    const table = new Map<string, FunctionInfo>();
    for (const node of root.namedChildren) {
      if (node.type === "comment" || node.type === "preproc_include") continue;

      if (node.type === "function_definition") {
        this.register(table, node, true);
      } else if (
        node.type === "declaration" &&
        node.childForFieldName("declarator")?.type === "function_declarator"
      ) {
        this.register(table, node, false);
      } else if (node.type === "declaration") {
        throw unsupported("Les variables globales", node);
      } else {
        throw unsupported("Cette déclaration globale", node);
      }
    }
    return table;
  }

  private register(table: Map<string, FunctionInfo>, node: SyntaxNode, isDefinition: boolean): void {
    const declarator = node.childForFieldName("declarator");
    if (declarator?.type !== "function_declarator") {
      throw unsupported("Cette fonction (type de retour pointeur)", node);
    }
    const nameNode = declarator.childForFieldName("declarator");
    if (nameNode?.type !== "identifier") throw unsupported("Cette déclaration de fonction", node);
    const name = nameNode.text;

    const typeText = node.childForFieldName("type")?.text;
    if (typeText !== "int" && typeText !== "char" && typeText !== "void") {
      throw unsupported(`Le type de retour « ${typeText ?? "?"} »`, node);
    }
    const parameters = declarator.childForFieldName("parameters");
    if (parameters === null) throw unsupported("Cette déclaration de fonction", node);
    const params = this.parseParams(parameters, isDefinition);

    const body = isDefinition ? node.childForFieldName("body") : null;
    if (isDefinition && body === null) throw new CompileIssue(`La fonction « ${name} » n'a pas de corps.`, node);

    const existing = table.get(name);
    if (existing === undefined) {
      table.set(name, {
        name,
        returnType: typeText,
        params,
        body,
        headerLine: node.startPosition.row + 1,
        declaredAt: node.startIndex,
      });
      return;
    }
    if (isDefinition && existing.body !== null) {
      throw new CompileIssue(`La fonction « ${name} » est définie deux fois.`, node);
    }
    if (isDefinition) {
      existing.body = body;
      existing.params = params;
      existing.returnType = typeText;
      existing.headerLine = node.startPosition.row + 1;
    }
    existing.declaredAt = Math.min(existing.declaredAt, node.startIndex);
  }

  private parseParams(list: SyntaxNode, requireNames: boolean): Param[] {
    const items = list.namedChildren.filter((c) => c.type !== "comment");
    if (items.length === 1 && items[0].text === "void") return [];

    const params: Param[] = [];
    for (const item of items) {
      if (item.type !== "parameter_declaration") throw unsupported("Ce paramètre", item);
      const typeText = item.childForFieldName("type")?.text;
      if (!isCType(typeText)) throw unsupported(`Le type de paramètre « ${typeText ?? "?"} »`, item);
      if (item.namedChildren.some((c) => c.type === "type_qualifier")) {
        throw unsupported("Les qualificatifs (const…)", item);
      }
      const declarator = item.childForFieldName("declarator");
      if (declarator === null) {
        if (requireNames) throw new CompileIssue("Un paramètre doit avoir un nom.", item);
        params.push({ name: "", type: typeText });
        continue;
      }
      if (declarator.type !== "identifier") {
        throw unsupported("Les paramètres de type pointeur ou tableau", item);
      }
      if (params.some((p) => p.name === declarator.text)) {
        throw new CompileIssue(`Le paramètre « ${declarator.text} » est déclaré deux fois.`, item);
      }
      params.push({ name: declarator.text, type: typeText });
    }
    return params;
  }

  /** Exécute un appel complet : crée le cadre, lance le corps, renvoie la valeur retournée. */
  private invoke(fn: FunctionInfo, args: number[], callLine: number): number | null {
    if (this.frames.length >= this.maxDepth) {
      throw new RuntimeFault(
        "STACK_OVERFLOW",
        `Plus de ${this.maxDepth} appels imbriqués : il manque sans doute une condition d'arrêt.`,
        null,
        callLine,
      );
    }
    const body = fn.body;
    // Les appelants vérifient déjà que la fonction est définie : ceci protège contre un bug interne.
    if (body === null) throw new Error(`Fonction « ${fn.name} » sans corps (bug interne).`);

    const caller = this.frames[this.frames.length - 1];
    if (caller !== undefined) {
      // Les effets déjà produits par la ligne appelante sont montrés AVANT d'entrer dans l'appelé.
      if (this.pending.length > 0) this.emit(callLine);
      caller.line = callLine;
    }

    const frame: FrameState = { id: this.nextFrameId++, fn, scopes: [new Map()], line: fn.headerLine };
    this.frames.push(frame);
    this.pending.push({ type: "CALL", functionName: fn.name, frameId: frame.id });
    fn.params.forEach((param, i) => {
      const variable: Variable = { type: param.type, value: this.truncate(param.type, args[i]) };
      frame.scopes[0].set(param.name, variable);
      this.pending.push({
        type: "WRITE",
        target: { location: "stack", frameId: frame.id, name: param.name },
        value: this.toValue(variable),
      });
    });
    this.emit(fn.headerLine);

    const flow = this.execBody(body);
    if (flow !== "return") {
      // Fin du corps sans return. main renvoie 0 (norme C99) ; les autres ne renvoient rien.
      const value = fn.returnType === "void" ? null : fn.name === "main" ? 0 : null;
      this.finishFrame(body.endPosition.row + 1, value);
    }
    return this.lastReturn;
  }

  /** Termine l'appel en cours : événement RETURN, retrait du cadre, photographie. */
  private finishFrame(line: number, value: number | null): void {
    const frame = this.top;
    const event: TraceEvent = { type: "RETURN", functionName: frame.fn.name, frameId: frame.id };
    if (value !== null && frame.fn.returnType !== "void") {
      event.returnValue = this.valueOf(frame.fn.returnType, value);
    }
    this.pending.push(event);
    this.frames.pop();
    this.lastReturn = value;
    // « paused » : la ligne affichée pour l'appelant reste celle de l'appel.
    this.emit(line, { paused: true });
  }

  private get top(): FrameState {
    const frame = this.frames[this.frames.length - 1];
    if (frame === undefined) throw new Error("Pile d'appels vide (bug interne).");
    return frame;
  }

  // ===================================================================
  // Enregistrement de la trace
  // ===================================================================

  /**
   * Prend une photographie de l'état.
   * - force  : ignore la limite de pas (sert pour le snapshot d'erreur final)
   * - paused : ne met pas à jour la ligne du cadre au sommet (juste après un retour)
   */
  private emit(line: number, options: { force?: boolean; paused?: boolean } = {}): void {
    if (options.force !== true && this.snapshots.length >= this.maxSnapshots) {
      throw new RuntimeFault(
        "STEP_LIMIT",
        `Plus de ${this.maxSnapshots} pas exécutés : vérifie la condition de sortie de ta boucle.`,
        null,
        line,
      );
    }
    if (options.paused !== true && this.frames.length > 0) this.top.line = line;
    this.line = line;
    const events = this.pending;
    this.pending = [];
    this.snapshots.push({
      step: this.snapshots.length,
      line,
      events,
      stack: this.frames.map((f) => this.buildFrame(f)),
      heap: [],
      stdout: [...this.stdout],
    });
  }

  /** Filet de sécurité : compte les opérations, même celles qui ne produisent aucun pas visible. */
  private tick(node: SyntaxNode): void {
    this.ticks++;
    if (this.ticks > this.maxTicks) {
      throw new RuntimeFault("STEP_LIMIT", "Trop d'opérations exécutées : vérifie la condition de sortie de ta boucle.", node, this.line);
    }
  }

  private buildFrame(frame: FrameState): Frame {
    const variables: Record<string, Value> = {};
    // Du bloc le plus extérieur au plus intérieur : une variable interne masque l'externe.
    for (const scope of frame.scopes) {
      for (const [name, variable] of scope) {
        variables[name] = this.toValue(variable);
      }
    }
    return { id: frame.id, name: frame.fn.name, variables, line: frame.line };
  }

  private toValue(variable: Variable): Value {
    if (variable.value === null) return { kind: "uninit" };
    return this.valueOf(variable.type, variable.value);
  }

  private valueOf(type: CType, n: number): Value {
    return type === "char"
      ? { kind: "char", value: String.fromCharCode(n & 0xff) }
      : { kind: "int", value: n };
  }

  // ===================================================================
  // Instructions
  // ===================================================================

  /** Exécute le corps d'une fonction DANS la portée des paramètres (comme en C). */
  private execBody(body: SyntaxNode): Flow {
    for (const child of body.namedChildren) {
      const flow = this.execStatement(child);
      if (flow !== "normal") return flow;
    }
    return "normal";
  }

  private execStatement(node: SyntaxNode): Flow {
    this.tick(node);
    const line = node.startPosition.row + 1;

    switch (node.type) {
      case "comment":
        return "normal";

      case "compound_statement": {
        const scopes = this.top.scopes;
        scopes.push(new Map());
        try {
          return this.execBody(node);
        } finally {
          scopes.pop();
        }
      }

      case "declaration":
        this.execDeclaration(node);
        this.emit(line);
        return "normal";

      case "expression_statement": {
        const expr = node.namedChild(0);
        if (expr !== null) {
          // Un appel utilisé comme instruction peut ignorer sa valeur de retour.
          if (expr.type === "call_expression") this.evalCall(expr);
          else this.evalExpr(expr);
          this.emit(line);
        }
        return "normal";
      }

      case "if_statement": {
        const condition = node.childForFieldName("condition");
        const consequence = node.childForFieldName("consequence");
        if (condition === null || consequence === null) throw unsupported("Ce if", node);
        const taken = this.evalExpr(condition) !== 0;
        this.emit(condition.startPosition.row + 1);
        if (taken) return this.execStatement(consequence);
        const alternative = node.childForFieldName("alternative");
        const elseBody = alternative?.namedChild(0) ?? null;
        return elseBody !== null ? this.execStatement(elseBody) : "normal";
      }

      case "while_statement": {
        const condition = node.childForFieldName("condition");
        const body = node.childForFieldName("body");
        if (condition === null || body === null) throw unsupported("Ce while", node);
        for (;;) {
          this.tick(node);
          const keepGoing = this.evalExpr(condition) !== 0;
          this.emit(condition.startPosition.row + 1);
          if (!keepGoing) return "normal";
          const flow = this.execStatement(body);
          if (flow === "break") return "normal";
          if (flow === "return") return "return";
        }
      }

      case "do_statement": {
        const condition = node.childForFieldName("condition");
        const body = node.childForFieldName("body");
        if (condition === null || body === null) throw unsupported("Ce do-while", node);
        for (;;) {
          this.tick(node);
          const flow = this.execStatement(body);
          if (flow === "break") return "normal";
          if (flow === "return") return "return";
          const keepGoing = this.evalExpr(condition) !== 0;
          this.emit(condition.startPosition.row + 1);
          if (!keepGoing) return "normal";
        }
      }

      case "for_statement":
        return this.execFor(node);

      case "return_statement": {
        const frame = this.top;
        const fn = frame.fn;
        const expr = node.namedChild(0);
        let value: number | null = null;
        if (fn.returnType === "void") {
          if (expr !== null) throw new CompileIssue("Une fonction void ne peut pas renvoyer de valeur.", node);
        } else {
          if (expr === null) {
            throw new CompileIssue(`return sans valeur dans la fonction « ${fn.name} » (type ${fn.returnType}).`, node);
          }
          value = this.truncate(fn.returnType, this.evalExpr(expr));
        }
        this.finishFrame(line, value);
        return "return";
      }

      case "break_statement":
        this.emit(line);
        return "break";

      case "continue_statement":
        this.emit(line);
        return "continue";

      default:
        throw unsupported(`L'instruction C « ${node.type} »`, node);
    }
  }

  private execFor(node: SyntaxNode): Flow {
    const init = node.childForFieldName("initializer");
    const condition = node.childForFieldName("condition");
    const update = node.childForFieldName("update");
    const body = node.childForFieldName("body");
    if (body === null) throw unsupported("Ce for", node);

    // La variable de boucle (for (int i = ...)) vit dans une portée dédiée.
    const scopes = this.top.scopes;
    scopes.push(new Map());
    try {
      if (init !== null) {
        if (init.type === "declaration") this.execDeclaration(init);
        else this.evalExpr(init);
        this.emit(init.startPosition.row + 1);
      }
      for (;;) {
        this.tick(node);
        if (condition !== null) {
          const keepGoing = this.evalExpr(condition) !== 0;
          this.emit(condition.startPosition.row + 1);
          if (!keepGoing) return "normal";
        }
        const flow = this.execStatement(body);
        if (flow === "break") return "normal";
        if (flow === "return") return "return";
        if (update !== null) {
          this.evalExpr(update);
          this.emit(update.startPosition.row + 1);
        }
      }
    } finally {
      scopes.pop();
    }
  }

  private execDeclaration(node: SyntaxNode): void {
    const typeName = node.childForFieldName("type")?.text;
    if (!isCType(typeName)) {
      throw unsupported(`Le type « ${typeName ?? "?"} »`, node);
    }
    if (node.namedChildren.some((c) => c.type === "type_qualifier" || c.type === "storage_class_specifier")) {
      throw unsupported("Les qualificatifs (const, static…)", node);
    }

    for (const declarator of node.childrenForFieldName("declarator")) {
      let nameNode: SyntaxNode | null = null;
      let initializer: SyntaxNode | null = null;

      if (declarator.type === "identifier") {
        nameNode = declarator;
      } else if (declarator.type === "init_declarator") {
        nameNode = declarator.childForFieldName("declarator");
        initializer = declarator.childForFieldName("value");
        if (nameNode?.type !== "identifier") {
          throw unsupported("Cette déclaration (pointeur ou tableau)", declarator);
        }
      } else {
        throw unsupported("Cette déclaration (pointeur ou tableau)", declarator);
      }
      if (nameNode === null) throw unsupported("Cette déclaration", declarator);

      const frame = this.top;
      const name = nameNode.text;
      const scope = frame.scopes[frame.scopes.length - 1];
      if (scope.has(name)) {
        throw new CompileIssue(`La variable « ${name} » est déjà déclarée dans ce bloc.`, nameNode);
      }
      const variable: Variable = { type: typeName, value: null };
      scope.set(name, variable);

      if (initializer !== null) {
        variable.value = this.truncate(variable.type, this.evalExpr(initializer));
      }
      this.pending.push({
        type: "WRITE",
        target: { location: "stack", frameId: frame.id, name },
        value: this.toValue(variable),
      });
    }
  }

  // ===================================================================
  // Variables
  // ===================================================================
  private lookup(name: string, node: SyntaxNode): Variable {
    const scopes = this.top.scopes;
    for (let i = scopes.length - 1; i >= 0; i--) {
      const variable = scopes[i].get(name);
      if (variable !== undefined) return variable;
    }
    throw new CompileIssue(`La variable « ${name} » n'est pas déclarée.`, node);
  }

  private readVariable(node: SyntaxNode): number {
    const variable = this.lookup(node.text, node);
    if (variable.value === null) {
      throw new RuntimeFault(
        "UNINITIALIZED_READ",
        `La variable « ${node.text} » est lue avant d'avoir reçu une valeur.`,
        node,
        this.line,
      );
    }
    return variable.value;
  }

  private writeVariable(node: SyntaxNode, raw: number): number {
    const variable = this.lookup(node.text, node);
    variable.value = this.truncate(variable.type, raw);
    this.pending.push({
      type: "WRITE",
      target: { location: "stack", frameId: this.top.id, name: node.text },
      value: this.toValue(variable),
    });
    return variable.value;
  }

  /** Simule la taille des types C : int sur 32 bits, char sur 8 bits (signé). */
  private truncate(type: CType, n: number): number {
    return type === "char" ? (n << 24) >> 24 : n | 0;
  }

  // ===================================================================
  // Expressions
  // ===================================================================
  private evalExpr(node: SyntaxNode): number {
    switch (node.type) {
      case "number_literal":
        return this.parseNumber(node);

      case "char_literal": {
        const text = this.decodeEscapes(node.text.slice(1, -1), node);
        if (text.length !== 1) throw unsupported("Ce littéral caractère", node);
        return text.charCodeAt(0);
      }

      case "identifier":
        return this.readVariable(node);

      case "parenthesized_expression": {
        const inner = node.namedChild(0);
        if (inner === null) throw unsupported("Ces parenthèses vides", node);
        return this.evalExpr(inner);
      }

      case "unary_expression":
        return this.evalUnary(node);

      case "binary_expression":
        return this.evalBinary(node);

      case "update_expression":
        return this.evalUpdate(node);

      case "assignment_expression":
        return this.evalAssignment(node);

      case "conditional_expression": {
        const cond = node.childForFieldName("condition");
        const yes = node.childForFieldName("consequence");
        const no = node.childForFieldName("alternative");
        if (cond === null || yes === null || no === null) throw unsupported("Cet opérateur ?:", node);
        return this.evalExpr(cond) !== 0 ? this.evalExpr(yes) : this.evalExpr(no);
      }

      case "comma_expression": {
        const left = node.childForFieldName("left");
        const right = node.childForFieldName("right");
        if (left === null || right === null) throw unsupported("Cette expression virgule", node);
        this.evalExpr(left);
        return this.evalExpr(right);
      }

      case "call_expression": {
        const value = this.evalCall(node);
        if (value !== null) return value;
        // L'appel n'a produit aucune valeur alors qu'on en a besoin.
        const name = node.childForFieldName("function")?.text ?? "?";
        if (this.functions.get(name)?.returnType === "void") {
          throw new CompileIssue(`La fonction « ${name} » est de type void : elle ne renvoie aucune valeur.`, node);
        }
        throw new RuntimeFault(
          "UNINITIALIZED_READ",
          `La fonction « ${name} » s'est terminée sans return : sa valeur est indéfinie.`,
          node,
          this.line,
        );
      }

      default:
        throw unsupported(`L'expression C « ${node.type} »`, node);
    }
  }

  private parseNumber(node: SyntaxNode): number {
    // La grammaire peut inclure le signe dans le littéral (ex. : -7).
    const text = node.text;
    const sign = text.startsWith("-") ? -1 : 1;
    const digits = text.replace(/^[+-]/, "");
    if (/^0[xX][0-9a-fA-F]+$/.test(digits)) return (sign * parseInt(digits, 16)) | 0;
    if (/^0[0-7]+$/.test(digits)) return (sign * parseInt(digits, 8)) | 0;
    if (/^\d+$/.test(digits)) return (sign * Number(digits)) | 0;
    throw unsupported(`Le nombre « ${text} » (décimaux, suffixes)`, node);
  }

  private evalUnary(node: SyntaxNode): number {
    const op = node.childForFieldName("operator")?.text;
    const arg = node.childForFieldName("argument");
    if (arg === null || op === undefined) throw unsupported("Cet opérateur", node);
    switch (op) {
      case "-":
        return -this.evalExpr(arg) | 0;
      case "+":
        return this.evalExpr(arg);
      case "!":
        return this.evalExpr(arg) === 0 ? 1 : 0;
      case "~":
        return ~this.evalExpr(arg);
      default:
        throw unsupported(`L'opérateur unaire « ${op} » (pointeurs)`, node);
    }
  }

  private evalBinary(node: SyntaxNode): number {
    const op = node.childForFieldName("operator")?.text;
    const leftNode = node.childForFieldName("left");
    const rightNode = node.childForFieldName("right");
    if (op === undefined || leftNode === null || rightNode === null) {
      throw unsupported("Cette expression", node);
    }

    // Évaluation paresseuse : le côté droit n'est évalué que s'il le faut.
    if (op === "&&") return this.evalExpr(leftNode) !== 0 && this.evalExpr(rightNode) !== 0 ? 1 : 0;
    if (op === "||") return this.evalExpr(leftNode) !== 0 || this.evalExpr(rightNode) !== 0 ? 1 : 0;

    const l = this.evalExpr(leftNode);
    const r = this.evalExpr(rightNode);
    return this.applyOperator(op, l, r, node);
  }

  private applyOperator(op: string, l: number, r: number, node: SyntaxNode): number {
    switch (op) {
      case "+":
        return (l + r) | 0;
      case "-":
        return (l - r) | 0;
      case "*":
        return Math.imul(l, r);
      case "/":
        if (r === 0) throw this.divisionByZero(node);
        return Math.trunc(l / r) | 0;
      case "%":
        if (r === 0) throw this.divisionByZero(node);
        return (l % r) | 0;
      case "<":
        return l < r ? 1 : 0;
      case "<=":
        return l <= r ? 1 : 0;
      case ">":
        return l > r ? 1 : 0;
      case ">=":
        return l >= r ? 1 : 0;
      case "==":
        return l === r ? 1 : 0;
      case "!=":
        return l !== r ? 1 : 0;
      case "&":
        return l & r;
      case "|":
        return l | r;
      case "^":
        return l ^ r;
      case "<<":
        return l << (r & 31);
      case ">>":
        return l >> (r & 31);
      default:
        throw unsupported(`L'opérateur « ${op} »`, node);
    }
  }

  private divisionByZero(node: SyntaxNode): RuntimeFault {
    return new RuntimeFault("DIVISION_BY_ZERO", "Le diviseur vaut 0.", node, this.line);
  }

  private evalUpdate(node: SyntaxNode): number {
    const arg = node.childForFieldName("argument");
    const op = node.childForFieldName("operator");
    if (arg === null || op === null || arg.type !== "identifier") {
      throw unsupported("Cet incrément/décrément", node);
    }
    const old = this.readVariable(arg);
    const updated = this.writeVariable(arg, op.text === "++" ? old + 1 : old - 1);
    const isPrefix = op.startIndex < arg.startIndex;
    return isPrefix ? updated : old;
  }

  private evalAssignment(node: SyntaxNode): number {
    const left = node.childForFieldName("left");
    const right = node.childForFieldName("right");
    const op = node.childForFieldName("operator")?.text;
    if (left === null || right === null || op === undefined) throw unsupported("Cette affectation", node);
    if (left.type !== "identifier") {
      throw unsupported("L'affectation vers autre chose qu'une variable (pointeurs, tableaux)", node);
    }

    if (op === "=") {
      return this.writeVariable(left, this.evalExpr(right));
    }
    // Affectations composées : +=, -=, *=, /=, %=, &=, |=, ^=, <<=, >>=
    const binary = op.slice(0, -1);
    const current = this.readVariable(left);
    const value = this.applyOperator(binary, current, this.evalExpr(right), node);
    return this.writeVariable(left, value);
  }

  // ===================================================================
  // Appels de fonctions et printf
  // ===================================================================

  /** Renvoie la valeur de l'appel, ou null si la fonction ne renvoie rien. */
  private evalCall(node: SyntaxNode): number | null {
    const fn = node.childForFieldName("function");
    const args = node.childForFieldName("arguments");
    if (fn === null || args === null || fn.type !== "identifier") throw unsupported("Cet appel", node);
    if (fn.text === "printf") return this.printf(node, args);

    const callee = this.functions.get(fn.text);
    if (callee === undefined) {
      throw new CompileIssue(`La fonction « ${fn.text} » n'est pas déclarée.`, node);
    }
    if (callee.declaredAt > node.startIndex) {
      throw new CompileIssue(
        `La fonction « ${fn.text} » est utilisée avant d'être déclarée : place-la avant ou ajoute un prototype.`,
        node,
      );
    }
    if (callee.body === null) {
      throw new CompileIssue(`La fonction « ${fn.text} » est annoncée mais jamais définie.`, node);
    }
    const argNodes = args.namedChildren.filter((c) => c.type !== "comment");
    if (argNodes.length !== callee.params.length) {
      throw new CompileIssue(
        `La fonction « ${fn.text} » attend ${callee.params.length} argument(s), ${argNodes.length} reçu(s).`,
        node,
      );
    }
    // Les arguments sont évalués dans l'appelant, de gauche à droite, et passés PAR VALEUR.
    const values = argNodes.map((arg) => this.evalExpr(arg));
    return this.invoke(callee, values, node.startPosition.row + 1);
  }

  private printf(node: SyntaxNode, args: SyntaxNode): number {
    const argNodes = args.namedChildren;
    const formatNode = argNodes[0];
    if (formatNode === undefined || formatNode.type !== "string_literal") {
      throw unsupported("printf avec un format qui n'est pas une chaîne littérale", node);
    }
    const format = this.decodeEscapes(formatNode.text.slice(1, -1), formatNode);

    // Les arguments sont évalués dans l'ordre, les chaînes littérales sont gardées telles quelles.
    const values: (number | string)[] = argNodes.slice(1).map((arg) =>
      arg.type === "string_literal" ? this.decodeEscapes(arg.text.slice(1, -1), arg) : this.evalExpr(arg),
    );

    let next = 0;
    const text = format.replace(/%([-0]*)(\d*)([a-zA-Z%])/g, (_all, flags: string, width: string, conv: string) => {
      if (conv === "%") return "%";
      const arg = values[next++];
      if (arg === undefined) {
        throw new CompileIssue("printf : il manque un argument pour le format.", node);
      }
      let out: string;
      switch (conv) {
        case "d":
        case "i":
          out = String(Number(arg) | 0);
          break;
        case "u":
          out = String(Number(arg) >>> 0);
          break;
        case "x":
          out = (Number(arg) >>> 0).toString(16);
          break;
        case "c":
          out = String.fromCharCode(Number(arg) & 0xff);
          break;
        case "s":
          if (typeof arg !== "string") throw unsupported("%s avec autre chose qu'une chaîne littérale", node);
          out = arg;
          break;
        default:
          throw unsupported(`Le format « %${conv} »`, node);
      }
      const size = width === "" ? 0 : Number(width);
      if (out.length >= size) return out;
      if (flags.includes("-")) return out.padEnd(size, " ");
      return flags.includes("0") && conv !== "s" && conv !== "c"
        ? out.padStart(size, "0")
        : out.padStart(size, " ");
    });

    this.stdout.push(text);
    this.pending.push({ type: "STDOUT", text });
    return text.length;
  }

  /** Transforme les séquences d'échappement C (\n, \t, \\, \", \') en vrais caractères. */
  private decodeEscapes(raw: string, node: SyntaxNode): string {
    return raw.replace(/\\(.)/g, (_all, c: string) => {
      switch (c) {
        case "n":
          return "\n";
        case "t":
          return "\t";
        case "r":
          return "\r";
        case "0":
          return "\0";
        case "\\":
          return "\\";
        case '"':
          return '"';
        case "'":
          return "'";
        default:
          throw unsupported(`La séquence d'échappement « \\${c} »`, node);
      }
    });
  }
}