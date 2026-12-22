import { ListTodo } from "lucide-react";
import { useState } from "react";
import { commands } from "@/bindings";
import { openLink } from "@/components/MessageParts";
import { renderInline } from "@/lib/markdown";
import type { TodoList } from "@/lib/types";
import { cn, errorMessage } from "@/lib/utils";
import { useApp } from "@/state/app";

/** Obsidian's links to notes, `[[Plans]]` and `[[Plans#Q1|the plan]]`, as the words they show. */
export function readableLinks(text: string): string {
  return text.replace(/!?\[\[([^\]|]+?)(?:\|([^\]]+))?\]\]/g, (_, target: string, alias?: string) =>
    (alias ?? target.replace(/\.md(?=$|#)/i, "")).trim(),
  );
}

/** Todo lists an agent showed from files in its folder. Ticking one changes its line in the file. */
export function TodoLists({ lists }: { lists: TodoList[] }) {
  if (lists.length === 0) return null;
  return (
    <div className="mt-1.5 flex flex-col gap-1.5">
      {lists.map((list) => (
        <TodoListCard key={list.id} list={list} />
      ))}
    </div>
  );
}

function TodoListCard({ list }: { list: TodoList }) {
  const [busy, setBusy] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const files = new Set(list.items.map((item) => item.file));
  const oneFile = files.size === 1 ? list.items[0]?.file : undefined;
  const open = list.items.filter((item) => !item.done).length;

  async function toggle(index: number, done: boolean) {
    setBusy(index);
    setError(null);
    try {
      const message = await commands.setTodoDone(list.id, index, done);
      useApp.getState().upsertMessage(message);
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(null);
    }
  }

  return (
    <section
      aria-label={list.title ?? "Todos"}
      className="w-full max-w-md rounded-lg border border-border bg-background px-3 py-2 shadow-sm"
    >
      <header className="mb-1 flex items-center gap-2 text-[12px] text-muted-foreground">
        <ListTodo className="size-3.5 shrink-0" aria-hidden />
        <span className="truncate font-medium text-foreground">{list.title ?? "Todos"}</span>
        <span className="ml-auto shrink-0">
          {open === 0 ? "All done" : `${open} open`}
          {oneFile && ` · ${oneFile}`}
        </span>
      </header>
      <ul className="flex flex-col">
        {list.items.map((item, index) => (
          <li key={`${item.file}:${item.line}:${item.text}`}>
            <label
              className={cn(
                "flex cursor-pointer items-start gap-2 rounded-md px-1 py-1 text-[13px] hover:bg-hover",
                busy !== null && "cursor-wait",
              )}
            >
              <input
                type="checkbox"
                checked={item.done}
                disabled={busy !== null}
                onChange={(e) => void toggle(index, e.target.checked)}
                className="mt-0.5 size-3.5 shrink-0 accent-primary"
              />
              <span
                className={cn(
                  "min-w-0 flex-1 break-words",
                  item.done && "text-muted-foreground line-through",
                )}
              >
                {renderInline(readableLinks(item.text), { onLink: openLink })}
              </span>
              {!oneFile && (
                <span
                  className="shrink-0 text-[11px] text-muted-foreground"
                  title={`${item.file}, line ${item.line}`}
                >
                  {item.file}
                </span>
              )}
            </label>
          </li>
        ))}
      </ul>
      {error && (
        <p role="alert" className="mt-1 px-1 text-[12px] text-destructive">
          {error}
        </p>
      )}
    </section>
  );
}
