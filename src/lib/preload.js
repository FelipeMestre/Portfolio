// The two ONNX models download in the background once the hero's 3D is on screen, so trying a demo
// does not start with a wait. Visitors who asked to save data, or are on a slow connection, are
// left alone: for them the models still load on first use.
let go;
export const afterHero = new Promise(resolve => (go = resolve));
export function heroDone() {
  const connection = navigator.connection;
  if (connection?.saveData || /2g|3g/.test(connection?.effectiveType ?? '')) return;
  go();
}
