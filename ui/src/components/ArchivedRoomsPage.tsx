import { Archive, ArchiveRestore, Hash } from "lucide-react";
import { useState } from "react";
import { SearchField } from "@/components/LayoutToggle";
import { EmptyState, Page } from "@/components/Page";
import { Button } from "@/components/ui/button";
import { formatDay } from "@/lib/format";
import { useApp } from "@/state/app";

/** Rooms I archived, latest first: open one to read it, or bring it back. */
export function ArchivedRoomsPage() {
  const allRooms = useApp((s) => s.rooms);
  const [query, setQuery] = useState("");
  const archived = allRooms
    .filter((r) => r.archivedAt !== null)
    .sort((a, b) => (b.archivedAt ?? 0) - (a.archivedAt ?? 0));
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  const shown = archived.filter((r) => words.every((w) => `${r.name} ${r.topic}`.toLowerCase().includes(w)));
  const { selectRoom, archiveRoom } = useApp.getState();

  return (
    <Page title="Archived">
      {archived.length === 0 ? (
        <EmptyState icon={<Archive />} title="No archived rooms">
          <p>
            Archive a room from its ⋯ menu to tidy the sidebar. Its messages stay here to read, and you can
            bring it back at any time.
          </p>
        </EmptyState>
      ) : (
        <div className="mx-auto max-w-3xl px-5 py-5">
          <div className="mb-4">
            <SearchField value={query} onChange={setQuery} label="Search archived rooms" />
          </div>
          {shown.length === 0 ? (
            <p className="py-10 text-center text-[13px] text-muted-foreground">No archived rooms match.</p>
          ) : (
            <ul aria-label="Archived rooms" className="space-y-2">
              {shown.map((room) => (
                <li key={room.id} className="flex items-center gap-3 rounded-xl border border-border p-3.5">
                  <button
                    type="button"
                    onClick={() => selectRoom(room.id)}
                    className="flex min-w-0 flex-1 items-center gap-3 text-left"
                  >
                    <span className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-muted text-muted-foreground">
                      <Hash className="size-4" aria-hidden />
                    </span>
                    <span className="min-w-0">
                      <span className="block truncate text-[14px] font-medium hover:underline">
                        {room.name}
                      </span>
                      <span className="block truncate text-[12px] text-muted-foreground">
                        Archived {formatDay(room.archivedAt ?? 0)}
                        {room.topic && ` · ${room.topic}`}
                      </span>
                    </span>
                  </button>
                  <Button
                    size="sm"
                    variant="secondary"
                    aria-label={`Unarchive #${room.name}`}
                    onClick={() => void archiveRoom(room.id, false)}
                  >
                    <ArchiveRestore /> Unarchive
                  </Button>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </Page>
  );
}
