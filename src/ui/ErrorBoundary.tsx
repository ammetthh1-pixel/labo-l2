import { Component, type ReactNode } from "react";

/** Si un morceau de la page ne se charge pas (réseau coupé), on le dit au lieu d'afficher un écran vide. */
export class ErrorBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  render() {
    if (!this.state.failed) return this.props.children;
    return (
      <div className="banner banner-error" role="alert">
        L'éditeur n'a pas pu se charger. Vérifie ta connexion puis <button onClick={() => location.reload()}>recharge la page</button>
      </div>
    );
  }
}