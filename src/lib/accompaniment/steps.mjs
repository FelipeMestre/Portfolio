// The step language of the accompaniment model. A step is a row of seven integers, one per field of
// vocab.json (`V`), which ships beside the model: [type, beats, position, pitch, duration, velocity, chord],
// with 0 for a field the step does not use.
// A note is { start, length, pitch, velocity }: start and length in sixteenth-note steps counted from
// the first bar, pitch as a MIDI number, velocity 0..127.

export const TYPE = 0, BEATS = 1, POSITION = 2, PITCH = 3, DURATION = 4, VELOCITY = 5, CHORD = 6;

export const stepsPerBar = (beats, V) => beats * V.STEPS_PER_BEAT;

export function row(type, fields = {}) {
  const step = [type, 0, 0, 0, 0, 0, 0];
  for (const [field, value] of Object.entries(fields)) step[field] = value;
  return step;
}

// Melody notes -> encoder rows: one BAR row per bar (empty bars included), then a NOTE row per note in time order.
export function encodeMelody(notes, { beats, bars }, V) {
  const barSteps = stepsPerBar(beats, V);
  const maxDuration = V.FIELD_SIZES[DURATION] - 1;
  const sorted = [...notes].sort((a, b) => a.start - b.start || a.pitch - b.pitch);
  const rows = [];
  for (let bar = 0; bar < bars; bar++) {
    rows.push(row(V.TYPES.BAR, { [BEATS]: beats }));
    for (const note of sorted) {
      if (Math.floor(note.start / barSteps) !== bar) continue;
      rows.push(row(V.TYPES.NOTE, {
        [POSITION]: (note.start % barSteps) + 1,
        [PITCH]: note.pitch + 1,
        [DURATION]: Math.min(Math.max(note.length, 1), maxDuration),
        [VELOCITY]: Math.min(Math.floor((note.velocity * V.VELOCITY_BINS) / 128), V.VELOCITY_BINS - 1) + 1,
      }));
    }
  }
  return rows.slice(0, V.ENCODER_LENGTH); // the longest melody the encoder was trained on
}

// Rows -> the notes of the NOTE rows and the chords of the CHORD rows, both placed by the BAR rows.
// A chord is { start, root, quality }: root 0..11 from C, quality one of V.QUALITIES; both null for "no chord".
export function decodeSteps(steps, V) {
  const velocityStep = 128 / V.VELOCITY_BINS;
  const notes = [], chords = [];
  let barStart = 0, barSteps = 0;
  for (const step of steps) {
    const start = barStart + step[POSITION] - 1;
    if (step[TYPE] === V.TYPES.BAR) {
      barStart += barSteps;
      barSteps = stepsPerBar(step[BEATS], V);
    } else if (step[TYPE] === V.TYPES.NOTE && step[PITCH] && step[DURATION]) {
      notes.push({ start, length: step[DURATION], pitch: step[PITCH] - 1, velocity: (step[VELOCITY] - 1) * velocityStep + velocityStep / 2 });
    } else if (step[TYPE] === V.TYPES.CHORD && step[CHORD]) {
      const none = step[CHORD] === V.NO_CHORD;
      chords.push({
        start,
        root: none ? null : Math.floor((step[CHORD] - 1) / V.QUALITIES.length),
        quality: none ? null : V.QUALITIES[(step[CHORD] - 1) % V.QUALITIES.length],
      });
    }
  }
  return { notes, chords };
}

// Samples one value of a field among the allowed ones, from the top k of them.
export function sample(logits, allowed, { k = 20, temperature = 1, random = Math.random } = {}) {
  const top = [...allowed].sort((a, b) => logits[b] - logits[a]).slice(0, k);
  const weights = top.map((value) => Math.exp((logits[value] - logits[top[0]]) / temperature));
  let pick = random() * weights.reduce((sum, weight) => sum + weight, 0);
  for (let i = 0; i < top.length; i++) if ((pick -= weights[i]) <= 0) return top[i];
  return top[top.length - 1];
}
