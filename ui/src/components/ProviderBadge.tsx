import type { Provider } from "@/lib/types";
import { providerName } from "@/state/workspace";

export function ProviderBadge({ provider }: { provider: Provider }) {
  return (
    <span className="shrink-0 rounded-full bg-muted px-1.5 py-px text-[11px] font-medium text-muted-foreground">
      {providerName(provider)}
    </span>
  );
}
