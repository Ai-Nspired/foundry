// Pass 2 for every shape: what contains what, and a summary of it.
//
// Pass 1 says where the ranges are. This says how they nest, using only the ranges it is
// given — no model, no inference, just containment and the shape's own rules:
//
//   csv / xlsx   header row contains the rows; a row contains its cells
//   docx         headings contain the paragraphs under them, by heading level
//   pptx         paragraphs belong to the slide they came from
//   md           headings nest by level
//   html         tags nest by open/close, with void elements self-contained
//   everything   a sequence: each range follows the one before it
//
// `summary` is the collapse: consecutive nodes of the same depth and kind become one row
// with a count and a span. Eight hundred identical rows read as one line instead of eight
// hundred, which is the whole point of walking the tree at all.

const VOID_TAGS = new Set([
  'area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta',
  'param', 'source', 'track', 'wbr',
]);

const UNIT_OF = {
  pdf: 'page',
  docx: 'paragraph',
  pptx: 'paragraph',
  csv: 'row',
  xlsx: 'row',
  xls: 'row',
  doc: 'paragraph',
  eml: 'block',
  rtf: 'paragraph',
  md: 'block',
  html: 'element',
  css: 'rule',
  js: 'statement',
  json: 'entry',
  text: 'block',
};

export function unitOf(language) {
  return UNIT_OF[language] ?? 'block';
}

function blankNodes(ranges) {
  return ranges.map((range, i) => ({
    index: i + 1,
    start: range.start,
    end: range.end,
    kind: range.kind ?? null,
    depth: 0,
    parent: 0,
    children: 0,
  }));
}

// Parent is 1-based so that 0 can mean "root" without the first node being
// indistinguishable from a child of nothing.
function link(parentIndex, childIndex, nodes) {
  nodes[childIndex].parent = parentIndex + 1;
  nodes[childIndex].depth = nodes[parentIndex].depth + 1;
  nodes[parentIndex].children += 1;
}

// Headings contain what follows them: a level-2 heading is a child of the nearest
// preceding heading with a lower level, and a level-1 heading starts again at the top.
function nestByLevel(nodes, levelOf) {
  const stack = [];
  nodes.forEach((node, i) => {
    const level = levelOf(i);
    if (level == null) {
      if (stack.length) link(stack[stack.length - 1], i, nodes);
      return;
    }
    while (stack.length && levelOf(stack[stack.length - 1]) >= level) stack.pop();
    if (stack.length) link(stack[stack.length - 1], i, nodes);
    stack.push(i);
  });
}

function nestHtml(ranges, nodes) {
  const closable = new Set();
  for (const range of ranges) if (range.type === 'close-tag') closable.add(String(range.name).toLowerCase());

  const stack = [];
  ranges.forEach((range, i) => {
    const tag = String(range.name ?? '').toLowerCase();

    if (range.type === 'close-tag') {
      // Pop to the matching open tag, if there is one.
      for (let k = stack.length - 1; k >= 0; k -= 1) {
        if (String(ranges[stack[k]].name ?? '').toLowerCase() === tag) {
          stack.length = k;
          break;
        }
      }
      return;
    }

    if (stack.length) link(stack[stack.length - 1], i, nodes);

    const selfContained = range.type === 'open-tag' && (VOID_TAGS.has(tag) || !closable.has(tag));
    if (range.type === 'open-tag' && !selfContained) stack.push(i);
  });
}

function nestRecords(nodes, records, cellCountOf) {
  // A header row contains the data rows; each row contains its cells as leaf children.
  // Cells are not ranges, so they are counted rather than listed: the offsets are already
  // in the csv/xlsx section.
  if (!nodes.length) return;
  const parent = nodes[0];
  for (let i = 1; i < nodes.length; i += 1) {
    link(0, i, nodes);
    const cells = cellCountOf?.(i) ?? 0;
    nodes[i].children = cells;
  }
  parent.children = nodes.length - 1;
}

// A shape extracted into text (pdf, docx, pptx) is surveyed as text first, so its records
// start out labelled 'block'. This relabels them once the real unit is known.
export function retag(report, language) {
  const unit = unitOf(language);
  for (const record of report.records ?? []) record.unit = unit;
  if (report.tree) report.tree.unit = unit;
  return report;
}

export function buildTree(ranges, language, extra = {}) {
  const nodes = blankNodes(ranges);
  const unit = unitOf(language);

  if ((language === 'csv' || language === 'xlsx' || language === 'xls') && nodes.length) {
    const rows = extra.csv?.records ?? [];
    nestRecords(nodes, rows, (i) => rows[i - 1]?.cells ?? 0);
  } else if (language === 'docx') {
    const records = extra.docx?.records ?? [];
    nestByLevel(nodes, (i) => records[i]?.level ?? null);
  } else if (language === 'pptx') {
    // The slide is the container: its first paragraph sits at the top and the rest of
    // that slide's paragraphs hang off it.
    const slides = extra.pptx?.slides ?? [];
    const firstOfSlide = new Map();
    nodes.forEach((node, i) => {
      const owner = slides.findIndex((s) => node.start >= s.start && node.start < s.end);
      if (!firstOfSlide.has(owner)) {
        firstOfSlide.set(owner, i);
        return;
      }
      link(firstOfSlide.get(owner), i, nodes);
    });
  } else if (language === 'md') {
    const levels = ranges.map((range) => {
      const m = /^h([1-6])\s/.exec(String(range.name ?? ''));
      return m ? Number(m[1]) : null;
    });
    nestByLevel(nodes, (i) => levels[i]);
  } else if (language === 'html') {
    nestHtml(ranges, nodes);
  }

  const summary = [];
  for (const node of nodes) {
    const last = summary[summary.length - 1];
    if (last && last.kind === node.kind && last.depth === node.depth) {
      last.to = node.index;
      last.count += 1;
    } else {
      summary.push({ depth: node.depth, kind: node.kind, from: node.index, to: node.index, count: 1 });
    }
  }

  return {
    unit,
    nodes: nodes.slice(0, 1000).map((n) => ({ index: n.index, depth: n.depth, parent: n.parent, children: n.children })),
    edges: nodes.reduce((count, n) => count + (n.parent ? 1 : 0), 0),
    maxDepth: nodes.reduce((max, n) => Math.max(max, n.depth), 0),
    roots: nodes.filter((n) => n.parent === 0).length,
    summary: summary.slice(0, 200),
    summaryTruncated: summary.length > 200,
  };
}
