import { useState } from "react";
import type { Snapshot, Value } from "../trace/trace";
import { groupArrays, isArray } from "./arrays";
import { changedVariables, describeEvent, errorTitle, formatValue } from "./describe";

type StepProps = { snapshot: Snapshot; previous: Snapshot | undefined };

/** Un tableau de char se lit comme une chaîne, jusqu'au premier '\0'. */
function asText(values: Value[]): string {
  const text = values.map((v) => (v.kind === "char" ? v.value : "")).join("");
  const end = text.indexOf("\0");
  return JSON.stringify(end < 0 ? text : text.slice(0, end));
}

/** « Ce qui vient de se passer » : une phrase par événement du pas courant. */
export function EventsPanel({
  snapshot,
  total,
}: {
  snapshot: Snapshot;
  total: number;
}) {
  const failed = snapshot.events.some((e) => e.type === "ERROR");
  return (
    <section className="panel" aria-label="Ce qui se passe">
      <h2>
        Pas {snapshot.step + 1} / {total} <span className="muted">· ligne {snapshot.line}</span>
      </h2>
      {snapshot.events.length === 0 ? (
        <p className="muted">Évaluation de la ligne {snapshot.line} (aucune mémoire modifiée).</p>
      ) : (
        <ul className="events">
          {snapshot.events.map((event, i) => (
            <li key={i} className={event.type === "ERROR" ? "event-error" : undefined}>
              {event.type === "ERROR" ? <strong>{errorTitle(event.code)}.</strong> : null}{" "}
              {event.type === "ERROR" ? event.message : describeEvent(event)}
            </li>
          ))}
        </ul>
      )}
      {failed ? <p className="muted">Le programme s'arrête ici.</p> : null}
    </section>
  );
}

/** La pile d'appels : la fonction en cours est tout en haut. */
export function CallStackPanel({ snapshot, previous }: StepProps) {
  const changed = changedVariables(previous, snapshot);
  // Les globales sont affichées sous la pile (cadre n°0).
  const frames = [...[...snapshot.stack].reverse(), ...(snapshot.globals ? [snapshot.globals] : [])];
  const names = new Map<number, string>();
  for (const f of frames) {
    for (const [name, address] of Object.entries(f.addresses ?? {})) names.set(address, `${name} de ${f.name}()`);
  }
  for (const b of snapshot.heap) {
    for (const c of b.cells) if (c.address !== undefined) names.set(c.address, `case ${c.name} d'un bloc ${b.typeName}`);
  }
  for (const b of snapshot.heap) names.set(b.address, `bloc ${b.typeName}${b.freed ? " libéré" : ""}`);
  return (
    <section className="panel" aria-label="Pile d'appels">
      <h2>Pile d'appels</h2>
      {frames.length === 0 ? (
        <p className="muted">Le programme est terminé : plus aucun cadre sur la pile.</p>
      ) : (
        <div className="frames">
          {frames.map((frame, index) => (
            <div key={frame.id} className={index === 0 && frame.id !== 0 ? "frame frame-top" : "frame"}>
              <div className="frame-head">
                <strong>{frame.id === 0 ? "variables globales" : `${frame.name}()`}</strong>
                <span className="muted">
                  {frame.id === 0 ? "hors de la pile" : `cadre n°${frame.id} · ${index === 0 ? "en cours" : `en pause, ligne ${frame.line}`}`}
                </span>
              </div>
              {Object.keys(frame.variables).length === 0 ? (
                <p className="muted small">aucune variable</p>
              ) : (
                <table>
                  <tbody>
                    {groupArrays(Object.entries(frame.variables).map(([name, value]) => ({ name, value }))).map((entry) => {
                      const cells = isArray(entry) ? entry.cells : [entry];
                      const isChanged = cells.some((c) => changed.has(`${frame.id}:${c.name}`));
                      const address = frame.addresses?.[cells[0].name];
                      return (
                        <tr key={entry.name} className={isChanged ? "changed" : undefined}>
                          <th scope="row">{isArray(entry) && !entry.name.endsWith("]") ? `${entry.name}[${cells.length}]` : entry.name}</th>
                          <td>
                            {isArray(entry) ? (
                              cells.every((c) => c.value.kind === "char") ? (
                                asText(cells.map((c) => c.value))
                              ) : (
                                `{ ${cells.slice(0, 12).map((c) => formatValue(c.value)).join(", ")}${cells.length > 12 ? ", …" : ""} }`
                              )
                            ) : (
                              <>
                                {formatValue(entry.value)}
                                {entry.value.kind === "pointer" && entry.value.address !== null ? (
                                  <span className="muted"> ({names.get(entry.value.address) ?? "variable disparue"})</span>
                                ) : null}
                              </>
                            )}
                          </td>
                          <td className="muted">{address === undefined ? null : `0x${address.toString(16)}`}</td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              )}
            </div>
          ))}
        </div>
      )}
    </section>
  );
}

export function ConsolePanel({ snapshot, onInput }: { snapshot: Snapshot; onInput?: (line: string) => void }) {
  const text = snapshot.stdout.join("");
  const waiting = snapshot.events.some((e) => e.type === "INPUT_WAIT");
  return (
    <section className="panel" aria-label="Console">
      <h2>Console</h2>
      <pre className="console">{text === "" ? <span className="muted">(rien d'affiché pour l'instant)</span> : text}</pre>
      {waiting && onInput ? <InputLine key={snapshot.stdout.length} onInput={onInput} /> : null}
    </section>
  );
}

function InputLine({ onInput }: { onInput: (line: string) => void }) {
  const [line, setLine] = useState("");
  return (
    <div className="input-line">
      <input
        autoFocus
        value={line}
        onChange={(e) => setLine(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter") onInput(line);
        }}
        aria-label="Saisie au clavier"
        placeholder="Le programme attend : tape ta saisie puis Entrée"
        autoComplete="off"
        autoCapitalize="off"
        spellCheck={false}
      />
      <button className="primary" onClick={() => onInput(line)}>Entrée</button>
    </div>
  );
}

/** Le tas, sous forme de liste (les flèches viendront à l'étape 4c). */
export function HeapPanel({ snapshot }: { snapshot: Snapshot }) {
  if (snapshot.heap.length === 0) return null;
  return (
    <section className="panel" aria-label="Tas">
      <h2>Tas</h2>
      <ul className="events">
        {snapshot.heap.map((b) => (
          <li key={b.address} className={b.freed ? "muted" : undefined}>
            <code>0x{b.address.toString(16)}</code> {b.typeName}
            {b.freed ? " (libéré)" : ""} : {b.cells.map((c) => `${c.name} = ${formatValue(c.value)}`).join(", ")}
          </li>
        ))}
      </ul>
    </section>
  );
}