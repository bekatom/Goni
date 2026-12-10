import { LanguageDescription } from "@codemirror/language";
import { languages } from "@codemirror/language-data";
import { MergeView } from "@codemirror/merge";
import { Compartment, EditorState, type Extension } from "@codemirror/state";
import { oneDark } from "@codemirror/theme-one-dark";
import { EditorView } from "@codemirror/view";
import { basicSetup } from "codemirror";
import { useEffect, useRef } from "react";
import { cn } from "@/lib/utils";
import { useTheme } from "@/state/theme";

const baseTheme = EditorView.theme({
  "&": { height: "100%", fontSize: "12.5px", backgroundColor: "transparent" },
  ".cm-scroller": { fontFamily: "ui-monospace, SFMono-Regular, Menlo, monospace", lineHeight: "1.55" },
  ".cm-gutters": { backgroundColor: "transparent", border: "none" },
  "&.cm-focused": { outline: "none" },
});

function themeFor(dark: boolean): Extension {
  return dark ? oneDark : [];
}

/** Loads the language's highlighting (on demand) into a compartment. */
async function loadLanguage(name: string): Promise<Extension> {
  if (!name) return [];
  const description = LanguageDescription.matchLanguageName(languages, name, true);
  if (!description) return [];
  try {
    return await description.load();
  } catch {
    return [];
  }
}

type Props = {
  value: string;
  language: string;
  readOnly?: boolean;
  onChange?: (value: string) => void;
  label: string;
  className?: string;
};

/** Source in CodeMirror: highlighted and read-only, or editable with `onChange`. */
export function CodeEditor({ value, language, readOnly = false, onChange, label, className }: Props) {
  const host = useRef<HTMLDivElement>(null);
  const view = useRef<EditorView | null>(null);
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;
  const dark = useTheme((s) => s.resolved === "dark");
  const compartments = useRef({ language: new Compartment(), theme: new Compartment() });

  // biome-ignore lint/correctness/useExhaustiveDependencies: the editor is made once; value, theme and language are pushed in below.
  useEffect(() => {
    if (!host.current) return;
    const { language: lang, theme } = compartments.current;
    const editor = new EditorView({
      parent: host.current,
      state: EditorState.create({
        doc: value,
        extensions: [
          basicSetup,
          baseTheme,
          EditorView.lineWrapping,
          lang.of([]),
          theme.of(themeFor(dark)),
          EditorState.readOnly.of(readOnly),
          EditorView.editable.of(!readOnly),
          EditorView.contentAttributes.of({ "aria-label": label }),
          EditorView.updateListener.of((update) => {
            if (update.docChanged) onChangeRef.current?.(update.state.doc.toString());
          }),
        ],
      }),
    });
    view.current = editor;
    return () => {
      editor.destroy();
      view.current = null;
    };
  }, [readOnly]);

  useEffect(() => {
    const editor = view.current;
    if (editor && editor.state.doc.toString() !== value) {
      editor.dispatch({ changes: { from: 0, to: editor.state.doc.length, insert: value } });
    }
  }, [value]);

  useEffect(() => {
    view.current?.dispatch({ effects: compartments.current.theme.reconfigure(themeFor(dark)) });
  }, [dark]);

  useEffect(() => {
    let current = true;
    void loadLanguage(language).then((extension) => {
      if (current) view.current?.dispatch({ effects: compartments.current.language.reconfigure(extension) });
    });
    return () => {
      current = false;
    };
  }, [language]);

  return <div ref={host} className={cn("h-full min-h-0 overflow-hidden", className)} />;
}

/** Two versions side by side with their differences marked. */
export function CompareView({
  before,
  after,
  language,
  className,
}: {
  before: string;
  after: string;
  language: string;
  className?: string;
}) {
  const host = useRef<HTMLDivElement>(null);
  const dark = useTheme((s) => s.resolved === "dark");

  useEffect(() => {
    if (!host.current) return;
    let merge: MergeView | null = null;
    let current = true;
    void loadLanguage(language).then((lang) => {
      if (!current || !host.current) return;
      const extensions = [
        basicSetup,
        baseTheme,
        EditorView.lineWrapping,
        lang,
        themeFor(dark),
        EditorState.readOnly.of(true),
        EditorView.editable.of(false),
      ];
      merge = new MergeView({
        a: { doc: before, extensions },
        b: { doc: after, extensions },
        parent: host.current,
        collapseUnchanged: { margin: 3, minSize: 6 },
        gutter: true,
      });
    });
    return () => {
      current = false;
      merge?.destroy();
    };
  }, [before, after, language, dark]);

  return <div ref={host} className={cn("min-h-0 overflow-auto", className)} />;
}
