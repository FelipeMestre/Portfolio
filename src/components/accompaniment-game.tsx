"use client";

import { useEffect, useRef, useState } from "react";
import { Eraser, Play, Sparkles, Square, Undo2, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { blip, play } from "@/lib/accompaniment/audio.mjs";
import { afterHero } from "@/lib/preload";

type Note = { start: number; length: number; pitch: number; velocity: number };
type Status = { kind: "idle" | "loading" | "writing" | "done" | "empty" | "error"; bar?: number };
type Chord = { start: number; root: number | null; quality: string | null };
type Reply = { id: number; type: "ready" | "progress" | "done" | "error"; bar?: number; notes?: Note[]; chords?: Chord[] };

const BARS = 4; // the model was trained on windows of four to eight bars
const beats = 4; // 4/4, what the model was trained on
const STEPS_PER_BEAT = 4; // a sixteenth-note grid
const LOW = 60; // C4
const HIGH = 84; // C6
const MAX_LENGTH = 32; // the longest note the duration field can spell
const VELOCITY = 80;
const REVEAL_SECONDS = 0.6; // how long the written piano part takes to appear, first note to last
const SCAN_SECONDS = 1.6; // one pass of the loading scan; site.css runs .game__scan for the same time
const MIN_BPM = 40;
const MAX_BPM = 220;
const NAMES = ["C", "C♯", "D", "D♯", "E", "F", "F♯", "G", "G♯", "A", "A♯", "B"];
const LENGTHS = [
  { steps: 1, label: "Sixteenth" },
  { steps: 2, label: "Eighth" },
  { steps: 4, label: "Quarter" },
  { steps: 8, label: "Half" },
];

const note = (start: number, length: number, pitch: number): Note => ({ start, length, pitch, velocity: VELOCITY });
// an original pop hook in C major, written for this page so no existing song is quoted.
// One syncopated bar repeated over the four chords pop leans on most: C, G, A minor, F.
const OPENING = [
  note(0, 2, 76), note(2, 2, 76), note(4, 3, 79), note(7, 3, 76), note(10, 2, 74), note(12, 4, 72),
  note(16, 2, 74), note(18, 2, 74), note(20, 3, 79), note(23, 3, 74), note(26, 2, 71), note(28, 4, 74),
  note(32, 2, 72), note(34, 2, 72), note(36, 3, 76), note(39, 3, 72), note(42, 2, 69), note(44, 4, 72),
  note(48, 2, 69), note(50, 2, 72), note(52, 3, 77), note(55, 3, 76), note(58, 2, 74), note(60, 4, 72),
];

// how each chord quality of the model's vocabulary is written after the root
const QUALITY: Record<string, string> = { maj: "", min: "m", dim: "dim", aug: "aug", sus: "sus", "7": "7", maj7: "maj7", min7: "m7" };
const chordName = ({ root, quality }: Chord) => (root === null || quality === null ? "N.C." : NAMES[root] + QUALITY[quality]);
const pitchName = (pitch: number) => NAMES[pitch % 12] + (Math.floor(pitch / 12) - 1);
const isSharp = (pitch: number) => NAMES[pitch % 12].length > 1;
const clamp = (value: number, min: number, max: number) => Math.min(Math.max(value, min), max);
const covers = (candidate: Note, step: number, pitch: number) => candidate.pitch === pitch && candidate.start <= step && step < candidate.start + candidate.length;
const fit = (notes: Note[], total: number) => notes.filter((n) => n.start < total).map((n) => ({ ...n, length: Math.min(n.length, total - n.start) }));

function statusText({ kind, bar = 0 }: Status, count: number) {
  switch (kind) {
    case "loading": return "Loading the model.";
    case "writing": return `Writing the piano part: bar ${Math.max(bar, 1)} of ${BARS}.`;
    case "done": return `${count} piano notes written. Enrich again for a different take.`;
    case "empty": return "The model wrote no notes this time. Enrich again.";
    case "error": return "Unable to run the model. Check your connection and try again.";
    default: return "Click the grid to add or remove a note.";
  }
}

export function AccompanimentGame() {
  const [notes, setNotes] = useState(OPENING);
  const [result, setResult] = useState<Note[] | null>(null);
  const [chords, setChords] = useState<Chord[]>([]); // the harmony the model inferred for the written part
  const [tempo, setTempo] = useState("100"); // kept as typed, so the field never rewrites itself
  const [noteLength, setNoteLength] = useState(4);
  const [status, setStatus] = useState<Status>({ kind: "idle" });
  const [playing, setPlaying] = useState<"melody" | "result" | null>(null);
  const [draft, setDraft] = useState<{ start: number; end: number; pitch: number } | null>(null);
  const [cursor, setCursor] = useState({ step: 0, pitch: 72 });

  const context = useRef<AudioContext | null>(null);
  const playback = useRef<ReturnType<typeof play> | null>(null);
  const worker = useRef<Worker | null>(null);
  const run = useRef(0); // the newest Enrich request; replies to older ones are dropped
  const plot = useRef<SVGSVGElement>(null);
  const playhead = useRef<SVGLineElement>(null);
  const pressed = useRef<{ start: number; pitch: number; remove?: Note } | null>(null);

  const total = BARS * beats * STEPS_PER_BEAT;
  const written = result ?? [];
  const low = Math.min(LOW, ...written.map((n) => n.pitch));
  const high = Math.max(HIGH, ...written.map((n) => n.pitch));
  const rows = high - low + 1;
  const bpm = Number(tempo);
  const tempoOk = Number.isInteger(bpm) && bpm >= MIN_BPM && bpm <= MAX_BPM;
  const busy = status.kind === "loading" || status.kind === "writing";
  const at = { step: Math.min(cursor.step, total - 1), pitch: cursor.pitch };

  useEffect(() => {
    const audio = context, model = worker;
    return () => {
      model.current?.terminate();
      audio.current?.close();
    };
  }, []);

  // the model downloads in the background once the hero is up, so Enrich does not start with a wait
  useEffect(() => {
    let mounted = true;
    afterHero.then(() => mounted && spawn().postMessage({ type: "preload" }));
    return () => {
      mounted = false;
    };
  }, []);

  // the playhead follows the audio clock, which is what the notes were scheduled on
  useEffect(() => {
    if (!playing) return;
    let frame = requestAnimationFrame(function follow() {
      const sound = playback.current, clock = context.current;
      if (!sound || !clock) return;
      const step = (clock.currentTime - sound.startedAt) / sound.step;
      if (step >= total) return stop();
      const x = String(Math.max(step, 0));
      playhead.current?.setAttribute("x1", x);
      playhead.current?.setAttribute("x2", x);
      frame = requestAnimationFrame(follow);
    });
    return () => cancelAnimationFrame(frame);
  }, [playing, total]);

  function audio() {
    context.current ??= new AudioContext();
    if (context.current.state === "suspended") context.current.resume();
    return context.current;
  }

  function stop() {
    playback.current?.stop();
    playback.current = null;
    setPlaying(null);
  }

  function start(kind: "melody" | "result", piano = written) {
    stop();
    const voices = [...notes.map((n) => ({ ...n, melody: true })), ...(kind === "result" ? piano.map((n) => ({ ...n, melody: false })) : [])];
    playback.current = play(audio(), voices, bpm);
    setPlaying(kind);
  }

  function cancel() {
    run.current++;
    worker.current?.postMessage({ type: "cancel" });
    setStatus({ kind: "idle" });
  }

  // any change to the melody makes the written piano part stale
  function edit(next: Note[]) {
    cancel();
    stop();
    setResult(null);
    setChords([]);
    setNotes(next);
  }

  // drop the written piano part and keep the melody as it is
  function restore() {
    stop();
    setResult(null);
    setChords([]);
    setStatus({ kind: "idle" });
  }

  function add(start: number, pitch: number, length: number) {
    const size = clamp(length, 1, Math.min(MAX_LENGTH, total - start));
    edit([...notes.filter((n) => n.pitch !== pitch || n.start + n.length <= start || n.start >= start + size), note(start, size, pitch)]);
    blip(audio(), pitch);
  }

  function toggle(step: number, pitch: number) {
    const existing = notes.find((n) => covers(n, step, pitch));
    if (existing) edit(notes.filter((n) => n !== existing));
    else add(step, pitch, noteLength);
  }

  function spawn() {
    return (worker.current ??= new Worker(new URL("../lib/accompaniment/worker.mjs", import.meta.url), { type: "module" }));
  }

  function enrich() {
    stop();
    audio(); // unlocked by this click, so the result can play when it arrives
    const id = ++run.current;
    const model = spawn();
    model.onmessage = ({ data }: MessageEvent<Reply>) => {
      if (data.id !== run.current) return;
      if (data.type === "ready" || data.type === "progress") return setStatus({ kind: "writing", bar: data.bar });
      if (data.type === "error") return setStatus({ kind: "error" });
      const piano = fit(data.notes ?? [], total);
      setResult(piano);
      setChords((data.chords ?? []).filter((chord) => chord.start < total));
      setStatus({ kind: piano.length ? "done" : "empty" });
      if (piano.length) start("result", piano);
    };
    setResult(null);
    setChords([]);
    setStatus({ kind: "loading" });
    model.postMessage({ type: "generate", id, notes, beats, bars: BARS });
  }

  function cell(event: React.PointerEvent) {
    const box = plot.current!.getBoundingClientRect();
    return {
      step: clamp(Math.floor(((event.clientX - box.left) / box.width) * total), 0, total - 1),
      pitch: high - clamp(Math.floor(((event.clientY - box.top) / box.height) * rows), 0, rows - 1),
    };
  }

  function onPointerDown(event: React.PointerEvent) {
    const { step, pitch } = cell(event);
    if (event.button !== 0 || pitch < LOW || pitch > HIGH) return;
    pressed.current = { start: step, pitch, remove: notes.find((n) => covers(n, step, pitch)) };
    setCursor({ step, pitch });
    // a finger keeps scrolling the roll; only a mouse or pen drags a note longer
    if (event.pointerType !== "touch") event.currentTarget.setPointerCapture(event.pointerId);
  }

  function onPointerMove(event: React.PointerEvent) {
    const press = pressed.current;
    if (!press || press.remove || event.pointerType === "touch") return;
    const end = Math.max(cell(event).step, press.start);
    if (end > press.start || draft) setDraft({ start: press.start, end, pitch: press.pitch });
  }

  function onPointerUp() {
    const press = pressed.current;
    pressed.current = null;
    setDraft(null);
    if (!press) return;
    if (press.remove) edit(notes.filter((n) => n !== press.remove));
    else add(press.start, press.pitch, draft ? draft.end - draft.start + 1 : noteLength);
  }

  function onPointerCancel() {
    pressed.current = null;
    setDraft(null);
  }

  function onKeyDown(event: React.KeyboardEvent) {
    const move = ({ ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, 1], ArrowDown: [0, -1] } as Record<string, number[]>)[event.key];
    if (move) setCursor({ step: clamp(at.step + move[0], 0, total - 1), pitch: clamp(at.pitch + move[1], LOW, HIGH) });
    else if (event.key === "Enter" || event.key === " ") toggle(at.step, at.pitch);
    else return;
    event.preventDefault();
  }

  const row = (pitch: number) => high - pitch;
  // delay, in seconds, staggers the note's animation by where it sits on the roll
  const bar = (n: Note, className: string, delay: number) => (
    <rect key={`${n.start}-${n.pitch}-${n.length}`} className={className} x={n.start + 0.08} y={row(n.pitch) + 0.1} width={n.length - 0.16} height={0.8} style={{ animationDelay: `${delay.toFixed(3)}s` }}>
      <title>{`${pitchName(n.pitch)}, bar ${Math.floor(n.start / (beats * STEPS_PER_BEAT)) + 1}`}</title>
    </rect>
  );
  const where = `${pitchName(at.pitch)}, bar ${Math.floor(at.step / (beats * STEPS_PER_BEAT)) + 1}, step ${(at.step % (beats * STEPS_PER_BEAT)) + 1}`;

  return (
    <div className="game" data-ground="ink" data-state={status.kind}>
      <div className="game__head">
        <h4 className="game__ask">Write a melody. Get the piano.</h4>
        <p className="game__note">The encoder reads your whole melody at once. The decoder then names the chord of each bar and writes the piano one note at a time, looking at the melody and at what it has already written.</p>
      </div>

      <div className="game__controls">
        <label className="game__field">
          <span>Tempo, BPM</span>
          <input type="number" inputMode="numeric" min={MIN_BPM} max={MAX_BPM} step={1} value={tempo} onChange={(event) => setTempo(event.target.value)} aria-invalid={!tempoOk} />
        </label>
        <label className="game__field">
          <span>New note length</span>
          <select value={noteLength} onChange={(event) => setNoteLength(Number(event.target.value))}>
            {LENGTHS.map(({ steps, label }) => <option key={steps} value={steps}>{label}</option>)}
          </select>
        </label>
      </div>

      <div className="game__scroll">
        <div className="game__sheet" style={{ "--cols": total, "--rows": rows } as React.CSSProperties}>
          {/* always there, so the roll does not jump when the chords arrive */}
          <ol className="game__chords" aria-label="Chords the model inferred">
            {chords.map((chord) => (
              <li key={chord.start} style={{ "--at": chord.start / total, animationDelay: `${((chord.start / total) * REVEAL_SECONDS).toFixed(3)}s` } as React.CSSProperties}>{chordName(chord)}</li>
            ))}
          </ol>
          <div className="game__keys" aria-hidden="true">
            {Array.from({ length: rows }, (_, i) => high - i).filter((pitch) => pitch % 12 === 0).map((pitch) => (
              <span key={pitch} style={{ insetBlockStart: `calc(${row(pitch) + 0.5} * var(--row))` }}>{pitchName(pitch)}</span>
            ))}
          </div>
          <div
            className="game__roll"
            tabIndex={0}
            role="application"
            aria-label="Melody editor. Arrow keys move the cursor, Enter adds or removes a note."
            aria-describedby="game-where"
            onKeyDown={onKeyDown}
          >
            <svg ref={plot} viewBox={`0 0 ${total} ${rows}`} preserveAspectRatio="none" aria-hidden="true" onPointerDown={onPointerDown} onPointerMove={onPointerMove} onPointerUp={onPointerUp} onPointerCancel={onPointerCancel}>
              {Array.from({ length: rows }, (_, i) => high - i).map((pitch) => (
                <rect key={pitch} className={pitch < LOW || pitch > HIGH ? "game__off" : isSharp(pitch) ? "game__sharp" : "game__natural"} x={0} y={row(pitch)} width={total} height={1} />
              ))}
              {Array.from({ length: total / STEPS_PER_BEAT + 1 }, (_, i) => i * STEPS_PER_BEAT).map((x) => (
                <line key={x} className={x % (beats * STEPS_PER_BEAT) === 0 ? "game__barline" : "game__beatline"} x1={x} x2={x} y1={0} y2={rows} />
              ))}
              {/* the written part comes in left to right over REVEAL_SECONDS */}
              {written.map((n) => bar(n, "game__piano", (n.start / total) * REVEAL_SECONDS))}
              {/* a melody note lights when the loading scan, one eighth of the roll wide, is centred on it */}
              {notes.map((n) => bar(n, "game__melody", ((n.start + total / 16) / (total * 1.125)) * SCAN_SECONDS))}
              {draft && <rect className="game__melody game__draft" x={draft.start + 0.08} y={row(draft.pitch) + 0.1} width={draft.end - draft.start + 1 - 0.16} height={0.8} />}
              <rect className="game__cursor" x={at.step} y={row(at.pitch)} width={1} height={1} />
              {playing && <line ref={playhead} className="game__playhead" x1={0} x2={0} y1={0} y2={rows} />}
            </svg>
            {/* loading: the scan sweeps the roll (site.css). Writing: it rests on the bar the model is on */}
            <span className="game__scan" aria-hidden="true" style={status.kind === "writing" ? { inlineSize: `${100 / BARS}%`, transform: `translateX(${(Math.max(status.bar ?? 1, 1) - 1) * 100}%)` } : undefined}></span>
          </div>
        </div>
      </div>
      <p className="sr-only" id="game-where" aria-live="polite">{`${where}: ${notes.some((n) => covers(n, at.step, at.pitch)) ? "note" : "empty"}`}</p>

      <ul className="game__legend">
        <li><i className="game__swatch game__swatch--melody" aria-hidden="true"></i>Your melody</li>
        <li><i className="game__swatch game__swatch--piano" aria-hidden="true"></i>The model’s piano, under the chords it inferred</li>
      </ul>

      <div className="game__actions">
        {/* one play button: once the piano part is written it plays the result, never the melody alone */}
        <Button variant="outline" disabled={!notes.length || (!tempoOk && !playing)} onClick={() => (playing ? stop() : start(written.length ? "result" : "melody"))}>
          {playing ? <Square className="icon" aria-hidden="true" /> : <Play className="icon" aria-hidden="true" />}
          {playing ? "Stop" : written.length ? "Play result" : "Play melody"}
        </Button>
        <Button disabled={!notes.length || (!tempoOk && !busy)} onClick={busy ? cancel : enrich}>
          {busy ? <X className="icon" aria-hidden="true" /> : <Sparkles className="icon" aria-hidden="true" />}
          {busy ? "Cancel" : result ? "Enrich again" : "Enrich"}
        </Button>
        <Button variant="outline" disabled={!written.length} onClick={restore}>
          <Undo2 className="icon" aria-hidden="true" />
          Restore melody
        </Button>
        <Button variant="outline" disabled={!notes.length} onClick={() => edit([])}>
          <Eraser className="icon" aria-hidden="true" />
          Clear melody
        </Button>
      </div>
      <p className="game__status" role="status">
        {busy && tempoOk && <span className="game__eq" aria-hidden="true"><i></i><i></i><i></i></span>}
        {!tempoOk ? `Enter a tempo from ${MIN_BPM} to ${MAX_BPM} BPM to play.` : notes.length ? statusText(status, written.length) : "The grid is empty. Click it to add a note."}
      </p>
    </div>
  );
}
