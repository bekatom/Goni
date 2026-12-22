// Makes assets/diagram.html, the page that draws artifacts' diagrams, with the Mac app's own Mermaid in it.
import { readFileSync, writeFileSync } from "node:fs";

const from = new URL("../../node_modules/mermaid/dist/mermaid.min.js", import.meta.url);
let mermaid;
try {
  mermaid = readFileSync(from, "utf8");
} catch {
  console.error("Run `pnpm install` in the folder above first: the phone app uses its Mermaid.");
  process.exit(1);
}

// As the Mac draws them (ui/src/components/artifacts/Renderers.tsx): strictly, and as a picture.
const page = `<!doctype html><html><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline' 'unsafe-eval'; style-src 'unsafe-inline'; img-src data:; connect-src 'none'; frame-src 'none'; form-action 'none'; base-uri 'none'">
<meta name="viewport" content="width=device-width, initial-scale=1, maximum-scale=8">
<style>
  body { margin: 0; padding: 16px; font: 15px -apple-system, sans-serif; color: #161619; background: #fff }
  body.dark { color: #eeeef0; background: #17171a }
  img { display: block; margin: auto; max-width: 100% }
  pre { white-space: pre-wrap; font-size: 13px }
</style></head><body><script>${mermaid.replace(/<\/(script)/gi, "<\\/$1").replace(/<!--/g, "<\\!--")}</script><script>
async function draw(source, dark) {
  document.body.classList.toggle("dark", dark);
  const shown = document.createElement("div");
  try {
    mermaid.initialize({ startOnLoad: false, securityLevel: "strict", theme: dark ? "dark" : "default",
      htmlLabels: false, flowchart: { htmlLabels: false }, maxTextSize: 128 * 1024 });
    await mermaid.parse(source);
    let { svg } = await mermaid.render("goni-diagram", source);
    const box = (svg.match(/viewBox="([\\d.\\s-]+)"/)?.[1] ?? "").trim().split(/\\s+/).map(Number);
    if (box[2] && box[3]) {
      svg = svg.replace(/<svg([^>]*)>/, (_, attrs) => "<svg" + attrs.replace(/\\s(width|height|style)="[^"]*"/g, "")
        + ' width="' + Math.ceil(box[2]) + '" height="' + Math.ceil(box[3]) + '">');
    }
    const image = new Image();
    image.alt = "Diagram";
    image.src = "data:image/svg+xml;charset=utf-8," + encodeURIComponent(svg);
    shown.append(image);
  } catch (error) {
    const why = document.createElement("pre");
    why.textContent = String(error?.message ?? error).split("\\n").slice(0, 6).join("\\n");
    shown.append("This diagram has an error and cannot be drawn.", why);
  }
  document.body.replaceChildren(shown);
}
</script></body></html>
`;
writeFileSync(new URL("../assets/diagram.html", import.meta.url), page);
