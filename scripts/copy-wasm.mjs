// Copie les fichiers .wasm nécessaires dans public/wasm/ (servis tels quels par Vite).
import { copyFileSync, mkdirSync } from "node:fs";

mkdirSync("public/wasm", { recursive: true });
copyFileSync("node_modules/web-tree-sitter/tree-sitter.wasm", "public/wasm/tree-sitter.wasm");
copyFileSync("node_modules/tree-sitter-wasms/out/tree-sitter-c.wasm", "public/wasm/tree-sitter-c.wasm");
console.log("wasm copiés dans public/wasm/");