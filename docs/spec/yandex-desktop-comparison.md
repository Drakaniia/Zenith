# Zenith and Yandex Browser on Windows

Reviewed December 20, 2026. This comparison uses Yandex's desktop help, Zenith's current source and the Zenith development preview. The preview runs the real controls with a mock backend. It cannot establish site compatibility, performance, security or native keyboard behavior. The installed Yandex window was unavailable.

## Everyday browsing

| Task | Yandex reference | Zenith after this pass |
| --- | --- | --- |
| Start browsing | [New tab](https://yandex.com/support/browser/en/personalization/ntp) opens search and site tiles together. | Fixed. New Tab opens the start page immediately. Typing flows into address suggestions. A saved tile or typed address uses that tab. |
| Read the address | [SmartBox](https://yandex.com/support/browser/en/search-and-browse/smart-string) combines the address, page identity and search. | Fixed the sidebar hover that squeezed even example.com to a fragment. The domain now sits above page actions. Narrow horizontal bars hide secondary buttons first. Click the lock for Page info. |
| Find a tab | [Tab management](https://yandex.com/support/browser/en/search-and-browse/tabs-actions) offers sidebar search by name or address. | Fixed. A magnifier beside New Tab opens local search across this window's spaces. Results include tab nicknames, Essentials and space names. Removed the 12-result limit. |
| Recover a tab | [Recently closed tabs](https://yandex.com/support/browser/en/search-and-browse/tabs-actions) can be selected from History. | Fixed. Choose a specific tab from the app menu or search the last 25. Reopening uses its saved space and position when possible. This restores a URL, without the page's form state or Back history. |
| Organize work | [Tab groups](https://yandex.com/support/browser/en/search-and-browse/groupoftabs) and [sidebar tools](https://yandex.com/support/browser/en/personalization/sidebar) keep related work together. | Keep spaces, pinned folders, Essentials, split view and Glance. History and screenshots still take more effort to reach from the sidebar. |
| Customize the start page | [Tableau](https://yandex.com/support/browser/en/personalization/tableau) supports site folders and syncing. [New tab](https://yandex.com/support/browser/en/personalization/ntp) includes image search and a clock. | Zenith has saved and frequent sites, tile size, backgrounds and layout controls. No equivalent tile folders, clock or image-search entry found. |

## Remaining work, in priority order

1. **Check native reliability before adding more controls.** Run the Windows build with a test profile. Exercise keyboard shortcuts with focus in both a website and the browser UI. Test login popups, file pickers, calls, downloads, crash recovery and session restore. Verify a restored background tab cannot steal focus. These are unverified workflows, not confirmed failures.
2. **Verify site permissions in the packaged app.** Page info lists effective Chromium permissions and lets users reset one exception for the current origin. Check persistence after restart, separate profiles and incognito, then compare with [Yandex site rules](https://yandex.com/support/browser/en/security/permissions).
3. **Exercise tab sleep with real forms and calls.** Detected edits, microphone and camera capture, loading pages and downloads now prevent automatic suspension and unloading. Try a custom editor and a muted call during a space switch. [Yandex power saving](https://yandex.com/support/browser/en/economy-mode/energy-saving) also provides battery-specific controls.
4. **Extend translation coverage.** Right-click a selection to search in Glance or a new tab, or send up to 5,000 characters to Google Translate. Page translation sends the URL. [Yandex Translate](https://yandex.com/support/browser/en/search-and-browse/translators-settings) also covers images and documents.
5. **Verify extension workflows.** Both browsers expose [extension management](https://yandex.com/support/browser/en/personalization/extension). Zenith has store, CRX and unpacked installs, badges and update commands. Its guide still refers to WebView2 while the desktop app uses CEF. Verify popup focus, service workers, updates, shortcuts and profile isolation against the packaged runtime before claiming compatibility.
6. **Decide whether to support cross-device browsing.** [Yandex sync](https://yandex.com/support/browser/en/device/sync) includes tabs, groups, bookmarks, saved credentials and settings. Zenith has local profiles, imports and session restore. No cross-device account sync was found. This needs a separate design for consent, recovery and deletion.

## Other differences

| Area | What to keep or investigate |
| --- | --- |
| Files and media | Zenith has downloads, video capture, torrents, PDF editing and picture-in-picture. Compare [download recovery](https://yandex.com/support/browser/en/working-with-files/download-files) after a restart. Yandex documents [Chromecast and separate-window video](https://yandex.com/support/browser/en/working-with-files/video). No comparable casting control was found in Zenith. |
| Navigation and accessibility | Keep the configurable shortcuts, reader view, find bar and command palette. Yandex offers optional [mouse gestures](https://yandex.com/support/browser/en/useful-features/gestures). Prioritize keyboard focus and screen-reader checks in the native app before gestures. |
| Private browsing and saved data | Zenith includes incognito windows, local profiles, a password vault, cards, address autofill, blocking and site warnings. Feature presence alone cannot establish equivalent isolation or protection. Test with disposable profiles and synthetic data. |

## Sidebar motion

Alt+B fades out the current rows, switches to the new layout at zero opacity and fades them back in. During the transition Zenith clips a stable page surface to the moving pane. Automated tests cover rapid reversals, delayed CSS transitions and slow native replies. Native frame timing on a loaded search page still needs measurement.

## Preview checks

The preview session fixture now returns the same envelope as the desktop session loader. This made its multi-space sample visible again. The UI showed 17 tab results, switched to a tab in another space, reopened the older of two closed tabs without consuming the newer one, and opened a saved tile without adding another tab. Both vertical and horizontal layouts were exercised.
