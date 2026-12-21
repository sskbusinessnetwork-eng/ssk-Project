import { dedupePhoneNumbers, normalizePickedPhoneNumber } from '../utils/phoneUtils';

export interface PickedContact {
  phone: string;
  name?: string;
}

export interface ParsedVCardContact {
  name: string;
  phones: string[];
}

export type ContactPickerUnavailableReason =
  | 'unsupported'
  | 'iframe_blocked'
  | 'permission_denied'
  | 'blocked';

export interface ContactPickerRuntimeInfo {
  isInIframe: boolean;
  isSecureContext: boolean;
  userAgent: string;
  isAndroid: boolean;
  isIOS: boolean;
  isWebView: boolean;
  hasWebContactPicker: boolean;
}

export interface ContactPickerEnvironment {
  windowObj?: any;
  navigatorObj?: any;
}

export type ContactResolutionResult =
  | { status: 'selected'; contact: PickedContact; source: 'web' }
  | { status: 'multiple_numbers'; name: string; phones: string[]; source: 'web' }
  | { status: 'no_phone'; name?: string; source: 'web' }
  | { status: 'cancelled'; source: 'web' }
  | {
      status: 'unavailable';
      reason: ContactPickerUnavailableReason;
      errorName?: string;
      runtime: ContactPickerRuntimeInfo;
    };

function logContactPickerDiag(
  level: 'info' | 'warn' | 'error',
  event: string,
  details?: Record<string, unknown>
): void {
  if (typeof console === 'undefined') return;
  const logger =
    level === 'error'
      ? console.error
      : level === 'warn'
        ? console.warn
        : console.info;
  if (typeof logger === 'function') {
    logger(`[ContactPicker] ${event}`, details ?? {});
  }
}

function unescapeVCardValue(value: string): string {
  return value
    .replace(/\\n/gi, ' ')
    .replace(/\\,/g, ',')
    .replace(/\\;/g, ';')
    .replace(/\\\\/g, '\\')
    .trim();
}

function decodeQuotedPrintable(input: string): string {
  try {
    const cleaned = input.replace(/=\r?\n/g, '');
    const bytes: number[] = [];
    for (let i = 0; i < cleaned.length; i++) {
      if (cleaned[i] === '=' && /^[0-9A-Fa-f]{2}$/.test(cleaned.slice(i + 1, i + 3))) {
        bytes.push(parseInt(cleaned.slice(i + 1, i + 3), 16));
        i += 2;
      } else {
        bytes.push(cleaned.charCodeAt(i));
      }
    }
    return new TextDecoder('utf-8').decode(new Uint8Array(bytes));
  } catch {
    return input;
  }
}

/**
 * Parses .vcf (vCard 2.1 / 3.0 / 4.0) text into normalized, deduplicated contacts.
 * Preserves international country codes (+91, +1, etc.) and ignores invalid entries.
 */
export function parseVCardContacts(vcfText: string): ParsedVCardContact[] {
  if (!vcfText || typeof vcfText !== 'string') return [];

  // Remove UTF-8 BOM and normalize line endings
  const cleanText = vcfText
    .replace(/^\uFEFF/, '')
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n');

  // Join Quoted-Printable soft line breaks (=<newline>) before standard RFC folding
  const qpUnfolded = cleanText.replace(/=\n(?![A-Z0-9.-]+[:;])/gi, '');
  // Unfold RFC 6350/2426 folded lines (newline followed by space or tab)
  const unfolded = qpUnfolded.replace(/\n[ \t]/g, '');

  const blocks = unfolded.split(/BEGIN:VCARD/i).slice(1);
  const rawContacts: ParsedVCardContact[] = [];

  for (const block of blocks) {
    const endIdx = block.search(/END:VCARD/i);
    const body = endIdx >= 0 ? block.slice(0, endIdx) : block;
    const lines = body
      .split('\n')
      .map((l) => l.trim())
      .filter(Boolean);

    let fullName = '';
    let fallbackName = '';
    const candidatePhones: string[] = [];

    for (const line of lines) {
      const colonIdx = line.indexOf(':');
      if (colonIdx === -1) continue;

      const left = line.slice(0, colonIdx).toUpperCase();
      let right = line.slice(colonIdx + 1).trim();

      if (left.includes('QUOTED-PRINTABLE')) {
        right = decodeQuotedPrintable(right);
      }

      const propName = left.split(';')[0].replace(/^ITEM\d+\./, '');

      if (propName === 'FN' && right) {
        fullName = unescapeVCardValue(right);
      } else if (propName === 'N' && right && !fallbackName) {
        const parts = right
          .split(';')
          .map((p) => unescapeVCardValue(p))
          .filter(Boolean);
        if (parts.length > 0) {
          fallbackName = parts.length >= 2 ? `${parts[1]} ${parts[0]}`.trim() : parts[0];
        }
      } else if (propName === 'TEL' && right) {
        const normalized = normalizePickedPhoneNumber(right);
        if (normalized) {
          candidatePhones.push(normalized);
        }
      }
    }

    const phones = dedupePhoneNumbers(candidatePhones);
    if (phones.length > 0) {
      rawContacts.push({
        name: (fullName || fallbackName || 'Contact').trim(),
        phones
      });
    }
  }

  // Deduplicate duplicate contacts inside the same .vcf (matching name + overlapping phone)
  const merged: ParsedVCardContact[] = [];
  for (const entry of rawContacts) {
    const entryNameKey = entry.name.toLowerCase().trim();
    const existing = merged.find((m) => {
      if (m.name.toLowerCase().trim() !== entryNameKey) return false;
      return m.phones.some((p1) => entry.phones.some((p2) => p1 === p2 || p1.slice(-10) === p2.slice(-10)));
    });

    if (existing) {
      existing.phones = dedupePhoneNumbers([...existing.phones, ...entry.phones]);
    } else {
      merged.push({ ...entry, phones: [...entry.phones] });
    }
  }

  return merged;
}

export function extractRawPhoneValue(rawTelItem: any): string {
  if (rawTelItem === null || rawTelItem === undefined) return '';
  if (typeof rawTelItem === 'string' || typeof rawTelItem === 'number') {
    return String(rawTelItem).trim();
  }
  if (typeof rawTelItem === 'object') {
    return String(
      rawTelItem.value ||
        rawTelItem.number ||
        rawTelItem.phoneNumber ||
        rawTelItem.phone ||
        rawTelItem.tel ||
        ''
    ).trim();
  }
  return String(rawTelItem).trim();
}

export function detectContactPickerRuntime(env?: ContactPickerEnvironment): ContactPickerRuntimeInfo {
  const win = env?.windowObj ?? (typeof window !== 'undefined' ? (window as any) : undefined);
  const nav = env?.navigatorObj ?? (typeof navigator !== 'undefined' ? (navigator as any) : undefined);

  let isInIframe = false;
  if (win) {
    try {
      isInIframe = Boolean(win.self !== win.top);
    } catch {
      isInIframe = true;
    }
  }

  const isSecureContext = Boolean(win ? win.isSecureContext ?? true : true);
  const userAgent = String(nav?.userAgent || '');
  const isAndroid = /Android/i.test(userAgent);
  const isIOS =
    /iPad|iPhone|iPod/i.test(userAgent) ||
    (userAgent.includes('Macintosh') && Number(nav?.maxTouchPoints || 0) > 1);

  const isWebView =
    /; wv\)/i.test(userAgent) ||
    /\bwv\b/i.test(userAgent) ||
    /FBAN|FBAV|Instagram|Line\/|MicroMessenger|MiuiBrowser.*wv|HeyTapBrowser.*wv|VivoBrowser.*wv/i.test(
      userAgent
    );

  const hasWebContactPicker = Boolean(
    nav && 'contacts' in nav && nav.contacts && typeof nav.contacts.select === 'function'
  );

  return {
    isInIframe,
    isSecureContext,
    userAgent,
    isAndroid,
    isIOS,
    isWebView,
    hasWebContactPicker
  };
}

let cachedWebContactProperties: string[] | null = null;
let cachedPropertiesPromise: Promise<string[] | null> | null = null;

/**
 * Resets cached `navigator.contacts.getProperties()` state (primarily for tests).
 */
export function clearContactPickerPropertiesCache(): void {
  cachedWebContactProperties = null;
  cachedPropertiesPromise = null;
}

/**
 * Lazily queries and caches `navigator.contacts.getProperties()` outside click handlers
 * so calling `navigator.contacts.select()` stays 100% synchronous during user activation.
 */
export function primeContactPickerCapabilities(
  env?: ContactPickerEnvironment
): Promise<string[] | null> {
  const nav = env?.navigatorObj ?? (typeof navigator !== 'undefined' ? (navigator as any) : undefined);
  if (!nav || !('contacts' in nav) || !nav.contacts || typeof nav.contacts.getProperties !== 'function') {
    return Promise.resolve(null);
  }
  if (!env && cachedWebContactProperties !== null) {
    return Promise.resolve(cachedWebContactProperties);
  }
  if (!env && cachedPropertiesPromise) {
    return cachedPropertiesPromise;
  }

  const lookupPromise = Promise.resolve()
    .then(() => nav.contacts.getProperties())
    .then((props: any) => {
      const normalized = Array.isArray(props)
        ? props.map((p) => String(p || '').toLowerCase().trim()).filter(Boolean)
        : null;
      if (normalized && normalized.length > 0) {
        cachedWebContactProperties = normalized;
      }
      logContactPickerDiag('info', 'supported_properties', {
        properties: normalized,
        cached: Boolean(normalized && normalized.length > 0)
      });
      return normalized;
    })
    .catch((err: any) => {
      logContactPickerDiag('warn', 'supported_properties_error', {
        errorName: err?.name || undefined,
        errorMessage: err?.message || String(err)
      });
      return null;
    });

  if (!env) {
    cachedPropertiesPromise = lookupPromise;
  }
  return lookupPromise;
}

/**
 * Web-only native device contact picker using the standard Web Contact Picker API:
 *   navigator.contacts.select(['name', 'tel'], { multiple: false })
 *
 * - Runs synchronously inside the user's click gesture (zero prior awaits/delays).
 * - Web-only implementation using standard browser APIs only.
 * - Never redirects to Google Contacts or any cloud phonebook.
 * - Never uploads or stores the user's contact list.
 */
export async function resolveContactSelection(options?: {
  env?: ContactPickerEnvironment;
}): Promise<ContactResolutionResult> {
  const env = options?.env;
  const win = env?.windowObj ?? (typeof window !== 'undefined' ? (window as any) : undefined);
  const nav = env?.navigatorObj ?? (typeof navigator !== 'undefined' ? (navigator as any) : undefined);
  const runtime = detectContactPickerRuntime(env);
  const userActivationIsActive =
    typeof nav?.userActivation?.isActive === 'boolean' ? nav.userActivation.isActive : null;

  logContactPickerDiag('info', 'resolve_start', {
    isAndroid: runtime.isAndroid,
    isIOS: runtime.isIOS,
    isWebView: runtime.isWebView,
    isInIframe: runtime.isInIframe,
    isSecureContext: runtime.isSecureContext,
    origin: win?.location?.origin || null,
    protocol: win?.location?.protocol || null,
    isContactsInNavigator: Boolean(nav && 'contacts' in nav),
    hasGetProperties: Boolean(nav?.contacts && typeof nav.contacts.getProperties === 'function'),
    hasWebContactPicker: runtime.hasWebContactPicker,
    userActivationIsActive,
    cachedProperties: cachedWebContactProperties,
    userAgent: runtime.userAgent
  });

  // Web Contact Picker API is explicitly forbidden inside embedded iframes (e.g., AI Studio preview iframe)
  if (runtime.isInIframe) {
    logContactPickerDiag('warn', 'iframe_blocked', {
      hasWebContactPicker: runtime.hasWebContactPicker,
      isAndroid: runtime.isAndroid,
      isIOS: runtime.isIOS,
      origin: win?.location?.origin || null
    });
    return {
      status: 'unavailable',
      reason: 'iframe_blocked',
      runtime
    };
  }

  if (!runtime.hasWebContactPicker) {
    logContactPickerDiag('warn', 'web_api_unavailable', {
      reason: 'unsupported',
      isAndroid: runtime.isAndroid,
      isIOS: runtime.isIOS,
      isWebView: runtime.isWebView
    });
    return {
      status: 'unavailable',
      reason: 'unsupported',
      runtime
    };
  }

  // Explicit HTTPS secure-context check before invoking Contact Picker API
  if (!runtime.isSecureContext) {
    logContactPickerDiag('warn', 'insecure_context_blocked', {
      reason: 'blocked',
      errorName: 'SecurityError',
      protocol: win?.location?.protocol || null
    });
    return {
      status: 'unavailable',
      reason: 'blocked',
      errorName: 'SecurityError',
      runtime
    };
  }

  // Read cached properties synchronously (never await before select() to preserve user activation).
  // Only short-circuit when getProperties() returned a non-empty array without 'tel'.
  const knownProps = cachedWebContactProperties;
  if (knownProps && knownProps.length > 0 && !knownProps.includes('tel')) {
    logContactPickerDiag('warn', 'tel_property_unsupported', {
      cachedProperties: knownProps
    });
    return {
      status: 'unavailable',
      reason: 'unsupported',
      runtime
    };
  }
  const initialProps: string[] =
    knownProps && knownProps.length > 0 && !knownProps.includes('name') ? ['tel'] : ['name', 'tel'];

  try {
    // Call navigator.contacts.select() synchronously with zero prior awaits
    logContactPickerDiag('info', 'web_select_called', {
      props: initialProps,
      multiple: false,
      userActivationIsActive
    });
    let contacts: any[] | null = null;
    try {
      contacts = await nav.contacts.select(initialProps, { multiple: false });
    } catch (propErr: any) {
      const errName = String(propErr?.name || '');
      logContactPickerDiag('warn', 'web_select_initial_error', {
        props: initialProps,
        errorName: errName || undefined,
        errorMessage: propErr?.message || String(propErr)
      });
      const canRetryTelOnly =
        errName === 'TypeError' || errName === 'NotSupportedError' || errName === 'InvalidAccessError';

      if (canRetryTelOnly) {
        if (initialProps.includes('name')) {
          try {
            logContactPickerDiag('info', 'web_select_retry', {
              props: ['tel'],
              multiple: false
            });
            contacts = await nav.contacts.select(['tel'], { multiple: false });
          } catch (telErr: any) {
            if (String(telErr?.name || '') === 'TypeError') {
              logContactPickerDiag('info', 'web_select_retry_no_options', {
                props: ['tel']
              });
              contacts = await nav.contacts.select(['tel']);
            } else {
              throw telErr;
            }
          }
        } else if (errName === 'TypeError') {
          logContactPickerDiag('info', 'web_select_retry_no_options', {
            props: ['tel']
          });
          contacts = await nav.contacts.select(['tel']);
        } else {
          throw propErr;
        }
      } else {
        throw propErr;
      }
    }

    const contactList = Array.isArray(contacts) ? contacts : contacts ? [contacts] : [];
    if (contactList.length === 0) {
      logContactPickerDiag('info', 'web_select_result', { status: 'cancelled', contactCount: 0 });
      return { status: 'cancelled', source: 'web' };
    }

    const contact = contactList[0];
    const rawName =
      Array.isArray(contact?.name) && contact.name.length > 0
        ? String(contact.name[0] || '').trim()
        : typeof contact?.name === 'string'
          ? contact.name.trim()
          : undefined;

    const telList = Array.isArray(contact?.tel)
      ? contact.tel
      : contact?.tel
        ? [contact.tel]
        : [];

    const phones = dedupePhoneNumbers(telList.map(extractRawPhoneValue));

    if (phones.length === 0) {
      logContactPickerDiag('info', 'web_select_result', {
        status: 'no_phone',
        contactCount: contactList.length,
        hasName: Boolean(rawName)
      });
      return { status: 'no_phone', name: rawName, source: 'web' };
    }

    if (phones.length === 1) {
      logContactPickerDiag('info', 'web_select_result', {
        status: 'selected',
        phoneCount: 1,
        hasName: Boolean(rawName)
      });
      return {
        status: 'selected',
        contact: { phone: phones[0], name: rawName },
        source: 'web'
      };
    }

    logContactPickerDiag('info', 'web_select_result', {
      status: 'multiple_numbers',
      phoneCount: phones.length,
      hasName: Boolean(rawName)
    });
    return {
      status: 'multiple_numbers',
      name: rawName || 'Contact',
      phones,
      source: 'web'
    };
  } catch (err: any) {
    const errName = String(err?.name || '');
    logContactPickerDiag(errName === 'AbortError' ? 'info' : 'error', 'web_select_error', {
      errorName: errName || undefined,
      errorCode: err?.code || undefined,
      errorMessage: err?.message || String(err),
      isInIframe: runtime.isInIframe,
      isSecureContext: runtime.isSecureContext
    });

    if (errName === 'AbortError') {
      return { status: 'cancelled', source: 'web' };
    }

    if (errName === 'NotAllowedError') {
      return {
        status: 'unavailable',
        reason: runtime.isInIframe ? 'iframe_blocked' : 'permission_denied',
        errorName: errName,
        runtime
      };
    }

    if (errName === 'SecurityError' || errName === 'InvalidStateError') {
      return {
        status: 'unavailable',
        reason: runtime.isInIframe ? 'iframe_blocked' : 'blocked',
        errorName: errName,
        runtime
      };
    }

    return {
      status: 'unavailable',
      reason: runtime.isInIframe ? 'iframe_blocked' : 'blocked',
      errorName: errName || 'ContactPickerError',
      runtime
    };
  }
}
