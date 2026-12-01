import { describe, it, expect, beforeEach } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { JSDOM } from "jsdom";
import { RichTextEngine } from "../src/ui/RichText";
import { formatVedicTitle } from "../src/data/vedic";
import { sanitizeRamsarDistrict } from "../src/data/mapLoader";
import { decodeDamType } from "../src/ui/DossierRenderer";
import { StudyStore } from "../src/ui/StudyStore";
import { HistoryNav } from "../src/ui/HistoryNav";
import type { GlossaryFile, PacksIndexFile, SpotlightsFile, Tier1Pack } from "../src/types";

const ROOT = process.cwd();

describe("Jal-Bharat Stage 3C: RichText, Vedic Titles, Sanitizers, StudyStore, HistoryNav & PWA Integrity", () => {
  const glossary = JSON.parse(
    fs.readFileSync(path.join(ROOT, "public/data/glossary.json"), "utf8")
  ) as GlossaryFile;
  const spotlights = JSON.parse(
    fs.readFileSync(path.join(ROOT, "public/data/spotlights.json"), "utf8")
  ) as SpotlightsFile;

  it("converts **bold** cleanly, escapes raw HTML, and highlights terms & spotlights without nested tags", () => {
    const engine = new RichTextEngine(glossary, spotlights);
    const input =
      "Powered by **Bhakra–Nangal** across the **alluvial** doab & Ken-Betwa <script>alert(1)</script> tributary.";
    const out = engine.render(input);

    // Zero stray ** markers and no unescaped script tag
    expect(out).not.toContain("**");
    expect(out).not.toContain("<script>");
    expect(out).toContain("&lt;script&gt;");
    expect(out).toContain("<strong>");

    // Hyphen/en-dash matching for both Bhakra-Nangal and Ken-Betwa
    expect(out).toContain('class="entity-gloss" data-spot-key="Bhakra-Nangal"');
    expect(out).toContain('class="entity-gloss" data-spot-key="Ken-Betwa"');
    expect(out).toContain('class="term-gloss" data-gloss-key="alluvial"');
    expect(out).toContain('class="term-gloss" data-gloss-key="doab"');

    // Parse with JSDOM to verify zero nested gloss tags inside gloss tags
    const dom = new JSDOM(`<div>${out}</div>`);
    const nested = dom.window.document.querySelectorAll(
      ".term-gloss .term-gloss, .term-gloss .entity-gloss, .entity-gloss .term-gloss, .entity-gloss .entity-gloss"
    );
    expect(nested.length).toBe(0);
  });

  it("formats Vedic river headings cleanly with zero duplicated parentheticals", () => {
    expect(formatVedicTitle("Indus River", "Sindhu")).toBe("Sindhu (Indus)");
    expect(formatVedicTitle("Satluj River", "Shutudri")).toBe("Shutudri (Satluj)");
    expect(formatVedicTitle("Jhelum", "Vitasta (Jhelum)")).toBe("Vitasta (Jhelum)");
    expect(formatVedicTitle("Ganga", "Jahnavi / Bhagirathi–Ganga")).toBe(
      "Jahnavi / Bhagirathi–Ganga"
    );
    // Ensure zero double parentheses ever occur
    expect(formatVedicTitle("Indus River", "Sindhu (Indus)")).toBe("Sindhu (Indus)");
    expect(formatVedicTitle("Indus River", "Sindhu (Indus)")).not.toContain("((");
  });

  it("sanitizes concatenated Bharatmaps Ramsar district-state artifacts cleanly", () => {
    expect(sanitizeRamsarDistrict("Uttara Kannadakarnataka", "Karnataka")).toBe("Uttara Kannada");
    expect(sanitizeRamsarDistrict("Mandyakarnataka", "Karnataka")).toBe("Mandya");
    expect(sanitizeRamsarDistrict("Indoremadhya Pradesh", "Madhya Pradesh")).toBe("Indore");
    expect(sanitizeRamsarDistrict("South 24 Parganaswest Bengal", "West Bengal")).toBe(
      "South 24 Parganas"
    );
    expect(sanitizeRamsarDistrict("West tripura", "Tripura")).toBe("West Tripura");
    expect(sanitizeRamsarDistrict("South Goagoa", "Goa")).toBe("South Goa");
    expect(sanitizeRamsarDistrict("Leh Ladakhladakh", "Ladakh")).toBe("Leh Ladakh");
  });

  it("decodes CWC NRLD dam type codes into human-readable engineering terms", () => {
    expect(decodeDamType("TE")).toContain("Earthen Dam");
    expect(decodeDamType("PG")).toContain("Concrete / Masonry Gravity Dam");
    expect(decodeDamType("ER")).toContain("Rockfill Dam");
    expect(decodeDamType("TE/PG")).toContain("Composite Earth & Gravity Dam");
  });

  it("persists study progress in localStorage and round-trips export/import JSON backup", () => {
    const dom = new JSDOM("<!doctype html><html><body></body></html>", {
      url: "https://example.org/",
    });
    const prevWin = globalThis.window;
    globalThis.window = dom.window as unknown as typeof globalThis.window;
    try {
      const store = new StudyStore();
      expect(store.toggleMastered("river:ganga_river__ganga")).toBe(true);
      expect(store.toggleBookmark("ramsar:wular_lake")).toBe(true);
      store.setNote("river:ganga_river__ganga", "Devprayag = Bhagirathi + Alaknanda");
      store.recordQuizAttempt(true, 3);

      const backupJson = store.exportBackup();
      const store2 = new StudyStore();
      store2.toggleMastered("river:ganga_river__ganga"); // clear it
      expect(store2.isMastered("river:ganga_river__ganga")).toBe(false);

      const res = store2.importBackup(backupJson);
      expect(res.ok).toBe(true);
      expect(store2.isMastered("river:ganga_river__ganga")).toBe(true);
      expect(store2.isBookmarked("ramsar:wular_lake")).toBe(true);
      expect(store2.getNote("river:ganga_river__ganga")).toContain("Devprayag");
      expect(store2.getQuizStats().bestStreak).toBe(3);
    } finally {
      globalThis.window = prevWin;
    }
  });

  it("closes overlay layers in strict LIFO order via HistoryNav on Android Back (popstate)", () => {
    const dom = new JSDOM("<!doctype html><html><body></body></html>", {
      url: "https://example.org/",
    });
    const prevWin = globalThis.window;
    globalThis.window = dom.window as unknown as typeof globalThis.window;
    try {
      const nav = new HistoryNav();
      const closed: string[] = [];
      nav.pushLayer("sheetExpanded", () => closed.push("sheet"));
      nav.pushLayer("comparatorModal", () => closed.push("comparator"));
      nav.pushLayer("glossPopup", () => closed.push("gloss"));

      expect(nav.getDepth()).toBe(3);
      dom.window.dispatchEvent(new dom.window.PopStateEvent("popstate"));
      expect(closed).toEqual(["gloss"]);
      dom.window.dispatchEvent(new dom.window.PopStateEvent("popstate"));
      expect(closed).toEqual(["gloss", "comparator"]);
      dom.window.dispatchEvent(new dom.window.PopStateEvent("popstate"));
      expect(closed).toEqual(["gloss", "comparator", "sheet"]);
      nav.destroy();
    } finally {
      globalThis.window = prevWin;
    }
  });

  it("validates pack schemas (index, 24 North India rivers + 24 POIs, hydroKey/Ramsar bindings, depth) and PWA files", () => {
    const index = JSON.parse(
      fs.readFileSync(path.join(ROOT, "public/data/packs/index.json"), "utf8")
    ) as PacksIndexFile;
    expect(index.packs.length).toBeGreaterThanOrEqual(1);
    expect(index.packs.some((p) => p.packId === "north_india" && p.file === "north_india.json")).toBe(true);

    const north = JSON.parse(
      fs.readFileSync(path.join(ROOT, "public/data/packs/north_india.json"), "utf8")
    ) as Tier1Pack;
    expect(north.rivers.length).toBe(24);
    expect(north.pois.length).toBe(24);

    const hydroIndex = JSON.parse(
      fs.readFileSync(path.join(ROOT, "public/data/hydro_index.json"), "utf8")
    ) as { rivers: Record<string, unknown> };
    const ramsarTopo = JSON.parse(
      fs.readFileSync(path.join(ROOT, "public/maps/ramsar.topo.json"), "utf8")
    ) as { objects: Record<string, { geometries: Array<{ properties?: { name?: string } }> }> };
    const ramsarExtra = JSON.parse(
      fs.readFileSync(path.join(ROOT, "public/data/ramsar_extra.json"), "utf8")
    ) as Array<{ name: string }>;
    const rObjKey = Object.keys(ramsarTopo.objects)[0];
    const validRamsarNames = new Set([
      ...ramsarTopo.objects[rObjKey].geometries.map((g) => String(g.properties?.name || "").trim().toLowerCase()),
      ...ramsarExtra.map((e) => String(e.name || "").trim().toLowerCase()),
    ]);

    const sectionLengths: number[] = [];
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
    ] as const;

    for (const r of north.rivers) {
      expect(hydroIndex.rivers[r.hydroKey], `Missing hydroKey: ${r.hydroKey}`).toBeDefined();
      expect(r.milestones.length).toBeGreaterThanOrEqual(4);
      expect(r.dossier.exam.oneLiners.length).toBeGreaterThanOrEqual(4);
      expect(r.dossier.exam.quiz.opts.length).toBe(4);
      expect(r.sources.length).toBeGreaterThanOrEqual(2);
      for (const sec of riverSections) {
        const text = (r.dossier[sec] || "").trim();
        expect(text.length, `${r.id}.${sec} too short`).toBeGreaterThanOrEqual(120);
        sectionLengths.push(text.length);
      }
    }

    const poiKinds = new Set(north.pois.map((p) => p.kind));
    for (const reqKind of ["ramsar", "lake", "sacred", "dam", "glacier", "waterfall", "stepwell", "canal"]) {
      expect(poiKinds.has(reqKind as Tier1Pack["pois"][number]["kind"])).toBe(true);
    }

    const poiSections = ["etymology", "geography", "spotlight", "people", "sacred", "history"] as const;
    for (const p of north.pois) {
      if (p.riverKey) {
        expect(hydroIndex.rivers[p.riverKey], `Missing riverKey on ${p.id}: ${p.riverKey}`).toBeDefined();
      }
      if (p.matchRamsarName) {
        expect(validRamsarNames.has(p.matchRamsarName.trim().toLowerCase()), `Unmatched Ramsar: ${p.matchRamsarName}`).toBe(true);
      }
      expect(p.dossier.exam.oneLiners.length).toBeGreaterThanOrEqual(4);
      expect(p.dossier.exam.quiz.opts.length).toBe(4);
      for (const sec of poiSections) {
        const text = (p.dossier[sec] || "").trim();
        expect(text.length, `${p.id}.${sec} too short`).toBeGreaterThanOrEqual(100);
        sectionLengths.push(text.length);
      }
    }

    const avgSectionLength = sectionLengths.reduce((a, b) => a + b, 0) / sectionLengths.length;
    expect(avgSectionLength).toBeGreaterThanOrEqual(220);

    // PWA manifest, real PNG magic bytes, SW banned-list guard & GitHub Pages workflow
    const manifest = JSON.parse(
      fs.readFileSync(path.join(ROOT, "public/manifest.webmanifest"), "utf8")
    );
    expect(manifest.start_url).toBe("./");
    expect(manifest.scope).toBe("./");

    const png192 = fs.readFileSync(path.join(ROOT, "public/icons/icon-192.png"));
    const png512 = fs.readFileSync(path.join(ROOT, "public/icons/icon-512.png"));
    expect(png192.subarray(0, 4).toString("hex")).toBe("89504e47");
    expect(png512.subarray(0, 4).toString("hex")).toBe("89504e47");

    const swText = fs.readFileSync(path.join(ROOT, "public/sw.js"), "utf8");
    expect(swText).toContain("jal-bharat-v2");
    for (const banned of [
      "rivers_lod1.topo.json",
      "river_polygons.topo.json",
      "dams.geo.json",
      "districts_lgd_districts.topo.json",
    ]) {
      expect(swText).not.toContain(banned);
    }

    // Validate Stage 3D-2 Glossary (55+ terms) and Spotlights (165+ entries, aliases & mapTargets)
    const freshGlossary = JSON.parse(
      fs.readFileSync(path.join(ROOT, "public/data/glossary.json"), "utf8")
    ) as GlossaryFile;
    const freshSpotlights = JSON.parse(
      fs.readFileSync(path.join(ROOT, "public/data/spotlights.json"), "utf8")
    ) as SpotlightsFile;

    expect(Object.keys(freshGlossary.terms).length).toBeGreaterThanOrEqual(55);
    expect(Object.keys(freshSpotlights.entries).length).toBeGreaterThanOrEqual(165);

    const curatedSrc = fs.readFileSync(path.join(ROOT, "src/data/curatedPOIs.ts"), "utf8");
    const vedicSrc = fs.readFileSync(path.join(ROOT, "src/data/vedic.ts"), "utf8");
    const validTargets = new Set<string>([
      ...Object.keys(hydroIndex.rivers),
      ...north.rivers.map((r) => r.id),
      ...north.pois.map((p) => p.id),
      ...[...curatedSrc.matchAll(/id:\s*"([^"]+)"/g)].map((m) => m[1]),
      ...[...vedicSrc.matchAll(/id:\s*"([^"]+)"/g)].map((m) => m[1]),
    ]);

    for (const [alias, target] of Object.entries(freshSpotlights.aliases)) {
      expect(
        freshSpotlights.entries[target],
        `Alias '${alias}' missing target '${target}'`
      ).toBeDefined();
    }
    for (const [key, entry] of Object.entries(freshSpotlights.entries)) {
      expect(entry.summary.includes("**"), `Raw ** in spotlight ${key}`).toBe(false);
      if (entry.mapTarget) {
        expect(
          validTargets.has(entry.mapTarget),
          `Invalid mapTarget '${entry.mapTarget}' on spotlight '${key}'`
        ).toBe(true);
      }
    }

    const deployYml = fs.readFileSync(
      path.join(ROOT, ".github/workflows/deploy.yml"),
      "utf8"
    );
    expect(deployYml).toContain("actions/configure-pages@v5");
    expect(deployYml).toContain("actions/upload-pages-artifact@v3");
    expect(deployYml).toContain("actions/deploy-pages@v4");
  });
});
