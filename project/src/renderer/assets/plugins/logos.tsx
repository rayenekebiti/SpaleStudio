import xDark from './plugin-x-onDark.png';
import xLight from './plugin-x-onLight.png';
import apolloLogo from './plugin-apollo.png';
import vidiqLogo from './plugin-vidiq.png';
import higgsfieldDark from './plugin-higgsfield-onDark.png';
import higgsfieldLight from './plugin-higgsfield-onLight.png';
import falDark from './plugin-fal-onDark.png';
import falLight from './plugin-fal-onLight.png';
import youtubeLogo from './plugin-youtube.png';
import revenuecatDark from './plugin-revenuecat-onDark.png';
import revenuecatLight from './plugin-revenuecat-onLight.png';
import gmailLogo from './plugin-gmail.png';
import resendDark from './plugin-resend-onDark.png';
import resendLight from './plugin-resend-onLight.png';
import metaadsDark from './plugin-metaads-onDark.png';
import metaadsLight from './plugin-metaads-onLight.png';
import googleadsLogo from './plugin-googleads.png';
import blenderLogo from './plugin-blender.png';
import unrealDark from './plugin-unreal-onDark.png';
import unrealLight from './plugin-unreal-onLight.png';
import unityDark from './plugin-unity-onDark.png';
import unityLight from './plugin-unity-onLight.png';
import quickbooksDark from './plugin-quickbooks-onDark.png';
import quickbooksLight from './plugin-quickbooks-onLight.png';
import React, { useState } from 'react';
import { THEMES } from '../../../shared/types';
import { useThemeStore } from '../../stores/theme-store';
import type { PluginLogoKind, PluginMarkKind } from '../../components/plugins/catalogue';
import { PluginMark } from './marks';

import logoCloudflareDark from './plugin-cloudflare-onDark.png';
import logoCloudflareLight from './plugin-cloudflare-onLight.png';
import logoGithubDark from './plugin-github-onDark.png';
import logoGithubLight from './plugin-github-onLight.png';
import logoLinearDark from './plugin-linear-onDark.png';
import logoLinearLight from './plugin-linear-onLight.png';
import logoNotionDark from './plugin-notion-onDark.png';
import logoNotionLight from './plugin-notion-onLight.png';
import logoSentryDark from './plugin-sentry-onDark.png';
import logoSentryLight from './plugin-sentry-onLight.png';
import logoShopifyDark from './plugin-shopify-onDark.png';
import logoShopifyLight from './plugin-shopify-onLight.png';
import logoSlack from './plugin-slack.png';
import logoStripeDark from './plugin-stripe-onDark.png';
import logoStripeLight from './plugin-stripe-onLight.png';
import logoSupabaseDark from './plugin-supabase-onDark.png';
import logoSupabaseLight from './plugin-supabase-onLight.png';
import logoVercelDark from './plugin-vercel-onDark.png';
import logoVercelLight from './plugin-vercel-onLight.png';



interface LogoPair {
  onDark: string;
  onLight: string;
}

const LOGO: Record<PluginLogoKind, LogoPair> = {
  x: { onDark: xDark, onLight: xLight },
  apollo: { onDark: apolloLogo, onLight: apolloLogo },
  vidiq: { onDark: vidiqLogo, onLight: vidiqLogo },
  higgsfield: { onDark: higgsfieldDark, onLight: higgsfieldLight },
  fal: { onDark: falDark, onLight: falLight },
  youtube: { onDark: youtubeLogo, onLight: youtubeLogo },
  revenuecat: { onDark: revenuecatDark, onLight: revenuecatLight },
  gmail: { onDark: gmailLogo, onLight: gmailLogo },
  resend: { onDark: resendDark, onLight: resendLight },
  metaads: { onDark: metaadsDark, onLight: metaadsLight },
  googleads: { onDark: googleadsLogo, onLight: googleadsLogo },
  blender: { onDark: blenderLogo, onLight: blenderLogo },
  unreal: { onDark: unrealDark, onLight: unrealLight },
  unity: { onDark: unityDark, onLight: unityLight },
  quickbooks: { onDark: quickbooksDark, onLight: quickbooksLight },

  cloudflare: { onDark: logoCloudflareDark, onLight: logoCloudflareLight },
  github: { onDark: logoGithubDark, onLight: logoGithubLight },
  linear: { onDark: logoLinearDark, onLight: logoLinearLight },
  notion: { onDark: logoNotionDark, onLight: logoNotionLight },
  sentry: { onDark: logoSentryDark, onLight: logoSentryLight },
  shopify: { onDark: logoShopifyDark, onLight: logoShopifyLight },
  slack: { onDark: logoSlack, onLight: logoSlack },
  stripe: { onDark: logoStripeDark, onLight: logoStripeLight },
  supabase: { onDark: logoSupabaseDark, onLight: logoSupabaseLight },
  vercel: { onDark: logoVercelDark, onLight: logoVercelLight },
};

function useOnLightSurface(): boolean {
  const resolved = useThemeStore((s) => s.resolved);
  return THEMES.some((t) => t.id === resolved && t.kind === 'light');
}

export const PluginGlyph: React.FC<{
  logo?: PluginLogoKind;
  mark: PluginMarkKind;
  size?: number;
  className?: string;
}> = ({ logo, mark, size = 22, className }) => {
  const onLight = useOnLightSurface();
  const [failed, setFailed] = useState(false);
  const pair = logo ? LOGO[logo] : undefined;

  if (pair && !failed) {
    return (
      <img
        src={onLight ? pair.onLight : pair.onDark}
        width={size}
        height={size}
        style={{ display: 'block', width: size, height: size }}
        alt=""
        aria-hidden="true"
        draggable={false}
        className={className}
        onError={() => setFailed(true)}
      />
    );
  }

  return <PluginMark kind={mark} size={size} className={className} />;
};
