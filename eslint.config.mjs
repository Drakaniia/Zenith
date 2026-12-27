// Flat ESLint configuration for Zenith (Node ESM + Gecko chrome/JSM globals).
const geckoGlobals = {
  Cc: "readonly",
  Ci: "readonly",
  ChromeUtils: "readonly",
  Cu: "readonly",
  IOUtils: "readonly",
  JSWindowActorChild: "readonly",
  JSWindowActorParent: "readonly",
  PathUtils: "readonly",
  PrivateBrowsingUtils: "readonly",
  Services: "readonly",
  SessionStore: "readonly",
  gBrowser: "readonly",
  window: "readonly",
  document: "readonly",
};

export default [
  {
    ignores: [
      "node_modules/**",
      "dist/**",
      "apps/desktop/engine/**",
      "apps/desktop/src-tauri/target/**",
      "apps/companion/target/**",
    ],
  },
  {
    files: ["apps/desktop/firefox/src/zenith/**/*.{js,mjs}"],
    languageOptions: {
      ecmaVersion: "latest",
      sourceType: "module",
      globals: geckoGlobals,
    },
    rules: {
      "no-undef": "error",
      "no-unused-vars": ["warn", { argsIgnorePattern: "^_" }],
    },
  },
  {
    files: ["scripts/**/*.{js,mjs}", "apps/desktop/firefox/smoke-*.mjs"],
    languageOptions: {
      ecmaVersion: "latest",
      sourceType: "module",
    },
    rules: {
      "no-unused-vars": ["warn", { argsIgnorePattern: "^_" }],
    },
  },
];
