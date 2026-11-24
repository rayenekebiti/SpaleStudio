const nativeObserver = Symbol.for('spalestudio.nativeObserver');

function nativeConstructor<T>(ctor: T): T {
  return (ctor as T & { [nativeObserver]?: T })[nativeObserver] ?? ctor;
}

type ManagedObserver = Pick<ResizeObserver, 'unobserve' | 'disconnect'>;
type ObserverGroup<T> = { view: Window; observer: T; targets: Set<Element> };

class WindowObservers<T extends ManagedObserver, E extends { target: Element }> {
  private readonly byWindow = new Map<Window, ObserverGroup<T>>();
  private readonly byTarget = new Map<Element, ObserverGroup<T>>();

  constructor(
    private readonly create: (view: Window, callback: (entries: E[]) => void) => T,
    private readonly callback: (entries: E[]) => void,
  ) {}

  observe(target: Element, view: Window, start: (observer: T) => void): void {
    const previous = this.byTarget.get(target);
    let group = this.byWindow.get(view);
    if (!group) {
      const observer = this.create(view, entries => {
        const current = entries.filter(entry => this.byTarget.get(entry.target) === group);
        if (current.length) this.callback(current);
      });
      group = { view, observer, targets: new Set() };
      this.byWindow.set(view, group);
    }
    try { start(group.observer); }
    catch (error) { this.releaseIfEmpty(group); throw error; }
    if (previous && previous !== group) {
      previous.observer.unobserve(target);
      previous.targets.delete(target);
      this.releaseIfEmpty(previous);
    }
    group.targets.add(target);
    this.byTarget.set(target, group);
  }

  unobserve(target: Element): void {
    const group = this.byTarget.get(target);
    if (!group) return;
    group.observer.unobserve(target);
    group.targets.delete(target);
    this.byTarget.delete(target);
    this.releaseIfEmpty(group);
  }

  private releaseIfEmpty(group: ObserverGroup<T>): void {
    if (group.targets.size) return;
    group.observer.disconnect();
    this.byWindow.delete(group.view);
  }

  disconnect(): void {
    for (const group of this.byWindow.values()) group.observer.disconnect();
    this.byWindow.clear();
    this.byTarget.clear();
  }

  takeRecords(read: (observer: T) => E[]): E[] {
    return [...this.byWindow.values()].flatMap(group =>
      read(group.observer).filter(entry => this.byTarget.get(entry.target) === group));
  }
}

export function installCrossWindowObservers(host: Window = window): void {
  const globals = host as Window & typeof globalThis;
  const NativeResize = globals.ResizeObserver;
  if (NativeResize && nativeConstructor(NativeResize) === NativeResize) {
    class CrossWindowResizeObserver {
      static readonly [nativeObserver] = NativeResize;
      private readonly observers: WindowObservers<ResizeObserver, ResizeObserverEntry>;

      constructor(callback: ResizeObserverCallback) {
        this.observers = new WindowObservers((view, receive) => {
          const ctor = view === host ? NativeResize
            : nativeConstructor((view as Window & typeof globalThis).ResizeObserver ?? NativeResize);
          return new ctor(receive);
        }, entries => callback.call(this as unknown as ResizeObserver, entries, this as unknown as ResizeObserver));
      }

      observe(target: Element, options?: ResizeObserverOptions): void {
        this.observers.observe(target, target.ownerDocument?.defaultView ?? host,
          observer => observer.observe(target, options));
      }
      unobserve(target: Element): void { this.observers.unobserve(target); }
      disconnect(): void { this.observers.disconnect(); }
    }
    globals.ResizeObserver = CrossWindowResizeObserver as unknown as typeof ResizeObserver;
  }

  const NativeIntersection = globals.IntersectionObserver;
  if (NativeIntersection && nativeConstructor(NativeIntersection) === NativeIntersection) {
    class CrossWindowIntersectionObserver {
      static readonly [nativeObserver] = NativeIntersection;
      private readonly observers: WindowObservers<IntersectionObserver, IntersectionObserverEntry>;

      constructor(callback: IntersectionObserverCallback, private readonly options?: IntersectionObserverInit) {
        this.observers = new WindowObservers((view, receive) => {
          const ctor = view === host ? NativeIntersection
            : nativeConstructor((view as Window & typeof globalThis).IntersectionObserver ?? NativeIntersection);
          return new ctor(receive, this.options);
        }, entries => callback.call(this as unknown as IntersectionObserver, entries, this as unknown as IntersectionObserver));
      }

      get root() { return this.options?.root ?? null; }
      get rootMargin() { return this.options?.rootMargin ?? '0px'; }
      get thresholds() { const t = this.options?.threshold ?? 0; return Array.isArray(t) ? t : [t]; }
      observe(target: Element): void {
        const root = this.root;
        const doc = root ? root.ownerDocument ?? root as Document : target.ownerDocument;
        this.observers.observe(target, doc?.defaultView ?? host, observer => observer.observe(target));
      }
      unobserve(target: Element): void { this.observers.unobserve(target); }
      disconnect(): void { this.observers.disconnect(); }
      takeRecords(): IntersectionObserverEntry[] { return this.observers.takeRecords(observer => observer.takeRecords()); }
    }
    globals.IntersectionObserver = CrossWindowIntersectionObserver as unknown as typeof IntersectionObserver;
  }
}
