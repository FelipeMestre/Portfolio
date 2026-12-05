// Parity with the training code: the exported models must predict the reference argmax of every field at every step.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import * as ort from "onnxruntime-web";
import { createModel, generate } from "./model.mjs";
import { decodeSteps } from "./steps.mjs";

const read = (name) => readFileSync(new URL(`../../../public/accompaniment/${name}`, import.meta.url));
const V = JSON.parse(read("vocab.json"));
const reference = JSON.parse(read("reference.json"));
ort.env.wasm.numThreads = 1;
const model = createModel(ort, { encoder: read("encoder.onnx"), decoder: read("decoder.onnx"), heads: read("heads.onnx") }, V);

const argmax = (logits) => logits.reduce((best, value, i) => (value > logits[best] ? i : best), 0);

test("every field's argmax matches reference.json at every step", async () => {
  const { encode, states, heads } = await model;
  const hidden = await states(await encode(reference.melody), reference.melody, reference.decoder_in);
  const width = hidden.length / reference.decoder_in.length;
  const predicted = Object.fromEntries(V.FIELDS.map((field) => [field, []]));
  for (let t = 0; t < reference.decoder_in.length; t++) {
    const logits = await heads(hidden.slice(t * width, (t + 1) * width), reference.given[t]);
    for (const field of V.FIELDS) predicted[field].push(argmax(logits[field]));
  }
  assert.deepEqual(predicted, reference.argmax);
});

test("generates steps that follow the grammar and stay inside the melody's bars", async () => {
  const melody = reference.melody;
  const bars = melody.filter((row) => row[0] === V.TYPES.BAR);
  const steps = await generate(await model, melody, V);
  const types = steps.map((row) => row[0]);
  assert.equal(types.at(-1), V.TYPES.END);
  assert.deepEqual(steps.filter((row) => row[0] === V.TYPES.BAR), bars);
  types.forEach((type, i) => {
    if (type !== V.TYPES.BAR) return;
    assert.equal(types[i + 1], V.TYPES.CHORD, "a bar must open with a chord");
    assert.equal(steps[i + 1][2], 1, "the opening chord sits on the first sixteenth");
  });
  let position = 0;
  for (const row of steps) {
    if (row[0] === V.TYPES.BAR) position = 0;
    else if (row[0] !== V.TYPES.END) {
      assert.ok(row[2] >= position && row[2] <= 16, "positions never go back and stay inside the bar");
      position = row[2];
    }
  }
  const { notes, chords } = decodeSteps(steps, V);
  assert.ok(notes.length > 0, "no notes generated");
  assert.equal(chords.filter((chord) => chord.start % 16 === 0).length, bars.length);
  assert.ok(notes.every((note) => note.start < bars.length * 16), "a note starts after the last bar");
});
