// Run with: npm test
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { decodeSteps, encodeMelody, sample } from "./steps.mjs";

const V = JSON.parse(readFileSync(new URL("../../../public/accompaniment/vocab.json", import.meta.url)));

test("encodes the hand-computed bar", () => {
  const notes = [
    { start: 8, length: 4, pitch: 76, velocity: 80 },
    { start: 0, length: 4, pitch: 72, velocity: 80 },
  ];
  assert.deepEqual(encodeMelody(notes, { beats: 4, bars: 1 }, V), [
    [3, 4, 0, 0, 0, 0, 0],
    [5, 0, 1, 73, 4, 6, 0],
    [5, 0, 9, 77, 4, 6, 0],
  ]);
});

test("emits a BAR row for empty bars and clamps duration and velocity", () => {
  const notes = [{ start: 12, length: 40, pitch: 60, velocity: 127 }];
  assert.deepEqual(encodeMelody(notes, { beats: 3, bars: 3 }, V), [
    [3, 3, 0, 0, 0, 0, 0],
    [3, 3, 0, 0, 0, 0, 0],
    [5, 0, 1, 61, 32, 8, 0],
    [3, 3, 0, 0, 0, 0, 0],
  ]);
});

test("round trip: encoded notes decode back to the same notes", () => {
  const notes = [
    { start: 0, length: 4, pitch: 72, velocity: 88 },
    { start: 0, length: 8, pitch: 76, velocity: 88 },
    { start: 14, length: 6, pitch: 79, velocity: 40 },
    { start: 35, length: 1, pitch: 60, velocity: 120 },
    { start: 124, length: 32, pitch: 84, velocity: 88 },
  ];
  assert.deepEqual(decodeSteps(encodeMelody(notes, { beats: 4, bars: 8 }, V), V), { notes, chords: [] });
});

test("decodes chord rows to named chords placed by their bar", () => {
  const steps = [
    [3, 4, 0, 0, 0, 0, 0], [4, 0, 1, 0, 0, 0, 74],
    [3, 4, 0, 0, 0, 0, 0], [4, 0, 1, 0, 0, 0, 1], [4, 0, 9, 0, 0, 0, 97], [2, 0, 0, 0, 0, 0, 0],
  ];
  assert.deepEqual(decodeSteps(steps, V).chords, [
    { start: 0, root: 9, quality: "min" },
    { start: 16, root: 0, quality: "maj" },
    { start: 24, root: null, quality: null },
  ]);
});

test("sampling stays inside the allowed values and their top k", () => {
  const logits = Float32Array.from({ length: 40 }, (_, value) => value);
  const allowed = Array.from({ length: 30 }, (_, value) => value); // 30..39 score higher but are not allowed
  for (let i = 0; i < 200; i++) assert.ok(sample(logits, allowed) >= 10 && sample(logits, allowed) < 30);
  assert.equal(sample(logits, allowed, { random: () => 0 }), 29);
  assert.equal(sample(logits, [7]), 7);
});
