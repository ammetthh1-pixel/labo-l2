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
/** "int", "char", "struct Node", suivis de 0 à 2 « * ». */
type CType = string;
type FnType = string;
type Field = { name: string; type: CType; length?: number };
const MAX_LENGTH = 1000;
const MAX_RECORDED = 1_000_000;
type Block = { address: number; size: number; typeName: string; cells: Variable[]; freed: boolean };
const isArrayType = (type: string): boolean => type.endsWith("]");
/** Le type sans sa dernière dimension : « int[6] » donne « int ». */
const elementOf = (type: string): string => type.replace(/\[\d+\]$/, "");
const isFloat = (type: string): boolean => type === "float" || type === "double";
/** scanf, getchar ou fgets n'ont plus rien à lire : l'exécution s'arrête là en attendant une saisie. */
class NeedInput {
  readonly line: number;
  constructor(line: number) {
    this.line = line;
  }
}
const isPointer = (type: string): boolean => type.endsWith("*");
/** Valeurs des cases d'une struct, copiées « par valeur » (null : case jamais initialisée). */
type StructValue = (number | null)[];
type Result = number | StructValue | null;
const isStruct = (type: string): boolean => type.startsWith("struct ") && !type.endsWith("*");

/** Variable locale. `value === null` signifie « déclarée mais jamais initialisée ». */
type Variable = { type: CType; value: number | null; address: number; name: string; frameId: number; block?: number; offset?: number;
  /** Cases simples d'un tableau ou d'une struct (ce que la trace affiche). */
  fields?: Variable[];
  /** Champs d'une struct, dans l'ordre de sa déclaration. */
  members?: Variable[];
  array?: boolean;
  /** Pour une case de tableau : ses voisines et son indice (contrôle des limites). */
  group?: Variable[]; index?: number;
  /** Case d'une chaîne littérale : la modifier est une erreur. */
  readonly?: boolean;
  /** Lignes d'un tableau à deux dimensions. */
  rows?: Variable[] };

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
  readonly addresses?: number[];
  constructor(code: ErrorCode, message: string, node: SyntaxNode | null, fallbackLine: number, addresses?: number[]) {
    super(message);
    this.addresses = addresses;
    this.code = code;
    this.line = node ? node.startPosition.row + 1 : fallbackLine;
  }
}

const unsupported = (what: string, node: SyntaxNode): CompileIssue =>
  new CompileIssue(`${what} n'est pas encore supporté par le laboratoire.`, node);

const isCType = (text: string | undefined): text is CType => /^(int|char|float|double|struct \w+)\*{0,2}$/.test(text ?? "");

export class Interpreter {
  private readonly maxSnapshots: number;
  private readonly maxTicks: number;
  private readonly maxDepth: number;

  private functions = new Map<string, FunctionInfo>();
  /** La pile d'appels : le dernier élément est la fonction en cours d'exécution. */
  private frames: FrameState[] = [];
  private nextFrameId = 1;
  /** Les variables globales vivent dans un « cadre » à part (n°0), qui n'est jamais dépilé. */
  private globals: FrameState = {
    id: 0,
    fn: { name: "globales", returnType: "void", params: [], body: null, headerLine: 0, declaredAt: 0 },
    scopes: [new Map()],
    line: 0,
  };
  /** Variables vivantes, indexées par leur adresse simulée. */
  private memory = new Map<number, Variable>();
  private nextAddress = 0x7000;
  private structs = new Map<string, Field[]>();
  /** Structures vivantes (pile ou tas), indexées par leur adresse de début. */
  private objects = new Map<number, Variable>();
  /** Lignes des tableaux à deux dimensions, indexées par leur adresse. */
  private rows = new Map<string, Variable>();
  private typedefs = new Map<string, CType>();
  /** Constantes entières définies par #define. */
  private constants = new Map<string, number>([["EXIT_SUCCESS", 0], ["EXIT_FAILURE", 1]]);
  /** Saisies au clavier, ce qui en a été lu, et ce qui est déjà affiché à la console. */
  private readonly input: string;
  private inputPos = 0;
  private echoed = 0;
  private heap = new Map<number, Block>();
  private nextHeap = 0x1000;
  /** Valeur renvoyée par le dernier appel terminé (null : void, ou aucun return). */
  private lastReturn: Result = null;

  private snapshots: Snapshot[] = [];
  private pending: TraceEvent[] = [];
  private stdout: string[] = [];
  private ticks = 0;
  /** Nombre de valeurs recopiées dans la trace : borne la mémoire du navigateur. */
  private recorded = 0;
  private line = 1;

  constructor(options: RunOptions = {}) {
    this.maxSnapshots = options.maxSnapshots ?? 5000;
    this.maxTicks = options.maxTicks ?? 200_000;
    this.maxDepth = options.maxDepth ?? 200;
    this.input = options.stdin ?? "";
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
      this.declareGlobals(root);
      this.invoke(main, [], main.headerLine);
      this.reportLeaks();
    } catch (e) {
      if (e instanceof NeedInput) {
        this.pending.push({ type: "INPUT_WAIT" });
        this.emit(e.line, { force: true });
        return { snapshots: this.snapshots };
      }
      if (!(e instanceof RuntimeFault)) throw e;
      this.pending.push({ type: "ERROR", code: e.code, message: e.message, addresses: e.addresses });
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

      if (node.type === "struct_specifier") {
        this.registerStruct(node);
      } else if (node.type === "preproc_def") {
        this.registerConstant(node);
      } else if (node.type === "type_definition") {
        this.registerTypedef(node);
      } else if (node.type === "function_definition") {
        this.register(table, node, true);
      } else if (
        node.type === "declaration" &&
        /^\**\s*\w+\s*\(/.test(node.childForFieldName("declarator")?.text ?? "") &&
        /\)\s*;$/.test(node.text)
      ) {
        this.register(table, node, false);
      } else if (node.type !== "declaration") {
        throw unsupported("Cette déclaration globale", node);
      }
    }
    return table;
  }

  /** Comme en C : les globales existent avant main et valent 0 (ou NULL) par défaut. */
  private declareGlobals(root: SyntaxNode): void {
    this.frames.push(this.globals);
    for (const node of root.namedChildren) {
      const isPrototype = /^\**\s*\w+\s*\(/.test(node.childForFieldName("declarator")?.text ?? "");
      if (node.type !== "declaration" || isPrototype) continue;
      if (node.descendantsOfType("call_expression").length > 0) {
        throw new CompileIssue("Une variable globale ne peut pas être initialisée par un appel de fonction.", node);
      }
      this.execDeclaration(node);
    }
    for (const variable of this.globals.scopes[0].values()) {
      for (const cell of variable.fields ?? [variable]) cell.value ??= 0;
    }
    this.frames.pop();
    this.pending = [];
  }

  private register(table: Map<string, FunctionInfo>, node: SyntaxNode, isDefinition: boolean): void {
    let declarator = node.childForFieldName("declarator");
    let stars = "";
    while (declarator?.type === "pointer_declarator") {
      stars += "*";
      declarator = declarator.childForFieldName("declarator");
    }
    if (declarator?.type !== "function_declarator") throw unsupported("Cette déclaration de fonction", node);
    const nameNode = declarator.childForFieldName("declarator");
    if (nameNode?.type !== "identifier") throw unsupported("Cette déclaration de fonction", node);
    const name = nameNode.text;

    const typeText = this.resolveType(node.childForFieldName("type")?.text);
    const returnType = `${typeText}${stars}`;
    if (returnType !== "void" && !isCType(returnType)) {
      throw unsupported(`Le type de retour « ${returnType} »`, node);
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
        returnType,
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
      existing.returnType = returnType;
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
      const typeText = this.resolveType(item.childForFieldName("type")?.text);
      if (!isCType(typeText)) throw unsupported(`Le type de paramètre « ${typeText ?? "?"} »`, item);
      if (item.namedChildren.some((c) => c.type === "type_qualifier")) {
        throw unsupported("Les qualificatifs (const…)", item);
      }
      let type: CType = typeText;
      let declarator = item.childForFieldName("declarator");
      while (declarator?.type === "pointer_declarator" || declarator?.type === "abstract_pointer_declarator") {
        type = this.pointerTo(type, declarator);
        declarator = declarator.childForFieldName("declarator");
      }
      // « int t[] » en paramètre est en réalité un pointeur vers la première case.
      if (declarator?.type === "array_declarator" || declarator?.type === "abstract_array_declarator") {
        const sizes: (SyntaxNode | null)[] = [];
        const first = declarator;
        while (declarator?.type === "array_declarator" || declarator?.type === "abstract_array_declarator") {
          sizes.unshift(declarator.childForFieldName("size"));
          declarator = declarator.childForFieldName("declarator");
        }
        if (sizes.length > 2 || (sizes.length === 2 && sizes[1] === null)) throw unsupported("Ce paramètre tableau", item);
        if (sizes.length === 2) type = `${type}[${this.checkLength(this.constantValue(sizes[1]!), item)}]`;
        type = this.pointerTo(type, first);
      }
      if (declarator === null) {
        if (requireNames) throw new CompileIssue("Un paramètre doit avoir un nom.", item);
        params.push({ name: "", type });
        continue;
      }
      if (declarator.type !== "identifier") {
        throw unsupported("Ce paramètre", item);
      }
      if (params.some((p) => p.name === declarator.text)) {
        throw new CompileIssue(`Le paramètre « ${declarator.text} » est déclaré deux fois.`, item);
      }
      params.push({ name: declarator.text, type });
    }
    return params;
  }

  /** Exécute un appel complet : crée le cadre, lance le corps, renvoie la valeur retournée. */
  private invoke(fn: FunctionInfo, args: (number | StructValue)[], callLine: number): Result {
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
      const arg = args[i];
      if (Array.isArray(arg)) {
        // La fonction reçoit SA copie de la struct : la modifier ne change pas l'original.
        const base = Math.ceil(this.nextAddress / 8) * 8;
        const object = this.build(param.name, param.type, undefined, base, frame.id);
        this.nextAddress = base + this.sizeOf(param.type, body);
        frame.scopes[0].set(param.name, object);
        this.trackMemory(object);
        this.copyInto(object, arg);
      } else {
        const variable = this.allocate(frame, frame.scopes[0], param.name, param.type);
        variable.value = this.truncate(param.type, arg);
        this.pending.push({
          type: "WRITE",
          target: { location: "stack", frameId: frame.id, name: param.name },
          value: this.toValue(variable),
        });
      }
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
  private finishFrame(line: number, value: Result): void {
    const frame = this.top;
    const event: TraceEvent = { type: "RETURN", functionName: frame.fn.name, frameId: frame.id };
    if (Array.isArray(value)) {
      event.struct = frame.fn.returnType;
      // Pointeurs contenus dans la struct renvoyée : leurs blocs ne sont pas « perdus ».
      const cells = this.layout(frame.fn.returnType, frame.fn.body!).fields;
      event.pointers = cells.length === value.length ? value.filter((v, i): v is number => !!v && isPointer(cells[i].type)) : [];
    } else if (value !== null && frame.fn.returnType !== "void") {
      event.returnValue = this.valueOf(frame.fn.returnType, value);
    }
    this.pending.push(event);
    frame.scopes.forEach((s) => this.release(s));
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
    if (options.force !== true && this.recorded > MAX_RECORDED) {
      throw new RuntimeFault(
        "STEP_LIMIT",
        "La trace devient trop grosse pour le navigateur : essaie avec des tableaux plus petits ou moins de répétitions.",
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
      ...(this.globals.scopes[0].size > 0 ? { globals: this.buildFrame(this.globals) } : {}),
      heap: [...this.heap.values()].map((b) => ({
        address: b.address,
        size: b.size,
        typeName: b.typeName,
        cells: b.cells.map((c) => ({ name: c.name, value: this.toValue(c), address: c.address })),
        freed: b.freed,
      })),
      stdout: [...this.stdout],
    });
    const snapshot = this.snapshots[this.snapshots.length - 1];
    for (const f of snapshot.globals ? [snapshot.globals, ...snapshot.stack] : snapshot.stack) {
      this.recorded += Object.keys(f.variables).length;
    }
    this.recorded += snapshot.stdout.length;
    for (const b of snapshot.heap) this.recorded += b.cells.length;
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
    const addresses: Record<string, number> = {};
    // Du bloc le plus extérieur au plus intérieur : une variable interne masque l'externe.
    for (const scope of frame.scopes) {
      for (const [name, variable] of scope) {
        // Une struct apparaît champ par champ : « p.sommet », « p.tete »...
        for (const cell of variable.fields ?? [variable]) {
          const label = variable.fields ? cell.name : name;
          variables[label] = this.toValue(cell);
          addresses[label] = cell.address;
        }
      }
    }
    return { id: frame.id, name: frame.fn.name, variables, addresses, line: frame.line };
  }

  private toValue(variable: Variable): Value {
    if (variable.value === null) return { kind: "uninit" };
    return this.valueOf(variable.type, variable.value);
  }

  private valueOf(type: CType, n: number): Value {
    if (type.endsWith("*")) return { kind: "pointer", address: n === 0 ? null : n };
    if (isFloat(type)) return { kind: "float", value: n };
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
        // Pas de « finally » : en cas d'erreur ou d'attente, les variables du bloc restent visibles.
        const scopes = this.top.scopes;
        scopes.push(new Map());
        const flow = this.execBody(node);
        this.release(scopes.pop());
        return flow;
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

      case "for_statement": {
        // La variable de boucle (for (int i = ...)) vit dans une portée dédiée.
        const scopes = this.top.scopes;
        scopes.push(new Map());
        const flow = this.execFor(node);
        this.release(scopes.pop());
        return flow;
      }

      case "switch_statement":
        return this.execSwitch(node);

      case "return_statement": {
        const frame = this.top;
        const fn = frame.fn;
        const expr = node.namedChild(0);
        let value: Result = null;
        if (fn.returnType === "void") {
          if (expr !== null) throw new CompileIssue("Une fonction void ne peut pas renvoyer de valeur.", node);
        } else {
          if (expr === null) {
            throw new CompileIssue(`return sans valeur dans la fonction « ${fn.name} » (type ${fn.returnType}).`, node);
          }
          value = isStruct(fn.returnType)
            ? this.structValue(fn.returnType, expr)
            : this.truncate(fn.returnType, this.evalTo(fn.returnType, expr));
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
  }

  /** Saute au bon « case » puis exécute jusqu'au break (sinon on « tombe » dans le cas suivant, comme en C). */
  private execSwitch(node: SyntaxNode): Flow {
    const condition = node.childForFieldName("condition");
    const body = node.childForFieldName("body");
    if (condition === null || body === null) throw unsupported("Ce switch", node);
    const type = this.typeOf(condition);
    if (isFloat(type) || type.endsWith("*")) throw new CompileIssue("switch demande un entier ou un char.", condition);
    const value = this.evalExpr(condition);
    this.emit(condition.startPosition.row + 1);

    const cases = body.namedChildren.filter((c) => c.type === "case_statement");
    const labels = cases.map((c) => {
      const label = c.childForFieldName("value");
      return label === null ? null : this.constantValue(label);
    });
    let start = labels.indexOf(value);
    if (start < 0) start = labels.indexOf(null); // default
    if (start < 0) return "normal";

    const scopes = this.top.scopes;
    scopes.push(new Map());
    let result: Flow = "normal";
    run: for (const clause of cases.slice(start)) {
      const label = clause.childForFieldName("value");
      for (const child of clause.namedChildren) {
        if (label !== null && child.startIndex === label.startIndex) continue;
        const flow = this.execStatement(child);
        if (flow !== "normal") {
          result = flow === "break" ? "normal" : flow;
          break run;
        }
      }
    }
    this.release(scopes.pop());
    return result;
  }

  private execDeclaration(node: SyntaxNode): void {
    const typeName = this.resolveType(node.childForFieldName("type")?.text);
    if (!isCType(typeName)) {
      throw unsupported(`Le type « ${typeName ?? "?"} »`, node);
    }
    if (node.namedChildren.some((c) => c.type === "type_qualifier" || c.type === "storage_class_specifier")) {
      throw unsupported("Les qualificatifs (const, static…)", node);
    }

    for (const declarator of node.childrenForFieldName("declarator")) {
      let target: SyntaxNode | null = declarator;
      let initializer: SyntaxNode | null = null;
      if (declarator.type === "init_declarator") {
        target = declarator.childForFieldName("declarator");
        initializer = declarator.childForFieldName("value");
      }
      let type: CType = typeName;
      while (target?.type === "pointer_declarator") {
        type = this.pointerTo(type, target);
        target = target.childForFieldName("declarator");
      }
      const sizes: (SyntaxNode | null)[] = [];
      while (target?.type === "array_declarator") {
        sizes.unshift(target.childForFieldName("size"));
        target = target.childForFieldName("declarator");
      }
      if (target?.type !== "identifier" || sizes.length > 2) throw unsupported("Cette déclaration", declarator);
      let sizeNode: SyntaxNode | null | undefined = sizes[0];
      if (sizes.length === 2) {
        const columns = sizes[1];
        if (columns === null) throw new CompileIssue("Il manque le nombre de colonnes.", declarator);
        type = `${type}[${this.checkLength(this.evalExpr(columns), declarator)}]`;
      }

      const frame = this.top;
      const name = target.text;
      const scope = frame.scopes[frame.scopes.length - 1];
      if (scope.has(name)) {
        throw new CompileIssue(`La variable « ${name} » est déjà déclarée dans ce bloc.`, target);
      }
      if (sizeNode !== undefined || isStruct(type)) {
        this.declareAggregate(frame, scope, name, type, sizeNode, initializer, declarator);
        continue;
      }
      const variable = this.allocate(frame, scope, name, type);

      if (initializer !== null) {
        variable.value = this.truncate(variable.type, this.evalTo(variable.type, initializer));
      }
      this.pending.push({
        type: "WRITE",
        target: { location: "stack", frameId: frame.id, name },
        value: this.toValue(variable),
      });
    }
  }

  // ===================================================================
  // Copie de struct
  // ===================================================================

  /** Lit toutes les cases d'une struct : variable, champ, *p, t[i] ou appel de fonction. */
  private structValue(type: CType, node: SyntaxNode): StructValue {
    const actual = this.typeOf(node);
    if (actual !== type) {
      throw new CompileIssue(`Types incompatibles : « ${type} » attendu, « ${actual} » reçu.`, node);
    }
    let inner = node;
    while (inner.type === "parenthesized_expression") inner = inner.namedChild(0) as SyntaxNode;
    if (inner.type === "call_expression") {
      const result = this.evalCall(inner);
      if (Array.isArray(result)) return result;
      throw new RuntimeFault("UNINITIALIZED_READ", "La fonction s'est terminée sans return.", node, this.line);
    }
    const object = this.locate(inner);
    return (object.fields as Variable[]).map((c) => c.value);
  }

  private copyInto(target: Variable, values: StructValue): void {
    (target.fields as Variable[]).forEach((cell, i) => {
      if (values[i] === null) cell.value = null;
      else cell.value = this.truncate(cell.type, values[i] as number);
      this.pushWrite(cell);
    });
  }

  private pushWrite(cell: Variable): void {
    this.pending.push({
      type: "WRITE",
      target:
        cell.block === undefined
          ? { location: "stack", frameId: cell.frameId, name: cell.name }
          : { location: "heap", address: cell.block, offset: cell.offset ?? 0 },
      value: this.toValue(cell),
    });
  }

  /** { 1, "Awa", 12.5 } dans les cases d'une struct ; les champs non cités valent 0. */
  private initStruct(object: Variable, items: SyntaxNode[], node: SyntaxNode): void {
    const members = object.members as Variable[];
    if (items.length > members.length) throw new CompileIssue("Trop de valeurs entre les accolades.", node);
    members.forEach((cell, i) => {
      const item = items[i];
      if (cell.fields) {
        // Un champ « char nom[20] » initialisé par "Awa".
        if (cell.rows || cell.members || (item && item.type !== "string_literal")) {
          throw unsupported("Cette initialisation d'un champ tableau", node);
        }
        this.fillChars(cell.fields, item ?? null);
      } else {
        this.write(cell, item ? this.evalTo(cell.type, item) : 0);
      }
    });
  }

  /** Déclare un tableau ou une struct sur la pile. `sizeNode === undefined` : ce n'est pas un tableau. */
  private declareAggregate(
    frame: FrameState,
    scope: Map<string, Variable>,
    name: string,
    type: CType,
    sizeNode: SyntaxNode | null | undefined,
    initializer: SyntaxNode | null,
    node: SyntaxNode,
  ): void {
    // char s[] = "abc" ou char s[10] = "abc" : les caractères sont copiés dans le tableau.
    const text =
      initializer?.type === "string_literal" && sizeNode !== undefined && type === "char" ? this.literal(initializer) : null;
    let copy: StructValue | null = null;
    if (initializer !== null && initializer.type !== "initializer_list" && text === null) {
      if (sizeNode !== undefined) throw unsupported("Initialiser un tableau sans accolades", node);
      copy = this.structValue(type, initializer); // Point b = a;  ou  Point b = creer();
      initializer = null;
    }
    const items = initializer?.namedChildren.filter((c) => c.type !== "comment") ?? [];
    let length: number | undefined;
    if (sizeNode !== undefined) {
      if (sizeNode === null && initializer === null) throw new CompileIssue("Il manque la taille du tableau.", node);
      length = this.checkLength(sizeNode === null ? (text === null ? items.length : text.length + 1) : this.evalExpr(sizeNode), node);
    }
    const base = Math.ceil(this.nextAddress / 8) * 8;
    const object = this.build(name, type, length, base, frame.id);
    // Une case de garde après un tableau : « un cran après la fin » ne tombe sur aucune autre variable.
    this.nextAddress = base + this.sizeOf(type, node) * (length === undefined ? 1 : length + 1);
    scope.set(name, object);
    this.trackMemory(object);

    if (copy !== null) {
      this.copyInto(object, copy);
      return;
    }
    if (initializer === null) {
      // Un seul événement, même pour un grand tableau.
      this.pending.push({ type: "WRITE", target: { location: "stack", frameId: frame.id, name }, value: { kind: "uninit" } });
      return;
    }
    if (length === undefined) {
      this.initStruct(object, items, initializer);
      return;
    }
    const slots = (object.rows ?? object.fields) as Variable[];
    if (text !== null) {
      this.fillChars(slots, initializer);
      return;
    }
    if (object.rows && !isStruct(type)) {
      this.initMatrix(object.rows, items, initializer);
      return;
    }
    if (items.length > slots.length) throw new CompileIssue("Trop de valeurs entre les accolades.", initializer);
    // Comme en C : les cases non citées d'une liste { ... } valent 0.
    slots.forEach((cell, i) => {
      const item = items[i];
      if (cell.members) {
        const values = item?.type === "initializer_list" ? item.namedChildren.filter((c) => c.type !== "comment") : [];
        this.initStruct(cell, values, initializer!);
      } else {
        this.write(cell, item ? this.evalTo(cell.type, item) : 0);
      }
    });
  }

  /** { {1, 2}, {3, 4} } ligne par ligne, ou { 0 } pour tout mettre à zéro. */
  private initMatrix(rows: Variable[], items: SyntaxNode[], node: SyntaxNode): void {
    if (items.length > 0 && items.every((c) => c.type === "string_literal")) {
      if (items.length > rows.length) throw new CompileIssue("Trop de chaînes pour ce tableau.", node);
      rows.forEach((row, i) => this.fillChars(row.fields as Variable[], items[i] ?? null));
      return;
    }
    const nested = items.some((c) => c.type === "initializer_list");
    const flat = nested ? [] : items;
    const all = rows.flatMap((r) => r.fields as Variable[]);
    if (flat.length > all.length || (nested && items.length > rows.length)) {
      throw new CompileIssue("Trop de valeurs entre les accolades.", node);
    }
    rows.forEach((row, i) => {
      const cells = row.fields as Variable[];
      const values = nested ? (items[i]?.namedChildren.filter((c) => c.type !== "comment") ?? []) : flat.slice(i * cells.length, (i + 1) * cells.length);
      if (values.length > cells.length) throw new CompileIssue("Trop de valeurs dans une ligne.", node);
      cells.forEach((cell, j) => this.write(cell, j < values.length ? this.evalTo(cell.type, values[j]) : 0));
    });
  }

  /** Construit une case, un tableau ou une struct à l'adresse donnée (pile ou tas). */
  private build(name: string, type: CType, length: number | undefined, address: number, frameId: number, block?: number): Variable {
    const base = { name, value: null, address, frameId, block };
    const nowhere = { startPosition: { row: this.line - 1, column: 0 } } as SyntaxNode;
    if (length !== undefined) {
      const size = this.sizeOf(type, nowhere);
      if (isArrayType(type) || isStruct(type)) {
        const rows = Array.from({ length }, (_, i) =>
          isStruct(type)
            ? this.build(`${name}[${i}]`, type, undefined, address + i * size, frameId, block)
            : this.build(`${name}[${i}]`, elementOf(type), Number(type.match(/\[(\d+)\]$/)![1]), address + i * size, frameId, block),
        );
        rows.forEach((r, i) => Object.assign(r, { group: rows, index: i }));
        return { ...base, type: `${type}[${length}]`, array: true, rows, fields: rows.flatMap((r) => r.fields!) };
      }
      const cells: Variable[] = Array.from({ length }, (_, i) => ({
        ...base, name: `${name}[${i}]`, type, address: address + i * size, index: i,
      }));
      cells.forEach((c) => (c.group = cells));
      return { ...base, type: `${type}[${length}]`, array: true, fields: cells };
    }
    if (!isStruct(type)) return { ...base, type };
    const members = this.layout(type, nowhere).fields.map((f) =>
      this.build(name === "" ? f.name : `${name}.${f.name}`, f.type, f.length, address + f.at, frameId, block),
    );
    return { ...base, type, members, fields: members.flatMap((m) => m.fields ?? [m]) };
  }

  private trackMemory(object: Variable): void {
    for (const cell of object.fields ?? [object]) this.memory.set(cell.address, cell);
    this.visitAggregates(
      object,
      (struct) => this.objects.set(struct.address, struct),
      (row) => this.rows.set(`${row.address}:${row.type}`, row),
    );
  }

  /** Parcourt les structs et les lignes (éléments qui sont eux-mêmes composés) d'une variable. */
  private visitAggregates(v: Variable, struct: (s: Variable) => void, row: (r: Variable) => void): void {
    if (v.members) struct(v);
    for (const member of v.members ?? []) this.visitAggregates(member, struct, row);
    for (const element of v.rows ?? []) {
      row(element);
      this.visitAggregates(element, struct, row);
    }
  }

  private checkLength(length: number, node: SyntaxNode): number {
    if (length < 1 || length > MAX_LENGTH) {
      throw new CompileIssue(`Taille de tableau invalide : ${length} (de 1 à ${MAX_LENGTH}).`, node);
    }
    return length;
  }

  private registerConstant(node: SyntaxNode): void {
    const name = node.childForFieldName("name")?.text;
    const raw = node.childForFieldName("value")?.text.replace(/\/\/.*|\/\*.*?\*\//g, "").trim();
    const match = raw?.match(/^\(?\s*(-?\d+)\s*\)?$/);
    if (!name || !match) throw unsupported("Un #define autre qu'une constante entière", node);
    this.constants.set(name, Number(match[1]) | 0);
  }

  /** Taille d'un champ tableau : elle doit être connue avant l'exécution. */
  private constantValue(node: SyntaxNode): number {
    if (node.type === "number_literal" || node.type === "char_literal") return this.evalExpr(node);
    const known = this.constants.get(node.text);
    if (known !== undefined) return known;
    if (node.type === "parenthesized_expression") return this.constantValue(node.namedChild(0) as SyntaxNode);
    const op = node.childForFieldName("operator")?.text;
    if (node.type === "binary_expression" && (op === "+" || op === "-" || op === "*")) {
      const l = this.constantValue(node.childForFieldName("left") as SyntaxNode);
      const r = this.constantValue(node.childForFieldName("right") as SyntaxNode);
      return this.applyOperator(op, l, r, node);
    }
    throw new CompileIssue("La taille doit être une constante.", node);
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
    const global = this.globals.scopes[0].get(name);
    if (global !== undefined) return global;
    throw new CompileIssue(`La variable « ${name} » n'est pas déclarée.`, node);
  }

  private allocate(frame: FrameState, scope: Map<string, Variable>, name: string, type: CType): Variable {
    const variable: Variable = { type, value: null, address: this.nextAddress, name, frameId: frame.id };
    this.nextAddress += type.endsWith("*") || type === "double" ? 8 : 4;
    scope.set(name, variable);
    this.memory.set(variable.address, variable);
    return variable;
  }

  /** Fin de portée : les adresses deviennent invalides (et ne sont jamais réutilisées). */
  private release(scope: Map<string, Variable> | undefined): void {
    scope?.forEach((v) => {
      this.visitAggregates(
        v,
        (struct) => this.objects.delete(struct.address),
        (row) => this.rows.delete(`${row.address}:${row.type}`),
      );
      for (const cell of v.fields ?? [v]) this.memory.delete(cell.address);
    });
  }

  private pointerTo(type: CType, node: SyntaxNode): CType {
    const result = `${type}*`;
    if (result.endsWith("***")) {
      throw unsupported("Plus de deux niveaux de pointeurs", node);
    }
    return result;
  }

  /** « lvalue » : la case mémoire désignée par x, *p, (x) ou **pp. */
  private locate(node: SyntaxNode): Variable {
    if (node.type === "identifier") return this.lookup(node.text, node);
    if (node.type === "parenthesized_expression" && node.namedChild(0) !== null) {
      return this.locate(node.namedChild(0) as SyntaxNode);
    }
    if (node.type === "field_expression") return this.field(node);
    if (node.type === "subscript_expression") return this.element(node);
    const arg = node.childForFieldName("argument");
    if (node.type !== "pointer_expression" || node.childForFieldName("operator")?.text !== "*" || arg === null) {
      throw unsupported("L'écriture ailleurs que dans une variable, une case t[i], un champ ou *p", node);
    }
    if (!this.typeOf(arg).endsWith("*")) {
      throw new CompileIssue(`« * » s'applique à un pointeur, pas à « ${arg.text} ».`, node);
    }
    // *(t + i) est exactement t[i] : mêmes contrôles de limites.
    let inner = arg;
    while (inner.type === "parenthesized_expression") inner = inner.namedChild(0) as SyntaxNode;
    const op = inner.type === "binary_expression" ? inner.childForFieldName("operator")?.text : undefined;
    const pointee = this.typeOf(arg).slice(0, -1);
    if (op === "+" || op === "-") {
      let base = inner.childForFieldName("left") as SyntaxNode;
      let index = inner.childForFieldName("right") as SyntaxNode;
      if (!isPointer(this.typeOf(base))) [base, index] = [index, base];
      if (isPointer(this.typeOf(base)) && !isPointer(this.typeOf(index))) {
        const address = this.evalExpr(base);
        const n = this.evalExpr(index);
        return this.elementAt(address, pointee, op === "-" ? -n : n, node, base.text);
      }
    }
    return this.elementAt(this.evalExpr(arg), pointee, 0, node, arg.text);
  }

  /** La case t[i] (ou p[i]). */
  private element(node: SyntaxNode): Variable {
    const arg = node.childForFieldName("argument") as SyntaxNode;
    const indexNode = node.childForFieldName("index") as SyntaxNode;
    const type = this.typeOf(arg);
    if (!isPointer(type)) throw new CompileIssue(`« ${arg.text} » n'est ni un tableau ni un pointeur.`, node);
    const address = this.evalExpr(arg);
    this.forbidPointer(indexNode);
    return this.elementAt(address, type.slice(0, -1), this.evalExpr(indexNode), node, arg.text);
  }

  /** La zone qui contient l'adresse : le tableau (ou la variable seule) et la position dedans. */
  private region(address: number, pointee: string): { cells: Variable[]; position: number } | undefined {
    const find = (at: number) =>
      isStruct(pointee)
        ? (this.rows.get(`${at}:${pointee}`) ?? this.objects.get(at))
        : isArrayType(pointee)
          ? this.rows.get(`${at}:${pointee}`)
          : this.memory.get(at);
    const here = find(address);
    if (here !== undefined) return { cells: here.group ?? [here], position: here.index ?? 0 };
    // Un pointeur « juste après la fin » d'un tableau est permis en C (mais pas sa lecture).
    const before = find(address - this.sizeOf(pointee, { startPosition: { row: this.line - 1, column: 0 } } as SyntaxNode));
    if (before?.group && before.index === before.group.length - 1) return { cells: before.group, position: before.group.length };
    return undefined;
  }

  private elementAt(address: number, pointee: string, index: number, node: SyntaxNode, name: string): Variable {
    if (address === 0) {
      throw new RuntimeFault("NULL_DEREFERENCE", `« ${name} » vaut NULL : il ne désigne aucune case.`, node, this.line);
    }
    const found = this.region(address, pointee);
    if (found === undefined) {
      throw new RuntimeFault("DANGLING_POINTER", `« ${name} » désigne une zone qui n'existe plus.`, node, this.line);
    }
    const { cells } = found;
    if (cells[0].block !== undefined) this.liveBlock(cells[0].block, node);
    const position = found.position + index;
    const cell = cells[position];
    if (cell === undefined) throw this.outside(cells, position, pointee, node);
    return cell;
  }

  private outside(cells: Variable[], position: number, pointee: string, node: SyntaxNode): RuntimeFault {
    return new RuntimeFault(
      "OUT_OF_BOUNDS",
      `« ${node.text} » vise la case n°${position} d'une zone de ${cells.length} case(s) (indices 0 à ${cells.length - 1}).`,
      node,
      this.line,
      // [début du tableau, adresse visée] : le dessin s'en sert pour montrer le débordement.
      [cells[0].address, cells[0].address + position * this.sizeOf(pointee, node)],
    );
  }

  /** p + n : avance de n éléments (pas de n octets), sans sortir du tableau. */
  private offsetPointer(address: number, n: number, pointee: string, node: SyntaxNode): number {
    if (n === 0) return address;
    if (address === 0) {
      throw new RuntimeFault("NULL_DEREFERENCE", "Calcul sur un pointeur NULL.", node, this.line);
    }
    const found = this.region(address, pointee);
    if (found === undefined) {
      throw new RuntimeFault("DANGLING_POINTER", `« ${node.text} » : la zone pointée n'existe plus.`, node, this.line);
    }
    const target = found.position + n;
    const inArray = found.cells[0].group !== undefined;
    if (!inArray || target < 0 || target > found.cells.length) throw this.outside(found.cells, target, pointee, node);
    return address + n * this.sizeOf(pointee, node);
  }

  private structAt(address: number, pointer: SyntaxNode): Variable {
    return this.elementAt(address, this.typeOf(pointer).slice(0, -1), 0, pointer, pointer.text);
  }

  private read(variable: Variable, node: SyntaxNode): number {
    if (variable.fields) throw unsupported("Copier une struct ou un tableau entier", node);
    if (variable.value === null) {
      throw new RuntimeFault(
        "UNINITIALIZED_READ",
        `La variable « ${variable.name} » est lue avant d'avoir reçu une valeur.`,
        node,
        this.line,
      );
    }
    return variable.value;
  }

  /** Valeur d'une case ; le nom d'un tableau vaut l'adresse de sa première case. */
  private valueAt(cell: Variable, node: SyntaxNode): number {
    return cell.array ? cell.address : this.read(cell, node);
  }

  private write(variable: Variable, raw: number): number {
    if (variable.fields) throw new Error("écriture dans un agrégat (bug interne)");
    if (variable.readonly) {
      throw new RuntimeFault(
        "READ_ONLY_WRITE",
        "Une chaîne écrite entre guillemets est en lecture seule : utilise un tableau, char s[] = \"...\".",
        null,
        this.line,
      );
    }
    variable.value = this.truncate(variable.type, raw);
    this.pending.push({
      type: "WRITE",
      target:
        variable.block === undefined
          ? { location: "stack", frameId: variable.frameId, name: variable.name }
          : { location: "heap", address: variable.block, offset: variable.offset ?? 0 },
      value: this.toValue(variable),
    });
    return variable.value;
  }

  /** Type statique d'une expression, juste assez précis pour les pointeurs. */
  private typeOf(node: SyntaxNode): CType | "null" {
    const field = (name: string) => node.childForFieldName(name) as SyntaxNode;
    switch (node.type) {
      case "null":
        return "null";
      case "number_literal":
        if (!/^[+-]?0[xX]/.test(node.text) && /[.eE]/.test(node.text)) return /[fF]$/.test(node.text) ? "float" : "double";
        return Number(node.text) === 0 ? "null" : "int";
      case "string_literal":
        return "char*";
      case "field_expression": {
        const { field: f } = this.fieldInfo(node);
        return f.length === undefined ? f.type : this.pointerTo(f.type, node);
      }
      case "subscript_expression": {
        const array = this.typeOf(field("argument"));
        if (!array.endsWith("*")) throw new CompileIssue(`« ${field("argument").text} » n'est ni un tableau ni un pointeur.`, node);
        return this.decay(array.slice(0, -1), node);
      }
      case "call_expression":
        {
        const name = field("function").text;
        return this.functions.get(name)?.returnType ?? (["sqrt", "pow", "fabs", "floor", "ceil"].includes(name) ? "double" : "int");
      }
      case "unary_expression":
        return field("operator").text === "!" ? "int" : this.typeOf(field("argument"));
      case "binary_expression": {
        const op = field("operator").text;
        if (!["+", "-", "*", "/"].includes(op)) return "int";
        const left = this.typeOf(field("left"));
        const right = this.typeOf(field("right"));
        if (isPointer(left)) return isPointer(right) ? "int" : left;
        if (isPointer(right)) return right;
        return this.wider(left, right);
      }
      case "cast_expression":
        return this.sizedType(field("type"));
      case "identifier":
        {
          if (node.text === "NULL") return "null";
          if (this.constants.has(node.text)) return "int";
          const type = this.lookup(node.text, node).type;
          // Un tableau utilisé dans une expression devient un pointeur vers sa première case.
          return this.decay(type, node);
        }
      case "parenthesized_expression":
        return this.typeOf(node.namedChild(0) as SyntaxNode);
      case "pointer_expression": {
        const inner = this.typeOf(field("argument"));
        if (field("operator").text === "&") return this.pointerTo(inner === "null" ? "int" : inner, node);
        if (!inner.endsWith("*")) throw new CompileIssue("« * » s'applique seulement à un pointeur.", node);
        return inner.slice(0, -1) as CType;
      }
      case "assignment_expression":
      case "update_expression":
        return this.typeOf(node.childForFieldName("left") ?? field("argument"));
      case "conditional_expression": {
        const yes = this.typeOf(field("consequence"));
        const no = this.typeOf(field("alternative"));
        return isFloat(no) ? this.wider(yes, no) : yes;
      }
      case "comma_expression":
        return this.typeOf(field("right"));
      default:
        return "int";
    }
  }

  /** Un tableau dans une expression devient un pointeur vers son premier élément. */
  private decay(type: CType, node: SyntaxNode): CType {
    return isArrayType(type) ? this.pointerTo(elementOf(type), node) : type;
  }

  /** Conversions usuelles : dès qu'un côté est réel, le calcul est réel. */
  private wider(a: string, b: string): CType {
    if (a === "double" || b === "double") return "double";
    return a === "float" || b === "float" ? "float" : "int";
  }

  private checkType(expected: CType, node: SyntaxNode): void {
    const actual = this.typeOf(node);
    const ok = isPointer(expected)
      ? actual === expected || actual === "null"
      : isStruct(expected) || isStruct(actual)
        ? actual === expected
        : !isPointer(actual);
    if (!ok) {
      const shown = actual === "null" ? "0 / NULL" : actual;
      throw new CompileIssue(`Types incompatibles : « ${expected} » attendu, « ${shown} » reçu.`, node);
    }
  }

  private forbidPointer(node: SyntaxNode): void {
    if (this.typeOf(node).endsWith("*")) throw unsupported("Le calcul sur les pointeurs", node);
  }

  /** Simule la taille des types C : int sur 32 bits, char sur 8 bits (signé). */
  private truncate(type: CType, n: number): number {
    if (type === "float") return Math.fround(n);
    if (type === "double" || type.endsWith("*")) return n;
    return type === "char" ? (n << 24) >> 24 : n | 0;
  }

  // ===================================================================
  // Structures et tas
  // ===================================================================
  /** Remplace un nom créé par typedef par le type qu'il désigne. */
  private resolveType(text: string | undefined): string | undefined {
    return text === undefined ? undefined : (this.typedefs.get(text) ?? text);
  }

  private registerTypedef(node: SyntaxNode): void {
    const typeNode = node.childForFieldName("type");
    const declarators = node.childrenForFieldName("declarator");
    if (typeNode === null || declarators.length === 0) throw unsupported("Ce typedef", node);

    let base = this.resolveType(typeNode.text);
    if (typeNode.type === "struct_specifier") {
      // struct anonyme : elle prend le nom donné par le typedef.
      const tag = typeNode.childForFieldName("name")?.text ?? declarators[0].text;
      if (typeNode.childForFieldName("body") !== null) this.registerStruct(typeNode, tag);
      base = `struct ${tag}`;
    }
    for (let d of declarators) {
      let type = base;
      while (d.type === "pointer_declarator") {
        type = this.pointerTo(type as CType, d);
        d = d.childForFieldName("declarator") as SyntaxNode;
      }
      if (d.type !== "type_identifier" && d.type !== "primitive_type") throw unsupported("Ce typedef", node);
      if (!isCType(type)) throw unsupported(`Un typedef de « ${type} »`, node);
      this.typedefs.set(d.text, type);
    }
  }

  private registerStruct(node: SyntaxNode, tag?: string): void {
    const name = tag ?? node.childForFieldName("name")?.text;
    const body = node.childForFieldName("body");
    if (!name || !body) throw unsupported("Cette struct", node);
    const fields: Field[] = [];
    this.structs.set(`struct ${name}`, fields);
    for (const item of body.namedChildren.filter((c) => c.type !== "comment")) {
      const base = this.resolveType(item.childForFieldName("type")?.text);
      if (item.type !== "field_declaration" || !isCType(base)) throw unsupported("Ce champ", item);
      for (let d of item.childrenForFieldName("declarator")) {
        let type: CType = base;
        while (d.type === "pointer_declarator") {
          type = this.pointerTo(type, d);
          d = d.childForFieldName("declarator") as SyntaxNode;
        }
        let length: number | undefined;
        const sizes: number[] = [];
        while (d.type === "array_declarator") {
          const size = d.childForFieldName("size");
          if (size === null) throw unsupported("Un champ tableau sans taille", item);
          sizes.unshift(this.checkLength(this.constantValue(size), item));
          d = d.childForFieldName("declarator") as SyntaxNode;
        }
        if (sizes.length > 2) throw unsupported("Un tableau à trois dimensions", item);
        length = sizes[0];
        if (d.type !== "field_identifier" || isStruct(type)) {
          throw unsupported("Ce champ (tableau à deux dimensions ou struct imbriquée)", item);
        }
        fields.push({ name: d.text, type: sizes.length === 2 ? `${type}[${sizes[1]}]` : type, length });
      }
    }
  }

  /** Type écrit dans sizeof(...) ou dans un cast. */
  private sizedType(node: SyntaxNode): CType {
    const text = node.text.replace(/\s*\*\s*/g, "*").replace(/\s+/g, " ").trim();
    const stars = text.match(/\**$/)?.[0] ?? "";
    return `${this.resolveType(text.slice(0, text.length - stars.length))}${stars}`;
  }

  private sizeOf(type: CType, node: SyntaxNode): number {
    if (isArrayType(type)) return this.sizeOf(elementOf(type), node) * Number(type.match(/\[(\d+)\]$/)![1]);
    if (type.endsWith("*")) return 8;
    if (type === "int") return 4;
    if (type === "char") return 1;
    if (type === "float") return 4;
    if (type === "double") return 8;
    return this.layout(type, node).size;
  }

  /** Position (en octets) de chaque champ d'une struct, avec alignement, et taille totale. */
  private layout(type: CType, node: SyntaxNode): { size: number; fields: (Field & { at: number })[] } {
    const declared = this.structs.get(type);
    if (declared === undefined) throw new CompileIssue(`Le type « ${type} » n'est pas défini.`, node);
    let size = 0;
    let align = 1;
    const fields = declared.map((f) => {
      const s = this.sizeOf(f.type, node);
      const unit = this.sizeOf(f.type.replace(/\[.*$/, ""), node);
      const at = Math.ceil(size / unit) * unit;
      size = at + s * (f.length ?? 1);
      align = Math.max(align, unit);
      return { ...f, at };
    });
    return { size: Math.ceil(size / align) * align, fields };
  }

  /** Évalue une valeur destinée à une case de type connu (nécessaire pour typer le bloc de malloc). */
  private evalTo(expected: CType, node: SyntaxNode): number {
    let inner = node;
    while (inner.type === "cast_expression" || inner.type === "parenthesized_expression") {
      inner = (inner.childForFieldName("value") ?? inner.namedChild(0)) as SyntaxNode;
    }
    if (inner.type === "call_expression" && inner.childForFieldName("function")?.text === "malloc") {
      return this.malloc(expected, inner);
    }
    this.checkType(expected, node);
    return this.evalExpr(node);
  }

  private malloc(expected: CType, node: SyntaxNode): number {
    const sizeNode = node.childForFieldName("arguments")?.namedChild(0);
    if (!expected.endsWith("*") || !sizeNode) throw new CompileIssue("malloc s'utilise avec un pointeur et une taille.", node);
    const element = expected.slice(0, -1);
    const elementSize = this.sizeOf(element, node);
    const size = this.evalExpr(sizeNode);
    const count = size / elementSize;
    if (!Number.isInteger(count) || count < 1 || count > MAX_LENGTH) {
      throw unsupported(`Une taille de ${size} octets pour des éléments « ${element} » (${elementSize} octets)`, node);
    }
    const address = this.nextHeap;
    // Un tableau garde au moins un octet libre après lui (pointeur « juste après la fin »).
    this.nextHeap += Math.ceil((count > 1 ? size + 1 : size) / 16) * 16;
    // Une struct, une case seule (« * ») ou un tableau de cases ([0], [1]...).
    const single = count === 1 && !isStruct(element);
    const object = this.build("", element, count > 1 ? count : undefined, address, 0, address);
    if (single) object.name = "*";
    const cells = object.fields ?? [object];
    cells.forEach((c, offset) => (c.offset = offset));
    this.trackMemory(object);
    const typeName = element.replace("struct ", "") + (count > 1 ? `[${count}]` : "");
    this.heap.set(address, { address, size, typeName, cells, freed: false });
    this.pending.push({ type: "ALLOC", address, size, typeName });
    return address;
  }

  private free(node: SyntaxNode, args: SyntaxNode): null {
    const arg = args.namedChild(0);
    if (arg === null || !this.typeOf(arg).endsWith("*") && this.typeOf(arg) !== "null") {
      throw new CompileIssue("free attend un pointeur.", node);
    }
    const address = this.evalExpr(arg);
    if (address === 0) return null; // free(NULL) est permis en C
    const block = this.heap.get(address);
    if (block === undefined) {
      throw new RuntimeFault("INVALID_FREE", `« ${arg.text} » ne désigne pas un bloc donné par malloc.`, node, this.line);
    }
    if (block.freed) {
      throw new RuntimeFault("DOUBLE_FREE", `Le bloc désigné par « ${arg.text} » est déjà libéré.`, node, this.line);
    }
    block.freed = true;
    this.pending.push({ type: "FREE", address });
    return null;
  }

  private liveBlock(address: number, node: SyntaxNode): Block | undefined {
    const block = this.heap.get(address);
    if (block?.freed) {
      throw new RuntimeFault("USE_AFTER_FREE", `« ${node.text} » désigne un bloc déjà libéré.`, node, this.line);
    }
    return block;
  }

  /** Pour s.champ, p->champ ou (*p).champ : la partie gauche et le champ visé. */
  private fieldInfo(node: SyntaxNode) {
    const owner = node.childForFieldName("argument") as SyntaxNode;
    const arrow = node.childForFieldName("operator")?.text === "->";
    const ownerType = this.typeOf(owner);
    const type = arrow ? (ownerType.endsWith("*") ? ownerType.slice(0, -1) : "") : ownerType;
    const fields = this.structs.get(type);
    const name = node.childForFieldName("field")?.text;
    const offset = fields?.findIndex((f) => f.name === name) ?? -1;
    if (fields === undefined || offset < 0) throw new CompileIssue(`Pas de champ « ${name} » accessible ici.`, node);
    return { owner, arrow, offset, field: fields[offset] };
  }

  private field(node: SyntaxNode): Variable {
    const { owner, arrow, offset } = this.fieldInfo(node);
    let object: Variable;
    if (arrow) {
      const address = this.evalExpr(owner);
      if (address === 0) {
        throw new RuntimeFault("NULL_DEREFERENCE", `« ${owner.text} » vaut NULL.`, node, this.line);
      }
      object = this.structAt(address, owner);
    } else {
      object = this.locate(owner);
    }
    const cell = object.members?.[offset];
    if (cell === undefined) throw new CompileIssue(`« ${owner.text} » n'est pas une struct.`, node);
    return cell;
  }

  private reportLeaks(): void {
    const lost = [...this.heap.values()].filter((b) => !b.freed);
    if (lost.length === 0) return;
    const bytes = lost.reduce((sum, b) => sum + b.size, 0);
    this.snapshots[this.snapshots.length - 1].events.push({
      type: "ERROR",
      code: "LEAK",
      message: `${lost.length} bloc(s) (${bytes} octets) jamais libéré(s).`,
      addresses: lost.map((b) => b.address),
    });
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

      case "null":
        return 0;

      case "string_literal":
        return this.intern(node);

      case "cast_expression": {
        const type = this.sizedType(node.childForFieldName("type") as SyntaxNode);
        if (!isCType(type) || isStruct(type)) throw unsupported(`La conversion en « ${type} »`, node);
        return this.truncate(type, this.evalExpr(node.childForFieldName("value") as SyntaxNode));
      }

      case "identifier":
        if (node.text === "NULL") return 0;
        {
          const constant = this.constants.get(node.text);
          return constant ?? this.valueAt(this.lookup(node.text, node), node);
        }

      case "field_expression":
        return this.valueAt(this.field(node), node);

      case "subscript_expression":
        return this.valueAt(this.element(node), node);

      case "sizeof_expression": {
        const type = node.childForFieldName("type");
        const value = node.childForFieldName("value");
        let inner = value;
        while (inner?.type === "parenthesized_expression") inner = inner.namedChild(0);
        if (inner?.type === "identifier" && !this.typedefs.has(inner.text)) {
          const array = this.lookup(inner.text, inner);
          if (array.array) {
            const items = (array.rows ?? array.fields) as Variable[];
            return this.sizeOf(items[0].type, node) * items.length;
          }
        }
        if (inner?.type === "field_expression") {
          const { field: f } = this.fieldInfo(inner);
          if (f.length !== undefined) return this.sizeOf(f.type, node) * f.length;
        }
        if (inner?.type === "subscript_expression") {
          const row = this.typeOf(inner.childForFieldName("argument") as SyntaxNode).slice(0, -1);
          if (isArrayType(row)) return this.sizeOf(row, node);
        }
        // sizeof(Pile) peut être lu par l'analyseur comme une expression entre parenthèses.
        const alias = value ? this.typedefs.get(value.text.replace(/^\(\s*|\s*\)$/g, "")) : undefined;
        return this.sizeOf(type ? this.sizedType(type) : (alias ?? (this.typeOf(value as SyntaxNode) as CType)), node);
      }

      case "pointer_expression": {
        const arg = node.childForFieldName("argument") as SyntaxNode;
        if (node.childForFieldName("operator")?.text === "&") return this.locate(arg).address;
        return this.read(this.locate(node), node);
      }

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
        if (Array.isArray(value)) throw new CompileIssue("Une struct ne peut pas être utilisée comme un nombre.", node);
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
    if (/^[+-]?(\d+\.\d*|\.\d+|\d+(?=[eE]))([eE][+-]?\d+)?[fFlL]?$/.test(text)) return parseFloat(text);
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
    if (op !== "!") this.forbidPointer(arg);
    switch (op) {
      case "-":
        return isFloat(this.typeOf(arg)) ? -this.evalExpr(arg) : -this.evalExpr(arg) | 0;
      case "+":
        return this.evalExpr(arg);
      case "!":
        return this.evalExpr(arg) === 0 ? 1 : 0;
      case "~":
        if (isFloat(this.typeOf(arg))) throw new CompileIssue("« ~ » ne s'applique pas à un réel.", node);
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

    const leftType = this.typeOf(leftNode);
    const rightType = this.typeOf(rightNode);
    if ((isPointer(leftType) || isPointer(rightType)) && !["==", "!=", "<", "<=", ">", ">="].includes(op)) {
      return this.pointerArithmetic(op, leftNode, rightNode, node);
    }
    const l = this.evalExpr(leftNode);
    const r = this.evalExpr(rightNode);
    const real = isFloat(this.typeOf(leftNode)) || isFloat(this.typeOf(rightNode));
    return this.applyOperator(op, l, r, node, real);
  }

  /** p + n, n + p, p - n et p - q. */
  private pointerArithmetic(op: string, left: SyntaxNode, right: SyntaxNode, node: SyntaxNode): number {
    const leftType = this.typeOf(left);
    const rightType = this.typeOf(right);
    const l = this.evalExpr(left);
    const r = this.evalExpr(right);
    if (op === "-" && isPointer(leftType) && leftType === rightType) {
      return (l - r) / this.sizeOf(leftType.slice(0, -1), node);
    }
    if (op === "+" && isPointer(rightType) && !isPointer(leftType)) return this.offsetPointer(r, l, rightType.slice(0, -1), node);
    if ((op === "+" || op === "-") && isPointer(leftType) && !isPointer(rightType)) {
      return this.offsetPointer(l, op === "-" ? -r : r, leftType.slice(0, -1), node);
    }
    throw unsupported("Le calcul sur les pointeurs avec cet opérateur", node);
  }

  private applyOperator(op: string, l: number, r: number, node: SyntaxNode, real = false): number {
    if (real) {
      // Comme en C (IEEE 754), diviser un réel par zéro donne « inf », sans arrêter le programme.
      if (op === "+") return l + r;
      if (op === "-") return l - r;
      if (op === "*") return l * r;
      if (op === "/") return l / r;
      if (["%", "&", "|", "^", "<<", ">>"].includes(op)) {
        throw new CompileIssue(`« ${op} » ne s'applique qu'aux entiers.`, node);
      }
    }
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
    if (arg === null || op === null) throw unsupported("Cet incrément/décrément", node);
    const type = this.typeOf(arg);
    const variable = this.locate(arg);
    const old = this.read(variable, arg);
    const step = op.text === "++" ? 1 : -1;
    const updated = this.write(variable, isPointer(type) ? this.offsetPointer(old, step, type.slice(0, -1), node) : old + step);
    const isPrefix = op.startIndex < arg.startIndex;
    return isPrefix ? updated : old;
  }

  private evalAssignment(node: SyntaxNode): number {
    const left = node.childForFieldName("left");
    const right = node.childForFieldName("right");
    const op = node.childForFieldName("operator")?.text;
    if (left === null || right === null || op === undefined) throw unsupported("Cette affectation", node);
    if (op === "=") {
      const type = this.typeOf(left);
      if (isStruct(type)) {
        const values = this.structValue(type, right);
        this.copyInto(this.locate(left), values);
        return 0;
      }
      // La valeur (à droite) est calculée avant de choisir la case.
      const value = this.evalTo(this.typeOf(left), right);
      const cell = this.locate(left);
      if (cell.fields) throw unsupported("Affecter un tableau ou une struct entière", node);
      return this.write(cell, value);
    }
    // Affectations composées : +=, -=, *=, /=, %=, &=, |=, ^=, <<=, >>=
    this.forbidPointer(right);
    const leftType = this.typeOf(left);
    const variable = this.locate(left);
    if (isPointer(leftType)) {
      if (op !== "+=" && op !== "-=") throw unsupported(`« ${op} » sur un pointeur`, node);
      const n = this.evalExpr(right) * (op === "+=" ? 1 : -1);
      return this.write(variable, this.offsetPointer(this.read(variable, left), n, leftType.slice(0, -1), node));
    }
    const current = this.read(variable, left);
    const real = isFloat(this.typeOf(left)) || isFloat(this.typeOf(right));
    return this.write(variable, this.applyOperator(op.slice(0, -1), current, this.evalExpr(right), node, real));
  }

  // ===================================================================
  // Appels de fonctions et printf
  // ===================================================================

  /** Renvoie la valeur de l'appel, ou null si la fonction ne renvoie rien. */
  private evalCall(node: SyntaxNode): Result {
    const fn = node.childForFieldName("function");
    const args = node.childForFieldName("arguments");
    if (fn === null || args === null || fn.type !== "identifier") throw unsupported("Cet appel", node);
    if (fn.text === "printf") return this.printf(node, args);
    if (fn.text === "scanf") return this.scanf(node, args);
    // Une fonction de l'étudiant qui porte le même nom qu'une fonction standard reste prioritaire.
    if (!this.functions.has(fn.text)) {
      const result = this.library(fn.text, node, args.namedChildren.filter((c) => c.type !== "comment"));
      if (result !== undefined) return result;
    }
    if (fn.text === "free") return this.free(node, args);
    if (fn.text === "malloc") throw unsupported("malloc sans pointeur pour recevoir le bloc", node);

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
    const values = argNodes.map((arg, i) => {
      const type = callee.params[i].type;
      return isStruct(type) ? this.structValue(type, arg) : this.evalTo(type, arg);
    });
    return this.invoke(callee, values, node.startPosition.row + 1);
  }

  private printf(node: SyntaxNode, args: SyntaxNode): number {
    const argNodes = args.namedChildren.filter((c) => c.type !== "comment");
    const formatNode = argNodes[0];
    if (formatNode === undefined || formatNode.type !== "string_literal") {
      throw unsupported("printf avec un format qui n'est pas une chaîne littérale", node);
    }
    const format = this.literal(formatNode);

    let next = 1;
    const specifier = /%([-0+ ]*)(\d*)(?:\.(\d+))?(?:ll|l)?([a-zA-Z%])/g;
    const text = format.replace(specifier, (_all, flags: string, width: string, precision: string | undefined, conv: string) => {
      if (conv === "%") return "%";
      const arg = argNodes[next++];
      if (arg === undefined) throw new CompileIssue("printf : il manque un argument pour le format.", node);
      let out: string;
      if (conv === "s") {
        out = this.readString(arg);
        if (precision !== undefined) out = out.slice(0, Number(precision));
      } else {
        const real = isFloat(this.typeOf(arg));
        const value = this.evalExpr(arg);
        if ("diuxc".includes(conv) && real) throw new CompileIssue(`printf : « %${conv} » attend un entier, utilise %f pour « ${arg.text} ».`, arg);
        if ("fge".includes(conv) && !real) throw new CompileIssue(`printf : « %${conv} » attend un réel, « ${arg.text} » est un entier.`, arg);
        out = this.formatNumber(conv, value, precision, node);
        if (flags.includes("+") && value >= 0 && "dif".includes(conv)) out = `+${out}`;
      }
      const size = width === "" ? 0 : Number(width);
      if (out.length >= size) return out;
      if (flags.includes("-")) return out.padEnd(size, " ");
      return out.padStart(size, flags.includes("0") && conv !== "s" && conv !== "c" ? "0" : " ");
    });

    this.stdout.push(text);
    this.pending.push({ type: "STDOUT", text });
    return text.length;
  }

  private formatNumber(conv: string, value: number, precision: string | undefined, node: SyntaxNode): string {
    switch (conv) {
      case "d":
      case "i":
        return String(value | 0);
      case "u":
        return String(value >>> 0);
      case "x":
        return (value >>> 0).toString(16);
      case "c":
        return String.fromCharCode(value & 0xff);
      case "f":
        return Number.isFinite(value) ? value.toFixed(Math.min(Number(precision ?? 6), 20)) : String(value).replace("Infinity", "inf");
      case "g":
        return String(Number(value.toPrecision(6)));
      default:
        throw unsupported(`Le format « %${conv} »`, node);
    }
  }

  // ===================================================================
  // Chaînes de caractères
  // ===================================================================
  private literal(node: SyntaxNode): string {
    return this.decodeEscapes(node.text.slice(1, -1), node);
  }

  /** Une chaîne littérale vit dans la zone globale, en lecture seule. */
  private intern(node: SyntaxNode): number {
    const text = this.literal(node);
    const name = JSON.stringify(text);
    const scope = this.globals.scopes[0];
    const known = scope.get(name);
    if (known !== undefined) return known.address;
    const address = Math.ceil(this.nextAddress / 8) * 8;
    const object = this.build(name, "char", text.length + 1, address, 0);
    this.nextAddress = address + text.length + 2;
    object.fields!.forEach((c, i) => Object.assign(c, { value: i < text.length ? text.charCodeAt(i) : 0, readonly: true }));
    scope.set(name, object);
    this.trackMemory(object);
    return address;
  }

  private fillChars(cells: Variable[], literal: SyntaxNode | null): void {
    const text = literal === null ? "" : this.literal(literal);
    if (text.length > cells.length) throw new CompileIssue("La chaîne est plus longue que le tableau.", literal!);
    cells.forEach((cell, i) => this.write(cell, i < text.length ? text.charCodeAt(i) : 0));
  }

  /** Les cases à partir d'une adresse : la fin du tableau qui la contient. */
  private cellsFrom(address: number, node: SyntaxNode): { cells: Variable[]; start: number } {
    if (address === 0) throw new RuntimeFault("NULL_DEREFERENCE", `« ${node.text} » vaut NULL.`, node, this.line);
    const first = this.memory.get(address);
    if (first === undefined) {
      const last = this.memory.get(address - 1) ?? this.memory.get(address - 4);
      if (last?.group && last.index === last.group.length - 1) throw this.overflow(last.group, `« ${node.text} » vise après la fin du tableau.`, node);
      throw new RuntimeFault("DANGLING_POINTER", `« ${node.text} » désigne une zone qui n'existe plus.`, node, this.line);
    }
    if (first.block !== undefined) this.liveBlock(first.block, node);
    return { cells: first.group ?? [first], start: first.index ?? 0 };
  }

  private overflow(cells: Variable[], what: string, node: SyntaxNode): RuntimeFault {
    const start = cells[0].address;
    return new RuntimeFault("OUT_OF_BOUNDS", what, node, this.line, [start, start + cells.length]);
  }

  private stringAt(address: number, node: SyntaxNode): string {
    const { cells, start } = this.cellsFrom(address, node);
    let text = "";
    for (let i = start; i < cells.length; i++) {
      this.tick(node);
      const code = this.read(cells[i], node);
      if (code === 0) return text;
      text += String.fromCharCode(code & 0xff);
    }
    throw this.overflow(cells, `« ${node.text} » n'a pas de '\\0' final : la lecture sort du tableau.`, node);
  }

  private writeString(address: number, text: string, node: SyntaxNode): void {
    const { cells, start } = this.cellsFrom(address, node);
    for (let i = 0; i <= text.length; i++) {
      const cell = cells[start + i];
      if (cell === undefined) {
        throw this.overflow(cells, `${text.length + 1} caractères (avec '\\0') ne tiennent pas dans « ${node.text} ».`, node);
      }
      this.write(cell, i < text.length ? text.charCodeAt(i) : 0);
    }
  }

  private readString(node: SyntaxNode): string {
    if (node.type === "string_literal") return this.literal(node);
    if (this.typeOf(node) !== "char*") throw new CompileIssue(`« ${node.text} » n'est pas une chaîne de caractères.`, node);
    return this.stringAt(this.evalExpr(node), node);
  }

  /** Fonctions de la bibliothèque standard. undefined : le nom n'en fait pas partie. */
  private library(name: string, node: SyntaxNode, args: SyntaxNode[]): number | null | undefined {
    const need = (n: number) => {
      if (args.length !== n) throw new CompileIssue(`« ${name} » attend ${n} argument(s).`, node);
    };
    const num = (i: number) => this.evalExpr(args[i]);
    switch (name) {
      case "sqrt": need(1); return Math.sqrt(num(0));
      case "fabs": need(1); return Math.abs(num(0));
      case "floor": need(1); return Math.floor(num(0));
      case "ceil": need(1); return Math.ceil(num(0));
      case "pow": need(2); return Math.pow(num(0), num(1));
      case "abs": need(1); return Math.abs(num(0)) | 0;
      case "strlen": need(1); return this.readString(args[0]).length;
      case "strcmp": {
        need(2);
        const a = this.readString(args[0]);
        const b = this.readString(args[1]);
        return a === b ? 0 : a < b ? -1 : 1;
      }
      case "strcpy":
      case "strcat": {
        need(2);
        const source = this.readString(args[1]);
        const address = num(0);
        const before = name === "strcat" ? this.stringAt(address, args[0]) : "";
        this.writeString(address, before + source, args[0]);
        return address;
      }
      case "getchar":
        need(0);
        this.requireInput(node);
        return this.consume(this.input[this.inputPos], node).charCodeAt(0);
      case "fgets": {
        need(3);
        const address = num(0);
        const size = num(1);
        this.requireInput(node);
        const rest = this.input.slice(this.inputPos);
        const line = rest.slice(0, rest.indexOf("\n") + 1 || rest.length).slice(0, Math.max(0, size - 1));
        this.writeString(address, line, args[0]);
        this.consume(line, node);
        return address;
      }
      case "fflush": {
        // fflush(stdin) : usage courant en TD pour jeter la fin de la ligne saisie.
        if (args[0]?.text === "stdin" && this.inputPos < this.input.length) {
          const end = this.input.indexOf("\n", this.inputPos);
          this.inputPos = end < 0 ? this.input.length : end + 1;
        }
        return 0;
      }
      default:
        return undefined;
    }
  }

  // ===================================================================
  // Saisie au clavier
  // ===================================================================
  private requireInput(node: SyntaxNode): void {
    if (this.inputPos >= this.input.length) throw new NeedInput(node.startPosition.row + 1);
  }

  /** Avance dans la saisie ; la ligne tapée apparaît alors à la console, comme dans un terminal. */
  private consume(text: string, node: SyntaxNode): string {
    this.tick(node);
    this.inputPos += text.length;
    if (this.inputPos > this.echoed) {
      const end = this.input.indexOf("\n", this.inputPos - 1);
      const upTo = end < 0 ? this.input.length : end + 1;
      this.stdout.push(this.input.slice(this.echoed, upTo));
      this.echoed = upTo;
    }
    return text;
  }

  private skipSpaces(node: SyntaxNode): void {
    const spaces = /^\s*/.exec(this.input.slice(this.inputPos))![0];
    if (spaces !== "") this.consume(spaces, node);
  }

  private scanf(node: SyntaxNode, args: SyntaxNode): number {
    const argNodes = args.namedChildren.filter((c) => c.type !== "comment");
    const formatNode = argNodes[0];
    if (formatNode === undefined || formatNode.type !== "string_literal") {
      throw unsupported("scanf avec un format qui n'est pas une chaîne littérale", node);
    }
    const parts = this.literal(formatNode).match(/%%|%\d*(?:l?[dif]|c|s|u|\[\^[^\]]*\])|\s+|[^%\s]+|%./g) ?? [];
    let next = 1;
    let count = 0;
    for (const part of parts) {
      if (/^\s+$/.test(part)) {
        this.skipSpaces(node);
        continue;
      }
      if (!part.startsWith("%") || part === "%%") {
        const expected = part === "%%" ? "%" : part;
        this.requireInput(node);
        if (!this.input.startsWith(expected, this.inputPos)) return count;
        this.consume(expected, node);
        continue;
      }
      const match = /^%(\d*)(l?[dif]|c|s|u|\[[\s\S]*\])$/.exec(part);
      if (match === null) throw unsupported(`Le format « ${part} » de scanf`, node);
      const [, width, conv] = match;
      const arg = argNodes[next++];
      if (arg === undefined) throw new CompileIssue("scanf : il manque une variable pour le format.", node);
      const isText = conv === "s" || conv.startsWith("[");
      const wanted = isText || conv === "c" ? "char*" : conv === "f" ? "float*" : conv === "lf" ? "double*" : "int*";
      const actual = this.typeOf(arg);
      if (actual !== wanted) {
        const hint = actual.endsWith("*")
          ? `« %${conv} » attend « ${wanted} » mais « ${arg.text} » est « ${actual} ».`
          : `il manque sans doute le & : écris &${arg.text}.`;
        throw new CompileIssue(`scanf : ${hint}`, arg);
      }
      const address = this.evalExpr(arg);
      if (conv !== "c" && !conv.startsWith("[")) this.skipSpaces(node);
      this.requireInput(node);
      const rest = this.input.slice(this.inputPos, width === "" ? undefined : this.inputPos + Number(width));
      let pattern: RegExp;
      if (conv === "c") pattern = /^[\s\S]/;
      else if (conv === "s") pattern = /^\S+/;
      else if (conv.startsWith("[")) pattern = new RegExp(`^[^${conv.slice(2, -1).replace(/[\\\]^-]/g, "\\$&")}]+`);
      else if (conv.endsWith("f")) pattern = /^[+-]?(\d+(\.\d*)?|\.\d+)([eE][+-]?\d+)?/;
      else pattern = /^[+-]?\d+/;
      const read = pattern.exec(rest)?.[0];
      if (read === undefined) return count; // saisie du mauvais type : la variable n'est pas modifiée
      this.consume(read, node);
      if (isText) this.writeString(address, read, arg);
      else {
        const { cells, start } = this.cellsFrom(address, arg);
        this.write(cells[start], conv === "c" ? read.charCodeAt(0) : Number(read));
      }
      this.pending.push({ type: "INPUT", text: read });
      count++;
    }
    return count;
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