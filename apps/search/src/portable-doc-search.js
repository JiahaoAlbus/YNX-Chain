// Search Local 0.6.0-r2, read-only Browser projection. The host supplies parsed
// JSON values and a clock. Only a first launch with no profile may pass null.
function YNXSearchDocs(query, catalog, localSnapshot, nowMs) {
  "use strict";
  const empty = state => ({ state, count: 0, updatedAt: null, results: [] });
  const record = value => value !== null && typeof value === "object" && !Array.isArray(value);
  const only = (list, value) => Array.isArray(list) && list.length === 1 && list[0] === value;
  const day = 86400000;
  const origin = "https://docs.python.org";
  const license = origin + "/3/license.html";
  const grant = "PSF License Version 2. Public documentation title and link only. " + license;
  const holder = "Python Software Foundation";
  const isoTime = value => {
    if (typeof value !== "string" || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(value)) return NaN;
    const ms = Date.parse(value);
    return Number.isFinite(ms) && new Date(ms).toISOString() === value ? ms : NaN;
  };

  // JavaScriptCore's bare context has no crypto service. These short, bounded
  // inputs reproduce SearchStore's UTF-8 identifiers and flat receipt digests.
  // A digest checks correspondence with the record, not operator identity.
  function sha256(value) {
    const k = [
      0x428a2f98,0x71374491,0xb5c0fbcf,0xe9b5dba5,0x3956c25b,0x59f111f1,0x923f82a4,0xab1c5ed5,
      0xd807aa98,0x12835b01,0x243185be,0x550c7dc3,0x72be5d74,0x80deb1fe,0x9bdc06a7,0xc19bf174,
      0xe49b69c1,0xefbe4786,0x0fc19dc6,0x240ca1cc,0x2de92c6f,0x4a7484aa,0x5cb0a9dc,0x76f988da,
      0x983e5152,0xa831c66d,0xb00327c8,0xbf597fc7,0xc6e00bf3,0xd5a79147,0x06ca6351,0x14292967,
      0x27b70a85,0x2e1b2138,0x4d2c6dfc,0x53380d13,0x650a7354,0x766a0abb,0x81c2c92e,0x92722c85,
      0xa2bfe8a1,0xa81a664b,0xc24b8b70,0xc76c51a3,0xd192e819,0xd6990624,0xf40e3585,0x106aa070,
      0x19a4c116,0x1e376c08,0x2748774c,0x34b0bcb5,0x391c0cb3,0x4ed8aa4a,0x5b9cca4f,0x682e6ff3,
      0x748f82ee,0x78a5636f,0x84c87814,0x8cc70208,0x90befffa,0xa4506ceb,0xbef9a3f7,0xc67178f2,
    ];
    const hash = [0x6a09e667,0xbb67ae85,0x3c6ef372,0xa54ff53a,0x510e527f,0x9b05688c,0x1f83d9ab,0x5be0cd19];
    const bytes = encodeURIComponent(value).replace(/%[0-9a-f]{2}/gi, v => String.fromCharCode(parseInt(v.slice(1), 16)));
    const padded = new Uint8Array(Math.ceil((bytes.length + 9) / 64) * 64);
    for (let i = 0; i < bytes.length; i++) padded[i] = bytes.charCodeAt(i);
    padded[bytes.length] = 0x80;
    const view = new DataView(padded.buffer);
    view.setUint32(padded.length - 4, bytes.length * 8);
    const w = new Uint32Array(64);
    const rotate = (x, n) => (x >>> n) | (x << (32 - n));
    for (let offset = 0; offset < padded.length; offset += 64) {
      for (let i = 0; i < 16; i++) w[i] = view.getUint32(offset + i * 4);
      for (let i = 16; i < 64; i++) {
        const x = w[i - 15], y = w[i - 2];
        w[i] = (rotate(x, 7) ^ rotate(x, 18) ^ (x >>> 3)) + w[i - 16]
          + (rotate(y, 17) ^ rotate(y, 19) ^ (y >>> 10)) + w[i - 7];
      }
      let [a, b, c, d, e, f, g, h] = hash;
      for (let i = 0; i < 64; i++) {
        const t = h + (rotate(e, 6) ^ rotate(e, 11) ^ rotate(e, 25)) + ((e & f) ^ (~e & g)) + k[i] + w[i];
        const u = (rotate(a, 2) ^ rotate(a, 13) ^ rotate(a, 22)) + ((a & b) ^ (a & c) ^ (b & c));
        h = g; g = f; f = e; e = (d + t) | 0; d = c; c = b; b = a; a = (t + u) | 0;
      }
      const block = [a, b, c, d, e, f, g, h];
      for (let i = 0; i < 8; i++) hash[i] = (hash[i] + block[i]) >>> 0;
    }
    return hash.map(n => ("00000000" + n.toString(16)).slice(-8)).join("");
  }

  // Only compare withdrawal records to the fixed catalog origin. Preserve
  // distinct query strings, path case, trailing slashes and reserved escapes.
  // Ambiguous or malformed registry data blocks the projection.
  function removalKey(value) {
    if (typeof value !== "string" || value.length > 8192 || /[\x00-\x20\\\x7f]/.test(value)) return null;
    const parts = /^(https?):\/\/([a-z0-9.-]+|\[[0-9a-f:]+\])(?::(\d+))?(\/[^?#]*)?(\?[^#]*)?(?:#.*)?$/i.exec(value);
    if (!parts || Number(parts[3]) > 65535) return null;
    if (parts[1].toLowerCase() !== "https" || parts[2].toLowerCase().replace(/\.$/, "") !== "docs.python.org"
        || (parts[3] && Number(parts[3]) !== 443) || parts[5]) return "";
    const path = (parts[4] || "/").replace(/%[\da-f]{2}/gi, escape => {
      const ch = String.fromCharCode(parseInt(escape.slice(1), 16));
      return /[a-z0-9._~-]/i.test(ch) ? ch : escape;
    });
    const segments = [];
    for (const part of path.slice(1).split("/")) {
      if (part === "..") segments.pop();
      else if (part !== ".") segments.push(part);
    }
    return origin + "/" + segments.join("/") + (/\/\.{1,2}$/.test(path) ? "/" : "");
  }

  function restrictions(db) {
    const denied = new Set(), blockedSources = new Set();
    if (db === null) return { denied, blockedSources };
    if (!record(db) || db.version !== 4 || !Number.isSafeInteger(db.revision) || db.revision < 0
        || !record(db.sources) || !record(db.documents) || !record(db.cases)
        || (db.removedUrls !== undefined && !Array.isArray(db.removedUrls))) return null;
    for (const url of db.removedUrls || []) denied.add(removalKey(url));
    // Older v4 indexes can lack removedUrls. A later case-status change does
    // not undo an earlier removal in the audit trail.
    const statuses = new Set(["submitted", "under-review", "accepted", "rejected", "corrected", "removed"]);
    for (const item of Object.values(db.cases)) {
      if (!record(item) || !statuses.has(item.status) || !Array.isArray(item.audit) || !item.audit.length
          || item.audit.some(entry => !record(entry) || !statuses.has(entry.event))) return null;
      if (item.status === "removed" || item.audit.some(entry => entry.event === "removed")) {
        denied.add(removalKey(item.sourceUrl));
      }
    }
    if (denied.has(null)) return null;
    // Match SearchStore's migrateDatabase: after removals, any remaining
    // stored body invalidates a metadata-only source, even on a sibling row.
    for (const doc of Object.values(db.documents)) {
      if (!record(doc) || typeof doc.sourceId !== "string" || !doc.sourceId.startsWith("python-stdlib-")
          || doc.text == null || doc.text === "") continue;
      const url = removalKey(doc.url);
      if (!url || !denied.has(url)) blockedSources.add(doc.sourceId);
    }
    return { denied, blockedSources };
  }

  const unavailable = item => !record(item) || item.removed === true || item.deleted === true
    || item.disabled === true || item.enabled === false || item.status === "removed" || item.status === "disabled"
    || item.indexingStatus === "disabled" || item.indexingStatus === "removed";

  // The bundled grant is the maximum scope. A saved profile can narrow that
  // scope, never add web results, change a title or extend the retention period.
  function allowedDays(db, module, metadata, grantDigest, emptyDigest) {
    const { url, title, fetchedAt } = metadata;
    const sourceId = "python-stdlib-" + module, source = db.sources[sourceId];
    if (unavailable(source) || source.enabled !== true || source.id !== sourceId || source.migrationRequired
        || !["ready", "registered"].includes(source.indexingStatus)
        || source.sourceType !== "authorized-public" || source.owner !== holder || source.origin !== origin
        || source.url !== url || !only(source.permittedScope, url) || !Array.isArray(source.languages)
        || !source.languages.includes("en") || source.robots?.policy !== "respect"
        || source.authorization?.reference !== grant || source.authorization.referenceDigest !== grantDigest
        || !Number.isFinite(isoTime(source.authorization.reviewedAt))
        || source.terms?.url !== license || source.terms.permittedUse !== "metadata-only"
        || source.dataRights?.storage !== true || source.dataRights.snippets !== false || source.dataRights.aiRetrieval !== false
        || source.dataPolicy?.version !== "1.0.0" || source.dataPolicy.defaultClass !== "public-docs"
        || !only(source.dataPolicy.allowedClasses, "public-docs")
        || !Number.isInteger(source.retentionDays) || source.retentionDays < 1 || source.retentionDays > 3650) return 0;
    const id = sha256(url), doc = db.documents[id];
    if (unavailable(doc) || doc.id !== id || doc.sourceId !== sourceId || doc.url !== url
        || doc.title !== title || doc.text !== "" || doc.contentDigest !== emptyDigest || doc.fetchedAt !== fetchedAt
        || doc.language !== "en" || doc.dataClass !== "public-docs" || doc.contentType !== "text/html"
        || !(isoTime(doc.indexedAt) >= isoTime(fetchedAt))) return 0;
    const receipt = doc.indexReceipt;
    if (!record(receipt) || !Number.isSafeInteger(receipt.revision) || receipt.revision < 1 || receipt.revision > db.revision) return 0;
    // Flat keys in canonicalJson order, as in web4-permissions. A later grant
    // with the same scope can retain rows, but a different one cannot adopt them.
    const expected = {
      authorizationRef: grantDigest, contentDigest: emptyDigest, fetchedAt, indexedAt: doc.indexedAt,
      revision: receipt.revision, robotsDecision: "allowed", sourceId, sourceUrl: url, status: "ready", version: "1",
    };
    if (Object.keys(receipt).length !== 11 || !Object.keys(expected).every(key => receipt[key] === expected[key])
        || receipt.digest !== sha256("YNX_INDEX_RECEIPT_V1\n" + JSON.stringify(expected))) return 0;
    return Math.min(365, source.retentionDays);
  }

  // Synonyms affect ranking only. Result fields always come from the reviewed
  // public title/link catalog, never the query, derived terms or user history.
  const topics = {
    zoneinfo: ["timezone timezones zones tz", "时区 時區 时差 時差"],
    asyncio: ["async await coroutine coroutines concurrency loop", "异步 異步 非同步 协程 協程 事件循环 事件迴圈"],
    csv: ["comma separated read write reader writer", "逗号分隔 逗號分隔 表格读写 表格讀寫 写入表格 寫入表格 读取表格 讀取表格"],
    decimal: ["precision decimals float fixedpoint", "十进制 十進制 定点数 定點數 浮点 浮點 小数 小數 精度"],
    graphlib: ["graphs topological dependencies", "图结构 圖結構 图论 圖論 图算法 圖算法 拓扑 拓撲"],
    logging: ["log logs logger", "日志 日誌 记录器 記錄器"],
    pathlib: ["path directory directories folder folders filename", "路径 路徑 目录 目錄 文件系统 檔案系統 文件夹 資料夾"],
    sqlite3: ["sql sqlite database db", "数据库 資料庫 数据表 資料表"],
    statistics: ["stats average mean median variance stdev", "统计 統計 均值 平均数 平均數 平均值 中位数 中位數 标准差 標準差 方差"],
    tomllib: ["parser config configuration", "配置文件 設定檔 配置解析 設定文件"],
    zipfile: ["archive unzip zipped compression compress decompress", "压缩 壓縮 解压 解壓 归档 封存"],
  };
  const words = value => value.replace(/\bi[\s/]+o\b/g, "io").match(/[a-z0-9]+/g) || [];
  function ranking(text) {
    const normalized = text.normalize("NFKC").toLowerCase();
    const common = new Set(("a an the to for of with in on or and how do i can is use using from find " +
      "python python3 doc docs documentation library standard stdlib module modules").split(" "));
    const terms = [...new Set(words(normalized).filter(word => !common.has(word) && !/^\d+$/.test(word)))];
    const general = /^(?:(?:python|docs?|documentation|standard|library|stdlib|modules?)\b|标准库|標準庫|文档|文檔|文件說明|模块|模組|\s)+$/u;
    const all = !terms.length && general.test(normalized.replace(/\bpython\s*3(?:\.15(?:\.3)?)?\b/g, "python"));
    const compact = normalized.replace(/\s+/g, "");
    const chinese = new Set(Object.keys(topics).filter(name =>
      topics[name][1].split(" ").some(phrase => compact.includes(phrase))));
    // "Read a ZIP file" must not select CSV because its title says "file
    // reading". Decide intent before filtering so a withdrawn ZIP result
    // cannot be replaced by a loosely related file operation.
    const broad = new Set(["file", "files", "read", "reading", "write", "writing", "reader", "writer"]);
    const specific = terms.filter(term => !broad.has(term));
    const keywords = specific.length || chinese.size ? specific : terms;
    return (module, title) => {
      if (all) return 1;
      const [aliases] = topics[module];
      const titleWords = words(title.split(" — Python ")[0].toLowerCase());
      const synonyms = aliases.split(" ");
      let score = 0;
      for (const term of keywords) {
        if (term === module) score += 40;
        else if (titleWords.includes(term)) score += 10;
        else if (synonyms.includes(term)) score += 6;
      }
      if (chinese.has(module)) score += 20;
      if (score && terms.length > 1 && (" " + titleWords.join(" ") + " ").includes(" " + terms.join(" ") + " ")) score += 12;
      return score;
    };
  }

  if (typeof query !== "string" || !query.trim() || query.trim().length > 256
      || /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f\ud800-\udfff]/u.test(query)) return empty("invalid");
  if (!Number.isFinite(nowMs) || !record(catalog) || catalog.rightsHolder !== holder
      || catalog.licenseUrl !== license || !Array.isArray(catalog.documents)
      || catalog.documents.length !== Object.keys(topics).length) return empty("unavailable");
  const rows = [];
  for (const doc of catalog.documents) {
    if (!record(doc) || typeof doc.url !== "string" || doc.url.length > 100 || typeof doc.title !== "string"
        || doc.title.length > 300 || !Number.isFinite(isoTime(doc.fetchedAt))) return empty("unavailable");
    rows.push([doc.url, doc.title, doc.fetchedAt]);
  }
  // Pin the reviewed metadata independently of JSON formatting and row order.
  rows.sort((a, b) => a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0);
  if (sha256(JSON.stringify(rows)) !== "c556d721c89af6ca72c11487e5047ace6966cfc5c43cb65d7968b796f3005aa1") return empty("unavailable");
  const policy = restrictions(localSnapshot);
  if (!policy) return empty("unavailable");
  const score = ranking(query.trim()), ranked = [];
  const grantDigest = sha256(grant), emptyDigest = sha256("");
  let count = 0, updatedAt = null;
  for (const doc of catalog.documents) {
    const { url, title, fetchedAt } = doc;
    const module = url.slice(url.lastIndexOf("/") + 1, -5);
    if (unavailable(doc) || policy.denied.has(url) || policy.blockedSources.has("python-stdlib-" + module)) continue;
    const retention = localSnapshot === null ? 365 : allowedDays(localSnapshot, module, doc, grantDigest, emptyDigest);
    const age = nowMs - isoTime(fetchedAt);
    if (age < 0 || age >= retention * day) continue;
    count++;
    // A stale-data label (e.g. after 96 hours) uses these original timestamps;
    // reindexing or searching does not renew the grant or refresh the dates.
    if (!updatedAt || fetchedAt > updatedAt) updatedAt = fetchedAt;
    const weight = score(module, title);
    if (weight) ranked.push({ weight, result: { url, title, fetchedAt } });
  }
  if (!count) return empty("unavailable");
  ranked.sort((a, b) => b.weight - a.weight || Date.parse(b.result.fetchedAt) - Date.parse(a.result.fetchedAt));
  return { state: "ok", count, updatedAt, results: ranked.map(hit => hit.result) };
}
