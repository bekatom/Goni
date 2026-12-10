import { CircleAlert, Maximize, RotateCw, ShieldCheck, ZoomIn, ZoomOut } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { CodeEditor } from "@/components/artifacts/CodeEditor";
import { openLink } from "@/components/MessageParts";
import { Button } from "@/components/ui/button";
import { sourceLanguage, toBase64, websiteUrl } from "@/lib/artifacts";
import { renderMarkdown } from "@/lib/markdown";
import type { Artifact } from "@/lib/types";
import { useTheme } from "@/state/theme";

/** How a version of an artifact looks: rendered for its type. */
export function ArtifactPreview({
  artifact,
  version,
  content,
}: {
  artifact: Artifact;
  version: number;
  content: string;
}) {
  switch (artifact.type) {
    case "document":
      return <DocumentView source={content} />;
    case "code":
      return (
        <CodeEditor
          value={content}
          language={sourceLanguage(artifact)}
          readOnly
          label={`${artifact.title} source`}
        />
      );
    case "website":
      return <WebsiteView id={artifact.id} version={version} title={artifact.title} />;
    case "diagram":
      return <DiagramView source={content} title={artifact.title} />;
  }
}

export function DocumentView({ source }: { source: string }) {
  const rendered = useMemo(() => renderMarkdown(source, { onLink: openLink }), [source]);
  return (
    <div className="selectable h-full overflow-y-auto px-6 py-5 text-[14px] leading-[1.6rem] break-words">
      {rendered}
    </div>
  );
}

/**
 * A website runs on its own origin (served with a CSP that allows no network) inside an iframe
 * sandboxed without `allow-same-origin`: it cannot reach Goni, its storage, its IPC or the internet.
 */
export function WebsiteView({ id, version, title }: { id: string; version: number; title: string }) {
  const [reloads, setReloads] = useState(0);
  return (
    <div className="flex h-full flex-col">
      <div className="flex h-8 shrink-0 items-center gap-2 border-b border-border px-3 text-[11px] text-muted-foreground">
        <ShieldCheck className="size-3.5" aria-hidden />
        <span className="flex-1 truncate">Runs in a sandbox, with no network access</span>
        <Button
          variant="ghost"
          size="icon"
          className="size-6"
          onClick={() => setReloads((n) => n + 1)}
          title="Reload"
        >
          <RotateCw />
          <span className="sr-only">Reload website</span>
        </Button>
      </div>
      <iframe
        key={reloads}
        title={title}
        src={websiteUrl(id, version)}
        sandbox="allow-scripts allow-forms allow-modals"
        referrerPolicy="no-referrer"
        className="min-h-0 w-full flex-1 border-0 bg-white"
      />
    </div>
  );
}

let diagramCount = 0;

/** Renders Mermaid to SVG, strictly: no HTML labels, no scripts, no clicks. */
export async function renderMermaid(source: string, dark: boolean): Promise<string> {
  const { default: mermaid } = await import("mermaid");
  mermaid.initialize({
    startOnLoad: false,
    securityLevel: "strict",
    theme: dark ? "dark" : "default",
    htmlLabels: false,
    flowchart: { htmlLabels: false },
    maxTextSize: 128 * 1024,
  });
  await mermaid.parse(source);
  diagramCount += 1;
  const { svg } = await mermaid.render(`goni-diagram-${diagramCount}`, source);
  return withSize(svg);
}

/** Gives the SVG a fixed size from its viewBox, so it draws at that size in an image and a canvas. */
function withSize(svg: string): string {
  const box = svg
    .match(/viewBox="([\d.\s-]+)"/)?.[1]
    ?.trim()
    .split(/\s+/)
    .map(Number);
  const [width, height] = [box?.[2], box?.[3]];
  if (!width || !height) return svg;
  return svg.replace(/<svg([^>]*)>/, (_match, attrs: string) => {
    const rest = attrs
      .replace(/\swidth="[^"]*"/, "")
      .replace(/\sheight="[^"]*"/, "")
      .replace(/\sstyle="[^"]*"/, "");
    return `<svg${rest} width="${Math.ceil(width)}" height="${Math.ceil(height)}">`;
  });
}

export function svgDataUrl(svg: string): string {
  return `data:image/svg+xml;base64,${toBase64(svg)}`;
}

/** The SVG drawn on a canvas at twice its size, as PNG bytes. */
export async function svgToPng(svg: string): Promise<Uint8Array> {
  const image = new Image();
  image.src = svgDataUrl(svg);
  await image.decode();
  const scale = 2;
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, image.naturalWidth * scale);
  canvas.height = Math.max(1, image.naturalHeight * scale);
  const context = canvas.getContext("2d");
  if (!context) throw new Error("Could not draw the diagram.");
  context.fillStyle = "#ffffff";
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.drawImage(image, 0, 0, canvas.width, canvas.height);
  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/png"));
  if (!blob) throw new Error("Could not make the PNG.");
  return new Uint8Array(await blob.arrayBuffer());
}

export function useDiagram(source: string): { svg: string | null; error: string | null } {
  const dark = useTheme((s) => s.resolved === "dark");
  const [state, setState] = useState<{ svg: string | null; error: string | null }>({
    svg: null,
    error: null,
  });
  useEffect(() => {
    let current = true;
    renderMermaid(source, dark).then(
      (svg) => current && setState({ svg, error: null }),
      (error: unknown) =>
        current &&
        setState({
          svg: null,
          error: (error instanceof Error ? error.message : String(error)).split("\n").slice(0, 6).join("\n"),
        }),
    );
    return () => {
      current = false;
    };
  }, [source, dark]);
  return state;
}

/** A diagram as an image (never inline SVG), with zoom and pan. */
export function DiagramView({ source, title }: { source: string; title: string }) {
  const { svg, error } = useDiagram(source);
  const [zoom, setZoom] = useState(1);
  const [offset, setOffset] = useState({ x: 0, y: 0 });
  const drag = useRef<{ x: number; y: number } | null>(null);
  const clamp = (z: number) => Math.min(8, Math.max(0.2, z));

  if (error) {
    return (
      <div className="flex h-full flex-col gap-3 overflow-y-auto p-5">
        <p className="flex items-center gap-2 text-[13px] font-medium text-destructive">
          <CircleAlert className="size-4" aria-hidden /> This diagram has an error and cannot be drawn.
        </p>
        <pre className="selectable rounded-md bg-muted p-3 text-[12px] whitespace-pre-wrap">{error}</pre>
        <p className="text-[12px] text-muted-foreground">
          Open Source to see the Mermaid, or Edit to fix it.
        </p>
      </div>
    );
  }
  if (!svg) return <p className="p-5 text-[13px] text-muted-foreground">Drawing…</p>;

  return (
    <div className="relative h-full overflow-hidden bg-background">
      <div
        className="flex h-full w-full cursor-grab items-center justify-center p-4 active:cursor-grabbing"
        onWheel={(e) => {
          if (!e.ctrlKey && !e.metaKey) return;
          e.preventDefault();
          setZoom((z) => clamp(z * (e.deltaY < 0 ? 1.1 : 0.9)));
        }}
        onPointerDown={(e) => {
          drag.current = { x: e.clientX - offset.x, y: e.clientY - offset.y };
          e.currentTarget.setPointerCapture?.(e.pointerId);
        }}
        onPointerMove={(e) => {
          if (drag.current) setOffset({ x: e.clientX - drag.current.x, y: e.clientY - drag.current.y });
        }}
        onPointerUp={() => {
          drag.current = null;
        }}
      >
        <img
          src={svgDataUrl(svg)}
          alt={title}
          draggable={false}
          className="min-h-0 min-w-0 max-h-full max-w-full object-contain select-none"
          style={{ transform: `translate(${offset.x}px, ${offset.y}px) scale(${zoom})` }}
        />
      </div>
      <div className="absolute right-3 bottom-3 flex items-center gap-px rounded-md border border-border bg-background p-px shadow-sm">
        <Button
          variant="ghost"
          size="icon"
          className="size-7"
          onClick={() => setZoom((z) => clamp(z * 1.25))}
          title="Zoom in"
        >
          <ZoomIn />
          <span className="sr-only">Zoom in</span>
        </Button>
        <Button
          variant="ghost"
          size="icon"
          className="size-7"
          onClick={() => setZoom((z) => clamp(z / 1.25))}
          title="Zoom out"
        >
          <ZoomOut />
          <span className="sr-only">Zoom out</span>
        </Button>
        <Button
          variant="ghost"
          size="icon"
          className="size-7"
          onClick={() => {
            setZoom(1);
            setOffset({ x: 0, y: 0 });
          }}
          title="Fit"
        >
          <Maximize />
          <span className="sr-only">Reset zoom</span>
        </Button>
        <span className="px-1.5 text-[11px] tabular-nums text-muted-foreground">
          {Math.round(zoom * 100)}%
        </span>
      </div>
    </div>
  );
}
