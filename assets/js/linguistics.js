function isVowel(char) {
  const vowels = "aeiouyàâäéèêëîïôöûüÿœæAEIOUYÀÂÄÉÈÊËÎÏÔÖÛÜŸŒÆ";
  return char && vowels.includes(char);
}

export function syllabifyWord(word, lang = "fr") {
  if (word.length <= 3) return [word];

  if (lang === "fr") {
    const splitIndices = new Set();
    const vowelGroups = [];
    let inVowel = false;
    let start = -1;

    for (let j = 0; j < word.length; j++) {
      const v = isVowel(word[j]);
      if (v && !inVowel) {
        inVowel = true;
        start = j;
      } else if (!v && inVowel) {
        inVowel = false;
        vowelGroups.push({ start, end: j - 1 });
      }
    }
    if (inVowel) {
      vowelGroups.push({ start, end: word.length - 1 });
    }

    if (vowelGroups.length <= 1) return [word];

    for (let g = 0; g < vowelGroups.length - 1; g++) {
      const v1 = vowelGroups[g];
      const v2 = vowelGroups[g + 1];

      const consStart = v1.end + 1;
      const consEnd = v2.start - 1;
      const consLen = consEnd - consStart + 1;

      let splitAt = -1;

      if (consLen === 1) {
        splitAt = consStart;
      } else if (consLen === 2) {
        const c1 = word[consStart].toLowerCase();
        const c2 = word[consStart + 1].toLowerCase();
        const cc = c1 + c2;
        const noSplit = ["ch", "ph", "gn", "th", "bl", "cl", "fl", "gl", "pl", "br", "cr", "dr", "fr", "gr", "pr", "tr", "vr"];
        if (noSplit.includes(cc)) {
          splitAt = consStart;
        } else {
          splitAt = consStart + 1;
        }
      } else if (consLen >= 3) {
        const c2 = word[consStart + 1].toLowerCase();
        const c3 = word[consStart + 2].toLowerCase();
        const cc23 = c2 + c3;
        const noSplit = ["ch", "ph", "gn", "th", "bl", "cl", "fl", "gl", "pl", "br", "cr", "dr", "fr", "gr", "pr", "tr", "vr"];
        if (noSplit.includes(cc23)) {
          splitAt = consStart + 1;
        } else {
          splitAt = consStart + 2;
        }
      }

      if (splitAt !== -1) {
        splitIndices.add(splitAt);
      }
    }

    const syllables = [];
    let currStart = 0;
    for (let s = 1; s <= word.length; s++) {
      if (splitIndices.has(s) || s === word.length) {
        syllables.push(word.substring(currStart, s));
        currStart = s;
      }
    }
    return syllables;
  } else {
    const syllables = [];
    let current = "";
    for (let i = 0; i < word.length; i++) {
      current += word[i];
      if (isVowel(word[i]) && i < word.length - 1 && !isVowel(word[i + 1])) {
        if (i < word.length - 2 && isVowel(word[i + 2])) {
          syllables.push(current);
          current = "";
        }
      }
    }
    if (current) syllables.push(current);
    return syllables;
  }
}

export function markSilentLetters(word, lang = "fr") {
  const indices = new Set();
  if (lang !== "fr") return indices;

  const len = word.length;
  if (len <= 1) return indices;

  const lower = word.toLowerCase();

  if (len > 2 && lower.endsWith('e') && !isVowel(lower[len - 2])) {
    let hasOtherVowel = false;
    for (let j = 0; j < len - 1; j++) {
      if (isVowel(lower[j])) { hasOtherVowel = true; break; }
    }
    if (hasOtherVowel) indices.add(len - 1);
  }

  if (lower.endsWith('s') && len > 2) {
    const pre = lower[len - 2];
    if (["e", "t", "d", "p", "g", "x"].includes(pre)) {
      indices.add(len - 1);
    }
    if (lower.endsWith('es') && len > 3 && !isVowel(lower[len - 3])) {
      indices.add(len - 2);
      indices.add(len - 1);
    }
  }

  if (lower.endsWith('t') && len > 2) {
    const pre = lower[len - 2];
    const exclusions = ["est", "but", "net", "dot", "sept", "huit"];
    if (!exclusions.includes(lower) && (isVowel(pre) || pre === 'r' || pre === 'c')) {
      indices.add(len - 1);
    }
  }

  if (lower.endsWith('d') && len > 2 && lower !== "sud") {
    indices.add(len - 1);
  }
  if (lower.endsWith('g') && len > 2) indices.add(len - 1);
  if (lower.endsWith('p') && len > 2 && !["cap", "slip"].includes(lower)) indices.add(len - 1);
  if (lower.endsWith('x') && len > 2) indices.add(len - 1);

  return indices;
}

export function findDigraphs(word, lang = "fr") {
  const listFr = ["eau", "oeu", "oin", "ien", "oi", "ou", "ai", "ei", "au", "eu", "on", "an", "in", "un", "am", "em", "im", "om", "ch", "ph", "gn", "th", "gu", "qu"];
  const listEn = ["oo", "ee", "ea", "ai", "ay", "ou", "ow", "au", "aw", "oi", "oy", "sh", "ch", "th", "ph", "wh", "ng", "kn"];
  const list = (lang === "fr") ? listFr : listEn;

  const ranges = [];
  const lower = word.toLowerCase();
  const visited = new Set();

  for (const d of list) {
    let pos = lower.indexOf(d);
    while (pos !== -1) {
      let conflict = false;
      for (let r = pos; r < pos + d.length; r++) {
        if (visited.has(r)) { conflict = true; break; }
      }
      if (!conflict) {
        ranges.push({ start: pos, end: pos + d.length - 1, text: d });
        for (let r = pos; r < pos + d.length; r++) visited.add(r);
      }
      pos = lower.indexOf(d, pos + 1);
    }
  }
  ranges.sort((a, b) => a.start - b.start);
  return ranges;
}

function annotateSyllable(syl, wordOffset, silentIndices, digraphRanges) {
  let html = "";
  let i = 0;
  while (i < syl.length) {
    const absIdx = wordOffset + i;

    if (silentIndices.has(absIdx)) {
      html += `<span class="silent">${syl[i]}</span>`;
      i++;
      continue;
    }

    const digraph = digraphRanges.find(r => r.start === absIdx);
    if (digraph) {
      const digLen = Math.min(digraph.end - digraph.start + 1, syl.length - i);
      html += `<span class="digraph">${syl.substring(i, i + digLen)}</span>`;
      i += digLen;
      continue;
    }

    html += syl[i];
    i++;
  }
  return html;
}

function annotateWord(word, opts) {
  if (!opts.enableColorize) return word;

  const silentIndices = opts.enableSilent ? markSilentLetters(word, opts.lang) : new Set();
  const digraphRanges = opts.enableDigraphs ? findDigraphs(word, opts.lang) : [];

  if (opts.enableSyllables || opts.mode === "syllables" || opts.mode === "hybrid") {
    const syllables = syllabifyWord(word, opts.lang);
    let wordHtml = "";
    let wordOffset = 0;

    syllables.forEach((syl, index) => {
      const sylHtml = annotateSyllable(syl, wordOffset, silentIndices, digraphRanges);
      const className = (index % 2 === 0) ? "syl-1" : "syl-2";
      wordHtml += `<span class="${className}">${sylHtml}</span>`;
      wordOffset += syl.length;
    });

    return wordHtml;
  } else {
    return annotateSyllable(word, 0, silentIndices, digraphRanges);
  }
}

export function annotateText(text, opts) {
  const wordRegex = /([a-zA-ZÀ-ÿœŒæÆçÇ]+(?:'[a-zA-ZÀ-ÿœŒæÆçÇ]+)?)/g;

  return text.replace(wordRegex, (match) => {
    if (match.includes("'")) {
      const parts = match.split("'");
      return parts.map((part, idx) => {
        return annotateWord(part, opts) + (idx < parts.length - 1 ? "'" : "");
      }).join("");
    }
    return annotateWord(match, opts);
  });
}

export function removeAnnotations(root) {
  if (!root) return;
  const spans = root.querySelectorAll('span.dys-annotated');
  spans.forEach(span => {
    const textNode = document.createTextNode(span.textContent);
    span.parentNode.replaceChild(textNode, span);
  });
  root.normalize();
}

export function applyAnnotationToDOM(root, opts) {
  if (!root) return;
  removeAnnotations(root);

  const walker = document.createTreeWalker(
    root,
    NodeFilter.SHOW_TEXT,
    {
      acceptNode: function(node) {
        const parent = node.parentNode;
        if (!parent) return NodeFilter.FILTER_REJECT;
        const tag = parent.tagName.toUpperCase();
        if (['SCRIPT', 'STYLE', 'NOSCRIPT', 'TEXTAREA'].includes(tag)) {
          return NodeFilter.FILTER_REJECT;
        }
        if (parent.classList.contains('syl-1') || parent.classList.contains('syl-2') || parent.classList.contains('digraph') || parent.classList.contains('silent')) {
          return NodeFilter.FILTER_REJECT;
        }
        if (!node.nodeValue.trim()) {
          return NodeFilter.FILTER_REJECT;
        }
        return NodeFilter.FILTER_ACCEPT;
      }
    }
  );

  const textNodes = [];
  while (walker.nextNode()) {
    textNodes.push(walker.currentNode);
  }

  textNodes.forEach(node => {
    const text = node.nodeValue;
    const annotatedHtml = annotateText(text, opts);
    if (annotatedHtml !== text) {
      const span = document.createElement('span');
      span.className = 'dys-annotated';
      span.innerHTML = annotatedHtml;
      node.parentNode.replaceChild(span, node);
    }
  });
}