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

export async function surveyAny(data, { name = '', taxonomy, grammar } = {}) {
  if (looksLikePdf(data, name)) return surveyPdf(data, { path: name, taxonomy, grammar });
  if (looksLikeDocx(data, name)) return surveyDocx(data, { path: name, taxonomy, grammar });
  if (looksLikeXlsx(data, name)) return surveyXlsx(data, { path: name, taxonomy, grammar });
  if (looksLikePptx(data, name)) return surveyPptx(data, { path: name, taxonomy, grammar });

  return survey(new TextDecoder('utf-8').decode(data), { path: name, taxonomy, grammar });
}
