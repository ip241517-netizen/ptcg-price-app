import { chromium, Page } from 'playwright';

export type ChartRangeKey = 'all' | 'oneWeek' | 'oneMonth' | 'threeMonths';
export type CardGrade = 'PSA 10' | 'PSA 9';

export type RawChartPoint = {
  rangeKey: ChartRangeKey;
  grade: CardGrade;
  optionLabel: string;
  date: string;        // 日本時間年月日 YYYY/MM/DD
  timestampMs: number; // 原始時間戳（毫秒）
  jpy: number;         // 該點日圓價格
  twd: number;         // 該點換算台幣價格
};

export type ParsedConditionPrice = {
  source: 'SNKRDUNK';
  grade: CardGrade;
  rangeKey?: ChartRangeKey;
  isTradeRecord?: boolean;
  conditionLabel: string;
  quantity: number;
  soldTimeText: string;
  soldAtMs?: number;
  jpyPrice: number;
  twdPrice: number;
  priceText: string;
  twdText: string;
  date: string;
  snkrdunkId: string;
};

export type MatchCriteria = {
  enName?: string;
  jaName?: string;
  numerator?: string;
  setCode?: string;
};

type RawPointObj = {
  timestamp?: number | string;
  price?: number;
};

type TradeItemObj = {
  price?: number;
  soldAt?: string;
  title?: string;
  label?: string;
};

type GradeFetchTarget = {
  grade: CardGrade;
  conditionCode: string;
  label: string;
};

const RANGE_KEYS: ChartRangeKey[] = ['all', 'oneWeek', 'oneMonth', 'threeMonths'];

const GRADE_TARGETS: GradeFetchTarget[] = [
  { grade: 'PSA 10', conditionCode: 'trading_card_single_psa10', label: 'PSA10' },
  { grade: 'PSA 9', conditionCode: 'trading_card_single_psa9', label: 'PSA9' },
];

const TOKYO_TZ = 'Asia/Tokyo';

function isHeadlessMode(): boolean {
  return process.env.SNKRDUNK_HEADLESS !== 'false';
}

export function extractDirectSnkrdunkId(cardId?: string | null): string | null {
  if (!cardId) return null;
  const trimmed = String(cardId).trim();
  const match = trimmed.match(/^snkr-(\d+)(?:\|.*)?$/i);
  return match?.[1] || null;
}

export async function getJpyToTwdRate(): Promise<number> {
  try {
    const res = await fetch('https://open.er-api.com/v6/latest/JPY');
    const json: any = await res.json();
    const rate = json?.rates?.TWD;
    if (typeof rate === 'number' && Number.isFinite(rate) && rate > 0) {
      return rate;
    }
  } catch {
    // 忽略網路錯誤，改用備援匯率
  }
  return 0.215;
}

function classifyPsaGrade(label: string): CardGrade | null {
  const upper = label.toUpperCase().replace(/\s+/g, '');
  if (upper.includes('PSA10') || upper.includes('SINGLE_PSA10')) return 'PSA 10';
  if (upper.includes('PSA9') || upper.includes('SINGLE_PSA9')) return 'PSA 9';
  return null;
}

function sanitizeTimestampMs(rawMs: number, nowMs: number): number {
  if (!Number.isFinite(rawMs) || rawMs <= 0) return nowMs;
  let ms = rawMs < 1e12 ? rawMs * 1000 : rawMs;
  if (ms > 1e14) ms = Math.floor(ms / 1000);
  const maxAllowed = nowMs + 24 * 3600 * 1000;
  return ms > maxAllowed ? nowMs : ms;
}

function normalizeTimestampMs(rawTs: number | string, nowMs = Date.now()): number {
  if (typeof rawTs === 'string') {
    const parsed = Date.parse(rawTs);
    if (Number.isFinite(parsed) && parsed > 0) return sanitizeTimestampMs(parsed, nowMs);
    const asNum = Number(rawTs);
    if (Number.isFinite(asNum) && asNum > 0) {
      return sanitizeTimestampMs(asNum, nowMs);
    }
    return nowMs;
  }
  if (!Number.isFinite(rawTs) || rawTs <= 0) return nowMs;
  return sanitizeTimestampMs(rawTs, nowMs);
}

/**
 * 統一以日本時間（Asia/Tokyo, UTC+9）格式化 YYYY/MM/DD，對齊 SNKRDUNK 官網基準
 */
function formatTokyoDateYmd(ms: number): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: TOKYO_TZ,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(new Date(ms));

  const y = parts.find((p) => p.type === 'year')?.value || '2026';
  const m = parts.find((p) => p.type === 'month')?.value || '01';
  const d = parts.find((p) => p.type === 'day')?.value || '01';
  return `${y}/${m}/${d}`;
}

function formatSoldTimeLabel(ms: number, nowMs = Date.now()): string {
  const diffMs = Math.max(0, nowMs - ms);
  const diffMins = Math.floor(diffMs / (1000 * 60));
  if (diffMins < 60) {
    return `${Math.max(1, diffMins)}分前`;
  }
  const diffHours = Math.floor(diffMs / (1000 * 60 * 60));
  if (diffHours < 24) {
    return `${Math.max(1, diffHours)}時間前`;
  }
  const diffDays = Math.floor(diffHours / 24);
  if (diffDays < 7) {
    return `${diffDays}日前`;
  }
  return formatTokyoDateYmd(ms);
}

function parseQuantityFromLabel(label?: string): number {
  if (!label) return 1;
  const m = label.match(/(\d+)\s*枚/);
  return m?.[1] ? Math.max(1, Number(m[1])) : 1;
}

function extractPointsFromPayload(json: any, nowMs: number): Array<{ tsMs: number; price: number }> {
  const result: Array<{ tsMs: number; price: number }> = [];
  const lines = Array.isArray(json?.chart?.lines) ? json.chart.lines : [];

  for (const line of lines) {
    const pts = Array.isArray(line?.points) ? line.points : [];
    for (const p of pts as Array<RawPointObj | [number | string, number]>) {
      if (Array.isArray(p) && p.length >= 2) {
        const price = Number(p[1]);
        if (Number.isFinite(price) && price > 0) {
          result.push({ tsMs: normalizeTimestampMs(p[0], nowMs), price });
        }
      } else if (p && typeof p === 'object') {
        const price = Number((p as RawPointObj).price);
        const rawTs = (p as RawPointObj).timestamp;
        if (Number.isFinite(price) && price > 0 && rawTs !== undefined) {
          result.push({ tsMs: normalizeTimestampMs(rawTs, nowMs), price });
        }
      }
    }
  }

  result.sort((a, b) => a.tsMs - b.tsMs);
  return result;
}

async function scrollPageToTriggerLazySections(page: Page) {
  for (const ratio of [0.4, 0.8]) {
    await page.evaluate((r) => {
      window.scrollTo(0, Math.floor(document.body.scrollHeight * r));
    }, ratio);
    await page.waitForTimeout(800);
  }
}

function filterExactCardItems(
  items: Array<{ id: string; href: string; text: string }>,
  criteria: MatchCriteria
): Array<{ id: string; href: string; text: string }> {
  const enLower = (criteria.enName || '').trim().toLowerCase();
  const jaClean = (criteria.jaName || '').trim();
  const num = (criteria.numerator || '').trim();
  const setUpper = (criteria.setCode || '').trim().toUpperCase();

  const baseMatched = items.filter((item) => {
    const t = item.text;
    const tLower = t.toLowerCase();

    const nameOk =
      (enLower && tLower.includes(enLower)) ||
      (jaClean && t.includes(jaClean)) ||
      (!enLower && !jaClean);

    if (!nameOk) return false;

    if (!jaClean.includes('&') && !enLower.includes('&') && t.includes('&')) {
      return false;
    }

    if (num) {
      const numNoZero = String(Number(num));
      const numRegex = new RegExp(`(?:^|[^0-9])0*${numNoZero}(?:\\s*\\/\\s*\\d+|[^0-9]|$)`);
      if (!numRegex.test(t)) return false;
    }

    return true;
  });

  if (baseMatched.length === 0) return [];

  if (setUpper) {
    const setMatched = baseMatched.filter((item) =>
      item.text.toUpperCase().includes(setUpper)
    );
    if (setMatched.length > 0) {
      return setMatched;
    }
  }

  return baseMatched;
}

async function scrapeSearchPageListings(page: Page, keyword: string) {
  const searchUrl = `https://snkrdunk.com/search/result?keywords=${encodeURIComponent(keyword)}`;
  await page.goto(searchUrl, { waitUntil: 'domcontentloaded', timeout: 30000 });
  await page.waitForTimeout(2500);

  const hasInput = await page.locator('input').count();
  if (hasInput === 0) {
    await page.goto('https://snkrdunk.com/jp/brands/pokemon/categories/trading-card-single', {
      waitUntil: 'domcontentloaded',
      timeout: 30000,
    });
    await page.waitForTimeout(2000);
  }

  const input = page.locator('input[type="search"], input[type="text"]').first();
  if ((await input.count()) > 0) {
    const currentVal = await input.inputValue().catch(() => '');
    if (currentVal.trim() !== keyword) {
      await input.click().catch(() => {});
      await input.fill(keyword);
      await input.press('Enter');
      await page.waitForTimeout(3000);
    }
  }

  return page.evaluate(() => {
    const anchors = Array.from(document.querySelectorAll('a[href]'));
    const list: Array<{ id: string; href: string; text: string }> = [];
    const seen = new Set<string>();

    for (const a of anchors) {
      const href = a.getAttribute('href') || '';
      const text = (a.textContent || '').replace(/\s+/g, ' ').trim();
      if (!text.includes('¥') && !text.includes('￥')) continue;

      const idMatch = href.match(/\/(\d{4,12})(?:[/?#]|$)/);
      const id = idMatch ? idMatch[1] : href;
      if (seen.has(id)) continue;
      seen.add(id);

      list.push({ id, href, text });
    }
    return list;
  });
}

export async function findBestSnkrdunkId(
  keyword: string,
  criteria: MatchCriteria = {}
): Promise<string | null> {
  const cleanKeyword = keyword.trim();
  if (!cleanKeyword) return null;

  const browser = await chromium.launch({ headless: isHeadlessMode() });

  try {
    const context = await browser.newContext({
      userAgent:
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
      locale: 'ja-JP',
    });

    const page = await context.newPage();
    let listings = await scrapeSearchPageListings(page, cleanKeyword);
    let exact = filterExactCardItems(listings, criteria);

    if (exact.length === 0 && criteria.setCode) {
      const fallbackKw = [criteria.enName || criteria.jaName, criteria.numerator]
        .filter(Boolean)
        .join(' ')
        .trim();
      if (fallbackKw && fallbackKw !== cleanKeyword) {
        listings = await scrapeSearchPageListings(page, fallbackKw);
        exact = filterExactCardItems(listings, criteria);
      }
    }

    console.log(
      `[SNKRDUNK JP 嚴格過濾] 原始 ${listings.length} 筆 -> 精準命中 ${exact.length} 筆`
    );
    if (exact.length === 0) return null;

    const masterItem =
      exact.find((x) => /\/(?:apparels|products)\/\d+/.test(x.href)) || exact[0];
    const cleanId = masterItem.id.replace(/[^0-9]/g, '');
    console.log(`[鎖定商品主頁 ID] ${cleanId} (${masterItem.href})`);
    return cleanId || null;
  } finally {
    await browser.close();
  }
}

export async function resolveSnkrdunkIdForCard(
  cardId: string,
  keyword: string,
  criteria: MatchCriteria = {}
): Promise<string | null> {
  const directId = extractDirectSnkrdunkId(cardId);
  if (directId) {
    console.log(`[SNKRDUNK 直連商品 ID] ${cardId} -> ${directId}`);
    return directId;
  }
  return findBestSnkrdunkId(keyword, criteria);
}

/**
 * 僅抓取 PSA 10 與 PSA 9 的各區間走勢點位與對應成交明細
 */
export async function fetchRawChartPointsBySnkrdunkId(
  snkrdunkId: string
): Promise<{ points: RawChartPoint[]; trades: TradeItemObj[] }> {
  const cleanId = snkrdunkId.split('|')[0].replace(/[^0-9]/g, '');
  if (!cleanId) return { points: [], trades: [] };

  const jpyToTwd = await getJpyToTwdRate();
  const browser = await chromium.launch({ headless: isHeadlessMode() });

  try {
    const context = await browser.newContext({
      userAgent:
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
      locale: 'ja-JP',
    });

    const page = await context.newPage();
    const nowMs = Date.now();

    let capturedProductId: string | null = null;
    let capturedVariantId: string | null = null;

    const seriesMap = new Map<
      string,
      {
        rangeKey: ChartRangeKey;
        grade: CardGrade;
        optionLabel: string;
        pts: Array<{ tsMs: number; price: number }>;
      }
    >();
    const allTrades: TradeItemObj[] = [];
    const seenTradeKeys = new Set<string>();
    const pendingParses: Promise<void>[] = [];

    const collectTradesFromJson = (json: any) => {
      if (!Array.isArray(json?.trades)) return;
      for (const tr of json.trades as TradeItemObj[]) {
        if (!tr || typeof tr.price !== 'number' || tr.price <= 0 || !tr.soldAt) continue;
        const grade = classifyPsaGrade(String(tr.title || ''));
        if (!grade) continue;
        const tKey = `${tr.soldAt}|${tr.price}|${grade}|${tr.label || ''}`;
        if (!seenTradeKeys.has(tKey)) {
          seenTradeKeys.add(tKey);
          allTrades.push(tr);
        }
      }
    };

    page.on('response', (res) => {
      const url = res.url();
      if (!url.includes('trading-history') || res.status() !== 200) return;

      const task = (async () => {
        try {
          const json: any = await res.json();
          const prodMatch = url.match(/\/v3\/products\/(\d+)\/trading-history/);
          if (prodMatch?.[1]) capturedProductId = prodMatch[1];

          const varMatch = url.match(/variant_id=([^&]+)/);
          if (varMatch?.[1] && !capturedVariantId) {
            capturedVariantId = varMatch[1];
          }

          collectTradesFromJson(json);

          const condMatch = url.match(/condition_code=([^&]+)/);
          const rangeMatch = url.match(/range=([^&]+)/);
          const condCode = condMatch?.[1] ? decodeURIComponent(condMatch[1]) : '';
          const psaGrade = classifyPsaGrade(condCode);
          if (psaGrade) {
            const rangeKey = (rangeMatch?.[1] || 'all') as ChartRangeKey;
            const pts = extractPointsFromPayload(json, nowMs);
            if (pts.length > 0) {
              const mapKey = `${rangeKey}::${psaGrade}`;
              seriesMap.set(mapKey, {
                rangeKey,
                grade: psaGrade,
                optionLabel: psaGrade === 'PSA 10' ? 'PSA10' : 'PSA9',
                pts,
              });
            }
          }
        } catch {
          // 忽略單一非 JSON
        }
      })();

      pendingParses.push(task);
    });

    const candidateUrls = [
      `https://snkrdunk.com/apparels/${cleanId}`,
      `https://snkrdunk.com/products/${cleanId}`,
    ];

    for (const targetUrl of candidateUrls) {
      await page.goto(targetUrl, { waitUntil: 'domcontentloaded', timeout: 30000 });
      await page.waitForTimeout(1800);
      await scrollPageToTriggerLazySections(page);
      await Promise.allSettled(pendingParses);

      if (!capturedProductId || !capturedVariantId) {
        const pageIds = await page.evaluate(() => {
          const html = document.documentElement.innerHTML || '';
          const nextDataText = document.getElementById('__NEXT_DATA__')?.textContent || '';
          const combined = `${html}\n${nextDataText}`;

          const prodHref =
            combined.match(/\/v3\/products\/(\d{4,12})\/trading-history/)?.[1] ||
            combined.match(/"productId"\s*:\s*(\d{4,12})/)?.[1] ||
            combined.match(/"product_id"\s*:\s*(\d{4,12})/)?.[1] ||
            combined.match(/\/products\/(\d{4,12})/)?.[1] ||
            null;

          const varId =
            combined.match(/variant_id=(\d+)/)?.[1] ||
            combined.match(/"variantId"\s*:\s*(\d+)/)?.[1] ||
            combined.match(/"variant_id"\s*:\s*(\d+)/)?.[1] ||
            combined.match(/"defaultVariantId"\s*:\s*(\d+)/)?.[1] ||
            null;

          return { prodHref, varId };
        });
        if (!capturedProductId && pageIds.prodHref) capturedProductId = pageIds.prodHref;
        if (!capturedVariantId && pageIds.varId) capturedVariantId = pageIds.varId;
      }

      if (!capturedVariantId) {
        const psaBtn = page.locator('text=/PSA\\s*10/i').first();
        if ((await psaBtn.count()) > 0) {
          await psaBtn.click().catch(() => {});
          await page.waitForTimeout(1800);
          await Promise.allSettled(pendingParses);
        }
      }

      if (capturedProductId && capturedVariantId) break;
    }

    const effectiveProductId = capturedProductId || cleanId;
    console.log(
      `[trading-history PSA專用] productId=${effectiveProductId} variantId=${capturedVariantId || '無'}`
    );

    if (capturedVariantId) {
      for (const target of GRADE_TARGETS) {
        for (const rKey of RANGE_KEYS) {
          const mapKey = `${rKey}::${target.grade}`;
          if (seriesMap.has(mapKey)) continue;

          const apiUrl = `https://snkrdunk.com/v3/products/${encodeURIComponent(
            effectiveProductId
          )}/trading-history?range=${encodeURIComponent(
            rKey
          )}&condition_code=${encodeURIComponent(
            target.conditionCode
          )}&variant_id=${encodeURIComponent(capturedVariantId)}`;

          try {
            const fetchedJson = await page.evaluate(async (targetApi) => {
              const res = await fetch(targetApi, { credentials: 'include' });
              if (!res.ok) return null;
              return res.json();
            }, apiUrl);

            if (fetchedJson) {
              collectTradesFromJson(fetchedJson);
              const pts = extractPointsFromPayload(fetchedJson, nowMs);
              if (pts.length > 0) {
                seriesMap.set(mapKey, {
                  rangeKey: rKey,
                  grade: target.grade,
                  optionLabel: target.label,
                  pts,
                });
                console.log(`[PSA 走勢] ${mapKey} -> ${pts.length} 點`);
              }
            }
          } catch {
            // 單一區間略過
          }
        }
      }
    }

    await Promise.allSettled(pendingParses);

    const output: RawChartPoint[] = [];
    for (const { rangeKey, grade, optionLabel, pts } of seriesMap.values()) {
      for (const p of pts) {
        const jpy = Math.round(p.price);
        if (!Number.isFinite(jpy) || jpy <= 0) continue;
        output.push({
          rangeKey,
          grade,
          optionLabel,
          date: formatTokyoDateYmd(p.tsMs),
          timestampMs: p.tsMs,
          jpy,
          twd: Math.round(jpy * jpyToTwd),
        });
      }
    }

    console.log(
      `[trading-history 點位扣出] product=${effectiveProductId} PSA走勢點共 ${output.length} 個、PSA成交明細 ${allTrades.length} 筆`
    );
    return { points: output, trades: allTrades };
  } finally {
    await browser.close();
  }
}

export async function fetchPricesBySnkrdunkId(
  snkrdunkId: string
): Promise<ParsedConditionPrice[]> {
  const cleanId = snkrdunkId.split('|')[0].replace(/[^0-9]/g, '');
  if (!cleanId) return [];

  const { points: rawPoints, trades } = await fetchRawChartPointsBySnkrdunkId(cleanId);
  const jpyToTwd = await getJpyToTwdRate();
  const nowMs = Date.now();
  const allRecords: ParsedConditionPrice[] = [];
  const seenKeys = new Set<string>();

  for (const pt of rawPoints) {
    const dedupKey = `pt-${pt.rangeKey}-${pt.grade}-${pt.timestampMs}-${pt.jpy}`;
    if (seenKeys.has(dedupKey)) continue;
    seenKeys.add(dedupKey);

    allRecords.push({
      source: 'SNKRDUNK',
      grade: pt.grade,
      rangeKey: pt.rangeKey,
      isTradeRecord: false,
      conditionLabel: `${pt.optionLabel}（1枚）`,
      quantity: parseQuantityFromLabel(pt.optionLabel),
      soldTimeText: formatSoldTimeLabel(pt.timestampMs, nowMs),
      soldAtMs: pt.timestampMs,
      jpyPrice: pt.jpy,
      twdPrice: pt.twd,
      priceText: `¥${pt.jpy.toLocaleString()}`,
      twdText: `約 NT$${pt.twd.toLocaleString()}`,
      // 嵌入 [range:...] 與 [ts:...] 確保即使 Supabase 僅存基本欄位也能完整還原區間與時間戳
      date: `${pt.date}｜SNKRDUNK JP #${cleanId}・${pt.optionLabel} [range:${pt.rangeKey}] [ts:${pt.timestampMs}]`,
      snkrdunkId: cleanId,
    });
  }

  for (const tr of trades) {
    const grade = classifyPsaGrade(String(tr.title || ''));
    if (!grade) continue;
    const jpy = Math.round(Number(tr.price));
    if (!Number.isFinite(jpy) || jpy <= 0 || !tr.soldAt) continue;
    const tsMs = normalizeTimestampMs(tr.soldAt, nowMs);
    const qty = parseQuantityFromLabel(tr.label);
    const twd = Math.round(jpy * jpyToTwd);
    const dedupKey = `tr-${grade}-${tsMs}-${jpy}-${qty}`;
    if (seenKeys.has(dedupKey)) continue;
    seenKeys.add(dedupKey);

    allRecords.push({
      source: 'SNKRDUNK',
      grade,
      isTradeRecord: true,
      conditionLabel: `${grade}（${qty}枚）`,
      quantity: qty,
      soldTimeText: formatSoldTimeLabel(tsMs, nowMs),
      soldAtMs: tsMs,
      jpyPrice: jpy,
      twdPrice: twd,
      priceText: `¥${jpy.toLocaleString()}`,
      twdText: `約 NT$${twd.toLocaleString()}`,
      // 嵌入 [TRADE] 與 [ts:...] 確保「最近 3 筆成交」精準抓到真實成交明細
      date: `${formatTokyoDateYmd(tsMs)}｜SNKRDUNK JP #${cleanId}・${grade} [TRADE] [ts:${tsMs}]`,
      snkrdunkId: cleanId,
    });
  }

  allRecords.sort((a, b) => (b.soldAtMs || 0) - (a.soldAtMs || 0));
  return allRecords.slice(0, 3000);
}