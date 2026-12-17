import dotenv from 'dotenv';
import { createClient } from '@supabase/supabase-js';

dotenv.config();

const supabaseUrl = process.env.SUPABASE_URL;
const supabaseKey =
  process.env.SUPABASE_SECRET_KEY ||
  process.env.SUPABASE_SERVICE_ROLE_KEY ||
  process.env.SUPABASE_ANON_KEY;

if (!supabaseUrl || !supabaseKey) {
  console.error('缺少 SUPABASE_URL 或 Supabase 金鑰環境變數，請檢查 .env');
  process.exit(1);
}

const supabase = createClient(supabaseUrl, supabaseKey);

// 想要匯入的設定：可改語言 ('en' | 'ja') 與系列代碼清單
const TARGET_LANG: 'en' | 'ja' = (process.env.IMPORT_LANG as 'en' | 'ja') || 'en';
const TARGET_SETS: string[] = (process.env.IMPORT_SETS || 'sv03.5,sv04,sv05,sv06,sv07')
  .split(',')
  .map((s) => s.trim())
  .filter(Boolean);

type AliasRow = {
  canonical_en: string | null;
  canonical_ja: string | null;
  canonical_zh: string | null;
};

async function loadAliases(): Promise<AliasRow[]> {
  const { data, error } = await supabase
    .from('pokemon_aliases')
    .select('canonical_en, canonical_ja, canonical_zh');

  if (error) {
    console.warn('讀取 pokemon_aliases 失敗，將僅使用英文卡名：', error.message);
    return [];
  }
  return data ?? [];
}

function matchAlias(enName: string, aliases: AliasRow[]) {
  const lower = enName.toLowerCase();
  for (const row of aliases) {
    if (row.canonical_en && lower.includes(row.canonical_en.toLowerCase())) {
      return {
        name_zh: row.canonical_zh ?? null,
        name_ja: row.canonical_ja ?? null,
      };
    }
  }
  return { name_zh: null, name_ja: null };
}

async function fetchSetCards(lang: 'en' | 'ja', setId: string) {
  const url = `https://api.tcgdex.net/v2/${lang}/sets/${encodeURIComponent(setId)}`;
  const res = await fetch(url);
  if (!res.ok) {
    throw new Error(`抓取系列 ${setId} (${lang}) 失敗：HTTP ${res.status}`);
  }
  const json: any = await res.json();
  const cardCountTotal = json?.cardCount?.total ?? '';
  const rawCards: any[] = Array.isArray(json?.cards) ? json.cards : [];

  return rawCards.map((c: any) => {
    const num = String(c.localId ?? '').trim();
    const cardNumber = cardCountTotal ? `${num}/${cardCountTotal}` : num;
    const imgBase = c.image ? `${c.image}/high.webp` : null;
    return {
      id: `${lang}-${c.id}`,
      card_number: cardNumber,
      name: String(c.name ?? '').trim(),
      image_url: imgBase,
    };
  });
}

async function main() {
  console.log(`開始匯入系列 [${TARGET_SETS.join(', ')}]（語言：${TARGET_LANG.toUpperCase()}）...`);
  const aliases = await loadAliases();
  const langCode = TARGET_LANG === 'ja' ? 'JA' : 'EN';

  let totalUpserted = 0;

  for (const setId of TARGET_SETS) {
    try {
      const cards = await fetchSetCards(TARGET_LANG, setId);
      if (cards.length === 0) {
        console.log(`系列 ${setId} 查無卡片，跳過`);
        continue;
      }

      const nowIso = new Date().toISOString();
      const rows = cards.map((card) => {
        const matched = TARGET_LANG === 'en' ? matchAlias(card.name, aliases) : { name_zh: null, name_ja: card.name };
        return {
          id: card.id,
          card_number: card.card_number,
          name_en: TARGET_LANG === 'en' ? card.name : card.name,
          name_ja: TARGET_LANG === 'ja' ? card.name : matched.name_ja,
          name_zh: matched.name_zh,
          language: langCode,
          image_url: card.image_url,
          updated_at: nowIso,
        };
      });

      // 每 100 筆分批 upsert
      const chunkSize = 100;
      for (let i = 0; i < rows.length; i += chunkSize) {
        const chunk = rows.slice(i, i + chunkSize);
        const { error } = await supabase.from('cards').upsert(chunk, { onConflict: 'id' });
        if (error) {
          console.error(`寫入系列 ${setId} 第 ${i + 1} 批失敗：`, error.message);
        } else {
          totalUpserted += chunk.length;
        }
      }

      console.log(`完成系列 ${setId}：處理 ${rows.length} 張`);
    } catch (err: any) {
      console.error(err?.message ?? err);
    }
  }

  console.log(`匯入結束，共寫入/更新 ${totalUpserted} 筆卡片`);
}

main();