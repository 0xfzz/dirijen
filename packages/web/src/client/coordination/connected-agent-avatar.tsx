import {
  AgentAvatar,
  type AgentAvatarAnimation,
  type AgentAvatarCustomization,
  type AgentAvatarExpression,
  type AgentAvatarLook,
  Overridable,
} from '@dirijen/web-sdk/ui';
import { useAgentAvatarCustomization } from '../lib/agent-avatar-store.ts';

export { participantAvatarId } from './participant-avatar-id.ts';

export interface ConnectedAgentAvatarProps {
  readonly id: string;
  readonly size?: number | undefined;
  readonly animation?: AgentAvatarAnimation | undefined;
  readonly customization?: AgentAvatarCustomization | undefined;
  readonly role?: string | undefined;
  readonly expression?: AgentAvatarExpression | undefined;
  readonly look?: AgentAvatarLook | undefined;
  readonly label?: string | undefined;
  readonly className?: string | undefined;
}

/**
 * Store-connected, plugin-overridable agent mascot avatar.
 */
export function ConnectedAgentAvatar({
  id,
  size = 16,
  animation = 'bounce',
  customization,
  role,
  expression,
  look,
  label,
  className,
}: ConnectedAgentAvatarProps) {
  const stored = useAgentAvatarCustomization(id, role);
  const merged = customization ?? stored;

  return (
    <Overridable
      id="agent.avatar"
      props={{
        id,
        size,
        animation,
        customization: merged,
        role,
        expression,
        look,
        label,
        className,
      }}
      fallback={() => (
        <AgentAvatar
          id={id}
          size={size}
          animation={animation}
          customization={merged}
          expression={expression}
          look={look}
          label={label}
          className={className}
        />
      )}
    />
  );
}
