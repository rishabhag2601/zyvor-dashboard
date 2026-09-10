#!/usr/bin/env bash
# Start a virtual display (Xvfb :99) + a VNC server (x11vnc on :5900) so a real
# headed Chrome can run on this headless box and you can watch / log in via VNC.
set -euo pipefail

DISPLAY_NUM="${DISPLAY_NUM:-99}"
VNC_PORT="${VNC_PORT:-5900}"
RES="${RES:-1280x900x24}"

if pgrep -f "Xvfb :${DISPLAY_NUM}" >/dev/null; then
  echo "Xvfb :${DISPLAY_NUM} already running"
else
  Xvfb ":${DISPLAY_NUM}" -screen 0 "${RES}" >/tmp/xvfb.log 2>&1 &
  sleep 1
  echo "Started Xvfb :${DISPLAY_NUM} (${RES})"
fi

if pgrep -f "x11vnc.*-rfbport ${VNC_PORT}" >/dev/null; then
  echo "x11vnc on :${VNC_PORT} already running"
else
  x11vnc -display ":${DISPLAY_NUM}" -rfbport "${VNC_PORT}" -localhost -forever -shared -nopw -quiet \
    >/tmp/x11vnc.log 2>&1 &
  sleep 1
  echo "Started x11vnc on 127.0.0.1:${VNC_PORT} (localhost only)"
fi

echo
echo "Use DISPLAY=:${DISPLAY_NUM} for the login + worker scripts."
echo "From your machine:  ssh -L ${VNC_PORT}:localhost:${VNC_PORT} <user>@<server>   then VNC to localhost:${VNC_PORT}"
