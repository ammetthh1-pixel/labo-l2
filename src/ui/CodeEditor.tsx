import { useEffect, useRef } from "react";
import { basicSetup } from "codemirror";
import { EditorState, RangeSetBuilder, StateEffect, StateField, type Text } from "@codemirror/state";
import { Decoration, EditorView, type DecorationSet } from "@codemirror/view";
import { cpp } from "@codemirror/lang-cpp";
import { oneDark } from "@codemirror/theme-one-dark";

type Marks = { active: number | null; paused: number[]; error: number | null };

const setMarks = StateEffect.define<Marks>();

const lineDeco = (cls: string) => Decoration.line({ class: cls });

function buildMarks(doc: Text, marks: Marks): DecorationSet {
  // Un seul repère par ligne (priorité : erreur > ligne active > ligne en pause).
  const classes = new Map<number, string>();
  for (const n of marks.paused) classes.set(n, "mark-paused");
  if (marks.active !== null) classes.set(marks.active, "mark-active");
  if (marks.error !== null) classes.set(marks.error, "mark-error");

  const builder = new RangeSetBuilder<Decoration>();
  [...classes.entries()]
    .filter(([n]) => n >= 1 && n <= doc.lines)
    .sort((a, b) => a[0] - b[0])
    .forEach(([n, cls]) => builder.add(doc.line(n).from, doc.line(n).from, lineDeco(cls)));
  return builder.finish();
}

const marksField = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update(value, tr) {
    for (const effect of tr.effects) {
      if (effect.is(setMarks)) return buildMarks(tr.state.doc, effect.value);
    }
    return value.map(tr.changes);
  },
  provide: (field) => EditorView.decorations.from(field),
});

const baseTheme = EditorView.theme({
  "&": { height: "100%", fontSize: "14px" },
  ".cm-scroller": { fontFamily: "ui-monospace, Menlo, Consolas, monospace", overflow: "auto" },
});

type Props = {
  value: string;
  onChange: (value: string) => void;
  activeLine: number | null;
  pausedLines: number[];
  errorLine: number | null;
};

export function CodeEditor({ value, onChange, activeLine, pausedLines, errorLine }: Props) {
  const host = useRef<HTMLDivElement>(null);
  const view = useRef<EditorView | null>(null);
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;

  // Création unique de l'éditeur.
  useEffect(() => {
    if (host.current === null) return;
    const dark = window.matchMedia("(prefers-color-scheme: dark)").matches;
    const editor = new EditorView({
      parent: host.current,
      state: EditorState.create({
        doc: value,
        extensions: [
          basicSetup,
          cpp(),
          baseTheme,
          dark ? oneDark : [],
          marksField,
          EditorView.updateListener.of((update) => {
            if (update.docChanged) onChangeRef.current(update.state.doc.toString());
          }),
        ],
      }),
    });
    view.current = editor;
    return () => {
      editor.destroy();
      view.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- création unique volontaire
  }, []);

  // Le texte change depuis l'extérieur (ex. : choix d'un exemple).
  useEffect(() => {
    const editor = view.current;
    if (editor !== null && editor.state.doc.toString() !== value) {
      editor.dispatch({ changes: { from: 0, to: editor.state.doc.length, insert: value } });
    }
  }, [value]);

  // Surlignage des lignes (courante, en pause, en erreur).
  const pausedKey = pausedLines.join(",");
  useEffect(() => {
    const editor = view.current;
    if (editor === null) return;
    const effects: StateEffect<unknown>[] = [
      setMarks.of({ active: activeLine, paused: pausedKey === "" ? [] : pausedKey.split(",").map(Number), error: errorLine }),
    ];
    const target = errorLine ?? activeLine;
    if (target !== null && target >= 1 && target <= editor.state.doc.lines) {
      effects.push(EditorView.scrollIntoView(editor.state.doc.line(target).from, { y: "nearest" }));
    }
    editor.dispatch({ effects });
  }, [activeLine, pausedKey, errorLine]);

  return <div className="editor" ref={host} aria-label="Éditeur de code C" />;
}