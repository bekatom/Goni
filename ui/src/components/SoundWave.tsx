import { useEffect, useRef, useState } from "react";

/** Enough to fill the widest composer; what doesn't fit is cut off on the left. */
const BARS = 240;
const STEP_MS = 80;
/** A long phrase that arrives at once shows only its end, so the wave never lags behind me. */
const MAX_WAITING = 12;
const QUIET = Array.from({ length: BARS }, (_, id) => ({ id, level: 0 }));

/** The bars for newly heard words: a letter each, taller for vowels, and a gap for a space. */
export function barsFor(before: string, heard: string): number[] {
  // macOS also rewrites earlier words: a change that adds nothing still shows as one bar.
  const added = Math.min(Math.max(heard.length - before.length, 1), MAX_WAITING);
  return Array.from(heard.slice(-added), (letter) => {
    if (/\s/.test(letter)) return 0.1;
    const varied = (letter.charCodeAt(0) % 5) / 10;
    return /[aeiouy]/i.test(letter) ? 0.6 + varied : 0.2 + varied;
  });
}

/**
 * Shows that macOS hears me: dots while nothing is heard, bars as words arrive, newest on the right.
 * It follows the words, not the volume: reading the volume would open the microphone a second time,
 * beside dictation, and that can jam the Mac's sound.
 */
export function SoundWave({ heard }: { heard: string }) {
  const [bars, setBars] = useState(QUIET);
  const waiting = useRef<number[]>([]);
  const before = useRef("");

  useEffect(() => {
    if (heard === before.current) return;
    waiting.current = [...waiting.current, ...barsFor(before.current, heard)].slice(-MAX_WAITING);
    before.current = heard;
  }, [heard]);

  useEffect(() => {
    const timer = setInterval(() => {
      const level = waiting.current.shift() ?? 0;
      setBars((all) => [...all.slice(1), { id: (all[all.length - 1]?.id ?? 0) + 1, level }]);
    }, STEP_MS);
    return () => clearInterval(timer);
  }, []);

  return (
    <div
      role="img"
      aria-label="Listening"
      className="mb-1 flex h-7 items-center justify-end gap-[5px] overflow-hidden px-2"
    >
      {bars.map(({ id, level }) => (
        <span
          key={id}
          className="w-0.5 shrink-0 rounded-full bg-muted-foreground"
          style={{ height: `${Math.round(2 + level * 20)}px` }}
        />
      ))}
    </div>
  );
}
