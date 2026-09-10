const https = require('https');
const { PrismaClient } = require('@prisma/client');
const { PrismaLibSql } = require('@prisma/adapter-libsql');

const adapter = new PrismaLibSql({ url: `file:${require('path').join(__dirname, 'dev.db')}` });
const db = new PrismaClient({ adapter });

function apiReq(method, path, body, token) {
  return new Promise((res, rej) => {
    const data = body ? JSON.stringify(body) : null;
    const opts = {
      hostname: 'api.bigship.direct', path, method,
      headers: {
        'Content-Type': 'application/json',
        ...(token ? { Authorization: 'Bearer ' + token } : {}),
        ...(data ? { 'Content-Length': Buffer.byteLength(data) } : {}),
      },
    };
    const r = https.request(opts, resp => {
      let b = '';
      resp.on('data', d => b += d);
      resp.on('end', () => res(b));
    });
    r.on('error', rej);
    if (data) r.write(data);
    r.end();
  });
}

function normalizeStatus(raw) {
  if (!raw) return 'pending';
  const l = raw.toLowerCase();
  if (l.includes('delivered') && !l.includes('rto') && !l.includes('undelivered')) return 'delivered';
  if (l.includes('rto') || l.includes('return to origin') || l.includes('undelivered')) return 'rto';
  if (l.includes('out for delivery') || l.includes('out_for_delivery')) return 'out_for_delivery';
  if (l.includes('transit') || l.includes('in-transit')) return 'in_transit';
  if (l.includes('pickup scheduled') || l.includes('pickup_scheduled')) return 'pickup_scheduled';
  if (l.includes('picked') || l.includes('pickup') || l.includes('rider assigned')) return 'picked_up';
  if (l.includes('cancel')) return 'cancelled';
  return l.replace(/\s+/g, '_');
}

async function main() {
  const loginRes = JSON.parse(await apiReq('POST', '/api/outbound/login', {
    username: 'rishabhprofile26@gmail.com',
    password: 'Towish@123',
    access_key: 'VjxD1QK9fESN0pZDm1KQhnVKaUtkbmQ5WVpHWW5EZkVZSEJEWEJ0b29WbXJpTkpMc0pHZXhoUEp3d3FyRjZQUEd1akhXV0N4Ri9WVDNlV1ZsOHNSSjJXcmVYYWRDdWdQTVJrYnRJekx2Qjg3UkZpTkpydm9DeTd3V2NZPQ=='
  }));
  const token = loginRes.data?.token;
  if (!token) { console.error('Login failed:', loginRes.message); process.exit(1); }
  console.log('Logged in. Fetching all Bigship orders...');

  const allOrders = [];
  let page = 1;
  const perPage = 25;
  while (true) {
    const r = JSON.parse(await apiReq('POST', '/api/outbound/get-order-list', {
      page: String(page), perPage: String(perPage),
      segment_type: 'domestic_b2c', type: '0',
    }, token));
    const batch = r.data?.getOrderList || [];
    allOrders.push(...batch);
    const total = r.data?.totalRecords || 0;
    console.log(`  Page ${page}: ${batch.length} orders (total: ${total})`);
    if (allOrders.length >= total || batch.length === 0) break;
    page++;
  }
  console.log(`Fetched ${allOrders.length} Bigship orders total`);

  const shopifyOrders = await db.order.findMany();
  let matchedExact = 0, matchedFuzzy = 0, unmatched = 0;

  for (const bs of allOrders) {
    const bigshipId = bs.MasterCustomOrderId;
    const awb = bs.awb_number || bs.reference_number || null;
    const courier = bs.courierName || null;
    const status = normalizeStatus(bs.status);
    const shippingCost = parseFloat(bs.totalCharge) || null;
    const orderDate = bs.createdAt ? new Date(bs.createdAt) : null;
    const statusUpdatedAt = bs.updatedAt ? new Date(bs.updatedAt) : null;
    const bsAmount = parseFloat(bs.invoiceTotalAmount) || 0;
    const bsDate = bs.createdAt ? bs.createdAt.slice(0, 10) : null;
    const consigneeName = (bs.consignee?.companyName || '').toLowerCase().trim();

    // InvoiceNo is directly in list response — no detail API needed
    let shopifyOrderName = bs.InvoiceNo?.trim() ? `#${bs.InvoiceNo.trim()}` : null;

    if (shopifyOrderName) {
      matchedExact++;
    } else {
      const match = shopifyOrders.find(so => {
        const soDate = new Date(so.createdAt.getTime() + 5.5 * 3600000).toISOString().slice(0, 10);
        const amountMatch = Math.abs(so.totalPrice - bsAmount) < 50;
        const dateMatch = bsDate && soDate && Math.abs(new Date(bsDate) - new Date(soDate)) <= 86400000;
        const soFirst = so.customerName.split(' ')[0].toLowerCase();
        const bsFirst = consigneeName.split(' ')[0];
        const nameMatch = soFirst.length > 2 && (consigneeName.includes(soFirst) || soFirst.includes(bsFirst));
        return amountMatch && dateMatch && nameMatch;
      });
      if (match) { shopifyOrderName = match.name; matchedFuzzy++; }
      else unmatched++;
    }

    await db.shipment.upsert({
      where: { bigshipOrderId: bigshipId },
      create: { bigshipOrderId: bigshipId, shopifyOrderName, awbNumber: awb, courier, status, shippingCost, orderDate, statusUpdatedAt, lastSynced: new Date() },
      update: { awbNumber: awb, courier, status, shippingCost, orderDate, statusUpdatedAt, lastSynced: new Date(), shopifyOrderName: shopifyOrderName || undefined },
    });
  }

  console.log(`Done! ${allOrders.length} shipments saved.`);
  console.log(`  Exact (InvoiceNo): ${matchedExact}, Fuzzy: ${matchedFuzzy}, Unmatched: ${unmatched}`);
  await db.$disconnect();
}

main().catch(e => { console.error(e); process.exit(1); });
