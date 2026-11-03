// node --test için: mevcut testler Türkçe hata metinlerini doğrular, bu yüzden Türkçe katalog
// yüklenir (Python testlerindeki "dil": "tr" ayarının karşılığı). Yeni testler dili kendisi seçer.
import {readFileSync} from 'node:fs';
import {setMessages} from './i18n.js';
const read = code => JSON.parse(readFileSync(new URL(`./_locales/${code}/messages.json`, import.meta.url), 'utf8'));
setMessages('tr', read('tr'), read('en'));
