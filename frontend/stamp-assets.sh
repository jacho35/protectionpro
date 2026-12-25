#!/bin/sh
# Run while the frontend image is built (Dockerfile). In the web root given:
#  1. index.html's js / css links get ?v=<first 12 of the file's md5>, so a changed file always has a
#     new address. nginx.conf lets browsers keep those for good; any other address is still checked.
#  2. text files get a .gz beside them, sent by nginx's gzip_static.
# The ?v= in the repository's index.html is untouched (used when the app runs without this image).
set -eu
cd "${1:-/usr/share/nginx/html}"
n=0
for f in $(grep -oE '(src|href)="(js|css)/[^"?]+\?v=[^"]*"' index.html | sed -E 's/^[a-z]+="([^"?]+)\?.*/\1/' | sort -u); do
    [ -f "$f" ] || { echo "stamp-assets: index.html names a missing file: $f" >&2; exit 1; }
    h=$(md5sum "$f" | cut -c1-12)
    p=$(printf '%s' "$f" | sed 's/[.]/[.]/g')
    sed -i -E "s#\"$p\?v=[^\"]*\"#\"$f?v=$h\"#g" index.html
    n=$((n + 1))
done
[ "$n" -gt 0 ] || { echo "stamp-assets: no links found in index.html" >&2; exit 1; }
find . -type f \( -name '*.js' -o -name '*.css' -o -name '*.html' -o -name '*.json' -o -name '*.svg' \) -size +1k -exec gzip -9 -k -f {} \;
echo "stamp-assets: $n links stamped, $(find . -name '*.gz' | wc -l) files compressed"
