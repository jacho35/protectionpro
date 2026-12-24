# Module map

Reads the source and writes `docs/MODULE_MAP.md`. With `--page <folder>` it also writes a visual page (one HTML file, for the LAN; not kept in the repository).

    npm install
    node build.mjs                      # docs/MODULE_MAP.md
    node build.mjs --page /tmp/map      # and /tmp/map/index.html
    node build.mjs --problems           # also list what may need attention

- `scripts.mjs`: the browser scripts (acorn, with scope analysis). They share one global scope, so a link is a name that another file declares.
- `extract.py`: the server (Python `ast`): imports, routes, tables, tests.
- `blocks.json`: which block a file belongs to, and plain names.

It does not see links made only at run time: a name built from text, or an event. A function checked with `typeof` and then used is a link.
