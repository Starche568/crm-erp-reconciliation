import test from 'node:test';
import assert from 'node:assert/strict';
import {fetchSource, reconcile} from './dist/server/index.js';

test('объединяет по цепочке, берёт последнее имя и исключает спам', () => {
  const crm = [
    {name: 'Раннее имя', phone: '8 (999) 123-45-67', email: ' CLIENT@example.com ', amount: 110, updated_at: '2026-01-01'},
    {name: 'Последнее имя', email: 'client@example.com', amount: 200, updated_at: '2026-01-03'},
    {name: 'Спам', phone: '+79991234567', amount: 800, status: 'spam'},
    {name: 'Без контактов', phone: '123', email: ''},
  ];
  const erp = [
    {full_name: 'Промежуточное имя', contacts: {phones: ['+79991234567']}, balance: 150, changed: '2026-01-02'},
  ];
  const expected = {
    clients: [{
      name: 'Последнее имя', phones: ['+79991234567'], emails: ['client@example.com'], amount: 460, sources: ['crm', 'erp'],
    }],
    stats: {crm_fetched: 4, erp_fetched: 1, records_dropped: 2, duplicates_merged: 2, unique_clients: 1},
  };
  assert.deepEqual(reconcile(crm, erp), {result: expected, shared: []});
  assert.deepEqual(reconcile(crm, erp).result, expected);
});

test('исключает общий номер и оставляет самостоятельных клиентов', () => {
  const crm = ['Первый', 'Второй', 'Третий'].map((name, index) => ({
    name, phone: '+74951234567', email: 'client' + index + '@example.com', amount: 300,
  }));
  const {result, shared} = reconcile(crm, []);
  assert.deepEqual(shared, ['+74951234567']);
  assert.deepEqual(result.clients.map(client => client.phones), [[], [], []]);
  assert.equal(result.stats.duplicates_merged, 0);
});

test('забирает все страницы с токеном', async () => {
  const requested = [];
  const items = await fetchSource('crm', 'test-token', async (url, options) => {
    const page = Number(url.searchParams.get('page'));
    assert.equal(options.headers['X-Auth-Token'], 'test-token');
    requested.push(page);
    return Response.json({page, total_pages: 3, total: 3, items: [{id: page}]});
  });
  assert.deepEqual(requested, [1, 2, 3]);
  assert.deepEqual(items.map(item => item.id), [1, 2, 3]);
});

test('фильтрует суммы после объединения и не меняет счётчик дублей', () => {
  const crm = [
    {name: 'Ровно 200', email: 'first@example.com', amount: 80},
    {name: 'Ровно 200', email: 'first@example.com', amount: 120},
    {name: 'Меньше 200', email: 'second@example.com', amount: 99},
    {name: 'Меньше 200', email: 'second@example.com', amount: 100},
  ];
  const {result} = reconcile(crm, []);
  assert.deepEqual(result.clients.map(({amount}) => amount), [200]);
  assert.equal(result.stats.duplicates_merged, 2);
  assert.equal(result.stats.records_dropped, 0);
  assert.equal(result.stats.unique_clients, 1);
});
