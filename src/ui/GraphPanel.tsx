import type { Snapshot } from "../trace/trace";
import { findGraph } from "./graph";
import { TraversalInfo } from "./TraversalInfo";
import { currentVertex, visitedSet, visitOrder, waiting } from "./traversal";

const R = 17;
const MAX_DRAWN = 30;

/** Le graphe décrit par la mémoire : les sommets sont placés en cercle, et ne bougent pas d'un pas à l'autre. */
export function GraphPanel({ snapshot, history = [snapshot] }: { snapshot: Snapshot; history?: Snapshot[] }) {
  const graph = findGraph(snapshot);
  if (graph === null || graph.size > MAX_DRAWN) return null;
  const radius = Math.max(80, graph.size * 14);
  const size = 2 * (radius + R + 16);
  const at = (i: number) => {
    const angle = (2 * Math.PI * i) / graph.size - Math.PI / 2;
    return { x: size / 2 + radius * Math.cos(angle), y: size / 2 + radius * Math.sin(angle) };
  };

  const visited = visitedSet(snapshot);
  const queue = visited === null ? null : waiting(snapshot);
  const current = visited === null ? null : currentVertex(snapshot);
  const vertexClass = (i: number) =>
    ["vertex", visited?.includes(i) && "visited", queue?.vertices.includes(i) && "waiting", current === i && "current"]
      .filter(Boolean)
      .join(" ");

  return (
    <section className="panel memory graph" aria-label="Graphe">
      <h2>
        Graphe « {graph.name} » <span className="muted">· {graph.directed ? "orienté" : "non orienté"}</span>
      </h2>
      <svg width={size} height={size} role="img" aria-label="Dessin du graphe">
        <defs>
          <marker id="graph-arrow" markerWidth="8" markerHeight="8" refX="7" refY="4" orient="auto">
            <path className="head-ok" d="M0 0 L8 4 L0 8 z" />
          </marker>
        </defs>
        {graph.edges.map((e) => {
          const a = at(e.from);
          const b = at(e.to);
          if (e.from === e.to) {
            return <circle key={`${e.from}-${e.to}`} className="edge" cx={a.x} cy={a.y - R} r={R * 0.7} />;
          }
          const length = Math.hypot(b.x - a.x, b.y - a.y);
          const ux = (b.x - a.x) / length;
          const uy = (b.y - a.y) / length;
          // Deux arcs opposés sont décalés chacun d'un côté pour rester lisibles.
          const shift = graph.directed ? 5 : 0;
          const x1 = a.x + ux * R - uy * shift;
          const y1 = a.y + uy * R + ux * shift;
          const x2 = b.x - ux * R - uy * shift;
          const y2 = b.y - uy * R + ux * shift;
          return (
            <g key={`${e.from}-${e.to}`}>
              <line className="edge" x1={x1} y1={y1} x2={x2} y2={y2} markerEnd={graph.directed ? "url(#graph-arrow)" : undefined} />
              {e.weight !== 1 ? (
                <text className="weight" x={x1 + (x2 - x1) * 0.35} y={y1 + (y2 - y1) * 0.35 - 3} textAnchor="middle">
                  {e.weight}
                </text>
              ) : null}
            </g>
          );
        })}
        {Array.from({ length: graph.size }, (_, i) => (
          <g key={i} className={vertexClass(i)}>
            <circle cx={at(i).x} cy={at(i).y} r={R} />
            <text x={at(i).x} y={at(i).y + 4} textAnchor="middle">{i}</text>
          </g>
        ))}
      </svg>
      {visited === null ? null : <TraversalInfo waiting={queue} order={visitOrder(history)} />}
    </section>
  );
}