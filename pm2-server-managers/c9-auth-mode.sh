#!/bin/bash
# Auth mode of the IDE (C9_AUTH): "firebase" = Google sign-in via c9-auth, anything else = basic auth.
#   c9-auth-mode.sh nginx  -> install the matching /etc/nginx/snippets/c9-ide.conf (before nginx starts)
#   c9-auth-mode.sh c9     -> start the IDE with pm2 (firebase: 127.0.0.1 only, no basic auth)
#   c9-auth-mode.sh auth   -> run c9-auth in the foreground (firebase only, exits 0 otherwise)
MODE="basic"
[ "$C9_AUTH" == "firebase" ] && MODE="firebase"
[ -n "$C9_AUTH" ] && [ "$C9_AUTH" != "firebase" ] && [ "$C9_AUTH" != "basic" ] && \
  echo "WARNING: unknown C9_AUTH=$C9_AUTH, using basic auth" >&2

case "$1" in
  nginx)
    cp "/etc/nginx/snippets/c9-ide.d/$MODE.conf" /etc/nginx/snippets/c9-ide.conf
    echo "IDE auth mode: $MODE"
    ;;
  c9)
    if [ "$MODE" == "firebase" ]; then
      exec pm2 start /root/c9sdk/server.js --name="c9sdk" -- -w / -l 127.0.0.1 -p 3399 -a :
    fi
    exec pm2 start /root/c9sdk/server.js --name="c9sdk" -- -w / -l 0.0.0.0 -p 3399 -a "c9sdk:$C9SDK_PASSWORD"
    ;;
  auth)
    [ "$MODE" != "firebase" ] && { echo "C9_AUTH is not firebase, c9-auth not needed"; exit 0; }
    exec node /root/c9-auth/server.js
    ;;
  *)
    echo "usage: $0 nginx|c9|auth" >&2
    exit 1
    ;;
esac
