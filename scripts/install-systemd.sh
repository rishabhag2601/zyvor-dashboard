#!/usr/bin/env bash
# Install + enable the Xvfb and ChatGPT worker systemd services so they survive
# reboots and auto-restart on crash. Run once. Requires sudo.
#
# NOTE: log into ChatGPT FIRST (scripts/chatgpt-login.mjs) so .chatgpt-profile
# exists, otherwise the worker boots but refuses to drive a browser.
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"

sudo cp "$HERE/systemd/chatgpt-xvfb.service"   /etc/systemd/system/
sudo cp "$HERE/systemd/chatgpt-worker.service" /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now chatgpt-xvfb.service
sudo systemctl enable --now chatgpt-worker.service

echo
echo "Installed. Check status:"
echo "  systemctl status chatgpt-xvfb chatgpt-worker"
echo "  journalctl -u chatgpt-worker -f"
echo "  curl -s http://127.0.0.1:8088/health"
