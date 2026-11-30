// One entry point for bytes of any kind.
//
// Every door used to repeat the same pdf → docx → text branch, which meant four places to
// edit for each new format and four chances to drift. They all call this now.

import { survey } from './survey.js';
import { surveyPdf, looksLikePdf } from './pdf.js';
import { surveyDocx, looksLikeDocx } from './docx.js';
import { surveyXlsx, looksLikeXlsx } from './xlsx.js';
import { surveyPptx, looksLikePptx } from './pptx.js';

export const ACCEPTS = ['pdf', 'docx', 'xlsx', 'pptx', 'csv', 'tsv', 'html', 'css', 'js', 'json', 'markdown', 'text'];

// The surveyed text, kept beside the report but off it: JSON never carries it, and a
// caller that wants the bytes of a unit (extraction, OCR, the page) already has them
// here instead of re-decoding the file.
function withText(report, text) {
  if (!report || typeof report !== 'object') return report;
  if (!Object.prototype.hasOwnProperty.call(report, 'text')) {
    Object.defineProperty(report, 'text', { value: String(text ?? ''), enumerable: false, configurable: true });
  }
  return report;
}

export async function surveyAny(data, { name = '', taxonomy, grammar } = {}) {
  // The binary extractors attach their own text; only the decoded path needs it here.
  if (looksLikePdf(data, name)) return surveyPdf(data, { path: name, taxonomy, grammar });
  if (looksLikeDocx(data, name)) return surveyDocx(data, { path: name, taxonomy, grammar });
  if (looksLikeXlsx(data, name)) return surveyXlsx(data, { path: name, taxonomy, grammar });
  if (looksLikePptx(data, name)) return surveyPptx(data, { path: name, taxonomy, grammar });

  const source = new TextDecoder('utf-8').decode(data);
  return withText(survey(source, { path: name, taxonomy, grammar }), source);
}
