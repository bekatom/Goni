// Makes assets/icons from the Mac app's icons (Lucide, ISC license). Run it on a Mac after changing the list.
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const NAMES = `arrow-up at-sign bell chevron-down chevron-right chevron-up ellipsis hash house laptop loader
  messages-square plus search shield square-pen unplug x`.split(/\s+/);
/** Also filled, for the tab I am on. */
const FILLED = ["bell", "house", "messages-square"];
const SIZE = 24;

const out = new URL("../assets/icons/", import.meta.url).pathname;
const work = mkdtempSync(join(tmpdir(), "goni-icons-"));
rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });

const tag = ([name, { key: _, ...attrs }]) =>
  `<${name} ${Object.entries(attrs)
    .map(([k, v]) => `${k}="${v}"`)
    .join(" ")}/>`;

function draw(name, inside, fill) {
  for (const scale of [1, 2, 3]) {
    const px = SIZE * scale;
    const svg = join(work, `${name}.svg`);
    writeFileSync(
      svg,
      `<svg xmlns="http://www.w3.org/2000/svg" width="${px}" height="${px}" viewBox="0 0 24 24" fill="${fill}" fill-rule="evenodd" stroke="#000" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round">${inside}</svg>`,
    );
    const png = join(out, `${name}${scale === 1 ? "" : `@${scale}x`}.png`);
    execFileSync("sips", ["-s", "format", "png", svg, "--out", png], { stdio: "ignore" });
  }
}

for (const name of NAMES) {
  const from = new URL(`../../node_modules/lucide-react/dist/esm/icons/${name}.mjs`, import.meta.url);
  const { node } = (await import(from)).__iconData;
  draw(name, node.map(tag).join(""), "none");
  if (!FILLED.includes(name)) continue;
  // The house keeps its door open: both shapes in one path leave the inner one empty.
  const inside =
    name === "house" ? `<path stroke="none" d="${node.map(([, { d }]) => d).join(" ")}"/>${tag(node[1]).replace("/>", ' fill="none"/>')}` : node.map(tag).join("");
  draw(`${name}-on`, inside, "#000");
}
rmSync(work, { recursive: true });
