const { generateExactA4Pdf } = require('../services/pdf.service');
const { buildHtml } = require('./render');
const { withWords } = require('../utils/agreementFields');
const goc = require('./goc.v1');
const sourceTemplates = require('./sourceTemplates');

const TEMPLATES = { [goc.SERVICE_KEY]: goc, ...sourceTemplates };

// Runs in the browser page: every page body must fit without being cut.
const overflowCheck = () => {
  const out = [];
  document.querySelectorAll('.pg').forEach((pg, i) => {
    const b = pg.querySelector('.body');
    if (b.scrollHeight > b.clientHeight + 1) out.push(`page ${i + 1} is too long by ${Math.ceil(b.scrollHeight - b.clientHeight)} px`);
    const topics = new Set();
    b.querySelectorAll('h1, h2, h3, .h, .title').forEach((heading) => {
      const text = heading.textContent.trim();
      const topic = text
        .replace(/\(\s*continued\s*\)/ig, ' ')
        .replace(/\bcontinued\b/ig, ' ')
        .replace(/^\s*\d+(?:\.\d+)*(?:[.)])?\s*/, '')
        .replace(/[:.;]+$/g, '')
        .replace(/\s+/g, ' ')
        .trim()
        .toLowerCase();
      if (/\bcontinued\b/i.test(text) && topic && topics.has(topic)) {
        out.push(`page ${i + 1} repeats the ${topic} continuation heading`);
      }
      if (topic) topics.add(topic);
    });
  });
  return out;
};

const paginateAgreementPages = () => {
  const sections = Array.from(document.querySelectorAll('.pg'));
  if (!sections.length) return;

  const firstSourceText = document.querySelector('.body .sourceText');
  const sourceClass = firstSourceText ? firstSourceText.className : '';
  const blocks = [];
  const addBlock = (child) => {
    if (child.classList.contains('sourceText')) {
      blocks.push(...Array.from(child.children));
      return;
    }
    if (!/^(UL|OL)$/.test(child.tagName)) {
      blocks.push(child);
      return;
    }
    const items = Array.from(child.children).filter((item) => item.tagName === 'LI');
    if (!items.length) {
      blocks.push(child);
      return;
    }
    const start = Number(child.getAttribute('start')) || 1;
    items.forEach((item, index) => {
      const list = child.cloneNode(false);
      list.style.marginBottom = index === items.length - 1 ? '1.6mm' : '0';
      if (list.tagName === 'OL') list.setAttribute('start', String(start + index));
      list.appendChild(item);
      blocks.push(list);
    });
  };
  sections.forEach((section) => {
    const body = section.querySelector('.body');
    Array.from(body.children).forEach(addBlock);
    body.innerHTML = '';
  });
  if (!blocks.length) return;

  const getSection = (index) => {
    if (sections[index]) return sections[index];
    const template = sections[1] || sections[0];
    const section = template.cloneNode(true);
    section.classList.remove('p1', 'standard');
    section.classList.add('pn');
    const header = section.querySelector('.brandHeader');
    if (header) header.remove();
    section.querySelector('.body').innerHTML = '';
    document.body.appendChild(section);
    sections.push(section);
    return section;
  };
  const getContentRoot = (section) => {
    const body = section.querySelector('.body');
    if (!sourceClass) return body;
    let root = body.firstElementChild;
    if (!root || !root.classList.contains('sourceText')) {
      root = document.createElement('div');
      root.className = sourceClass;
      body.appendChild(root);
    }
    return root;
  };
  const isHeading = (node) => (
    /^H[1-3]$/.test(node.tagName) || node.matches('.h, .title')
  );
  const topicOfHeading = (node) => node.textContent
    .replace(/\(\s*continued\s*\)/ig, ' ')
    .replace(/\bcontinued\b/ig, ' ')
    .replace(/^\s*\d+(?:\.\d+)*(?:[.)])?\s*/, '')
    .replace(/[:.;]+$/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
  const isSplittableParagraph = (node) => (
    node.tagName === 'P'
    && !node.matches('.sourceField, .sourcePartyField, .sourceCompany, .sourceAnd, .h, .title')
  );
  const groups = [];
  for (let i = 0; i < blocks.length; i += 1) {
    const group = [blocks[i]];
    if (isHeading(blocks[i]) && blocks[i + 1]) {
      group.push(blocks[i + 1]);
      i += 1;
    }
    groups.push(group);
  }

  let pageIndex = 0;
  let pageHasContent = false;
  let pageTopics = new Set();
  let section = getSection(pageIndex);
  let root = getContentRoot(section);
  const fits = (target) => {
    const body = target.querySelector('.body');
    return body.scrollHeight <= body.clientHeight + 1;
  };
  const appendGroup = (targetRoot, group) => group.forEach((block) => targetRoot.appendChild(block));
  const advancePage = () => {
    pageIndex += 1;
    section = getSection(pageIndex);
    root = getContentRoot(section);
    pageHasContent = false;
    pageTopics = new Set();
  };
  const textPositions = (block) => {
    const walker = document.createTreeWalker(block, NodeFilter.SHOW_TEXT);
    const nodes = [];
    let text = '';
    let node = walker.nextNode();
    while (node) {
      nodes.push(node);
      text += node.textContent;
      node = walker.nextNode();
    }
    const offsets = [];
    const wordPattern = /\S+\s*/g;
    let match = wordPattern.exec(text);
    while (match) {
      offsets.push(match.index + match[0].length);
      match = wordPattern.exec(text);
    }
    return { nodes, offsets };
  };
  const pointAt = (nodes, offset) => {
    let remaining = offset;
    for (const node of nodes) {
      if (remaining <= node.textContent.length) return { node, offset: remaining };
      remaining -= node.textContent.length;
    }
    const last = nodes[nodes.length - 1];
    return { node: last, offset: last.textContent.length };
  };
  const paragraphPart = (block, nodes, start, end) => {
    const range = document.createRange();
    const startPoint = pointAt(nodes, start);
    const endPoint = pointAt(nodes, end);
    range.setStart(startPoint.node, startPoint.offset);
    range.setEnd(endPoint.node, endPoint.offset);
    const fragment = block.cloneNode(false);
    fragment.appendChild(range.cloneContents());
    return fragment;
  };
  const largestFittingPart = (block, positions, start) => {
    const candidates = positions.offsets.filter((offset) => offset > start);
    let low = 0;
    let high = candidates.length - 1;
    let best = null;
    while (low <= high) {
      const middle = Math.floor((low + high) / 2);
      const end = candidates[middle];
      const fragment = paragraphPart(block, positions.nodes, start, end);
      root.appendChild(fragment);
      const fitsOnPage = fits(section);
      fragment.remove();
      if (fitsOnPage) {
        best = { end, fragment };
        low = middle + 1;
      } else {
        high = middle - 1;
      }
    }
    return best;
  };

  groups.forEach((originalGroup) => {
    const sectionHeading = isHeading(originalGroup[0]) ? originalGroup[0] : null;
    const topic = sectionHeading ? topicOfHeading(sectionHeading) : '';
    const omitContinuedHeading = !!(
      sectionHeading
      && /\bcontinued\b/i.test(sectionHeading.textContent)
      && topic
      && pageTopics.has(topic)
    );
    const group = omitContinuedHeading ? originalGroup.slice(1) : originalGroup;
    if (!group.length) return;
    const recordHeading = () => {
      if (sectionHeading && topic && !omitContinuedHeading) pageTopics.add(topic);
    };

    appendGroup(root, group);
    if (fits(section)) {
      pageHasContent = true;
      recordHeading();
      return;
    }
    group.forEach((block) => block.remove());

    const paragraph = group.length === 1 && isSplittableParagraph(group[0])
      ? group[0]
      : group.length === 2 && isHeading(group[0]) && isSplittableParagraph(group[1])
        ? group[1]
        : null;
    if (!paragraph) {
      if (!pageHasContent) throw new Error(`Agreement content block does not fit on page ${pageIndex + 1}`);
      advancePage();
      appendGroup(root, group);
      if (!fits(section)) throw new Error(`Agreement content block does not fit on page ${pageIndex + 1}`);
      pageHasContent = true;
      recordHeading();
      return;
    }

    const inlineHeading = paragraph === group[1] ? group[0] : null;
    const positions = textPositions(paragraph);
    const totalLength = positions.nodes.reduce((length, textNode) => length + textNode.textContent.length, 0);
    if (!positions.nodes.length || !positions.offsets.length) {
      if (!pageHasContent) throw new Error(`Agreement paragraph does not fit on page ${pageIndex + 1}`);
      advancePage();
      root.appendChild(paragraph);
      if (inlineHeading) root.insertBefore(inlineHeading, paragraph);
      if (!fits(section)) throw new Error(`Agreement paragraph does not fit on page ${pageIndex + 1}`);
      pageHasContent = true;
      recordHeading();
      return;
    }

    let start = 0;
    let headingPlaced = false;
    while (start < totalLength) {
      if (inlineHeading && !headingPlaced) {
        root.appendChild(inlineHeading);
        if (!fits(section)) {
          inlineHeading.remove();
          if (!pageHasContent) throw new Error(`Agreement heading does not fit on page ${pageIndex + 1}`);
          advancePage();
          continue;
        }
        headingPlaced = true;
        recordHeading();
      }

      const part = largestFittingPart(paragraph, positions, start);
      if (!part) {
        if (headingPlaced && start === 0) {
          inlineHeading.remove();
          headingPlaced = false;
          if (sectionHeading && topic && !omitContinuedHeading) pageTopics.delete(topic);
        }
        if (!pageHasContent) throw new Error(`Agreement paragraph does not fit on page ${pageIndex + 1}`);
        advancePage();
        continue;
      }
      root.appendChild(part.fragment);
      start = part.end;
      pageHasContent = true;
      if (start < totalLength) advancePage();
    }
  });

  while (sections.length > pageIndex + 1) sections.pop().remove();
  const pageCount = sections.length;
  sections.forEach((page, index) => {
    const number = page.querySelector('.pageNumber');
    if (number) number.textContent = `VJC Overseas Digital Agreements | Page ${index + 1} of ${pageCount}`;
  });
};

// Measures the repeated footer signature boxes so the public signing page can stamp
// the client's signature exactly where the document reserves space for it.
const measureSignZones = () => {
  const zones = [];
  document.querySelectorAll('.pg').forEach((pg, i) => {
    const pr = pg.getBoundingClientRect();
    pg.querySelectorAll('[data-sig]').forEach((el) => {
      const r = el.getBoundingClientRect();
      zones.push({
        page: i,
        kind: el.getAttribute('data-sig'),
        x: (r.left - pr.left) / pr.width,
        y: (r.top - pr.top) / pr.height,
        w: r.width / pr.width,
        h: r.height / pr.height,
      });
    });
  });
  return zones;
};

const render = async (serviceKey, fields, defaults = {}, opts = {}) => {
  const t = TEMPLATES[serviceKey];
  if (!t) throw new Error(`No agreement template for ${serviceKey}`);
  const templateVersion = Number.isInteger(opts.templateVersion) && opts.templateVersion > 0
    ? opts.templateVersion
    : t.VERSION;
  const html = buildHtml(t.pages(withWords(fields), opts.templatePages), {
    offsetX: defaults.print_offset_x_mm, offsetY: defaults.print_offset_y_mm, frame: opts.frame === true,
    signature: opts.signature || null, signatureName: opts.signatureName || '',
    consultantSignature: fields.consultant_signature || null,
    firstPageNormal: true, branchKey: fields.branch_key, continuous: true,
  });
  if (opts.htmlOnly) return { html, pdf: null, version: templateVersion, signZones: null };
  const r = await generateExactA4Pdf(html, { prepare: paginateAgreementPages, check: overflowCheck, measure: measureSignZones });
  return { html, pdf: r.pdf, version: templateVersion, signZones: r.measurements };
};

// One test page for the printer: a ruler in mm, the page-1 text start line and the footer boxes.
// Print it at "Actual size / 100%" on plain A4, measure, then set print_offset_x_mm / print_offset_y_mm.
const calibration = async (defaults = {}) => {
  const L = require('./layout');
  const ticks = [];
  for (let mm = 0; mm <= 297; mm += 10) ticks.push(`<div style="position:absolute;left:0;top:${mm}mm;width:${mm % 50 === 0 ? 14 : 7}mm;border-top:0.2mm solid #000;font-size:7pt">${mm % 50 === 0 ? mm : ''}</div>`);
  const body = `<div style="position:absolute;left:-${L.TEXT_L}mm;top:-${L.PAGE1_TOP}mm;width:210mm;height:297mm">${ticks.join('')}
    <div style="position:absolute;left:0;right:0;top:${L.PAGE1_TOP}mm;border-top:0.3mm dashed #000;font-size:8pt">page 1 text starts here (${L.PAGE1_TOP} mm from the top)</div>
    <div style="position:absolute;left:30mm;top:20mm;font-size:10pt;line-height:1.4">CALIBRATION SHEET<br>Border should be ${L.FRAME_T} mm from the top, ${L.FRAME_B} mm from the bottom, ${L.FRAME_L} mm from the left and ${L.FRAME_R} mm from the right.<br>Measure it with a ruler. If the printer shifts it, enter the difference (mm) as the print offset.</div></div>`;
  const html = buildHtml([body], { offsetX: defaults.print_offset_x_mm, offsetY: defaults.print_offset_y_mm, frame: true });
  return (await generateExactA4Pdf(html)).pdf;
};

module.exports = { render, calibration, TEMPLATES, paginateAgreementPages };
