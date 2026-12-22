import { useMemo } from "react";
import { DmLine, RoomLine, useOpen, usePlaces } from "@/components/Places";
import { Label } from "@/components/ui";

/** Without a name to look for, the places I used last. */
const RECENT = 8;

type Props = {
  query: string;
  /** Lists every place, not only the last ones. */
  all?: boolean;
  /** Before one opens. */
  onOpen?: () => void;
};

/** Rooms and agents to open, by name. */
export function JumpTo({ query, all, onOpen }: Props) {
  const open = useOpen();
  const { rooms, dms } = usePlaces();
  const name = query.trim().replace(/^[#@]/, "").toLowerCase();
  const found = useMemo(() => {
    const places = [
      ...dms.map((dm) => ({ id: dm.agent.id, name: dm.agent.name, at: dm.room?.lastActivityAt ?? 0, dm })),
      ...rooms.map((room) => ({ id: room.id, name: room.name, at: room.lastActivityAt, room })),
    ]
      .filter((p) => p.name.toLowerCase().includes(name))
      .sort((a, b) => b.at - a.at);
    return all || name ? places : places.slice(0, RECENT);
  }, [rooms, dms, name, all]);
  if (found.length === 0) return null;
  return (
    <>
      <Label size={13} bold muted style={{ paddingHorizontal: 18, paddingBottom: 4 }}>
        {name || all ? "Rooms and agents" : "Recent"}
      </Label>
      {found.map((p) =>
        "dm" in p ? (
          <DmLine
            key={p.id}
            dm={p.dm}
            onPress={() => {
              onOpen?.();
              void open.dm(p.dm);
            }}
          />
        ) : (
          <RoomLine
            key={p.id}
            room={p.room}
            onPress={() => {
              onOpen?.();
              open.room(p.id);
            }}
          />
        ),
      )}
    </>
  );
}
