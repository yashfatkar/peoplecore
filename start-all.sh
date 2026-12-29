#!/bin/bash
# Starts the three programs. If one stops, the container stops, and the host starts it again.
trap 'kill $(jobs -p) 2>/dev/null; wait' TERM INT
(cd intelligence && exec /venv/bin/uvicorn app.main:app --host 127.0.0.1 --port 8000 --no-access-log) &
(cd api && exec node dist/server.js) &
(cd web && HOSTNAME=0.0.0.0 exec node server.js) &
wait -n
code=$?
kill $(jobs -p) 2>/dev/null
exit "$code"
