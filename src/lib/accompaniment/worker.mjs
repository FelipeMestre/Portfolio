// Runs the accompaniment model off the main thread, so the page keeps scrolling while it writes.
//   in:  { type: "generate", id, notes, beats, bars } | { type: "cancel" } | { type: "preload" }
//   out: { id, type: "ready" } | { id, type: "progress", bar } | { id, type: "done", notes, chords } | { id, type: "error" }
import { createModel, generate } from "./model.mjs";
import { decodeSteps, encodeMelody } from "./steps.mjs";

const ORT = "https://cdn.jsdelivr.net/npm/onnxruntime-web@1.22.0/dist/"; // the build the dog classifier already loads
const FILES = "/accompaniment/";

let loading;
let current = 0; // the newest request; older ones stop at their next step

function load() {
  loading ??= (async () => {
    const bytes = async (name) => new Uint8Array(await (await fetch(FILES + name)).arrayBuffer());
    const [ort, V, encoder, decoder, heads] = await Promise.all([
      import(/* webpackIgnore: true */ /* turbopackIgnore: true */ ORT + "ort.wasm.min.mjs"),
      fetch(FILES + "vocab.json").then((response) => response.json()),
      bytes("encoder.onnx"),
      bytes("decoder.onnx"),
      bytes("heads.onnx"),
    ]);
    ort.env.wasm.wasmPaths = ORT;
    ort.env.wasm.numThreads = 1; // threads need cross-origin isolation, which a static host lacks
    return { V, model: await createModel(ort, { encoder, decoder, heads }, V) };
  })();
  loading.catch(() => (loading = undefined)); // a failed download can be retried
  return loading;
}

self.onmessage = async ({ data }) => {
  if (data.type === "preload") return void load().catch(() => {}); // a failed preload is retried by the first request
  const id = (current = data.type === "generate" ? data.id : -1);
  if (data.type !== "generate") return;
  try {
    const { V, model } = await load();
    if (id !== current) return;
    self.postMessage({ id, type: "ready" });
    const steps = await generate(model, encodeMelody(data.notes, data, V), V, {
      cancelled: () => id !== current,
      onStep: (bar) => self.postMessage({ id, type: "progress", bar }),
    });
    if (id === current) self.postMessage({ id, type: "done", ...decodeSteps(steps, V) });
  } catch {
    self.postMessage({ id, type: "error" });
  }
};
