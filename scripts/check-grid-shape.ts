async function main() {
const { gridShape } = await import('../src/renderer/stores/grid-shape');

let failures = 0;
function check(name: string, ok: boolean, detail?: unknown): void {
  if (ok) { console.log(`PASS  ${name}`); return; }
  failures++;
  console.log(`FAIL  ${name}${detail === undefined ? '' : `\n      got: ${JSON.stringify(detail)}`}`);
}
const shape = (n: number, cols?: number | null) => {
  const s = gridShape(n, cols);
  return `${s.cols}x${s.rows}`;
};

{
  check('1 terminal is one cell', shape(1) === '1x1', shape(1));
  check('2 sit side by side', shape(2) === '2x1', shape(2));
  check('4 make a square', shape(4) === '2x2', shape(4));
  check('6 make three across, two down', shape(6) === '3x2', shape(6));
  check('an unlisted count still gets a shape', shape(13) === '5x3', shape(13));
  check('null reads the same as nothing', shape(6, null) === shape(6), shape(6, null));
  check('0 columns is not a shape', shape(6, 0) === shape(6), shape(6, 0));
}

{
  check('3 terminals, 1×2 → one column, stacked', shape(3, 1) === '1x3', shape(3, 1));
  check('3 terminals, 2×2 → two columns, second row short', shape(3, 2) === '2x2', shape(3, 2));
  check('3 terminals, 3×2 → three across', shape(3, 3) === '3x1', shape(3, 3));
  check('the three presets disagree with each other',
    new Set([shape(3, 1), shape(3, 2), shape(3, 3)]).size === 3);
}

{
  check('6 terminals in 2 columns is 2×3', shape(6, 2) === '2x3', shape(6, 2));
  check('7 terminals in 3 columns keeps a short last row', shape(7, 3) === '3x3', shape(7, 3));
}

{
  check('more columns than terminals collapses to the terminals', shape(1, 3) === '1x1', shape(1, 3));
  check('...and two terminals in a 3-column grid use two', shape(2, 3) === '2x1', shape(2, 3));
  check('a fractional column count cannot slip through', shape(4, 2.7) === '2x2', shape(4, 2.7));
}

  console.log(failures === 0 ? '\nALL PASS' : `\n${failures} FAILED`);
  process.exit(failures === 0 ? 0 : 1);
}

void main();
