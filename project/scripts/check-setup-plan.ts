async function main() {
  const { buildSetupPlan, setupCatalog, describePlan, defaultSelection } = await import('../src/shared/setup-plan');

  let failures = 0;
  function check(name: string, ok: boolean, detail?: unknown): void {
    if (ok) { console.log(`PASS  ${name}`); return; }
    failures++;
    console.log(`FAIL  ${name}${detail === undefined ? '' : `\n      got: ${JSON.stringify(detail)}`}`);
  }

  const catalog = setupCatalog('win32');
  const ids = (plan: { steps: Array<{ item: { id: string } }> }) => plan.steps.map((s) => s.item.id);
  const nothing = catalog.map((i) => ({ id: i.id, installed: false }));
  const everything = catalog.map((i) => ({ id: i.id, installed: true }));
  const withPresent = (...present: string[]) =>
    catalog.map((i) => ({ id: i.id, installed: present.includes(i.id) }));

  {
    check('every id is unique', new Set(catalog.map((i) => i.id)).size === catalog.length);
    const missing = catalog.flatMap((i) => i.needs.filter((n) => !catalog.some((c) => c.id === n)));
    check('nothing needs an item that does not exist', missing.length === 0, missing);

    const win = setupCatalog('win32').map((i) => i.id);
    const mac = setupCatalog('darwin').map((i) => i.id);
    check('the USB driver is offered on Windows', win.includes('usb-driver'));
    check('the USB driver is not offered on macOS', !mac.includes('usb-driver'));

    check('the agent CLIs are in the catalog', catalog.some((i) => i.id.startsWith('cli:')));
    const npmCli = catalog.find((i) => i.id.startsWith('cli:') && i.needs.includes('node'));
    check('a CLI installed with npm needs Node', !!npmCli, npmCli?.id);
  }

  {
    const plan = buildSetupPlan(catalog, everything, ['emulator', 'adb', 'node']);
    check('nothing is installed twice', plan.steps.length === 0, ids(plan));
    check('what was ticked and is present is reported, not dropped',
      plan.alreadyThere.length === 3, plan.alreadyThere.map((i) => i.id));

    const partial = buildSetupPlan(catalog, withPresent('jdk', 'android-sdk'), ['adb']);
    check('a present prerequisite is not reinstalled', ids(partial).join() === 'adb', ids(partial));
  }

  {
    const plan = buildSetupPlan(catalog, nothing, ['emulator']);
    check('the emulator drags in the SDK and the JDK',
      ids(plan).join() === 'jdk,android-sdk,emulator', ids(plan));

    const order = ids(plan);
    check('the JDK is installed before the SDK', order.indexOf('jdk') < order.indexOf('android-sdk'));
    check('the SDK is installed before the emulator', order.indexOf('android-sdk') < order.indexOf('emulator'));

    const emulatorStep = plan.steps.find((s) => s.item.id === 'emulator');
    const jdkStep = plan.steps.find((s) => s.item.id === 'jdk');
    check('the ticked item is marked as chosen', emulatorStep?.chosen === true);
    check('a prerequisite is not marked as chosen', jdkStep?.chosen === false);
    check('a prerequisite says who asked for it', jdkStep?.requiredBy === 'Android emulator', jdkStep?.requiredBy);
  }

  {
    const plan = buildSetupPlan(catalog, nothing, ['system-image']);
    check('a phone image needs a compatible image selected in SDK manager',
      plan.steps.length === 0 && plan.blocked.some(row => row.item.id === 'system-image' && /compatible phone image/.test(row.reason)), plan);
  }

  {
    const plan = buildSetupPlan(catalog, nothing, ['adb', 'emulator']);
    const sdkCount = ids(plan).filter((id) => id === 'android-sdk').length;
    check('a shared prerequisite appears exactly once', sdkCount === 1, ids(plan));
    check('both ticked items are in the plan',
      ids(plan).includes('adb') && ids(plan).includes('emulator'), ids(plan));
  }

  {
    const manual = catalog.find((i) => i.id.startsWith('cli:') && !i.installable);
    if (manual) {
      const plan = buildSetupPlan(catalog, nothing, [manual.id]);
      check('a CLI SpaleStudio cannot install produces no step', ids(plan).length === 0, ids(plan));
      check('...and is reported as blocked', plan.blocked.some((b) => b.item.id === manual.id), plan.blocked);
      check('...with a reason that is not empty',
        (plan.blocked.find((b) => b.item.id === manual.id)?.reason ?? '').length > 10);
    } else {
      check('a CLI with no installer exists to test with', false, 'every CLI is installable');
    }

    const linux = setupCatalog('linux');
    const npmCli = linux.find((i) => i.id.startsWith('cli:') && i.needs.includes('node') && i.installable);
    const linuxNothing = linux.map((i) => ({ id: i.id, installed: false }));
    const plan = buildSetupPlan(linux, linuxNothing, [npmCli!.id]);
    check('on Linux, a CLI needing Node is blocked rather than half-installed',
      plan.steps.length === 0 && plan.blocked.length === 1, { steps: ids(plan), blocked: plan.blocked.length });
    check('...and the reason names Node',
      /node/i.test(plan.blocked[0]?.reason ?? ''), plan.blocked[0]?.reason);

    const withNode = linux.map((i) => ({ id: i.id, installed: i.id === 'node' }));
    const ok = buildSetupPlan(linux, withNode, [npmCli!.id]);
    check('...but it installs fine when Node is already there',
      ok.steps.length === 1 && ok.blocked.length === 0, ids(ok));
  }

  {
    check('nothing ticked is an empty plan', buildSetupPlan(catalog, nothing, []).steps.length === 0);
    check('an unknown id is ignored', buildSetupPlan(catalog, nothing, ['not-a-thing']).steps.length === 0);
    check('an unknown id is not reported as blocked either',
      buildSetupPlan(catalog, nothing, ['not-a-thing']).blocked.length === 0);
  }

  {
    const backwards = [
      { id: 'top', name: 'Top', group: 'core' as const, what: '', needs: ['middle'], needsInternet: false, installable: true },
      { id: 'middle', name: 'Middle', group: 'core' as const, what: '', needs: ['base'], needsInternet: false, installable: true },
      { id: 'base', name: 'Base', group: 'core' as const, what: '', needs: [], needsInternet: false, installable: true },
    ];
    const none = backwards.map((i) => ({ id: i.id, installed: false }));
    const plan = buildSetupPlan(backwards, none, ['top']);
    check('a catalog listed backwards still installs bottom-up',
      ids(plan).join() === 'base,middle,top', ids(plan));
  }

  {
    const looped = [
      { id: 'a', name: 'A', group: 'core' as const, what: '', needs: ['b'], needsInternet: false, installable: true },
      { id: 'b', name: 'B', group: 'core' as const, what: '', needs: ['a'], needsInternet: false, installable: true },
    ];
    const plan = buildSetupPlan(looped, [{ id: 'a', installed: false }, { id: 'b', installed: false }], ['a']);
    check('a cycle is reported rather than hung on', plan.blocked.length > 0, plan.blocked.map((b) => b.item.id));
  }

  {
    check('an empty plan describes itself as nothing', describePlan(buildSetupPlan(catalog, everything, [])) === '');

    const plan = buildSetupPlan(catalog, nothing, ['emulator']);
    const text = describePlan(plan);
    check('the summary counts the steps', text.startsWith('3 things'), text);
    check('the summary says two were dragged in', text.includes('2 needed by the others'), text);
    check('the summary states a download size', /GB|MB/.test(text), text);
    check('the plan says a connection is needed', plan.needsInternet === true);
  }

  {
    const unknown = nothing.map(row => row.id === 'node' ? { ...row, status: 'unknown' as const } : row);
    const direct = buildSetupPlan(catalog, unknown, ['node']);
    check('an unknown selection is blocked instead of reinstalled', direct.steps.length === 0 && direct.blocked.some(b => b.item.id === 'node'));
    const dependent = buildSetupPlan(catalog, unknown, ['cli:codex']);
    check('an unknown prerequisite blocks its dependent install', dependent.steps.length === 0 && dependent.blocked.some(b => b.item.id === 'node'));
    const absent = buildSetupPlan(catalog, nothing.filter(row => row.id !== 'node'), ['cli:codex']);
    check('an omitted detection row is not treated as missing', absent.steps.length === 0 && absent.blocked.some(b => b.item.id === 'node'));
    const recommended = catalog.map(item => ({ ...item, recommended: 'strong' as const }));
    check('unknown tools are never selected by default', !defaultSelection(recommended, unknown).includes('node'));
    check('omitted tools are never selected by default', !defaultSelection(recommended, nothing.filter(row => row.id !== 'node')).includes('node'));
    check('known missing tools still allow default selection', defaultSelection(recommended, nothing).includes('node'));
  }

  console.log(failures === 0 ? '\nALL PASS' : `\n${failures} FAILED`);
  process.exit(failures === 0 ? 0 : 1);
}

void main();
