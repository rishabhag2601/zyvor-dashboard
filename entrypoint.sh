#!/bin/sh
set -e

echo "[towish] Running DB migrations..."
npx prisma db push

echo "[towish] Starting Next.js..."
exec npm start
