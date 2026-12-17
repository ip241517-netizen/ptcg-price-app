import { chromium } from 'playwright';

async function searchSnkrdunkIdsWithBrowser(keyword: string) {
  const searchUrl = `https://snkrdunk.com/en/search/result?slide=right&keyword=${encodeURIComponent(keyword)}`;
  console.log(`正在開啟瀏覽器搜尋：「${keyword}」...`);
  console.log(`網址：${searchUrl}`);

  const browser = await chromium.launch({ headless: true });

  try {
    const context = await browser.newContext({
      userAgent:
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
      locale: 'en-US',
    });

    const page = await context.newPage();
    await page.goto(searchUrl, { waitUntil: 'networkidle', timeout: 30000 });

    // 等一下讓前端渲染的卡片連結出現
    await page.waitForTimeout(3000);

    // 抓出頁面上所有包含 /trading-cards/ 的連結與文字
    const results = await page.evaluate(() => {
      const anchors = Array.from(document.querySelectorAll('a[href*="/trading-cards/"]'));
      const seen = new Set<string>();
      const list: Array<{ id: string; href: string; text: string }> = [];

      for (const a of anchors) {
        const href = a.getAttribute('href') || '';
        const match = href.match(/\/trading-cards\/(\d+)/);
        if (!match) continue;

        const id = match[1];
        if (seen.has(id)) continue;
        seen.add(id);

        const text = (a.textContent || '').replace(/\s+/g, ' ').trim();
        list.push({ id, href, text });
      }

      return list;
    });

    console.log(`\n共抓到 ${results.length} 個不重複的商品 ID：`);
    for (const item of results.slice(0, 15)) {
      console.log(`- ID: ${item.id} | 文字摘要: ${item.text.slice(0, 80)}`);
    }
  } finally {
    await browser.close();
  }
}

searchSnkrdunkIdsWithBrowser('Lugia');