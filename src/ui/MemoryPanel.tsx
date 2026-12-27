import type { Snapshot } from "../trace/trace";
import { CELL, layoutMemory, ROW } from "./memoryLayout";

/** Dessin de la pile (à gauche), du tas (à droite) et des pointeurs. */
export function MemoryPanel({ snapshot }: { snapshot: Snapshot }) {
  const { boxes, edges, width, height } = layoutMemory(snapshot);
  return (
    <section className="panel memory" aria-label="Mémoire">
      <h2>Mémoire : pile et tas</h2>
      <svg width={width} height={height} viewBox={`-2 -2 ${width} ${height}`} role="img" aria-label="Schéma de la mémoire">
        <defs>
          {["ok", "bad"].map((k) => (
            <marker key={k} id={`arrow-${k}`} markerWidth="8" markerHeight="8" refX="7" refY="4" orient="auto">
              <path className={`head-${k}`} d="M0 0 L8 4 L0 8 z" />
            </marker>
          ))}
        </defs>
        {boxes.map((box) => (
          <g key={box.key} className={`box box-${box.state}${box.focus ? " box-focus" : ""}`}>
            <rect x={box.x} y={box.y} width={box.width} height={box.height} rx="6" />
            <text x={box.x + 8} y={box.y + 15} fontWeight="bold">{box.title}</text>
            {box.rows.map((r) => (
              <text key={r.name} x={box.x + 8} y={r.y + 15}>
                {r.name}
                <tspan x={box.x + box.width - 8} textAnchor="end">{r.text}</tspan>
              </text>
            ))}
            {box.ports?.map((port, side) => (
              <text key={side} x={box.x + (side === 0 ? box.width / 4 : (3 * box.width) / 4)} y={box.y + box.height - ROW / 2 + 4} textAnchor="middle">
                {port}
              </text>
            ))}
            {box.ports ? (
              <path className="port-line" d={`M${box.x} ${box.y + box.height - ROW} h${box.width} m${-box.width / 2} 0 v${ROW}`} />
            ) : null}
            {box.slots.map((s) => (
              <g key={`${s.x}:${s.y}`} className={`slot slot-${s.state}`}>
                {s.noIndex ? null : (
                  <text x={s.x + CELL / 2} y={s.y + 10} textAnchor="middle" className="slot-index">{s.index}</text>
                )}
                {s.rowLabel === undefined ? null : (
                  <text x={s.x - 9} y={s.y + 28} textAnchor="middle" className="slot-index">{s.rowLabel}</text>
                )}
                <rect x={s.x} y={s.y + 13} width={CELL} height={ROW} />
                <text x={s.x + CELL / 2} y={s.y + 28} textAnchor="middle">{s.text}</text>
                {s.marks.map((m, i) => (
                  <text key={m} x={s.x + CELL / 2} y={s.y + 45 + i * 11} textAnchor="middle" className="slot-mark">{m}</text>
                ))}
              </g>
            ))}
          </g>
        ))}
        {edges.map((e) => (
          <path key={e.key} className={e.bad ? "edge edge-bad" : "edge"} d={e.d} markerEnd={`url(#arrow-${e.bad ? "bad" : "ok"})`} />
        ))}
      </svg>
    </section>
  );
}