import { bubbleText, cardActivityCaption, isWholeSentence, plainInk } from '../src/renderer/components/swarm/swarm-ui';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

let failures = 0;
function check(name: string, ok: boolean, detail?: unknown) {
  if (ok) console.log(`ok   ${name}`);
  else { failures++; console.log(`FAIL ${name}`, detail ?? ''); }
}

check('bold, code and headings come off, the words stay', plainInk('**Swarm complete** Write `hello.txt` is done.\n## Next\n- item') === 'Swarm complete Write hello.txt is done.\nNext\nitem');

check('a sentence ending in a full stop is whole', isWholeSentence('The file holds exactly hello, verified.'));
check('a wrapped tail starting lowercase is not', !isWholeSentence('containing exactly hello, confirmed'));
check('the extractor\'s trailing dots are not a sentence', !isWholeSentence('Write hello.txt is done and verified: hello.txt is 5...'));
check('a line ending on a comma is not', !isWholeSentence('hello.txt written,'));
check('five capitalised words without a stop pass', isWholeSentence('Reading the project layout before writing'));
check('two words do not', !isWholeSentence('Reading files'));
check('CLI chatter never does', !isWholeSentence('Crafting… (esc to interrupt)'));

const a = bubbleText('**Swarm complete**\nWrite hello.txt is done and verified: `hello.txt` is 5 bytes containing exactly hello, confirmed by the reviewer. Next steps none.');
check('bold headline on its own line, then the first whole sentence', a?.headline === 'Swarm complete' && a?.sentence === 'Write hello.txt is done and verified: hello.txt is 5 bytes containing exactly hello, confirmed by the reviewer.', a);
const b = bubbleText('**hello.txt written** Write hello.txt is done: the file holds exactly hello, 5 bytes with no trailing newline, verified with a byte count.');
check('bold headline inline, sentence after it', b?.headline === 'hello.txt written' && b?.sentence.startsWith('Write hello.txt is done:') && b?.sentence.endsWith('byte count.'), b);
const c = bubbleText('Done with the scaffold.\nThe app builds and the tests pass.');
check('no bold: first line is the headline, next whole sentence follows', c?.headline === 'Done with the scaffold.' && c?.sentence === 'The app builds and the tests pass.', c);
const d = bubbleText('**Blocked**\nwaiting on the api key,');
check('a tail that is not a sentence leaves the sentence empty', d?.headline === 'Blocked' && d?.sentence === '', d);
check('empty mail is no bubble', bubbleText('   ') === null);
check('a long headline is cut', (bubbleText('**' + 'word '.repeat(40) + '**')?.headline.length ?? 999) <= 81);

const deckSrc = readFileSync(resolve(__dirname, '../src/renderer/components/swarm/MemoryNoteCard.tsx'), 'utf8');
check('the deck has hold and release', /^  hold\(slot: string\): void \{/m.test(deckSrc) && /^  release\(slot: string, now: number = Date\.now\(\)\): void \{/m.test(deckSrc));
check('a held card is skipped by the sweep', deckSrc.includes('if (!showing.held && now >= showing.until)'));
check('the say card holds longer than a memory note', readFileSync(resolve(__dirname, '../src/renderer/components/swarm/SayCard.tsx'), 'utf8').includes('new MemoryDeck<SayEntry>(SAY_HOLD_MS)'));
check('the card drops a partial terminal line without repeating the working status', cardActivityCaption('Reading files', 'working', true) === '');
check('the card keeps a complete terminal sentence', cardActivityCaption('The file holds exactly hello, verified.', 'working', true) === 'The file holds exactly hello, verified.');
check('the stage-top pill is gone', !readFileSync(resolve(__dirname, '../src/renderer/components/swarm/SwarmView.tsx'), 'utf8').includes('ssv-hud'));

if (failures) { console.log(`\n${failures} say-card check(s) failed.`); process.exit(1); }
console.log('\nAll say-card checks passed.');
