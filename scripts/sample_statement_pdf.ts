// Renders a statement PDF from JSON (made by: SAMPLE_OUT=/tmp/s.json node tests/test_stage1.mjs)
// Run from web/: node --experimental-strip-types ../scripts/sample_statement_pdf.ts /tmp/s.json out.pdf
import { readFileSync, writeFileSync } from 'node:fs';
import { statementPdf } from '../web/lib/statement-pdf.ts';
const s = JSON.parse(readFileSync(process.argv[2], 'utf8'));
writeFileSync(process.argv[3], await statementPdf(s));
