globalThis.__spaleRun = (function () {
  var R = null;
  var DARK = '#0b0c10';
  var KEPT = '__spaleAgentsBefore';
  var BUILDING = '__spaleAgentsBuilding';
  var LOCAL = /^(localhost|127\.0\.0\.1|\[::1\]|.+\.localhost)$/.test(location.hostname);
  var WATCH = 'header,nav,main,section,article,aside,footer,figure,h1,h2,h3,h4,h5,h6,p,a,button,img,svg,canvas,video,li,input,textarea,select,label,table,[class],[id]';
  var LOOK = ['color', 'backgroundColor', 'borderTopColor', 'borderRadius', 'boxShadow', 'opacity', 'backgroundImage', 'backgroundSize', 'backgroundPosition'];
  var IMAGE = 6;
  var PAGE = ['backgroundColor', 'backgroundImage', 'backgroundSize', 'backgroundPosition'];
  var EASE = 'cubic-bezier(.22,.8,.3,1)';
  var TRAVEL = 220;
  var WORK = 360;
  var MOST_STOPS = 6;
  var MOST_FLOWING = 40;
  var CAMERA_REST = 1200;
  var CAMERA_REST_CROWD = 3200;
  var MEASURE_REST = 150;
  var GLIDE_SLOWEST = 30;
  var GLIDE_FASTEST = 170;
  var PACE_SLOWEST = 620;
  var PACE_FASTEST = 170;
  var NEW_BUILD_AFTER = 12000;
  var CROWD = 3;
  var MOST_HELD = 12;
  var MOST_CHANGES = 150;
  var ARMED_FOR = 5000;
  var NEW_PAGE = 0.6;
  var CATCH_UP = 9000;
  var CATCH_UP_ALONE = 6000;
  var JOB_QUICKEST = 200;
  var JOB_CALMEST = 1400;
  var TICK_SHORTEST = 60;
  var TICK_LONGEST = 260;
  var CAMERA_FASTEST = 2600;
  var NEAR_GAP = 150;
  var LINGER = 10000;
  var PER_PIECE = 220;
  var OWN_SHORTEST = 1500;
  var END_TIME = 2400;
  var END_PER_PIECE = 60;
  var WINDOW_TIME = 1200;
  var STROKE_SHORTEST = 340;
  var STROKE_LONGEST = 1400;
  var SAVE_LANDS = 1500;
  var SHIFT = 320;
  var BIG_LONGEST = 1500;
  var BIG_PER_PIXEL = 3;
  var PATIENCE = 2000;
  var NO_PAINT = { backgroundColor: 'transparent', backgroundImage: 'none', boxShadow: 'none', borderTopColor: 'transparent', borderRightColor: 'transparent', borderBottomColor: 'transparent', borderLeftColor: 'transparent' };
  var WHOLE_BOX = 0.7;
  var WHOLE_BLOCK = 0.42;
  var WALK = 0.3;
  var WALK_SHORTEST = 160;
  var WALK_LONGEST = 620;
  var WALK_PER_PIXEL = 0.9;
  var GLIDE = 'cubic-bezier(.45,.05,.35,1)';
  var RISE = 420;
  var MOST_PIECES = 4000;
  var CAMERA_EASE = 0.6;
  var EDGE_AT = 0.62;
  var EDGE_WORDS = 8;
  var MARKER = /^\s*(slot|part|section|placeholder|todo|pending|fill)[\s_:#-]*[\w-]{0,16}\s*$/i;
  var WHOLE_FILE = /<\/html>\s*$/i;
  var WHOLE_PIECE = /^(h[1-6]|p|img|svg|video|canvas|picture|button|input|textarea|select|pre|hr|iframe)$/;
  var NOT_SHOWN = /^(script|style|link|meta|template|noscript|title)$/;

  function still() { return matchMedia('(prefers-reduced-motion: reduce)').matches; }
  function wait(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }
  function part(style, parent) {
    var el = document.createElement('div');
    el.style.cssText = style;
    parent.appendChild(el);
    return el;
  }

  function run(a) {
    if (a.gone) {
      if (!R) { if (a.quiet) wentOff(a.id); return; }
      var leaving = R.agents.get(a.id);
      if (leaving && a.quiet && !a.now && R.build && R.build.printing) {
        leaving.going = true;
        leaving.idle = true;
        clearTimeout(leaving.goTimer);
        leaving.goTimer = setTimeout(function () { run({ id: a.id, gone: true, quiet: true, now: true }); }, LINGER);
        goWhenDone(leaving);
        if (R && R.build && !R.build.beat) beat();
        return;
      }
      if (leaving) leave(leaving);
      else if (a.quiet) wentOff(a.id);
      if (R.build) moveOn(R.build);
      if (!R.agents.size && !a.quiet) clear();
      else if (!R.agents.size && R.build && R.build.printing) { R.asking = null; clearOver(); if (!R.build.beat) beat(); }
      else if (!R.agents.size) { closeBuild(); R.asking = null; clearOver(); R.host.remove(); }
      else if (R.hover && R.hover.who === a.id && !R.asking) clearOver();
      return;
    }
    if (a.release) {
      if (R) { R.asking = null; clearOver(); }
      return;
    }
    if (a.hidden !== undefined) {
      if (R) { settle(); R.host.style.visibility = a.hidden ? 'hidden' : 'visible'; }
      return;
    }
    if (!R) { R = start(); watchHead(); keepBuilding(); }
    if (a.watch) return;
    if (!a.name && !a.arm) return;
    if (a.arm && !a.name) { arm(null); return; }
    if (!R.host.isConnected) document.documentElement.appendChild(R.host);
    var p = R.agents.get(a.id) || join(a);
    p.name = a.name;
    if (p.going) { p.going = false; clearTimeout(p.goTimer); }
    if (a.label) p.idle = a.idle === undefined ? a.label === 'Idle' : a.idle;
    buildCheck();
    if (R.build && !p.atEdge && !p.on && !p.placing) {
      waitAtEdge(p);
      if (R.build.printing && !R.build.beat) beat();
    }
    if (p.idle && R.build && R.build.printing && !R.build.beat) settled(R.build);
    if (a.arm) { say(p, a.label); arm(p, a.targets); if (!R.build) place(p); return; }
    if (a.at) { settle(); p.atEdge = false; p.px = a.at[0]; p.py = a.at[1]; p.x = p.px + scrollX; p.y = p.py + scrollY; p.on = null; p.seen = true; p.box.style.opacity = '0'; p.who.style.transitionDuration = TRAVEL + 'ms'; }
    say(p, a.label);
    if (a.press) pressed(p);
    if (a.edit) edited(p, a.edit);
    if (!R.build || a.at) place(p);
  }

  function wentOff(id) {
    if (globalThis.spaleAgentAsk) globalThis.spaleAgentAsk(JSON.stringify({ left: id }));
  }
  function leave(p) {
    wentOff(p.id);
    if (R.editor === p) R.editor = null;
    clearTimeout(p.goTimer);
    if (p.job && R.build) {
      var build = R.build;
      build.active.delete(p.job);
      p.job.forEach(function (s) { comeUp(build, s); });
      p.job = null;
    }
    [p.box, p.who].forEach(function (el) {
      el.animate([{ opacity: el.style.opacity || 1 }, { opacity: 0 }], { duration: 180, easing: 'ease-out', fill: 'forwards' }).onfinish = function () { el.remove(); };
    });
    clearInterval(p.typing);
    clearTimeout(p.codeTimer);
    clearTimeout(p.frameTimer);
    clearTimeout(p.doneTimer);
    R.agents.delete(p.id);
    if (p.own.length && R.build) {
      p.own = [];
      var left = R.build;
      setTimeout(function () { if (R && R.build === left) refresh(); }, 0);
    }
  }

  function say(p, label) {
    if (R.agents.size > (R.build ? EDGE_WORDS : CROWD)) { p.act.style.display = 'none'; p.saying = label || p.saying; return; }
    if (!label || label === p.saying) return;
    var first = !p.saying;
    p.saying = label;
    p.act.style.display = 'block';
    if (first || still()) { p.line.textContent = label; return; }
    if (p.leavingLine) return;
    p.leavingLine = p.line.animate([{ opacity: 1, transform: 'none' }, { opacity: 0, transform: 'translateY(-6px)' }], { duration: 120, easing: 'ease-in', fill: 'forwards' });
    p.leavingLine.onfinish = function () {
      p.leavingLine.cancel();
      p.leavingLine = null;
      p.line.textContent = p.saying;
      p.line.animate([{ opacity: 0, transform: 'translateY(6px)' }, { opacity: 1, transform: 'none' }], { duration: 180, easing: 'cubic-bezier(.2,.8,.2,1)' });
    };
  }

  function clear() {
    closeBuild();
    settle();
    disarm();
    R.done.abort();
    clearTimeout(R.rest);
    clearTimeout(R.pulling);
    clearTimeout(R.doubt);
    clearInterval(R.rollTimer);
    if (R.headWatch) R.headWatch.disconnect();
    R.sized.disconnect();
    R.host.remove();
    R = null;
  }

  function start() {
    var host = document.createElement('div');
    host.dataset.spaleAgents = '';
    host.setAttribute('aria-hidden', 'true');
    host.style.cssText = 'all:initial;display:block;position:absolute;left:0;top:0;width:100%;height:0;z-index:2147483647;pointer-events:none;overflow:clip;contain:layout style';
    var shadow = host.attachShadow({ mode: 'closed' });
    var over = part('position:absolute;left:0;top:0;z-index:4;box-sizing:border-box;border:1.5px solid;border-radius:5px;opacity:0;transition:opacity .16s ease,left .18s cubic-bezier(.2,.8,.2,1),top .18s cubic-bezier(.2,.8,.2,1),width .18s cubic-bezier(.2,.8,.2,1),height .18s cubic-bezier(.2,.8,.2,1)', shadow);
    var hint = part('position:absolute;left:0;top:0;z-index:5;padding:5px 11px;border-radius:999px;color:' + DARK + ';font:700 12px/1.3 system-ui,sans-serif;cursor:pointer;opacity:0;pointer-events:none;box-shadow:0 6px 18px rgba(0,0,0,.4);transition:opacity .16s ease,transform .18s cubic-bezier(.2,.8,.2,1)', shadow);
    var fit = function () {
      host.style.height = '0';
      host.style.height = Math.max(document.documentElement.scrollHeight, innerHeight) + 'px';
    };
    var sized = new ResizeObserver(function () { fit(); });
    var room = { fit: fit, pulls: 0, pulled: 0, asked: 0, retries: 0, build: null, checkedBuild: 0, slots: new Set(), emptied: new Set(), spots: 0, pullBy: null, ranScripts: new WeakSet(document.querySelectorAll('script')), host: host, shadow: shadow, over: over, hint: hint, sized: sized, asking: null, agents: new Map(), done: new AbortController(), hover: null, rest: 0, heldUntil: 0, lookedAt: 0, frontier: 0, builtAt: 0, camera: 0, cameraAt: 0, cameraY: 0, frameId: 0, before: null, sure: false, early: null, doubt: 0, rolling: null, rollTimer: 0, headWatch: null, armedAt: 0, editor: null, claims: [], watching: null, armEnd: 0, noticing: 0, measured: 0, pulling: 0, saw: false, selfBuilt: false, shows: new Set(), held: new WeakSet(), line: [], pacing: 0, slow: null };
    sized.observe(document.body);
    fit();
    hint.addEventListener('click', function (e) { if (e.isTrusted) { e.stopPropagation(); ask(); } });
    var on = { capture: true, signal: room.done.signal };
    var soft = { capture: true, passive: true, signal: room.done.signal };
    addEventListener('pointermove', function (e) {
      if (!e.isTrusted || mine(e)) return;
      clearTimeout(room.rest);
      if (e.target === host) return;
      var target = e.target;
      room.rest = setTimeout(function () { pointAt(target); }, 110);
    }, soft);
    addEventListener('pointerdown', function (e) {
      if (!e.isTrusted || mine(e) || !room.asking || e.target === host) return;
      room.asking = null;
      clearOver();
      if (globalThis.spaleAgentAsk) globalThis.spaleAgentAsk(JSON.stringify({ closed: true }));
    }, soft);
    addEventListener('contextmenu', function (e) {
      if (!e.isTrusted || mine(e)) return;
      room.asking = null;
      pointAt(e.target);
      if (!room.hover) return;
      e.preventDefault();
      e.stopPropagation();
      ask();
    }, on);
    addEventListener('wheel', function (e) { if (e.isTrusted) room.heldUntil = Date.now() + 20000; }, soft);
    var loose = function (p) { p.who.style.transitionDuration = TRAVEL + 'ms'; p.box.style.transitionDuration = TRAVEL + 'ms'; };
    var settled = 0;
    var again = function () {
      if (room.frameId) return;
      room.frameId = requestAnimationFrame(function () {
        room.frameId = 0;
        if (R !== room) return;
        room.agents.forEach(function (p) {
          p.who.style.transitionDuration = '0ms';
          p.box.style.transitionDuration = '0ms';
          place(p);
        });
        clearTimeout(settled);
        settled = setTimeout(function () { room.agents.forEach(loose); }, 140);
      });
    };
    addEventListener('scroll', function (e) {
      if (e.target !== document) again();
      else if (room.build) moveOn(room.build);
    }, soft);
    addEventListener('resize', function () { fit(); again(); }, soft);
    addEventListener('pagehide', function () {
      var building = room.build;
      if (building && building.printing) {
        try { sessionStorage.setItem(BUILDING, JSON.stringify({ url: location.href, at: Date.now(), y: building.y })); } catch (e) { }
        return;
      }
      var look = room.before || room.rolling;
      if (!look) return;
      try { sessionStorage.setItem(KEPT, JSON.stringify({ url: location.href, at: Date.now(), list: look.map(plain), page: look.page })); } catch (e) { }
    }, soft);
    return room;
  }

  function mine(e) {
    var found = false;
    R.agents.forEach(function (p) { if (Math.abs(e.clientX - p.px) < 3 && Math.abs(e.clientY - p.py) < 3) found = true; });
    return found;
  }

  function join(a) {
    var t = a.colour, calm = still();
    var box = part('position:absolute;left:0;top:0;z-index:2;box-sizing:border-box;border:2px solid ' + t + ';border-radius:3px;color:' + t + ';opacity:0' + (calm ? '' : ';transition:left ' + TRAVEL + 'ms ease,top ' + TRAVEL + 'ms ease,width ' + TRAVEL + 'ms ease,height ' + TRAVEL + 'ms ease,opacity .15s ease'), R.shadow);
    ['left:-5px;top:-5px', 'right:-5px;top:-5px', 'left:-5px;bottom:-5px', 'right:-5px;bottom:-5px'].forEach(function (spot) {
      part('position:absolute;' + spot + ';width:8px;height:8px;box-sizing:border-box;background:#fff;border:2px solid ' + t + ';border-radius:2px', box);
    });
    var who = part('position:absolute;left:0;top:0;z-index:3;width:0;height:0;visibility:hidden;will-change:transform' + (calm ? '' : ';transition:transform ' + TRAVEL + 'ms ' + EASE), R.shadow);
    var NS = 'http://www.w3.org/2000/svg';
    var svg = document.createElementNS(NS, 'svg');
    svg.setAttribute('viewBox', '0 0 26 30');
    svg.style.cssText = 'position:absolute;left:0;top:0;display:block;width:24px;height:28px;overflow:visible';
    var arrow = document.createElementNS(NS, 'path');
    arrow.setAttribute('d', 'M2 2 L2 24 L8.5 18.5 L13 28 L17.5 26 L13 17 L22 16 Z');
    arrow.setAttribute('fill', t);
    arrow.setAttribute('stroke', '#fff');
    arrow.setAttribute('stroke-width', '2');
    arrow.setAttribute('stroke-linejoin', 'round');
    svg.appendChild(arrow);
    who.appendChild(svg);
    var tag = part('position:absolute;left:18px;top:20px;width:max-content;display:flex;flex-direction:column;align-items:flex-start;gap:3px', who);
    var name = part('padding:2px 8px;border-radius:8px;background:' + t + ';color:' + DARK + ';font:700 12px/1.4 system-ui,sans-serif', tag);
    name.textContent = a.name;
    var act = part('max-width:240px;overflow:hidden;white-space:nowrap;text-overflow:ellipsis;padding:3px 8px;border-radius:8px;background:#14151a;color:#fff;border:1px solid ' + t + ';font:500 12px/1.3 system-ui,sans-serif;display:none', tag);
    var line = part('display:block;overflow:hidden;text-overflow:ellipsis;white-space:nowrap', act);
    var code = part('display:none;box-sizing:border-box;width:max-content;max-width:min(440px,70vw);padding:6px 9px;border-radius:8px;background:' + DARK + ';color:#9ef0b0;border:1px solid ' + t + ';font:500 12px/1.45 ui-monospace,Consolas,monospace;white-space:pre-wrap;overflow-wrap:anywhere', tag);
    var file = part('color:#8f93a3;margin-bottom:2px', code);
    var text = part('', code);
    if (!calm) who.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 200, easing: 'ease-out' });
    var p = { id: a.id, colour: t, name: a.name, box: box, who: who, tag: tag, act: act, line: line, saying: '', leavingLine: null, code: code, file: file, text: text, x: scrollX + 40 + a.id * 97 % Math.max(innerWidth - 200, 40), y: scrollY + 60 + a.id * 61 % Math.max(innerHeight - 180, 40), px: -9, py: -9, on: null, typing: 0, codeTimer: 0, busy: 0, seen: true, idle: false, atEdge: false, placing: false, freeAt: 0, job: null, own: [], stroke: null, due: 0, savedAt: 0, doneTimer: 0, going: false, goTimer: 0, tagLeft: false, drift: null, frameTimer: 0, spot: R.spots++ };
    R.agents.set(a.id, p);
    return p;
  }

  function place(p) {
    if (p.on && !p.atEdge) {
      if (!p.on.isConnected) p.on = null;
      else {
        var r = p.on.getBoundingClientRect();
        frameAt(p, r.left + scrollX, r.top + scrollY, r.width, r.height);
        if (r.height > innerHeight * 2.4) p.box.style.opacity = '0';
        p.x = Math.max(8, Math.min(scrollX + innerWidth - 40, r.left + scrollX + Math.min(r.width * 0.5, 280)));
        p.y = Math.max(8, r.top + scrollY + Math.min(r.height, 560) * 0.5);
      }
    }
    p.who.style.visibility = p.on || p.seen ? 'visible' : 'hidden';
    p.who.style.transform = 'translate(' + p.x + 'px,' + p.y + 'px)';
    var wide = Math.max(p.tag.offsetWidth, 120);
    var left = p.x - scrollX + 18 + wide > innerWidth;
    var up = p.y + 24 + p.tag.offsetHeight > document.documentElement.scrollHeight;
    p.tag.style.left = left ? 'auto' : '18px';
    p.tag.style.right = left ? '6px' : 'auto';
    p.tag.style.alignItems = left ? 'flex-end' : 'flex-start';
    p.tag.style.top = up ? 'auto' : '20px';
    p.tag.style.bottom = up ? '6px' : 'auto';
  }

  function frameAt(p, x, y, w, h) {
    p.box.style.left = x - 3 + 'px';
    p.box.style.top = y - 3 + 'px';
    p.box.style.width = w + 6 + 'px';
    p.box.style.height = h + 6 + 'px';
    p.box.style.opacity = '1';
  }

  function pressed(p) {
    var el = document.elementFromPoint(p.px, p.py);
    if (el && el !== document.body && el !== document.documentElement) p.on = el;
    if (!p.on || still()) return;
    place(p);
    p.box.animate([{ background: 'color-mix(in srgb,currentColor 34%,transparent)' }, { background: 'transparent' }], { duration: 900, easing: 'ease-out' });
  }

  function pick(sel) { try { return document.querySelector(sel); } catch (e) { return null; } }

  function buildsDown(y, h) {
    var now = Date.now();
    if (now - R.builtAt > NEW_BUILD_AFTER) {
      R.frontier = 0;
      R.cameraY = 0;
      if (now > R.heldUntil && !R.asking) scrollTo({ top: 0, behavior: still() ? 'auto' : 'smooth' });
    }
    R.builtAt = now;
    R.frontier = Math.max(R.frontier, y + Math.min(h, innerHeight * 0.5));
    if (!R.camera && !still()) {
      R.cameraAt = performance.now();
      R.camera = requestAnimationFrame(glide);
    }
  }
  function glide(at) {
    if (!R) return;
    R.camera = 0;
    var since = Math.min(0.05, (at - R.cameraAt) / 1000);
    R.cameraAt = at;
    var now = Date.now();
    if (now - R.builtAt > NEW_BUILD_AFTER) return;
    R.camera = requestAnimationFrame(glide);
    if (now < R.heldUntil || R.asking) { R.cameraY = scrollY; return; }
    var end = document.documentElement.scrollHeight - innerHeight;
    var goal = Math.min(R.frontier - innerHeight * 0.6, end);
    R.cameraY = Math.max(R.cameraY, scrollY - 2);
    var behind = goal - R.cameraY;
    if (behind < 1) return;
    R.cameraY += Math.min(behind, Math.max(GLIDE_SLOWEST, Math.min(GLIDE_FASTEST, behind * 0.4)) * since);
    scrollTo({ top: R.cameraY, behavior: 'instant' });
  }

  function look(y, h) {
    var now = Date.now();
    if (now < R.heldUntil || R.asking || now - R.lookedAt < (R.agents.size > 2 ? CAMERA_REST_CROWD : CAMERA_REST)) return false;
    var tall = Math.min(h, innerHeight - 160);
    var top = y - scrollY;
    if (top >= 70 && top + tall <= innerHeight - 70) return false;
    R.lookedAt = now;
    scrollTo({ top: y - Math.max(90, (innerHeight - tall) / 2), behavior: still() ? 'auto' : 'smooth' });
    return true;
  }


  function watchHead() {
    if (!LOCAL || still()) return;
    R.rolling = measure();
    fetch(location.href, { cache: 'no-store' }).then(function (reply) {
      if (R && !reply.ok) R.missing = true;
      return reply.ok ? reply.text() : '';
    }).then(function (html) { if (R && !R.source) R.source = html; }).catch(function () { });
    R.rollTimer = setInterval(function () { if (!R.before && !R.shows.size && !R.build && !document.hidden) R.rolling = measure(); }, 1000);
    R.headWatch = new MutationObserver(headMoved);
    R.headWatch.observe(document.head, { childList: true, subtree: true, characterData: true });
  }
  function headMoved() {
    if (R.sure) return;
    if (!R.before) R.before = R.rolling;
    clearTimeout(R.doubt);
    R.doubt = setTimeout(doubted, 400);
    soon();
  }
  function doubted() {
    if (!R || R.sure) return;
    dropEarly();
    R.before = null;
  }
  function dropEarly() {
    var early = R.early;
    if (!early) return;
    R.early = null;
    endShow(early.show);
  }
  function soon() {
    if (R.noticing) return;
    var next = function () {
      R.noticing = requestAnimationFrame(function () {
        if (!R) return;
        R.noticing = 0;
        R.measured = performance.now();
        play();
      });
    };
    var rest = MEASURE_REST - (performance.now() - R.measured);
    if (rest <= 0) return next();
    R.noticing = -1;
    setTimeout(function () { if (R) next(); }, rest);
  }

  function arm(p, targets) {
    if (!LOCAL || still()) return;
    if (p) claim(p, targets);
    if (!R.selfBuilt && (R.build || emptyPage())) { startPrinting(); return; }
    R.armedAt = Date.now();
    clearTimeout(R.doubt);
    if (R.early && p) {
      var ops = R.early;
      R.early = null;
      begin(ops);
      return;
    }
    if (!R.before) R.before = measure();
    R.sure = true;
    R.saw = false;
    if (!R.watching) {
      R.watching = new MutationObserver(noticed);
      R.watching.observe(document.documentElement, { subtree: true, childList: true, attributes: true, characterData: true });
    }
    clearTimeout(R.armEnd);
    R.armEnd = setTimeout(disarm, ARMED_FOR);
    soon();
  }
  function disarm() {
    if (!R) return;
    if (R.watching) { R.watching.disconnect(); R.watching = null; }
    clearTimeout(R.armEnd);
    dropEarly();
    R.before = null;
    R.sure = false;
  }
  function noticed(list) {
    if (list.every(function (m) { return m.target === R.host; })) return;
    if (list.some(function (m) { return m.target === document.body && m.removedNodes.length > 2; })) rewrites();
    soon();
  }
  function rewrites() {
    R.selfBuilt = true;
    clearTimeout(R.pacing);
    R.pacing = 0;
    R.line = [];
    if (R.slow) { endShow(R.slow); R.slow = null; }
  }

  function resume(p) {
    var kept = null;
    try {
      kept = JSON.parse(sessionStorage.getItem(KEPT));
      sessionStorage.removeItem(KEPT);
    } catch (e) { return; }
    if (!kept || kept.url !== location.href || Date.now() - kept.at > 8000) return;
    R.before = kept.list;
    R.before.page = kept.page;
    R.sure = true;
    claim(p);
    R.saw = true;
    R.armedAt = Date.now();
    requestAnimationFrame(play);
  }

  function edited(p, edit) {
    if (LOCAL) resume(p);
    claim(p, edit.targets);
    if (R.build) return pullSoon(p, edit);
    if (LOCAL && !still()) {
      if (R.early) {
        var ops = R.early;
        R.early = null;
        begin(ops);
      } else if (Date.now() - R.armedAt > 4000) arm(p);
    }
    var el = (edit.targets || []).map(pick).filter(function (x) { return x && x.getBoundingClientRect().width > 0; })[0];
    if (el && !p.busy) {
      p.on = el;
      var r = el.getBoundingClientRect();
      look(r.top + scrollY, r.height);
    }
    clearInterval(p.typing);
    clearTimeout(p.codeTimer);
    if (R.agents.size > CROWD) p.code.style.display = 'none';
    else p.code.style.display = 'block';
    p.file.textContent = edit.file;
    if (still()) p.text.textContent = edit.code;
    else {
      var n = 0, step = Math.max(1, Math.ceil(edit.code.length / 90));
      p.typing = setInterval(function () {
        n += step;
        p.text.textContent = edit.code.slice(0, n);
        if (n >= edit.code.length) clearInterval(p.typing);
      }, 16);
    }
    p.codeTimer = setTimeout(function () { p.code.style.display = 'none'; place(p); }, 7000);
    pullSoon(p, edit);
  }
  function pullSoon(p, edit) {
    if (LOCAL && !R.pulling) {
      R.pullFor = edit;
      R.pullBy = p;
      R.pulling = setTimeout(function () {
        if (!R) return;
        R.pulling = 0;
        pull(R.pullFor);
      }, 220);
    } else R.pullFor = /\.(css|scss|sass|less)$/i.test(edit.file) ? edit : R.pullFor;
  }

  function pull(edit) {
    if (!R) return;
    if (document.querySelector('script[src*="@vite/client"],script[src*="hot-update"],script[src*="webpack"],#__next,#__nuxt,#root,#app,[data-reactroot],[data-v-app],[ng-version]')) return;
    if (/\.(css|scss|sass|less)$/i.test(edit.file)) restyle();
    var turn = ++R.pulls;
    var room = R;
    room.asked++;
    fetch(location.href, { cache: 'no-store' }).then(function (reply) {
      return reply.ok ? reply.text() : '';
    }).finally(function () { room.asked--; }).then(function (html) {
      if (!html || !R || turn < R.pulled) return;
      if (R.source && WHOLE_FILE.test(R.source) && !WHOLE_FILE.test(html) && R.retries < 6) {
        R.retries++;
        setTimeout(function () { if (R) pull(edit); }, 160);
        return;
      }
      R.retries = 0;
      R.pulled = turn;
      var served = R.source;
      R.source = html;
      if (html === served) return;
      if (!served && !R.missing) return;
      var parse = function (text) { return new DOMParser().parseFromString(text, 'text/html'); };
      var was = parse(served || ''), now = parse(html);
      var slots = slotted(was, now);
      var building = !R.selfBuilt && !still() && (R.build || slots || emptyPage());
      if (building) startPrinting();
      R.missing = false;
      var stood = R.build && R.build.printing ? standing(R.build) : null;
      try {
        patch(document.body, was.body, now.body);
      } catch (e) {
        if (building) swapBody(now.body);
        else R.selfBuilt = true;
      }
      if (!R.selfBuilt) {
        try { headFrom(was, now); } catch (e) { }
      }
      if (R.build && R.build.watch) {
        R.build.watch.takeRecords();
        refresh();
        if (stood && R.build) moved(R.build, stood);
      }
    }).catch(function () { });
  }
  function swapBody(body) {
    Array.prototype.forEach.call(body.attributes, function (a) { document.body.setAttribute(a.name, a.value); });
    document.body.replaceChildren.apply(document.body, Array.prototype.map.call(body.childNodes, laid));
  }
  function headFrom(was, now) {
    if (now.title && now.title !== document.title) document.title = now.title;
    var bare = function (href) { return new URL(href, location.href).href.split('?')[0]; };
    var hrefs = function (doc) { return Array.prototype.map.call(doc.querySelectorAll('link[rel=stylesheet]'), function (link) { return bare(link.getAttribute('href')); }); };
    var before = hrefs(was), after = hrefs(now);
    now.querySelectorAll('link[rel=stylesheet]').forEach(function (link) {
      if (before.indexOf(bare(link.getAttribute('href'))) < 0) document.head.appendChild(document.importNode(link, true));
    });
    document.querySelectorAll('link[rel=stylesheet]').forEach(function (link) {
      var href = bare(link.href);
      if (before.indexOf(href) >= 0 && after.indexOf(href) < 0) link.remove();
    });
    var oldStyles = was.head.querySelectorAll('style'), styles = document.head.querySelectorAll('style');
    now.head.querySelectorAll('style').forEach(function (style, i) {
      if (oldStyles[i] && oldStyles[i].textContent === style.textContent) return;
      if (oldStyles[i] && styles[i] && styles[i].textContent === oldStyles[i].textContent) styles[i].textContent = style.textContent;
      else document.head.appendChild(document.importNode(style, true));
    });
  }
  function restyle() {
    var stamp = String(Date.now());
    document.querySelectorAll('link[rel=stylesheet]').forEach(function (old) {
      var url;
      try { url = new URL(old.href); } catch (e) { return; }
      if (url.origin !== location.origin) return;
      url.searchParams.set('spale', stamp);
      var fresh = old.cloneNode();
      fresh.href = url.href;
      fresh.addEventListener('load', function () { old.remove(); }, { once: true });
      old.after(fresh);
    });
  }
  function sameSpot(a, b) { return a.tagName === b.tagName && (a.id || '') === (b.id || ''); }
  function kids(node) {
    return Array.prototype.filter.call(node.childNodes, function (child) {
      return child.nodeType === 1 ? child.tagName !== 'SCRIPT' : child.nodeType === 8 || (child.nodeType === 3 && child.nodeValue.trim());
    });
  }
  function laid(node) {
    var fresh = document.importNode(node, true);
    var b = R.build;
    if (!b || fresh.nodeType !== 1) return fresh;
    var by = claimant(fresh) || b.madeBy.get(pieceKey(fresh)) || R.pullBy;
    if (by) {
      b.owners.set(fresh, by);
      b.madeBy.set(pieceKey(fresh), by);
    }
    R.claims.forEach(function (c) {
      if (c.p === by || !c.targets.length || !R.agents.has(c.p.id)) return;
      var inner = pickIn(fresh, c.targets[0]);
      if (!inner || namesIn(inner, c.targets) < Math.max(2, c.targets.length * 0.6)) return;
      b.owners.set(inner, c.p);
      b.madeBy.set(pieceKey(inner), c.p);
    });
    return fresh;
  }
  function pickIn(node, sel) { try { return node.querySelector(sel); } catch (e) { return null; } }
  function namesIn(node, targets) {
    return targets.filter(function (sel) { try { return node.matches(sel) || !!node.querySelector(sel); } catch (e) { return false; } }).length;
  }
  function claimant(node) {
    var best = null, most = 0;
    R.claims.forEach(function (c) {
      if (!R.agents.has(c.p.id)) return;
      var score = 0;
      c.targets.forEach(function (sel, i) {
        try { score += node.matches(sel) ? (i ? 3 : 50) : node.querySelector(sel) ? 1 : 0; } catch (e) { }
      });
      if (score > most) { most = score; best = c.p; }
    });
    return best;
  }
  function patch(live, was, now) {
    if (/^(section|article|aside|main|header|footer|nav)$/.test(was.localName) && !was.firstElementChild && !was.textContent.trim() && now.firstElementChild) R.emptied.add(was.localName);
    Array.prototype.forEach.call(now.attributes, function (a) { if (was.getAttribute(a.name) !== a.value) live.setAttribute(a.name, a.value); });
    Array.prototype.forEach.call(was.attributes, function (a) { if (!now.hasAttribute(a.name)) live.removeAttribute(a.name); });
    var L = kids(live), W = kids(was), N = kids(now);
    var head = 0, tail = 0;
    while (head < W.length && head < N.length && W[head].isEqualNode(N[head])) head++;
    while (tail < W.length - head && tail < N.length - head && W[W.length - 1 - tail].isEqualNode(N[N.length - 1 - tail])) tail++;
    if (head + tail === W.length && head + tail === N.length) return;
    if (L.length !== W.length) throw new Error('built by a script');
    var olds = W.length - head - tail, news = N.length - head - tail, both = Math.min(olds, news), i;
    for (i = 0; i < both; i++) {
      var w = W[head + i], n = N[head + i];
      if (w.nodeType === 1 && n.nodeType === 1 && sameSpot(w, n)) patch(L[head + i], w, n);
      else L[head + i].replaceWith(laid(n));
    }
    for (i = both; i < olds; i++) L[head + i].remove();
    var after = tail ? L[L.length - tail] : null;
    for (i = both; i < news; i++) live.insertBefore(laid(N[head + i]), after);
  }


  function emptyPage() {
    var body = document.body;
    if (R.missing) return true;
    if (!body || body.querySelector('img,svg,video,canvas,iframe,input,button')) return false;
    return (body.innerText || '').replace(/\s/g, '').length < 24;
  }
  function atWork() {
    var any = false;
    R.agents.forEach(function (p) { if (!p.idle) any = true; });
    return any;
  }
  function buildCheck() {
    if (!LOCAL || still() || R.selfBuilt || (R.build && R.build.printing)) return;
    var now = Date.now();
    if (now - R.checkedBuild < 1000) return;
    R.checkedBuild = now;
    var empty = emptyPage();
    if (empty && !R.build) openBuild();
    else if (!empty && R.build) closeBuild();
  }
  function openBuild() {
    var b = { printing: false, built: new Set(), last: null, start: 0, y: 0, to: 0, pace: 0, height: 0, at: 0, frame: 0, beat: 0, watch: null, cameraY: scrollY, todo: [], passed: new Set(), patience: 0, active: new Set(), shells: new WeakSet(), after: new Map(), holds: [], held: new WeakMap(), gap: null, shown: new WeakSet(), owners: new WeakMap(), ids: new Map(), up: [], own: false, madeBy: new Map(), spot: null };
    R.build = b;
    R.agents.forEach(waitAtEdge);
    return b;
  }
  function startPrinting(from) {
    var b = R.build || openBuild();
    if (b.printing) return;
    b.printing = true;
    settle();
    disarm();
    if (!R.host.isConnected) document.documentElement.appendChild(R.host);
    var gap = firstGap();
    b.y = b.to = b.start = from !== undefined ? from : gap ? gapY(gap) : 0;
    b.cameraY = scrollY;
    b.height = innerHeight;
    b.watch = new MutationObserver(laidOut);
    b.watch.observe(document.body, { subtree: true, childList: true });
    b.anchor = document.documentElement.style.overflowAnchor;
    document.documentElement.style.overflowAnchor = 'none';
  }
  function keepBuilding() {
    if (!LOCAL || still()) return;
    var kept = null;
    try {
      kept = JSON.parse(sessionStorage.getItem(BUILDING));
      sessionStorage.removeItem(BUILDING);
    } catch (e) { return; }
    if (!kept || kept.url !== location.href || Date.now() - kept.at > 15000) return;
    startPrinting(kept.y);
    refresh();
  }
  function closeBuild() {
    var b = R.build;
    if (!b) return;
    R.build = null;
    clearTimeout(b.beat);
    clearTimeout(b.patience);
    cancelAnimationFrame(b.frame);
    if (b.watch) b.watch.disconnect();
    if (b.anchor !== undefined) document.documentElement.style.overflowAnchor = b.anchor;
    b.holds.forEach(release);
    b.after.forEach(function (hold) { hold.cancel(); });
    R.agents.forEach(function (p) {
      p.atEdge = false;
      p.seen = true;
      p.placing = false;
      p.job = null;
      p.own = [];
      p.stroke = null;
      clearTimeout(p.frameTimer);
      clearTimeout(p.doneTimer);
      p.box.style.opacity = '0';
      p.who.style.transitionDuration = TRAVEL + 'ms';
      p.who.style.transitionTimingFunction = EASE;
      if (p.drift) { p.drift.cancel(); p.drift = null; }
    });
    Array.from(R.agents.values()).forEach(function (p) { if (p.going) leave(p); });
    if (b.printing) runScripts();
    if (!R.agents.size) {
      R.asking = null;
      clearOver();
      var room = R;
      setTimeout(function () { if (!room.agents.size) room.host.remove(); }, 340);
    }
  }
  function runScripts() {
    if (!R.source) return;
    var key = function (script) { return script.getAttribute('src') || script.textContent; };
    var live = Array.prototype.slice.call(document.body.querySelectorAll('script'));
    new DOMParser().parseFromString(R.source, 'text/html').body.querySelectorAll('script').forEach(function (script) {
      var same = live.filter(function (one) { return key(one) === key(script); })[0];
      if (same && R.ranScripts.has(same)) return;
      var fresh = document.createElement('script');
      Array.prototype.forEach.call(script.attributes, function (a) { fresh.setAttribute(a.name, a.value); });
      fresh.textContent = script.textContent;
      fresh.async = false;
      R.ranScripts.add(fresh);
      if (same) same.replaceWith(fresh);
      else document.body.appendChild(fresh);
    });
  }
  function isMarker(text) { return MARKER.test(text) || R.slots.has(shapeOf(text)); }
  function shapeOf(text) { return text.trim().toLowerCase().replace(/\d+/g, '#'); }
  function commentsIn(root) {
    var out = [], walk = root.ownerDocument.createTreeWalker(root, NodeFilter.SHOW_COMMENT);
    for (var c = walk.nextNode(); c; c = walk.nextNode()) out.push(c.nodeValue);
    return out;
  }
  function slotted(was, now) {
    var left = commentsIn(now.body);
    var gone = commentsIn(was.body).filter(function (text) { return left.indexOf(text) < 0; });
    gone.forEach(function (text) { R.slots.add(shapeOf(text)); });
    return gone.some(function (text) { return MARKER.test(text); }) && left.some(isMarker);
  }
  function firstGap(passedToo) {
    if (!atWork() && R.build) return null;
    var walk = document.createTreeWalker(document.body, NodeFilter.SHOW_COMMENT | NodeFilter.SHOW_ELEMENT);
    for (var n = walk.nextNode(); n; n = walk.nextNode()) {
      if (!passedToo && R.build && R.build.passed.has(spotKey(n))) continue;
      if (n.nodeType === 8 ? isMarker(n.nodeValue) : R.emptied.has(n.localName) && !n.firstElementChild && !n.textContent.trim()) return n;
    }
    return null;
  }
  function spotKey(node) { return node.nodeType === 8 ? node.nodeValue : node.localName + '.' + node.className + '#' + node.id; }
  function gapY(node) {
    for (var at = node; at && at !== document.documentElement; at = at.parentNode) {
      for (var before = at.previousSibling; before; before = before.previousSibling) {
        if (before.nodeType !== 1) continue;
        var r = before.getBoundingClientRect();
        if (r.height) return r.bottom + scrollY;
      }
    }
    return 0;
  }
  function ownWords(el) {
    for (var n = el.firstChild; n; n = n.nextSibling) if (n.nodeType === 3 && n.nodeValue.trim()) return true;
    return false;
  }
  function piecesOf(root, out) {
    var page = document.documentElement.clientWidth;
    var spans = function (r) { return r.left <= 1 && r.right >= page - 1; };
    for (var el = root.firstElementChild; el && out.length < MOST_PIECES; el = el.nextElementSibling) {
      var name = el.localName;
      if (NOT_SHOWN.test(name)) continue;
      var r = el.getBoundingClientRect();
      if (!r.width && !r.height) {
        if (getComputedStyle(el).display === 'contents') piecesOf(el, out);
        continue;
      }
      if (WHOLE_PIECE.test(name) || ownWords(el) || (!spans(r) && r.height <= innerHeight * WHOLE_BLOCK)) out.push(el);
      else if (!el.firstElementChild) {
        var cs = getComputedStyle(el);
        if (!spans(r) && ((cs.position !== 'absolute' && cs.position !== 'fixed') || /url\(/.test(cs.backgroundImage))) out.push(el);
      } else {
        var boxed = !spans(r) && paints(el);
        if (boxed && r.height < innerHeight * WHOLE_BOX) {
          out.push(el);
          continue;
        }
        if (boxed) {
          out.push(el);
          R.build.shells.add(el);
        }
        piecesOf(el, out);
      }
    }
  }
  function clearColour(colour) { return colour === 'transparent' || /,\s*0\)$/.test(colour); }
  function paints(el) {
    var cs = getComputedStyle(el);
    if (cs.backgroundImage !== 'none' || cs.boxShadow !== 'none' || !clearColour(cs.backgroundColor)) return true;
    return ['Top', 'Right', 'Bottom', 'Left'].some(function (side) {
      return parseFloat(cs['border' + side + 'Width']) > 0 && cs['border' + side + 'Style'] !== 'none' && !clearColour(cs['border' + side + 'Color']);
    });
  }
  function holdPiece(b, el, r) {
    var one = { el: el, hold: null };
    one.shell = b.shells.has(el);
    var frame = one.shell ? NO_PAINT : { visibility: 'hidden' };
    one.hold = el.animate([frame, frame], { duration: 1000, fill: 'both' });
    one.hold.pause();
    one.inner = [];
    if (!one.shell && el.firstElementChild) {
      el.querySelectorAll('*').forEach(function (inside) {
        if (getComputedStyle(inside).visibility !== 'visible') return;
        var off = inside.animate([{ visibility: 'hidden' }, { visibility: 'hidden' }], { duration: 1000, fill: 'both' });
        off.pause();
        one.inner.push(off);
      });
    }
    b.held.set(el, one);
    b.holds.push(one);
    var picture = el.localName === 'img' ? el : el.querySelector('img');
    if (picture) {
      picture.loading = 'eager';
      if (picture.decode) picture.decode().catch(function () { });
    }
    return one;
  }
  function laidOut(list) {
    var b = R && R.build;
    if (!b) return;
    if (list.some(function (m) { return m.target === document.body && m.removedNodes.length > 2; })) {
      rewrites();
      closeBuild();
      return;
    }
    if (list.some(function (m) { return m.addedNodes.length; })) refresh();
  }
  function refresh() {
    var b = R && R.build;
    if (!b) return;
    if (b.to > 0 && emptyPage()) {
      b.holds.forEach(release);
      b.holds = [];
      b.after.forEach(function (hold) { hold.cancel(); });
      b.after = new Map();
      b.held = new WeakMap();
      b.shown = new WeakSet();
      b.built = new Set();
      b.active.clear();
      b.y = b.to = b.start = 0;
      b.cameraY = 0;
      R.host.style.height = '0';
      scrollTo({ top: 0, behavior: 'instant' });
    }
    R.fit();
    b.height = R.host.offsetHeight;
    if (b.last && b.last.isConnected) {
      var reached = b.last.getBoundingClientRect().bottom + scrollY;
      if (reached < b.to) {
        b.to = reached;
        b.y = Math.min(b.y, reached);
      }
    }
    b.gap = firstGap();
    b.spot = b.passed.size ? firstGap(true) : b.gap;
    hideAfter(b);
    var all = [], waiting = [], stopped = false, theirs = new Map();
    piecesOf(document.body, all);
    all.forEach(function (el) {
      if (b.shown.has(el)) return;
      var r = el.getBoundingClientRect(), top = r.top + scrollY;
      if (!b.held.has(el)) {
        if (r.bottom + scrollY <= b.start + 1 || b.built.has(pieceKey(el))) { b.shown.add(el); return; }
        holdPiece(b, el, r);
      }
      var by = maker(b, el);
      if (by && !(b.gap && el.contains(b.gap)) && !heldBack(b, el)) {
        if (!theirs.has(by)) theirs.set(by, []);
        theirs.get(by).push({ el: el, top: top, h: r.height });
        return;
      }
      if (b.gap && !stopped) stopped = !(b.gap.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_PRECEDING) || (el.contains(b.gap) && !b.held.get(el).shell);
      if (stopped) return;
      if (b.gap && el.contains(b.gap)) {
        b.held.get(el).late = true;
        return;
      }
      waiting.push({ el: el, top: top, h: r.height });
    });
    var pieces = new Set(all);
    b.holds.forEach(function (one) { if (one.hold && !pieces.has(one.el)) release(one); });
    b.todo = waiting;
    R.agents.forEach(function (p) {
      var had = p.own.length;
      p.own = theirs.get(p) || [];
      if (p.own.length > had) p.due = 0;
      if (p.own.length) ownNext(b, p);
    });
    if (!b.beat) beat();
  }
  function heldBack(b, el) {
    if (!b.after.size) return false;
    for (var up = el; up && up !== document.body; up = up.parentElement) if (b.after.has(up)) return true;
    return false;
  }
  function ownNext(b, p) {
    if (p.placing || !b.printing) return;
    var own = p.own;
    var ready = function (s) { return s.el.isConnected && !b.shown.has(s.el); };
    while (own.length && !ready(own[0])) own.shift();
    if (!own.length) { p.due = 0; return; }
    var left = own.length, now = performance.now(), hurry = p.going;
    var tall = (own[left - 1].top + own[left - 1].h - own[0].top) / Math.max(innerHeight, 1) * WINDOW_TIME;
    var by = now + (hurry ? Math.max(END_TIME, Math.min(CATCH_UP_ALONE, left * END_PER_PIECE)) : Math.max(OWN_SHORTEST, Math.min(Math.max(CATCH_UP, tall), left * PER_PIECE)));
    p.due = p.due ? Math.min(p.due, by) : by;
    var all = Math.max(STROKE_SHORTEST, p.due - now);
    var each = all / left, many = Math.max(1, Math.ceil(STROKE_SHORTEST / each));
    var job = [own.shift()], top = job[0].top, low = top + job[0].h;
    while (!b.shells.has(job[0].el) && job.length < many && own.length && !b.shells.has(own[0].el)) {
      var s = own[0];
      if (now < p.due && Math.max(low, s.top + s.h) - Math.min(top, s.top) > innerHeight * 0.9) break;
      own.shift();
      if (!ready(s)) continue;
      job.push(s);
      top = Math.min(top, s.top);
      low = Math.max(low, s.top + s.h);
    }
    job.own = true;
    job.time = Math.max(STROKE_SHORTEST, Math.min(STROKE_LONGEST, each * job.length));
    b.own = true;
    work(b, p, job);
  }
  function goWhenDone(p) {
    if (!R || R.agents.get(p.id) !== p || !p.going || p.placing || p.own.length) return;
    var soon = Math.max(SAVE_LANDS - (Date.now() - p.savedAt), R.pulling || R.asked ? 250 : 0);
    clearTimeout(p.doneTimer);
    if (soon > 0) { p.doneTimer = setTimeout(function () { goWhenDone(p); }, soon); return; }
    run({ id: p.id, gone: true, quiet: true, now: true });
  }
  function standing(b) {
    var top = scrollY - 200, low = scrollY + innerHeight + 200;
    return b.up.filter(function (s) { return s.el.isConnected && s.top + s.h > top && s.top < low; }).map(function (s) { return { s: s, at: s.el.getBoundingClientRect().top }; });
  }
  function moved(b, stood) {
    if (!still()) {
      stood.forEach(function (one) {
        if (!one.s.el.isConnected) return;
        var by = one.s.el.getBoundingClientRect().top - one.at;
        if (Math.abs(by) > 2) one.s.el.animate([{ transform: 'translateY(' + -by + 'px)' }, { transform: 'none' }], { duration: SHIFT, easing: EASE, composite: 'add' });
      });
    }
    b.up = b.up.filter(function (s) { return s.el.isConnected; });
    b.up.forEach(function (s) { s.top = s.el.getBoundingClientRect().top + scrollY; });
    R.agents.forEach(function (p) {
      var st = p.stroke;
      if (!st) return;
      var m = spanOf(st.job);
      if (Math.abs(m.x - st.x) < 2 && Math.abs(m.y - st.y) < 2) return;
      var rest = Math.max(0, st.draw - (performance.now() - st.at)), done = 1 - rest / st.draw;
      st.x = m.x;
      st.y = m.y;
      st.job.top = m.y;
      p.who.style.transitionDuration = '0ms';
      p.x = m.x + m.w * done;
      p.y = m.y + m.h * done;
      p.who.style.transform = 'translate(' + p.x + 'px,' + p.y + 'px)';
      p.box.style.left = m.x - 3 + 'px';
      p.box.style.top = m.y - 3 + 'px';
      void p.who.offsetWidth;
      aimAt(p, m.x + m.w, m.y + m.h, rest, 'linear');
    });
  }
  function spanOf(job) {
    var left = Infinity, top = Infinity, right = -Infinity, low = -Infinity;
    job.forEach(function (s) {
      var r = s.el.getBoundingClientRect();
      left = Math.min(left, r.left);
      top = Math.min(top, r.top);
      right = Math.max(right, r.right);
      low = Math.max(low, r.bottom);
    });
    return { x: left + scrollX, y: top + scrollY, w: right - left, h: low - top };
  }
  function hideAfter(b) {
    var keep = new Map();
    for (var at = b.gap; at && at !== document.body; at = at.parentNode) {
      for (var next = at.nextElementSibling; next; next = next.nextElementSibling) {
        if (next === R.host || NOT_SHOWN.test(next.localName) || maker(b, next)) continue;
        var hold = b.after.get(next);
        if (!hold) {
          hold = next.animate([{ visibility: 'hidden' }, { visibility: 'hidden' }], { duration: 1000, fill: 'both' });
          hold.pause();
        }
        keep.set(next, hold);
      }
    }
    b.after.forEach(function (hold, el) { if (!keep.has(el)) hold.cancel(); });
    b.after = keep;
  }
  function pieceKey(el) {
    return el.tagName + '|' + (typeof el.className === 'string' ? el.className : '') + '|' + (el.textContent || '').slice(0, 60);
  }
  function maker(b, el) {
    for (var up = el; up && up !== document.body; up = up.parentElement) {
      var p = b.owners.get(up) || (up.id && b.ids.get(up.id));
      if (p && R.agents.has(p.id)) return p;
    }
    return null;
  }
  function tickTime(b) {
    var drain = atWork() ? CATCH_UP : CATCH_UP_ALONE;
    return Math.max(TICK_SHORTEST, Math.min(TICK_LONGEST, drain / Math.max(1, b.todo.length)));
  }
  function jobTime(b) {
    return Math.max(JOB_QUICKEST, Math.min(JOB_CALMEST, Math.max(1, R.agents.size) * tickTime(b) * 0.95));
  }
  function takeJob(b) {
    while (b.todo.length && (!b.todo[0].el.isConnected || b.shown.has(b.todo[0].el))) b.todo.shift();
    return b.todo.splice(0, 1);
  }
  function freeArrow(job) {
    var owner = maker(R.build, job[0].el), best = null;
    if (owner && !owner.placing) return owner;
    R.agents.forEach(function (p) { if (!p.placing && !p.own.length && (!best || p.freeAt < best.freeAt)) best = p; });
    return best;
  }
  function work(b, p, job) {
    var here = function () { return R && R.build === b && R.agents.has(p.id); };
    job.forEach(function (s) {
      b.shown.add(s.el);
      b.built.add(pieceKey(s.el));
      b.up.push({ el: s.el, top: s.top, h: s.h || 0 });
    });
    if (!only0(b, job)) b.last = job[job.length - 1].el;
    var span = spanOf(job), x = span.x, y = span.y, w = span.w, h = span.h;
    var time = job.own ? job.time : Math.max(jobTime(b), Math.min(BIG_LONGEST, h * BIG_PER_PIXEL));
    var walk = Math.max(job.own ? 90 : WALK_SHORTEST, Math.min(WALK_LONGEST, Math.hypot(x - p.x, y - p.y) * WALK_PER_PIXEL));
    if (job.own) walk = Math.min(walk, Math.max(90, time * 0.4));
    var draw = job.own ? Math.max(200, time - walk) : time * (1 - WALK);
    if (!job.own && y + h < b.y - innerHeight) b.y = b.to = y;
    job.top = y;
    job.h = h;
    clearTimeout(p.frameTimer);
    b.active.add(job);
    p.job = job;
    p.placing = true;
    p.atEdge = false;
    p.on = null;
    p.seen = true;
    p.box.style.opacity = '0';
    aimAt(p, x, y, walk, GLIDE);
    goDown(b, y, walk);
    p.frameTimer = setTimeout(function () {
      if (!here()) return;
      span = spanOf(job);
      x = span.x; y = span.y; w = span.w; h = span.h;
      job.top = y;
      p.stroke = { job: job, x: x, y: y, at: performance.now(), draw: draw };
      job.forEach(function (s) {
        var one = b.held.get(s.el);
        if (!one || !one.hold) return;
        release(one);
        if (one.late) {
          s.el.animate([Object.assign({ offset: 0 }, NO_PAINT)], { duration: draw, easing: 'linear' });
          return;
        }
        s.el.animate([{ clipPath: 'inset(0 100% 100% 0)' }, { clipPath: 'inset(-20px -20px -20px -20px)' }], { duration: draw, easing: 'linear' });
      });
      if (R.agents.size <= EDGE_WORDS || h > 120) {
        p.box.style.transitionDuration = '0ms';
        frameAt(p, x, y, w, h);
        p.box.animate([{ width: '6px', height: '6px' }, { width: w + 6 + 'px', height: h + 6 + 'px' }], { duration: draw, easing: 'linear' });
      }
      aimAt(p, x + w, y + h, draw, 'linear');
      if (!b.shells.has(job[0].el)) goDown(b, y + Math.min(h, innerHeight * 0.8), draw);
      p.frameTimer = setTimeout(function () {
        b.active.delete(job);
        p.job = null;
        p.stroke = null;
        if (!here()) return;
        p.placing = false;
        p.freeAt = performance.now();
        ownNext(b, p);
        if (p.placing) return;
        p.box.style.opacity = '0';
        p.frameTimer = setTimeout(function () { if (here() && !p.placing) waitAtEdge(p); }, 700);
        goWhenDone(p);
        if (R && R.build === b && !b.beat) settled(b);
      }, draw);
    }, walk);
  }
  function comeUp(b, s) {
    var one = b.held.get(s.el);
    b.shown.add(s.el);
    b.built.add(pieceKey(s.el));
    if (!one || !one.hold) return;
    release(one);
    if (!s.el.isConnected) return;
    b.up.push({ el: s.el, top: s.top, h: s.h || 0 });
    s.el.animate([{ opacity: 0, offset: 0 }], { duration: RISE, easing: EASE });
    s.el.animate([{ transform: 'translateY(16px)', offset: 0 }], { duration: RISE, easing: EASE, composite: 'add' });
    goDown(b, s.top + s.el.getBoundingClientRect().height, 300);
  }
  function release(one) {
    if (one.hold) one.hold.cancel();
    one.hold = null;
    one.inner.forEach(function (off) { off.cancel(); });
    one.inner = [];
  }
  function only0(b, job) {
    var one = job.length === 1 && b.held.get(job[0].el);
    return !!one && one.late;
  }
  function aimAt(p, x, y, ms, ease) {
    p.who.style.transitionDuration = ms + 'ms';
    p.who.style.transitionTimingFunction = ease;
    p.x = Math.max(8, Math.min(scrollX + innerWidth - 12, x));
    p.y = y;
    p.who.style.transform = 'translate(' + p.x + 'px,' + p.y + 'px)';
    var left = p.x - scrollX + 170 > innerWidth;
    if (left === p.tagLeft) return;
    p.tagLeft = left;
    p.tag.style.left = left ? 'auto' : '18px';
    p.tag.style.right = left ? '6px' : 'auto';
    p.tag.style.alignItems = left ? 'flex-end' : 'flex-start';
  }
  function waitAtEdge(p) {
    p.placing = false;
    p.atEdge = true;
    p.on = null;
    p.seen = true;
    p.box.style.opacity = '0';
    p.who.style.transitionDuration = '520ms';
    p.who.style.transitionTimingFunction = EASE;
    p.who.style.visibility = 'visible';
    if (!p.drift && !still()) p.drift = p.who.animate({ translate: ['0 0', (p.spot % 2 ? 8 : -8) + 'px -7px'] }, { duration: 1500 + p.spot % 5 * 260, iterations: Infinity, direction: 'alternate', easing: 'ease-in-out' });
    moveOn(R.build);
  }
  function beat() {
    var b = R && R.build;
    if (!b) return;
    b.beat = 0;
    if (!b.printing) return;
    var job = takeJob(b);
    if (!job.length) {
      waitForPart(b);
      return settled(b);
    }
    clearTimeout(b.patience);
    b.patience = 0;
    var arrows = R.agents.size, p = arrows ? freeArrow(job) : null;
    if (p) work(b, p, job);
    else if (arrows) b.todo = job.concat(b.todo);
    else job.forEach(function (s) { comeUp(b, s); });
    moveOn(b);
    var wait = Math.max(tickTime(b), jobTime(b) * 1.05 / Math.max(1, arrows));
    b.beat = setTimeout(beat, b.gap ? Math.max(wait, NEAR_GAP) : wait);
  }
  function waitForPart(b) {
    if (b.patience || !b.gap) return;
    b.patience = setTimeout(function () {
      if (!R || R.build !== b || !b.gap) return;
      b.patience = 0;
      if (b.to < innerHeight) return;
      for (var up = b.gap.parentNode; up && up !== document.body; up = up.parentNode) {
        if (b.shells.has(up)) return;
      }
      var after = b.gap.nextSibling;
      while (after && after.nodeType !== 1) after = after.nextSibling;
      if (!after) return;
      b.passed.add(spotKey(b.gap));
      refresh();
    }, PATIENCE);
  }
  function settled(b) {
    if (b.todo.length || b.beat || b.active.size) return;
    var owed = false;
    R.agents.forEach(function (p) { if (p.own.length || p.placing) owed = true; });
    if (owed) return;
    Array.from(R.agents.values()).forEach(goWhenDone);
    if (!R || R.build !== b || atWork()) return;
    if (b.gap) {
      b.gap = null;
      refresh();
      return;
    }
    closeBuild();
  }
  function goDown(b, to, ms) {
    if (to <= b.to) return;
    var rate = (to - b.y) / (Math.max(ms, 16) / 1000);
    b.pace = b.y < b.to ? Math.max(b.pace, rate) : rate;
    b.to = to;
    moveOn(b);
  }
  function moveOn(b) {
    if (!b || b.frame) return;
    b.at = performance.now();
    b.frame = requestAnimationFrame(flow);
  }
  function flow(at) {
    var b = R && R.build;
    if (!b) return;
    b.frame = 0;
    var since = Math.min(0.05, Math.max(0, (at - b.at) / 1000));
    b.at = at;
    b.y = Math.min(b.to, b.y + Math.max(b.pace, 40) * since);
    var panning = b.printing && follow(b, since);
    edgeCursors(b);
    if (b.y < b.to || panning || b.active.size) b.frame = requestAnimationFrame(flow);
  }
  function follow(b, since) {
    if (Date.now() < R.heldUntil || R.asking) { b.cameraY = scrollY; return false; }
    var end = document.documentElement.scrollHeight - innerHeight;
    if (b.own) return among(b, since, end);
    var open = Infinity;
    b.active.forEach(function (s) { open = Math.min(open, s.top); });
    var back = open < scrollY + 40;
    var goal = back ? Math.max(0, open - 140) : Math.min(b.y - innerHeight * EDGE_AT, open - 140, end);
    if (Math.abs(scrollY - b.cameraY) > 3) b.cameraY = scrollY;
    if (back ? Math.abs(goal - b.cameraY) < 0.5 : goal <= b.cameraY + 0.5) return false;
    var move = (goal - b.cameraY) * (1 - Math.exp(-since / CAMERA_EASE));
    b.cameraY += Math.max(-CAMERA_FASTEST * since, Math.min(move, CAMERA_FASTEST * since));
    scrollTo({ top: b.cameraY, behavior: 'instant' });
    return true;
  }
  function among(b, since, end) {
    var at = b.spot && b.spot.isConnected ? gapY(b.spot) : Infinity;
    b.active.forEach(function (job) { at = Math.min(at, job.top); });
    R.agents.forEach(function (p) { if (p.own.length) at = Math.min(at, p.own[0].top); });
    if (b.todo.length) at = Math.min(at, b.todo[0].top);
    if (Math.abs(scrollY - b.cameraY) > 3) b.cameraY = scrollY;
    if (at === Infinity) return false;
    var goal = Math.max(0, Math.min(at - innerHeight * 0.3, end));
    var near = at > scrollY + 40 && at < scrollY + innerHeight * 0.55;
    if (Math.abs(goal - b.cameraY) < 0.5 || (near && !b.panning)) { b.panning = false; return false; }
    if (goal < b.cameraY && at > scrollY + 40) { b.panning = false; return false; }
    b.panning = true;
    var move = (goal - b.cameraY) * (1 - Math.exp(-since / CAMERA_EASE));
    b.cameraY += Math.max(-CAMERA_FASTEST * since, Math.min(move, CAMERA_FASTEST * since));
    scrollTo({ top: b.cameraY, behavior: 'instant' });
    return true;
  }
  function edgeCursors(b) {
    var edge = b.todo.length ? Math.min(b.todo[0].top, b.y) : b.y;
    var crowd = R.agents.size > EDGE_WORDS;
    var wide = document.documentElement.clientWidth - 140;
    var across = Math.max(1, Math.min(R.agents.size, Math.floor(wide / 112)));
    var lowest = Math.max(b.height, innerHeight) - 90;
    var room = Math.max(96, wide / across - 14) + 'px';
    var rows = Math.ceil(R.agents.size / across);
    edge = Math.max(scrollY + 24, Math.min(edge, scrollY + innerHeight - 76 - rows * 48));
    var spot = 0;
    R.agents.forEach(function (p) {
      p.act.style.maxWidth = room;
      if (crowd) p.act.style.display = 'none';
      var at = spot++;
      if (!p.atEdge) return;
      var row = Math.floor(at / across);
      p.x = scrollX + 70 + wide * ((at % across) + (row % 2 ? 0.9 : 0.5)) / across;
      p.y = Math.min(edge + 34 + row * 48, lowest);
      p.who.style.transform = 'translate(' + p.x + 'px,' + p.y + 'px)';
    });
  }


  function pageLook() {
    var body = getComputedStyle(document.body), html = getComputedStyle(document.documentElement);
    return PAGE.map(function (name) { return body[name]; }).concat(PAGE.map(function (name) { return html[name]; }));
  }
  function measure() {
    var out = [];
    out.page = pageLook();
    var all = document.querySelectorAll(WATCH);
    for (var i = 0; i < all.length && out.length < 1500; i++) {
      var el = all[i];
      if (el === document.body || el === document.documentElement || el === R.host || el.ownerSVGElement || R.held.has(el)) continue;
      var r = el.getBoundingClientRect();
      if (r.width < 8 || r.height < 8) continue;
      var cs = getComputedStyle(el);
      if (cs.visibility === 'hidden' || cs.opacity === '0') continue;
      var cls = typeof el.className === 'string' ? el.className.trim().split(/\s+/)[0] : '';
      var kind = el.tagName + '|' + (el.id || cls);
      var text = el.childElementCount < 3 ? (el.textContent || '').trim().replace(/\s+/g, ' ').slice(0, 60) : '';
      out.push({
        el: el, kind: kind, key: kind + '|' + text.slice(0, 32) + '|' + (el.currentSrc || el.getAttribute('src') || '').slice(-20), text: text,
        x: r.left + scrollX, y: r.top + scrollY, w: r.width, h: r.height, inline: cs.display === 'inline',
        media: /^(img|svg|video|canvas|picture)$/.test(el.localName), src: el.currentSrc || '', fit: cs.objectFit, time: el.localName === 'video' ? el.currentTime : -1,
        font: cs.fontWeight + ' ' + cs.fontSize + '/' + cs.lineHeight + ' ' + cs.fontFamily, look: LOOK.map(function (name) { return cs[name]; }),
        box: text ? 'padding:' + cs.padding + ';text-align:' + cs.textAlign + ';display:' + (cs.display === 'inline' ? 'block' : cs.display) + ';align-items:' + cs.alignItems + ';justify-items:' + cs.justifyItems + ';justify-content:' + cs.justifyContent + ';border:' + cs.border : '',
      });
    }
    return out;
  }
  function plain(s) {
    return { kind: s.kind, key: s.key, text: s.text, x: s.x, y: s.y, w: s.w, h: s.h, inline: s.inline, font: s.font, look: s.look, box: s.box, media: s.media, src: s.src, fit: s.fit, time: s.time };
  }
  function grouped(list, by) {
    var map = new Map();
    list.forEach(function (s) { var k = by(s); if (!map.has(k)) map.set(k, []); map.get(k).push(s); });
    return map;
  }
  function inside(a, b) { return a !== b && a.x >= b.x - 1 && a.y >= b.y - 1 && a.x + a.w <= b.x + b.w + 1 && a.y + a.h <= b.y + b.h + 1; }
  function outermost(list) {
    var kept = [];
    var seen = new Set();
    list.forEach(function (s) { seen.add(s.el); });
    list.forEach(function (s) {
      for (var up = s.el.parentElement; up; up = up.parentElement) if (seen.has(up)) return;
      kept.push(s);
    });
    return kept;
  }

  function diff(prev, now) {
    var byKey = grouped(prev, function (s) { return s.key; });
    var pairs = [], fresh = [];
    now.forEach(function (n) {
      var same = byKey.get(n.key);
      if (same && same.length) pairs.push([same.shift(), n]);
      else fresh.push(n);
    });
    var lost = [];
    byKey.forEach(function (left) { lost = lost.concat(left); });
    var byKind = grouped(lost, function (s) { return s.kind; });
    var steps = [], added = [];
    fresh.forEach(function (n) {
      var same = byKind.get(n.kind);
      if (same && same.length) steps.push({ kind: 'edit', o: same.shift(), n: n });
      else added.push(n);
    });
    var removed = [];
    byKind.forEach(function (left) { removed = removed.concat(left); });
    var moved = [], sized = [], restyled = new Map();
    var shifts = new Map();
    pairs.forEach(function (pair) {
      var o = pair[0], n = pair[1];
      var dx = o.x - n.x, dy = o.y - n.y;
      if (o.look[IMAGE] !== n.look[IMAGE]) steps.push({ kind: 'paint', o: o, n: n });
      else if (o.look.join() !== n.look.join()) restyled.set(n.el, o);
      if (Math.abs(n.w - o.w) > 4 || Math.abs(n.h - o.h) > 4) sized.push({ o: o, n: n });
      else if (Math.abs(dx) > 4 || Math.abs(dy) > 4) {
        moved.push({ o: o, n: n, dx: dx, dy: dy });
        var band = Math.round(dy / 4);
        shifts.set(band, (shifts.get(band) || 0) + 1);
      }
    });
    var common = null, most = 1;
    shifts.forEach(function (count, band) { if (count > most) { most = count; common = band; } });
    var flowing = moved.filter(function (m) { return Math.round(m.dy / 4) === common && Math.abs(m.dx) <= 4; });
    var flowSet = new Set(flowing);
    var carried = outermost(moved.filter(function (m) { return !flowSet.has(m); }).map(function (m) { m.el = m.n.el; return m; }));
    var edits = steps.map(function (s) { return s.n.el; });
    var smallest = sized.filter(function (s) {
      return s.n.w * s.n.h < innerWidth * innerHeight * 3
        && !sized.some(function (other) { return other !== s && s.n.el.contains(other.n.el); })
        && !edits.some(function (el) { return s.n.el.contains(el); })
        && !added.some(function (n) { return s.n.el.contains(n.el); })
        && !removed.some(function (o) { return inside(o, s.o); });
    });
    smallest.forEach(function (s) { steps.push({ kind: Math.abs(s.o.x - s.n.x) + Math.abs(s.o.y - s.n.y) > 40 ? 'move' : 'size', o: s.o, n: s.n }); });
    carried.forEach(function (m) { steps.push({ kind: m.n.inline ? 'edit' : 'move', o: m.o, n: m.n }); });
    removed.filter(function (o) { return !removed.some(function (other) { return inside(o, other); }); }).forEach(function (o) { steps.push({ kind: 'remove', o: o, n: null }); });
    added.filter(function (n) { return !added.some(function (other) { return other !== n && other.el.contains(n.el); }); }).forEach(function (n) { steps.push({ kind: 'add', o: null, n: n }); });
    var moving = new Set();
    steps.forEach(function (s) {
      if (!s.n) return;
      moving.add(s.n.el);
      var from = restyled.get(s.n.el);
      if (from) { s.from = from; restyled.delete(s.n.el); }
    });
    restyled.forEach(function (o, el) {
      var n = now.filter(function (s) { return s.el === el; })[0];
      if (n) steps.push({ kind: 'style', o: o, n: n, from: o });
    });
    steps.forEach(function (s) { s.y = (s.n || s.o).y; });
    steps.sort(function (a, b) { return a.y - b.y; });
    if (prev.page && prev.page.join() !== now.page.join()) {
      var whole = { el: document.body, text: '', x: scrollX, y: scrollY, w: document.documentElement.clientWidth, h: innerHeight };
      steps.unshift({ kind: 'paint', page: prev.page, o: whole, n: whole, y: scrollY });
    }
    return {
      steps: steps,
      flows: outermost(flowing.map(function (m) { m.el = m.n.el; return m; })).filter(function (m) { return !moving.has(m.n.el); }).slice(0, MOST_FLOWING),
      count: steps.length + flowing.length,
      size: now.length,
      share: added.length / Math.max(1, now.length),
    };
  }


  function play() {
    if (!R || !R.before || R.early || R.build) return;
    var prev = R.before.filter(function (s) { return !s.el || !R.held.has(s.el); });
    prev.page = R.before.page;
    var ops = diff(prev, measure());
    if (!ops.count) return;
    R.saw = true;
    if (ops.steps.length > MOST_CHANGES || (ops.size >= 24 && ops.share > NEW_PAGE)) {
      if (R.selfBuilt || !LOCAL || still() || !R.source || !R.sure) return disarm();
      startPrinting(0);
      refresh();
      return;
    }
    if (!ops.steps.length) {
      disarm();
      ops.flows.forEach(function (f) { flowOn(f, 500); });
      return;
    }
    if (R.selfBuilt) return disarm();
    if (R.agents.size > CROWD) return lands(ops);
    ops.steps.slice(MOST_HELD).forEach(softly);
    ops.steps = ops.steps.slice(0, MOST_HELD);
    var show = { alive: true, left: 0, holds: [], ghosts: [], els: [] };
    R.shows.add(show);
    ops.show = show;
    ops.steps.forEach(function (s) { holdStill(s, show); });
    ops.flows.forEach(function (f) { f.T = flip(f.o, f.n); f.hold = keep(f.n.el, { transform: f.T }, true, show); });
    if (R.sure && R.editor && R.agents.has(R.editor.id)) begin(ops);
    else { R.early = ops; R.before = null; }
  }
  function softly(s) {
    if (s.n && !s.page) s.n.el.animate([{ opacity: 0.3, offset: 0 }], { duration: 260, easing: 'ease-out' });
  }
  function lands(ops) {
    if (R.line.some(function (s) { return !s.n.el.isConnected; })) { rewrites(); return disarm(); }
    var fresh = [];
    ops.steps.forEach(function (s) {
      s.owner = whose(s);
      if (s.kind === 'add') fresh.push(s);
      else softly(s);
    });
    disarm();
    ops.flows.forEach(function (f) { flowOn(f, 260); });
    if (!R.slow) { R.slow = { alive: true, left: 1, holds: [], ghosts: [], els: [] }; R.shows.add(R.slow); }
    fresh.forEach(function (s) {
      if (s.n.h > innerHeight) return softly(s);
      s.hold = keep(s.n.el, { opacity: 0 }, false, R.slow);
      R.line.push(s);
    });
    R.line.sort(function (a, b) { return a.y - b.y; });
    if (R.line.length && !R.pacing) showNext();
  }
  function showNext() {
    R.pacing = 0;
    var s = R.line.shift();
    if (!s) return;
    if (R.slow && R.slow.alive) {
      s.hold.cancel();
      R.held.delete(s.n.el);
      s.n.el.animate([{ opacity: 0, transform: 'translateY(16px)' }, { opacity: 1, transform: 'none' }], { duration: 460, easing: EASE });
      buildsDown(s.y, s.n.h);
      var p = s.owner;
      if (p && R.agents.has(p.id)) {
        p.on = s.n.el;
        p.seen = false;
        p.who.style.transitionDuration = '420ms';
        p.box.style.transitionDuration = '300ms';
        place(p);
        clearTimeout(p.frameTimer);
        p.frameTimer = setTimeout(function () { if (p.on === s.n.el) { p.on = null; p.seen = true; p.box.style.opacity = '0'; } }, 1100);
      }
    }
    var pace = Math.max(PACE_FASTEST, Math.min(PACE_SLOWEST, 16000 / Math.max(1, R.line.length)));
    if (R.line.length) R.pacing = setTimeout(showNext, pace);
    else if (R.slow) { endShow(R.slow); R.slow = null; }
  }
  function claim(p, targets) {
    var now = Date.now();
    R.editor = p;
    p.savedAt = now;
    if (R.build) (targets || []).forEach(function (sel) { if (sel.charAt(0) === '#') R.build.ids.set(sel.slice(1), p); });
    R.claims = R.claims.filter(function (c) { return now - c.at < 5000 && c.p !== p; });
    R.claims.push({ p: p, targets: targets || [], at: now });
  }
  function whose(s) {
    var el = (s.n || s.o).el;
    if (el) {
      for (var i = 0; i < R.claims.length; i++) {
        if (R.claims[i].targets.some(function (sel) { try { return !!el.closest(sel); } catch (e) { return false; } })) return R.claims[i].p;
      }
    }
    return R.editor;
  }
  function begin(ops) {
    disarm();
    var groups = new Map();
    ops.steps.forEach(function (s) {
      var p = whose(s);
      if (!groups.has(p)) groups.set(p, []);
      groups.get(p).push(s);
    });
    var flows = ops.flows;
    ops.show.left = groups.size;
    groups.forEach(function (steps, p) {
      clearTimeout(p.codeTimer);
      p.codeTimer = setTimeout(function () { p.code.style.display = 'none'; place(p); }, 1100);
      perform(steps, flows, p, ops.show);
      flows = [];
    });
  }

  function keep(el, frame, add, show) {
    var hold = el.animate([frame, frame], { duration: 60000, fill: 'both', composite: add ? 'add' : 'replace' });
    show.holds.push(hold);
    show.els.push(el);
    R.held.add(el);
    return hold;
  }
  function looks(o) {
    var frame = {};
    LOOK.forEach(function (name, i) { frame[name] = o.look[i]; });
    return frame;
  }
  function flip(o, n) {
    var dx = (o.x + o.w / 2) - (n.x + n.w / 2), dy = (o.y + o.h / 2) - (n.y + n.h / 2);
    return 'translate(' + dx + 'px,' + dy + 'px) scale(' + o.w / Math.max(n.w, 1) + ',' + o.h / Math.max(n.h, 1) + ')';
  }
  function ghost(o, show) {
    var g = part('position:absolute;left:' + o.x + 'px;top:' + o.y + 'px;z-index:1;width:' + o.w + 'px;height:' + o.h + 'px;box-sizing:border-box;overflow:hidden;color:' + o.look[0] + ';background:' + o.look[1] + ';border-radius:' + o.look[3] + ';font:' + o.font + ';' + (o.box || ''), R.shadow);
    g.textContent = o.text;
    if (o.src && o.time < 0) g.style.background = 'center / ' + (o.fit === 'contain' || o.fit === 'cover' ? o.fit : '100% 100%') + ' no-repeat url("' + o.src.replace(/"/g, '%22') + '")';
    else if (o.src) {
      var film = document.createElement('video');
      film.src = o.src;
      film.muted = film.autoplay = film.loop = film.playsInline = true;
      film.currentTime = o.time;
      film.style.cssText = 'display:block;width:100%;height:100%;object-fit:' + o.fit;
      g.appendChild(film);
    }
    show.ghosts.push(g);
    return g;
  }
  function holdStill(s, show) {
    var el = s.n && s.n.el;
    if (s.kind === 'move' || s.kind === 'size') {
      s.T = flip(s.o, s.n);
      if (s.o.box && s.n.text && (Math.abs(s.o.w - s.n.w) > 4 || Math.abs(s.o.h - s.n.h) > 4)) {
        s.ghost = ghost(s.o, show);
        s.hold = keep(el, { opacity: 0 }, false, show);
      } else s.hold = keep(el, { transform: s.T }, true, show);
    }
    if (s.kind === 'add' && s.n.h < innerHeight * 0.4) s.hold = keep(el, { opacity: 0 }, false, show);
    if (s.kind === 'paint') holdPaint(s, show);
    if (s.kind === 'edit') { s.ghost = ghost(s.o, show); s.hold = keep(el, { clipPath: 'inset(0 100% 0 0)' }, false, show); }
    if (s.kind === 'remove') s.ghost = ghost(s.o, show);
    if (s.from && !s.ghost) s.lookHold = keep(el, looks(s.from), false, show);
  }
  function backdrop(values, at) {
    var frame = {};
    PAGE.forEach(function (name, i) { frame[name] = values[at + i]; });
    return frame;
  }
  function holdPaint(s, show) {
    if (s.page) {
      s.hold = keep(document.body, backdrop(s.page, 0), false, show);
      s.hold2 = keep(document.documentElement, backdrop(s.page, PAGE.length), false, show);
    } else s.hold = keep(s.n.el, looks(s.o), false, show);
  }
  function reveal(s, left, right, ms) {
    var show = function () {
      s.hold.cancel();
      if (s.hold2) s.hold2.cancel();
    };
    if (!document.startViewTransition) return show();
    var root = document.documentElement, host = R.host;
    host.style.viewTransitionName = 'spale-agents';
    var change = document.startViewTransition(show);
    change.ready.then(function () {
      var whole = innerWidth;
      root.animate({ opacity: [1, 1], mixBlendMode: ['normal', 'normal'] }, { duration: ms, pseudoElement: '::view-transition-old(root)' });
      root.animate({ opacity: [1, 1], mixBlendMode: ['normal', 'normal'], clipPath: ['inset(0 ' + (whole - left) + 'px 0 0)', 'inset(0 ' + (whole - right) + 'px 0 0)'] }, { duration: ms, easing: 'ease-in-out', pseudoElement: '::view-transition-new(root)' });
      root.animate({ opacity: [0, 0] }, { duration: ms, pseudoElement: '::view-transition-old(spale-agents)' });
      root.animate({ opacity: [1, 1] }, { duration: ms, pseudoElement: '::view-transition-new(spale-agents)' });
    }).catch(function () { });
    change.finished.finally(function () { host.style.viewTransitionName = ''; });
  }
  function grow(s, ms) {
    s.hold.cancel();
    var el = s.n.el;
    el.animate([{ transform: s.T }, { transform: 'none' }], { duration: ms, easing: EASE, composite: 'add' });
    fadeFrom(s, ms);
    if (!s.ghost) return;
    var g = s.ghost;
    el.animate([{ opacity: 0, offset: 0 }], { duration: ms * 0.7, easing: 'ease-in' });
    g.animate([{ opacity: 1, transform: 'none' }, { opacity: 0, transform: flip(s.n, s.o) }], { duration: ms, easing: EASE, fill: 'forwards' }).onfinish = function () { g.remove(); };
  }
  function flowOn(f, ms) {
    if (f.hold) f.hold.cancel();
    f.n.el.animate([{ transform: f.T || flip(f.o, f.n) }, { transform: 'none' }], { duration: ms, easing: EASE, composite: 'add' });
  }
  function fadeFrom(s, ms) {
    if (!s.lookHold) return;
    s.lookHold.cancel();
    var frame = looks(s.from);
    frame.offset = 0;
    s.n.el.animate([frame], { duration: ms, easing: 'ease' });
  }
  function dropGhost(s, ms) {
    if (!s.ghost) return;
    var g = s.ghost;
    var away = s.kind !== 'remove' ? 'none' : s.o.media ? 'scale(.3)' : 'scale(.92)';
    g.animate([{ opacity: 1, transform: 'none' }, { opacity: 0, transform: away }], { duration: ms, easing: 'ease-in', fill: 'forwards' }).onfinish = function () { g.remove(); };
  }
  function letGo(s) {
    if (s.T) return grow(s, 300);
    if (s.hold) s.hold.cancel();
    if (s.hold2) s.hold2.cancel();
    var el = s.n && s.n.el;
    if (s.kind === 'add') el.animate([{ opacity: 0, offset: 0 }], { duration: 300 });
    if (s.kind === 'edit') el.animate([{ opacity: 0, offset: 0 }], { duration: 300 });
    dropGhost(s, 240);
    fadeFrom(s, 300);
  }

  function settle() {
    if (!R) return;
    R.early = null;
    clearTimeout(R.pacing);
    R.pacing = 0;
    R.line = [];
    R.slow = null;
    R.shows.forEach(endShow);
  }
  function endShow(show) {
    show.alive = false;
    show.holds.forEach(function (hold) { hold.cancel(); });
    show.ghosts.forEach(function (g) { g.remove(); });
    show.els.forEach(function (el) { R.held.delete(el); });
    R.shows.delete(show);
  }

  function aim(p, x, y, ms) {
    p.on = null;
    p.seen = true;
    p.who.style.transitionDuration = ms + 'ms';
    p.x = Math.max(8, Math.min(scrollX + innerWidth - 8, x));
    p.y = Math.max(8, y);
    place(p);
  }
  function aimFrame(p, s, ms) {
    if (p.box.style.opacity !== '1') {
      p.box.style.transitionDuration = '0ms';
      frameAt(p, s.x, s.y, s.w, s.h);
      p.box.style.opacity = '0';
      void p.box.offsetWidth;
    }
    p.box.style.transitionDuration = ms + 'ms';
    frameAt(p, s.x, s.y, s.w, s.h);
  }
  function middle(s) { return [s.x + Math.min(s.w * 0.5, 280), s.y + Math.min(s.h, 560) * 0.5]; }
  async function goTo(p, s, x, y, label, live) {
    aim(p, x, y, TRAVEL);
    aimFrame(p, s, TRAVEL);
    say(p, label);
    await wait(TRAVEL + 10);
    return live();
  }

  async function act(s, p, live) {
    var o = s.o, n = s.n, spot;
    if (s.kind === 'move') {
      spot = middle(o);
      if (!(await goTo(p, o, spot[0], spot[1], 'Moving', live))) return;
      grow(s, WORK);
      spot = middle(n);
      aim(p, spot[0], spot[1], WORK);
      aimFrame(p, n, WORK);
      await wait(WORK + 20);
    } else if (s.kind === 'size') {
      if (!(await goTo(p, o, o.x + o.w, o.y + o.h, 'Resizing', live))) return;
      grow(s, WORK);
      aim(p, n.x + n.w, n.y + n.h, WORK);
      aimFrame(p, n, WORK);
      await wait(WORK + 20);
    } else if (s.kind === 'remove') {
      spot = middle(o);
      if (!(await goTo(p, o, spot[0], spot[1], 'Removing', live))) return;
      dropGhost(s, 260);
      p.box.style.opacity = '0';
      await wait(280);
    } else if (s.kind === 'add') {
      if (!(await goTo(p, { x: n.x, y: n.y, w: 0, h: 0 }, n.x, n.y, 'Adding', live))) return;
      if (s.hold) s.hold.cancel();
      if (n.media) n.el.animate([{ transform: 'scale(.04)', transformOrigin: '0 0' }, { transform: 'none', transformOrigin: '0 0' }], { duration: WORK, easing: EASE });
      else n.el.animate([{ opacity: 0, offset: 0 }], { duration: WORK, easing: 'ease-out' });
      fadeFrom(s, WORK);
      aim(p, n.x + n.w, n.y + n.h, WORK);
      aimFrame(p, n, WORK);
      await wait(WORK + 20);
    } else if (s.kind === 'paint') {
      var band = Math.min(o.h, innerHeight) * 0.5;
      if (!(await goTo(p, o, o.x, o.y + band, 'Background', live))) return;
      if (s.page) p.box.style.opacity = '0';
      var wide = WORK + 140;
      reveal(s, o.x - scrollX, o.x - scrollX + o.w, wide);
      aim(p, o.x + o.w, o.y + band, wide);
      await wait(wide + 20);
    } else if (s.kind === 'edit') {
      if (!(await goTo(p, o, o.x, o.y + Math.min(o.h, 60) * 0.5, 'Editing', live))) return;
      var letters = Math.max(4, n.text.length);
      var ms = Math.min(480, 14 * letters);
      s.hold.cancel();
      n.el.animate([{ clipPath: 'inset(0 100% 0 0)' }, { clipPath: 'inset(0 0 0 0)' }], { duration: ms, easing: 'steps(' + letters + ',end)' });
      dropGhost(s, ms);
      fadeFrom(s, ms);
      aim(p, n.x + n.w, n.y + Math.min(n.h, 60) * 0.5, ms);
      aimFrame(p, n, ms);
      await wait(ms + 20);
    } else {
      spot = middle(o);
      var placed = o.look[7] !== n.look[7] || o.look[8] !== n.look[8];
      if (!(await goTo(p, o, spot[0], spot[1], placed ? 'Positioning' : 'Restyling', live))) return;
      fadeFrom(s, 300);
      await wait(320);
    }
    s.done = true;
  }

  async function perform(steps, flows, p, show) {
    var live = function () { return show.alive && R && R.agents.has(p.id); };
    p.busy++;
    var stops = steps.slice(0, MOST_STOPS);
    var flowed = false, last = null;
    for (var i = 0; i < stops.length && live(); i++) {
      if (!stops[i].page && look(stops[i].y, (stops[i].n || stops[i].o).h)) await wait(380);
      if (!live()) break;
      var going = act(stops[i], p, live);
      if (!flowed) {
        flowed = true;
        setTimeout(function () { if (show.alive) flows.forEach(function (f) { flowOn(f, WORK); }); }, TRAVEL);
      }
      await going;
      if (stops[i].n && !stops[i].page) last = stops[i].n.el;
    }
    if (show.alive) steps.forEach(function (s) { if (!s.done) letGo(s); });
    p.busy--;
    p.who.style.transitionDuration = TRAVEL + 'ms';
    p.box.style.transitionDuration = TRAVEL + 'ms';
    p.on = last;
    p.seen = false;
    if (!last) p.box.style.opacity = '0';
    if (R && R.agents.has(p.id)) place(p);
    if (--show.left <= 0 && show.alive) {
      show.holds = [];
      show.ghosts = show.ghosts.filter(function (g) { return g.isConnected; });
      setTimeout(function () { if (R) endShow(show); }, 420);
    }
  }


  function clearOver() {
    R.hover = null;
    R.hint.style.opacity = '0';
    R.hint.style.pointerEvents = 'none';
    R.over.style.opacity = '0';
  }
  function words(el) {
    var cls = typeof el.className === 'string' ? el.className.trim().split(/\s+/)[0] : '';
    var at = el.id ? '#' + el.id : el.tagName.toLowerCase() + (cls ? '.' + cls : '');
    var says = (el.textContent || el.getAttribute('alt') || '').trim().replace(/[\s"]+/g, ' ').slice(0, 48);
    return at + (says ? ' "' + says + '"' : '');
  }
  function ownerOf(el) {
    var best = null, area = Infinity;
    if (R.build) {
      for (var up = el; up && up !== document.body; up = up.parentElement) {
        var built = R.build.owners.get(up);
        if (built && R.agents.has(built.id)) return { p: built, el: up };
      }
    }
    R.agents.forEach(function (p) {
      if (!p.on || !p.on.isConnected || !(p.on === el || p.on.contains(el))) return;
      var r = p.on.getBoundingClientRect();
      if (r.width * r.height < area) { area = r.width * r.height; best = { p: p, el: p.on }; }
    });
    return best;
  }
  function pointAt(target) {
    if (!R || R.asking) return;
    var found = target && target.nodeType === 1 ? ownerOf(target) : null;
    if (!found) return clearOver();
    var p = found.p, el = found.el;
    var r = el.getBoundingClientRect();
    var left = r.left + scrollX, top = r.top + scrollY;
    R.hover = { who: p.id, sel: words(el) };
    R.over.style.cssText += ';left:' + (left - 2) + 'px;top:' + (top - 2) + 'px;width:' + (r.width + 4) + 'px;height:' + (r.height + 4) + 'px;border-color:' + p.colour + ';opacity:1';
    R.hint.textContent = 'Ask ' + p.name;
    R.hint.style.background = p.colour;
    var x = Math.max(scrollX + 8, Math.min(scrollX + innerWidth - 110, left));
    var y = top > 34 ? top - 30 : top + r.height + 6;
    R.hint.style.transform = 'translate(' + x + 'px,' + y + 'px)';
    R.hint.style.opacity = '1';
    R.hint.style.pointerEvents = 'auto';
  }
  function ask() {
    if (!R.hover || !globalThis.spaleAgentAsk) return;
    R.asking = R.hover;
    R.hint.style.opacity = '0';
    R.hint.style.pointerEvents = 'none';
    globalThis.spaleAgentAsk(JSON.stringify(R.hover));
  }

  return run;
})();
