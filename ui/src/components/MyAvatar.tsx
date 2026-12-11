import { cn } from "@/lib/utils";
import { useWorkspace } from "@/state/workspace";

const SIZES = {
  sm: "size-5 rounded-md text-[10px]",
  md: "size-8 rounded-lg text-[13px]",
  lg: "size-16 rounded-2xl text-[24px]",
};

/** My photo, or a "Y" on the primary colour when I haven't uploaded one. */
export function MyAvatar({ size = "md", className }: { size?: keyof typeof SIZES; className?: string }) {
  const avatar = useWorkspace((s) => s.myAvatar);
  if (avatar) {
    return (
      <img src={avatar} alt="" aria-hidden className={cn("shrink-0 object-cover", SIZES[size], className)} />
    );
  }
  return (
    <div
      aria-hidden
      className={cn(
        "flex shrink-0 items-center justify-center bg-primary font-semibold text-primary-foreground",
        SIZES[size],
        className,
      )}
    >
      Y
    </div>
  );
}
