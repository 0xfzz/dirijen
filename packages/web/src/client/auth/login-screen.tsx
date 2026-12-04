import { Eye, EyeSlash, LockKey, SignIn, WarningCircle } from '@phosphor-icons/react';
import { type FormEvent, useState } from 'react';
import { Field } from '@/components/field.tsx';
import { IconButton } from '@/components/icon-button.tsx';
import { Alert, AlertDescription } from '@/components/ui/alert.tsx';
import { Button } from '@/components/ui/button.tsx';
import {
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from '@/components/ui/card.tsx';
import { Input } from '@/components/ui/input.tsx';
import type { AuthApi } from '@/lib/api.ts';
import { WireError } from '@/lib/http-transport.ts';

interface LoginScreenProps {
  authApi: AuthApi;
  sessionExpired?: boolean;
  onAuthenticated: () => void;
}

/**
 * Full-screen passphrase gate shown before mounting the workspace shell or
 * opening `/api/events`. Issues short-lived access JWTs + rotating HttpOnly
 * refresh cookies on sign-in.
 */
export function LoginScreen({ authApi, sessionExpired = false, onAuthenticated }: LoginScreenProps) {
  const [password, setPassword] = useState('');
  const [reveal, setReveal] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(
    sessionExpired ? 'Your session expired or was revoked. Sign in again to continue.' : null,
  );

  const handleSubmit = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault();
    if (submitting) return;
    if (password.trim() === '') {
      setError('Passphrase is required.');
      return;
    }

    setSubmitting(true);
    setError(null);
    try {
      await authApi.login(password);
      setPassword('');
      onAuthenticated();
    } catch (err) {
      if (err instanceof WireError) {
        setError(err.hint ? `${err.message} (${err.hint})` : err.message);
      } else {
        setError(err instanceof Error ? err.message : 'Unable to sign in');
      }
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <main
      id="main-content"
      data-slot="auth-login-screen"
      className="flex min-h-(--app-viewport-height,100dvh) items-center justify-center bg-background p-4 text-foreground"
    >
      <Card className="w-full max-w-sm shadow-sm">
        <CardHeader className="gap-2 pb-3">
          <div className="flex items-center gap-2.5">
            <span className="inline-flex size-8 items-center justify-center rounded-lg border border-border bg-muted text-foreground">
              <LockKey size={16} aria-hidden="true" />
            </span>
            <div className="min-w-0">
              <CardTitle className="text-ui-lg font-semibold tracking-tight">Dirijen</CardTitle>
              <CardDescription className="text-ui-xs">Sign in to access sessions</CardDescription>
            </div>
          </div>
        </CardHeader>
        <form onSubmit={(event) => void handleSubmit(event)}>
          <CardContent className="space-y-3">
            {error === null ? null : (
              <Alert variant={sessionExpired && error.startsWith('Your session') ? 'warning' : 'destructive'}>
                <WarningCircle size={16} aria-hidden="true" />
                <AlertDescription>{error}</AlertDescription>
              </Alert>
            )}
            <Field label="Passphrase" htmlFor="dirijen-passphrase">
              <div id="dirijen-passphrase-field" className="relative flex items-center">
                <Input
                  id="dirijen-passphrase"
                  type={reveal ? 'text' : 'password'}
                  autoComplete="current-password"
                  autoFocus
                  disabled={submitting}
                  value={password}
                  onChange={(event) => setPassword(event.target.value)}
                  placeholder="Enter server passphrase"
                  className="pr-9"
                />
                <IconButton
                  label={reveal ? 'Hide passphrase' : 'Show passphrase'}
                  size="icon-sm"
                  type="button"
                  onClick={() => setReveal((prev) => !prev)}
                  className="absolute right-1 text-muted-foreground hover:text-foreground"
                >
                  {reveal ? <EyeSlash size={15} aria-hidden="true" /> : <Eye size={15} aria-hidden="true" />}
                </IconButton>
              </div>
            </Field>
          </CardContent>
          <CardFooter className="pt-2">
            <Button type="submit" disabled={submitting} className="w-full gap-2">
              <SignIn size={15} aria-hidden="true" />
              <span>{submitting ? 'Signing in…' : 'Sign in'}</span>
            </Button>
          </CardFooter>
        </form>
      </Card>
    </main>
  );
}
