import assert from 'node:assert/strict';
import {test} from 'node:test';
import {prepareImport} from './import-export.js';

test('pasted Raf JSON with a byte-order mark is still a Raf export', () => {
  assert.equal(prepareImport('\uFEFF{"format":"raf-export","version":1,"files":{}}').op, 'import_library');
});
