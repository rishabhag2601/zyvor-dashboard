#!/bin/bash
set -e
cd "$(dirname "$0")"

echo "==> Building new image..."
sudo docker compose build --no-cache

echo "==> Restarting container..."
sudo docker compose up -d

echo ""
echo "✓ Done! Dashboard at http://$(curl -s ifconfig.me 2>/dev/null || echo 'YOUR_IP'):3000"
sudo docker compose ps
