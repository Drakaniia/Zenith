/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/.
 * Adapted from Zen Browser's locales/en-US/browser/browser/zen-welcome.ftl
 * and src/zen/welcome/ZenWelcome.mjs (MPL-2.0). */

(() => {
  const svgIcon = (viewBox, body) =>
    "data:image/svg+xml," +
    encodeURIComponent(
      `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${viewBox}">${body}</svg>`
    );

  const COPY = {
    splash: {
      line1: "Welcome to",
      line2: "a clearer web",
      startLabel: "Get started",
    },
    nav: {
      back: "Back",
      next: "Next",
      skip: "Skip for now",
      stepProgress: (current, total) => `Step ${current} of ${total}`,
    },
    steps: {
      import: {
        title: "Bring your stuff along.",
        descriptions: [
          "Pick a browser to bring over your bookmarks, history, and passwords so you can pick up right where you left off.",
        ],
        noLead: "NO",
        noRest: ", start fresh.",
      },
      colors: {
        title: "Your space, your colors.",
        descriptions: [
          "Give your workspace its own color identity. Every change previews live behind this card, and you can tweak it any time.",
        ],
      },
      search: {
        title: "Pick your search engine.",
        descriptions: [
          "Choose what searches when you type in the address bar. You can switch it any time in Settings.",
        ],
      },
      blockAds: {
        title: "Block ads and trackers?",
        descriptions: [
          "Zenith can install uBlock Origin for you so pages load cleaner and faster. You can disable or remove it whenever you like.",
        ],
        yesLead: "YES",
        yesRest: ", block ads for me.",
        noLead: "NO",
        noRest: ", leave pages as they are.",
      },
      essentials: {
        title: "Keep your daily apps close.",
        descriptions: [
          "Pick the sites you open every day to pin them into your sidebar Essentials across every workspace.",
        ],
      },
      defaultBrowser: {
        title: "Make Zenith your default?",
        descriptions: [
          "Links from other apps will open straight in Zenith. You can always change this later.",
        ],
        yesLead: "YES",
        yesRest: ", make Zenith my default.",
        noLead: "NO",
        noRest: ", I'm still looking around.",
      },
      finish: {
        title: "All set. Ready to roll!",
        descriptions: [
          "Everything is in place. Jump in whenever you're ready\u2014you can replay this setup any time from Zenith Settings.",
        ],
        cta: "Dive in!",
      },
    },
  };

  const ESSENTIAL_APPS = [
    {
      name: "Obsidian",
      url: "https://obsidian.md",
      color: "#7c3aed",
      icon: svgIcon(
        "0 0 24 24",
        '<path fill="#7c3aed" d="M15.6 2.3 7.5 6.4 4.2 15.2l5.6 6.5 7.4-1.9 2.6-6.9-4.2-10.6Z"/><path fill="#a78bfa" d="M15.6 2.3 11.4 12l5.8 7.8 2.6-6.9-4.2-10.6Z"/>'
      ),
    },
    {
      name: "Discord",
      url: "https://discord.com",
      color: "#5865f2",
      icon: svgIcon(
        "0 0 24 24",
        '<path fill="#5865f2" d="M19.5 5.4A16.5 16.5 0 0 0 15.4 4l-.5 1a15 15 0 0 0-5.8 0l-.5-1a16.5 16.5 0 0 0-4.1 1.4C1.9 9.3 1.2 13.1 1.5 16.8a16.7 16.7 0 0 0 5 2.5l1.1-1.8a10.6 10.6 0 0 1-1.7-.8l.4-.3a11.7 11.7 0 0 0 11.4 0l.4.3a10.6 10.6 0 0 1-1.7.8l1.1 1.8a16.7 16.7 0 0 0 5-2.5c.4-4.3-.7-8.1-3-11.4ZM8.7 14.5c-1 0-1.8-.9-1.8-2s.8-2 1.8-2 1.8.9 1.8 2-.8 2-1.8 2Zm6.6 0c-1 0-1.8-.9-1.8-2s.8-2 1.8-2 1.8.9 1.8 2-.8 2-1.8 2Z"/>'
      ),
    },
    {
      name: "Trello",
      url: "https://trello.com",
      color: "#0052cc",
      icon: svgIcon(
        "0 0 24 24",
        '<rect x="3" y="3" width="18" height="18" rx="3.5" fill="#0052cc"/><rect x="6" y="6" width="5" height="10" rx="1.2" fill="#fff"/><rect x="13" y="6" width="5" height="6.5" rx="1.2" fill="#fff"/>'
      ),
    },
    {
      name: "Slack",
      url: "https://slack.com",
      color: "#e01e5a",
      icon: svgIcon(
        "0 0 24 24",
        '<path fill="#36c5f0" d="M6.5 14.5a2 2 0 1 1-2-2h2v2Zm1 0a2 2 0 1 1 4 0v5a2 2 0 1 1-4 0v-5Z"/><path fill="#2eb67d" d="M9.5 6.5a2 2 0 1 1 2-2v2h-2Zm0 1a2 2 0 1 1 0 4h-5a2 2 0 1 1 0-4h5Z"/><path fill="#ecb22e" d="M17.5 9.5a2 2 0 1 1 2 2h-2v-2Zm-1 0a2 2 0 1 1-4 0v-5a2 2 0 1 1 4 0v5Z"/><path fill="#e01e5a" d="M14.5 17.5a2 2 0 1 1-2 2v-2h2Zm0-1a2 2 0 1 1 0-4h5a2 2 0 1 1 0 4h-5Z"/>'
      ),
    },
    {
      name: "GitHub",
      url: "https://github.com",
      color: "#57606a",
      icon: svgIcon(
        "0 0 24 24",
        '<path fill="#6e7781" fill-rule="evenodd" d="M12 2.5a9.5 9.5 0 0 0-3 18.5c.5.1.6-.2.6-.5v-1.8c-2.6.6-3.2-1.1-3.2-1.1-.4-1.1-1-1.4-1-1.4-.9-.6.1-.6.1-.6 1 .1 1.5 1 1.5 1 .9 1.5 2.3 1.1 2.8.8.1-.6.3-1.1.6-1.3-2.1-.2-4.3-1-4.3-4.6 0-1 .4-1.9 1-2.5-.1-.2-.4-1.2.1-2.5 0 0 .8-.3 2.6 1a9 9 0 0 1 4.8 0c1.8-1.3 2.6-1 2.6-1 .5 1.3.2 2.3.1 2.5.6.6 1 1.5 1 2.5 0 3.6-2.2 4.4-4.3 4.6.4.3.7.9.7 1.8v2.6c0 .3.2.6.7.5A9.5 9.5 0 0 0 12 2.5Z"/>'
      ),
    },
    {
      name: "Tuta",
      url: "https://app.tuta.com/",
      color: "#c00002",
      icon: svgIcon(
        "0 0 24 24",
        '<rect x="3" y="4" width="18" height="16" rx="3" fill="#c00002"/><path fill="none" stroke="#fff" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" d="M6.5 8.5 12 13l5.5-4.5"/>'
      ),
    },
    {
      name: "Notion",
      url: "https://notion.com",
      color: "#37352f",
      icon: svgIcon(
        "0 0 24 24",
        '<rect x="3.5" y="3.5" width="17" height="17" rx="3" fill="#2f2e2a" stroke="#78756e" stroke-width="1.2"/><path fill="#fff" d="M8.2 16.5V7.5h2l4.1 5.7V7.5h1.8v9h-1.9L10 10.6v5.9H8.2Z"/>'
      ),
    },
    {
      name: "Google Calendar",
      url: "https://calendar.google.com",
      color: "#4285f4",
      icon: svgIcon(
        "0 0 24 24",
        '<rect x="3" y="4" width="18" height="17" rx="3" fill="#4285f4"/><rect x="6" y="9" width="12" height="9" rx="1.2" fill="#fff"/><path fill="#1a73e8" d="M10.8 16v-4.2l-1.4.8v-1.2l1.6-1h1.1V16h-1.3Z"/>'
      ),
    },
    {
      name: "Figma",
      url: "https://figma.com",
      color: "#f24e1e",
      icon: svgIcon(
        "0 0 24 24",
        '<path fill="#f24e1e" d="M9 3h3v6H9a3 3 0 0 1 0-6Z"/><path fill="#ff7262" d="M12 3h3a3 3 0 0 1 0 6h-3V3Z"/><path fill="#a259ff" d="M9 9h3v6H9a3 3 0 0 1 0-6Z"/><path fill="#1abcfe" d="M15 9a3 3 0 1 1 0 6 3 3 0 0 1 0-6Z"/><path fill="#0acf83" d="M9 15h3v3a3 3 0 1 1-3-3Z"/>'
      ),
    },
  ];

  window.ZenithWelcomeCopy = { COPY, ESSENTIAL_APPS };
})();
