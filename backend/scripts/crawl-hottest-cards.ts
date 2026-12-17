import 'dotenv/config';
import { chromium, type Page } from 'playwright';
import { createClient } from '@supabase/supabase-js';

declare const process: {
  env: Record<string, string | undefined>;
  exit: (code?: number) => never;
};

const SUPABASE_URL =
  process.env.SUPABASE_URL ||
  process.env.EXPO_PUBLIC_SUPABASE_URL ||
  '';

const SUPABASE_KEY =
  process.env.SUPABASE_SECRET_KEY ||
  process.env.SUPABASE_SERVICE_ROLE_KEY ||
  process.env.SUPABASE_ANON_KEY ||
  '';

if (!SUPABASE_URL || !SUPABASE_KEY) {
  console.error(
    '缺少環境變數：請在 backend/.env 設定 SUPABASE_URL 與 SUPABASE_SECRET_KEY'
  );
  process.exit(1);
}

const supabase = createClient(SUPABASE_URL, SUPABASE_KEY);

// 分批抓取設定（可依目前進度調整起始與結束頁數）
const START_PAGE = 202;
const END_PAGE = 300;
const SYNC_POKEAPI_ON_START = false;

const BASE_SEARCH_URL =
  'https://snkrdunk.com/search?keywords=Pokemon+Card+Game+%E3%83%88%E3%83%AC%E3%82%AB+%28%E3%82%B7%E3%83%B3%E3%82%B0%E3%83%AB%E3%82%AB%E3%83%BC%E3%83%89%29&searchCategoryIds=6%2F33&brandIds=pokemon&sort=hottest';

const SPECIES_CSV_URL =
  'https://raw.githubusercontent.com/PokeAPI/pokeapi/master/data/v2/csv/pokemon_species.csv';
const SPECIES_NAMES_CSV_URL =
  'https://raw.githubusercontent.com/PokeAPI/pokeapi/master/data/v2/csv/pokemon_species_names.csv';

const EXTRA_ALIASES: Array<{
  canonical_en: string;
  canonical_ja: string;
  canonical_zh: string;
  aliases: string[];
}> = [
  { canonical_en: 'Friends in Sinnoh', canonical_ja: 'シンオウの仲間たち', canonical_zh: '神奧的夥伴們', aliases: ['シンオウの仲間たち'] },
  { canonical_en: 'Friends in Hisui', canonical_ja: 'ヒスイの仲間たち', canonical_zh: '洗翠的夥伴們', aliases: ['ヒスイの仲間たち'] },
  { canonical_en: 'Friends in Galar', canonical_ja: 'ガラルたちの仲間たち', canonical_zh: '伽勒爾的夥伴們', aliases: ['ガラルたちの仲間たち'] },
  { canonical_en: 'Friends in Paldea', canonical_ja: 'パルデアの仲間たち', canonical_zh: '帕底亞的夥伴們', aliases: ['パルデアの仲間たち'] },
  { canonical_en: 'Elesa Sparkle', canonical_ja: 'カミツレのきらめき', canonical_zh: '小菊兒的閃耀', aliases: ['カミツレのきらめき'] },
  { canonical_en: 'Miriam', canonical_ja: 'ミモザ', canonical_zh: '美莎', aliases: ['ミモザ'] },
  { canonical_en: 'Iono', canonical_ja: 'ナンジャモ', canonical_zh: '奇樹', aliases: ['ナンジャモ'] },
  { canonical_en: 'Lillie', canonical_ja: 'リーリエ', canonical_zh: '莉莉艾', aliases: ['リーリエ'] },
  { canonical_en: 'Marnie', canonical_ja: 'マリィ', canonical_zh: '瑪俐', aliases: ['マリィ'] },
  { canonical_en: 'Cynthia', canonical_ja: 'シロナ', canonical_zh: '竹蘭', aliases: ['シロナ'] },
  { canonical_en: 'Carmine', canonical_ja: 'ゼイユ', canonical_zh: '丹瑜', aliases: ['ゼイユ'] },
  { canonical_en: 'Kieran', canonical_ja: 'スグリ', canonical_zh: '烏栗', aliases: ['スグリ'] },
  { canonical_en: 'N', canonical_ja: 'N', canonical_zh: 'Ｎ', aliases: ['N'] },
  { canonical_en: 'Ogerpon Teal Mask', canonical_ja: 'オーガポン みどりのめん', canonical_zh: '厄鬼椪 碧草面具', aliases: ['オーガポン みどりのめん', 'みどりのめん'] },
  { canonical_en: 'Ogerpon Hearthflame Mask', canonical_ja: 'オーガポン かまどのめん', canonical_zh: '厄鬼椪 火灶面具', aliases: ['オーガポン かまどのめん', 'かまどのめん'] },
  { canonical_en: 'Ogerpon Wellspring Mask', canonical_ja: 'オーガポン いどのめん', canonical_zh: '厄鬼椪 水井面具', aliases: ['オーガポン いどのめん', 'いどのめん'] },
  { canonical_en: 'Ogerpon Cornerstone Mask', canonical_ja: 'オーガポン いしずえのめん', canonical_zh: '厄鬼椪 礎石面具', aliases: ['オーガポン いしずえのめん', 'いしずえのめん'] },
];

type AliasRow = {
  canonical_en: string | null;
  canonical_ja: string;
  canonical_zh: string;
  aliases: string[] | null;
};

type RawCrawledCard = {
  snkrId: string;
  href: string;
  title: string;
  imageUrl: string;
};

function sleep(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function parseCsvLine(line: string): string[] {
  const result: string[] = [];
  let current = '';
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        current += '"';
        i++;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (ch === ',' && !inQuotes) {
      result.push(current);
      current = '';
    } else {
      current += ch;
    }
  }
  result.push(current);
  return result;
}

function parseCsv(csvText: string): Array<Record<string, string>> {
  const lines = csvText
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length > 0);
  if (lines.length === 0) return [];
  const headers = parseCsvLine(lines[0]);
  return lines.slice(1).map((line) => {
    const values = parseCsvLine(line);
    const row: Record<string, string> = {};
    headers.forEach((h, idx) => {
      row[h] = values[idx] ?? '';
    });
    return row;
  });
}

async function syncPokeApiAliases(): Promise<void> {
  try {
    console.log('正在同步 PokeAPI 全圖鑑繁中名稱對照表...');
    const [speciesRes, namesRes] = await Promise.all([
      fetch(SPECIES_CSV_URL),
      fetch(SPECIES_NAMES_CSV_URL),
    ]);
    if (!speciesRes.ok || !namesRes.ok) {
      console.warn('PokeAPI 下載失敗，改用現有資料庫對照表');
      return;
    }
    const [speciesCsv, namesCsv] = await Promise.all([
      speciesRes.text(),
      namesRes.text(),
    ]);
    const speciesRows = parseCsv(speciesCsv);
    const nameRows = parseCsv(namesCsv);

    const identifierMap = new Map<string, string>();
    for (const s of speciesRows) {
      if (s.id && s.identifier) identifierMap.set(s.id, s.identifier);
    }

    const bySpeciesId = new Map<string, { ja?: string; en?: string; zhHant?: string }>();
    for (const n of nameRows) {
      const sid = n.pokemon_species_id;
      const langId = n.local_language_id;
      const name = (n.name || '').trim();
      if (!sid || !name) continue;
      const entry = bySpeciesId.get(sid) || {};
      if (langId === '1') entry.ja = name;
      else if (langId === '9') entry.en = name;
      else if (langId === '12') entry.zhHant = name;
      bySpeciesId.set(sid, entry);
    }

    const aliasMap = new Map<string, AliasRow>();
    for (const [sid, info] of bySpeciesId.entries()) {
      if (!info.ja || !info.zhHant) continue;
      const enName = info.en || identifierMap.get(sid) || info.ja;
      aliasMap.set(info.ja, {
        canonical_en: enName,
        canonical_ja: info.ja,
        canonical_zh: info.zhHant,
        aliases: Array.from(new Set([info.ja, info.zhHant, ...(info.en ? [info.en] : [])])),
      });
    }

    for (const extra of EXTRA_ALIASES) {
      const existing = aliasMap.get(extra.canonical_ja);
      aliasMap.set(extra.canonical_ja, {
        canonical_en: extra.canonical_en || existing?.canonical_en || extra.canonical_ja,
        canonical_ja: extra.canonical_ja,
        canonical_zh: extra.canonical_zh,
        aliases: Array.from(
          new Set([
            ...(existing?.aliases || []),
            ...extra.aliases,
            extra.canonical_ja,
            extra.canonical_zh,
            extra.canonical_en,
          ])
        ),
      });
    }

    const list = Array.from(aliasMap.values());
    for (let i = 0; i < list.length; i += 200) {
      const batch = list.slice(i, i + 200);
      const { error } = await supabase
        .from('pokemon_aliases')
        .upsert(batch, { onConflict: 'canonical_ja' });
      if (error) {
        console.warn(`寫入 pokemon_aliases 批次失敗：${error.message}`);
        break;
      }
    }
    console.log(`PokeAPI 同步完成，共 ${list.length} 筆對照資料`);
  } catch (err) {
    console.warn('同步 PokeAPI 時發生例外，改用現有資料庫對照表：', err);
  }
}

/**
 * 保留原始稀有度（AR / SAR / SR / UR / MUR 等）與擴充包資訊，僅移除最前面的遊戲名稱前綴
 */
function parseCardTitle(rawTitle: string): {
  cleanNameJa: string;
  cardNumber: string;
} {
  const normalized = rawTitle.replace(/\s+/g, ' ').trim();
  const numMatch = normalized.match(/[\[\(（]?(\d{1,3}\/[A-Za-z0-9]{2,6})[\]\)）]?/);
  const cardNumber = numMatch ? numMatch[1] : '';

  let cleanNameJa = normalized
    .replace(/^ポケモンカードゲーム\s*/i, '')
    .replace(/^Pokemon Card Game\s*/i, '')
    .replace(/\s+/g, ' ')
    .trim();

  if (!cleanNameJa) cleanNameJa = normalized;
  return { cleanNameJa, cardNumber };
}

/**
 * 剝除卡號括號、擴充包名稱括號與稀有度字眼，只留下「純卡片本名」用於對照翻譯與偵測進化詞綴
 */
function extractPureCardNameJa(rawTitle: string): string {
  return rawTitle
    .replace(/\s+/g, ' ')
    .replace(/^ポケモンカードゲーム\s*/i, '')
    .replace(/^Pokemon Card Game\s*/i, '')
    .replace(/\[[^\]]*\]/g, ' ')
    .replace(/\([^)]*\)/g, ' ')
    .replace(/（[^）]*）/g, ' ')
    .replace(/【[^】]*】/g, ' ')
    .replace(/[:：]\s*(SAR|AR|SR|UR|SSR|CHR|CSR|HR|RRR|RR|MUR|MA|BWR|PROMO|プロモ)\b/gi, ' ')
    .replace(/\b(SAR|AR|SR|UR|SSR|CHR|CSR|HR|RRR|RR|MUR|MA|BWR|PROMO|プロモ)\b/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function matchSingleNameToZh(
  segment: string,
  sortedAliases: AliasRow[]
): string | null {
  const cleanSeg = segment.trim();
  if (!cleanSeg) return null;

  for (const item of sortedAliases) {
    const keywords = [item.canonical_ja, ...(item.aliases || [])].filter(Boolean);
    const matched = keywords.find((kw) => {
      if (kw.length === 1) {
        return cleanSeg === kw || new RegExp(`(?:^|\\s)${kw}(?:\\s|$)`).test(cleanSeg);
      }
      return cleanSeg.toLowerCase().includes(kw.toLowerCase());
    });

    if (matched) {
      return item.canonical_zh;
    }
  }
  return null;
}

function translateToZh(
  rawOrCleanNameJa: string,
  sortedAliases: AliasRow[]
): string | null {
  if (!rawOrCleanNameJa || sortedAliases.length === 0) return null;

  const pureName = extractPureCardNameJa(rawOrCleanNameJa);
  if (!pureName) return null;

  // 從標題括號前或主體部分偵測稀有度標籤（AR / SAR / SR / UR / MUR / CHR / CSR / HR / PROMO）
  const beforeBrackets = rawOrCleanNameJa.split(/[\[\(（【]/)[0] || rawOrCleanNameJa;
  const rarityMatch = beforeBrackets.match(
    /(?:^|\s|[:：])(SAR|AR|SR|UR|SSR|CHR|CSR|HR|RRR|RR|MUR|MA|BWR|PROMO|プロモ)(?=\s|$)/i
  );
  const rarity = rarityMatch
    ? rarityMatch[1].toUpperCase() === 'プロモ'
      ? 'PROMO'
      : rarityMatch[1].toUpperCase()
    : '';

  // 只從「純卡片本名」偵測進化或規則詞綴（VMAX / VSTAR / V-UNION / ex / GX / V）
  const suffixMatch = pureName.match(/(VMAX|VSTAR|V-UNION|ex|GX|V)(?:\s|&|$)/i);
  const suffix = suffixMatch
    ? suffixMatch[1].toLowerCase() === 'ex'
      ? 'ex'
      : suffixMatch[1].toUpperCase()
    : '';

  const nameWithoutSuffix = suffix
    ? pureName.replace(/(VMAX|VSTAR|V-UNION|ex|GX|V)(?:\s|&|$)/gi, ' ').trim()
    : pureName;

  // 支援雙寶可夢 TAG TEAM 卡名（如 ゲッコウガ&ゾロアークGX -> 甲賀忍蛙 & 索羅亞克 GX）
  let baseZh: string | null = null;
  if (nameWithoutSuffix.includes('&')) {
    const parts = nameWithoutSuffix
      .split('&')
      .map((p) => matchSingleNameToZh(p, sortedAliases))
      .filter((x): x is string => Boolean(x));

    baseZh = parts.length >= 2 ? parts.join(' & ') : parts[0] || null;
  } else {
    baseZh = matchSingleNameToZh(nameWithoutSuffix, sortedAliases);
  }

  if (!baseZh) return null;

  const partsToJoin = [baseZh];
  if (suffix && !baseZh.toLowerCase().includes(suffix.toLowerCase())) {
    partsToJoin.push(suffix);
  }
  if (rarity && !baseZh.toUpperCase().includes(rarity)) {
    partsToJoin.push(rarity);
  }

  return partsToJoin.join(' ');
}

async function loadAliases(): Promise<AliasRow[]> {
  const { data, error } = await supabase
    .from('pokemon_aliases')
    .select('canonical_en, canonical_ja, canonical_zh, aliases')
    .limit(5000);

  if (error) {
    console.warn('讀取 pokemon_aliases 失敗：', error.message);
    return [];
  }

  return (data || []).sort(
    (a, b) => (b.canonical_ja?.length || 0) - (a.canonical_ja?.length || 0)
  );
}

async function crawlPage(page: Page, pageNum: number): Promise<RawCrawledCard[]> {
  const url = `${BASE_SEARCH_URL}&page=${pageNum}`;
  console.log(`\n正在載入第 ${pageNum} 頁...`);

  await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 60000 });
  await page
    .waitForSelector('a[href*="/apparels/"], a[href*="/products/"]', {
      timeout: 25000,
    })
    .catch(() => null);
  await sleep(1600);

  await page.evaluate(async () => {
    window.scrollTo(0, document.body.scrollHeight / 2);
    await new Promise((r) => setTimeout(r, 500));
    window.scrollTo(0, document.body.scrollHeight);
  });
  await sleep(800);

  const items = await page.evaluate(() => {
    const anchors = Array.from(
      document.querySelectorAll<HTMLAnchorElement>(
        'a[href*="/apparels/"], a[href*="/products/"]'
      )
    );
    const seen = new Set<string>();
    const results: Array<{
      snkrId: string;
      href: string;
      title: string;
      imageUrl: string;
    }> = [];

    for (const a of anchors) {
      const href = a.getAttribute('href') || '';
      const idMatch = href.match(/\/(?:apparels|products)\/(\d+)/);
      if (!idMatch) continue;

      const snkrId = idMatch[1];
      if (seen.has(snkrId)) continue;

      const img = a.querySelector('img');
      const rawText = (
        img?.getAttribute('alt') ||
        a.innerText ||
        a.textContent ||
        ''
      )
        .replace(/\s+/g, ' ')
        .trim();

      if (!rawText) continue;

      const imageUrl =
        img?.getAttribute('src') || img?.getAttribute('data-src') || '';

      seen.add(snkrId);
      results.push({
        snkrId,
        href: href.startsWith('http') ? href : `https://snkrdunk.com${href}`,
        title: rawText,
        imageUrl,
      });
    }

    return results;
  });

  console.log(`第 ${pageNum} 頁共擷取到 ${items.length} 張單卡`);
  return items;
}

async function upsertPageCards(
  items: RawCrawledCard[],
  aliases: AliasRow[]
): Promise<{ saved: number; translated: number }> {
  const rows = items.map((item) => {
    const { cleanNameJa, cardNumber } = parseCardTitle(item.title);
    const nameZh = translateToZh(cleanNameJa, aliases);

    return {
      id: `snkr-${item.snkrId}`,
      card_number: cardNumber || '-',
      name_ja: cleanNameJa,
      name_en: cleanNameJa,
      name_zh: nameZh,
      language: 'ja',
      image_url: item.imageUrl || null,
      updated_at: new Date().toISOString(),
    };
  });

  const { error } = await supabase
    .from('cards')
    .upsert(rows, { onConflict: 'id' });

  if (error) {
    console.error('寫入 Supabase 失敗：', error.message);
    return { saved: 0, translated: 0 };
  }

  const translated = rows.filter((r) => Boolean(r.name_zh)).length;
  return { saved: rows.length, translated };
}

/**
 * 全庫掃描並校正既有卡片的 name_zh（修掉先前誤加的 VSTAR / VMAX / GX，並補齊可翻譯名稱與稀有度）
 */
async function retranslateExistingCards(sortedAliases: AliasRow[]) {
  console.log('\n開始檢查並校正資料庫內既有卡片的繁中名稱...');
  const pageSize = 1000;
  let from = 0;
  let updatedCount = 0;

  while (true) {
    const { data, error } = await supabase
      .from('cards')
      .select('id, name_ja, name_zh')
      .like('id', 'snkr-%')
      .order('id', { ascending: true })
      .range(from, from + pageSize - 1);

    if (error || !data || data.length === 0) break;

    for (const row of data) {
      const correctedZh = translateToZh(row.name_ja || '', sortedAliases);
      if (correctedZh && correctedZh !== row.name_zh) {
        const { error: upErr } = await supabase
          .from('cards')
          .update({
            name_zh: correctedZh,
            updated_at: new Date().toISOString(),
          })
          .eq('id', row.id);

        if (!upErr) updatedCount++;
      }
    }

    if (data.length < pageSize) break;
    from += pageSize;
  }

  console.log(`既有卡片繁中名稱校正完成：共修正／補齊 ${updatedCount} 張。`);
}

async function main() {
  if (SYNC_POKEAPI_ON_START) {
    await syncPokeApiAliases();
  }

  const aliases = await loadAliases();
  console.log(`已載入 ${aliases.length} 筆繁中名稱對照規則`);
  console.log(`本次預計抓取區間：第 ${START_PAGE} 頁 ～ 第 ${END_PAGE} 頁`);

  const browser = await chromium.launch({
    headless: true,
    args: ['--disable-blink-features=AutomationControlled'],
  });
  const context = await browser.newContext({
    userAgent:
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
    locale: 'ja-JP',
    extraHTTPHeaders: {
      'Accept-Language': 'ja,en-US;q=0.9,en;q=0.8',
      Referer: 'https://snkrdunk.com/',
    },
  });
  await context.addInitScript(() => {
    Object.defineProperty(navigator, 'webdriver', { get: () => undefined });
  });
  const page = await context.newPage();

  let totalSaved = 0;
  let totalTranslated = 0;
  let lastSuccessPage = START_PAGE - 1;

  try {
    for (let p = START_PAGE; p <= END_PAGE; p++) {
      let pageItems = await crawlPage(page, p);

      if (pageItems.length === 0) {
        console.log(`第 ${p} 頁未抓到資料，冷卻 20 秒後重試一次...`);
        await sleep(20000);
        pageItems = await crawlPage(page, p);
      }

      if (pageItems.length === 0) {
        console.log(
          `第 ${p} 頁重試後仍無資料，可能已到底或觸發頻率限制，安全停止。`
        );
        break;
      }

      const { saved, translated } = await upsertPageCards(pageItems, aliases);
      totalSaved += saved;
      totalTranslated += translated;
      lastSuccessPage = p;
      console.log(
        `第 ${p} 頁已即時入庫（本頁 ${saved} 張，漢化 ${translated} 張｜累計 ${totalSaved} 張）`
      );

      if (p % 20 === 0 && p < END_PAGE) {
        console.log('已連續抓取 20 頁，主動休息 15 秒降溫...');
        await sleep(15000);
      } else {
        await sleep(2500 + Math.floor(Math.random() * 2000));
      }
    }
  } finally {
    await browser.close();
  }

  await retranslateExistingCards(aliases);

  console.log(
    `\n本輪結束！最後成功頁數：第 ${lastSuccessPage} 頁｜累計寫入 ${totalSaved} 張（其中 ${totalTranslated} 張已自動漢化）。`
  );
  if (lastSuccessPage < 358) {
    console.log(
      `下次若要接續抓取，請將 START_PAGE 改為 ${lastSuccessPage + 1}。`
    );
  }
}

main().catch((err) => {
  console.error('執行發生錯誤：', err);
  process.exit(1);
});