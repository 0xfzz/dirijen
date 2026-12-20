import { errorMessage } from '@dirijen/web-sdk';
import type { AuthApi } from '@dirijen/web-sdk/client';
import { WireError } from '@dirijen/web-sdk/client';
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
  Field,
  IconButton,
  Input,
  useFieldControl,
} from '@dirijen/web-sdk/ui';
import { Eye, EyeSlash, LockKey, SignIn, WarningCircle } from '@phosphor-icons/react';
import { type FormEvent, type RefObject, useEffect, useRef, useState } from 'react';
import { shouldShowFieldError, validateRequiredText } from '../lib/form-validation.ts';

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
    <div
      id="dirijen-passphrase-field"
      className="flex items-center rounded-lg border border-control-border bg-control pr-1 transition-[color,background-color,border-color,box-shadow] duration-(--duration-fast) ease-(--ease-standard) hover:border-control-border-hover hover:bg-control-hover has-[[aria-invalid=true]]:border-destructive has-[[aria-invalid=true]]:focus-within:ring-destructive/20 focus-within:border-ring focus-within:bg-control-hover focus-within:ring-3 focus-within:ring-ring/20"
    >
      <Input
        ref={inputRef}
        {...fieldProps}
        variant="bare"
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
        className="min-w-0 flex-1 px-3"
      />
      <IconButton
        label={reveal ? 'Hide passphrase' : 'Show passphrase'}
        size="icon-sm"
        type="button"
        aria-pressed={reveal}
        disabled={disabled}
        onClick={onToggleReveal}
        className="size-7 shrink-0 touch-or-compact:size-9 text-muted-foreground hover:text-foreground"
      >
        {reveal ? <EyeSlash size={15} aria-hidden="true" /> : <Eye size={15} aria-hidden="true" />}
      </IconButton>
    </div>
  );
}

/**
 * Full-screen passphrase gate shown before mounting the workspace shell or
 * opening `/api/events`. Issues short-lived access JWTs + rotating HttpOnly
 * refresh cookies on sign-in.
 */
export function LoginScreen({ authApi, sessionExpired = false, onAuthenticated }: LoginScreenProps) {
  const passphraseInputRef = useRef<HTMLInputElement>(null);
  const [password, setPassword] = useState('');
  const [reveal, setReveal] = useState(false);
  const [touched, setTouched] = useState(false);
  const [attempted, setAttempted] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(
    sessionExpired ? 'Your session expired or was revoked. Sign in again to continue.' : null,
  );

  useEffect(() => {
    if (!submitting && authError !== null) {
      passphraseInputRef.current?.focus();
    }
  }, [authError, submitting]);

  const requiredError = validateRequiredText(password, 'Passphrase');
  const fieldError = shouldShowFieldError(touched, attempted, requiredError);

  const handleSubmit = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault();
    if (submitting) return;
    setAttempted(true);
    if (requiredError !== null) {
      passphraseInputRef.current?.focus();
      return;
    }

    setSubmitting(true);
    setAuthError(null);
    setNotice(null);
    try {
      await authApi.login(password);
      setPassword('');
      setTouched(false);
      setAttempted(false);
      onAuthenticated();
    } catch (err) {
      if (err instanceof WireError) {
        setAuthError(err.hint ? `${err.message} (${err.hint})` : err.message);
      } else {
        setAuthError(errorMessage(err, 'Unable to sign in'));
      }
    } finally {
      setSubmitting(false);
    }
  };

  const bannerMessage = authError ?? notice;
  const bannerVariant = authError !== null ? 'destructive' : 'warning';

  return (
    <div
      data-slot="login-screen"
      className="flex min-h-(--app-viewport-height,100dvh) flex-col bg-background text-foreground"
    >
      <main
        id="main-content"
        data-slot="auth-login-screen"
        className="flex flex-1 items-center justify-center overflow-y-auto pl-[max(1rem,env(safe-area-inset-left))] pr-[max(1rem,env(safe-area-inset-right))] pb-[max(1rem,env(safe-area-inset-bottom))] pt-[max(1rem,env(safe-area-inset-top))]"
      >
        <h1 className="sr-only">Sign in to Dirijen</h1>
        <form noValidate onSubmit={(event) => void handleSubmit(event)} className="my-auto w-full max-w-sm">
          <Card variant="outlined" className="w-full">
            <CardHeader className="gap-2 pb-3">
              <div className="flex items-center gap-2.5">
                <span className="inline-flex size-8 items-center justify-center rounded-lg bg-muted text-foreground">
                  <LockKey size={16} aria-hidden="true" />
                </span>
                <div className="min-w-0">
                  <CardTitle className="text-ui-lg font-semibold tracking-tight">Dirijen</CardTitle>
                  <CardDescription className="text-ui-xs">Sign in to access sessions</CardDescription>
                </div>
              </div>
            </CardHeader>
            <CardContent className="space-y-3">
              {bannerMessage === null ? null : (
                <Alert id="login-banner-error" variant={bannerVariant}>
                  <WarningCircle size={16} aria-hidden="true" />
                  <AlertDescription>{bannerMessage}</AlertDescription>
                </Alert>
              )}
              <Field label="Passphrase" htmlFor="dirijen-passphrase" required error={fieldError}>
                <PassphraseInput
                  inputRef={passphraseInputRef}
                  value={password}
                  disabled={submitting}
                  reveal={reveal}
                  invalid={authError !== null}
                  describedBy={bannerMessage !== null ? 'login-banner-error' : undefined}
                  onChange={(next) => {
                    setPassword(next);
                    if (authError !== null) setAuthError(null);
                  }}
                  onBlur={() => setTouched(true)}
                  onToggleReveal={() => setReveal((prev) => !prev)}
                />
              </Field>
            </CardContent>
            <CardFooter className="pt-2">
              <Button type="submit" disabled={submitting} className="w-full gap-2">
                <SignIn size={15} aria-hidden="true" />
                <span>{submitting ? 'Signing in…' : 'Sign in'}</span>
              </Button>
            </CardFooter>
          </Card>
        </form>
      </main>
    </div>
  );
}
