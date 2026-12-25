import type { PlayerAction, PlayerState } from "./player";

type Props = {
  player: PlayerState;
  playing: boolean;
  speed: number;
  dispatch: (action: PlayerAction) => void;
  onTogglePlay: () => void;
  onSpeed: (ms: number) => void;
};

export function Controls({ player, playing, speed, dispatch, onTogglePlay, onSpeed }: Props) {
  const atStart = player.step <= 0;
  const atEnd = player.step >= player.last;
  return (
    <div className="controls" role="group" aria-label="Contrôle de l'exécution">
      <button onClick={() => dispatch({ type: "first" })} disabled={atStart} aria-label="Premier pas" title="Premier pas">
        ⏮
      </button>
      <button onClick={() => dispatch({ type: "prev" })} disabled={atStart} aria-label="Pas précédent" title="Pas précédent">
        ◀
      </button>
      <button onClick={onTogglePlay} disabled={atEnd && !playing} aria-label={playing ? "Pause" : "Lecture automatique"} title={playing ? "Pause" : "Lecture automatique"}>
        {playing ? "⏸" : "▶▶"}
      </button>
      <button onClick={() => dispatch({ type: "next" })} disabled={atEnd} aria-label="Pas suivant" title="Pas suivant">
        ▶
      </button>
      <button onClick={() => dispatch({ type: "last" })} disabled={atEnd} aria-label="Dernier pas" title="Dernier pas">
        ⏭
      </button>
      <input
        type="range"
        min={0}
        max={Math.max(player.last, 0)}
        value={player.step}
        onChange={(e) => dispatch({ type: "goto", step: Number(e.target.value) })}
        aria-label="Position dans l'exécution"
      />
      <select value={speed} onChange={(e) => onSpeed(Number(e.target.value))} aria-label="Vitesse de lecture">
        <option value={1200}>Lent</option>
        <option value={600}>Normal</option>
        <option value={200}>Rapide</option>
      </select>
    </div>
  );
}