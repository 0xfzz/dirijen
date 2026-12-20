import type { AttentionRequest } from '@dirijen/web-sdk';
import { describeAcceptance } from '../../attention/acceptance.ts';
import { AuthCard } from '../../attention/auth-card.tsx';
import { FeedbackBanner } from '../../attention/feedback-banner.tsx';
import { FormCard } from '../../attention/form-card.tsx';
import { GenericCard } from '../../attention/generic-card.tsx';
import { LimitCard } from '../../attention/limit-card.tsx';
import { PermissionCard } from '../../attention/permission-card.tsx';
import { PlanCard } from '../../attention/plan-card.tsx';
import { QuestionCard } from '../../attention/question-card.tsx';
import { TrustCard } from '../../attention/trust-card.tsx';
import { GallerySection } from '../gallery-primitives.tsx';
import { ATTENTION_REQUESTS, gates, noAnswer, requestOf } from '../gallery-workspace-shared.tsx';

/** Forward-compatible unknown attention kind previewed by the generic card. */
export const GALLERY_UNKNOWN_ATTENTION_KIND = 'checkpoint' as AttentionRequest['kind'];
export function AttentionSection() {
  return (
    <GallerySection
      id="composed-attention-workspace"
      title="All Eight Attention Cards"
      description="Every built-in attention kind, plus the raw-JSON form fallback and acceptance feedback banner."
    >
      <div className="grid gap-3 lg:grid-cols-2">
        <PermissionCard request={requestOf('permission')} gates={gates} answer={noAnswer} busy={false} />
        <QuestionCard request={requestOf('question')} gates={gates} answer={noAnswer} busy={false} />
        <PlanCard request={requestOf('plan')} gates={gates} answer={noAnswer} busy={false} />
        <FormCard request={requestOf('form')} gates={gates} answer={noAnswer} busy={false} />
        <FormCard
          request={
            ATTENTION_REQUESTS.find((request) => request.id === 'att_gallery_form_raw') as AttentionRequest
          }
          gates={gates}
          answer={noAnswer}
          busy={false}
        />
        <AuthCard request={requestOf('auth')} gates={gates} answer={noAnswer} busy={false} />
        <TrustCard request={requestOf('trust')} gates={gates} answer={noAnswer} busy={false} />
        <LimitCard request={requestOf('limit')} gates={gates} answer={noAnswer} busy={false} />
        <GenericCard
          request={
            ATTENTION_REQUESTS.find((request) => request.id === 'att_gallery_generic') as AttentionRequest
          }
          gates={gates}
          answer={noAnswer}
          busy={false}
        />
        <div className="space-y-3">
          <FeedbackBanner feedback={describeAcceptance('accepted')} />
          <FeedbackBanner feedback={describeAcceptance('stale_generation')} />
        </div>
      </div>
    </GallerySection>
  );
}
