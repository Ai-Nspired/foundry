// Email (.eml): headers, then MIME parts. The survey keeps what a reader would read —
// subject, from, to, date and the text bodies — and surveys attachments as documents of
// their own, one level deep, because an appeal is usually the letter plus the exhibits.
//
// No dependency and no network: boundaries, transfer encodings and charsets are ordinary
// byte work, and the message is never uploaded anywhere.

import { survey } from './survey.js';
import { parseText } from './lex-text.js';
import { retag } from './tree.js';
import { decodeBytes, charsetOf, detectEncoding } from './encoding.js';

const HEADER = /^([!-9;-~]+):[ \t]*(.*)$/;
const HEADER_LIKE = /^(from|to|cc|bcc|date|subject|mime-version|return-path|received|message-id|reply-to|in-reply-to|references|delivered-to|content-type):/i;
const MAX_ATTACHMENTS = 10;
const MAX_ATTACHMENT_BYTES = 2 * 1024 * 1024;

function binaryString(bytes) {
  let out = '';
  for (let i = 0; i < bytes.length; i += 8192) {
    out += String.fromCharCode.apply(null, bytes.subarray(i, i + 8192));
  }
  return out;
}

function bytesOf(raw) {
  const out = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i += 1) out[i] = raw.charCodeAt(i) & 0xff;
  return out;
}

export function looksLikeEml(bytes, name = '') {
  if (/\.eml$/i.test(String(name))) return true;
  const head = decodeBytes(bytes.subarray(0, 2048), 'utf-8');
  if (head.startsWith('{') || head.startsWith('<')) return false;
  const lines = head.split(/\r?\n/).slice(0, 12);
  return lines.filter((line) => HEADER_LIKE.test(line)).length >= 2;
}

export function splitHeaders(raw) {
  const match = /\r?\n\r?\n/.exec(raw);
  const head = match ? raw.slice(0, match.index) : raw;
  const body = match ? raw.slice(match.index + match[0].length) : '';

  const headers = [];
  for (const line of head.split(/\r?\n/)) {
    if (/^[ \t]/.test(line) && headers.length) {
      headers[headers.length - 1].value += ' ' + line.trim();
      continue;
    }
    const parsed = HEADER.exec(line);
    if (parsed) headers.push({ name: parsed[1].toLowerCase(), value: parsed[2] });
  }
  return { headers, body };
}

export function headerOf(headers, name) {
  return headers.find((header) => header.name === name)?.value ?? '';
}

function decodeHeaderValue(value) {
  if (!value) return '';
  if (!/=\?/.test(value)) {
    return /[\u0080-\u00ff]/.test(value) ? decodeBytes(bytesOf(value), 'windows-1252') : value;
  }

  return value.replace(/=\?([^?]+)\?([bBqQ])\?([^?]*)\?=/g, (whole, charset, encoding, data) => {
    try {
      const bytes = encoding.toLowerCase() === 'b'
        ? bytesOf(atob(data.replace(/\s+/g, '')))
        : bytesOf(data.replace(/_/g, ' ').replace(/=([0-9a-f]{2})/gi, (m, hex) => String.fromCharCode(parseInt(hex, 16))));
      return decodeBytes(bytes, charset.toLowerCase());
    } catch {
      return whole;
    }
  });
}

function decodeTransfer(raw, encoding) {
  const kind = String(encoding ?? '7bit').toLowerCase();
  if (kind === 'base64') {
    const clean = raw.replace(/\s+/g, '');
    try {
      return bytesOf(atob(clean));
    } catch {
      return new Uint8Array(0);
    }
  }
  if (kind === 'quoted-printable') {
    const out = [];
    for (let i = 0; i < raw.length; i += 1) {
      const c = raw[i];
      if (c === '=') {
        if (raw[i + 1] === '\r' && raw[i + 2] === '\n') { i += 2; continue; }
        if (raw[i + 1] === '\n') { i += 1; continue; }
        const hex = raw.slice(i + 1, i + 3);
        if (/^[0-9a-f]{2}$/i.test(hex)) {
          out.push(parseInt(hex, 16));
          i += 2;
          continue;
        }
      }
      out.push(c.charCodeAt(0) & 0xff);
    }
    return new Uint8Array(out);
  }
  return bytesOf(raw);
}

function parameter(value, name) {
  const star = new RegExp(`${name}\\*\\s*=\\s*"?([^";]+)"?`, 'i').exec(value);
  if (star) {
    const raw = star[1];
    const match = /^([^']*)'[^']*'(.*)$/.exec(raw);
    const charset = match ? match[1] || 'utf-8' : 'utf-8';
    const encoded = match ? match[2] : raw;
    const decoded = encoded.replace(/%([0-9a-f]{2})/gi, (m, hex) => String.fromCharCode(parseInt(hex, 16)));
    return decodeBytes(bytesOf(decoded), charset);
  }
  const plain = new RegExp(`${name}\\s*=\\s*"?([^";]+)"?`, 'i').exec(value);
  return plain ? decodeHeaderValue(plain[1].trim()) : '';
}

function collectParts(headers, bodyRaw, depth, out) {
  const contentType = headerOf(headers, 'content-type') || 'text/plain';
  const boundary = /boundary\s*=\s*"?([^";]+)"?/i.exec(contentType)?.[1];

  if (/^multipart\//i.test(contentType) && boundary && depth < 8) {
    for (const segment of bodyRaw.split(`--${boundary}`).slice(1)) {
      if (segment.startsWith('--')) break;
      const chunk = segment.replace(/^\r?\n/, '');
      const parsed = splitHeaders(chunk);
      collectParts(parsed.headers, parsed.body, depth + 1, out);
    }
    return;
  }

  const encoding = headerOf(headers, 'content-transfer-encoding') || '7bit';
  const bytes = decodeTransfer(bodyRaw, encoding);
  const disposition = headerOf(headers, 'content-disposition');
  const filename = parameter(disposition, 'filename') || parameter(contentType, 'name');
  const isAttachment = /attachment/i.test(disposition) || (Boolean(filename) && !/^text\//i.test(contentType));

  out.push({ headers, contentType, encoding, disposition, filename, isAttachment, bytes });
}

function htmlToText(html) {
  return html
    .replace(/<(script|style|head)[\s\S]*?<\/\1>/gi, '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|li|tr|h[1-6]|blockquote)>/gi, '\n\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#(\d+);/g, (m, n) => String.fromCharCode(Number(n)))
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n');
}

export function extractEml(input) {
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
  const raw = binaryString(bytes);
  const { headers, body } = splitHeaders(raw);

  const parts = [];
  collectParts(headers, body, 0, parts);

  const textParts = parts.filter((part) => /^text\//i.test(part.contentType) && !part.isAttachment);
  let htmlOnly = false;

  const bodies = [];
  for (const part of textParts) {
    const charset = charsetOf(part.contentType, part.bytes);
    let text = decodeBytes(part.bytes, charset.charset).replace(/\r\n/g, '\n');
    if (/^text\/html/i.test(part.contentType)) {
      if (!bodies.length) htmlOnly = true;
      text = htmlToText(text);
    }
    if (text.trim()) bodies.push({ text, charset: charset.charset, type: part.contentType });
  }

  const attachmentParts = parts.filter((part) => part.isAttachment);

  return {
    headers,
    bodies,
    htmlOnly,
    attachmentParts,
    subject: decodeHeaderValue(headerOf(headers, 'subject')),
    from: decodeHeaderValue(headerOf(headers, 'from')),
    to: decodeHeaderValue(headerOf(headers, 'to')),
    date: decodeHeaderValue(headerOf(headers, 'date')),
    messageId: headerOf(headers, 'message-id'),
    partCount: parts.length,
    encoding: detectEncoding(bytes).charset,
  };
}

export async function surveyEml(data, { path = '', taxonomy, grammar, surveyAttachment = null } = {}) {
  const fileBytes = data?.byteLength ?? data?.length ?? 0;
  const parsed = extractEml(data);

  const headerLines = [
    ['From', parsed.from],
    ['To', parsed.to],
    ['Date', parsed.date],
    ['Subject', parsed.subject],
  ].filter(([, value]) => value);

  const headerBlock = headerLines.map(([name, value]) => `${name}: ${value}`).join('\n');

  let text = headerBlock + '\n\n';
  const sections = [{ start: 0, end: headerBlock.length, kind: 'eml.header', group: 'structure' }];

  for (const body of parsed.bodies) {
    const start = text.length;
    text += body.text.trim() + '\n\n';
    sections.push({ start, end: text.length, kind: 'eml.body', group: 'content' });
  }

  const sectionAt = (offset) => sections.find((section) => offset >= section.start && offset < section.end) ?? null;
  const blocks = parseText(text).nodes;
  const hints = blocks.map((node) => {
    const section = sectionAt(node.start);
    if (!section) return { kind: 'eml.body', group: 'content' };
    // A quoted reply is marked by its leading > (or a blank line, which the lexer already
    // split); a reader skips it, and a citation must not attribute it to the sender.
    if (section.kind === 'eml.body' && /^\s*>/.test(text.slice(node.start, node.start + 4))) {
      return { kind: 'eml.quote', group: 'content' };
    }
    return { kind: section.kind, group: section.group };
  });

  const report = survey(text, { language: 'text', path, taxonomy, grammar, hints });

  const attachments = [];
  for (const part of parsed.attachmentParts.slice(0, MAX_ATTACHMENTS)) {
    const entry = {
      name: part.filename || '(unnamed attachment)',
      contentType: part.contentType,
      bytes: part.bytes.length,
      encoding: part.encoding,
    };
    if (surveyAttachment && part.bytes.length && part.bytes.length <= MAX_ATTACHMENT_BYTES) {
      try {
        const child = await surveyAttachment(part.bytes, entry.name);
        entry.format = child.language;
        entry.ranges = child.ranges;
        entry.coverage = child.coverage?.pct ?? 0;
        entry.pass = child.selftest?.pass ?? null;
      } catch (error) {
        entry.error = String((error && error.message) || error);
      }
    }
    attachments.push(entry);
  }

  report.language = 'eml';
  report.eml = {
    fileBytes,
    extractedChars: text.length,
    subject: parsed.subject || null,
    from: parsed.from || null,
    to: parsed.to || null,
    date: parsed.date || null,
    messageId: parsed.messageId || null,
    partCount: parsed.partCount,
    textParts: parsed.bodies.length,
    htmlOnly: parsed.htmlOnly,
    attachments,
    attachmentsOmitted: Math.max(0, parsed.attachmentParts.length - attachments.length),
  };

  Object.defineProperty(report, 'text', { value: text, enumerable: false, configurable: true });

  report.note =
    `Message: ${parsed.partCount} MIME part(s), ${parsed.bodies.length} text body(ies), ${parsed.attachmentParts.length} attachment(s). ` +
    `Every range is one block of the composed message (headers first, then each body). ` +
    `${parsed.htmlOnly ? 'Only an HTML body was present, so tags were stripped before surveying. ' : ''}` +
    `${attachments.length ? 'Attachments were surveyed too — see eml.attachments. ' : ''}` +
    'Quoted replies are labeled eml.quote so they are not attributed to the sender.';

  return retag(report, 'eml');
}
