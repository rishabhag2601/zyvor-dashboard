// Historical seed: Feb 1 - Jun 3 2026
const { PrismaClient } = require('@prisma/client');
const { PrismaLibSql } = require('@prisma/adapter-libsql');
const adapter = new PrismaLibSql({ url: 'file:/app/prisma/dev.db' });
const db = new PrismaClient({ adapter });

function toIST(iso) {
  const d = new Date(iso);
  const ist = new Date(d.getTime() + 5.5 * 60 * 60 * 1000);
  return ist.toISOString().slice(0, 10);
}

function guessItems(price, count) {
  if (count >= 2) return [{ title: 'Round Ottoman', quantity: count }];
  if (price >= 2800) return [{ title: 'Cubical Pouf', quantity: 1 }];
  return [{ title: 'Round Ottoman', quantity: 1 }];
}

const ORDERS = [
  // Feb 1 - Mar 5
  { id: 'gid://shopify/Order/7255824138485', name: '#1131', createdAt: '2026-02-01T17:40:33Z', customerName: 'Arshia saqib', totalPrice: 2699.1, financialStatus: 'PAID', fulfillmentStatus: 'FULFILLED', lineItemCount: 1 },
  { id: 'gid://shopify/Order/7256777425141', name: '#1132', createdAt: '2026-02-02T04:45:56Z', customerName: 'Amit Kumar', totalPrice: 2799, financialStatus: 'PAID', fulfillmentStatus: 'FULFILLED', lineItemCount: 1 },
  { id: 'gid://shopify/Order/7256906105077', name: '#1133', createdAt: '2026-02-02T05:32:49Z', customerName: 'Tina Ratan', totalPrice: 2519.1, financialStatus: 'PAID', fulfillmentStatus: 'FULFILLED', lineItemCount: 1 },
  { id: 'gid://shopify/Order/7257242108149', name: '#1134', createdAt: '2026-02-02T09:40:59Z', customerName: 'Pragna shah', totalPrice: 2999, financialStatus: 'PENDING', fulfillmentStatus: 'FULFILLED', lineItemCount: 1 },
  { id: 'gid://shopify/Order/7259961491701', name: '#1135', createdAt: '2026-02-03T04:11:57Z', customerName: 'Harshavardhan .', totalPrice: 2519.1, financialStatus: 'PAID', fulfillmentStatus: 'FULFILLED', lineItemCount: 1 },
  { id: 'gid://shopify/Order/7260778103029', name: '#1136', createdAt: '2026-02-03T13:04:32Z', customerName: 'Rishabh Agrahari', totalPrice: 2799, financialStatus: 'VOIDED', fulfillmentStatus: 'UNFULFILLED', lineItemCount: 1 },
  { id: 'gid://shopify/Order/7260785967349', name: '#1137', createdAt: '2026-02-03T13:09:20Z', customerName: 'Rishabh Agrahari', totalPrice: 27.99, financialStatus: 'PAID', fulfillmentStatus: 'FULFILLED', lineItemCount: 1 },
  { id: 'gid://shopify/Order/7260805988597', name: '#1138', createdAt: '2026-02-03T13:29:37Z', customerName: 'Sapnashree Bhaskar', totalPrice: 2519.1, financialStatus: 'PAID', fulfillmentStatus: 'FULFILLED', lineItemCount: 1 },
  { id: 'gid://shopify/Order/7263036047605', name: '#1139', createdAt: '2026-02-03T16:16:00Z', customerName: 'MANOJ KUMAR', totalPrice: 2799, financialStatus: 'PENDING', fulfillmentStatus: 'FULFILLED', lineItemCount: 1 },
  { id: 'gid://shopify/Order/7264308920565', name: '#1140', createdAt: '2026-02-04T06:19:32Z', customerName: 'Priyanka Rao', totalPrice: 2519.1, financialStatus: 'PAID', fulfillmentStatus: 'FULFILLED', lineItemCount: 1 },
  { id: 'gid://shopify/Order/7264366362869', name: '#1141', createdAt: '2026-02-04T06:54:52Z', customerName: 'Sakina juzer', totalPrice: 5098, financialStatus: 'PAID', fulfillmentStatus: 'FULFILLED', lineItemCount: 2 },
  { id: 'gid://shopify/Order/7264403849461', name: '#1142', createdAt: '2026-02-04T07:54:17Z', customerName: 'Nandita .', totalPrice: 2799, financialStatus: 'PAID', fulfillmentStatus: 'FULFILLED', lineItemCount: 1 },
  { id: 'gid://shopify/Order/7264554516725', name: '#1143', createdAt: '2026-02-04T10:58:00Z', customerName: 'Mishal furniturewala', totalPrice: 5098, financialStatus: 'PAID', fulfillmentStatus: 'FULFILLED', lineItemCount: 2 },
  { id: 'gid://shopify/Order/7264879640821', name: '#1144', createdAt: '2026-02-04T14:03:54Z', customerName: 'Geeta J', totalPrice: 2519.1, financialStatus: 'PAID', fulfillmentStatus: 'FULFILLED', lineItemCount: 1 },
  { id: 'gid://shopify/Order/7266363048181', name: '#1145', createdAt: '2026-02-05T06:07:09Z', customerName: 'Vimish Mehta', totalPrice: 2519.1, financialStatus: 'PAID', fulfillmentStatus: 'FULFILLED', lineItemCount: 1 },
  { id: 'gid://shopify/Order/7268078289141', name: '#1146', createdAt: '2026-02-06T02:07:56Z', customerName: 'Sandeep Kumar', totalPrice: 5098, financialStatus: 'PAID', fulfillmentStatus: 'FULFILLED', lineItemCount: 2 },
  { id: 'gid://shopify/Order/7268222075125', name: '#1147', createdAt: '2026-02-06T04:15:29Z', customerName: 'Lakshmi Reddy', totalPrice: 5098, financialStatus: 'PAID', fulfillmentStatus: 'FULFILLED', lineItemCount: 2 },
  { id: 'gid://shopify/Order/7270781157621', name: '#1148', createdAt: '2026-02-07T07:42:49Z', customerName: 'Preetinder Sandhu', totalPrice: 2899, financialStatus: 'PAID', fulfillmentStatus: 'FULFILLED', lineItemCount: 1 },
  { id: 'gid://shopify/Order/7271457980661', name: '#1149', createdAt: '2026-02-07T16:37:21Z', customerName: 'Pooja .', totalPrice: 3599.1, financialStatus: 'PAID', fulfillmentStatus: 'FULFILLED', lineItemCount: 1 },
  { id: 'gid://shopify/Order/7273101492469', name: '#1150', createdAt: '2026-02-08T10:15:01Z', customerName: 'Pragna shah', totalPrice: 2799, financialStatus: 'PAID', fulfillmentStatus: 'FULFILLED', lineItemCount: 1 },
  { id: 'gid://shopify/Order/7274590175477', name: '#1151', createdAt: '2026-02-09T04:12:04Z', customerName: 'Pragna shah', totalPrice: 2799, financialStatus: 'PAID', fulfillmentStatus: 'FULFILLED', lineItemCount: 1 },
  { id: 'gid://shopify/Order/7275266572533', name: '#1152', createdAt: '2026-02-09T11:05:29Z', customerName: 'Rama prashanth', totalPrice: 2519.1, financialStatus: 'PAID', fulfillmentStatus: 'FULFILLED', lineItemCount: 1 },
  { id: 'gid://shopify/Order/7275620303093', name: '#1153', createdAt: '2026-02-09T16:14:37Z', customerName: 'Alpa modha', totalPrice: 2799, financialStatus: 'PAID', fulfillmentStatus: 'FULFILLED', lineItemCount: 1 },
  { id: 'gid://shopify/Order/7276889506037', name: '#1154', createdAt: '2026-02-10T06:18:48Z', customerName: 'Zulfi Bhutto', totalPrice: 2799, financialStatus: 'PAID', fulfillmentStatus: 'FULFILLED', lineItemCount: 1 },
  { id: 'gid://shopify/Order/7277079429365', name: '#1155', createdAt: '2026-02-10T09:08:37Z', customerName: 'Geetasree bhowmick', totalPrice: 3999, financialStatus: 'PAID', fulfillmentStatus: 'FULFILLED', lineItemCount: 1 },
  { id: 'gid://shopify/Order/7277140082933', name: '#1156', createdAt: '2026-02-10T10:45:05Z', customerName: 'Ramya Alati', totalPrice: 2519.1, financialStatus: 'PAID', fulfillmentStatus: 'FULFILLED', lineItemCount: 1 },
  { id: 'gid://shopify/Order/7281779146997', name: '#1157', createdAt: '2026-02-12T18:39:50Z', customerName: 'V.Devare .', totalPrice: 2519.1, financialStatus: 'PAID', fulfillmentStatus: 'FULFILLED', lineItemCount: 1 },
  { id: 'gid://shopify/Order/7281925652725', name: '#1158', createdAt: '2026-02-12T20:07:28Z', customerName: 'Paawan Seksaria', totalPrice: 2519.1, financialStatus: 'PAID', fulfillmentStatus: 'FULFILLED', lineItemCount: 1 },
  { id: 'gid://shopify/Order/7283071353077', name: '#1159', createdAt: '2026-02-13T08:29:42Z', customerName: 'Preetinder Sandhu', totalPrice: 2609.1, financialStatus: 'PAID', fulfillmentStatus: 'FULFILLED', lineItemCount: 1 },
  { id: 'gid://shopify/Order/7284777124085', name: '#1160', createdAt: '2026-02-14T02:41:30Z', customerName: 'Dr Shruti Patil', totalPrice: 2519.1, financialStatus: 'PAID', fulfillmentStatus: 'FULFILLED', lineItemCount: 1 },
  { id: 'gid://shopify/Order/7285278474485', name: '#1161', createdAt: '2026-02-14T08:31:54Z', customerName: 'Ishan kapoor', totalPrice: 2519.1, financialStatus: 'PAID', fulfillmentStatus: 'FULFILLED', lineItemCount: 1 },
  { id: 'gid://shopify/Order/7287807574261', name: '#1162', createdAt: '2026-02-15T11:38:03Z', customerName: 'M Cristina HERMOSO', totalPrice: 2519.1, financialStatus: 'PAID', fulfillmentStatus: 'FULFILLED', lineItemCount: 1 },
  { id: 'gid://shopify/Order/7288547115253', name: '#1163', createdAt: '2026-02-15T20:27:57Z', customerName: 'Upasana Shukla', totalPrice: 2519.1, financialStatus: 'PAID', fulfillmentStatus: 'FULFILLED', lineItemCount: 1 },
  { id: 'gid://shopify/Order/7295554650357', name: '#1164', createdAt: '2026-02-19T08:42:22Z', customerName: 'Dola Roychowdhury', totalPrice: 2799, financialStatus: 'PAID', fulfillmentStatus: 'FULFILLED', lineItemCount: 1 },
  { id: 'gid://shopify/Order/7295582568693', name: '#1165', createdAt: '2026-02-19T09:35:11Z', customerName: 'Anisha .', totalPrice: 2799, financialStatus: 'PAID', fulfillmentStatus: 'FULFILLED', lineItemCount: 1 },
  { id: 'gid://shopify/Order/7305836790005', name: '#1166', createdAt: '2026-02-24T13:52:43Z', customerName: 'r.Vinodhini .', totalPrice: 5198, financialStatus: 'PAID', fulfillmentStatus: 'FULFILLED', lineItemCount: 2 },
  { id: 'gid://shopify/Order/7307503730933', name: '#1167', createdAt: '2026-02-25T07:28:53Z', customerName: 'Deepak .', totalPrice: 3999, financialStatus: 'PAID', fulfillmentStatus: 'FULFILLED', lineItemCount: 1 },
  { id: 'gid://shopify/Order/7307628904693', name: '#1168', createdAt: '2026-02-25T09:39:12Z', customerName: 'Swz .', totalPrice: 2499, financialStatus: 'VOIDED', fulfillmentStatus: 'UNFULFILLED', lineItemCount: 1 },
  { id: 'gid://shopify/Order/7307783635189', name: '#1169', createdAt: '2026-02-25T12:53:55Z', customerName: 'Kushagra Hingad', totalPrice: 2499, financialStatus: 'PAID', fulfillmentStatus: 'FULFILLED', lineItemCount: 1 },
  { id: 'gid://shopify/Order/7307988795637', name: '#1170', createdAt: '2026-02-25T15:33:38Z', customerName: 'Ritu Sharma', totalPrice: 2499, financialStatus: 'PAID', fulfillmentStatus: 'FULFILLED', lineItemCount: 1 },
  { id: 'gid://shopify/Order/7309743587573', name: '#1171', createdAt: '2026-02-26T11:24:46Z', customerName: 'Meera M', totalPrice: 2399, financialStatus: 'PAID', fulfillmentStatus: 'FULFILLED', lineItemCount: 1 },
  { id: 'gid://shopify/Order/7311697379573', name: '#1172', createdAt: '2026-02-27T06:37:45Z', customerName: 'Dr sumitra yadav', totalPrice: 4898, financialStatus: 'PAID', fulfillmentStatus: 'FULFILLED', lineItemCount: 2 },
  { id: 'gid://shopify/Order/7320830443765', name: '#1173', createdAt: '2026-03-03T04:16:10Z', customerName: 'Aakash kesarwani', totalPrice: 2499, financialStatus: 'PAID', fulfillmentStatus: 'FULFILLED', lineItemCount: 1 },
  { id: 'gid://shopify/Order/7322725548277', name: '#1174', createdAt: '2026-03-04T00:41:05Z', customerName: 'SHAJAHAN .', totalPrice: 2499, financialStatus: 'PAID', fulfillmentStatus: 'FULFILLED', lineItemCount: 1 },
  { id: 'gid://shopify/Order/7323360723189', name: '#1175', createdAt: '2026-03-04T07:13:07Z', customerName: 'Pushpa Sanghavi', totalPrice: 2499, financialStatus: 'PAID', fulfillmentStatus: 'FULFILLED', lineItemCount: 1 },
  // Mar 4 - Mar 31
  { id: 'gid://shopify/Order/7324262957301', name: '#1176', createdAt: '2026-03-04T17:56:22Z', customerName: 'Nitin Kalra', totalPrice: 2499, financialStatus: 'PENDING', fulfillmentStatus: 'FULFILLED', lineItemCount: 1 },
  { id: 'gid://shopify/Order/7324699590901', name: '#1177', createdAt: '2026-03-04T22:15:16Z', customerName: 'Shashi Taneja', totalPrice: 2499, financialStatus: 'PAID', fulfillmentStatus: 'FULFILLED', lineItemCount: 1 },
  { id: 'gid://shopify/Order/7325037134069', name: '#1178', createdAt: '2026-03-05T02:11:20Z', customerName: 'Roma Roy', totalPrice: 2499, financialStatus: 'PAID', fulfillmentStatus: 'FULFILLED', lineItemCount: 1 },
  { id: 'gid://shopify/Order/7325254353141', name: '#1179', createdAt: '2026-03-05T05:13:53Z', customerName: 'Charmaine .', totalPrice: 2499, financialStatus: 'PENDING', fulfillmentStatus: 'FULFILLED', lineItemCount: 1 },
  { id: 'gid://shopify/Order/7325554049269', name: '#1180', createdAt: '2026-03-05T07:20:21Z', customerName: 'Sudhir Shenoy', totalPrice: 4998, financialStatus: 'PAID', fulfillmentStatus: 'FULFILLED', lineItemCount: 2 },
  { id: 'gid://shopify/Order/7328948093173', name: '#1181', createdAt: '2026-03-06T19:33:56Z', customerName: 'Sanjay Bhatia', totalPrice: 2499, financialStatus: 'PAID', fulfillmentStatus: 'FULFILLED', lineItemCount: 1 },
  { id: 'gid://shopify/Order/7329829355765', name: '#1182', createdAt: '2026-03-07T04:40:59Z', customerName: 'Mona .', totalPrice: 2499, financialStatus: 'PAID', fulfillmentStatus: 'FULFILLED', lineItemCount: 1 },
  { id: 'gid://shopify/Order/7331064021237', name: '#1183', createdAt: '2026-03-07T17:18:32Z', customerName: 'Shiby M Baby', totalPrice: 2499, financialStatus: 'PAID', fulfillmentStatus: 'FULFILLED', lineItemCount: 1 },
  { id: 'gid://shopify/Order/7333026234613', name: '#1184', createdAt: '2026-03-08T12:14:27Z', customerName: 'Nupur Gupta', totalPrice: 2599, financialStatus: 'PAID', fulfillmentStatus: 'FULFILLED', lineItemCount: 1 },
  { id: 'gid://shopify/Order/7333239357685', name: '#1185', createdAt: '2026-03-08T15:26:27Z', customerName: 'Gurpreet Kaur', totalPrice: 2399, financialStatus: 'PAID', fulfillmentStatus: 'FULFILLED', lineItemCount: 1 },
  { id: 'gid://shopify/Order/7335917027573', name: '#1186', createdAt: '2026-03-09T18:04:23Z', customerName: 'Aravind .', totalPrice: 2499, financialStatus: 'PAID', fulfillmentStatus: 'FULFILLED', lineItemCount: 1 },
  { id: 'gid://shopify/Order/7336064418037', name: '#1187', createdAt: '2026-03-09T19:24:19Z', customerName: 'Anuj Shah', totalPrice: 2399, financialStatus: 'PAID', fulfillmentStatus: 'FULFILLED', lineItemCount: 1 },
  { id: 'gid://shopify/Order/7341774405877', name: '#1188', createdAt: '2026-03-12T05:47:58Z', customerName: 'Nekkanti Ramadevi', totalPrice: 5198, financialStatus: 'PAID', fulfillmentStatus: 'FULFILLED', lineItemCount: 2 },
  { id: 'gid://shopify/Order/7342003126517', name: '#1189', createdAt: '2026-03-12T10:13:38Z', customerName: 'Avneet Singh', totalPrice: 4898, financialStatus: 'PAID', fulfillmentStatus: 'FULFILLED', lineItemCount: 2 },
  { id: 'gid://shopify/Order/7342216577269', name: '#1190', createdAt: '2026-03-12T12:09:37Z', customerName: 'Jayeeta Pal', totalPrice: 2499, financialStatus: 'PAID', fulfillmentStatus: 'FULFILLED', lineItemCount: 1 },
  { id: 'gid://shopify/Order/7344026681589', name: '#1191', createdAt: '2026-03-13T06:54:24Z', customerName: 'Santosh Sahni', totalPrice: 2599, financialStatus: 'PAID', fulfillmentStatus: 'FULFILLED', lineItemCount: 1 },
  { id: 'gid://shopify/Order/7344149790965', name: '#1192', createdAt: '2026-03-13T08:53:44Z', customerName: 'Mohammadi Furniturewala', totalPrice: 2499, financialStatus: 'PAID', fulfillmentStatus: 'FULFILLED', lineItemCount: 1 },
  { id: 'gid://shopify/Order/7344474259701', name: '#1193', createdAt: '2026-03-13T13:08:34Z', customerName: 'Vilakuonuo Angami', totalPrice: 2399, financialStatus: 'PAID', fulfillmentStatus: 'FULFILLED', lineItemCount: 1 },
  { id: 'gid://shopify/Order/7344692101365', name: '#1194', createdAt: '2026-03-13T15:34:48Z', customerName: 'Yugal Jain', totalPrice: 2499, financialStatus: 'PAID', fulfillmentStatus: 'FULFILLED', lineItemCount: 1 },
  { id: 'gid://shopify/Order/7346447253749', name: '#1195', createdAt: '2026-03-14T09:15:38Z', customerName: 'Pratik Agarwal', totalPrice: 2399, financialStatus: 'PAID', fulfillmentStatus: 'FULFILLED', lineItemCount: 1 },
  { id: 'gid://shopify/Order/7349073019125', name: '#1196', createdAt: '2026-03-15T08:15:12Z', customerName: 'Sonia Sharma', totalPrice: 7697, financialStatus: 'PAID', fulfillmentStatus: 'FULFILLED', lineItemCount: 3 },
  { id: 'gid://shopify/Order/7349119025397', name: '#1197', createdAt: '2026-03-15T09:33:24Z', customerName: 'Rucha Joshi', totalPrice: 5098, financialStatus: 'PAID', fulfillmentStatus: 'FULFILLED', lineItemCount: 2 },
  { id: 'gid://shopify/Order/7349383823605', name: '#1198', createdAt: '2026-03-15T12:38:37Z', customerName: 'Kavita Dubepatil', totalPrice: 2499, financialStatus: 'PAID', fulfillmentStatus: 'FULFILLED', lineItemCount: 1 },
  { id: 'gid://shopify/Order/7349592588533', name: '#1199', createdAt: '2026-03-15T15:27:17Z', customerName: 'Chirag patel', totalPrice: 3999, financialStatus: 'PAID', fulfillmentStatus: 'FULFILLED', lineItemCount: 1 },
  { id: 'gid://shopify/Order/7352832721141', name: '#1200', createdAt: '2026-03-17T03:38:21Z', customerName: 'vivek negi', totalPrice: 7998, financialStatus: 'PAID', fulfillmentStatus: 'FULFILLED', lineItemCount: 2 },
  { id: 'gid://shopify/Order/7353238192373', name: '#1201', createdAt: '2026-03-17T07:43:35Z', customerName: 'Dr Sushant Wadambe', totalPrice: 2599, financialStatus: 'PAID', fulfillmentStatus: 'FULFILLED', lineItemCount: 1 },
  { id: 'gid://shopify/Order/7354112246005', name: '#1202', createdAt: '2026-03-17T18:38:07Z', customerName: 'Maddy bakhla', totalPrice: 2399, financialStatus: 'PAID', fulfillmentStatus: 'FULFILLED', lineItemCount: 1 },
  { id: 'gid://shopify/Order/7355415396597', name: '#1203', createdAt: '2026-03-18T10:47:16Z', customerName: 'Aman agarwal', totalPrice: 2599, financialStatus: 'PENDING', fulfillmentStatus: 'FULFILLED', lineItemCount: 1 },
  { id: 'gid://shopify/Order/7362130510069', name: '#1204', createdAt: '2026-03-21T12:02:10Z', customerName: 'Navdeep Gandhi', totalPrice: 2499, financialStatus: 'PAID', fulfillmentStatus: 'FULFILLED', lineItemCount: 1 },
  { id: 'gid://shopify/Order/7363881828597', name: '#1205', createdAt: '2026-03-22T04:44:39Z', customerName: 'K Dileep', totalPrice: 2399, financialStatus: 'PAID', fulfillmentStatus: 'FULFILLED', lineItemCount: 1 },
  { id: 'gid://shopify/Order/7366465945845', name: '#1206', createdAt: '2026-03-23T10:20:46Z', customerName: 'Anuja Muley', totalPrice: 2499, financialStatus: 'PAID', fulfillmentStatus: 'FULFILLED', lineItemCount: 1 },
  { id: 'gid://shopify/Order/7366884720885', name: '#1207', createdAt: '2026-03-23T14:56:43Z', customerName: 'Jay Varma', totalPrice: 2599, financialStatus: 'PAID', fulfillmentStatus: 'FULFILLED', lineItemCount: 1 },
  { id: 'gid://shopify/Order/7371319378165', name: '#1208', createdAt: '2026-03-25T08:34:30Z', customerName: 'Rajwinder .', totalPrice: 2599, financialStatus: 'PAID', fulfillmentStatus: 'FULFILLED', lineItemCount: 1 },
  { id: 'gid://shopify/Order/7372347638005', name: '#1209', createdAt: '2026-03-25T20:15:44Z', customerName: 'Hemant Khemka', totalPrice: 2399, financialStatus: 'PAID', fulfillmentStatus: 'FULFILLED', lineItemCount: 1 },
  { id: 'gid://shopify/Order/7372910395637', name: '#1210', createdAt: '2026-03-26T03:02:59Z', customerName: 'Dr S V Rama Mohan Reddy Reddy', totalPrice: 2599, financialStatus: 'PAID', fulfillmentStatus: 'FULFILLED', lineItemCount: 1 },
  { id: 'gid://shopify/Order/7373711376629', name: '#1211', createdAt: '2026-03-26T14:12:55Z', customerName: 'Kalicharan Mahasivabhattu', totalPrice: 2499, financialStatus: 'PAID', fulfillmentStatus: 'FULFILLED', lineItemCount: 1 },
  { id: 'gid://shopify/Order/7375528820981', name: '#1212', createdAt: '2026-03-27T09:22:28Z', customerName: 'Rishabh Towish', totalPrice: 24.99, financialStatus: 'PAID', fulfillmentStatus: 'UNFULFILLED', lineItemCount: 1 },
  { id: 'gid://shopify/Order/7375602581749', name: '#1213', createdAt: '2026-03-27T11:07:16Z', customerName: 'Rishabh Agrahari', totalPrice: 24.99, financialStatus: 'PAID', fulfillmentStatus: 'UNFULFILLED', lineItemCount: 1 },
  { id: 'gid://shopify/Order/7375627878645', name: '#1214', createdAt: '2026-03-27T11:37:11Z', customerName: 'Rishabh Agrahari', totalPrice: 2499, financialStatus: 'VOIDED', fulfillmentStatus: 'UNFULFILLED', lineItemCount: 1 },
  { id: 'gid://shopify/Order/7375854829813', name: '#1215', createdAt: '2026-03-27T14:43:44Z', customerName: 'Gaurav Kumar', totalPrice: 24.99, financialStatus: 'PAID', fulfillmentStatus: 'UNFULFILLED', lineItemCount: 1 },
  { id: 'gid://shopify/Order/7376144662773', name: '#1216', createdAt: '2026-03-27T17:17:14Z', customerName: 'Rohit Khanna', totalPrice: 2599, financialStatus: 'PAID', fulfillmentStatus: 'FULFILLED', lineItemCount: 1 },
  { id: 'gid://shopify/Order/7378155274485', name: '#1217', createdAt: '2026-03-28T16:18:38Z', customerName: 'Anuja M', totalPrice: 2499, financialStatus: 'PAID', fulfillmentStatus: 'FULFILLED', lineItemCount: 1 },
  { id: 'gid://shopify/Order/7379353305333', name: '#1218', createdAt: '2026-03-29T03:36:45Z', customerName: 'Rakesh Choudhari', totalPrice: 2499, financialStatus: 'PAID', fulfillmentStatus: 'FULFILLED', lineItemCount: 1 },
  { id: 'gid://shopify/Order/7379822346485', name: '#1219', createdAt: '2026-03-29T08:30:37Z', customerName: 'Tanvee Singh', totalPrice: 2499, financialStatus: 'PAID', fulfillmentStatus: 'FULFILLED', lineItemCount: 1 },
  { id: 'gid://shopify/Order/7381413724405', name: '#1220', createdAt: '2026-03-30T04:12:36Z', customerName: 'Prakash Gokulanandam', totalPrice: 2499, financialStatus: 'PAID', fulfillmentStatus: 'FULFILLED', lineItemCount: 1 },
  { id: 'gid://shopify/Order/7381759000821', name: '#1221', createdAt: '2026-03-30T06:43:08Z', customerName: 'Vikrant Kabule', totalPrice: 2499, financialStatus: 'PAID', fulfillmentStatus: 'FULFILLED', lineItemCount: 1 },
  { id: 'gid://shopify/Order/7383803035893', name: '#1222', createdAt: '2026-03-31T06:44:03Z', customerName: 'abhijeet Jadhav', totalPrice: 2599, financialStatus: 'VOIDED', fulfillmentStatus: 'UNFULFILLED', lineItemCount: 1 },
  { id: 'gid://shopify/Order/7383864606965', name: '#1223', createdAt: '2026-03-31T07:39:01Z', customerName: 'MADHURI DAFTARDAR', totalPrice: 2599, financialStatus: 'PAID', fulfillmentStatus: 'FULFILLED', lineItemCount: 1 },
  { id: 'gid://shopify/Order/7384365727989', name: '#1224', createdAt: '2026-03-31T15:38:36Z', customerName: 'Shriram Rajendran', totalPrice: 2499, financialStatus: 'PAID', fulfillmentStatus: 'FULFILLED', lineItemCount: 1 },
  { id: 'gid://shopify/Order/7385082462453', name: '#1225', createdAt: '2026-03-31T22:46:02Z', customerName: 'Hemant singh', totalPrice: 4998, financialStatus: 'VOIDED', fulfillmentStatus: 'UNFULFILLED', lineItemCount: 2 },
  // Apr 1 - May 2
  { id: 'gid://shopify/Order/7390345429237', name: '#1226', createdAt: '2026-04-03T05:52:15Z', customerName: 'Rushit Patel', totalPrice: 5198, financialStatus: 'PAID', fulfillmentStatus: 'FULFILLED', lineItemCount: 2 },
  { id: 'gid://shopify/Order/7390850973941', name: '#1227', createdAt: '2026-04-03T12:39:51Z', customerName: 'Mala verma', totalPrice: 4998, financialStatus: 'VOIDED', fulfillmentStatus: 'UNFULFILLED', lineItemCount: 2 },
  { id: 'gid://shopify/Order/7392672088309', name: '#1228', createdAt: '2026-04-04T08:04:42Z', customerName: 'Hemant singh', totalPrice: 4998, financialStatus: 'PENDING', fulfillmentStatus: 'FULFILLED', lineItemCount: 2 },
  { id: 'gid://shopify/Order/7393608270069', name: '#1229', createdAt: '2026-04-04T18:01:01Z', customerName: 'Shubhankar C', totalPrice: 2499, financialStatus: 'PENDING', fulfillmentStatus: 'FULFILLED', lineItemCount: 1 },
  { id: 'gid://shopify/Order/7393751433461', name: '#1230', createdAt: '2026-04-04T19:05:34Z', customerName: 'Faiz Ahmad', totalPrice: 2499, financialStatus: 'PENDING', fulfillmentStatus: 'FULFILLED', lineItemCount: 1 },
  { id: 'gid://shopify/Order/7394835857653', name: '#1231', createdAt: '2026-04-05T05:53:02Z', customerName: 'surendhar Rodda', totalPrice: 4998, financialStatus: 'PAID', fulfillmentStatus: 'FULFILLED', lineItemCount: 2 },
  { id: 'gid://shopify/Order/7396482711797', name: '#1232', createdAt: '2026-04-06T03:59:57Z', customerName: 'Diya Mehra', totalPrice: 2399, financialStatus: 'PAID', fulfillmentStatus: 'FULFILLED', lineItemCount: 1 },
  { id: 'gid://shopify/Order/7398641303797', name: '#1233', createdAt: '2026-04-07T02:46:33Z', customerName: 'Seyie Rio', totalPrice: 2499, financialStatus: 'PENDING', fulfillmentStatus: 'FULFILLED', lineItemCount: 1 },
  { id: 'gid://shopify/Order/7399603732725', name: '#1234', createdAt: '2026-04-07T13:20:55Z', customerName: 'Sujith P S', totalPrice: 2599, financialStatus: 'PENDING', fulfillmentStatus: 'FULFILLED', lineItemCount: 1 },
  { id: 'gid://shopify/Order/7401537896693', name: '#1235', createdAt: '2026-04-08T10:12:20Z', customerName: 'Sumita Marwaha', totalPrice: 2499, financialStatus: 'PENDING', fulfillmentStatus: 'FULFILLED', lineItemCount: 1 },
  { id: 'gid://shopify/Order/7403245043957', name: '#1236', createdAt: '2026-04-09T02:35:08Z', customerName: 'Dsmax Skygrand', totalPrice: 2499, financialStatus: 'PENDING', fulfillmentStatus: 'FULFILLED', lineItemCount: 1 },
  { id: 'gid://shopify/Order/7403265949941', name: '#1237', createdAt: '2026-04-09T02:52:37Z', customerName: 'Neeraj Malhotra', totalPrice: 4998, financialStatus: 'PAID', fulfillmentStatus: 'FULFILLED', lineItemCount: 2 },
  { id: 'gid://shopify/Order/7404177064181', name: '#1238', createdAt: '2026-04-09T12:51:32Z', customerName: 'Nilesh Patil', totalPrice: 2499, financialStatus: 'PAID', fulfillmentStatus: 'FULFILLED', lineItemCount: 1 },
  { id: 'gid://shopify/Order/7405473792245', name: '#1239', createdAt: '2026-04-10T02:25:25Z', customerName: 'Sonali Mishra', totalPrice: 2499, financialStatus: 'PAID', fulfillmentStatus: 'FULFILLED', lineItemCount: 1 },
  { id: 'gid://shopify/Order/7405923500277', name: '#1240', createdAt: '2026-04-10T06:24:32Z', customerName: 'antara sen', totalPrice: 2599, financialStatus: 'VOIDED', fulfillmentStatus: 'UNFULFILLED', lineItemCount: 1 },
  { id: 'gid://shopify/Order/7406114832629', name: '#1241', createdAt: '2026-04-10T09:43:28Z', customerName: 'Manzur Ali', totalPrice: 2599, financialStatus: 'PAID', fulfillmentStatus: 'FULFILLED', lineItemCount: 1 },
  { id: 'gid://shopify/Order/7411127517429', name: '#1242', createdAt: '2026-04-11T05:40:04Z', customerName: 'Savitha K M', totalPrice: 2499, financialStatus: 'PENDING', fulfillmentStatus: 'FULFILLED', lineItemCount: 1 },
  { id: 'gid://shopify/Order/7411255771381', name: '#1243', createdAt: '2026-04-11T07:52:37Z', customerName: 'Vaishali Thakur', totalPrice: 2599, financialStatus: 'PENDING', fulfillmentStatus: 'FULFILLED', lineItemCount: 1 },
  { id: 'gid://shopify/Order/7411730252021', name: '#1244', createdAt: '2026-04-11T14:30:45Z', customerName: 'Roohi Sharma', totalPrice: 2499, financialStatus: 'PAID', fulfillmentStatus: 'FULFILLED', lineItemCount: 1 },
  { id: 'gid://shopify/Order/7414260039925', name: '#1245', createdAt: '2026-04-11T23:41:10Z', customerName: 'Rajesh sheth', totalPrice: 2499, financialStatus: 'VOIDED', fulfillmentStatus: 'UNFULFILLED', lineItemCount: 1 },
  { id: 'gid://shopify/Order/7414870737141', name: '#1246', createdAt: '2026-04-12T06:57:53Z', customerName: 'Jatinder singh', totalPrice: 5198, financialStatus: 'PARTIALLY_PAID', fulfillmentStatus: 'FULFILLED', lineItemCount: 2 },
  { id: 'gid://shopify/Order/7415416226037', name: '#1247', createdAt: '2026-04-12T14:56:26Z', customerName: 'Gurmit Kaur', totalPrice: 2599, financialStatus: 'PAID', fulfillmentStatus: 'FULFILLED', lineItemCount: 1 },
  { id: 'gid://shopify/Order/7415896801525', name: '#1248', createdAt: '2026-04-12T19:39:59Z', customerName: 'Dr Reeta Thakur', totalPrice: 5198, financialStatus: 'PARTIALLY_PAID', fulfillmentStatus: 'FULFILLED', lineItemCount: 2 },
  { id: 'gid://shopify/Order/7416472469749', name: '#1249', createdAt: '2026-04-13T02:12:07Z', customerName: 'V a karnavat', totalPrice: 2599, financialStatus: 'VOIDED', fulfillmentStatus: 'UNFULFILLED', lineItemCount: 1 },
  { id: 'gid://shopify/Order/7416588927221', name: '#1250', createdAt: '2026-04-13T03:59:38Z', customerName: 'KIDAN CHOUDHARY', totalPrice: 2599, financialStatus: 'PENDING', fulfillmentStatus: 'FULFILLED', lineItemCount: 1 },
  { id: 'gid://shopify/Order/7416588927221', name: '#1251', createdAt: '2026-04-13T15:38:58Z', customerName: 'Sunita mistry', totalPrice: 2599, financialStatus: 'PENDING', fulfillmentStatus: 'FULFILLED', lineItemCount: 1 },
  { id: 'gid://shopify/Order/7417613484277', name: '#1251b', createdAt: '2026-04-13T15:38:58Z', customerName: 'Sunita mistry', totalPrice: 2599, financialStatus: 'PENDING', fulfillmentStatus: 'FULFILLED', lineItemCount: 1 },
  { id: 'gid://shopify/Order/7417744294133', name: '#1252', createdAt: '2026-04-13T16:55:13Z', customerName: 'Naveen Bisht', totalPrice: 5198, financialStatus: 'PARTIALLY_PAID', fulfillmentStatus: 'FULFILLED', lineItemCount: 2 },
  { id: 'gid://shopify/Order/7425545863413', name: '#1253', createdAt: '2026-04-17T03:18:36Z', customerName: 'Shriram Rajendran', totalPrice: 2599, financialStatus: 'PENDING', fulfillmentStatus: 'FULFILLED', lineItemCount: 1 },
  { id: 'gid://shopify/Order/7433834168565', name: '#1254', createdAt: '2026-04-20T18:00:45Z', customerName: 'Prakash Raj', totalPrice: 2499, financialStatus: 'PENDING', fulfillmentStatus: 'FULFILLED', lineItemCount: 1 },
  { id: 'gid://shopify/Order/7434022125813', name: '#1255', createdAt: '2026-04-20T19:34:08Z', customerName: 'Bathrunisha .', totalPrice: 2349, financialStatus: 'PAID', fulfillmentStatus: 'FULFILLED', lineItemCount: 1 },
  { id: 'gid://shopify/Order/7437236076789', name: '#1256', createdAt: '2026-04-22T08:07:05Z', customerName: 'Arthi karthikeyan', totalPrice: 2599, financialStatus: 'PENDING', fulfillmentStatus: 'FULFILLED', lineItemCount: 1 },
  { id: 'gid://shopify/Order/7439685320949', name: '#1257', createdAt: '2026-04-23T09:19:28Z', customerName: 'Aarti V.T.', totalPrice: 2449, financialStatus: 'PAID', fulfillmentStatus: 'FULFILLED', lineItemCount: 1 },
  { id: 'gid://shopify/Order/7444685553909', name: '#1258', createdAt: '2026-04-25T05:57:28Z', customerName: 'Ruchika Khajuria', totalPrice: 2349, financialStatus: 'PAID', fulfillmentStatus: 'FULFILLED', lineItemCount: 1 },
  { id: 'gid://shopify/Order/7445135229173', name: '#1259', createdAt: '2026-04-25T11:26:07Z', customerName: 'Saluja .', totalPrice: 2449, financialStatus: 'PAID', fulfillmentStatus: 'FULFILLED', lineItemCount: 1 },
  { id: 'gid://shopify/Order/7447774134517', name: '#1260', createdAt: '2026-04-26T15:58:14Z', customerName: 'Pritesh .', totalPrice: 2499, financialStatus: 'PAID', fulfillmentStatus: 'FULFILLED', lineItemCount: 1 },
  { id: 'gid://shopify/Order/7493957353717', name: '#1261', createdAt: '2026-04-29T16:18:13Z', customerName: 'Rishabh Agrahari', totalPrice: 2499, financialStatus: 'VOIDED', fulfillmentStatus: 'UNFULFILLED', lineItemCount: 1 },
  { id: 'gid://shopify/Order/7493999067381', name: '#1262', createdAt: '2026-04-29T16:41:06Z', customerName: 'Gaurav Kumar', totalPrice: 2499, financialStatus: 'VOIDED', fulfillmentStatus: 'UNFULFILLED', lineItemCount: 1 },
  { id: 'gid://shopify/Order/7496193671413', name: '#1263', createdAt: '2026-04-30T15:18:59Z', customerName: 'Shradha .', totalPrice: 2399, financialStatus: 'PENDING', fulfillmentStatus: 'FULFILLED', lineItemCount: 1 },
  { id: 'gid://shopify/Order/7497415426293', name: '#1264', createdAt: '2026-05-01T02:51:20Z', customerName: 'Abhijit Deshpande', totalPrice: 2449, financialStatus: 'PAID', fulfillmentStatus: 'FULFILLED', lineItemCount: 1 },
  { id: 'gid://shopify/Order/7497590571253', name: '#1265', createdAt: '2026-05-01T04:24:37Z', customerName: 'Chirag Patil', totalPrice: 4748, financialStatus: 'PAID', fulfillmentStatus: 'FULFILLED', lineItemCount: 2 },
  { id: 'gid://shopify/Order/7501149241589', name: '#1266', createdAt: '2026-05-02T11:48:30Z', customerName: 'Sonal Santoshkumar', totalPrice: 4948, financialStatus: 'PAID', fulfillmentStatus: 'FULFILLED', lineItemCount: 2 },
  { id: 'gid://shopify/Order/7501734314229', name: '#1267', createdAt: '2026-05-02T17:22:20Z', customerName: 'PRASOON CHARUTHA', totalPrice: 2449, financialStatus: 'PAID', fulfillmentStatus: 'FULFILLED', lineItemCount: 1 },
];

// Raw Meta data from MCP — parse on the fly
const RAW_META = [
  ['1 February 2026','1,765.66','5,085','100','1.97','2','3.23'],
  ['2 February 2026','1,548.25','4,153','86','2.07','3','5.37'],
  ['3 February 2026','1,469.87','3,765','89','2.36','5','7.26'],
  ['4 February 2026','1,465.65','3,296','60','1.82','5','12.30'],
  ['5 February 2026','1,431.46','3,848','94','2.44','1','1.76'],
  ['6 February 2026','1,442.28','3,767','60','1.59','2','7.07'],
  ['7 February 2026','2,327.97','7,305','114','1.56','2','2.79'],
  ['8 February 2026','2,509.86','7,115','121','1.70','1','1.12'],
  ['9 February 2026','2,615.11','7,181','114','1.59','3','3.10'],
  ['10 February 2026','2,785.44','7,996','130','1.63','3','3.34'],
  ['11 February 2026','2,589.43','8,602','133','1.55','0','0'],
  ['12 February 2026','1,624.63','3,956','64','1.62','0','0'],
  ['13 February 2026','1,659.75','4,651','97','2.09','3','4.61'],
  ['14 February 2026','1,473.50','3,807','77','2.02','2','3.42'],
  ['15 February 2026','1,794.57','4,777','101','2.11','1','1.40'],
  ['16 February 2026','1,581.81','4,434','83','1.87','1','1.59'],
  ['17 February 2026','1,542.73','5,719','107','1.87','0','0'],
  ['18 February 2026','1,342.82','4,737','81','1.71','0','0'],
  ['19 February 2026','871.49','1,912','63','3.29','2','6.42'],
  ['20 February 2026','776.86','1,421','36','2.53','0','0'],
  ['21 February 2026','728.22','1,481','53','3.58','0','0'],
  ['22 February 2026','1,590.05','4,682','84','1.79','0','0'],
  ['23 February 2026','501.59','1,206','20','1.66','0','0'],
  ['24 February 2026','1,740.49','3,065','76','2.48','1','2.99'],
  ['25 February 2026','1,407.46','2,373','66','2.78','2','4.62'],
  ['26 February 2026','1,286.63','2,227','67','3.01','1','1.86'],
  ['27 February 2026','1,289.20','4,673','80','1.71','1','3.80'],
  ['28 February 2026','1,045.00','1,992','68','3.41','0','0'],
  ['1 March 2026','1,143.52','2,347','68','2.90','0','0'],
  ['2 March 2026','2,153.27','4,541','90','1.98','0','0'],
  ['3 March 2026','2,244.73','4,075','117','2.87','1','1.11'],
  ['4 March 2026','872.49','1,729','52','3.01','3','8.59'],
  ['5 March 2026','869.39','2,303','74','3.21','3','11.50'],
  ['6 March 2026','1,370.05','4,032','73','1.81','0','0'],
  ['7 March 2026','1,132.02','3,633','58','1.60','3','6.62'],
  ['8 March 2026','1,082.44','3,377','54','1.60','1','2.22'],
  ['9 March 2026','1,101.39','3,903','60','1.54','0','0'],
  ['10 March 2026','1,911.86','5,748','89','1.55','1','1.25'],
  ['11 March 2026','969.18','3,790','72','1.90','0','0'],
  ['12 March 2026','1,816.30','5,561','112','2.01','1','2.86'],
  ['13 March 2026','1,633.84','4,965','81','1.63','4','6.12'],
  ['14 March 2026','2,039.14','5,975','76','1.27','1','1.18'],
  ['15 March 2026','2,173.09','5,524','122','2.21','3','7.73'],
  ['16 March 2026','2,035.71','5,484','90','1.64','0','0'],
  ['17 March 2026','2,033.27','6,352','116','1.83','2','5.21'],
  ['18 March 2026','1,442.57','4,394','95','2.16','2','3.46'],
  ['19 March 2026','1,360.25','3,967','71','1.79','0','0'],
  ['20 March 2026','1,203.82','3,421','69','2.02','0','0'],
  ['21 March 2026','1,198.11','4,478','75','1.67','1','2.09'],
  ['22 March 2026','1,603.11','5,163','80','1.55','1','1.50'],
  ['23 March 2026','2,011.80','6,278','97','1.55','2','2.53'],
  ['24 March 2026','1,270.88','3,709','76','2.05','0','0'],
  ['25 March 2026','1,590.45','2,556','110','4.30','1','1.63'],
  ['26 March 2026','1,710.00','3,061','143','4.67','3','4.38'],
  ['27 March 2026','1,064.04','2,597','68','2.62','3','4.81'],
  ['28 March 2026','921.58','2,516','54','2.15','1','2.71'],
  ['29 March 2026','1,214.05','3,366','100','2.97','2','4.12'],
  ['30 March 2026','1,090.00','3,526','82','2.33','2','4.59'],
  ['31 March 2026','1,024.71','3,209','88','2.74','3','7.51'],
  ['1 April 2026','942.36','3,064','79','2.58','1','5.30'],
  ['2 April 2026','940.99','2,972','74','2.49','0','0'],
  ['3 April 2026','1,293.04','4,689','143','3.05','2','7.89'],
  ['4 April 2026','1,271.33','5,194','130','2.50','2','5.90'],
  ['5 April 2026','1,429.80','5,594','139','2.48','2','5.24'],
  ['6 April 2026','1,311.49','5,681','146','2.57','1','1.83'],
  ['7 April 2026','1,315.85','6,062','170','2.80','1','1.98'],
  ['8 April 2026','1,145.99','4,609','120','2.60','1','2.18'],
  ['9 April 2026','2,072.39','7,025','164','2.33','3','4.82'],
  ['10 April 2026','1,966.23','6,751','173','2.56','3','3.91'],
  ['11 April 2026','1,499.76','5,435','157','2.89','3','5.07'],
  ['12 April 2026','1,811.92','7,705','199','2.58','2','2.81'],
  ['13 April 2026','1,756.10','7,132','178','2.50','2','2.96'],
  ['14 April 2026','1,574.35','6,868','162','2.36','0','0'],
  ['15 April 2026','1,783.84','7,762','199','2.56','0','0'],
  ['16 April 2026','74.30','318','6','1.89','0','0'],
  ['17 April 2026','905.17','2,324','65','2.80','1','2.87'],
  ['18 April 2026','844.38','2,929','88','3.00','0','0'],
  ['19 April 2026','855.96','2,856','100','3.50','0','0'],
  ['20 April 2026','947.08','2,524','70','2.77','1','2.64'],
  ['21 April 2026','1,040.78','3,313','76','2.29','1','2.26'],
  ['22 April 2026','915.46','2,798','110','3.93','1','2.84'],
  ['23 April 2026','847.63','2,470','101','4.09','1','2.89'],
  ['24 April 2026','830.84','2,152','96','4.46','0','0'],
  ['25 April 2026','769.95','2,756','71','2.58','2','6.23'],
  ['26 April 2026','975.78','2,735','126','4.61','1','2.56'],
  ['27 April 2026','902.87','2,763','78','2.82','0','0'],
  ['28 April 2026','907.51','2,671','91','3.41','0','0'],
  ['29 April 2026','785.23','2,565','93','3.63','1','3.18'],
  ['30 April 2026','670.89','2,178','69','3.17','1','3.58'],
  ['1 May 2026','1,024.25','2,975','101','3.39','2','7.03'],
  ['2 May 2026','1,636.11','5,749','149','2.59','1','1.50'],
  ['3 May 2026','1,550.04','5,138','158','3.08','2','3.22'],
  ['4 May 2026','1,500.61','4,430','109','2.46','1','1.67'],
  ['5 May 2026','1,553.26','4,636','129','2.78','1','1.67'],
  ['6 May 2026','1,610.68','5,910','177','2.99','3','4.56'],
  ['7 May 2026','1,654.60','5,040','172','3.41','4','7.46'],
  ['8 May 2026','1,745.20','4,875','160','3.28','4','5.64'],
  ['9 May 2026','1,322.26','4,377','144','3.29','3','8.51'],
  ['10 May 2026','1,791.42','5,569','183','3.29','3','4.30'],
  ['11 May 2026','1,652.41','6,111','193','3.16','1','1.51'],
  ['12 May 2026','2,026.42','6,311','154','2.44','2','3.95'],
  ['13 May 2026','2,150.93','5,725','198','3.46','5','6.09'],
  ['14 May 2026','1,895.15','5,585','179','3.21','1','1.32'],
  ['15 May 2026','1,854.44','6,556','188','2.87','4','7.06'],
  ['16 May 2026','1,720.89','6,775','199','2.94','2','3.11'],
  ['17 May 2026','1,943.52','7,881','228','2.89','5','8.08'],
  ['18 May 2026','1,876.46','8,511','243','2.86','1','1.33'],
  ['19 May 2026','1,760.19','5,686','191','3.36','0','0'],
  ['20 May 2026','2,374.88','7,800','229','2.94','2','2.04'],
  ['21 May 2026','2,349.31','7,125','222','3.12','2','2.06'],
  ['22 May 2026','2,119.93','6,201','194','3.13','1','1.18'],
  ['23 May 2026','2,125.53','6,168','201','3.26','1','1.18'],
  ['24 May 2026','2,117.67','7,316','210','2.87','2','4.48'],
  ['25 May 2026','2,350.61','8,209','230','2.80','2','2.13'],
  ['26 May 2026','2,461.42','9,209','252','2.74','6','6.94'],
  ['27 May 2026','2,209.81','7,488','188','2.51','1','1.06'],
  ['28 May 2026','2,395.45','7,160','201','2.81','3','3.28'],
  ['29 May 2026','2,252.02','7,288','178','2.44','1','1.04'],
  ['30 May 2026','2,446.88','8,096','234','2.89','1','1.02'],
  ['31 May 2026','2,506.01','8,502','249','2.93','3','3.83'],
  ['1 June 2026','2,664.30','8,284','228','2.75','1','0.88'],
  ['2 June 2026','2,575.74','8,388','231','2.75','2','2.27'],
  ['3 June 2026','955.30','2,445','66','2.70','0','0'],
];

const MONTHS = {January:1,February:2,March:3,April:4,May:5,June:6,July:7,August:8,September:9,October:10,November:11,December:12};

function parseMetaDate(s) {
  const parts = s.split(' ');
  const d = parts[0], m = parts[1], y = parts[2];
  return `${y}-${String(MONTHS[m]).padStart(2,'0')}-${String(parseInt(d)).padStart(2,'0')}`;
}

async function main() {
  console.log('Seeding', ORDERS.length, 'orders and', RAW_META.length, 'meta rows...');

  // Upsert orders
  for (const o of ORDERS) {
    await db.order.upsert({
      where: { id: o.id },
      create: {
        id: o.id, name: o.name,
        createdAt: new Date(o.createdAt),
        customerName: o.customerName,
        totalPrice: o.totalPrice,
        financialStatus: o.financialStatus,
        fulfillmentStatus: o.fulfillmentStatus,
        lineItemCount: o.lineItemCount,
        lineItems: JSON.stringify(guessItems(o.totalPrice, o.lineItemCount)),
      },
      update: {
        financialStatus: o.financialStatus,
        fulfillmentStatus: o.fulfillmentStatus,
      },
    });
  }
  console.log('Orders done. Recomputing daily shopify metrics...');

  // Recompute all daily shopify metrics from full order table
  const allOrders = await db.order.findMany();
  const byDate = {};
  for (const o of allOrders) {
    const d = toIST(o.createdAt.toISOString());
    if (!byDate[d]) byDate[d] = { orders: 0, revenue: 0 };
    byDate[d].orders++;
    byDate[d].revenue += o.totalPrice;
  }
  for (const [date, { orders, revenue }] of Object.entries(byDate)) {
    await db.dailyMetric.upsert({
      where: { date },
      create: { date, shopifyOrders: orders, shopifyRevenue: revenue },
      update: { shopifyOrders: orders, shopifyRevenue: revenue },
    });
  }

  // Upsert meta insights
  for (const row of RAW_META) {
    const [dateStr, spendRaw, impRaw, clicksRaw, ctrRaw, purchasesRaw, roasRaw] = row;
    const date = parseMetaDate(dateStr);
    const spend = parseFloat(spendRaw.replace(/,/g, ''));
    const impressions = parseInt(impRaw.replace(/,/g, ''));
    const clicks = parseInt(clicksRaw.replace(/,/g, ''));
    const ctr = parseFloat(ctrRaw);
    const purchases = parseInt(purchasesRaw) || 0;
    const roas = parseFloat(roasRaw) || 0;
    await db.dailyMetric.upsert({
      where: { date },
      create: { date, metaSpend: spend, impressions, clicks, ctr, purchases, roas },
      update: { metaSpend: spend, impressions, clicks, ctr, purchases, roas },
    });
  }

  const totalOrders = await db.order.count();
  const totalMetrics = await db.dailyMetric.count();
  console.log('Done! DB now has', totalOrders, 'orders,', totalMetrics, 'daily metric rows');
  await db.$disconnect();
}

main().catch(e => { console.error(e); process.exit(1); });
