/**
 * Liquipedia MediaWiki API 客户端。
 * 遵守官方条款：自定义 User-Agent、HTTP 请求间隔 ≥ 2 秒、parse ≤ 1 次 / 30 秒。
 */

const API_BASE = 'https://liquipedia.net/counterstrike/api.php';
const COMMONS_API = 'https://liquipedia.net/commons/api.php';
export const PAGE_BASE = 'https://liquipedia.net/counterstrike/';
const USER_AGENT = 'CS2ScheduleBot/1.0 (+https://github.com/xyykmkefke/cs2-schedule)';
export { USER_AGENT };

/** 单次 HTTP 请求的兜底超时：上游挂起时不能让同步任务无限等待。 */
const REQUEST_TIMEOUT_MS = 60000;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function decodeEntities(text) {
  // &amp; 必须最后解码：先解会把 &amp;lt; 这类双重编码再解成 <，造成二次解码。
  return text
    .replace(/&quot;/g, '"')
    .replace(/&#0?39;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&');
}

export class LiquipediaClient {
  constructor({ minIntervalMs = 2100, retries = 5 } = {}) {
    this.minIntervalMs = minIntervalMs;
    this.retries = retries;
    this.lastRequestAt = 0;
    // 按请求「完成」时间节流：长请求期间不能让下一条插队，否则实际并发超限。
    this.lastRequestDoneAt = 0;
    this.lastParseAt = 0;
  }

  async #throttle() {
    const wait = this.lastRequestDoneAt + this.minIntervalMs - Date.now();
    if (wait > 0) await sleep(wait);
    this.lastRequestAt = Date.now();
  }

  async #request(params, base = API_BASE) {
    const encoded = new URLSearchParams(params).toString();
    // 长参数（如批量队名 parse）改用 POST，避免 GET 触发 HTTP 414。
    const usePost = encoded.length > 1500;
    const url = new URL(base);
    if (!usePost) {
      for (const [key, value] of Object.entries(params)) url.searchParams.set(key, value);
    }

    let lastError;
    for (let attempt = 0; attempt <= this.retries; attempt += 1) {
      // action=parse 限制为每分钟 1 次：发现与抓取在同一轮运行时需要主动等待。
      if (params.action === 'parse') {
        const parseWait = this.lastParseAt + 30000 - Date.now();
        if (parseWait > 0) await sleep(parseWait);
        this.lastParseAt = Date.now();
      }
      await this.#throttle();
      let res;
      try {
        res = usePost
          ? await fetch(`${url.origin}${url.pathname}`, {
            method: 'POST',
            headers: {
              'User-Agent': USER_AGENT,
              Accept: 'application/json',
              'Content-Type': 'application/x-www-form-urlencoded',
            },
            body: encoded,
            signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
          })
          : await fetch(url, {
            headers: { 'User-Agent': USER_AGENT, Accept: 'application/json' },
            signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
          });
      } finally {
        // 无论成功/失败，都从请求真正返回时开始计算下一条的最小间隔。
        this.lastRequestDoneAt = Date.now();
      }
      try {
        if (res.status === 429) {
          // 数据中心 IP 常被限流；优先遵守 Retry-After，否则指数退避。
          const retryAfter = Number(res.headers.get('retry-after'));
          const wait = Number.isFinite(retryAfter) && retryAfter > 0
            ? Math.min(retryAfter * 1000, 120000)
            : Math.min(90000, 10000 * 2 ** attempt);
          lastError = new Error(`HTTP 429（${Math.round(wait / 1000)} 秒后重试）`);
          try { await res.body?.cancel(); } catch { /* 释放连接 */ }
          if (attempt === this.retries) break;
          await sleep(wait);
          continue;
        }
        if (res.status >= 500) {
          lastError = new Error(`HTTP ${res.status}`);
          try { await res.body?.cancel(); } catch { /* 释放连接 */ }
          if (attempt === this.retries) break;
          await sleep(Math.min(30000, 3000 * 2 ** attempt));
          continue;
        }
        if (!res.ok) {
          try { await res.body?.cancel(); } catch { /* 释放连接 */ }
          const error = new Error(`HTTP ${res.status} ${res.statusText}`);
          error.status = res.status;
          throw error;
        }
        const json = await res.json();
        // 200 + {error}（maxlag/ratelimited/readonly）也要按瞬时错误退避重试。
        const code = json?.error?.code;
        if (code && ['maxlag', 'ratelimited', 'readonly'].includes(code) && attempt < this.retries) {
          lastError = new Error(`API 错误：${json.error.info ?? code}`);
          await sleep(Math.min(30000, 3000 * 2 ** attempt));
          continue;
        }
        return json;
      } catch (error) {
        lastError = error;
        // 400/401/403/404/414 等永久错误不重试，避免 parse 请求反复等 30s。
        const permanent = error.status >= 400 && error.status < 500
          && error.status !== 408 && error.status !== 429;
        if (permanent || attempt === this.retries) break;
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
    const batches = Math.ceil(titles.length / 40);
    let failedBatches = 0;
    let rateLimited = false;
    let lastBatchError = null;
    for (let i = 0; i < titles.length; i += 40) {
      const batch = titles.slice(i, i + 40);
      try {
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

        const aliases = new Map();
        for (const item of json.query?.normalized ?? []) aliases.set(item.from, item.to);
        for (const item of json.query?.redirects ?? []) aliases.set(item.from, item.to);
        // 规范化与重定向可能连成两跳：沿 alias 链一路解析到最终标题。
        const resolveTitle = (title) => {
          let current = title;
          const seen = new Set([current]);
          while (aliases.has(current)) {
            const next = aliases.get(current);
            if (seen.has(next)) break;
            seen.add(next);
            current = next;
          }
          return current;
        };

        for (const page of json.query?.pages ?? []) {
          const content = page.revisions?.[0]?.slots?.main?.content;
          if (page.missing || typeof content !== 'string') continue;
          map.set(page.title, content);
          map.set(page.title.replace(/ /g, '_'), content);
        }
        for (const title of batch) {
          const content = map.get(resolveTitle(title).replace(/ /g, '_'));
          if (content !== undefined) map.set(title, content);
        }
      } catch (error) {
        // 单批失败不丢弃此前批次已解析的页面；全部批次失败时仍然报错。
        failedBatches += 1;
        lastBatchError = error;
        // 限流是软失败，必须单独标记，让上游按退出码 2 处理而不是当成功。
        if (/HTTP 429|ratelimited|too many requests/i.test(error.message ?? '')) rateLimited = true;
        console.warn(`wikitext 批次失败（${batch.length} 个标题）：${error.message}`);
      }
    }
    if (batches > 0 && failedBatches === batches) throw lastBatchError;
    // 部分失败不能静默当成功：把失败批次数与限流标记回传给调用方，由 fetch 决定退出码。
    // 作为 Map 的附加属性，不改变既有迭代/取值语义。
    map.fetchFailures = failedBatches;
    map.rateLimited = rateLimited;
    return map;
  }

  /**
   * 渲染指定页面的 HTML（action=parse）。遵守 parse 每分钟最多 1 次的限制。
   * @param {string} page
   * @returns {Promise<string>}
   */
  async parsePage(page) {
    const json = await this.#request({
      action: 'parse',
      page,
      prop: 'text',
      redirects: '1',
      format: 'json',
      formatversion: '2',
    });
    if (json.error) throw new Error(`parse 错误：${json.error.info ?? json.error.code}`);
    return json.parse?.text ?? '';
  }

  /**
   * 列出某个前缀下的子页面（用于自动发现赛事阶段页）。
   * @param {string} prefix 例如 "PGL/2026/Singapore"
   * @returns {Promise<string[]>}
   */
  async listSubpages(prefix) {
    const pages = [];
    let cont;
    do {
      const params = {
        action: 'query',
        list: 'allpages',
        apprefix: `${prefix}/`,
        apnamespace: '0',
        aplimit: '50',
        format: 'json',
        formatversion: '2',
      };
      if (cont) params.apcontinue = cont;
      const json = await this.#request(params);
      if (json.error) throw new Error(`API 错误：${json.error.info ?? json.error.code}`);
      pages.push(...(json.query?.allpages ?? []).map((page) => page.title));
      cont = json.continue?.apcontinue;
    } while (cont && pages.length < 500);
    if (cont) console.warn(`子页超过 ${pages.length} 条，已截断：${prefix}`);
    return pages;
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
      // 两头都没解析到时不伪造“已解析”，交给 fetch 的未解析告警与 teamLabel 兜底。
      if (!nameMatch && !hrefMatch) continue;
      const name = nameMatch ? decodeEntities(nameMatch[1]).trim() : code.toUpperCase();
      const page = hrefMatch ? decodeURIComponent(hrefMatch[1]) : null;
      if (name) result.set(code, { name, page });
    }
    return result;
  }

  /**
   * 批量取图片直链（commons API，一次最多 40 个文件）。
   * 返回 Map：请求时传入的文件名 → 图片 URL。
   * @param {string[]} filenames 例如 "MOUZ full allmode.png"
   * @returns {Promise<Map<string, string>>}
   */
  async getImageUrls(filenames) {
    const unique = [...new Set(filenames.filter(Boolean))];
    const result = new Map();
    let rateLimited = false;
    if (unique.length === 0) return result;

    const fileKey = (name) => String(name).replace(/^File:/i, '').replace(/_/g, ' ').toLowerCase();
    for (let i = 0; i < unique.length; i += 40) {
      const batch = unique.slice(i, i + 40);
      try {
        const json = await this.#request({
          action: 'query',
          titles: batch.map((name) => `File:${name}`).join('|'),
          prop: 'imageinfo',
          iiprop: 'url',
          iiurlwidth: '128',
          redirects: '1',
          format: 'json',
          formatversion: '2',
        }, COMMONS_API);
        if (json.error) throw new Error(`图片 API 错误：${json.error.info ?? json.error.code}`);

        const byTitle = new Map();
        for (const page of json.query?.pages ?? []) {
          const info = page.imageinfo?.[0];
          const url = info?.thumburl ?? info?.url;
          if (url) byTitle.set(fileKey(page.title), url);
        }
        const redirects = new Map();
        for (const item of json.query?.redirects ?? []) {
          redirects.set(fileKey(item.from), fileKey(item.to));
        }
        const resolve = (name) => {
          let key = fileKey(name);
          const seen = new Set();
          while (redirects.has(key) && !seen.has(key)) {
            seen.add(key);
            key = redirects.get(key);
          }
          return byTitle.get(key) ?? null;
        };
        for (const name of batch) {
          const url = resolve(name);
          if (url) result.set(name, url);
        }
      } catch (error) {
        // 单批失败不丢弃其他批次已解析的 Logo URL。
        if (/HTTP 429|ratelimited|too many requests/i.test(error.message ?? '')) rateLimited = true;
        console.warn(`图片批次失败（${batch.length} 个文件）：${error.message}`);
      }
    }
    result.rateLimited = rateLimited;
    return result;
  }
}
