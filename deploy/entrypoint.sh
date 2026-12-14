#!/bin/sh
# Starts as root only to hand the (possibly root-owned) volume to the node user, then drops privileges.
set -e
mkdir -p "$AUTOGTM_DATA"
chown -R node:node "$AUTOGTM_DATA"
exec su-exec node "$@"
