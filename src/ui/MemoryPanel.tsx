import type { Snapshot } from "../trace/trace";
import { layoutMemory, ROW, WIDTH } from "./memoryLayout";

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
          <g key={box.key} className={`box box-${box.state}`}>
            <rect x={box.x} y={box.y} width={WIDTH} height={ROW * (box.rows.length + 1)} rx="6" />
            <text x={box.x + 8} y={box.y + 15} fontWeight="bold">{box.title}</text>
            {box.rows.map((r, i) => (
              <text key={r.name} x={box.x + 8} y={box.y + ROW * (i + 1) + 15}>
                {r.name}
                <tspan x={box.x + WIDTH - 8} textAnchor="end">{r.text}</tspan>
              </text>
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