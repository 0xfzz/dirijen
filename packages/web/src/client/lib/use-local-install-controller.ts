import { describeError } from '@dirijen/web-sdk/client';
import { useCallback, useState } from 'react';
import { shouldShowFieldError, validateRequiredText } from './form-validation.ts';

export interface LocalInstallControllerOptions<TPreview> {
  /** Human label used in the required-field message (e.g. `'Harness path or package'`). */
  readonly pathLabel: string;
  readonly onClearError: () => void;
  readonly onError: (message: string) => void;
  readonly onPreview: (source: string, overwrite: boolean) => Promise<TPreview>;
  /** Perform install and return a success toast message (after refreshing host lists). */
  readonly onInstall: (source: string, overwrite: boolean) => Promise<string>;
  readonly onSuccessToast: (message: string) => void;
}

/**
 * Shared local install / preview draft controller used by both `usePluginsManager`
 * and `useHarnessesManager`.
 */
export function useLocalInstallController<TPreview>(options: LocalInstallControllerOptions<TPreview>) {
  const { pathLabel, onClearError, onError, onPreview, onInstall, onSuccessToast } = options;
  const [installPath, setInstallPath] = useState('');
  const [installTouched, setInstallTouched] = useState(false);
  const [installAttempted, setInstallAttempted] = useState(false);
  const [overwriteInstall, setOverwriteInstall] = useState(false);
  const [preview, setPreview] = useState<TPreview | null>(null);
  const [previewing, setPreviewing] = useState(false);
  const [installing, setInstalling] = useState(false);

  const rawInstallError = validateRequiredText(installPath, pathLabel);
  const installError = shouldShowFieldError(installTouched, installAttempted, rawInstallError);

  const updateInstallPath = useCallback((value: string): void => {
    setInstallPath(value);
    setPreview(null);
  }, []);

  const runInstall = useCallback(
    async (previewOnly: boolean, onMissingPath?: () => void): Promise<void> => {
      setInstallAttempted(true);
      const source = installPath.trim();
      if (source === '') {
        onMissingPath?.();
        return;
      }
      onClearError();
      if (previewOnly) {
        setPreviewing(true);
        try {
          setPreview(await onPreview(source, overwriteInstall));
        } catch (err) {
          setPreview(null);
          onError(describeError(err));
        } finally {
          setPreviewing(false);
        }
        return;
      }
      setInstalling(true);
      try {
        const message = await onInstall(source, overwriteInstall);
        setPreview(null);
        setInstallPath('');
        setInstallTouched(false);
        setInstallAttempted(false);
        setOverwriteInstall(false);
        onSuccessToast(message);
      } catch (err) {
        onError(describeError(err));
      } finally {
        setInstalling(false);
      }
    },
    [installPath, overwriteInstall, onClearError, onError, onInstall, onPreview, onSuccessToast],
  );

  const reset = useCallback((): void => {
    setPreview(null);
    setInstallPath('');
    setInstallTouched(false);
    setInstallAttempted(false);
    setOverwriteInstall(false);
    onClearError();
  }, [onClearError]);

  return {
    installPath,
    installTouched,
    installError,
    overwriteInstall,
    preview,
    previewing,
    installing,
    updateInstallPath,
    setInstallTouched,
    setOverwriteInstall,
    setPreview,
    reset,
    runInstall,
  };
}
