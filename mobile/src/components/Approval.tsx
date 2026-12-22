import { useEffect, useState } from "react";
import { View } from "react-native";
import { useShallow } from "zustand/react/shallow";
import { Button, Label } from "@/components/ui";
import { buttons, pieces } from "@/lib/approvals";
import { confirmMe } from "@/lib/confirm";
import { useColors } from "@/lib/theme";
import type { PermissionRequest } from "@/lib/types";
import { useGoni } from "@/state/goni";

/** The next card can appear right under my finger: a second tap must not answer it unread. */
const SETTLE = 800;

/** What an agent asks for under its message. */
export function Approvals({ messageId }: { messageId: string }) {
  const requests = useGoni(useShallow((s) => s.waiting.filter((r) => r.messageId === messageId)));
  if (requests.length === 0) return null;
  return (
    <View style={{ gap: 8, marginTop: 6 }}>
      {requests.map((request) => (
        <Approval key={request.id} request={request} />
      ))}
    </View>
  );
}

/** Whole and as plain text, however long: what I read above the button is what happens. */
function Whole({ text, bold, size }: { text: string; bold?: boolean; size: number }) {
  // The pieces never change their order, so their place names them.
  const parts = pieces(text).map((part, i) => ({ part, id: `${i}` }));
  return parts.map(({ part, id }) => (
    <Label key={id} size={size} bold={bold} selectable>
      {part}
    </Label>
  ));
}

export function Approval({ request }: { request: PermissionRequest }) {
  const colors = useColors();
  const online = useGoni((s) => s.status === "online");
  const respond = useGoni((s) => s.respond);
  const [busy, setBusy] = useState(false);
  const [settled, setSettled] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setSettled(true), SETTLE);
    return () => clearTimeout(timer);
  }, []);
  const disabled = busy || !settled || !online;
  const { allow, decline } = buttons(request);

  const answer = async (yes: boolean) => {
    setBusy(true);
    try {
      if (!yes || (await confirmMe(`${allow}: ${request.title}`))) await respond(request.id, yes);
    } finally {
      setBusy(false);
    }
  };

  return (
    <View
      style={{
        padding: 12,
        gap: 10,
        borderRadius: 12,
        borderWidth: 1,
        borderColor: colors.primary,
        backgroundColor: colors.primarySoft,
      }}
    >
      <View>
        <Whole text={request.title} bold size={15} />
      </View>
      {request.details.length > 0 && (
        <View style={{ padding: 10, gap: 10, borderRadius: 8, backgroundColor: colors.background }}>
          {request.details.map(({ label, value }) => (
            <View key={`${label}\n${value}`}>
              <Label size={12} muted>
                {label}
              </Label>
              <Whole text={value} size={14} />
            </View>
          ))}
        </View>
      )}
      {allow === null && (
        <Label size={13} muted>
          This can only be allowed on your Mac.
        </Label>
      )}
      <View style={{ flexDirection: "row", gap: 8 }}>
        <View style={{ flex: 1 }}>
          <Button quiet title={decline} disabled={disabled} onPress={() => void answer(false)} />
        </View>
        {allow !== null && (
          <View style={{ flex: 1 }}>
            <Button title={allow} disabled={disabled} onPress={() => void answer(true)} />
          </View>
        )}
      </View>
    </View>
  );
}
