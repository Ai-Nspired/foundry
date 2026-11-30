// One entry point for bytes of any kind.
//
// Every door used to repeat the same pdf → docx → text branch, which meant four places to
// edit for each new format and four chances to drift. They all call this now.
//
// Order matters only where signatures overlap: ZIP-based formats first, then the two
// compound-file formats, then the text-shaped ones. Anything unclaimed is decoded with a
// detected charset rather than assumed to be UTF-8, and the guess is reported.

import { survey } from './survey.js';
import { surveyPdf, looksLikePdf } from './pdf.js';
import { surveyDocx, looksLikeDocx } from './docx.js';
import { surveyXlsx, looksLikeXlsx } from './xlsx.js';
import { surveyPptx, looksLikePptx } from './pptx.js';
import { surveyDoc, looksLikeDoc } from './doc.js';
import { surveyXls, looksLikeXls } from './xls.js';
import { surveyRtf, looksLikeRtf } from './rtf.js';
import { surveyEml, looksLikeEml } from './eml.js';
import { decodeText } from './encoding.js';

export const ACCEPTS = [
  'pdf', 'docx', 'doc', 'xlsx', 'xls', 'pptx', 'eml', 'rtf',
  'csv', 'tsv', 'html', 'css', 'js', 'json', 'markdown', 'text',
];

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

export async function surveyAny(input, { name = '', taxonomy, grammar, attachments = true } = {}) {
  // One normalisation at the door: a Worker hands over an ArrayBuffer, Node hands over a
  // Buffer, and a browser hands over either. Every detector below can then assume a view.
  const data = input instanceof Uint8Array ? input : new Uint8Array(input);

  // The binary extractors attach their own text; only the decoded path needs it here.
  if (looksLikePdf(data, name)) return surveyPdf(data, { path: name, taxonomy, grammar });
  if (looksLikeDocx(data, name)) return surveyDocx(data, { path: name, taxonomy, grammar });
  if (looksLikeXlsx(data, name)) return surveyXlsx(data, { path: name, taxonomy, grammar });
  if (looksLikePptx(data, name)) return surveyPptx(data, { path: name, taxonomy, grammar });
  if (looksLikeDoc(data, name)) return surveyDoc(data, { path: name, taxonomy, grammar });
  if (looksLikeXls(data, name)) return surveyXls(data, { path: name, taxonomy, grammar });
  if (looksLikeRtf(data, name)) return surveyRtf(data, { path: name, taxonomy, grammar });
  if (looksLikeEml(data, name)) {
    return surveyEml(data, {
      path: name,
      taxonomy,
      grammar,
      // One level of attachments, never a chain: a message attached to a message is
      // listed, not followed.
      surveyAttachment: attachments
        ? (bytes, childName) => surveyAny(bytes, { name: childName, taxonomy, grammar, attachments: false })
        : null,
    });
  }

  const decoded = decodeText(data);
  const report = survey(decoded.text, { path: name, taxonomy, grammar });
  report.encoding = {
    charset: decoded.charset,
    bom: decoded.bom,
    confidence: decoded.confidence,
    replacements: decoded.replacements,
  };
  return withText(report, decoded.text);
}
