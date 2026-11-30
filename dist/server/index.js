const API_ROOT = 'https://test.ooobs.ru/api/v3';
const MIN_CLIENT_AMOUNT = 200;

async function fetchPage(source, page, token, fetcher) {
  const url = new URL(API_ROOT + '/' + source);
  url.searchParams.set('page', page);
  const response = await fetcher(url, {
    headers: {'X-Auth-Token': token, Accept: 'application/json'},
    signal: AbortSignal.timeout(10000),
  });
  if (!response.ok) throw new Error(source + ' page ' + page + ': HTTP ' + response.status);
  const data = await response.json();
  if (!Array.isArray(data.items)) throw new Error('Invalid items for ' + source + ' page ' + page);
  return data;
}

export async function fetchSource(source, token, fetcher = fetch) {
  const first = await fetchPage(source, 1, token, fetcher);
  if (!Number.isSafeInteger(first.total_pages) || first.total_pages < 0) {
    throw new Error('Invalid page count for ' + source);
  }
  const items = [...first.items];
  for (let page = 2; page <= first.total_pages; page += 6) {
    const pages = Array.from({length: Math.min(6, first.total_pages - page + 1)}, (_, i) => page + i);
    const results = await Promise.all(pages.map(number => fetchPage(source, number, token, fetcher)));
    for (const result of results) items.push(...result.items);
  }
  if (Number.isSafeInteger(first.total) && items.length !== first.total) {
    throw new Error('Incomplete collection for ' + source);
  }
  return items;
}

export function normalizePhone(value) {
  if (typeof value !== 'string' || !/^\+?[\d\s().-]+$/.test(value.trim())) return null;
  let digits = value.replace(/\D/g, '');
  if (digits.length === 11 && /^[78]/.test(digits)) digits = digits.slice(1);
  if (digits.length !== 10 || !/^[3489]\d{9}$/.test(digits)) return null;
  return '+7' + digits;
}

export function normalizeEmail(value) {
  if (typeof value !== 'string') return null;
  const email = value.trim().toLowerCase();
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ? email : null;
}

function uniqueContacts(values, normalize) {
  return [...new Set(values.map(normalize).filter(Boolean))];
}

function timestamp(value) {
  const parsed = Date.parse(value);
  return Number.isNaN(parsed) ? -Infinity : parsed;
}

function normalizeRecord(row, source) {
  const crm = source === 'crm';
  const phones = uniqueContacts(crm ? [row.phone] : (row.contacts?.phones ?? []), normalizePhone);
  const emails = uniqueContacts(crm ? [row.email] : (row.contacts?.emails ?? []), normalizeEmail);
  if ((crm && row.status === 'spam') || (!phones.length && !emails.length)) return null;
  const amount = Number(crm ? row.amount : row.balance);
  return {
    source,
    name: crm ? row.name : row.full_name,
    time: timestamp(crm ? row.updated_at : row.changed),
    amount: Number.isFinite(amount) ? amount : 0,
    contacts: [...phones, ...emails],
  };
}

function groupContacts(records) {
  const groups = new Map();
  records.forEach((record, index) => {
    for (const contact of record.contacts) {
      if (!groups.has(contact)) groups.set(contact, []);
      groups.get(contact).push(index);
    }
  });
  return groups;
}

function buildComponents(size, groups, excluded) {
  const parents = Array.from({length: size}, (_, index) => index);
  const sizes = parents.map(() => 1);
  function root(index) {
    while (parents[index] !== index) {
      parents[index] = parents[parents[index]];
      index = parents[index];
    }
    return index;
  }
  for (const [contact, [first, ...others]] of groups) {
    if (excluded.has(contact)) continue;
    for (const other of others) {
      let left = root(first);
      let right = root(other);
      if (left === right) continue;
      if (sizes[left] < sizes[right]) [left, right] = [right, left];
      parents[right] = left;
      sizes[left] += sizes[right];
    }
  }
  return parents.map((_, index) => root(index));
}

export function findSharedContacts(records, groups = groupContacts(records)) {
  const candidates = new Set([...groups].filter(([, indexes]) => indexes.length >= 3).map(([contact]) => contact));
  const baseline = buildComponents(records.length, groups, candidates);
  const shared = new Set();
  for (const contact of candidates) {
    const identities = new Map();
    for (const index of groups.get(contact)) {
      const component = baseline[index];
      const name = String(records[index].name ?? '').trim().toLowerCase().replace(/ё/g, 'е').replace(/\s+/g, ' ');
      if (!identities.has(component)) identities.set(component, new Set());
      if (name) identities.get(component).add(name);
    }
    const names = new Set([...identities.values()].flatMap(values => [...values]));
    if (identities.size >= 3 && names.size >= 3) shared.add(contact);
  }
  return shared;
}

export function reconcile(crmRows, erpRows) {
  const records = [
    ...crmRows.map(row => normalizeRecord(row, 'crm')),
    ...erpRows.map(row => normalizeRecord(row, 'erp')),
  ].filter(Boolean);
  const groups = groupContacts(records);
  const shared = findSharedContacts(records, groups);
  const roots = buildComponents(records.length, groups, shared);
  const clientsByRoot = new Map();

  records.forEach((record, index) => {
    const root = roots[index];
    if (!clientsByRoot.has(root)) {
      clientsByRoot.set(root, {name: record.name, time: record.time, amount: 0, contacts: new Set(), sources: new Set()});
    }
    const client = clientsByRoot.get(root);
    if (record.time > client.time) {
      client.name = record.name;
      client.time = record.time;
    }
    client.amount += record.amount;
    client.sources.add(record.source);
    for (const contact of record.contacts) {
      if (!shared.has(contact)) client.contacts.add(contact);
    }
  });

  const clients = [...clientsByRoot.values()]
    .filter(client => client.amount >= MIN_CLIENT_AMOUNT)
    .map(({name, amount, contacts, sources}) => ({
      name,
      phones: [...contacts].filter(contact => contact.startsWith('+')).sort(),
      emails: [...contacts].filter(contact => !contact.startsWith('+')).sort(),
      amount,
      sources: [...sources].sort(),
    }));

  const stats = {
    crm_fetched: crmRows.length,
    erp_fetched: erpRows.length,
    records_dropped: crmRows.length + erpRows.length - records.length,
    duplicates_merged: records.length - clientsByRoot.size,
    unique_clients: clients.length,
  };
  return {result: {clients, stats}, shared: [...shared].sort()};
}

export default {
  async fetch(request, env) {
    const {pathname} = new URL(request.url);
    if (request.method !== 'GET') return new Response('Method not allowed', {status: 405, headers: {Allow: 'GET'}});
    if (pathname !== '/result' && pathname !== '/') return new Response('Not found', {status: 404});
    if (!env.OOOBS_API_TOKEN) return Response.json({error: 'Source API is not configured'}, {status: 503});
    try {
      const [crm, erp] = await Promise.all([
        fetchSource('crm', env.OOOBS_API_TOKEN),
        fetchSource('erp', env.OOOBS_API_TOKEN),
      ]);
      const {result} = reconcile(crm, erp);
      return Response.json(result, {headers: {'Cache-Control': 'no-store'}});
    } catch (error) {
      console.error(error.message);
      return Response.json({error: 'Could not load client sources'}, {status: 502});
    }
  },
};
