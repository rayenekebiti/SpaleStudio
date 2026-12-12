// A line typed where the terminal does not show typing (ssh's or sudo's password, a key's passphrase, a one-time
// code, a token) is never kept as a command. Before this, the command history wrote such a line to the app's
// database as it was typed. The rule is in src/renderer/lib/typed-secret.ts; TerminalPanel asks it at every Enter.
import { asksForSecret, cursorPlace, lineShown, typedLineVerdict, type TypedOn } from '../src/renderer/lib/typed-secret';

let failures = 0;
function check(name: string, ok: boolean, detail?: unknown): void {
  if (ok) { console.log(`PASS  ${name}`); return; }
  failures++;
  console.log(`FAIL  ${name}${detail === undefined ? '' : `\n      got: ${JSON.stringify(detail)}`}`);
}

/** A screen of rows; `wrapped` names the rows that continue the row above. The cursor is where it is put. */
function screen(rows: string[], cursor: { row: number; col: number }, wrapped: number[] = []): TypedOn & { rows: string[]; at: { row: number; col: number } } {
  const at = { ...cursor };
  return {
    rows, at,
    buffer: { active: {
      baseY: 0,
      get cursorY() { return at.row; },
      get cursorX() { return at.col; },
      getLine: (y: number) => (rows[y] === undefined ? undefined : {
        translateToString: (trim?: boolean, start = 0, end?: number) => { const text = rows[y].slice(start, end); return trim ? text.replace(/\s+$/, '') : text; },
        isWrapped: wrapped.includes(y),
      }),
    } },
  };
}
/** A prompt on the last row, with the cursor right after it. */
const at = (...rows: string[]) => screen(rows, { row: rows.length - 1, col: rows[rows.length - 1].length });
/** The terminal shows `text` where the cursor is, as an echo does. */
const echo = (term: ReturnType<typeof screen>, text: string) => { term.rows[term.at.row] += text; term.at.col += text.length; };

for (const line of ["me@lab-pc's password:", '(me@lab-pc) Password: ', '[sudo] password for me: ', 'Password:', "Enter passphrase for key 'C:\\Users\\me\\.ssh\\id_ed25519': ",
  'Verification code:', 'Enter your one-time code:', 'Enter PIN for token:', 'Paste your authentication token:', 'OTP?', 'API key:', 'Two-factor code: ', 'New password (again):']) {
  check(`asks for a secret: ${line.trim()}`, asksForSecret(line), line);
}
for (const line of ['me@lab-pc:~$ ', 'C:\\work\\token-service>', 'PS C:\\secret> ', 'me@box ~/password-store % ', '> ', 'Continue? (y/n) ', 'Username: ', 'Name of the branch:', '']) {
  check(`a prompt or a plain question does not: ${line.trim() || '(nothing)'}`, !asksForSecret(line), line);
}

// A shell shows what is typed.
let term = at('Stand-in computer', 'me@lab-pc:~$ ');
let start = cursorPlace(term);
echo(term, 'ls -la');
check('what a shell showed is a command', typedLineVerdict(term, 'ls -la', start, false) === 'keep');
check('it reads the same after its Enter, from the row it was typed on', (() => { term.rows.push('total 0', 'me@lab-pc:~$ '); term.at.row = 3; term.at.col = 13; return typedLineVerdict(term, 'ls -la', start, false); })() === 'keep');
check('what stands before it and after', JSON.stringify(lineShown(term, start)) === JSON.stringify({ before: 'me@lab-pc:~$ ', shown: 'ls -la' }), lineShown(term, start));

// ssh's question: nothing is shown, and it says what it asks for.
term = at('C:\\work>ssh me@lab-pc', "me@lab-pc's password: ");
start = cursorPlace(term);
check('a password typed to ssh is not kept', typedLineVerdict(term, 'hunter2', start, false) === 'drop');
check('nor in a tile where an agent is known', typedLineVerdict(term, 'hunter2', start, true) === 'drop');

// A question worded in a way nobody listed: the terminal showing nothing is enough.
term = at('Lozinka za korisnika me: ');
start = cursorPlace(term);
check('a line the terminal did not show is not kept, whatever asked for it', typedLineVerdict(term, 'hunter2', start, false) === 'unseen');
term.rows.push('Dobrodošli', 'me@lab-pc:~$ '); term.at.row = 2; term.at.col = 13;
check('and it is still not shown a moment later', typedLineVerdict(term, 'hunter2', start, false) === 'unseen');

// One mark for each key.
term = at('Enter the code from your device: ');
start = cursorPlace(term);
echo(term, '*******');
check('a line shown only as marks is not kept', typedLineVerdict(term, 'hunter2', start, false) === 'unseen');

// A slow echo: nothing yet at the Enter, there a moment later.
term = at('me@far-pc:~$ ');
start = cursorPlace(term);
check('a command whose echo is late is not kept yet', typedLineVerdict(term, 'make test', start, false) === 'unseen');
term.rows[0] += 'make test'; term.rows.push('ok'); term.at.row = 1; term.at.col = 2;
check('and is kept once its echo has come', typedLineVerdict(term, 'make test', start, false) === 'keep');

// A question that shows what is typed is still a question for a secret.
term = at('Paste your token: ');
start = cursorPlace(term);
echo(term, 'abc123');
check('a secret that was shown as typed is not kept either', typedLineVerdict(term, 'abc123', start, false) === 'drop');

// A folder named like one is not a question.
term = at('me@box:~/token-service$ ');
start = cursorPlace(term);
echo(term, 'npm test');
check('a prompt in a folder named like a secret is a prompt', typedLineVerdict(term, 'npm test', start, false) === 'keep');

// An agent draws its own input and parks the cursor elsewhere.
term = screen(['╭────────────╮', '│ > fix it   │', '╰────────────╯', ''], { row: 3, col: 0 });
start = cursorPlace(term);
check('what is typed to a known agent is kept though the cursor is parked elsewhere', typedLineVerdict(term, 'fix it', start, true) === 'keep');
check('with no agent known there, a line not shown where it was typed is not', typedLineVerdict(term, 'fix it', start, false) === 'unseen');

// A long command wraps onto the next row.
term = screen(['me@lab-pc:~$ ', ''], { row: 0, col: 13 }, [1]);
start = cursorPlace(term);
term.rows[0] += 'echo one two thr'; term.rows[1] = 'ee four'; term.at.row = 1; term.at.col = 7;
check('a wrapped line is read across its rows', lineShown(term, start)?.shown === 'echo one two three four' && typedLineVerdict(term, 'echo one two three four', start, false) === 'keep', lineShown(term, start));
// A long question wraps before the place the answer is typed.
term = screen(["Enter passphrase for key 'C:\\Users\\me\\.ssh\\a_very_long_", "name_of_a_key': "], { row: 1, col: 16 }, [1]);
start = cursorPlace(term);
check('a question that wrapped is read whole', typedLineVerdict(term, 'open sesame', start, false) === 'drop', lineShown(term, start));

// The place the line was begun at is not known (a recalled line), or its row is gone.
term = at("me@lab-pc's password: ");
check('with no place known, the row the cursor is on is read', typedLineVerdict(term, 'hunter2', null, false) === 'drop');
term = at('me@lab-pc:~$ ls');
check('and a command there is a command', typedLineVerdict(term, 'ls', null, false) === 'keep');
check('a row that is gone tells nothing', lineShown(at('x'), { row: 9, col: 0 }) === null && lineShown(at('x'), { row: -1, col: 0 }) === null);
check('an empty line is nothing to keep', typedLineVerdict(at('me@lab-pc:~$ '), '   ', null, false) === 'drop');

if (failures) { console.log(`\n${failures} FAILED`); process.exit(1); }
console.log('\nall passed');
