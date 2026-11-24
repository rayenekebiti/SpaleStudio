import React from 'react';
import { ChevronLeft } from 'lucide-react';

export const SetupOpeningHeader: React.FC<{
  onBack?: () => void;
  children: React.ReactNode;
}> = ({ onBack, children }) => (
  <div className="ssp-opening-header">
    {onBack && <button type="button" className="ssp-back" onClick={onBack}><ChevronLeft size={13} />Back</button>}
    {children}
  </div>
);
