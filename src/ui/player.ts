/** État du lecteur pas-à-pas : numéro du pas affiché et dernier pas disponible. */
export type PlayerState = { step: number; last: number };

export type PlayerAction =
  | { type: "reset"; last: number }
  | { type: "first" }
  | { type: "prev" }
  | { type: "next" }
  | { type: "last" }
  | { type: "goto"; step: number };

export const initialPlayer: PlayerState = { step: 0, last: -1 };

const clamp = (step: number, last: number): number => Math.max(0, Math.min(step, Math.max(last, 0)));

export function playerReducer(state: PlayerState, action: PlayerAction): PlayerState {
  switch (action.type) {
    case "reset":
      return { step: 0, last: action.last };
    case "first":
      return { ...state, step: 0 };
    case "prev":
      return { ...state, step: clamp(state.step - 1, state.last) };
    case "next":
      return { ...state, step: clamp(state.step + 1, state.last) };
    case "last":
      return { ...state, step: clamp(state.last, state.last) };
    case "goto":
      return { ...state, step: clamp(action.step, state.last) };
  }
}