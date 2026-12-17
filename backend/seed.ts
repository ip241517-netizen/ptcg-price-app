import dotenv from 'dotenv';
import { createClient } from '@supabase/supabase-js';

dotenv.config();

const supabase = createClient(
  process.env.SUPABASE_URL!,
  process.env.SUPABASE_SECRET_KEY!
);

async function importCards() {
  console.log('正在從公開寶可夢卡庫抓取資料...');
  // 先抓取 151 系列 (sv03.5) 與熱門皮卡丘作為第一批測試資料
  const res = await fetch('https://api.tcgdex.net/v2/en/sets/sv03.5');
  const setData = await res.json();

  const rows = (setData.cards ?? []).map((c: any) => ({
    id: `en-${c.id}`,
    card_number: `${c.localId}/${setData.cardCount?.official ?? '165'}`,
    name_en: c.name,
    language: 'EN',
    image_url: c.image ? `${c.image}/high.webp` : null,
  }));

  console.log(`準備寫入 ${rows.length} 張卡片到 Supabase...`);
  const { error } = await supabase.from('cards').upsert(rows);

  if (error) {
    console.error('匯入失敗：', error.message);
  } else {
    console.log('成功！全部卡片與卡圖網址都已寫入資料庫！');
  }
}

importCards();