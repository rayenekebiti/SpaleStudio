const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const assert = require('node:assert/strict');
const ts = require('typescript');

const repo = path.resolve(__dirname, '..');
const sourceArg = process.argv.indexOf('--source');
const modulePath = path.join(repo, 'src/renderer/lib/cross-window-observers.ts');
const sourcePath = sourceArg >= 0 ? path.resolve(process.argv[sourceArg + 1])
  : fs.existsSync(modulePath) ? modulePath : path.join(repo, 'src/renderer/lib/swarm-popout.ts');
const source = fs.readFileSync(sourcePath, 'utf8');
const legacy = path.basename(sourcePath) === 'swarm-popout.ts';
const ast = ts.createSourceFile(sourcePath, source, ts.ScriptTarget.Latest, true);
const declaration = ast.statements.find(node => ts.isFunctionDeclaration(node)
  && node.name?.text === 'installCrossWindowObservers');
assert.ok(declaration, 'Production install function exists');
const code = ts.transpileModule(legacy ? declaration.getText(ast) : source, {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
}).outputText + '\nglobalThis.install = installCrossWindowObservers;';
let checks = 0;
function check(name, run) { run(); checks++; console.log('PASS ' + name); }

function fixture() {
  const natives = [];
  function realm(name) {
    const win = { name };
    win.document = { nodeType: 9, ownerDocument: null, defaultView: win };
    for (const kind of ['ResizeObserver', 'IntersectionObserver']) {
      win[kind] = class NativeObserver {
        constructor(callback, options) {
          assert.equal(typeof callback, 'function');
          this.kind = kind;
          this.realm = win;
          this.callback = callback;
          this.options = options;
          this.root = options?.root ?? null;
          this.rootMargin = options?.rootMargin ?? '0px 0px 0px 0px';
          this.thresholds = [options?.threshold ?? 0].flat().sort((a, b) => a - b);
          this.targets = new Set();
          this.records = [];
          this.disconnects = 0;
          this.observeCalls = [];
          natives.push(this);
        }
        observe(target, options) {
          if (target.rejectIn === this.realm) throw Error('Fixture native observe rejected');
          this.targets.add(target); this.observeCalls.push({ target, options });
        }
        unobserve(target) { this.targets.delete(target); }
        disconnect() { this.disconnects++; this.targets.clear(); }
        takeRecords() { return this.records.splice(0); }
        emit(entries) { this.callback.call(this, entries, this); }
      };
    }
    return win;
  }
  const main = realm('main');
  const popout = realm('popout');
  const other = realm('other');
  const load = () => {
    const context = { window: main, exports: {}, console };
    vm.runInNewContext(code, context, { filename: sourcePath });
    return context.install;
  };
  const install = load();
  install(main);
  const element = win => ({ nodeType: 1, ownerDocument: win.document });
  const owners = target => natives.filter(native => native.targets.has(target));
  const owner = target => { const matches = owners(target); assert.equal(matches.length, 1); return matches[0]; };
  return { main, popout, other, natives, install, load, element, owners, owner };
}

if (process.argv.includes('--baseline')) {
  assert.ok(legacy, '--baseline requires the original swarm-popout.ts source');
  for (const kind of ['ResizeObserver', 'IntersectionObserver']) {
    check('Original ' + kind + ' reproduces recursive main-window stack overflow', () => {
      const f = fixture();
      const observer = new f.main[kind](() => {});
      assert.throws(() => observer.observe(f.element(f.main)), error => {
        assert.equal(error.name, 'RangeError');
        assert.match(error.message, /call stack/i);
        assert.match(error.stack, new RegExp('CrossWindow' + kind + '\\.observe'));
        console.log(error.stack.split('\n').slice(0, 5).join('\n'));
        return true;
      });
      assert.equal(f.natives.length, 0, 'Failure happens before a native observer is reached');
    });
  }
  console.log(JSON.stringify({ source: sourcePath, baseline: true, checks }));
  process.exit(0);
}

for (const kind of ['ResizeObserver', 'IntersectionObserver']) {
  check(kind + ' routes main and popout targets to their native realms', () => {
    const f = fixture();
    const calls = [];
    const observer = new f.main[kind](function (entries, instance) { calls.push({ entries, instance, receiver: this }); });
    const mainTarget = f.element(f.main), popoutTarget = f.element(f.popout);
    const options = { box: 'border-box' };
    observer.observe(mainTarget, options);
    observer.observe(popoutTarget, options);
    assert.equal(f.owner(mainTarget).realm, f.main);
    assert.equal(f.owner(popoutTarget).realm, f.popout);
    if (kind === 'ResizeObserver') assert.equal(f.owner(popoutTarget).observeCalls.at(-1).options, options);
    const entries = [{ target: popoutTarget }];
    f.owner(popoutTarget).emit(entries);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].entries[0], entries[0]);
    assert.equal(calls[0].instance, observer);
    assert.equal(calls[0].receiver, observer);
    observer.disconnect();
  });

  check(kind + ' repeated install and repeated observe preserve one registration', () => {
    const f = fixture(), constructor = f.main[kind];
    f.install(f.main); f.install(f.main);
    f.load()(f.main);
    assert.equal(f.main[kind], constructor);
    const observer = new f.main[kind](() => {}), target = f.element(f.main);
    observer.observe(target); const native = f.owner(target);
    observer.observe(target);
    assert.equal(f.owner(target), native);
    observer.disconnect();
  });

  check(kind + ' unwraps an independently patched foreign window', () => {
    const f = fixture();
    f.install(f.popout);
    const observer = new f.main[kind](() => {}), target = f.element(f.popout);
    observer.observe(target);
    assert.equal(f.owner(target).realm, f.popout);
    const reverse = new f.popout[kind](() => {}), mainTarget = f.element(f.main);
    reverse.observe(mainTarget);
    assert.equal(f.owner(mainTarget).realm, f.main);
    observer.disconnect(); reverse.disconnect();
  });

  check(kind + ' falls back to captured host native when foreign constructor is absent', () => {
    const f = fixture(); f.popout[kind] = undefined;
    const observer = new f.main[kind](() => {}), target = f.element(f.popout);
    observer.observe(target);
    assert.equal(f.owner(target).realm, f.main);
    observer.unobserve(target);
    assert.equal(f.owners(target).length, 0);
    observer.disconnect();
  });

  check(kind + ' failed native observation releases its empty delegate and can retry', () => {
    const f = fixture(), observer = new f.main[kind](() => {}), target = f.element(f.popout);
    target.rejectIn = f.popout;
    assert.throws(() => observer.observe(target), /Fixture native observe rejected/);
    assert.equal(f.owners(target).length, 0);
    const failed = f.natives.at(-1);
    assert.ok(failed.disconnects > 0);
    target.rejectIn = undefined;
    observer.observe(target);
    assert.notEqual(f.owner(target), failed);
    observer.disconnect();
  });

  check(kind + ' failed adopted-target migration preserves the prior registration', () => {
    const f = fixture(), observer = new f.main[kind](() => {}), target = f.element(f.main);
    observer.observe(target); const original = f.owner(target);
    target.ownerDocument = f.popout.document; target.rejectIn = f.popout;
    assert.throws(() => observer.observe(target), /Fixture native observe rejected/);
    assert.equal(f.owner(target), original);
    observer.unobserve(target);
    assert.equal(f.owners(target).length, 0);
    observer.disconnect();
  });

  check(kind + ' unobserve releases registration after document adoption', () => {
    const f = fixture(), observer = new f.main[kind](() => {}), target = f.element(f.popout);
    observer.observe(target); const oldNative = f.owner(target);
    target.ownerDocument = f.main.document;
    observer.unobserve(target); observer.unobserve(target);
    assert.equal(f.owners(target).length, 0);
    assert.ok(oldNative.disconnects > 0, 'Empty foreign observer is released');
    observer.disconnect();
  });

  check(kind + ' reobserve migrates an adopted target without duplicate delivery', () => {
    const f = fixture(), calls = [];
    const observer = new f.main[kind](entries => calls.push(...entries)), target = f.element(f.popout);
    observer.observe(target); const oldNative = f.owner(target);
    target.ownerDocument = f.main.document;
    observer.observe(target);
    assert.equal(f.owner(target).realm, f.main);
    oldNative.emit([{ target }]);
    assert.equal(calls.length, 0, 'Old realm callback is stale');
    f.owner(target).emit([{ target }]);
    assert.equal(calls.length, 1);
    observer.disconnect();
  });

  check(kind + ' disconnect is repeatable, rejects stale delivery and permits reuse', () => {
    const f = fixture(), calls = [];
    const observer = new f.main[kind](entries => calls.push(...entries));
    const mainTarget = f.element(f.main), popoutTarget = f.element(f.popout);
    observer.observe(mainTarget); observer.observe(popoutTarget);
    const oldMain = f.owner(mainTarget), oldPopout = f.owner(popoutTarget);
    observer.disconnect(); observer.disconnect();
    assert.equal(f.owners(mainTarget).length + f.owners(popoutTarget).length, 0);
    oldMain.emit([{ target: mainTarget }]); oldPopout.emit([{ target: popoutTarget }]);
    assert.equal(calls.length, 0);
    observer.observe(mainTarget);
    oldMain.emit([{ target: mainTarget }]);
    assert.equal(calls.length, 0, 'Prior generation stays stale after reuse');
    f.owner(mainTarget).emit([{ target: mainTarget }]);
    assert.equal(calls.length, 1);
    observer.disconnect();
  });
}

for (const rootKind of ['Element', 'Document']) {
  check('IntersectionObserver explicit ' + rootKind + ' root owns observe and unobserve', () => {
    const f = fixture(), root = rootKind === 'Document' ? f.popout.document : f.element(f.popout);
    const observer = new f.main.IntersectionObserver(() => {}, { root });
    const target = f.element(f.other);
    observer.observe(target);
    assert.equal(f.owner(target).realm, f.popout);
    assert.equal(f.owner(target).options.root, root);
    assert.equal(observer.root, root);
    observer.unobserve(target);
    assert.equal(f.owners(target).length, 0);
    observer.disconnect();
  });
}

check('IntersectionObserver takeRecords drains all active native windows', () => {
  const f = fixture(), observer = new f.main.IntersectionObserver(() => {});
  const a = f.element(f.main), b = f.element(f.popout);
  observer.observe(a); observer.observe(b);
  f.owner(a).records.push({ target: a }); f.owner(b).records.push({ target: b });
  const entries = observer.takeRecords();
  assert.equal(entries.length, 2);
  assert.ok(entries.some(entry => entry.target === a) && entries.some(entry => entry.target === b));
  assert.equal(observer.takeRecords().length, 0);
  observer.disconnect();
});

console.log(JSON.stringify({ source: sourcePath, checks, scope: 'Production bridge, fake native observers, no Studio runtime' }));
