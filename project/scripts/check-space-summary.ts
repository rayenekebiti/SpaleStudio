async function main() {
  const { buildLaunchSummary, summaryText, castSentence, numberWord, shortCommand } =
    await import('../src/renderer/components/workspace/space-summary');

  let failures = 0;
  function check(name: string, ok: boolean, detail?: unknown): void {
    if (ok) { console.log(`PASS  ${name}`); return; }
    failures++;
    console.log(`FAIL  ${name}${detail === undefined ? '' : `\n      got: ${JSON.stringify(detail)}`}`);
  }

  const say = (input: Parameters<typeof buildLaunchSummary>[0]) =>
    summaryText(buildLaunchSummary(input));

  const FOLDER = 'C:\\Users\\alex\\Documents';

  {
    const text = say({
      count: 4, name: 'API + frontend', folder: FOLDER,
      buckets: [{ label: 'Claude', count: 2 }, { label: 'Codex', count: 1 }],
    });
    check('names the workspace and the count',
      text.startsWith('4 shells in API + frontend — '), text);
    check('names both CLIs', text.includes('two running Claude') && text.includes('one running Codex'), text);
    check('says what is left over', text.includes('one left as a plain terminal'), text);
    check('says where they open', text.endsWith(`All four open in ${FOLDER}.`), text);
  }

  {
    const five = say({
      count: 12, name: 'Big port', folder: 'D:\\SpaleStudio',
      buckets: [
        { label: 'Claude', count: 4 }, { label: 'Codex', count: 3 },
        { label: 'Gemini', count: 2 }, { label: 'Kimi', count: 2 },
        { label: 'aider --yes-always', count: 1 },
      ],
    });
    for (const who of ['Claude', 'Codex', 'Gemini', 'Kimi', 'aider --yes-always']) {
      check(`five buckets: ${who} is named`, five.includes(who), five);
    }
    check('five buckets: the last one is joined with "and"',
      five.includes(', and one running aider --yes-always.'), five);
    check('five buckets: nothing is left over, so nothing is claimed to be',
      !five.includes('left as'), five);
    check('five buckets: it is still one sentence per clause, not a list dump',
      (five.match(/—/g) || []).length === 1, five);
  }

  {
    const text = say({
      count: 2, name: 'Watch', folder: 'D:\\x',
      buckets: [{ label: 'npm run dev', count: 1 }, { label: 'Claude', count: 1 }],
    });
    check('a custom command is named in the sentence', text.includes('one running npm run dev'), text);
    check('two buckets are joined with "and", no comma',
      text.includes('one running npm run dev and one running Claude'), text);
  }

  {
    const text = say({ count: 4, name: 'Shells', folder: 'D:\\x', buckets: [] });
    check('an empty allocation says so plainly',
      text.includes('four plain terminals, no agents'), text);
    check('...and does not invent a leftover clause on top',
      !text.includes('left as'), text);
  }

  {
    const solo = say({ count: 1, name: 'Solo', folder: 'D:\\x', buckets: [{ label: 'Claude', count: 1 }] });
    check('a single shell drops the list and the dash',
      solo === '1 shell in Solo, running Claude. It opens in D:\\x.', solo);
    const bare = say({ count: 1, name: 'Solo', folder: 'D:\\x', buckets: [] });
    check('a single empty shell says what it is',
      bare === '1 shell in Solo, a plain terminal, no agent. It opens in D:\\x.', bare);
  }

  {
    const parts = buildLaunchSummary({
      count: 4, name: 'API + frontend', folder: FOLDER,
      buckets: [{ label: 'Claude', count: 2 }, { label: 'Codex', count: 1 }],
    });
    const kinds = (k: string) => parts.filter((p) => p.kind === k).map((p) => p.text);
    check('every CLI gets its own part to colour',
      kinds('cli').join('|') === 'Claude|Codex', kinds('cli'));
    check('the workspace name is one part', kinds('name').join('|') === 'API + frontend', kinds('name'));
    check('the folder is one part', kinds('path').join('|') === FOLDER, kinds('path'));
  }

  {
    check('no shells yet says so',
      say({ count: 0, name: '', folder: '', buckets: [] }) === 'No shells yet — pick a layout first.');
    const noName = say({ count: 2, name: '', folder: '', buckets: [{ label: 'Claude', count: 2 }] });
    check('an unnamed workspace does not say "in "', !noName.includes(' in '), noName);
    check('...and with no folder it does not promise one', !noName.includes('open in'), noName);
  }

  {
    const text = say({
      count: 2, name: 'Live', folder: 'D:\\x', mode: 'edit',
      buckets: [{ label: 'Claude', count: 2 }],
    });
    check('edit mode says the shells ARE open', text.includes('Both are open in'), text);
  }

  {
    check('three of four', castSentence(3, 4).startsWith('3 of 4 shells have an agent.'), castSentence(3, 4));
    check('...and says what the other one is',
      castSentence(3, 4).endsWith('The other one stays a plain terminal.'), castSentence(3, 4));
    check('two left over is plural',
      castSentence(2, 4).endsWith('The other two stay plain terminals.'), castSentence(2, 4));
    check('all filled', castSentence(4, 4) === 'All four shells have an agent.', castSentence(4, 4));
    check('none filled names the count', castSentence(0, 4).includes('None of the four shells'), castSentence(0, 4));
    check('one shell is never called "1 of 1"', !castSentence(1, 1).includes('1 of 1'), castSentence(1, 1));
    check('no shells at all', castSentence(0, 0) === 'No shells yet.', castSentence(0, 0));
  }

  {
    check('numbers up to twenty are words', numberWord(12) === 'twelve');
    check('past twenty the digits read better', numberWord(24) === '24');
    check('a long command is cut, not wrapped',
      shortCommand('npm run dev -- --host --port 5173 --strictPort', 20).length === 20,
      shortCommand('npm run dev -- --host --port 5173 --strictPort', 20));
    check('a short command is left alone', shortCommand('claude') === 'claude');
  }

  console.log(failures === 0 ? '\nALL PASS' : `\n${failures} FAILED`);
  process.exit(failures === 0 ? 0 : 1);
}

void main();
