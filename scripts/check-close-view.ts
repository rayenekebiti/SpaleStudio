async function main() {
const { closeViewLabel, spaceClosePrompt, swarmClosePrompt, terminalClosePrompt } =
  await import('../src/renderer/components/layout/close-view');

let failures = 0;
function check(name: string, ok: boolean, detail?: unknown): void {
  if (ok) { console.log(`PASS  ${name}`); return; }
  failures++;
  console.log(`FAIL  ${name}${detail === undefined ? '' : `\n      got: ${JSON.stringify(detail)}`}`);
}


check('a swarm with nothing live closes without a question', swarmClosePrompt(0) === null);
check('a swarm with a negative count is not a question either', swarmClosePrompt(-1) === null);
{
  const p = swarmClosePrompt(1);
  check('one live agent is singular', !!p && p.body.includes('1 agent') && !p.body.includes('1 agents'), p?.body);
}
{
  const p = swarmClosePrompt(3);
  check('three live agents are plural', !!p && p.body.includes('3 agents'), p?.body);
  check('closing a swarm says the swarm is kept', !!p && /kept/.test(p.body), p?.body);
}


check('a terminal known idle closes without a question', terminalClosePrompt('Shell 1', false) === null);
{
  const p = terminalClosePrompt('Shell 1', true);
  check('a busy terminal asks, and says it ends what is running', !!p && /ends it/.test(p.body), p?.body);
}
{
  const p = terminalClosePrompt('Shell 1', null);
  check('a terminal that cannot be read still asks', p !== null);
  check('and it says "may", not that something IS running', !!p && /may still/.test(p.body), p?.body);
}
{
  const p = terminalClosePrompt('   ', true);
  check('a nameless terminal is still a sentence', !!p && p.body.startsWith('Something is still running in This terminal'), p?.body);
}


check('an empty SpaleSpace closes without a question', spaceClosePrompt('Scratch', 0, 0) === null);
{
  const p = spaceClosePrompt('Scratch', 1, 0);
  check('one plain shell is singular all the way through',
    !!p && p.body.includes('It holds 1 shell, and it ends.'), p?.body);
  check('a SpaleSpace with no agents does not mention agents', !!p && !/agent/.test(p.body), p?.body);
}
{
  const p = spaceClosePrompt('Scratch', 4, 3);
  check('the shells and the agents among them are both counted', !!p && p.body.includes('4 shells, 3 of them agents'), p?.body);
  check('several shells end as several', !!p && /all of them end/.test(p.body), p?.body);
  check('closing a SpaleSpace says the record is kept', !!p && /kept/.test(p.body), p?.body);
  check('and it is not called Delete anywhere', !!p && !/delete/i.test(p.body) && !/delete/i.test(p.title), p);
}
{
  const p = spaceClosePrompt('Scratch', 1, 1);
  check('one shell that is one agent is singular twice', !!p && p.body.includes('1 shell, 1 of them an agent'), p?.body);
}
{
  const p = spaceClosePrompt('   ', 2, 0);
  check('an unnamed SpaleSpace is still a sentence', !!p && p.body.startsWith('Close this SpaleSpace?'), p?.body);
}
{
  const named = spaceClosePrompt('Backend', 2, 0);
  check('a named one is named in the question', !!named && named.body.startsWith('Close Backend?'), named?.body);
}


check('a line’s × is "Close <the line>"', closeViewLabel('SpaleSwarm') === 'Close SpaleSwarm');
check('an empty line still reads as something', closeViewLabel('  ') === 'Close this');
check('the setup line’s × says what it does, not "Close <step>"',
  closeViewLabel('Choosing a SpaleSpace', 'space-setup') === 'Stop setting up this SpaleSpace');
check('every other kind still takes the plain form',
  closeViewLabel('Shell 1', 'terminal') === 'Close Shell 1');

console.log(failures === 0 ? '\nAll close-view checks passed.' : `\n${failures} close-view check(s) failed.`);
process.exit(failures === 0 ? 0 : 1);
}

void main();
