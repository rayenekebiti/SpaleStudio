import type { MoonlightPaired, SunshineStatus } from '../../shared/types';


type Call = (method: string, params?: Record<string, unknown>) => Promise<any>;

export const LIVE_SINCE = '1.8.58';
const NOT_DONE_THERE = 'This SpaleStudio does not do that.';
export const MOONLIGHT_PAGE = 'https://moonlight-stream.org';
export const SUNSHINE_PAGE = 'https://app.lizardbyte.dev/Sunshine';

export interface LiveProblem { text: string; link?: { label: string; url: string } }

export function liveProblem(sunshine: SunshineStatus | null | undefined, computer: string): LiveProblem | null {
  if (!sunshine || !sunshine.installed) {
    return {
      text: `Sunshine is not installed on ${computer}. It is the free program that shows a computer’s screen to Moonlight. Install it on ${computer}, then press this again.`,
      link: { label: 'Get Sunshine', url: SUNSHINE_PAGE },
    };
  }
  if (sunshine.state === 'stopped') return { text: `Sunshine is installed on ${computer} but is not running. Start it there (it starts with Windows by itself), then press this again.` };
  if (sunshine.state === 'own') {
    return { text: `Sunshine on ${computer} has a sign-in of its own, which SpaleStudio does not hold. Pair once by hand: open Moonlight here, add ${computer}, and type the PIN it shows into Sunshine’s page on ${computer}. After that this button opens it.` };
  }
  if (sunshine.state !== 'ready') return { text: `Sunshine on ${computer} could not be made ready. Open its page on ${computer} to see what it says.` };
  return null;
}

export function liveSaid(said: string, computer: string): string {
  return said.trim() === NOT_DONE_THERE
    ? `SpaleStudio on ${computer} is older than ${LIVE_SINCE}, so it cannot set up its Sunshine yet. Update it there.`
    : said;
}

export function newPin(random: (most: number) => number = (most) => crypto.getRandomValues(new Uint32Array(1))[0] % most): string {
  return String(random(10_000)).padStart(4, '0');
}

export class LiveError extends Error {
  constructor(public problem: LiveProblem) { super(problem.text); }
}

const reason = (failure: unknown) => String((failure as Error)?.message ?? failure).replace(/^Error:\s*/, '');

export async function openLive(computer: { name: string; host: string }, call: Call, say: (step: string) => void): Promise<{ app: string }> {
  const app = window.spalestudio;
  const here = await app.moonlightStatus?.();
  if (!here) throw new LiveError({ text: 'This build cannot open Moonlight yet.' });
  if (!here.installed) {
    throw new LiveError({
      text: 'Moonlight is not installed on this computer. It is the free program that shows another computer’s screen as video. Install it here, then press this again.',
      link: { label: 'Get Moonlight', url: MOONLIGHT_PAGE },
    });
  }
  say(`Asking ${computer.name} for its Sunshine`);
  let sunshine: SunshineStatus;
  try { sunshine = await call('screen.live.ready'); } catch (failure) { throw new LiveError({ text: liveSaid(reason(failure), computer.name) }); }
  const problem = liveProblem(sunshine, computer.name);
  if (problem) throw new LiveError(problem);

  say(`Looking whether Moonlight knows ${computer.name}`);
  let known: MoonlightPaired;
  try { known = await app.moonlightPaired!(computer.host); } catch (failure) { throw new LiveError({ text: reason(failure) }); }
  if (!known.paired) {
    say(`Pairing Moonlight with ${computer.name}`);
    const pin = newPin();
    const me = (await app.remoteControlInfo?.().catch(() => null))?.computer || 'SpaleStudio';
    const mine = app.moonlightPair!(computer.host, pin);
    const theirs = call('screen.live.pair', { pin, name: me, known: sunshine.waiting ?? [] });
    const [here2, there] = await Promise.allSettled([mine, theirs.catch(async (failure) => { await app.moonlightPairGiveUp?.().catch(() => undefined); throw failure; })]);
    if (there.status === 'rejected') throw new LiveError({ text: liveSaid(reason(there.reason), computer.name) });
    if (here2.status === 'rejected') throw new LiveError({ text: reason(here2.reason) });
    try { known = await app.moonlightPaired!(computer.host); } catch (failure) { throw new LiveError({ text: reason(failure) }); }
    if (!known.paired) throw new LiveError({ text: `Moonlight and ${computer.name} did not pair. Press this again: a new PIN is made each time.` });
  }
  say(`Opening ${computer.name} in Moonlight`);
  try { return await app.moonlightStream!(computer.host, known.desktop || 'Desktop'); } catch (failure) { throw new LiveError({ text: reason(failure) }); }
}
