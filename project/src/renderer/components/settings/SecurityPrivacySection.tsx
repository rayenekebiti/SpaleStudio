import React from 'react';
import { Shield } from 'lucide-react';

export const DataHandlingNote: React.FC = () => (
  <div className="settings-note">
    <div className="settings-note-title">
      <Shield size={13} /> How your data is handled
    </div>
    <div className="settings-note-body">
      API keys are encrypted on this computer with a key Windows holds, kept in this app&apos;s
      own folder and never uploaded. If Windows cannot provide that key, they are stored as plain
      text and the log says so. Text from outside is treated as data and never run as a command.
    </div>
  </div>
);
