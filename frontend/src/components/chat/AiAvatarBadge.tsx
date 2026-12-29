import React from 'react';
import { Sparkles } from 'lucide-react';
import { getAiAvatarPreset, type AiIdentityConfig } from '../../lib/aiIdentity';

interface AiAvatarBadgeProps {
  identity: AiIdentityConfig;
  size?: 'sm' | 'md';
  pulsing?: boolean;
}

export const AiAvatarBadge: React.FC<AiAvatarBadgeProps> = ({
  identity,
  size = 'md',
  pulsing = false,
}) => {
  const preset = getAiAvatarPreset(identity.avatarPreset);
  const dim = size === 'sm' ? 'h-6 w-6' : 'h-7 w-7';
  const iconDim = size === 'sm' ? 'h-3 w-3' : 'h-3.5 w-3.5';

  if (identity.customAvatarDataUrl) {
    return (
      <img
        src={identity.customAvatarDataUrl}
        alt={identity.name}
        className={[
          dim,
          'shrink-0 rounded-full object-cover ring-2',
          preset.ring,
          pulsing ? 'argus-ai-pulse-avatar' : '',
        ].join(' ')}
      />
    );
  }

  return (
    <div
      className={[
        dim,
        'flex shrink-0 items-center justify-center rounded-full bg-gradient-to-br text-white shadow-sm ring-2',
        preset.gradient,
        preset.ring,
        pulsing ? 'argus-ai-pulse-avatar' : '',
      ].join(' ')}
    >
      <Sparkles className={iconDim} />
    </div>
  );
};

export default AiAvatarBadge;
