import {readFileSync} from 'node:fs';
import {createLocalStore} from '../extension/local-store.js';
import {t} from '../extension/i18n.js';

const {steps, instant} = JSON.parse(readFileSync(0, 'utf8'));
let records = {};
let nextId = 0;
const adapter = {
  async load() { return records; },
  async commit({puts, deletes}) {
    records = {...records, ...puts};
    for (const key of deletes) delete records[key];
  }
};
const store = createLocalStore({
  adapter, t, now: () => new Date(instant),
  uid: () => 'B' + String(++nextId).padStart(25, '0')
});
const outcomes = [];

function resolve(value) {
  if (Array.isArray(value)) return value.map(resolve);
  if (!value || typeof value !== 'object') return value;
  if (Object.hasOwn(value, '$ref')) {
    const [index, ...keys] = value.$ref;
    return keys.reduce((result, key) => result[key], outcomes[index].result);
  }
  return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, resolve(item)]));
}

for (const step of steps) {
  const request = resolve(step);
  try {
    outcomes.push({result: await store.run(request)});
  } catch (error) {
    outcomes.push({error: error.message});
  }
}
process.stdout.write(JSON.stringify(outcomes));
