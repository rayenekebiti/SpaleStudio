import React from 'react';
import { Check } from 'lucide-react';
import { SYSTEM_LANGUAGE, availableLanguages, systemLanguage } from '../../lib/i18n-runtime';
import { chooseLanguage, useLanguagePreference } from '../../lib/language';
import './language-section.css';

const Choice: React.FC<{ code: string; title: string; detail: string; on: boolean }> = ({ code, title, detail, on }) => (
  <button type="button" className={`language-choice${on ? ' is-on' : ''}`} role="radio" aria-checked={on} onClick={() => void chooseLanguage(code)}>
    <span className="language-choice-text">
      <span className="language-choice-title">{title}</span>
      {detail && <span className="language-choice-detail">{detail}</span>}
    </span>
    {on && <Check size={15} aria-hidden="true" />}
  </button>
);

export const LanguageSection: React.FC = () => {
  const preference = useLanguagePreference();
  const languages = availableLanguages();
  const windows = languages.find((language) => language.code === systemLanguage());
  const windowsName = windows?.name ?? '';

  return (
    <div className="settings-section">
      <div className="settings-group-label">Language</div>
      <div className="language-choices" role="radiogroup" aria-label="Language">
        <Choice code={SYSTEM_LANGUAGE} title="Same as Windows" detail={windowsName} on={preference === SYSTEM_LANGUAGE} />
        {languages.map((language) => (
          <Choice key={language.code} code={language.code} title={language.name} detail={language.english === language.name ? '' : language.english} on={preference === language.code} />
        ))}
      </div>
      <p className="settings-row-desc language-note">
        The change applies at once, in every window. Nothing restarts and no terminal is touched.
      </p>
      <div className="settings-group-label">Agents</div>
      <p className="settings-row-desc language-note">
        Any agent in SpaleStudio can change it when you ask, for example “switch SpaleStudio to Chinese”. What agents write to you does not depend on this setting.
      </p>
    </div>
  );
};
