// Narrow chrome-only slice of Zen 1.25b. Deliberately not ambient extensions to
// Window: ordinary desktop UI and content documents do not have these powers.
interface URI {
  spec: string;
  schemeIs(scheme: string): boolean;
}
interface LoadOptions {
  triggeringPrincipal: object;
}
interface NativeTab {
  label: string;
  userContextId: number;
  pinned: boolean;
  closing: boolean;
  hasAttribute(name: string): boolean;
}
interface SelectedBrowser {
  browsingContext: { activeSessionHistoryEntry: { hasUserInteraction: boolean } | null };
  currentURI: URI;
  canGoBack: boolean;
  canGoForward: boolean;
  loadURI(uri: URI, options: LoadOptions): void;
}
interface ProgressListener {
  onLocationChange(progress: { isTopLevel: boolean }): void;
  onStateChange(progress: { isTopLevel: boolean }): void;
}
interface TabBrowser {
  visibleTabs: NativeTab[];
  selectedTab: NativeTab;
  selectedBrowser: SelectedBrowser;
  tabContainer: EventTarget;
  addTab(spec: string, options: LoadOptions & { userContextId: number }): NativeTab | null;
  removeTab(tab: NativeTab): void;
  goBack(): void;
  goForward(): void;
  addProgressListener(listener: ProgressListener): void;
  removeProgressListener(listener: ProgressListener): void;
}
export interface GeckoServices {
  io: { newURI(spec: string): URI };
  scriptSecurityManager: {
    createNullPrincipal(attributes: { userContextId: number; privateBrowsingId: number }): object;
  };
}
export interface BrowserWindow extends Window {
  gBrowser: TabBrowser;
  gURLBar: { select(): void };
  gZenStartup: { promiseInitialized: Promise<void> };
  PrivateBrowsingUtils: { isWindowPrivate(win: Window): boolean };
}

// Only serializable view data crosses into the component. IDs are window-local,
// not indexes or sessionstore IDs. Do not pass native tabs or browsers into $state.
export interface GeckoView {
  tabs: { id: number; label: string }[];
  selected: number | null;
  url: string;
  canClose: boolean;
  canGoBack: boolean;
  canGoForward: boolean;
}
