import React from 'react';
import bricky from '../../assets/buds/bricky.png';
import cappy from '../../assets/buds/cappy.png';
import checkers from '../../assets/buds/checkers.png';
import digby from '../../assets/buds/digby.png';
import miumiu from '../../assets/buds/miumiu.png';
import postie from '../../assets/buds/postie.png';
import scoot from '../../assets/buds/scoot.png';
import snooze from '../../assets/buds/snooze.png';
import specs from '../../assets/buds/specs.png';
import brickyMoving from '../../assets/buds/bricky.webp';
import cappyMoving from '../../assets/buds/cappy.webp';
import checkersMoving from '../../assets/buds/checkers.webp';
import digbyMoving from '../../assets/buds/digby.webp';
import miumiuMoving from '../../assets/buds/miumiu.webp';
import postieMoving from '../../assets/buds/postie.webp';
import scootMoving from '../../assets/buds/scoot.webp';
import snoozeMoving from '../../assets/buds/snooze.webp';
import specsMoving from '../../assets/buds/specs.webp';
import type { BudId } from './buds';


const ART: Record<BudId, string> = { bricky, cappy, checkers, digby, miumiu, postie, scoot, snooze, specs };

const MOVING: Record<BudId, string> = {
  bricky: brickyMoving, cappy: cappyMoving, checkers: checkersMoving, digby: digbyMoving,
  miumiu: miumiuMoving, postie: postieMoving, scoot: scootMoving, snooze: snoozeMoving, specs: specsMoving,
};

export const budArt = (bud: BudId): { still: string; moving: string } => ({ still: ART[bud], moving: MOVING[bud] });

const lessMotion = (): boolean => window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;

export const BudPicture: React.FC<{ bud: BudId; className?: string; moving?: boolean }> = ({ bud, className, moving }) => (
  <img
    src={moving && !lessMotion() ? MOVING[bud] : ART[bud]} alt="" draggable={false} data-bud={bud}
    className={className ? `rt-bud ${className}` : 'rt-bud'}
  />
);
