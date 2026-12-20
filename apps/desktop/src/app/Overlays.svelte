<!-- Prompts, popovers, dialogs and menus mounted once at the root of the window. -->
<script lang="ts">
  import Glance from '$features/browser/Glance.svelte';
  import PermissionPrompt from '$features/page/PermissionPrompt.svelte';
  import SecurityPrompt from '$features/page/SecurityPrompt.svelte';
  import MigrationNotice from '$features/window/MigrationNotice.svelte';
  import PasswordSavePrompt from '$features/passwords/PasswordSavePrompt.svelte';
  import CardSavePrompt from '$features/passwords/cards/CardSavePrompt.svelte';
  import PasswordSuggest from '$features/passwords/PasswordSuggest.svelte';
  import ExtensionInstallPrompt from '$features/extensions/ExtensionInstallPrompt.svelte';
  import ExtensionPopup from '$features/extensions/ExtensionPopup.svelte';
  import DownloadsPopover from '$features/downloads/DownloadsPopover.svelte';
  import ExtensionsPopover from '$features/extensions/ExtensionsPopover.svelte';
  import MediaPanel from '$features/downloads/MediaPanel.svelte';
  import TorrentFiles from '$features/downloads/torrents/TorrentFiles.svelte';
  import SpaceEditor from '$features/sidebar/SpaceEditor.svelte';
  import BookmarkPopup from '$features/bookmarks/BookmarkPopup.svelte';
  import BookmarkDialog from '$features/bookmarks/BookmarkDialog.svelte';
  import BookmarkImport from '$features/bookmarks/BookmarkImport.svelte';
  import ProfileDialog from '$features/profiles/ProfileDialog.svelte';
  import Palette from '$features/palette/Palette.svelte';
  import MenuHost from './MenuHost.svelte';
  import BookmarkGhost from '$features/bookmarks/BookmarkGhost.svelte';
  import Toasts from './Toasts.svelte';
  import DownloadFlights from '$features/downloads/DownloadFlights.svelte';
</script>

<Glance />
<PermissionPrompt />
<SecurityPrompt />
<MigrationNotice />
<PasswordSavePrompt />
<CardSavePrompt />
<PasswordSuggest />
<ExtensionInstallPrompt />
<ExtensionPopup />
<DownloadsPopover />
<ExtensionsPopover />
<MediaPanel />
<TorrentFiles />
<SpaceEditor />
<BookmarkPopup />
<BookmarkDialog />
<BookmarkImport />
<ProfileDialog />
<Palette />
<MenuHost />
<BookmarkGhost />
<Toasts />
<DownloadFlights />
