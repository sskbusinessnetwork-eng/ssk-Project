const CHUNK_RELOAD_STORAGE_KEY = 'ssk_chunk_recovery_reload_at';
const CHUNK_RELOAD_COOLDOWN_MS = 15_000;

export function isDynamicImportError(error: unknown): boolean {
  if (!error) return false;
  const message =
    typeof error === 'string'
      ? error
      : (error as { message?: string; name?: string })?.message ||
        (error as { name?: string })?.name ||
        String(error);

  const normalized = message.toLowerCase();
  return (
    normalized.includes('failed to fetch dynamically imported module') ||
    normalized.includes('importing a module script failed') ||
    normalized.includes('error loading dynamically imported module') ||
    normalized.includes('loading chunk') ||
    normalized.includes('loading css chunk') ||
    normalized.includes('unable to preload css') ||
    normalized.includes('chunkloaderror') ||
    normalized.includes('failed to fetch') ||
    normalized.includes('networkerror when attempting to fetch resource')
  );
}

export function attemptChunkRecoveryReload(now = Date.now()): boolean {
  if (typeof window === 'undefined') return false;

  try {
    const rawLast = window.sessionStorage?.getItem(CHUNK_RELOAD_STORAGE_KEY);
    const lastReloadAt = rawLast ? Number(rawLast) : 0;
    if (Number.isFinite(lastReloadAt) && lastReloadAt > 0 && now - lastReloadAt < CHUNK_RELOAD_COOLDOWN_MS) {
      return false;
    }
    window.sessionStorage?.setItem(CHUNK_RELOAD_STORAGE_KEY, String(now));
  } catch {
    // Proceed even if sessionStorage is unavailable
  }

  window.location.reload();
  return true;
}

export interface RetryModuleOptions {
  retries?: number;
  retryDelayMs?: number;
  onExhausted?: (error: unknown) => boolean | void;
}

function waitMs(ms: number): Promise<void> {
  if (ms <= 0) return Promise.resolve();
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export async function loadModuleWithRetry<T>(
  loader: () => Promise<T>,
  options: RetryModuleOptions = {}
): Promise<T> {
  const retries = options.retries ?? 2;
  const retryDelayMs = options.retryDelayMs ?? 180;

  let lastError: unknown;
  for (let attempt = 0; attempt <= retries; attempt++) {
    try {
      return await loader();
    } catch (error) {
      lastError = error;
      const shouldRetry = attempt < retries && isDynamicImportError(error);
      if (!shouldRetry) {
        break;
      }
      await waitMs(retryDelayMs * (attempt + 1));
    }
  }

  if (isDynamicImportError(lastError) && options.onExhausted) {
    const recoveredViaReload = options.onExhausted(lastError);
    if (recoveredViaReload) {
      return new Promise<T>(() => {});
    }
  }

  throw lastError;
}
