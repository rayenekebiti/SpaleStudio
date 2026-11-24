async function main() {
const { liveProblem, liveSaid, newPin, LIVE_SINCE, SUNSHINE_PAGE } = await import('../src/renderer/lib/remote-live');

let failures = 0;
function check(name: string, ok: boolean, detail?: unknown): void {
  if (ok) { console.log(`PASS  ${name}`); return; }
  failures++;
  console.log(`FAIL  ${name}${detail === undefined ? '' : `\n      got: ${JSON.stringify(detail)}`}`);
}

{
  check('ready: nothing stands in the way', liveProblem({ installed: true, state: 'ready', port: 47989, pageHereOnly: true, waiting: [] }, 'example-pc') === null);
  const none = liveProblem({ installed: false }, 'example-pc');
  check('not installed there: says where to install it, with its page', !!none && none.text.startsWith('Sunshine is not installed on example-pc.') && none.link?.url === SUNSHINE_PAGE && none.link.label === 'Get Sunshine', none);
  check('no answer about it at all is the same', liveProblem(null, 'example-pc')?.text === none?.text && liveProblem(undefined, 'example-pc')?.text === none?.text);
  const stopped = liveProblem({ installed: true, state: 'stopped' }, 'example-pc');
  check('installed and not running', !!stopped && stopped.text.includes('is not running') && !stopped.link, stopped);
  const own = liveProblem({ installed: true, state: 'own' }, 'example-pc');
  check('somebody’s own Sunshine is paired by hand, once', !!own && own.text.includes('a sign-in of its own') && own.text.includes('type the PIN') && !own.link, own);
  const fresh = liveProblem({ installed: true, state: 'new' }, 'example-pc');
  check('a Sunshine that could not be made ready is not opened', !!fresh && fresh.text.includes('could not be made ready'), fresh);
  check('every one of them names the computer', [none, stopped, own, fresh].every((one) => !!one && one.text.includes('example-pc')));
}

{
  check('a SpaleStudio that has never heard of it is said as an older one',
    liveSaid('This SpaleStudio does not do that.', 'example-pc') === `SpaleStudio on example-pc is older than ${LIVE_SINCE}, so it cannot set up its Sunshine yet. Update it there.`);
  check('anything else is said as that computer said it', liveSaid('Moonlight did not reach Sunshine on that computer.', 'example-pc') === 'Moonlight did not reach Sunshine on that computer.');
}

{
  check('four digits, with the zeros in front kept', newPin(() => 7) === '0007' && newPin(() => 0) === '0000' && newPin(() => 9999) === '9999' && newPin(() => 482) === '0482');
  const made = Array.from({ length: 200 }, () => newPin());
  check('always four digits', made.every((pin) => /^\d{4}$/.test(pin)), made.find((pin) => !/^\d{4}$/.test(pin)));
  check('not the same one each time', new Set(made).size > 100, new Set(made).size);
}

console.log(failures ? `\n${failures} check(s) failed` : '\nall checks passed');
process.exit(failures ? 1 : 0);
}

main().catch((err) => { console.error(err); process.exit(1); });
