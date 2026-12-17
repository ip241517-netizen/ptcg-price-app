import express from 'express';
import cors from 'cors';
import dotenv from 'dotenv';
import { createClient } from '@supabase/supabase-js';

dotenv.config();

const app = express();
app.use(cors());
app.use(express.json());

const DISABLE_SCRAPER =
  String(process.env.DISABLE_SCRAPER ?? '').toLowerCase() === 'true' ||
  String(process.env.DISABLE_SCRAPER ?? '') === '1';

const supabaseUrl = process.env.SUPABASE_URL;
const supabaseKey =
  process.env.SUPABASE_SECRET_KEY ||
  process.env.SUPABASE_SERVICE_ROLE_KEY ||
  process.env.SUPABASE_ANON_KEY;

if (!supabaseUrl || !supabaseKey) {
  console.warn('警告：缺少 SUPABASE_URL 或 Supabase 金鑰環境變數，請檢查 .env');
}

const supabase = createClient(supabaseUrl!, supabaseKey!);

const CACHE_TTL_MS = 6 * 60 * 60 * 1000;

app.get('/api/health', (_req, res) => {
  res.json({ ok: true, scraperDisabled: DISABLE_SCRAPER });
});

// 專門處理日文片假名與英文/中文的「精準子字串」判斷，避免 ミュウ 誤中 ミュウツー
function isExactAliasMatch(text: string, term: string): boolean {
  const t = text.toLowerCase();
  const k = term.toLowerCase();
  if (!t || !k) return false;

  // 若搜尋的是 ミュウ，排除緊接著「ツー」的超夢
  if (k === 'ミュウ') {
    const idx = t.indexOf('ミュウ');
    if (idx === -1) return false;
    return !t.includes('ミュウツー') || t.replaceAll('ミュウツー', '').includes('ミュウ');
  }

  // 若搜尋的是 mew，排除 mewtwo
  if (k === 'mew') {
    return /\bmew\b/i.test(text);
  }

  return t.includes(k);
}

app.get('/api/cards', async (req, res) => {
  const q = String(req.query.q ?? '').trim();

  try {
    let query = supabase
      .from('cards')
      .select('id, card_number, name_en, name_ja, name_zh, language, image_url, updated_at')
      .in('language', ['JA', 'ja', 'JP', 'jp', 'Japanese', 'JAPANESE']);

    // 這次搜尋實際對應到的「精準別名群組」
    const exactTerms = new Set<string>();
    let matchedAliasRows: any[] = [];

    if (q) {
      const qLower = q.toLowerCase();
      exactTerms.add(q);

      const { data: aliasRows } = await supabase
        .from('pokemon_aliases')
        .select('canonical_en, canonical_ja, canonical_zh, aliases');

      if (aliasRows && aliasRows.length > 0) {
        // 先找「完全等於」的寶可夢（例如搜 "月亮伊布" 只命中 Umbreon，不會誤命中 "伊布" Eevee）
        const strictMatches = aliasRows.filter((row: any) => {
          const allNames = [
            row.canonical_en,
            row.canonical_ja,
            row.canonical_zh,
            ...(Array.isArray(row.aliases) ? row.aliases : []),
          ]
            .filter(Boolean)
            .map((s: string) => s.trim().toLowerCase());

          return allNames.includes(qLower);
        });

        // 如果有完全命中，只用完全命中的別名組；否則才退回「包含搜尋詞」且不讓短詞反吞長詞
        matchedAliasRows =
          strictMatches.length > 0
            ? strictMatches
            : aliasRows.filter((row: any) => {
                const allNames = [
                  row.canonical_en,
                  row.canonical_ja,
                  row.canonical_zh,
                  ...(Array.isArray(row.aliases) ? row.aliases : []),
                ]
                  .filter(Boolean)
                  .map((s: string) => s.trim().toLowerCase());

                // 只允許別名包含 qLower（例如搜 "皮卡" 可以找到 "皮卡丘"），不允許 qLower 包含短別名
                return allNames.some((name: string) => name.includes(qLower));
              });

        for (const row of matchedAliasRows) {
          if (row.canonical_en) exactTerms.add(row.canonical_en);
          if (row.canonical_ja) exactTerms.add(row.canonical_ja);
          if (row.canonical_zh) exactTerms.add(row.canonical_zh);
          if (Array.isArray(row.aliases)) {
            for (const a of row.aliases) {
              if (a) exactTerms.add(String(a).trim());
            }
          }
        }
      }

      const orConditions: string[] = [];
      for (const term of exactTerms) {
        const clean = term.replace(/[%_,]/g, '').trim();
        if (!clean) continue;
        orConditions.push(`name_en.ilike.%${clean}%`);
        orConditions.push(`name_ja.ilike.%${clean}%`);
        orConditions.push(`name_zh.ilike.%${clean}%`);
        orConditions.push(`card_number.ilike.%${clean}%`);
      }

      if (orConditions.length > 0) {
        query = query.or(orConditions.join(','));
      }
    }

    // 稍微放寬 SQL 撈取筆數給後端做精準過濾，避免目標卡被 limit(100) 截掉
    const { data, error } = await query.limit(q ? 400 : 100);
    if (error) {
      return res.status(500).json({ error: error.message });
    }

    let results = data ?? [];

    // 後端精準過濾：去掉「夢幻誤中超夢」、「月亮伊布誤中其他伊布」
    if (q && results.length > 0) {
      const qLower = q.toLowerCase();
      const targetTerms = Array.from(exactTerms);

      results = results.filter((card: any) => {
        const zh = String(card.name_zh || '');
        const ja = String(card.name_ja || '');
        const en = String(card.name_en || '');
        const num = String(card.card_number || '');

        // 卡號直接命中
        if (num.toLowerCase().includes(qLower)) return true;

        // 只要符合任何一個精準目標詞（含 ミュウ / mew 保護機制）
        return targetTerms.some(
          (term) =>
            isExactAliasMatch(zh, term) ||
            isExactAliasMatch(ja, term) ||
            isExactAliasMatch(en, term)
        );
      });
    }

    // 只針對這次撈出來的卡片 ID 去查有沒有報價紀錄，速度比撈 5000 筆快非常多
    const cardIds = results.map((r: any) => r.id);
    const pricedCardIds = new Set<string>();
    if (cardIds.length > 0) {
      const { data: pricedRows } = await supabase
        .from('price_records')
        .select('card_id')
        .in('card_id', cardIds);
      for (const r of pricedRows ?? []) {
        pricedCardIds.add(r.card_id);
      }
    }

    // 精準度 + 有報價 + 卡號排序
    const sorted = results
      .sort((a: any, b: any) => {
        if (q) {
          const scoreCard = (card: any) => {
            const ql = q.toLowerCase();
            const zh = String(card.name_zh || '').toLowerCase();
            const ja = String(card.name_ja || '').toLowerCase();
            const en = String(card.name_en || '').toLowerCase();
            if (zh === ql || ja === ql || en === ql) return 100;
            if (zh.startsWith(ql) || ja.startsWith(ql) || en.startsWith(ql)) return 80;
            if (zh.includes(ql) || ja.includes(ql) || en.includes(ql)) return 60;
            return 40;
          };
          const sDiff = scoreCard(b) - scoreCard(a);
          if (sDiff !== 0) return sDiff;
        }

        const aHasPrice = pricedCardIds.has(a.id) ? 1 : 0;
        const bHasPrice = pricedCardIds.has(b.id) ? 1 : 0;
        if (aHasPrice !== bHasPrice) return bHasPrice - aHasPrice;

        const aNum = Number(String(a.card_number || '0').split('/')[0]) || 0;
        const bNum = Number(String(b.card_number || '0').split('/')[0]) || 0;
        return bNum - aNum;
      })
      .slice(0, 100);

    return res.json({ data: sorted });
  } catch (err: any) {
    return res.status(500).json({ error: err?.message ?? '搜尋卡片失敗' });
  }
});

async function resolveNamePair(rawName: string): Promise<{ en: string; ja: string }> {
  const trimmed = rawName.trim();
  if (!trimmed) return { en: '', ja: '' };

  const isAscii = /^[a-zA-Z0-9\s\-'.]+$/.test(trimmed);
  const { data: aliasRows } = await supabase
    .from('pokemon_aliases')
    .select('canonical_en, canonical_ja, canonical_zh, aliases');

  if (aliasRows && aliasRows.length > 0) {
    const lower = trimmed.toLowerCase();
    for (const row of aliasRows) {
      const matchEn = row.canonical_en && lower.includes(row.canonical_en.toLowerCase());
      const matchJa =
        row.canonical_ja &&
        (lower.includes(row.canonical_ja.toLowerCase()) ||
          row.canonical_ja.toLowerCase().includes(lower));
      const matchZh =
        row.canonical_zh &&
        (lower.includes(row.canonical_zh.toLowerCase()) ||
          row.canonical_zh.toLowerCase().includes(lower));
      const matchAlias = Array.isArray(row.aliases)
        ? row.aliases.some(
            (a: string) => lower.includes(a.toLowerCase()) || a.toLowerCase().includes(lower)
          )
        : false;

      if (matchEn || matchJa || matchZh || matchAlias) {
        return {
          en: row.canonical_en || (isAscii ? trimmed : ''),
          ja: row.canonical_ja || (!isAscii ? trimmed : ''),
        };
      }
    }
  }

  return {
    en: isAscii ? trimmed : '',
    ja: !isAscii ? trimmed : '',
  };
}

function extractSetCode(cardId: string): string {
  if (/^snkr-\d+/i.test(cardId.trim())) return '';
  const parts = cardId.split('-');
  if (parts.length >= 3) {
    return parts[1].trim().toUpperCase();
  }
  return '';
}

function extractDirectSnkrdunkId(cardId: string): string | null {
  const match = cardId.trim().match(/^snkr-(\d+)(?:\|.*)?$/i);
  return match?.[1] || null;
}

async function fetchAllCachedPriceRows(cardId: string, cutoffIso: string) {
  const allRows: any[] = [];
  const pageSize = 1000;
  let from = 0;

  while (true) {
    const { data, error } = await supabase
      .from('price_records')
      .select('*')
      .eq('card_id', cardId)
      .gte('fetched_at', cutoffIso)
      .order('id', { ascending: true })
      .range(from, from + pageSize - 1);

    if (error) {
      return { rows: [], error };
    }
    if (!data || data.length === 0) break;

    allRows.push(...data);
    if (data.length < pageSize) break;
    from += pageSize;
  }

  return { rows: allRows, error: null };
}

async function insertPriceRecordsSafe(rowsToInsert: Array<Record<string, any>>) {
  const fullResult = await supabase.from('price_records').insert(rowsToInsert);
  if (!fullResult.error) return null;

  const fallbackRows = rowsToInsert.map((r) => {
    const {
      date,
      quantity,
      sold_time_text,
      range_key,
      is_trade_record,
      sold_at_ms,
      ...rest
    } = r;
    return rest;
  });

  const fallbackResult = await supabase.from('price_records').insert(fallbackRows);
  return fallbackResult.error ? fallbackResult.error.message : null;
}

app.get('/api/cards/:cardId/prices', async (req, res) => {
  const { cardId } = req.params;
  const grade = String(req.query.grade ?? 'ALL');
  const forceRefresh = String(req.query.refresh ?? '') === '1' && !DISABLE_SCRAPER;

  try {
    if (forceRefresh) {
      await supabase.from('price_records').delete().eq('card_id', cardId);
      console.log(`[強制清除快取] cardId=${cardId}`);
    }

    const cutoffIso = new Date(Date.now() - CACHE_TTL_MS).toISOString();
    let rows: any[] = [];
    let cacheError: any = null;

    if (!forceRefresh) {
      const cachedResult = await fetchAllCachedPriceRows(cardId, cutoffIso);
      cacheError = cachedResult.error;
      rows = cachedResult.rows.filter((r: any) => r.price_text && r.twd_text);
    }

    if (forceRefresh || cacheError || rows.length === 0) {
      if (DISABLE_SCRAPER) {
        console.log(`[爬蟲已停用/僅讀快取] cardId=${cardId} 無有效快取`);
        return res.json({ cardId, records: [] });
      }

      const snkrdunkMod: any = await import('./snkrdunk');
      let foundId = extractDirectSnkrdunkId(cardId);

      if (foundId) {
        console.log(`[SNKRDUNK 直連商品 ID] cardId=${cardId} -> productId=${foundId}`);
      } else {
        console.log(`[快取未命中] cardId=${cardId}，開始精準搜尋 SNKRDUNK JP...`);

        const { data: cardInfo } = await supabase
          .from('cards')
          .select('name_en, name_ja, card_number')
          .eq('id', cardId)
          .maybeSingle();

        const candidateName = cardInfo?.name_ja || cardInfo?.name_en || '';
        const namePair = await resolveNamePair(candidateName);
        const englishName = namePair.en || (cardInfo?.name_en ?? '').trim();
        const japaneseName = namePair.ja || (cardInfo?.name_ja ?? '').trim();
        const numerator = (cardInfo?.card_number || '').split('/')[0]?.trim();
        const setCode = extractSetCode(cardId);

        const searchKeyword = [englishName || japaneseName, numerator, setCode]
          .filter(Boolean)
          .join(' ')
          .trim();

        console.log(
          `[SNKRDUNK JP 精準條件] keyword="${searchKeyword}" | en="${englishName}" | ja="${japaneseName}" | num="${numerator}" | set="${setCode}"`
        );

        foundId = await snkrdunkMod.findBestSnkrdunkId(searchKeyword, {
          enName: englishName,
          jaName: japaneseName,
          numerator,
          setCode,
        });
      }

      if (!foundId) {
        console.log(`[查無精準符合商品] cardId=${cardId}`);
        return res.json({ cardId, records: [] });
      }

      const fetchPricesFn =
        snkrdunkMod.fetchPricesBySnkrdunkId ||
        snkrdunkMod.scrapePricesBySnkrdunkId ||
        snkrdunkMod.getPricesBySnkrdunkId;

      const freshPrices =
        typeof fetchPricesFn === 'function' ? await fetchPricesFn(foundId) : [];

      if (freshPrices.length > 0) {
        const nowIso = new Date().toISOString();
        const rowsToInsert = freshPrices.map((p: any) => {
          const metaTag = ` [range:${p.rangeKey || 'all'}] [ts:${p.soldAtMs ?? ''}]${
            p.isTradeRecord ? ' [TRADE]' : ''
          }`;
          return {
            card_id: cardId,
            source: p.source,
            condition_grade: p.conditionLabel || p.grade,
            grade: p.grade,
            range_key: p.rangeKey || 'all',
            is_trade_record: Boolean(p.isTradeRecord),
            sold_at_ms: p.soldAtMs ?? null,
            condition_label: p.conditionLabel,
            quantity: p.quantity ?? 1,
            sold_time_text: `${p.soldTimeText || ''}${metaTag}`.trim(),
            price_amount: p.jpyPrice ?? null,
            currency: 'JPY',
            price_twd: p.twdPrice ?? null,
            price_text: p.priceText,
            twd_text: p.twdText,
            twd_price: p.twdPrice ?? null,
            snkrdunk_id: p.snkrdunkId,
            date: p.date,
            fetched_at: nowIso,
          };
        });

        const insertErrMsg = await insertPriceRecordsSafe(rowsToInsert);
        if (insertErrMsg) {
          console.error('[快取寫入失敗]', insertErrMsg);
        } else {
          console.log(`[快取已寫入] 共 ${rowsToInsert.length} 筆 (SNKRDUNK JP #${foundId})`);
        }
        rows = rowsToInsert;
      }
    } else {
      console.log(`[快取命中] cardId=${cardId}，完整讀取 ${rows.length} 筆快取`);
    }

    const formatted = rows
      .filter((item: any) => {
        if (grade === 'ALL') return true;
        return item.grade === grade;
      })
      .map((item: any) => {
        const rawDate = String(item.date || '');
        const rawSoldTime = String(item.sold_time_text || item.soldTimeText || '');
        const combinedMeta = `${rawDate} ${rawSoldTime}`;

        const rangeTag = combinedMeta.match(/\[range:(all|oneWeek|oneMonth|threeMonths)\]/)?.[1];
        const tsTag = combinedMeta.match(/\[ts:(\d+)\]/)?.[1];
        const isTradeTag =
          combinedMeta.includes('[TRADE]') ||
          /^PSA\s+(?:10|9)（\d+枚）$/.test(
            String(item.condition_grade || item.condition_label || '')
          );

        const cleanDate = rawDate
          .replace(/\s*\[range:[^\]]+\]/g, '')
          .replace(/\s*\[TRADE\]/g, '')
          .replace(/\s*\[ts:\d*\]/g, '')
          .trim();

        const cleanSoldTime = rawSoldTime
          .replace(/\s*\[range:[^\]]+\]/g, '')
          .replace(/\s*\[TRADE\]/g, '')
          .replace(/\s*\[ts:\d*\]/g, '')
          .trim();

        const inferredRangeKey =
          item.range_key || item.rangeKey || rangeTag || 'all';

        const inferredIsTrade = Boolean(
          item.is_trade_record ?? item.isTradeRecord ?? isTradeTag
        );

        const inferredSoldAtMs =
          item.sold_at_ms ?? item.soldAtMs ?? (tsTag ? Number(tsTag) : null);

        return {
          source: item.source || 'SNKRDUNK',
          grade: item.grade,
          rangeKey: inferredRangeKey,
          isTradeRecord: inferredIsTrade,
          soldAtMs: inferredSoldAtMs,
          priceText: item.price_text || '報價整理中',
          twdText: item.twd_text || '台幣換算中',
          date:
            cleanDate ||
            `SNKRDUNK JP #${item.snkrdunk_id || '-'}｜品項 ${item.condition_label || '-'}`,
          quantity: item.quantity ?? 1,
          soldTimeText: cleanSoldTime,
          jpyPrice: item.price_amount ?? null,
          twdPrice: item.twd_price ?? item.price_twd ?? null,
        };
      });

    return res.json({ cardId, records: formatted });
  } catch (err: any) {
    console.error('抓價流程失敗：', err?.message ?? err);
    return res.status(500).json({ error: '無法取得 SNKRDUNK JP 報價', records: [] });
  }
});

const port = Number(process.env.PORT) || 3001;
app.listen(port, () => {
  console.log(
    `PokéSlab 後端伺服器已啟動：http://localhost:${port} (DISABLE_SCRAPER=${DISABLE_SCRAPER})`
  );
});