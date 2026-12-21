import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  normalizePickedPhoneNumber,
  dedupePhoneNumbers,
  normalizePhoneDigits
} from '../src/utils/phoneUtils.js';
import {
  clearContactPickerPropertiesCache,
  detectContactPickerRuntime,
  parseVCardContacts,
  primeContactPickerCapabilities,
  resolveContactSelection
} from '../src/services/contactPickerService.js';

function createTopWindow(extra: Record<string, any> = {}) {
  const win: any = {
    isSecureContext: true,
    ...extra
  };
  win.self = win;
  if (!('top' in extra)) {
    win.top = win;
  }
  return win;
}

// 1. Web Contact Picker API supported: invokes select() synchronously on click, preserves country codes
test('1. Web Contact Picker API supported: invokes select() synchronously on click, preserves country codes, cleans formatting', async () => {
  const win = createTopWindow();
  let selectCalledSynchronously = false;
  const nav = {
    userAgent:
      'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Mobile Safari/537.36',
    contacts: {
      select: async (props: string[], opts?: any) => {
        selectCalledSynchronously = true;
        assert.deepEqual(props, ['name', 'tel']);
        assert.deepEqual(opts, { multiple: false });
        return [
          {
            name: ['  Ramesh Sharma  '],
            tel: ['+91 (987) 654-3210']
          }
        ];
      }
    }
  };

  const pendingPromise = resolveContactSelection({ env: { windowObj: win, navigatorObj: nav } });
  assert.equal(selectCalledSynchronously, true, 'select() must execute synchronously to preserve user gesture activation');

  const result = await pendingPromise;
  assert.equal(result.status, 'selected');
  if (result.status === 'selected') {
    assert.equal(result.source, 'web');
    assert.equal(result.contact.phone, '+919876543210');
    assert.equal(result.contact.name, 'Ramesh Sharma');
  }
});

test('1b. Web Contact Picker API retries with ["tel"] when partial Chromium/OEM throws TypeError/NotSupportedError on "name"', async () => {
  const win = createTopWindow();
  const requestedPropsHistory: string[][] = [];
  const nav = {
    userAgent: 'Mozilla/5.0 (Linux; Android 13; SM-S918B) SamsungBrowser/24.0 Chrome/117.0 Mobile Safari/537.36',
    contacts: {
      select: async (props: string[]) => {
        requestedPropsHistory.push(props);
        if (props.includes('name')) {
          throw Object.assign(new Error('name property unsupported'), { name: 'NotSupportedError' });
        }
        return [{ tel: ['tel:+1 (415) 555-0199;ext=42'] }];
      }
    }
  };

  const result = await resolveContactSelection({ env: { windowObj: win, navigatorObj: nav } });
  assert.equal(requestedPropsHistory.length, 2);
  assert.deepEqual(requestedPropsHistory[0], ['name', 'tel']);
  assert.deepEqual(requestedPropsHistory[1], ['tel']);
  assert.equal(result.status, 'selected');
  if (result.status === 'selected') {
    assert.equal(result.contact.phone, '+14155550199');
  }
});

// 2. Contact picker unsupported on top-level iOS Safari, desktop, and bare WebView
test('2. Contact picker unsupported: triggers unsupported fallback cleanly on iOS Safari / desktop / bare WebView', async () => {
  const iosWin = createTopWindow();
  const iosNav = {
    userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148 Safari/604.1'
  };
  const iosRes = await resolveContactSelection({ env: { windowObj: iosWin, navigatorObj: iosNav } });
  assert.equal(iosRes.status, 'unavailable');
  if (iosRes.status === 'unavailable') {
    assert.equal(iosRes.reason, 'unsupported');
    assert.equal(iosRes.runtime.isIOS, true);
    assert.equal(iosRes.runtime.hasWebContactPicker, false);
  }

  // Desktop Chrome
  const desktopWin = createTopWindow();
  const desktopNav = {
    userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/126.0.0.0 Safari/537.36'
  };
  const desktopRes = await resolveContactSelection({ env: { windowObj: desktopWin, navigatorObj: desktopNav } });
  assert.equal(desktopRes.status, 'unavailable');
  if (desktopRes.status === 'unavailable') {
    assert.equal(desktopRes.reason, 'unsupported');
    assert.equal(desktopRes.runtime.isAndroid, false);
    assert.equal(desktopRes.runtime.isIOS, false);
    assert.equal(desktopRes.runtime.hasWebContactPicker, false);
  }

  // Android System WebView without Contact Picker API
  const wvWin = createTopWindow();
  const wvNav = {
    userAgent:
      'Mozilla/5.0 (Linux; Android 13; Redmi Note 12; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/120.0.0.0 Mobile Safari/537.36'
  };
  const wvRes = await resolveContactSelection({ env: { windowObj: wvWin, navigatorObj: wvNav } });
  assert.equal(wvRes.status, 'unavailable');
  if (wvRes.status === 'unavailable') {
    assert.equal(wvRes.reason, 'unsupported');
    assert.equal(wvRes.runtime.isAndroid, true);
    assert.equal(wvRes.runtime.isWebView, true);
  }
});

// 3. Embedded / AI Studio preview iframe is blocked cleanly without calling select() or redirecting
test('3. Embedded iframe returns iframe_blocked without invoking navigator.contacts.select()', async () => {
  let selectCalled = false;
  const iframeWin = createTopWindow({ top: { differentFrame: true } });
  const androidNav = {
    userAgent: 'Mozilla/5.0 (Linux; Android 14; Pixel 8) Chrome/126.0.0.0 Mobile Safari/537.36',
    contacts: {
      select: async () => {
        selectCalled = true;
        return [];
      }
    }
  };

  const iframeRes = await resolveContactSelection({ env: { windowObj: iframeWin, navigatorObj: androidNav } });
  assert.equal(selectCalled, false);
  assert.equal(iframeRes.status, 'unavailable');
  if (iframeRes.status === 'unavailable') {
    assert.equal(iframeRes.reason, 'iframe_blocked');
    assert.equal(iframeRes.runtime.isInIframe, true);
  }

  // Desktop / iOS inside AI Studio preview iframe also shows iframe_blocked
  const iosIframeRes = await resolveContactSelection({
    env: {
      windowObj: iframeWin,
      navigatorObj: {
        userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148 Safari/604.1'
      }
    }
  });
  assert.equal(iosIframeRes.status, 'unavailable');
  if (iosIframeRes.status === 'unavailable') {
    assert.equal(iosIframeRes.reason, 'iframe_blocked');
    assert.equal(iosIframeRes.runtime.isIOS, true);
    assert.equal(iosIframeRes.runtime.isInIframe, true);
  }
});

// 4. Web-only implementation ignores any injected native APK / Capacitor / WebView bridges
test('4. Web-only implementation ignores AndroidContactPicker/Capacitor/Flutter globals and uses Web Contact Picker API directly', async () => {
  let nativeCalled = false;
  const win = createTopWindow({
    AndroidContactPicker: {
      pickContact: () => {
        nativeCalled = true;
      }
    },
    Capacitor: {
      Plugins: {
        Contacts: {
          pickContact: async () => {
            nativeCalled = true;
          }
        }
      }
    },
    flutter_inappwebview: {
      callHandler: async () => {
        nativeCalled = true;
      }
    }
  });
  const nav = {
    userAgent: 'Mozilla/5.0 (Linux; Android 14; Pixel 8) Chrome/126.0.0.0 Mobile Safari/537.36',
    contacts: {
      select: async (props: string[]) => {
        assert.deepEqual(props, ['name', 'tel']);
        return [{ name: ['Web Contact'], tel: ['+91 98201 12345'] }];
      }
    }
  };

  const res = await resolveContactSelection({ env: { windowObj: win, navigatorObj: nav } });
  assert.equal(nativeCalled, false, 'must never depend on or invoke native/APK bridges');
  assert.equal(res.status, 'selected');
  if (res.status === 'selected') {
    assert.equal(res.source, 'web');
    assert.equal(res.contact.phone, '+919820112345');
    assert.equal(res.contact.name, 'Web Contact');
  }
});

// 5. Permission denied handled gracefully
test('5. Permission denied handled gracefully on top-level HTTPS', async () => {
  const topWin = createTopWindow();
  const deniedWebNav = {
    userAgent: 'Mozilla/5.0 (Linux; Android 14; OnePlus 12) Chrome/125.0 Mobile Safari/537.36',
    contacts: {
      select: async () => {
        throw Object.assign(new Error('Permission denied by user'), { name: 'NotAllowedError' });
      }
    }
  };
  const topDenied = await resolveContactSelection({ env: { windowObj: topWin, navigatorObj: deniedWebNav } });
  assert.equal(topDenied.status, 'unavailable');
  if (topDenied.status === 'unavailable') {
    assert.equal(topDenied.reason, 'permission_denied');
    assert.equal(topDenied.runtime.isInIframe, false);
  }
});

// 6. User cancels contact selection (Browser AbortError, empty array)
test('6. User cancellation exits cleanly without triggering error/fallback', async () => {
  const win = createTopWindow();
  const abortNav = {
    userAgent: 'Android Chrome/125',
    contacts: {
      select: async () => {
        throw Object.assign(new Error('User aborted'), { name: 'AbortError' });
      }
    }
  };
  const webCancel = await resolveContactSelection({ env: { windowObj: win, navigatorObj: abortNav } });
  assert.equal(webCancel.status, 'cancelled');

  const emptyNav = {
    userAgent: 'Android Chrome/125',
    contacts: {
      select: async () => []
    }
  };
  const webEmptyCancel = await resolveContactSelection({ env: { windowObj: win, navigatorObj: emptyNav } });
  assert.equal(webEmptyCancel.status, 'cancelled');
});

// 7. Multiple phone numbers (returns deduplicated list for user selection instead of silently taking first)
test('7. Multiple phone numbers preserved and deduplicated for user selection', async () => {
  const win = createTopWindow();
  const multiNav = {
    userAgent: 'Mozilla/5.0 (Linux; Android 14) Chrome/125.0 Mobile Safari/537.36',
    contacts: {
      select: async () => [
        {
          name: ['Deepak Joshi'],
          tel: [
            '+91 98765 43210',
            '9876543210',
            '+91 98765-43210',
            '022-24567890'
          ]
        }
      ]
    }
  };

  const res = await resolveContactSelection({ env: { windowObj: win, navigatorObj: multiNav } });
  assert.equal(res.status, 'multiple_numbers');
  if (res.status === 'multiple_numbers') {
    assert.equal(res.name, 'Deepak Joshi');
    assert.deepEqual(res.phones, ['+919876543210', '02224567890']);
  }

  assert.deepEqual(
    dedupePhoneNumbers(['+91 9876543210', '+1 9876543210', '9876543210', '09876543210']),
    ['+919876543210', '+19876543210']
  );
});

// 8. VCF parser utility sanity check
test('8. VCF parser handles formatting, country codes, folded lines, QP, and deduplication', () => {
  const sampleVcf = [
    'BEGIN:VCARD',
    'VERSION:3.0',
    'N:Mehta;Priya;;;',
    'FN:Priya\\, Mehta',
    'TEL;TYPE=CELL:+91 98111-22334',
    'TEL;TYPE=HOME:9811122334',
    'TEL;TYPE=WORK;VALUE=URI:tel:+1 (415) 555-0100;ext=99',
    'END:VCARD',
    'BEGIN:VCARD',
    'VERSION:2.1',
    'FN;ENCODING=QUOTED-PRINTABLE:Arjun =',
    'Kumar',
    'TEL;CELL:0091 99001 12233',
    'END:VCARD'
  ].join('\r\n');

  const contacts = parseVCardContacts(sampleVcf);
  assert.equal(contacts.length, 2);
  assert.equal(contacts[0].name, 'Priya, Mehta');
  assert.deepEqual(contacts[0].phones, ['+919811122334', '+14155550100']);
  assert.equal(contacts[1].name, 'Arjun Kumar');
  assert.deepEqual(contacts[1].phones, ['+919900112233']);
});

// 9. Invalid and empty contact data
test('9. Invalid and empty contact data rejected safely without throwing', async () => {
  assert.equal(normalizePickedPhoneNumber('not a phone 12345'), '');
  assert.equal(normalizePickedPhoneNumber('12345'), '');
  assert.equal(normalizePickedPhoneNumber('+91 123456789012345678'), '');
  assert.equal(normalizePickedPhoneNumber(''), '');
  assert.equal(normalizePickedPhoneNumber('   '), '');
  assert.equal(normalizePickedPhoneNumber(null), '');
  assert.equal(normalizePhoneDigits('+91 98765-43210'), '9876543210');

  const win = createTopWindow();
  const noPhoneNav = {
    userAgent: 'Android Chrome/126',
    contacts: {
      select: async () => [{ name: ['Empty Contact'], tel: [] }]
    }
  };
  const res = await resolveContactSelection({ env: { windowObj: win, navigatorObj: noPhoneNav } });
  assert.equal(res.status, 'no_phone');
  if (res.status === 'no_phone') {
    assert.equal(res.name, 'Empty Contact');
  }
});

// 10. Runtime detection & single-object / no-options fallback
test('10. Runtime detection classifies OEM WebViews, single-object responses, and no-options fallback', async () => {
  const oemRuntime = detectContactPickerRuntime({
    windowObj: createTopWindow(),
    navigatorObj: {
      userAgent:
        'Mozilla/5.0 (Linux; Android 13; M2101K6P) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/108.0.0.0 Mobile Safari/537.36 MiuiBrowser/13.0 wv'
    }
  });
  assert.equal(oemRuntime.isAndroid, true);
  assert.equal(oemRuntime.isWebView, true);
  assert.equal(oemRuntime.hasWebContactPicker, false);

  const win = createTopWindow();
  const singleObjNav = {
    userAgent: 'Mozilla/5.0 (Linux; Android 14) Chrome/126.0 Mobile Safari/537.36',
    contacts: {
      select: async () => ({
        name: ['Single Obj Contact'],
        tel: ['\u202A+91 98450 11223\u202C']
      })
    }
  };
  const res = await resolveContactSelection({ env: { windowObj: win, navigatorObj: singleObjNav } });
  assert.equal(res.status, 'selected');
  if (res.status === 'selected') {
    assert.equal(res.contact.phone, '+919845011223');
    assert.equal(res.contact.name, 'Single Obj Contact');
  }

  const noOptionsCalls: Array<{ props: string[]; hasOptions: boolean }> = [];
  const noOptionsNav = {
    userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148 Safari/604.1',
    contacts: {
      select: async (props: string[], opts?: any) => {
        noOptionsCalls.push({ props, hasOptions: opts !== undefined });
        if (opts !== undefined) {
          throw Object.assign(new TypeError('Options not supported'), { name: 'TypeError' });
        }
        return [{ tel: ['\u200E+1 415 555 0101'] }];
      }
    }
  };
  const noOptionsRes = await resolveContactSelection({ env: { windowObj: win, navigatorObj: noOptionsNav } });
  assert.equal(noOptionsRes.status, 'selected');
  if (noOptionsRes.status === 'selected') {
    assert.equal(noOptionsRes.contact.phone, '+14155550101');
  }
  assert.equal(noOptionsCalls.length, 3);
  assert.equal(noOptionsCalls[2].hasOptions, false);
});

// 11. HTTPS check, getProperties() caching, phone extensions, +910 trunk zero, and zero cloud/APK references
test('11. Enforces HTTPS, caches getProperties(), cleans extensions & +910, and has zero cloud or APK/bridge dependencies', async () => {
  const httpWin = createTopWindow({ isSecureContext: false });
  let httpSelectCalled = false;
  const httpNav = {
    userAgent: 'Mozilla/5.0 (Linux; Android 14) Chrome/126.0 Mobile Safari/537.36',
    contacts: {
      select: async () => {
        httpSelectCalled = true;
        return [];
      }
    }
  };
  const httpRes = await resolveContactSelection({ env: { windowObj: httpWin, navigatorObj: httpNav } });
  assert.equal(httpSelectCalled, false);
  assert.equal(httpRes.status, 'unavailable');
  if (httpRes.status === 'unavailable') {
    assert.equal(httpRes.reason, 'blocked');
    assert.equal(httpRes.errorName, 'SecurityError');
    assert.equal(httpRes.runtime.isSecureContext, false);
  }

  clearContactPickerPropertiesCache();
  try {
    const telOnlyNav = {
      userAgent: 'Mozilla/5.0 (Linux; Android 14) Chrome/126.0 Mobile Safari/537.36',
      contacts: {
        getProperties: async () => ['tel'],
        select: async (props: string[]) => {
          assert.deepEqual(props, ['tel']);
          return [{ tel: ['+91 098765 43210 ext 104'] }];
        }
      }
    };
    const primed = await primeContactPickerCapabilities({ windowObj: createTopWindow(), navigatorObj: telOnlyNav });
    assert.deepEqual(primed, ['tel']);

    const cachedRes = await resolveContactSelection({ env: { windowObj: createTopWindow(), navigatorObj: telOnlyNav } });
    assert.equal(cachedRes.status, 'selected');
    if (cachedRes.status === 'selected') {
      assert.equal(cachedRes.contact.phone, '+919876543210');
    }

    const emailOnlyNav = {
      userAgent: 'Mozilla/5.0 (Linux; Android 14) Chrome/126.0 Mobile Safari/537.36',
      contacts: {
        getProperties: async () => ['name', 'email'],
        select: async () => {
          throw new Error('select() must not be invoked when tel is unsupported');
        }
      }
    };
    await primeContactPickerCapabilities({ windowObj: createTopWindow(), navigatorObj: emailOnlyNav });
    const unsupportedRes = await resolveContactSelection({
      env: { windowObj: createTopWindow(), navigatorObj: emailOnlyNav }
    });
    assert.equal(unsupportedRes.status, 'unavailable');
    if (unsupportedRes.status === 'unavailable') {
      assert.equal(unsupportedRes.reason, 'unsupported');
    }
  } finally {
    clearContactPickerPropertiesCache();
  }

  assert.equal(normalizePickedPhoneNumber('+91 98765 43210 ext. 205'), '+919876543210');
  assert.equal(normalizePickedPhoneNumber('+91 098765 43210'), '+919876543210');
  assert.equal(normalizePickedPhoneNumber('0091 098765 43210'), '+919876543210');
  assert.equal(normalizePickedPhoneNumber('+1 (415) 555-0199 x42'), '+14155550199');
  assert.equal(normalizePickedPhoneNumber('call 9876543210'), '');

  const serviceSource = fs.readFileSync(
    path.resolve(process.cwd(), 'src/services/contactPickerService.ts'),
    'utf8'
  );
  const pickerSource = fs.readFileSync(
    path.resolve(process.cwd(), 'src/components/PhoneInputWithPicker.tsx'),
    'utf8'
  );

  // Zero cloud phonebook / Google Contacts references
  assert.equal(/contacts\.google\.com|people\.googleapis\.com/i.test(serviceSource), false);
  assert.equal(/contacts\.google\.com|people\.googleapis\.com/i.test(pickerSource), false);
  assert.equal(/supabase/i.test(pickerSource), false);
  assert.equal(/Member Phonebook|Member Directory/i.test(pickerSource), false);
  assert.equal(/Member Directory/i.test(serviceSource), false);

  // Zero APK / native bridge dependencies
  assert.equal(/AndroidContactPicker|SSKAndroidBridge|NativeContactPicker|Capacitor|ReactNativeWebView|flutter_inappwebview|tryNativeAndroidBridge/i.test(serviceSource), false);
  assert.equal(/AndroidContactPicker|SSK Android app|SSK mobile app|hasNativeBridge/i.test(pickerSource), false);
});

// 12. Empty getProperties() array must never falsely block navigator.contacts.select(['name', 'tel'], { multiple: false })
test('12. Empty getProperties() array does not block synchronous select(["name", "tel"], { multiple: false })', async () => {
  clearContactPickerPropertiesCache();
  try {
    let selectCalled = false;
    const emptyPropsNav = {
      userAgent: 'Mozilla/5.0 (Linux; Android 14; Pixel 8) Chrome/126.0.0.0 Mobile Safari/537.36',
      userActivation: { isActive: true },
      contacts: {
        getProperties: async () => [],
        select: async (props: string[], opts?: any) => {
          selectCalled = true;
          assert.deepEqual(props, ['name', 'tel']);
          assert.deepEqual(opts, { multiple: false });
          return [{ name: ['Test'], tel: ['+91 98765 43210'] }];
        }
      }
    };
    const win = createTopWindow({ location: { origin: 'https://www.sskbusiness.com', protocol: 'https:' } });
    const primed = await primeContactPickerCapabilities({ windowObj: win, navigatorObj: emptyPropsNav });
    assert.deepEqual(primed, []);

    const pending = resolveContactSelection({ env: { windowObj: win, navigatorObj: emptyPropsNav } });
    assert.equal(selectCalled, true, 'select() must still fire synchronously when getProperties() returns []');
    const res = await pending;
    assert.equal(res.status, 'selected');
    if (res.status === 'selected') {
      assert.equal(res.contact.phone, '+919876543210');
    }
  } finally {
    clearContactPickerPropertiesCache();
  }
});
