async function main() {
  const { createCoalescedRefresh } = await import('../src/renderer/lib/android/device-refresh');
  const { normalizeSystemImage, filterImagesForProfile, sortSystemImages } =
    await import('../src/renderer/lib/android/emulator-images');

  let failures = 0;
  function check(name: string, ok: boolean, detail?: unknown): void {
    if (ok) { console.log(`PASS  ${name}`); return; }
    failures++;
    console.log(`FAIL  ${name}${detail === undefined ? '' : `\n      got: ${JSON.stringify(detail)}`}`);
  }

  function deferred<T>() {
    let resolve!: (value: T) => void;
    let reject!: (reason: unknown) => void;
    const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
    return { promise, resolve, reject };
  }

  {
    const pending = deferred<{ devices: string[] }>();
    let calls = 0;
    const refresh = createCoalescedRefresh(() => { calls++; return pending.promise; });
    const first = refresh();
    const second = refresh();
    const third = refresh();
    check('concurrent refreshes share the same promise', first === second && second === third);
    await Promise.resolve();
    check('concurrent refreshes query once', calls === 1, calls);

    const result = { devices: ['emulator-5554'] };
    pending.resolve(result);
    const results = await Promise.all([first, second, third]);
    check('every consumer receives the same query result', results.every((value) => value === result));

    const next = refresh();
    check('a settled refresh is not reused', next !== first);
    await next;
    check('the next opening runs a fresh query', calls === 2, calls);
  }

  {
    const stale = deferred<string[]>();
    let calls = 0;
    const refresh = createCoalescedRefresh(() => ++calls === 1 ? stale.promise : Promise.resolve(['new-avd']));
    const beforeCreation = refresh();
    await Promise.resolve();
    const afterCreation = refresh({ afterCurrent: true });
    const anotherCreation = refresh({ afterCurrent: true });
    check('post-mutation refresh waits without overlapping the old query', calls === 1 && afterCreation !== beforeCreation);
    stale.resolve([]);
    const results = await Promise.all([afterCreation, anotherCreation]);
    check('post-mutation consumers share a genuinely new catalogue query', calls === 2 && results.every(value => value[0] === 'new-avd'));
  }

  {
    const pending = deferred<string[]>();
    const error = new Error('SDK query failed');
    let calls = 0;
    const refresh = createCoalescedRefresh(() => {
      calls++;
      return calls === 1 ? pending.promise : Promise.resolve(['recovered']);
    });
    const first = refresh();
    const second = refresh();
    const settled = Promise.allSettled([first, second]);
    check('concurrent failed refreshes share the same promise', first === second);
    pending.reject(error);
    const outcomes = await settled;
    check('query rejection reaches every consumer unchanged',
      outcomes.every((outcome) => outcome.status === 'rejected' && outcome.reason === error));
    const recovered = await refresh();
    check('rejection clears the in-flight request for a retry',
      calls === 2 && recovered.join() === 'recovered', { calls, recovered });
  }

  {
    const error = new Error('bridge unavailable');
    let calls = 0;
    const refresh = createCoalescedRefresh(() => {
      calls++;
      if (calls === 1) throw error;
      return Promise.resolve('ready');
    });
    let pending: Promise<string> | undefined;
    let thrown: unknown;
    try { pending = refresh(); } catch (reason) { thrown = reason; }
    check('a synchronous query throw becomes a promise rejection', !!pending && thrown === undefined);
    if (pending) {
      const [outcome] = await Promise.allSettled([pending]);
      check('a synchronous query error is preserved', outcome.status === 'rejected' && outcome.reason === error);
    }
    const recovered = await refresh();
    check('a synchronous query throw also permits a later retry', calls === 2 && recovered === 'ready', calls);
  }

  {
    const left = deferred<string>();
    const right = deferred<string>();
    const refreshLeft = createCoalescedRefresh(() => left.promise);
    const refreshRight = createCoalescedRefresh(() => right.promise);
    const first = refreshLeft();
    const second = refreshRight();
    check('independent catalogues do not share refresh state', first !== second);
    left.resolve('devices');
    right.resolve('images');
    const results = await Promise.all([first, second]);
    check('independent catalogue results stay separate', results.join() === 'devices,images', results);
  }

  {
    const cases = [
      { name: 'legacy aliases', input: { id: 'legacy', apiLevel: '35', installed: true, abi: 'x86_64', tag: 'google_apis' }, arch: 'x86_64', variant: 'google_apis' },
      { name: 'canonical fields', input: { id: 'canonical', apiLevel: '34', installed: false, arch: 'arm64-v8a', variant: 'default' }, arch: 'arm64-v8a', variant: 'default' },
      { name: 'canonical fields with conflicting aliases', input: { id: 'both', apiLevel: '36', installed: true, arch: 'x86_64', variant: 'google_apis_playstore', abi: 'arm64-v8a', tag: 'android-tv' }, arch: 'x86_64', variant: 'google_apis_playstore' },
      { name: 'mixed canonical and legacy fields', input: { id: 'mixed', apiLevel: '33', installed: false, arch: 'x86', tag: 'android-wear' }, arch: 'x86', variant: 'android-wear' },
    ];
    for (const test of cases) {
      const before = JSON.stringify(test.input);
      const image = normalizeSystemImage(test.input);
      check(`${test.name} normalize architecture and variant`,
        image.arch === test.arch && image.variant === test.variant, image);
      check(`${test.name} preserve package identity and installation state`,
        image.id === test.input.id && image.apiLevel === test.input.apiLevel && image.installed === test.input.installed, image);
      check(`${test.name} do not mutate the bridge payload`, JSON.stringify(test.input) === before);
    }
  }

  type SystemImage = ReturnType<typeof normalizeSystemImage>;
  const image = (id: string, variant: string, apiLevel = '35', installed = false, arch = 'x86_64'): SystemImage =>
    ({ id, variant, apiLevel, installed, arch });
  const ids = (images: SystemImage[]) => images.map((item) => item.id);

  {
    const images = [
      image('phone-default', 'default'),
      image('phone-google', 'google_apis', '34', true),
      image('phone-playstore', 'google_apis_playstore'),
      image('wear', 'android-wear'),
      image('android-tv', 'android-tv'),
      image('google-tv', 'google-tv'),
      image('automotive', 'android-automotive'),
      image('automotive-google', 'google_apis_automotive'),
    ];
    const before = JSON.stringify(images);
    const phones = ['phone-default', 'phone-google', 'phone-playstore'];
    const cases = [
      { name: 'unspecified profile', profile: undefined, expected: phones },
      { name: 'phone id', profile: 'pixel_8', expected: phones },
      { name: 'phone profile', profile: { id: 'pixel_8', name: 'Pixel 8', category: 'phone' }, expected: phones },
      { name: 'tablet id', profile: 'pixel_tablet', expected: phones },
      { name: 'tablet profile', profile: { id: 'pixel_tablet', name: 'Pixel Tablet', category: 'tablet' }, expected: phones },
      { name: 'wearable id', profile: 'wearos_large_round', expected: ['wear'] },
      { name: 'wearable profile', profile: { id: 'wearos_large_round', name: 'Wear OS Large Round', category: 'wear' }, expected: ['wear'] },
      { name: 'TV id', profile: 'tv_1080p', expected: ['android-tv', 'google-tv'] },
      { name: 'TV profile', profile: { id: 'tv_1080p', name: 'Android TV', category: 'tv' }, expected: ['android-tv', 'google-tv'] },
      { name: 'automotive id', profile: 'automotive_1024p_landscape', expected: ['automotive', 'automotive-google'] },
      { name: 'automotive profile', profile: { id: 'automotive_1024p_landscape', name: 'Automotive Landscape', category: 'automotive' }, expected: ['automotive', 'automotive-google'] },
    ];
    for (const test of cases) {
      const selected = ids(filterImagesForProfile(images, test.profile));
      check(`${test.name} receives only its image family`, selected.join() === test.expected.join(), selected);
    }
    check('profile filtering does not mutate source images or their order', JSON.stringify(images) === before);
    check('an empty catalogue filters to an empty list', filterImagesForProfile([], 'pixel_8').length === 0);
  }

  {
    const images = [
      image('incompatible-installed-36', 'default', '36', true, 'arm64-v8a'),
      image('compatible-download-36', 'default', '36'),
      image('compatible-installed-9', 'default', '9', true),
      image('incompatible-download-37', 'default', '37', false, 'arm64-v8a'),
      image('compatible-installed-35-z', 'default', '35', true, 'x86'),
      image('compatible-installed-35-a', 'default', '35', true),
      image('compatible-download-10', 'default', '10'),
      image('incompatible-installed-34', 'default', '34', true, 'arm64-v8a'),
      image('incompatible-download-33', 'default', '33', false, 'arm64-v8a'),
    ];
    const before = JSON.stringify(images);
    const expected = [
      'compatible-installed-35-a', 'compatible-installed-35-z', 'compatible-installed-9',
      'compatible-download-36', 'compatible-download-10',
      'incompatible-installed-36', 'incompatible-installed-34',
      'incompatible-download-37', 'incompatible-download-33',
    ];
    const sorted = sortSystemImages(images, ['x86_64', 'x86']);
    check('image ordering honors compatibility, installation, numeric API and ID',
      ids(sorted).join() === expected.join(), ids(sorted));
    check('image sorting returns a separate array', sorted !== images);
    check('image sorting does not mutate source images or their order', JSON.stringify(images) === before);
    check('image sorting preserves each complete image record',
      sorted.every((item) => JSON.stringify(item) === JSON.stringify(images.find((source) => source.id === item.id))));
    check('image sorting is deterministic when input order changes',
      ids(sortSystemImages([...images].reverse(), ['x86_64', 'x86'])).join() === expected.join());
    check('an empty catalogue sorts to an empty list', sortSystemImages([], ['x86_64']).length === 0);
  }

  console.log(failures === 0 ? '\nALL PASS' : `\n${failures} FAILED`);
  process.exit(failures === 0 ? 0 : 1);
}

void main().catch((error: unknown) => {
  console.error('FAIL  Android refresh checks could not complete', error);
  process.exit(1);
});
