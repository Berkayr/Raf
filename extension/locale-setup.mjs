// The existing regression tests assert Turkish translations.
// Individual i18n tests select their own catalog.
import {readFileSync} from 'node:fs';
import {setMessages} from './i18n.js';
const read = code => JSON.parse(readFileSync(new URL(`./_locales/${code}/messages.json`, import.meta.url), 'utf8'));
setMessages('tr', read('tr'), read('en'));
