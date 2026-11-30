"""Strict projection of the checked-in synthetic bookmark backup v1. No I/O or Gecko dependencies."""
from urllib.parse import urlsplit

ROOTS = ("toolbar", "menu", "other")


def require(ok, message):
    if not ok:
        raise ValueError(message)


def project(backup):
    """Return expected readback and explicit losses. Refuse unsupported input before any write."""
    require(isinstance(backup, dict) and set(backup) == {"format", "version", "created", "roots"}
            and backup["format"] == "zenith-bookmarks" and type(backup["version"]) is int
            and backup["version"] == 1, "not a v1 Zenith bookmark backup")
    require(isinstance(backup['roots'], dict) and set(backup['roots']) == set(ROOTS), 'unexpected roots')
    require(type(backup['created']) is int, 'invalid backup timestamp')
    losses, urls, keywords = [], {}, {}
    count = 0

    def sequence(nodes, path, depth):
        nonlocal count
        require(isinstance(nodes, list) and depth <= 32, 'invalid children/depth')
        result = []
        for i, node in enumerate(nodes):
            count += 1
            here = f'{path}/{i}'
            require(count <= 256 and isinstance(node, dict), 'invalid fixture size/node')
            allowed = {'kind', 'title', 'url', 'created', 'modified', 'children', 'tags', 'keyword', 'spaces'}
            require(not set(node) - allowed, 'unknown field: refuse silent loss')
            kind, title = node.get('kind'), node.get('title', '')
            require(kind in ('bookmark', 'folder', 'separator') and isinstance(title, str), 'bad kind/title')
            created, modified = node.get('created'), node.get('modified')
            require(type(created) is int and type(modified) is int and
                    0 < created <= modified <= 8640000000000000, 'fixture requires ordered dates in milliseconds')
            row = {'kind': kind, 'title': title, 'created': created, 'modified': modified}
            spaces = node.get('spaces', [])
            require(isinstance(spaces, list) and all(isinstance(s, str) for s in spaces), 'bad spaces')
            if spaces:
                require(kind != 'separator', 'separator workspaces not supported')
                losses.append({'path': here, 'field': 'spaces', 'assignments': len(spaces)})
            if kind == 'bookmark':
                url = node.get('url', '')
                require(isinstance(url, str) and url.isascii() and not any(ord(c) < 33 for c in url), 'bad URL')
                parts = urlsplit(url)
                require(parts.scheme in ('http', 'https') and parts.netloc == 'zenith.invalid'
                        and url.startswith(parts.scheme + '://zenith.invalid/'), 'non-synthetic URL')
                tags, keyword = node.get('tags', []), node.get('keyword', '')
                require(isinstance(tags, list) and all(isinstance(t, str) and t for t in tags)
                        and len(set(tags)) == len(tags) and isinstance(keyword, str), 'bad tags/keyword')
                metadata = (sorted(tags), keyword)
                require(urls.setdefault(url, metadata) == metadata, 'conflicting URL-scoped metadata')
                require(not keyword or keywords.setdefault(keyword, url) == url, 'conflicting keyword')
                row.update(url=url, tags=sorted(tags), keyword=keyword)
            else:
                require(not any(node.get(k) for k in ('url', 'keyword', 'tags')), 'metadata on non-bookmark')
            if kind == 'folder':
                row['children'] = sequence(node.get('children', []), here, depth + 1)
            else:
                require(not node.get('children') and (kind != 'separator' or not title), 'bad leaf')
            result.append(row)
        return result

    roots = {root: sequence(backup['roots'][root], root, 0) for root in ROOTS}
    return roots, losses
