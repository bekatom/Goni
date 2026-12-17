import { useCallback, useEffect, useRef, useState } from "react";

/** The part of the system webview's speech recognition Goni uses; TypeScript has no types for it. */
type SpeechResult = { readonly isFinal: boolean; readonly 0: { readonly transcript: string } };
export type Recognition = {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  onresult: ((event: { results: ArrayLike<SpeechResult> }) => void) | null;
  onstart: (() => void) | null;
  onerror: ((event: { error: string; message?: string }) => void) | null;
  onend: (() => void) | null;
  start(): void;
  stop(): void;
  abort(): void;
};

function recognizer(): (new () => Recognition) | undefined {
  return (window as { webkitSpeechRecognition?: new () => Recognition }).webkitSpeechRecognition;
}

/** Languages macOS can turn into text (Apple offers no Georgian). */
export const DICTATION_LANGUAGES = [
  "ar-SA",
  "ca-ES",
  "cs-CZ",
  "da-DK",
  "de-AT",
  "de-CH",
  "de-DE",
  "el-GR",
  "en-AU",
  "en-CA",
  "en-GB",
  "en-IE",
  "en-IN",
  "en-NZ",
  "en-US",
  "en-ZA",
  "es-ES",
  "es-MX",
  "es-US",
  "fi-FI",
  "fr-BE",
  "fr-CA",
  "fr-CH",
  "fr-FR",
  "he-IL",
  "hi-IN",
  "hr-HR",
  "hu-HU",
  "id-ID",
  "it-CH",
  "it-IT",
  "ja-JP",
  "ko-KR",
  "ms-MY",
  "nb-NO",
  "nl-BE",
  "nl-NL",
  "pl-PL",
  "pt-BR",
  "pt-PT",
  "ro-RO",
  "ru-RU",
  "sk-SK",
  "sv-SE",
  "th-TH",
  "tr-TR",
  "uk-UA",
  "vi-VN",
  "zh-CN",
  "zh-HK",
  "zh-TW",
];

const STORAGE_KEY = "goni.dictationLanguage";

/** The chosen language, or else the Mac's if it can be dictated, or else English. */
export function dictationLanguage(
  storage: Pick<Storage, "getItem"> = localStorage,
  system = navigator.language,
): string {
  const saved = storage.getItem(STORAGE_KEY);
  if (saved && DICTATION_LANGUAGES.includes(saved)) return saved;
  const base = system.split("-")[0];
  return (
    DICTATION_LANGUAGES.find((l) => l === system) ??
    DICTATION_LANGUAGES.find((l) => l === `${base}-${base?.toUpperCase()}`) ??
    (base === "en" ? undefined : DICTATION_LANGUAGES.find((l) => l.startsWith(`${base}-`))) ??
    "en-US"
  );
}

export function saveDictationLanguage(language: string) {
  localStorage.setItem(STORAGE_KEY, language);
}

/** "German (Germany)" */
export function languageName(language: string): string {
  return (
    new Intl.DisplayNames(["en"], { type: "language", languageDisplay: "standard" }).of(language) ?? language
  );
}

/** Spoken text put between what is before and after the caret, with spaces where they are missing. */
export function insertSpoken(before: string, spoken: string, after: string): { text: string; caret: number } {
  const words = spoken.trim();
  if (!words) return { text: before + after, caret: before.length };
  const start = before + (before && !/\s$/.test(before) ? " " : "") + words;
  return { text: start + (after && !/^[\s.,!?;:)]/.test(after) ? " " : "") + after, caret: start.length };
}

/** What to tell me when dictation fails; null when there is nothing to say. */
function problem(error: string, details: string, language: string): string | null {
  // WebKit refuses a hidden page with the same error as a missing permission.
  if (/not visible/i.test(details)) return "Dictation stopped because Goni's window was hidden.";
  switch (error) {
    case "aborted":
    case "no-speech":
      return null;
    case "not-allowed":
    case "service-not-allowed":
      return "Goni can't listen yet. In System Settings → Privacy & Security, allow Goni under Microphone and under Speech Recognition. Dictation must also be on in Keyboard settings.";
    case "audio-capture":
      return "No microphone was found.";
    case "language-not-supported":
      return `This Mac can't dictate in ${languageName(language)}. Choose another language in Settings.`;
    case "network":
      return "Dictation in this language needs the internet. Check your connection.";
    default:
      return "Dictation stopped working. Try again.";
  }
}

/**
 * Dictation for a text field. `start` listens until `stop` (which keeps the last words) or `cancel`
 * (which drops what hasn't arrived yet); `onText` gets everything heard so far, each time it grows.
 */
export function useDictation(onError: (message: string) => void) {
  const [listening, setListening] = useState(false);
  /** macOS has the microphone open: after any permission requests, not just after the click. */
  const [hearing, setHearing] = useState(false);
  const [heardText, setHeardText] = useState("");
  const current = useRef<Recognition | null>(null);

  const cancel = useCallback(() => {
    const recognition = current.current;
    current.current = null;
    setListening(false);
    setHearing(false);
    recognition?.abort();
  }, []);

  const stop = useCallback(() => {
    setListening(false);
    setHearing(false);
    current.current?.stop();
  }, []);

  const start = useCallback(
    (onText: (heard: string) => void) => {
      const Recognizer = recognizer();
      if (!Recognizer) return;
      // Under `pnpm dev`, macOS asks for the microphone in the name of the terminal that started Goni, and
      // closes Goni at once if that program doesn't declare speech recognition.
      if (import.meta.env.MODE === "development") {
        onError("Dictation works only in the built app: run pnpm build, then open Goni.app.");
        return;
      }
      cancel();
      const language = dictationLanguage();

      function listen(before: string) {
        if (!Recognizer) return;
        const recognition = new Recognizer();
        let heard = "";
        let failed = false;
        let stopped = false;
        recognition.lang = language;
        recognition.continuous = true;
        recognition.interimResults = true;
        // After a cancel, whatever still arrives belongs to nothing.
        const live = () => current.current === recognition;
        recognition.onstart = () => {
          if (live() && !stopped) setHearing(true);
        };
        recognition.onresult = ({ results }) => {
          if (!live()) return;
          heard = Array.from(results, (r) => r[0].transcript.trim())
            .filter(Boolean)
            .join(" ");
          const all = `${before} ${heard}`.trim();
          setHeardText(all);
          onText(all);
        };
        recognition.onerror = ({ error, message: details = "" }) => {
          if (!live()) return;
          failed = true;
          const message = problem(error, details, language);
          if (message) onError(message);
        };
        recognition.onend = () => {
          if (!live()) return;
          current.current = null;
          // macOS ends a long dictation by itself: carry on, unless I stopped or it heard nothing.
          if (!stopped && !failed && heard) listen(`${before} ${heard}`.trim());
          else {
            setListening(false);
            setHearing(false);
          }
        };
        const end = recognition.stop.bind(recognition);
        recognition.stop = () => {
          stopped = true;
          end();
        };
        current.current = recognition;
        try {
          recognition.start();
          setListening(true);
        } catch {
          current.current = null;
          setListening(false);
          onError("Dictation stopped working. Try again.");
        }
      }
      setHeardText("");
      listen("");
    },
    [cancel, onError],
  );

  // The microphone never stays on after the field is gone.
  useEffect(() => cancel, [cancel]);

  return { supported: recognizer() !== undefined, listening, hearing, heard: heardText, start, stop, cancel };
}
