#!/usr/bin/env node
// Drains due WhatsApp events (delayed automations + abandoned-cart timers)
// across all stores. Run on a short interval from cron:
//   */2 * * * *  cd /home/ubuntu/Towish-dashboard && npx tsx scripts/wa-worker.mjs >> logs/wa-worker.log 2>&1
import { processDueEvents } from "../lib/whatsapp/process.ts";

const { processed } = await processDueEvents();
console.log(`[wa-worker] ${new Date().toISOString()} processed=${processed}`);
process.exit(0);
