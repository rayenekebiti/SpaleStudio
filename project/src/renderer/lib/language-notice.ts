import { useToastStore } from '../stores/toast-store';
import { adoptLanguage } from './language';
import { activeLanguage, availableLanguages } from './i18n-runtime';

export function announceLanguageChanges(): () => void {
  const stop = window.spalestudio?.onLanguageChanged?.((change) => {
    const by = change?.by;
    if (!by) return;
    void adoptLanguage(change.language).then(() => {
      const name = availableLanguages().find((l) => l.code === activeLanguage())?.name ?? change.language;
      useToastStore.getState().addToast('info', `${by} set the language to ${name}. You can change it back in Settings, Language.`);
    });
  });
  return stop ?? (() => {});
}
