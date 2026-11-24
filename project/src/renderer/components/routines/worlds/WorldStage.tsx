import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { budArt } from '../BudPicture';
import { CREW, type BudId } from '../buds';
import { MARKS } from './marks';
import './worlds.css';


export const lessMotion = (): boolean => window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;

export const Mark: React.FC<{ svg: string }> = ({ svg }) => (
  <span style={{ display: 'contents' }} dangerouslySetInnerHTML={{ __html: svg }} />
);

const World: React.FC<{ id: BudId; mode: 'still' | 'enter' | 'leaving' }> = ({ id, mode }) => {
  const self = useRef<HTMLElement>(null);
  useEffect(() => {
    if (self.current) self.current.inert = mode === 'leaving';
  }, [mode]);
  const art = budArt(id);
  const motion = mode === 'still' ? '' : ` ${mode}`;
  return (
    <section ref={self} className={`world on bare${motion}`} data-world={id}>
      <i className="w-plinth" aria-hidden="true" />
      <img className="w-bud" src={lessMotion() ? art.still : art.moving} alt="" draggable={false} />
    </section>
  );
};

interface Props {
  bud: BudId;
  screen: 'meet' | 'form';
  onBud: (id: BudId) => void;
  onTry?: (brief: string) => void;
  go: React.ReactNode;
  children?: React.ReactNode;
}

const typing = (el: EventTarget | null): boolean => el instanceof Element && !!el.closest('input, textarea, select, [contenteditable="true"]');

export const WorldStage: React.FC<Props> = ({ bud, screen, onBud, onTry, go, children }) => {
  const [leaving, setLeaving] = useState<BudId | null>(null);
  const was = useRef(bud);
  const crew = useRef<HTMLElement>(null);
  const stage = useRef<HTMLDivElement>(null);
  const keptJob = useRef(-1);
  const at = CREW.findIndex((member) => member.id === bud);

  useEffect(() => {
    const from = was.current;
    was.current = bud;
    if (from === bud || lessMotion()) return;
    setLeaving(from);
    const timer = window.setTimeout(() => setLeaving(null), 980);
    return () => window.clearTimeout(timer);
  }, [bud]);

  useLayoutEffect(() => {
    const place = keptJob.current;
    keptJob.current = -1;
    if (place < 0) return;
    const job = stage.current?.querySelectorAll<HTMLElement>('.world:not(.leaving) .w-try')[place];
    (job ?? stage.current)?.focus({ preventScroll: true });
  }, [bud]);

  useEffect(() => {
    if (lessMotion()) return;
    for (const step of [1, CREW.length - 1]) new Image().src = budArt(CREW[(at + step) % CREW.length].id).moving;
  }, [at]);

  const step = (by: number): void => onBud(CREW[(at + by + CREW.length) % CREW.length].id);

  const onKeyDown = (e: React.KeyboardEvent): void => {
    if ((e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') || typing(e.target)) return;
    e.preventDefault();
    const by = e.key === 'ArrowRight' ? 1 : -1;
    keptJob.current = [...(stage.current?.querySelectorAll('.world:not(.leaving) .w-try') ?? [])].indexOf(document.activeElement as Element);
    step(by);
    if (crew.current?.contains(document.activeElement)) crew.current.querySelectorAll<HTMLButtonElement>('.token')[(at + by + CREW.length) % CREW.length]?.focus();
  };

  const onClick = (e: React.MouseEvent): void => {
    const job = (e.target as Element).closest<HTMLElement>('.w-try');
    if (job?.dataset.brief) onTry?.(job.dataset.brief);
  };

  return (
    <div className="bw">
      <div ref={stage} className={screen === 'form' ? 'stage going' : 'stage'} data-bud={bud} data-screen={screen} tabIndex={-1} onKeyDown={onKeyDown} onClick={onClick}>
        {leaving && leaving !== bud ? <World key={leaving} id={leaving} mode="leaving" /> : null}
        <World key={bud} id={bud} mode={leaving && leaving !== bud ? 'enter' : 'still'} />
        {children}
        <div className="fixed rail">
          <nav ref={crew} className="crew" aria-label="Choose a Bud">
            <button type="button" className="key" aria-label="Previous Bud" onClick={() => step(-1)}><Mark svg={MARKS.prev} /></button>
            <div className="tokens">
              {CREW.map((member) => (
                <button
                  key={member.id} type="button" className="token" aria-label={member.name} aria-current={member.id === bud ? 'true' : undefined}
                  style={{ '--t': member.tone } as React.CSSProperties} onClick={() => onBud(member.id)}
                >
                  <i><img src={budArt(member.id).still} alt="" draggable={false} /></i>
                  {member.name}
                </button>
              ))}
            </div>
            <button type="button" className="key" aria-label="Next Bud" onClick={() => step(1)}><Mark svg={MARKS.next} /></button>
          </nav>
          <p className="note">A Bud works on its own and leaves a result for you to review. It runs only while SpaleStudio is open.</p>
          <div className="gobar">{go}</div>
        </div>
      </div>
    </div>
  );
};
