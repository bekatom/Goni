/**
 * A small Markdown renderer for chat messages, built as React elements (never HTML strings),
 * so nothing an agent writes can run as code.
 *
 * Covers what agents write: paragraphs, headings, **bold**, *italic*, ~~strike~~, `code`,
 * fenced code blocks, links and bare URLs, lists (nested, numbered, task lists), quotes,
 * tables and rules. Single line breaks are kept, as in a chat. Images are shown as links,
 * so a message never loads anything from the internet by itself.
 */
import type { ReactNode } from "react";

export type MarkdownOptions = {
  /** Names (lower case) of agents whose @mentions are highlighted. */
  mentions?: Set<string>;
  /** Called when a link is clicked; links never open inside the app. */
  onLink?: (url: string) => void;
};

type Ctx = MarkdownOptions & { key: number };

const nextKey = (ctx: Ctx) => ctx.key++;

export function renderMarkdown(source: string, options: MarkdownOptions = {}): ReactNode[] {
  const ctx: Ctx = { ...options, key: 0 };
  return blocks(source.replace(/\r\n?/g, "\n").split("\n"), ctx);
}

/** One line of Markdown (a todo's text, say): links, bare URLs, **bold**, `code` and the like, no blocks. */
export function renderInline(source: string, options: MarkdownOptions = {}): ReactNode[] {
  return inline(source, { ...options, key: 0 });
}

// ---------- blocks ----------

const FENCE = /^ {0,3}(`{3,}|~{3,})\s*([^`\s]*)[^`]*$/;
const HEADING = /^ {0,3}(#{1,6})(?:\s+(.*?))?\s*#*\s*$/;
const RULE = /^ {0,3}([-*_])(?:\s*\1){2,}\s*$/;
const QUOTE = /^ {0,3}> ?(.*)$/;
const LIST_ITEM = /^( *)([-*+]|\d{1,9}[.)])(\s+|$)(.*)$/;
const TABLE_DELIMITER = /^\s*\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)*\|?\s*$/;

const isBlank = (line: string) => line.trim() === "";

function startsBlock(line: string, next: string | undefined): boolean {
  return (
    FENCE.test(line) ||
    HEADING.test(line) ||
    RULE.test(line) ||
    QUOTE.test(line) ||
    LIST_ITEM.test(line) ||
    (line.includes("|") && next !== undefined && TABLE_DELIMITER.test(next) && next.includes("-"))
  );
}

function blocks(lines: string[], ctx: Ctx): ReactNode[] {
  const out: ReactNode[] = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i] ?? "";
    if (isBlank(line)) {
      i++;
      continue;
    }

    const fence = FENCE.exec(line);
    if (fence) {
      const marker = fence[1] ?? "```";
      const code: string[] = [];
      i++;
      // A fence still being streamed has no end yet: it runs to the end of the message.
      while (i < lines.length && !(lines[i] ?? "").trim().startsWith(marker)) code.push(lines[i++] ?? "");
      i++;
      out.push(<CodeBlock key={nextKey(ctx)} code={code.join("\n")} language={fence[2] ?? ""} />);
      continue;
    }

    const heading = HEADING.exec(line);
    if (heading) {
      const level = heading[1]?.length ?? 1;
      const content = inline(heading[2] ?? "", ctx);
      // Message headings sit under the room's own heading in the page outline.
      const Heading = (["h3", "h4", "h5", "h6"] as const)[Math.min(level, 4) - 1] ?? "h6";
      const size = level === 1 ? "text-[17px]" : level === 2 ? "text-[15.5px]" : "text-[14px]";
      out.push(
        <Heading key={nextKey(ctx)} className={`${size} mt-3 mb-1 font-semibold first:mt-0`}>
          {content}
        </Heading>,
      );
      i++;
      continue;
    }

    if (RULE.test(line)) {
      out.push(<hr key={nextKey(ctx)} className="my-3 border-border" />);
      i++;
      continue;
    }

    if (QUOTE.test(line)) {
      const inner: string[] = [];
      while (i < lines.length && !isBlank(lines[i] ?? "")) {
        const quoted = QUOTE.exec(lines[i] ?? "");
        inner.push(quoted ? (quoted[1] ?? "") : (lines[i] ?? ""));
        i++;
      }
      out.push(
        <blockquote
          key={nextKey(ctx)}
          className="my-1.5 border-l-[3px] border-border pl-3 text-muted-foreground"
        >
          {blocks(inner, ctx)}
        </blockquote>,
      );
      continue;
    }

    if (LIST_ITEM.test(line)) {
      i = list(lines, i, ctx, out);
      continue;
    }

    const next = lines[i + 1];
    if (line.includes("|") && next !== undefined && TABLE_DELIMITER.test(next) && next.includes("-")) {
      i = table(lines, i, ctx, out);
      continue;
    }

    const para: string[] = [line];
    i++;
    while (i < lines.length && !isBlank(lines[i] ?? "") && !startsBlock(lines[i] ?? "", lines[i + 1])) {
      para.push(lines[i++] ?? "");
    }
    out.push(
      <p key={nextKey(ctx)} className="my-2 first:mt-0 last:mb-0">
        {withBreaks(para, ctx)}
      </p>,
    );
  }
  return out;
}

function withBreaks(lines: string[], ctx: Ctx): ReactNode[] {
  const out: ReactNode[] = [];
  lines.forEach((line, n) => {
    if (n > 0) out.push(<br key={nextKey(ctx)} />);
    out.push(...inline(line.trim(), ctx));
  });
  return out;
}

function list(lines: string[], start: number, ctx: Ctx, out: ReactNode[]): number {
  const first = LIST_ITEM.exec(lines[start] ?? "");
  const baseIndent = first?.[1]?.length ?? 0;
  const ordered = /\d/.test(first?.[2] ?? "");
  const startNumber = ordered ? Number.parseInt(first?.[2] ?? "1", 10) : 1;
  const items: { lines: string[]; checked?: boolean }[] = [];
  let i = start;
  let contentIndent = 0;

  while (i < lines.length) {
    const line = lines[i] ?? "";
    const item = LIST_ITEM.exec(line);
    const indent = item?.[1]?.length ?? 0;
    if (item && indent <= baseIndent + 1 && /\d/.test(item[2] ?? "") === ordered) {
      let text = item[4] ?? "";
      let checked: boolean | undefined;
      const task = /^\[([ xX])\]\s+(.*)$/.exec(text);
      if (task) {
        checked = task[1] !== " ";
        text = task[2] ?? "";
      }
      contentIndent = indent + (item[2]?.length ?? 1) + Math.max(1, Math.min(item[3]?.length ?? 1, 4));
      items.push({ lines: [text], checked });
      i++;
      continue;
    }
    if (item && indent <= baseIndent + 1) break; // a list of the other kind starts
    const current = items.at(-1);
    if (!current) break;
    if (isBlank(line)) {
      // A blank line ends the list unless the next line still belongs to it.
      const after = lines[i + 1] ?? "";
      const afterItem = LIST_ITEM.exec(after);
      const continues =
        (afterItem && (afterItem[1]?.length ?? 0) <= baseIndent + 1) || leadingSpaces(after) >= contentIndent;
      if (!continues || isBlank(after)) break;
      current.lines.push("");
      i++;
      continue;
    }
    const lead = leadingSpaces(line);
    if (lead >= Math.min(contentIndent, baseIndent + 2)) {
      current.lines.push(line.slice(Math.min(lead, contentIndent)));
    } else if (!startsBlock(line, lines[i + 1]) && !isBlank(current.lines.at(-1) ?? "")) {
      current.lines.push(line); // a wrapped line of the item's text
    } else {
      break;
    }
    i++;
  }

  const children = items.map((item) => (
    <li key={nextKey(ctx)} className={item.checked === undefined ? "pl-0.5" : "-ml-5 list-none"}>
      {item.checked !== undefined && (
        <input type="checkbox" checked={item.checked} disabled readOnly className="mr-1.5 align-[-1px]" />
      )}
      {listItemContent(item.lines, ctx)}
    </li>
  ));
  out.push(
    ordered ? (
      <ol key={nextKey(ctx)} start={startNumber} className="my-1 list-decimal space-y-0.5 pl-6">
        {children}
      </ol>
    ) : (
      <ul key={nextKey(ctx)} className="my-1 list-disc space-y-0.5 pl-6 [&_ul]:list-[circle]">
        {children}
      </ul>
    ),
  );
  return i;
}

/** A simple item is just inline text; one with nested lists or several paragraphs is parsed as blocks. */
function listItemContent(lines: string[], ctx: Ctx): ReactNode[] {
  const simple = lines.every((l, n) => n === 0 || (!isBlank(l) && !startsBlock(l, lines[n + 1])));
  if (simple) return withBreaks(lines, ctx);
  const [first = "", ...rest] = lines;
  const firstEnd = rest.findIndex((l) => isBlank(l) || startsBlock(l, undefined));
  const head = firstEnd === -1 ? lines : [first, ...rest.slice(0, firstEnd)];
  const tail = firstEnd === -1 ? [] : rest.slice(firstEnd);
  return [...withBreaks(head, ctx), ...blocks(tail, ctx)];
}

function leadingSpaces(line: string): number {
  return line.length - line.trimStart().length;
}

function splitRow(line: string): string[] {
  let row = line.trim();
  if (row.startsWith("|")) row = row.slice(1);
  if (row.endsWith("|") && !row.endsWith("\\|")) row = row.slice(0, -1);
  const cells: string[] = [];
  let cell = "";
  let inCode = false;
  for (let n = 0; n < row.length; n++) {
    const ch = row[n];
    if (ch === "\\" && row[n + 1] === "|") {
      cell += "|";
      n++;
    } else if (ch === "`") {
      inCode = !inCode;
      cell += ch;
    } else if (ch === "|" && !inCode) {
      cells.push(cell.trim());
      cell = "";
    } else {
      cell += ch;
    }
  }
  cells.push(cell.trim());
  return cells;
}

function table(lines: string[], start: number, ctx: Ctx, out: ReactNode[]): number {
  const header = splitRow(lines[start] ?? "");
  const align = splitRow(lines[start + 1] ?? "").map((d) =>
    d.startsWith(":") && d.endsWith(":") ? "center" : d.endsWith(":") ? "right" : "left",
  );
  let i = start + 2;
  const rows: string[][] = [];
  while (i < lines.length && !isBlank(lines[i] ?? "") && (lines[i] ?? "").includes("|")) {
    rows.push(splitRow(lines[i++] ?? ""));
  }
  const cell = (text: string | undefined, n: number, head: boolean) => {
    const Tag = head ? "th" : "td";
    return (
      <Tag
        key={n}
        style={{ textAlign: align[n] as "left" | "center" | "right" }}
        className={`border border-border px-2.5 py-1 align-top ${head ? "bg-muted font-semibold" : ""}`}
      >
        {inline(text ?? "", ctx)}
      </Tag>
    );
  };
  out.push(
    <div key={nextKey(ctx)} className="my-1.5 max-w-full overflow-x-auto">
      <table className="border-collapse text-[13px]">
        <thead>
          <tr>{header.map((h, n) => cell(h, n, true))}</tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr key={nextKey(ctx)}>{header.map((_, n) => cell(row[n], n, false))}</tr>
          ))}
        </tbody>
      </table>
    </div>,
  );
  return i;
}

function CodeBlock({ code, language }: { code: string; language: string }) {
  return (
    <div className="group/code relative my-1.5">
      <pre className="overflow-x-auto rounded-md border border-border bg-muted px-3 py-2 font-mono text-[12.5px] leading-[1.5]">
        <code data-language={language || undefined}>{code}</code>
      </pre>
      <button
        type="button"
        onClick={() => void navigator.clipboard?.writeText(code)}
        className="absolute top-1.5 right-1.5 hidden rounded border border-border bg-background px-1.5 py-0.5 text-[11px] text-muted-foreground hover:text-foreground focus-visible:block group-hover/code:block"
      >
        Copy
      </button>
    </div>
  );
}

// ---------- inline ----------

const PUNCTUATION_END = /[.,;:!?'"*_~)\]]+$/;

/** Trims sentence punctuation off a bare URL, keeping a closing bracket that has its opening one. */
function trimUrl(url: string): string {
  let end = url.length;
  const tail = PUNCTUATION_END.exec(url);
  if (tail) end -= tail[0].length;
  let trimmed = url.slice(0, end);
  for (const ch of url.slice(end)) {
    const candidate = trimmed + ch;
    const opens = (candidate.match(/\(/g) ?? []).length;
    const closes = (candidate.match(/\)/g) ?? []).length;
    if (ch === ")" && closes <= opens) trimmed = candidate;
    else break;
  }
  return trimmed;
}

/** Finds the end of a delimited run (`**`, `~~`, `*`, `_`) that closes at `from`. */
function findClose(text: string, from: number, delim: string): number {
  let n = from;
  while (n < text.length) {
    const ch = text[n];
    if (ch === "\\") {
      n += 2;
      continue;
    }
    if (ch === "`") {
      const run = /^`+/.exec(text.slice(n))?.[0] ?? "`";
      const close = text.indexOf(run, n + run.length);
      if (close !== -1) {
        n = close + run.length;
        continue;
      }
    }
    if (text.startsWith(delim, n) && n > from && !/\s/.test(text[n - 1] ?? "")) {
      // A single * or _ must not be part of a ** or __ run.
      const single = delim.length === 1;
      if (!single || text[n + 1] !== delim || text[n + 2] === delim) {
        if (delim === "_" && /[\p{L}\p{N}]/u.test(text[n + 1] ?? "")) {
          n++;
          continue;
        }
        return n;
      }
      n += 2;
      continue;
    }
    n++;
  }
  return -1;
}

/** Finds the `]` that closes a `[` at `open`, allowing nested brackets. */
function closingBracket(text: string, open: number): number {
  let depth = 0;
  for (let n = open; n < text.length; n++) {
    const ch = text[n];
    if (ch === "\\") n++;
    else if (ch === "[") depth++;
    else if (ch === "]" && --depth === 0) return n;
  }
  return -1;
}

/** Reads `(url "title")` right after a link's text; returns the url and where it ends. */
function linkTarget(text: string, at: number): { url: string; end: number } | null {
  if (text[at] !== "(") return null;
  let n = at + 1;
  while (text[n] === " ") n++;
  let url = "";
  if (text[n] === "<") {
    const close = text.indexOf(">", n);
    if (close === -1) return null;
    url = text.slice(n + 1, close);
    n = close + 1;
  } else {
    let depth = 0;
    const startUrl = n;
    while (n < text.length) {
      const ch = text[n];
      if (ch === "\\") {
        n += 2;
        continue;
      }
      if (ch === "(") depth++;
      else if (ch === ")") {
        if (depth === 0) break;
        depth--;
      } else if (ch === " ") break;
      n++;
    }
    url = text.slice(startUrl, n);
  }
  while (text[n] === " ") n++;
  if (text[n] === '"' || text[n] === "'") {
    const close = text.indexOf(text[n] ?? '"', n + 1);
    if (close === -1) return null;
    n = close + 1;
    while (text[n] === " ") n++;
  }
  if (text[n] !== ")") return null;
  return { url: url.replace(/\\(.)/g, "$1"), end: n + 1 };
}

const SAFE_LINK = /^(https?:\/\/|mailto:)/i;

function Link({ url, ctx, children }: { url: string; ctx: Ctx; children: ReactNode }) {
  if (!SAFE_LINK.test(url)) return <>{children}</>;
  return (
    <a
      href={url}
      title={url}
      className="text-primary underline decoration-primary/40 underline-offset-2 hover:decoration-primary"
      onClick={(e) => {
        e.preventDefault();
        ctx.onLink?.(url);
      }}
    >
      {children}
    </a>
  );
}

function inline(text: string, ctx: Ctx): ReactNode[] {
  const out: ReactNode[] = [];
  let plain = "";
  const flush = () => {
    if (plain) out.push(...mentions(plain, ctx));
    plain = "";
  };
  let n = 0;
  while (n < text.length) {
    const ch = text[n] ?? "";
    const rest = text.slice(n);

    if (ch === "\\" && /[\\`*_{}[\]()#+\-.!|~<>@]/.test(text[n + 1] ?? "")) {
      plain += text[n + 1];
      n += 2;
      continue;
    }

    if (ch === "`") {
      const run = /^`+/.exec(rest)?.[0] ?? "`";
      const close = text.indexOf(run, n + run.length);
      if (close !== -1) {
        flush();
        let code = text.slice(n + run.length, close);
        if (code.startsWith(" ") && code.endsWith(" ") && code.trim()) code = code.slice(1, -1);
        out.push(
          <code key={nextKey(ctx)} className="rounded bg-muted px-1 py-px font-mono text-[0.9em]">
            {code}
          </code>,
        );
        n = close + run.length;
        continue;
      }
      plain += run;
      n += run.length;
      continue;
    }

    // [text](url) and ![alt](url): an image is shown as a link, never loaded.
    if (ch === "[" || (ch === "!" && text[n + 1] === "[")) {
      const open = ch === "!" ? n + 1 : n;
      const close = closingBracket(text, open);
      const target = close === -1 ? null : linkTarget(text, close + 1);
      if (target) {
        flush();
        const label = text.slice(open + 1, close);
        const content = ch === "!" ? [`🖼 ${label || target.url}`] : inline(label, ctx);
        out.push(
          <Link key={nextKey(ctx)} url={target.url} ctx={ctx}>
            {content}
          </Link>,
        );
        n = target.end;
        continue;
      }
    }

    // <https://…> autolinks.
    if (ch === "<") {
      const auto = /^<((?:https?:\/\/|mailto:)[^\s<>]+)>/i.exec(rest);
      if (auto?.[1]) {
        flush();
        out.push(
          <Link key={nextKey(ctx)} url={auto[1]} ctx={ctx}>
            {auto[1]}
          </Link>,
        );
        n += auto[0].length;
        continue;
      }
    }

    // Bare URLs, when not glued to a word.
    if ((ch === "h" || ch === "H") && !/[\p{L}\p{N}]/u.test(text[n - 1] ?? "")) {
      const bare = /^https?:\/\/[^\s<>]+/i.exec(rest);
      if (bare) {
        const url = trimUrl(bare[0]);
        if (url.length > url.indexOf("//") + 2) {
          flush();
          out.push(
            <Link key={nextKey(ctx)} url={url} ctx={ctx}>
              {url}
            </Link>,
          );
          n += url.length;
          continue;
        }
      }
    }

    // **bold**, __bold__, ~~strike~~, *italic*, _italic_.
    const delim = rest.startsWith("**")
      ? "**"
      : rest.startsWith("__")
        ? "__"
        : rest.startsWith("~~")
          ? "~~"
          : ch === "*" || ch === "_"
            ? ch
            : "";
    if (delim && !/\s/.test(text[n + delim.length] ?? " ")) {
      const wordBefore = /[\p{L}\p{N}]/u.test(text[n - 1] ?? "");
      if (!(delim.startsWith("_") && wordBefore)) {
        const close = findClose(text, n + delim.length, delim);
        if (close !== -1) {
          flush();
          const inner = inline(text.slice(n + delim.length, close), ctx);
          const key = nextKey(ctx);
          if (delim === "**" || delim === "__") out.push(<strong key={key}>{inner}</strong>);
          else if (delim === "~~") out.push(<del key={key}>{inner}</del>);
          else out.push(<em key={key}>{inner}</em>);
          n = close + delim.length;
          continue;
        }
      }
    }

    plain += ch;
    n++;
  }
  flush();
  return out;
}

/** Highlights @mentions of known agents in plain text. */
function mentions(text: string, ctx: Ctx): ReactNode[] {
  if (!ctx.mentions?.size) return [text];
  const out: ReactNode[] = [];
  const pattern = /(^|[^\w.@-])@([a-z][a-z0-9_-]{1,31})/gi;
  let last = 0;
  for (const match of text.matchAll(pattern)) {
    const name = match[2]?.toLowerCase() ?? "";
    if (!ctx.mentions.has(name)) continue;
    const start = (match.index ?? 0) + (match[1]?.length ?? 0);
    out.push(text.slice(last, start));
    out.push(
      <span key={nextKey(ctx)} className="rounded bg-primary-soft px-0.5 font-medium text-primary">
        @{match[2]}
      </span>,
    );
    last = start + 1 + (match[2]?.length ?? 0);
  }
  out.push(text.slice(last));
  return out;
}
