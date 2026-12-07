import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const rootDir = path.resolve(__dirname, '..');
const dataDir = path.join(rootDir, 'data');
const auditDir = path.join(rootDir, 'audit');

if (!fs.existsSync(auditDir)) {
  fs.mkdirSync(auditDir, { recursive: true });
}

const brandConfig = JSON.parse(fs.readFileSync(path.join(rootDir, 'config', 'brand.json'), 'utf8'));
const siteUrl = brandConfig.siteUrl.replace(/\/$/, '');
const languages = brandConfig.supportedLanguages.map(l => l.code);

function csvEscape(val) {
  if (val === null || val === undefined) return '';
  const s = String(val).replace(/\r?\n/g, ' ');
  if (/[",]/.test(s)) {
    return '"' + s.replace(/"/g, '""') + '"';
  }
  return s;
}

function getColSlug(story) {
  return (story.collection || 'world-folktales')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/(^-|-$)/g, '');
}

function getWordCount(text) {
  if (!text || typeof text !== 'string') return 0;
  return text.trim().split(/\s+/).filter(Boolean).length;
}

function getAsciiLetterRatio(text) {
  if (!text) return 0;
  const ascii = (text.match(/[A-Za-z]/g) || []).length;
  const nonSpace = text.replace(/\s+/g, '').length;
  return nonSpace > 0 ? ascii / nonSpace : 0;
}

function detectSentenceDuplicates(stories) {
  // Find sentences (>= 50 chars) that appear in >= 15 different stories in the same language
  const freq = new Map();
  for (const s of stories) {
    const text = s.full_text || '';
    const sentences = text.split(/(?<=[.!?।])\s+/).map(x => x.trim()).filter(x => x.length >= 50);
    const seenInStory = new Set();
    for (const sent of sentences) {
      if (!seenInStory.has(sent)) {
        seenInStory.add(sent);
        freq.set(sent, (freq.get(sent) || 0) + 1);
      }
    }
  }
  const boilerplate = new Set();
  for (const [sent, count] of freq.entries()) {
    if (count >= 15) boilerplate.add(sent);
  }
  return boilerplate;
}

const allDataByLang = {};
const summary = {
  generated_at: new Date().toISOString(),
  site_url: siteUrl,
  languages: {},
  collections: {},
  totals: {
    languages: languages.length,
    total_story_instances: 0,
    total_flagged_instances: 0
  }
};

console.log('[Audit] Loading all stories across', languages.length, 'languages...');

for (const lang of languages) {
  const colsDir = path.join(dataDir, lang, 'collections');
  const storiesDir = path.join(dataDir, lang, 'stories');
  const colFiles = fs.existsSync(colsDir) ? fs.readdirSync(colsDir).filter(f => f.endsWith('.json')) : [];
  const storyFiles = fs.existsSync(storiesDir) ? fs.readdirSync(storiesDir).filter(f => f.endsWith('.json')) : [];

  const stories = [];
  for (const cf of colFiles) {
    const arr = JSON.parse(fs.readFileSync(path.join(colsDir, cf), 'utf8'));
    if (Array.isArray(arr)) {
      for (const item of arr) {
        stories.push({ ...item, _colFile: cf });
      }
    }
  }
  allDataByLang[lang] = {
    stories,
    colFilesCount: colFiles.length,
    storyFilesCount: storyFiles.length
  };
}

// Build English reference map by slug
const enBySlug = new Map();
for (const s of allDataByLang['en'].stories) {
  enBySlug.set(s.slug, s);
}

const masterRows = [];
const taRows = [];
const enRows = [];

const masterHeader = [
  'story_id', 'slug', 'collection', 'language', 'title', 'url',
  'word_count', 'char_count', 'en_char_ratio', 'has_moral', 'reviewed', 'status',
  'auto_flags', 'flag_count', 'audit_status'
];

for (const lang of languages) {
  const { stories, colFilesCount, storyFilesCount } = allDataByLang[lang];
  const boilerplateSet = detectSentenceDuplicates(stories);

  const slugCounts = new Map();
  const titleCounts = new Map();
  const textCounts = new Map();

  for (const s of stories) {
    slugCounts.set(s.slug, (slugCounts.get(s.slug) || 0) + 1);
    const normTitle = (s.title || '').trim().toLowerCase();
    if (normTitle) titleCounts.set(normTitle, (titleCounts.get(normTitle) || 0) + 1);
    const normText = (s.full_text || '').trim().slice(0, 300);
    if (normText) textCounts.set(normText, (textCounts.get(normText) || 0) + 1);
  }

  let langFlagged = 0;
  const flagBreakdown = {};

  for (const s of stories) {
    const text = (s.full_text || '').trim();
    const moral = (s.moral || '').trim();
    const summaryText = (s.summary || '').trim();
    const wc = getWordCount(text);
    const cc = text.length;
    const enRef = enBySlug.get(s.slug);
    const enLen = enRef && enRef.full_text ? enRef.full_text.trim().length : 0;
    const enCharRatio = enLen > 0 ? +(cc / enLen).toFixed(2) : 1.0;

    const flags = [];
    if (!text) flags.push('EMPTY_TEXT');
    if (!s.title || !s.title.trim()) flags.push('EMPTY_TITLE');
    if (!moral) flags.push('MISSING_MORAL');
    if (!summaryText) flags.push('MISSING_SUMMARY');
    if (s.reviewed === false) flags.push('NOT_REVIEWED');
    if (s.status && s.status !== 'published') flags.push(`STATUS_${s.status.toUpperCase()}`);

    // Short text check
    if (lang === 'zh') {
      if (cc > 0 && cc < 180) flags.push('TOO_SHORT');
    } else {
      if (wc > 0 && wc < 80) flags.push('TOO_SHORT');
    }

    // Ellipsis / truncation artifacts
    if (text.includes('....') || /\w\.\.\.\s/.test(text) || /\.\.\.$/.test(text)) {
      flags.push('TRUNCATED_ELLIPSIS');
    }

    // Mid-sentence / abrupt ending check
    if (cc > 0 && !/[.!?।"'\u0964\u3002\u06D4\)\]]$/.test(text)) {
      flags.push('NO_TERMINAL_PUNCTUATION');
    }

    // Boilerplate check
    let bpCount = 0;
    if (text) {
      const sentences = text.split(/(?<=[.!?।])\s+/).map(x => x.trim());
      for (const sent of sentences) {
        if (boilerplateSet.has(sent)) bpCount++;
      }
      if (bpCount >= 2) flags.push(`BOILERPLATE_FILLER(${bpCount})`);
    }

    // Duplicate checks
    if (slugCounts.get(s.slug) > 1) flags.push('DUPLICATE_SLUG');
    const normTitle = (s.title || '').trim().toLowerCase();
    if (normTitle && titleCounts.get(normTitle) > 1) flags.push('DUPLICATE_TITLE');
    const normText = text.slice(0, 300);
    if (normText && textCounts.get(normText) > 1) flags.push('DUPLICATE_TEXT_PREFIX');

    // Translation ratio anomaly (for non-en)
    if (lang !== 'en' && enLen > 0) {
      if (lang === 'zh') {
        if (enCharRatio < 0.12 || enCharRatio > 1.2) flags.push('TRANSLATION_LENGTH_ANOMALY');
      } else {
        if (enCharRatio < 0.45 || enCharRatio > 2.2) flags.push('TRANSLATION_LENGTH_ANOMALY');
      }
    }

    // Language-specific checks
    if (lang === 'ta') {
      const asciiRatio = getAsciiLetterRatio(text);
      if (asciiRatio > 0.15) flags.push(`HIGH_ENGLISH_RATIO(${(asciiRatio * 100).toFixed(0)}%)`);
      // Check for common broken mid-word English/Tamil cutoff pattern (e.g. word ending abruptly before space+capital in English, or '....' remnants)
    }
    if (lang === 'en') {
      // Check for mid-word truncation remnants like "slen Natural" or "collaps Natural" (lowercase fragment followed by boilerplate)
      if (/\b[a-z]{2,}\s+(Each party|Natural instincts|Before long|The experience)\b/.test(text)) {
        flags.push('SUSPECTED_MIDWORD_CUTOFF');
      }
    }

    if (flags.length > 0) langFlagged++;
    for (const f of flags) {
      const baseFlag = f.split('(')[0];
      flagBreakdown[baseFlag] = (flagBreakdown[baseFlag] || 0) + 1;
    }

    const colSlug = getColSlug(s);
    const url = `${siteUrl}/${lang}/${colSlug}/${s.slug}/`;
    const auditStatus = flags.length > 0 ? 'FLAGGED_AUTO' : 'AUTO_OK_PENDING_MANUAL';

    const row = [
      s.id || s.slug,
      s.slug,
      s.collection || '',
      lang,
      s.title || '',
      url,
      wc,
      cc,
      enCharRatio,
      moral ? 'yes' : 'no',
      s.reviewed !== false ? 'yes' : 'no',
      s.status || 'published',
      flags.join('; '),
      flags.length,
      auditStatus
    ];
    masterRows.push(row.map(csvEscape).join(','));
    if (lang === 'ta') taRows.push(row.map(csvEscape).join(','));
    if (lang === 'en') enRows.push(row.map(csvEscape).join(','));

    // Collection stats (track on 'en' and overall)
    const colName = s.collection || 'Unknown';
    if (!summary.collections[colName]) {
      summary.collections[colName] = { total_per_lang: 0, en_flagged: 0, ta_flagged: 0, en_boilerplate: 0, ta_boilerplate: 0 };
    }
    if (lang === 'en') {
      summary.collections[colName].total_per_lang++;
      if (flags.length > 0) summary.collections[colName].en_flagged++;
      if (bpCount >= 2) summary.collections[colName].en_boilerplate++;
    }
    if (lang === 'ta') {
      if (flags.length > 0) summary.collections[colName].ta_flagged++;
      if (bpCount >= 2) summary.collections[colName].ta_boilerplate++;
    }
  }

  summary.languages[lang] = {
    collection_files: colFilesCount,
    story_files: storyFilesCount,
    collection_stories_count: stories.length,
    boilerplate_sentences_detected: boilerplateSet.size,
    flagged_stories: langFlagged,
    clean_stories_auto: stories.length - langFlagged,
    flag_breakdown: flagBreakdown
  };
  summary.totals.total_story_instances += stories.length;
  summary.totals.total_flagged_instances += langFlagged;
}

fs.writeFileSync(path.join(auditDir, 'dailystory_master_audit.csv'), [masterHeader.join(','), ...masterRows].join('\n'), 'utf8');
fs.writeFileSync(path.join(auditDir, 'dailystory_ta_audit.csv'), [masterHeader.join(','), ...taRows].join('\n'), 'utf8');
fs.writeFileSync(path.join(auditDir, 'dailystory_en_audit.csv'), [masterHeader.join(','), ...enRows].join('\n'), 'utf8');
fs.writeFileSync(path.join(auditDir, 'phase1_summary.json'), JSON.stringify(summary, null, 2), 'utf8');

console.log('[Audit] Done!');
console.log(JSON.stringify(summary, null, 2));
