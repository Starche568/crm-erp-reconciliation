import {writeFile} from 'node:fs/promises';
import {fetchSource, reconcile} from './dist/server/index.js';

const token = process.env.OOOBS_API_TOKEN;
if (!token) throw new Error('Set OOOBS_API_TOKEN to the source API token');

const [crm, erp] = await Promise.all([
  fetchSource('crm', token),
  fetchSource('erp', token),
]);
const {result, shared} = reconcile(crm, erp);
await writeFile('result.json', JSON.stringify(result, null, 2) + '\n');
console.log(JSON.stringify({stats: result.stats, shared}, null, 2));
