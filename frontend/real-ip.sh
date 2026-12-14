#!/bin/sh
# Run by the nginx image's entrypoint (/docker-entrypoint.d) before nginx starts: writes the
# set_real_ip_from lines nginx.conf includes, one per address / CIDR in PP_TRUSTED_PROXIES
# (spaces or commas between them). Unset ⇒ every private range, the old behaviour.
set -eu
list="${PP_TRUSTED_PROXIES:-10.0.0.0/8 172.16.0.0/12 192.168.0.0/16 127.0.0.0/8}"
out=/etc/nginx/real-ip.conf
: > "$out"
for a in $(echo "$list" | tr ',' ' '); do
    case "$a" in
        *[!0-9a-fA-F.:/]*) echo "real-ip.sh: ignoring bad PP_TRUSTED_PROXIES entry '$a'" >&2 ;;
        *) echo "set_real_ip_from $a;" >> "$out" ;;
    esac
done
echo "real-ip.sh: trusting X-Forwarded-For from: $(tr '\n' ' ' < "$out")"
