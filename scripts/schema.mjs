import { ddl, readSaving } from '../src/store.js';
console.log([...ddl, ...readSaving].join(';\n') + ';');
