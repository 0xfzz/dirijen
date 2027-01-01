import { APP_NAME } from '@dirijen/web-sdk';
import type { AuthApi } from '@dirijen/web-sdk/client';
import { describeError, WireError } from '@dirijen/web-sdk/client';
import { useTouchOrCompact } from '@dirijen/web-sdk/client/hooks/use-compact-viewport';
import {
  Alert,
  AlertDescription,
  Button,
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
  DirijenMark,
  Field,
  IconButton,
  Input,
  useFieldControl,
} from '@dirijen/web-sdk/ui';
import { Eye, EyeSlash, SignIn, WarningCircle } from '@phosphor-icons/react';
import { type FormEvent, type RefObject, useEffect, useRef, useState } from 'react';
import { shouldShowFieldError, validateRequiredText } from '../lib/form-validation.ts';
import { countdownFrom, useNow } from '../thread/use-now.ts';

type AuthErrorKind = 'invalid' | 'rate-limited' | 'network' | 'other';

interface AuthErrorState {
  kind: AuthErrorKind;
  message: string;
}

const RETRY_AFTER_RE = /retry after (\d+)\s*s/i;

function parseRetryAfterSeconds(error: WireError): number | null {
  for (const text of [error.hint, error.message]) {
    if (text === undefined) continue;
    const match = RETRY_AFTER_RE.exec(text);
    if (match?.[1] !== undefined) {
      const seconds = Number.parseInt(match[1], 10);
      if (Number.isFinite(seconds) && seconds > 0) return seconds;
    }
  }
  return null;
}

/** Copy follows FigCraft 01.4; a server-supplied detail still wins so the real reason surfaces. */
const INVALID_PASSPHRASE_MESSAGE = 'Incorrect passphrase. Try again.';
const NETWORK_MESSAGE = 'Cannot reach the server. Check your connection and try again.';
const RATE_LIMITED_MESSAGE = 'Too many failed attempts. Try again shortly.';

/** fetch rejects with a TypeError when the server cannot be reached; wire-level timeouts arrive as status 0. */
function isUnreachable(err: unknown): boolean {
  return err instanceof TypeError || (err instanceof WireError && err.status === 0);
}

function classifyLoginError(err: unknown): { error: AuthErrorState; retryAfterSeconds: number | null } {
  if (isUnreachable(err)) {
    return { error: { kind: 'network', message: NETWORK_MESSAGE }, retryAfterSeconds: null };
  }
  if (err instanceof WireError) {
    if (err.status === 429 || err.code === 'RATE_LIMITED') {
      return {
        error: { kind: 'rate-limited', message: RATE_LIMITED_MESSAGE },
        retryAfterSeconds: parseRetryAfterSeconds(err),
      };
    }
    if (err.status === 401) {
      const detail = describeError(err, INVALID_PASSPHRASE_MESSAGE).trim();
      return {
        error: { kind: 'invalid', message: detail === '' ? INVALID_PASSPHRASE_MESSAGE : detail },
        retryAfterSeconds: null,
      };
    }
  }
  return {
    error: { kind: 'other', message: describeError(err, 'Unable to sign in') },
    retryAfterSeconds: null,
  };
}

/** FigCraft draws every login banner (rate-limit and session-expired included) in the destructive tone. */
function loginBannerMessage(
  authError: AuthErrorState | null,
  notice: string | null,
  retrySeconds: number | null,
) {
  if (authError?.kind === 'rate-limited' && retrySeconds !== null) {
    return `Too many failed attempts. Try again in ${retrySeconds}s.`;
  }
  return authError?.message ?? notice;
}

interface LoginScreenProps {
  authApi: AuthApi;
  sessionExpired?: boolean;
  onAuthenticated: () => void;
}

function PassphraseInput({
  inputRef,
  value,
  disabled,
  reveal,
  invalid,
  onChange,
  onBlur,
  onToggleReveal,
  describedBy,
}: {
  inputRef: RefObject<HTMLInputElement | null>;
  value: string;
  disabled: boolean;
  reveal: boolean;
  invalid: boolean;
  onChange: (next: string) => void;
  onBlur: () => void;
  onToggleReveal: () => void;
  describedBy?: string | undefined;
}) {
  const fieldProps = useFieldControl();
  const describedByValue =
    [fieldProps?.['aria-describedby'], describedBy].filter(Boolean).join(' ') || undefined;
  return (
    <Input
      ref={inputRef}
      {...fieldProps}
      size="sm"
      // The adornment group owns the border, so it must mirror the inner input's invalid state.
      className="has-[[aria-invalid=true]]:border-destructive"
      type={reveal ? 'text' : 'password'}
      autoComplete="current-password"
      enterKeyHint="go"
      autoFocus
      required
      disabled={disabled}
      aria-invalid={invalid || fieldProps?.['aria-invalid'] || undefined}
      aria-describedby={describedByValue}
      value={value}
      onChange={(event) => onChange(event.target.value)}
      onBlur={onBlur}
      placeholder="Enter server passphrase"
      trailing={
        <IconButton
          label={reveal ? 'Hide passphrase' : 'Show passphrase'}
          size="icon-sm"
          tone="muted"
          responsiveTouch
          aria-pressed={reveal}
          disabled={disabled}
          onClick={onToggleReveal}
        >
          {reveal ? <EyeSlash size={15} aria-hidden="true" /> : <Eye size={15} aria-hidden="true" />}
        </IconButton>
      }
    />
  );
}

function submitButtonLabel({
  submitting,
  rateLimitCountdownSeconds,
  networkFailed,
}: {
  readonly submitting: boolean;
  readonly rateLimitCountdownSeconds: number | null;
  readonly networkFailed: boolean;
}): string {
  if (submitting) return 'Signing in…';
  if (rateLimitCountdownSeconds !== null) return `Try again in ${rateLimitCountdownSeconds}s`;
  return networkFailed ? 'Try again' : 'Sign in';
}

/**
 * Full-screen passphrase gate shown before mounting the workspace shell or
 * opening `/api/events`. Issues short-lived access JWTs + rotating HttpOnly
 * refresh cookies on sign-in.
 */
export function LoginScreen({ authApi, sessionExpired = false, onAuthenticated }: LoginScreenProps) {
  const passphraseInputRef = useRef<HTMLInputElement>(null);
  const compact = useTouchOrCompact();
  const [password, setPassword] = useState('');
  const [reveal, setReveal] = useState(false);
  const [touched, setTouched] = useState(false);
  const [attempted, setAttempted] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [authError, setAuthError] = useState<AuthErrorState | null>(null);
  const [retryUntil, setRetryUntil] = useState<number | null>(null);
  const [notice, setNotice] = useState<string | null>(
    sessionExpired ? 'Your session expired or was revoked. Sign in again to continue.' : null,
  );

  const now = useNow(retryUntil !== null, 1000);
  const retryCountdown = retryUntil !== null ? countdownFrom(retryUntil, now) : null;
  const retrySeconds = retryCountdown !== null && !retryCountdown.expired ? retryCountdown.seconds : null;

  useEffect(() => {
    if (retryUntil !== null && retryCountdown?.expired) {
      setRetryUntil(null);
    }
  }, [retryCountdown?.expired, retryUntil]);

  useEffect(() => {
    if (!submitting && authError !== null && authError.kind !== 'rate-limited') {
      passphraseInputRef.current?.focus();
    }
  }, [authError, submitting]);

  const requiredError = validateRequiredText(password, 'Passphrase');
  const fieldError = shouldShowFieldError(touched, attempted, requiredError);
  const submitDisabled = submitting || retrySeconds !== null;

  const handleSubmit = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault();
    if (submitting || retrySeconds !== null) return;
    setAttempted(true);
    if (requiredError !== null) {
      passphraseInputRef.current?.focus();
      return;
    }

    setSubmitting(true);
    setAuthError(null);
    setRetryUntil(null);
    setNotice(null);
    try {
      await authApi.login(password);
      setPassword('');
      setTouched(false);
      setAttempted(false);
      onAuthenticated();
    } catch (err) {
      const classified = classifyLoginError(err);
      setAuthError(classified.error);
      if (classified.retryAfterSeconds !== null) {
        setRetryUntil(Date.now() + classified.retryAfterSeconds * 1000);
      }
    } finally {
      setSubmitting(false);
    }
  };

  // Compact (15.1): the required-passphrase message is a banner above the field, not inline text.
  const compactRequiredMessage = compact ? fieldError : null;
  const bannerMessage = loginBannerMessage(authError, notice, retrySeconds) ?? compactRequiredMessage;
  const showRateLimitCountdown = authError?.kind === 'rate-limited' && retrySeconds !== null;
  const networkFailed = authError?.kind === 'network';
  const buttonLabel = submitButtonLabel({
    submitting,
    rateLimitCountdownSeconds: showRateLimitCountdown ? retrySeconds : null,
    networkFailed,
  });

  return (
    <div
      data-slot="login-screen"
      className="flex min-h-(--app-viewport-height,100dvh) flex-col bg-background text-foreground"
    >
      <main
        id="main-content"
        tabIndex={-1}
        data-slot="auth-login-screen"
        className="flex flex-1 items-center justify-center overflow-y-auto pl-[max(1rem,env(safe-area-inset-left))] pr-[max(1rem,env(safe-area-inset-right))] pb-[max(1rem,env(safe-area-inset-bottom))] pt-[max(1rem,env(safe-area-inset-top))] outline-none touch-or-compact:items-start touch-or-compact:pt-12"
      >
        <h1 className="sr-only">Sign in to {APP_NAME}</h1>
        <form
          noValidate
          onSubmit={(event) => void handleSubmit(event)}
          className="my-auto w-full max-w-sm touch-or-compact:my-0"
        >
          <Card variant="responsive-outlined" className="w-full">
            <CardHeader className="gap-2 pb-3">
              <div className="flex items-start gap-3">
                <DirijenMark size={32} />
                <div className="min-w-0 space-y-1">
                  <CardTitle>{APP_NAME}</CardTitle>
                  <CardDescription className="type-caption">Sign in to access sessions</CardDescription>
                </div>
              </div>
            </CardHeader>
            <CardContent className="space-y-3">
              {bannerMessage === null ? null : (
                <Alert id="login-banner-error" variant="destructive" size="feedback">
                  <WarningCircle size={15} aria-hidden="true" />
                  <AlertDescription>{bannerMessage}</AlertDescription>
                </Alert>
              )}
              <Field
                label="Passphrase"
                htmlFor="dirijen-passphrase"
                required
                error={compact ? null : fieldError}
              >
                <PassphraseInput
                  inputRef={passphraseInputRef}
                  value={password}
                  disabled={submitting}
                  reveal={reveal}
                  invalid={
                    (authError !== null && authError.kind === 'invalid') || compactRequiredMessage !== null
                  }
                  describedBy={bannerMessage !== null ? 'login-banner-error' : undefined}
                  onChange={(next) => {
                    setPassword(next);
                    if (authError !== null && authError.kind !== 'rate-limited') setAuthError(null);
                  }}
                  onBlur={() => setTouched(true)}
                  onToggleReveal={() => setReveal((prev) => !prev)}
                />
              </Field>
            </CardContent>
            <CardFooter>
              <Button
                type="submit"
                size="sm"
                responsiveTouch
                loading={submitting}
                disabled={submitDisabled}
                className="w-full"
              >
                {networkFailed ? null : (
                  <SignIn size={15} aria-hidden="true" className="max-compact:hidden" />
                )}
                <span>{buttonLabel}</span>
              </Button>
            </CardFooter>
          </Card>
        </form>
      </main>
    </div>
  );
}
