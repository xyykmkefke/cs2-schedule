/**
 * Liquipedia MediaWiki API 客户端。
 * 遵守官方条款：自定义 User-Agent、HTTP 请求间隔 ≥ 2 秒、parse ≤ 1 次 / 30 秒。
 */

const API_BASE = 'https://liquipedia.net/counterstrike/api.php';
export const PAGE_BASE = 'https://liquipedia.net/counterstrike/';
const USER_AGENT = 'CS2ScheduleBot/1.0 (+https://github.com/xyykmkefke/cs2-schedule)';

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function decodeEntities(text) {
  return text
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#0?39;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&nbsp;/g, ' ');
}

export class LiquipediaClient {
  constructor({ minIntervalMs = 2100, retries = 5 } = {}) {
    this.minIntervalMs = minIntervalMs;
    this.retries = retries;
    this.lastRequestAt = 0;
  }

  async #throttle() {
    const wait = this.lastRequestAt + this.minIntervalMs - Date.now();
    if (wait > 0) await sleep(wait);
    this.lastRequestAt = Date.now();
  }

  async #request(params) {
    const url = new URL(API_BASE);
    for (const [key, value] of Object.entries(params)) url.searchParams.set(key, value);

    let lastError;
    for (let attempt = 0; attempt <= this.retries; attempt += 1) {
      await this.#throttle();
      try {
        const res = await fetch(url, {
          headers: { 'User-Agent': USER_AGENT, Accept: 'application/json' },
        });
        if (res.status === 429) {
          // 数据中心 IP 常被限流；优先遵守 Retry-After，否则指数退避。
          const retryAfter = Number(res.headers.get('retry-after'));
          const wait = Number.isFinite(retryAfter) && retryAfter > 0
            ? Math.min(retryAfter * 1000, 120000)
            : Math.min(90000, 10000 * 2 ** attempt);
          lastError = new Error(`HTTP 429（${Math.round(wait / 1000)} 秒后重试）`);
          await sleep(wait);
          continue;
        }
        if (res.status >= 500) {
          lastError = new Error(`HTTP ${res.status}`);
          await sleep(Math.min(30000, 3000 * 2 ** attempt));
          continue;
        }
        if (!res.ok) throw new Error(`HTTP ${res.status} ${res.statusText}`);
        return await res.json();
      } catch (error) {
        lastError = error;
        if (attempt === this.retries) break;
        await sleep(2000 * (attempt + 1));
      }
    }
    throw lastError ?? new Error('请求失败');
  }

  /**
   * 批量取页面 wikitext。返回 Map，key 同时包含请求标题与规范化标题。
   * @param {string[]} titles
   * @returns {Promise<Map<string, string>>}
   */
  async getWikitexts(titles) {
    const map = new Map();
    for (let i = 0; i < titles.length; i += 40) {
      const batch = titles.slice(i, i + 40);
      const json = await this.#request({
        action: 'query',
        prop: 'revisions',
        rvprop: 'content',
        rvslots: 'main',
        titles: batch.join('|'),
        redirects: '1',
        format: 'json',
        formatversion: '2',
      });
      if (json.error) throw new Error(`API 错误：${json.error.info ?? json.error.code}`);

      const normalized = new Map();
      for (const item of json.query?.normalized ?? []) normalized.set(item.from, item.to);
      for (const item of json.query?.redirects ?? []) normalized.set(item.from, item.to);

      for (const page of json.query?.pages ?? []) {
        const content = page.revisions?.[0]?.slots?.main?.content;
        if (page.missing || typeof content !== 'string') continue;
        map.set(page.title, content);
        map.set(page.title.replace(/ /g, '_'), content);
      }
      for (const title of batch) {
        const target = normalized.get(title) ?? title;
        const content = map.get(target.replace(/ /g, '_'));
        if (content !== undefined) map.set(title, content);
      }
    }
    return map;
  }

  /**
   * 一次 action=parse 批量把队伍代码/名称解析成显示名与队伍页 slug。
   * 同时接受短代码（fut）与完整队名（PVISION），便于把参赛队与赛程代码对齐。
   * @param {string[]} codes
   * @returns {Promise<Map<string, {name: string, page: string|null}>>}
   */
  async resolveTeamNames(codes) {
    const unique = [...new Set(codes.filter((code) => code && code !== 'tbd' && code !== 'tba'))];
    const result = new Map();
    if (unique.length === 0) return result;

    const escapeAttr = (value) => String(value)
      .replace(/&/g, '&amp;')
      .replace(/"/g, '&quot;')
      .replace(/</g, '&lt;');
    const text = unique
      .map((code) => `<span data-k="${escapeAttr(code)}">{{Team|${code}}}</span>`)
      .join('');
    const json = await this.#request({
      action: 'parse',
      text,
      contentmodel: 'wikitext',
      prop: 'text',
      format: 'json',
      formatversion: '2',
    });
    if (json.error) throw new Error(`parse 错误：${json.error.info ?? json.error.code}`);
    const html = json.parse?.text ?? '';

    for (const chunk of html.split('<span data-k="').slice(1)) {
      const codeEnd = chunk.indexOf('"');
      if (codeEnd === -1) continue;
      const code = decodeEntities(chunk.slice(0, codeEnd));
      const after = chunk.slice(chunk.indexOf('>') + 1);
      const nameMatch = after.match(/title="([^"]+)"/);
      const hrefMatch = after.match(/href="\/counterstrike\/([^"#?]+)"/);
      const name = nameMatch ? decodeEntities(nameMatch[1]).trim() : code.toUpperCase();
      const page = hrefMatch ? decodeURIComponent(hrefMatch[1]) : null;
      if (name) result.set(code, { name, page });
    }
    return result;
  }
}
