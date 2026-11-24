import { CliMark } from './CliMark';
import React, { useEffect, useLayoutEffect, useState, useSyncExternalStore } from 'react';
import {getProviderAutomationBusy,subscribeProviderAutomation,registerProviderSettingsEditor} from '../../lib/automation-provider-settings';
import { Sparkles, Check } from 'lucide-react';
import { useSpaleSettingsStore } from '../../stores/spale-settings-store';
import type { ProviderSettings } from '../../../shared/spale-settings-types';
import type { SecureKeyName } from '../../../shared/secure-keys';


const AI_PROVIDERS: Array<{
  value: ProviderSettings['ai'];
  label: string;
  desc: string;
  disabled: boolean;
  disabledReason?: string;
}> = [
  {
    value: 'claude-code-max',
    label: 'Claude Code (Claude Max)',
    desc: 'Uses your authenticated official `claude` CLI. The only active AI path — no API key needed.',
    disabled: false,
  },
  {
    value: 'anthropic-api',
    label: 'Anthropic API',
    desc: 'Your own Anthropic key, billed to you. Set it below.',
    disabled: false,
  },
  {
    value: 'openai-api',
    label: 'OpenAI API',
    desc: 'Your own OpenAI key, billed to you. Set it below.',
    disabled: false,
  },
  {
    value: 'local',
    label: 'Local model',
    desc: 'An OpenAI-compatible server on this machine — llama.cpp, LM Studio, Ollama, vLLM.',
    disabled: false,
  },
  {
    value: 'none',
    label: 'None',
    desc: 'Turn off SpaleStudio’s own AI features. Agent terminals are unaffected.',
    disabled: false,
  },
];


const SecretRow: React.FC<{
  name: SecureKeyName;
  label: string;
  desc: string;
  placeholder: string;
}> = ({ name, label, desc, placeholder }) => {
  const status = useSpaleSettingsStore((s) => s.keyStatus[name]);
  const setKey = useSpaleSettingsStore((s) => s.setKey);
  const deleteKey = useSpaleSettingsStore((s) => s.deleteKey);
  const [draft, setDraft] = useState('');
  const [busy, setBusy] = useState(false);
  const automationBusy=useSyncExternalStore(subscribeProviderAutomation,getProviderAutomationBusy,getProviderAutomationBusy);

  const save = async () => {
    const value = draft.trim();
    if (!value || busy || getProviderAutomationBusy()) return;
    setBusy(true);
    try {
      setDraft('');
      await setKey(name, value);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="settings-row is-stacked">
      <div>
        <div className="settings-row-label">
          {label}
          {status === 'set' && <span className="settings-row-badge"> stored</span>}
          {status === 'invalid' && <span className="settings-row-badge"> not accepted</span>}
        </div>
        <div className="settings-row-desc">{desc}</div>
      </div>
      <div className="settings-url-row">
        <input
          className="input"
          type="password"
          disabled={automationBusy}
          value={draft}
          placeholder={status === 'set' ? 'Replace the stored key' : placeholder}
          autoComplete="off"
          spellCheck={false}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => { if (e.key === 'Enter') void save(); }}
        />
        <button className="btn btn-primary" disabled={!draft.trim() || busy || automationBusy} onClick={() => void save()}>
          {busy ? 'Saving…' : 'Save'}
        </button>
        {status === 'set' && (
          <button className="btn btn-secondary" disabled={busy || automationBusy} onClick={() => {if(!getProviderAutomationBusy())void deleteKey(name);}}>
            Remove
          </button>
        )}
      </div>
    </div>
  );
};


export const SpaleProvidersSection: React.FC = () => {
  const automationBusy=useSyncExternalStore(subscribeProviderAutomation,getProviderAutomationBusy,getProviderAutomationBusy);
  useLayoutEffect(registerProviderSettingsEditor,[]);
  const providers = useSpaleSettingsStore((s) => s.providers);
  const loaded = useSpaleSettingsStore((s) => s.loaded);
  const setProviders = useSpaleSettingsStore((s) => s.setProviders);
  const load = useSpaleSettingsStore((s) => s.load);

  const refreshKeyStatus = useSpaleSettingsStore((s) => s.refreshKeyStatus);

  useEffect(() => {
    if(automationBusy)return;
    if (!loaded) void load();
    void refreshKeyStatus();
  }, [loaded, load, refreshKeyStatus,automationBusy]);

  return (
    <>
      <div className="settings-group-label">Which AI powers the editor</div>
      <p className="settings-page-note">
        This is what drives SpaleStudio&apos;s own work — writing a commit message,
        explaining a build failure, summarising a file. Claude Code needs no key, because it
        runs the CLI you have already signed in to. Each of the others says underneath what
        it is still waiting on.
        <br /><br />
        None of it is the agents in your terminals. Those are their own programs with their
        own accounts, and they carry on exactly as they are whatever you pick here.
      </p>


      <div className="settings-radio-group">
        {AI_PROVIDERS.map((p) => {
          const active = providers.ai === p.value;
          return (
            <button
              key={p.value}
              className={`settings-radio-card${active ? ' active' : ''}${p.disabled ? ' disabled' : ''}`}
              disabled={p.disabled || automationBusy}
              title={p.disabled ? p.disabledReason : undefined}
              onClick={() => { if (!p.disabled && !getProviderAutomationBusy()) void setProviders({ ai: p.value }); }}
            >
              <div className="settings-radio-card-head">
                <span className="settings-radio-card-title">
                  {p.value === 'claude-code-max' && <CliMark size={20} className="settings-radio-card-mark" />}
                  {p.label}
                </span>
                {active && <Check size={14} className="settings-radio-card-check" />}
                {p.disabled && <span className="settings-radio-card-tag">disabled</span>}
              </div>
              <div className="settings-radio-card-desc">{p.desc}</div>
            </button>
          );
        })}
      </div>

      {providers.ai === 'anthropic-api' && (
        <SecretRow
          name="anthropicApiKey"
          label="Anthropic API key"
          desc="From console.anthropic.com. Stored encrypted on this computer and never shown again."
          placeholder="sk-ant-..."
        />
      )}

      {providers.ai === 'openai-api' && (
        <SecretRow
          name="openaiApiKey"
          label="OpenAI API key"
          desc="From platform.openai.com. Stored encrypted on this computer and never shown again."
          placeholder="sk-..."
        />
      )}

      {providers.ai === 'local' && (
        <>
          <div className="settings-row is-stacked">
            <div>
              <div className="settings-row-label">Server address</div>
              <div className="settings-row-desc">
                Where your model is listening. The /v1/chat/completions path is added for you.
              </div>
            </div>
            <input
              className="input"
              type="text"
              defaultValue={providers.localEndpoint ?? ''}
              disabled={automationBusy}
              placeholder="http://127.0.0.1:8080"
              onBlur={(e) => {
                if(getProviderAutomationBusy())return;
                const v = e.target.value.trim();
                if (v !== (providers.localEndpoint ?? '')) void setProviders({ localEndpoint: v });
              }}
            />
          </div>
          <div className="settings-row is-stacked">
            <div>
              <div className="settings-row-label">Model name</div>
              <div className="settings-row-desc">
                Only needed when your server hosts more than one. Leave empty otherwise.
              </div>
            </div>
            <input
              className="input"
              type="text"
              defaultValue={providers.localModel ?? ''}
              disabled={automationBusy}
              placeholder="(the server's default)"
              onBlur={(e) => {
                if(getProviderAutomationBusy())return;
                const v = e.target.value.trim();
                if (v !== (providers.localModel ?? '')) void setProviders({ localModel: v });
              }}
            />
          </div>
        </>
      )}

    </>
  );
};
