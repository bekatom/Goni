import { ChevronRight } from "lucide-react";
import { KIND_ICON } from "@/components/artifacts/ArtifactPanel";
import { KIND_LABEL } from "@/lib/artifacts";
import type { ArtifactRef } from "@/lib/types";
import { cn } from "@/lib/utils";
import { useArtifacts } from "@/state/artifacts";

/** The artifacts a message made or changed, as cards that open them in the panel. */
export function ArtifactCards({ artifacts }: { artifacts: ArtifactRef[] }) {
  if (artifacts.length === 0) return null;
  return (
    <div className="mt-1.5 flex flex-col gap-1.5">
      {artifacts.map((ref) => (
        <ArtifactCard key={ref.id} artifact={ref} />
      ))}
    </div>
  );
}

function ArtifactCard({ artifact }: { artifact: ArtifactRef }) {
  const isOpen = useArtifacts((s) => s.open?.id === artifact.id);
  const label = `${KIND_LABEL[artifact.type]} · ${artifact.version === 1 ? "Created" : `Version ${artifact.version}`}`;
  return (
    <button
      type="button"
      onClick={() => useArtifacts.getState().openArtifact(artifact.id)}
      aria-label={`Open artifact ${artifact.title}`}
      className={cn(
        "group/card flex w-full max-w-md items-center gap-3 rounded-lg border border-border bg-background px-3 py-2 text-left shadow-sm transition-colors hover:border-primary/40 hover:bg-hover",
        isOpen && "border-primary/60 ring-1 ring-primary/30",
      )}
    >
      <span className="flex size-8 shrink-0 items-center justify-center rounded-md bg-muted text-muted-foreground [&_svg]:size-4">
        {KIND_ICON[artifact.type]}
      </span>
      <span className="min-w-0 flex-1">
        <span className="block truncate text-[13px] font-medium">{artifact.title}</span>
        <span className="block truncate text-[11px] text-muted-foreground">
          {label}
          {artifact.description && ` · ${artifact.description}`}
        </span>
      </span>
      <ChevronRight
        className="size-4 shrink-0 text-muted-foreground group-hover/card:text-foreground"
        aria-hidden
      />
    </button>
  );
}
