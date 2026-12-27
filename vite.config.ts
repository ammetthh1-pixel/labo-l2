import { defineConfig, type Plugin } from "vite";
import react from "@vitejs/plugin-react";

/**
 * Politique de sécurité du site publié : rien n'est chargé ni envoyé ailleurs que sur le site lui-même.
 * Elle n'est ajoutée qu'à la construction, car le serveur de développement a besoin de scripts en ligne.
 * 'unsafe-inline' pour les styles : CodeMirror en injecte.
 */
const CSP = [
  "default-src 'self'",
  "script-src 'self' 'wasm-unsafe-eval'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data:",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
].join("; ");

const securityPolicy = (): Plugin => ({
  name: "politique-de-securite",
  apply: "build",
  transformIndexHtml: () => [
    { tag: "meta", attrs: { "http-equiv": "Content-Security-Policy", content: CSP }, injectTo: "head-prepend" },
  ],
});

export default defineConfig({
  plugins: [react(), securityPolicy()],
});