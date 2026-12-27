import { lazy, Suspense, useEffect, useMemo, useReducer, useState } from "react";
import { ErrorBoundary } from "./ui/ErrorBoundary";
import { MemoryPanel } from "./ui/MemoryPanel";
import { GraphPanel } from "./ui/GraphPanel";
import { Controls } from "./ui/Controls";
import { CallStackPanel, ConsolePanel, EventsPanel } from "./ui/Panels";
import { EXAMPLES } from "./ui/examples";
import { initialPlayer, playerReducer } from "./ui/player";
import { loadCode, saveCode } from "./ui/storage";
import { useRunner } from "./ui/useRunner";

// L'éditeur est le plus gros morceau : la page s'affiche sans l'attendre.
const CodeEditor = lazy(() => import("./ui/CodeEditor").then((m) => ({ default: m.CodeEditor })));

export function App() {
  const [code, setCode] = useState<string>(() => loadCode() ?? EXAMPLES[0].code);
  const runner = useRunner();
  const [player, dispatch] = useReducer(playerReducer, initialPlayer);
  const [playing, setPlaying] = useState(false);
  const [speed, setSpeed] = useState(600);

  // Sauvegarde automatique du code (en attendant les comptes utilisateurs).
  useEffect(() => saveCode(code), [code]);

  // Nouvelle trace : on repart du premier pas, sans lecture automatique.
  useEffect(() => {
    setPlaying(false);
    dispatch({ type: "reset", last: runner.trace === null ? -1 : runner.trace.snapshots.length - 1 });
  }, [runner.trace]);

  // Lecture automatique : un pas à chaque tic, arrêt à la fin.
  useEffect(() => {
    if (!playing) return;
    if (player.step >= player.last) {
      setPlaying(false);
      return;
    }
    const timer = setTimeout(() => dispatch({ type: "next" }), speed);
    return () => clearTimeout(timer);
  }, [playing, player.step, player.last, speed]);

  const snapshots = runner.trace?.snapshots ?? [];
  const snapshot = snapshots[player.step];
  const previous = player.step > 0 ? snapshots[player.step - 1] : undefined;
  const stale = runner.ranSource !== null && runner.ranSource !== code;

  const pausedLines = useMemo(
    () => (snapshot === undefined ? [] : snapshot.stack.slice(0, -1).map((f) => f.line)),
    [snapshot],
  );
  const firstDiagnostic = runner.diagnostics[0];

  return (
    <div className="app">
      <header>
        <h1>Laboratoire C</h1>
        <p className="muted">Écris un programme, exécute-le, puis avance pas à pas pour voir ce qui se passe.</p>
      </header>

      <div className="layout">
        <section className="left">
          <div className="toolbar">
            <select
              aria-label="Choisir un exemple"
              value=""
              onChange={(e) => {
                const example = EXAMPLES.find((x) => x.id === e.target.value);
                if (example) setCode(example.code);
              }}
            >
              <option value="" disabled>
                Charger un exemple…
              </option>
              {EXAMPLES.map((example) => (
                <option key={example.id} value={example.id}>
                  {example.title}
                </option>
              ))}
            </select>
            <button className="primary" onClick={() => void runner.run(code)} disabled={runner.status === "running"}>
              {runner.status === "running" ? "Exécution…" : "▶ Exécuter"}
            </button>
          </div>

          <ErrorBoundary>
            <Suspense fallback={<div className="editor loading">Chargement de l'éditeur…</div>}>
            <CodeEditor
              value={code}
              onChange={setCode}
              activeLine={snapshot?.line ?? null}
              pausedLines={pausedLines}
              errorLine={stale ? null : (firstDiagnostic?.line ?? null)}
            />
            </Suspense>
          </ErrorBoundary>

          {runner.diagnostics.length > 0 ? (
            <div className="banner banner-error" role="alert">
              <strong>Le programme ne peut pas être exécuté :</strong>
              <ul>
                {runner.diagnostics.map((d, i) => (
                  <li key={i}>
                    ligne {d.line} : {d.message}
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
          {stale && runner.trace !== null ? (
            <div className="banner">Le code a changé depuis la dernière exécution : relance « Exécuter ».</div>
          ) : null}

          {runner.trace !== null ? (
            <Controls
              player={player}
              playing={playing}
              speed={speed}
              dispatch={dispatch}
              onTogglePlay={() => setPlaying((p) => !p)}
              onSpeed={setSpeed}
            />
          ) : null}
        </section>

        <section className="right">
          {snapshot === undefined ? (
            <div className="panel empty">
              <h2>Prêt</h2>
              <p>
                Clique sur <strong>▶ Exécuter</strong>. Tu pourras ensuite avancer ligne par ligne et observer la pile
                d'appels, les variables et la console.
              </p>
              <p className="muted">
                Disponible : fonctions et récursivité, pointeurs, <code>struct</code>, <code>malloc</code>, tableaux, arbres
                et graphes. Pas encore : <code>float</code>, <code>switch</code>, <code>scanf</code>, chaînes de caractères
                modifiables.
              </p>
            </div>
          ) : (
            <>
              <EventsPanel snapshot={snapshot} total={snapshots.length} />
              <CallStackPanel snapshot={snapshot} previous={previous} />
              <GraphPanel snapshot={snapshot} history={snapshots.slice(0, player.step + 1)} />
              <MemoryPanel snapshot={snapshot} />
              <ConsolePanel snapshot={snapshot} />
            </>
          )}
        </section>
      </div>
    </div>
  );
}