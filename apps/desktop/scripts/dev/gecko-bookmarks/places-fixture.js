// Static Marionette chrome-context test body. Never loaded by content or installed in Zen.
// Inputs are data arguments from run.py, not generated JavaScript or a path from the user.
return (async () => {
  const [action, profile, nonce, identity, roots] = arguments;
  const [name, version, build] = identity;
  const guard = "zenith.test.bookmarks.nonce";
  if (PathUtils.profileDir !== profile || Services.prefs.getStringPref(guard, "") !== nonce ||
      Services.appinfo.name !== name || Services.appinfo.version !== version ||
      Services.appinfo.appBuildID !== build || Services.appinfo.platformVersion !== "161.0") {
    throw new Error("Not the pinned disposable test instance");
  }
  const { PlacesUtils: P } = ChromeUtils.importESModule("resource://gre/modules/PlacesUtils.sys.mjs");
  const B = P.bookmarks;
  if (action === "ready") return (await B.fetch(B.toolbarGuid))?.guid === B.toolbarGuid;
  const rootIds = {toolbar: B.toolbarGuid, menu: B.menuGuid, other: B.unfiledGuid};
  const types = {bookmark: B.TYPE_BOOKMARK, folder: B.TYPE_FOLDER, separator: B.TYPE_SEPARATOR};
  const names = Object.fromEntries(Object.entries(types).map(([name, id]) => [id, name]));
  const marker = PathUtils.join(profile, "zenith-bookmarks-v1.claim");
  async function snapshot(parentGuid) {
    const children = [];
    for (let index = 0;; index++) {
      const item = await B.fetch({parentGuid, index});
      if (!item) return children;
      const row = {guid: item.guid, kind: names[item.type], title: item.title ?? "",
        created: +item.dateAdded, modified: +item.lastModified};
      if (row.kind === "folder") row.children = await snapshot(item.guid);
      if (row.kind === "bookmark") {
        row.url = item.url.href;
        row.tags = P.tagging.getTagsForURI(Services.io.newURI(row.url)).sort();
        row.keyword = (await P.keywords.fetch({url: row.url}))?.keyword ?? "";
      }
      children.push(row);
    }
  }
  function convert(node) {
    const info = {type: types[node.kind], title: node.title, dateAdded: new Date(node.created),
      lastModified: new Date(node.modified)};
    if (node.kind === "bookmark") {
      info.url = node.url;
      if (node.tags.length) info.tags = node.tags;
      if (node.keyword) info.keyword = node.keyword;
    }
    if (node.kind === "folder") info.children = node.children.map(convert);
    return info;
  }
  async function checkNoCollision(nodes) {
    for (const node of nodes) {
      if (node.kind === "folder") await checkNoCollision(node.children);
      if (node.kind !== "bookmark") continue;
      // Tags and keywords are URL-scoped in Places. Never reassign existing metadata.
      if (await B.fetch({url: node.url}) || await P.keywords.fetch({url: node.url}) ||
          P.tagging.getTagsForURI(Services.io.newURI(node.url)).length ||
          (node.keyword && await P.keywords.fetch(node.keyword))) {
        throw new Error("Pre-existing bookmark URL or keyword");
      }
    }
  }
  if (action === "seed") {
    // Deliberately pre-existing bookmark: check its GUID, position and contents survive.
    await B.insert({parentGuid: B.toolbarGuid, title: "Do not replace", url: "https://sentinel.invalid/"});
    await P.keywords.insert({keyword: "reservedfixture", url: "https://sentinel.invalid/"});
    return "seeded";
  }
  if (action === "read") {
    const result = {};
    for (const [name, guid] of Object.entries(rootIds)) result[name] = await snapshot(guid);
    return result;
  }
  if (action !== "import") throw new Error("Unknown test phase");
  if (await IOUtils.exists(marker)) return "already claimed";
  for (const name of Object.keys(rootIds)) await checkNoCollision(roots[name]);
  // Claim BEFORE any insert, exclusive even across racing requests. A failed multi-root
  // import is not resumable: fail closed and discard the entire disposable profile.
  await IOUtils.writeUTF8(marker, nonce, {mode: "create"});
  for (const [name, guid] of Object.entries(rootIds)) {
    if (roots[name].length) {
      await B.insertTree({guid, source: B.SOURCES.IMPORT, children: roots[name].map(convert)});
    }
  }
  return "imported";
})().then(value => ({value}), error => ({error: String(error)}));
