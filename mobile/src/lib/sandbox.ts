/** What a page may load: only itself. The Mac's rules (WEBSITE_CSP in src-tauri/src/artifacts.rs). */
const RULES = [
  "default-src 'none'",
  "script-src 'unsafe-inline' 'unsafe-eval' blob:",
  "style-src 'unsafe-inline' blob:",
  "img-src data: blob:",
  "font-src data:",
  "media-src data: blob:",
  "worker-src blob:",
  "connect-src 'none'",
  "frame-src 'none'",
  "child-src 'none'",
  "form-action 'none'",
  "base-uri 'none'",
].join("; ");

const rules = `<meta http-equiv="Content-Security-Policy" content="${RULES}">`;

const inAttribute = (text: string) => text.replace(/&/g, "&amp;").replace(/"/g, "&quot;");

/**
 * A page with a website an agent wrote, in a frame of its own: it has no origin, so it keeps nothing and
 * reaches nothing around it. The rules hold for the frame too, and it repeats them before anything else.
 */
export const websitePage = (html: string) =>
  `<!doctype html><html><head><meta charset="utf-8">${rules}
<meta name="viewport" content="width=device-width, initial-scale=1">
<style>html,body{margin:0;height:100%;background:#fff}iframe{display:block;border:0;width:100%;height:100%}</style>
</head><body><iframe sandbox="allow-scripts allow-forms allow-modals" referrerpolicy="no-referrer" srcdoc="${inAttribute(`<!doctype html>${rules}${html}`)}"></iframe></body></html>`;

/** Runs first in every frame: video calls are the one way out that the rules above don't cover. */
export const NO_CALLS = `for (const name of ["RTCPeerConnection", "webkitRTCPeerConnection", "RTCDataChannel"]) {
  try { Object.defineProperty(window, name, { value: undefined, writable: false, configurable: false }); } catch {}
}
true;`;

/** The page itself and its frame; every other address would leave Goni. `start` is where the page is from. */
export const mayOpen = (url: string, start: string | null) =>
  url === "about:blank" || url === "about:srcdoc" || (start !== null && url === start);
