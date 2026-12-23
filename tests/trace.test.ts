import { describe, it, expect } from "vitest";
import type {
  Frame,
  HeapBlock,
  Snapshot,
  Trace,
  TraceEvent,
  Value,
} from "../src/trace/trace";

/*
Programme C de référence :

1  struct Node { int val; struct Node *next; };
2  int main() {
3      struct Node *a = malloc(sizeof(struct Node));
4      a->val = 3;
5      a->next = NULL;
6      free(a);
7      return 0;
8  }
*/

// ---------- Petits constructeurs pour garder les traces lisibles ----------
const uninit: Value = { kind: "uninit" };
const int = (value: number): Value => ({ kind: "int", value });
const ptr = (address: number | null): Value => ({ kind: "pointer", address });

const mainFrame = (a: Value, line: number): Frame => ({
  id: 1,
  name: "main",
  variables: { a },
  line,
});

const node = (val: Value, next: Value, freed = false): HeapBlock => ({
  address: 1000,
  size: 16,
  typeName: "Node",
  cells: [
    { name: "val", value: val },
    { name: "next", value: next },
  ],
  freed,
});

// ---------- Les 4 premiers pas, communs aux deux programmes ----------
function commonSteps(): Snapshot[] {
  return [
    {
      step: 0,
      line: 2,
      events: [{ type: "CALL", functionName: "main", frameId: 1 }],
      stack: [mainFrame(uninit, 2)],
      heap: [],
      stdout: [],
    },
    {
      step: 1,
      line: 3,
      events: [
        { type: "ALLOC", address: 1000, size: 16, typeName: "Node" },
        {
          type: "WRITE",
          target: { location: "stack", frameId: 1, name: "a" },
          value: ptr(1000),
        },
      ],
      stack: [mainFrame(ptr(1000), 3)],
      heap: [node(uninit, uninit)],
      stdout: [],
    },
    {
      step: 2,
      line: 4,
      events: [
        {
          type: "WRITE",
          target: { location: "heap", address: 1000, offset: 0 },
          value: int(3),
        },
      ],
      stack: [mainFrame(ptr(1000), 4)],
      heap: [node(int(3), uninit)],
      stdout: [],
    },
    {
      step: 3,
      line: 5,
      events: [
        {
          type: "WRITE",
          target: { location: "heap", address: 1000, offset: 1 },
          value: ptr(null),
        },
      ],
      stack: [mainFrame(ptr(1000), 5)],
      heap: [node(int(3), ptr(null))],
      stdout: [],
    },
  ];
}

// ---------- Trace 1 : programme correct (avec free) ----------
const correctTrace: Trace = {
  snapshots: [
    ...commonSteps(),
    {
      step: 4,
      line: 6,
      events: [{ type: "FREE", address: 1000 }],
      stack: [mainFrame(ptr(1000), 6)],
      heap: [node(int(3), ptr(null), true)],
      stdout: [],
    },
    {
      step: 5,
      line: 7,
      events: [
        { type: "RETURN", functionName: "main", frameId: 1, returnValue: int(0) },
      ],
      stack: [],
      heap: [node(int(3), ptr(null), true)],
      stdout: [],
    },
  ],
};

// ---------- Trace 2 : même programme SANS la ligne 6 (fuite mémoire) ----------
const leakTrace: Trace = {
  snapshots: [
    ...commonSteps(),
    {
      step: 4,
      line: 7,
      events: [
        { type: "RETURN", functionName: "main", frameId: 1, returnValue: int(0) },
        {
          type: "ERROR",
          code: "LEAK",
          message: "1 bloc (16 octets) n'a jamais été libéré.",
          addresses: [1000],
        },
      ],
      stack: [],
      heap: [node(int(3), ptr(null))],
      stdout: [],
    },
  ],
};

// ---------- Utilitaires que le futur moteur devra respecter ----------
const allEvents = (t: Trace): TraceEvent[] => t.snapshots.flatMap((s) => s.events);

const leakedAddresses = (t: Trace): number[] => {
  const last = t.snapshots[t.snapshots.length - 1];
  return last.heap.filter((b) => !b.freed).map((b) => b.address);
};

// ---------- Tests ----------
describe("traces de référence", () => {
  it("numérote les pas de façon continue à partir de 0", () => {
    for (const t of [correctTrace, leakTrace]) {
      t.snapshots.forEach((s, i) => expect(s.step).toBe(i));
    }
  });

  it("programme correct : aucune erreur et aucun bloc non libéré", () => {
    expect(allEvents(correctTrace).some((e) => e.type === "ERROR")).toBe(false);
    expect(leakedAddresses(correctTrace)).toEqual([]);
  });

  it("programme sans free : se termine par une erreur LEAK sur 1000", () => {
    const last = leakTrace.snapshots[leakTrace.snapshots.length - 1];
    const err = last.events.find((e) => e.type === "ERROR");
    expect(err).toMatchObject({ code: "LEAK", addresses: [1000] });
    expect(leakedAddresses(leakTrace)).toEqual([1000]);
  });

  it("la pile est vide après le RETURN de main", () => {
    for (const t of [correctTrace, leakTrace]) {
      expect(t.snapshots[t.snapshots.length - 1].stack).toEqual([]);
    }
  });

  it("une trace est du JSON pur (sérialisable sans perte)", () => {
    expect(JSON.parse(JSON.stringify(leakTrace))).toEqual(leakTrace);
  });
});