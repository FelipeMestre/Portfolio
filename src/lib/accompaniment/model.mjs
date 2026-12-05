// The accompaniment transformer, behind whichever onnxruntime build the caller passes in:
// the CDN build in the browser worker, the npm package in the parity test.
// It ships as three models: the encoder reads the melody once, the decoder turns the steps written so far
// into one state per step, and the heads turn a state into the logits of every field of the next step.
import { BEATS, CHORD, DURATION, PITCH, POSITION, TYPE, VELOCITY, row, sample } from "./steps.mjs";

export async function createModel(ort, files, V) {
  const open = (bytes) => ort.InferenceSession.create(bytes, { executionProviders: ["wasm"] });
  const [encoder, decoder, heads] = await Promise.all([open(files.encoder), open(files.decoder), open(files.heads)]);
  const steps = (rows) => new ort.Tensor("int32", Int32Array.from(rows.flat()), [1, rows.length, V.FIELDS.length]);
  // Inputs go in by name: the files keep the training names but not their order.
  const run = (session, values) => session.run(Object.fromEntries(session.inputNames.map((name) => [name, values[Object.keys(values).find((key) => name.includes(key))]])));
  const first = async (session, values) => (await run(session, values))[session.outputNames[0]];
  return {
    // melody rows -> the encoder output, to pass back to `states`
    encode: (melody) => first(encoder, { melody: steps(melody) }),
    // -> one state per decoder row, as a flat array of [rows x width]
    states: async (encoded, melody, decoderIn) => (await first(decoder, { encoder_out: encoded, melody: steps(melody), decoder_in: steps(decoderIn) })).data,
    // one state and the fields already chosen for its step -> { field: logits }
    async heads(hidden, given) {
      const logits = await run(heads, { hidden: new ort.Tensor("float32", hidden, [1, 1, hidden.length]), given: steps([given]) });
      return Object.fromEntries(V.FIELDS.map((field) => [field, logits[heads.outputNames.find((name) => name.includes(field))].data]));
    },
  };
}

const range = (from, to) => Array.from({ length: Math.max(to - from, 0) }, (_, i) => from + i);

// Writes the accompaniment one sampled step at a time and returns its rows, END included.
// Sampling keeps the step grammar: the piano gets exactly the melody's bars, every bar opens with a chord
// on its first sixteenth, positions never go back within a bar and stay inside it, and a chord change
// needs a later sixteenth than the last chord. Stops early when `cancelled()` turns true.
export async function generate(model, melody, V, { onStep = () => {}, cancelled = () => false, random } = {}) {
  const { START, END, BAR, CHORD: CHORD_STEP, NOTE } = V.TYPES;
  const barBeats = melody.filter((step) => step[TYPE] === BAR).map((step) => step[BEATS]);
  const encoded = await model.encode(melody);
  const steps = [row(START)];
  let bar = -1, position = 0, chordAt = -1;

  while (steps.length < V.DECODER_LENGTH && !cancelled()) {
    const states = await model.states(encoded, melody, steps);
    const hidden = states.slice(states.length - states.length / steps.length);
    const given = row(0);
    const pick = async (field, allowed) => sample((await model.heads(hidden, given))[V.FIELDS[field]], allowed, { random });

    const lastType = steps.at(-1)[TYPE];
    const barEnd = bar < 0 ? 0 : Math.min(barBeats[bar] * V.STEPS_PER_BEAT, V.MAX_POSITION);
    const nextChord = Math.max(position, chordAt + 1); // the earliest sixteenth for a chord change
    const types = lastType === START ? [BAR] : lastType === BAR ? [CHORD_STEP] : [NOTE, bar + 1 < barBeats.length ? BAR : END, ...(nextChord < barEnd ? [CHORD_STEP] : [])];
    const type = await pick(TYPE, types);
    if (type === END) {
      steps.push(row(END));
      break;
    }
    if (type === BAR) {
      bar++;
      position = 0;
      chordAt = -1;
      steps.push(row(BAR, { [BEATS]: barBeats[bar] }));
      onStep(bar + 1);
      continue;
    }
    given[TYPE] = type;
    given[POSITION] = await pick(POSITION, lastType === BAR ? [1] : range((type === CHORD_STEP ? nextChord : position) + 1, barEnd + 1));
    position = given[POSITION] - 1;
    if (type === CHORD_STEP) {
      chordAt = position;
      given[CHORD] = await pick(CHORD, range(1, V.FIELD_SIZES[CHORD]));
    } else {
      given[PITCH] = await pick(PITCH, range(1, V.FIELD_SIZES[PITCH]));
      const logits = await model.heads(hidden, given); // duration and velocity are read from the same call
      given[DURATION] = sample(logits.duration, range(1, V.FIELD_SIZES[DURATION]), { random });
      given[VELOCITY] = sample(logits.velocity, range(1, V.FIELD_SIZES[VELOCITY]), { random });
    }
    steps.push(given);
  }
  return steps.slice(1);
}
