// Lets Node import the Worker as wrangler builds it: .md files as text, .jpg files as bytes.
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";

registerHooks({
  load(url, context, next) {
    if (url.endsWith(".md")) return { format: "module", shortCircuit: true, source: `export default ${JSON.stringify(readFileSync(new URL(url), "utf8"))};` };
    if (url.endsWith(".jpg")) return { format: "module", shortCircuit: true, source: "export default new Uint8Array([255, 216]).buffer;" };
    return next(url, context);
  },
});
