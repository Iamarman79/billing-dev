// Writes the committed API contract: `pnpm contracts:generate` (IMP-03).
// A unit test fails when docs/contracts/openapi.v1.json is out of date.
import { writeFileSync } from 'node:fs';
import { buildOpenApiDocument } from './src/openapi.js';

const target = new URL('../../docs/contracts/openapi.v1.json', import.meta.url);
writeFileSync(target, `${JSON.stringify(buildOpenApiDocument(), null, 2)}\n`);
process.stdout.write(`wrote ${target.pathname}\n`);
