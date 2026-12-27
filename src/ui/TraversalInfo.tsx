import type { Waiting } from "./traversal";

const LABELS: Record<Waiting["kind"], string> = {
  file: "File (la tête est à gauche)",
  pile: "Pile (le sommet est à droite)",
  recursion: "Appels DFS en cours (le plus récent à droite)",
};

function Chips({ values }: { values: number[] }) {
  if (values.length === 0) return <span className="muted">vide</span>;
  return (
    <>
      {values.map((v, i) => (
        <span key={i} className="chip">{v}</span>
      ))}
    </>
  );
}

/** Sous le graphe : ce qui attend d'être traité et l'ordre de visite. */
export function TraversalInfo({ waiting, order }: { waiting: Waiting | null; order: number[] }) {
  return (
    <div className="traversal">
      {waiting ? (
        <p>
          <strong>{LABELS[waiting.kind]} :</strong> <Chips values={waiting.vertices} />
        </p>
      ) : null}
      <p>
        <strong>Ordre de visite :</strong> <Chips values={order} />
      </p>
    </div>
  );
}