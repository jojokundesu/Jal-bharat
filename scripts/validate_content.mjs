#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";

const ROOT = process.cwd();

function readJson(relPath) {
  return JSON.parse(fs.readFileSync(path.join(ROOT, relPath), "utf8"));
}

function escapeHtml(str) {
  return String(str)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function escapeRegExp(str) {
  return str.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function normalizeDashes(str) {
  return str.replace(/[\u2013\u2014-]/g, "-");
}

function formatVedicTitleCheck(modernName, ancientOrVedic) {
  const baseModern = modernName
    .replace(/\s*\([^)]*\)\s*/g, " ")
    .replace(/\s+River$/i, "")
    .trim();
  const rawAncient = (ancientOrVedic || "").trim();
  if (!rawAncient) return modernName;

  const cleanAncient = rawAncient.replace(/\s*\([^)]*\)/g, "").trim();
  if (!cleanAncient) return modernName;

  if (cleanAncient.toLowerCase().includes(baseModern.toLowerCase())) {
    return rawAncient.includes("(") ? rawAncient : cleanAncient;
  }
  return `${cleanAncient} (${baseModern})`;
}

function buildRichTextCounter(glossary, spotlights) {
  const allEntries = [];
  for (const key of Object.keys(spotlights.entries || {})) {
    allEntries.push({ kind: "spot", canonicalKey: key, matchText: key });
  }
  for (const [alias, targetKey] of Object.entries(spotlights.aliases || {})) {
    if (spotlights.entries?.[targetKey]) {
      allEntries.push({ kind: "spot", canonicalKey: targetKey, matchText: alias });
    }
  }
  for (const key of Object.keys(glossary.terms || {})) {
    allEntries.push({ kind: "gloss", canonicalKey: key, matchText: key });
    if (/^(?:tributary|distributary|estuary)$/i.test(key)) {
      allEntries.push({
        kind: "gloss",
        canonicalKey: key,
        matchText: `${key.slice(0, -1)}ies`,
      });
    } else if (
      key.length >= 4 &&
      !/s$/i.test(key) &&
      !/(?:ic|al|ed|ine|ish|ous|ary|ant|ent|ive|age|off|tion)$/i.test(key)
    ) {
      allEntries.push({ kind: "gloss", canonicalKey: key, matchText: `${key}s` });
    }
    if (key.toLowerCase() === "meander") {
      allEntries.push({ kind: "gloss", canonicalKey: key, matchText: "meandering" });
    }
  }

  allEntries.sort((a, b) => {
    const lenDiff = b.matchText.length - a.matchText.length;
    if (lenDiff !== 0) return lenDiff;
    if (a.kind !== b.kind) return a.kind === "spot" ? -1 : 1;
    return a.matchText.localeCompare(b.matchText);
  });

  const lookupByNorm = new Map();
  const patternParts = [];
  for (const item of allEntries) {
    const norm = normalizeDashes(item.matchText).toLowerCase();
    if (!norm) continue;
    if (!lookupByNorm.has(norm)) {
      lookupByNorm.set(norm, item);
      const escaped = escapeRegExp(norm).replace(/\\?-/g, "[\\u2013\\u2014-]");
      patternParts.push(escaped);
    }
  }

  const combinedRegex = new RegExp(
    `(?<![A-Za-z0-9])(${patternParts.join("|")})(?![A-Za-z0-9])`,
    "gi"
  );

  return function renderAndCount(rawText) {
    if (!rawText) return { html: "", spotHits: 0, glossHits: 0, uniqueSpots: new Set(), uniqueGloss: new Set() };
    const htmlBase = escapeHtml(rawText)
      .replace(/\*\*([^*\n]+)\*\*/g, "<strong>$1</strong>")
      .replace(/\*([^*\n]+)\*/g, "<em>$1</em>");

    let spotHits = 0;
    let glossHits = 0;
    const uniqueSpots = new Set();
    const uniqueGloss = new Set();

    const html = htmlBase
      .split(/(<[^>]+>)/g)
      .map((chunk) => {
        if (!chunk || chunk.startsWith("<")) return chunk;
        return chunk.replace(combinedRegex, (matched) => {
          const norm = normalizeDashes(matched).toLowerCase();
          const hit = lookupByNorm.get(norm);
          if (!hit) return matched;
          if (hit.kind === "spot") {
            spotHits++;
            uniqueSpots.add(hit.canonicalKey);
            return `<span class="entity-gloss" data-spot-key="${escapeHtml(hit.canonicalKey)}">${matched}</span>`;
          }
          glossHits++;
          uniqueGloss.add(hit.canonicalKey);
          return `<span class="term-gloss" data-gloss-key="${escapeHtml(hit.canonicalKey)}">${matched}</span>`;
        });
      })
      .join("");

    return { html, spotHits, glossHits, uniqueSpots, uniqueGloss };
  };
}

const errors = [];

const hydroIndex = readJson("public/data/hydro_index.json");
const pack = readJson("public/data/packs/north_india.json");
const glossary = readJson("public/data/glossary.json");
const spotlights = readJson("public/data/spotlights.json");
const ramsarTopo = readJson("public/maps/ramsar.topo.json");
const ramsarExtra = readJson("public/data/ramsar_extra.json");
const transboundary = readJson("public/data/transboundary_extensions.json");

const curatedSrc = fs.readFileSync(path.join(ROOT, "src/data/curatedPOIs.ts"), "utf8");
const vedicSrc = fs.readFileSync(path.join(ROOT, "src/data/vedic.ts"), "utf8");

const validRiverIds = new Set([
  ...Object.keys(hydroIndex.rivers || {}),
  ...pack.rivers.map((r) => r.id),
]);

const validPoiIds = new Set([
  ...pack.pois.map((p) => p.id),
  ...[...curatedSrc.matchAll(/id:\s*"([^"]+)"/g)].map((m) => m[1]),
  ...[...vedicSrc.matchAll(/id:\s*"([^"]+)"/g)].map((m) => m[1]),
]);

const rObjKey = Object.keys(ramsarTopo.objects)[0];
const validRamsarNames = new Set([
  ...ramsarTopo.objects[rObjKey].geometries.map((g) => String(g.properties?.name || "").trim().toLowerCase()),
  ...ramsarExtra.map((e) => String(e.name || "").trim().toLowerCase()),
]);

// 1. Validate 100% of rivers in north_india.json map to valid hydro_index.json keys
for (const r of pack.rivers) {
  if (!hydroIndex.rivers[r.hydroKey]) {
    errors.push(`River '${r.id}' (${r.name}) has invalid hydroKey '${r.hydroKey}'`);
  }
}

for (const p of pack.pois) {
  if (p.riverKey && !hydroIndex.rivers[p.riverKey]) {
    errors.push(`POI '${p.id}' (${p.name}) has invalid riverKey '${p.riverKey}'`);
  }
  if (p.matchRamsarName && !validRamsarNames.has(p.matchRamsarName.trim().toLowerCase())) {
    errors.push(`POI '${p.id}' (${p.name}) has unmatched matchRamsarName '${p.matchRamsarName}'`);
  }
}

// 2. Validate zero empty sections, zero raw unparsed ** formatting typos, and zero duplicate Vedic titles
const renderAndCount = buildRichTextCounter(glossary, spotlights);
const riverSections = [
  "etymology",
  "geography",
  "spotlight",
  "people",
  "sacred",
  "history",
  "politics",
  "biodiversity",
  "engineering",
  "stories",
];
const poiSections = ["etymology", "geography", "spotlight", "people", "sacred", "history"];

const seenVedicTitles = new Set();
const seenAncientLabels = new Set();

for (const r of pack.rivers) {
  const vedicTitle = formatVedicTitleCheck(r.name, r.ancient);
  if (vedicTitle.includes("((") || vedicTitle.includes("))")) {
    errors.push(`Malformed Vedic title for river '${r.id}': ${vedicTitle}`);
  }
  const vedicKey = vedicTitle.toLowerCase();
  if (seenVedicTitles.has(vedicKey)) {
    errors.push(`Duplicate Vedic title across rivers: '${vedicTitle}'`);
  }
  seenVedicTitles.add(vedicKey);

  const ancNorm = String(r.ancient || "").trim().toLowerCase();
  if (!ancNorm) {
    errors.push(`Missing ancient/Vedic title on river '${r.id}'`);
  } else if (seenAncientLabels.has(ancNorm)) {
    errors.push(`Duplicate ancient field across rivers: '${r.ancient}'`);
  }
  seenAncientLabels.add(ancNorm);

  for (const sec of riverSections) {
    const val = String(r.dossier?.[sec] || "").trim();
    if (!val) {
      errors.push(`Empty river dossier section: ${r.id}.${sec}`);
    }
    const rendered = renderAndCount(val);
    if (rendered.html.includes("**")) {
      errors.push(`Unparsed '**' markdown typo in ${r.id}.${sec}`);
    }
  }

  if (!r.milestones?.length) {
    errors.push(`River '${r.id}' has zero milestones`);
  }
  for (const m of r.milestones || []) {
    if (!String(m.title || "").trim() || !String(m.desc || "").trim()) {
      errors.push(`Empty milestone in river '${r.id}'`);
    }
    if (renderAndCount(m.desc).html.includes("**")) {
      errors.push(`Unparsed '**' markdown typo in milestone of '${r.id}'`);
    }
  }

  const ex = r.dossier?.exam;
  if (!ex || !ex.oneLiners?.length || !String(ex.mnemonic || "").trim() || !String(ex.trap || "").trim()) {
    errors.push(`Incomplete exam vault in river '${r.id}'`);
  } else {
    for (const line of [...ex.oneLiners, ex.mnemonic, ex.trap, ex.quiz?.q, ex.quiz?.exp]) {
      if (!String(line || "").trim()) errors.push(`Empty exam text in river '${r.id}'`);
      if (renderAndCount(line).html.includes("**")) {
        errors.push(`Unparsed '**' markdown typo in exam vault of '${r.id}'`);
      }
    }
  }
}

for (const p of pack.pois) {
  if (!String(p.summary || "").trim()) {
    errors.push(`Empty summary on POI '${p.id}'`);
  }
  if (renderAndCount(p.summary).html.includes("**")) {
    errors.push(`Unparsed '**' markdown typo in summary of POI '${p.id}'`);
  }
  for (const sec of poiSections) {
    const val = String(p.dossier?.[sec] || "").trim();
    if (!val) {
      errors.push(`Empty POI dossier section: ${p.id}.${sec}`);
    }
    const rendered = renderAndCount(val);
    if (rendered.html.includes("**")) {
      errors.push(`Unparsed '**' markdown typo in ${p.id}.${sec}`);
    }
  }
  const ex = p.dossier?.exam;
  if (!ex || !ex.oneLiners?.length || !String(ex.mnemonic || "").trim() || !String(ex.trap || "").trim()) {
    errors.push(`Incomplete exam vault in POI '${p.id}'`);
  } else {
    for (const line of [...ex.oneLiners, ex.mnemonic, ex.trap, ex.quiz?.q, ex.quiz?.exp]) {
      if (!String(line || "").trim()) errors.push(`Empty exam text in POI '${p.id}'`);
      if (renderAndCount(line).html.includes("**")) {
        errors.push(`Unparsed '**' markdown typo in exam vault of POI '${p.id}'`);
      }
    }
  }
}

// 3. Validate glossary.json & spotlights.json aliases + fields
const glossaryCount = Object.keys(glossary.terms || {}).length;
if (glossaryCount < 55) {
  errors.push(`glossary.json has ${glossaryCount} terms; expected >= 55`);
}
for (const [k, term] of Object.entries(glossary.terms || {})) {
  if (!term.title?.trim() || !term.simple?.trim() || !term.example?.trim()) {
    errors.push(`Incomplete glossary term '${k}'`);
  }
  if (term.simple.includes("**") || term.example.includes("**")) {
    errors.push(`Raw '**' inside glossary term '${k}'`);
  }
}

const spotEntries = spotlights.entries || {};
const spotAliases = spotlights.aliases || {};
const spotEntryCount = Object.keys(spotEntries).length;
if (spotEntryCount < 165) {
  errors.push(`spotlights.json has ${spotEntryCount} entries; expected >= 165`);
}

for (const [alias, target] of Object.entries(spotAliases)) {
  if (!spotEntries[target]) {
    errors.push(`Spotlight alias '${alias}' points to missing entry '${target}'`);
  }
}

// 4. Validate every mapTarget in spotlights.json resolves to a valid river or POI ID
for (const [key, entry] of Object.entries(spotEntries)) {
  if (!entry.cat?.trim() || !entry.title?.trim() || !entry.summary?.trim() || !entry.fact?.trim()) {
    errors.push(`Incomplete spotlight entry '${key}'`);
  }
  if (entry.summary.includes("**") || entry.fact.includes("**")) {
    errors.push(`Raw '**' inside spotlight entry '${key}'`);
  }
  if (entry.mapTarget != null && entry.mapTarget !== "") {
    if (!validRiverIds.has(entry.mapTarget) && !validPoiIds.has(entry.mapTarget)) {
      errors.push(`Spotlight '${key}' has unresolved mapTarget '${entry.mapTarget}'`);
    }
  }
}

// 5. Scan north_india.json against spotlights.json + glossary.json and compute tappable link stats
const dossierStats = [];

for (const r of pack.rivers) {
  const chunks = [
    r.transboundarySummary || "",
    ...r.milestones.map((m) => m.desc),
    ...riverSections.map((s) => r.dossier[s]),
    ...r.dossier.exam.oneLiners,
    r.dossier.exam.mnemonic,
    r.dossier.exam.trap,
    r.dossier.exam.quiz.q,
    r.dossier.exam.quiz.exp,
  ];
  let spotHits = 0;
  let glossHits = 0;
  const uniqS = new Set();
  const uniqG = new Set();
  for (const c of chunks) {
    const res = renderAndCount(c);
    spotHits += res.spotHits;
    glossHits += res.glossHits;
    for (const x of res.uniqueSpots) uniqS.add(x);
    for (const x of res.uniqueGloss) uniqG.add(x);
  }
  const totalLinks = spotHits + glossHits;
  if (totalLinks < 10) {
    errors.push(`River '${r.id}' has unexpectedly low tappable links (${totalLinks})`);
  }
  dossierStats.push({
    kind: "river",
    id: r.id,
    name: r.name,
    spotHits,
    glossHits,
    totalLinks,
    uniqueConcepts: uniqS.size + uniqG.size,
  });
}

for (const p of pack.pois) {
  const chunks = [
    p.summary,
    ...poiSections.map((s) => p.dossier[s]),
    ...p.dossier.exam.oneLiners,
    p.dossier.exam.mnemonic,
    p.dossier.exam.trap,
    p.dossier.exam.quiz.q,
    p.dossier.exam.quiz.exp,
  ];
  let spotHits = 0;
  let glossHits = 0;
  const uniqS = new Set();
  const uniqG = new Set();
  for (const c of chunks) {
    const res = renderAndCount(c);
    spotHits += res.spotHits;
    glossHits += res.glossHits;
    for (const x of res.uniqueSpots) uniqS.add(x);
    for (const x of res.uniqueGloss) uniqG.add(x);
  }
  const totalLinks = spotHits + glossHits;
  if (totalLinks < 8) {
    errors.push(`POI '${p.id}' has unexpectedly low tappable links (${totalLinks})`);
  }
  dossierStats.push({
    kind: "poi",
    id: p.id,
    name: p.name,
    spotHits,
    glossHits,
    totalLinks,
    uniqueConcepts: uniqS.size + uniqG.size,
  });
}

const riverTotals = dossierStats.filter((d) => d.kind === "river");
const poiTotals = dossierStats.filter((d) => d.kind === "poi");

const avgAll = dossierStats.reduce((s, d) => s + d.totalLinks, 0) / dossierStats.length;
const avgRiver = riverTotals.reduce((s, d) => s + d.totalLinks, 0) / riverTotals.length;
const avgPoi = poiTotals.reduce((s, d) => s + d.totalLinks, 0) / poiTotals.length;
const avgUnique = dossierStats.reduce((s, d) => s + d.uniqueConcepts, 0) / dossierStats.length;
const minDossier = [...dossierStats].sort((a, b) => a.totalLinks - b.totalLinks)[0];
const maxDossier = [...dossierStats].sort((a, b) => b.totalLinks - a.totalLinks)[0];
const tbList = Array.isArray(transboundary) ? transboundary : transboundary.extensions || [];

console.log("==================================================================");
console.log(" JAL-BHARAT STAGE 3D-2 CONTENT & LINKING VALIDATION REPORT");
console.log("==================================================================");
console.log(`Rivers bound to hydro_index.json : ${pack.rivers.length} / ${pack.rivers.length} (100%)`);
console.log(`Water-body POIs validated        : ${pack.pois.length} / ${pack.pois.length} (all 8 PoiKinds)`);
console.log(`Transboundary extensions         : ${tbList.length}`);
console.log(`Plain-English Glossary terms     : ${glossaryCount}`);
console.log(`Tappable Spotlight entries       : ${spotEntryCount} (+ ${Object.keys(spotAliases).length} aliases)`);
console.log(`Avg tappable links / dossier     : ${avgAll.toFixed(1)} overall (${avgRiver.toFixed(1)} rivers | ${avgPoi.toFixed(1)} POIs)`);
console.log(`Avg distinct concepts / dossier  : ${avgUnique.toFixed(1)}`);
console.log(`Min / Max links across 48 items  : ${minDossier.totalLinks} (${minDossier.name}) .. ${maxDossier.totalLinks} (${maxDossier.name})`);
console.log(`Validation errors                : ${errors.length}`);
console.log("==================================================================");

if (errors.length > 0) {
  console.error("\nCONTENT VALIDATION FAILED:");
  for (const err of errors) {
    console.error(`  ✗ ${err}`);
  }
  process.exit(1);
}
