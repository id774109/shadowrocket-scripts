// Ringbeta 每日签到脚本（Shadowrocket / Loon）
// 2026-12-25: 签到返回 401/403 时直接中文提示登录过期，不再去查积分拼一句查不到。
// 2026-12-23: 打开积分页时顺带抓下积分查询请求，签到后原样重放查最新积分。
// 原理：打开 Ringbeta 积分页手动签到一次时，抓下签到请求和登录参数存本地；
// 之后每天定时用最新登录参数重放这个签到请求。登录参数只存在你的代理软件里，不外传。

const KEY_REQ = "ringbeta_checkin_req_v1";
const KEY_AUTH = "ringbeta_auth_headers_v1";
const KEY_POINTS_REQ = "ringbeta_points_req_v1";

function notify(title, sub, body) {
  if (typeof $notification !== "undefined") $notification.post(title, sub || "", body || "");
}
function storeRead(key) {
  if (typeof $persistentStore !== "undefined") return $persistentStore.read(key);
  return null;
}
function storeWrite(val, key) {
  if (typeof $persistentStore !== "undefined") return $persistentStore.write(val, key);
  return false;
}
function pickAuthHeaders(headers) {
  const keep = {};
  Object.keys(headers || {}).forEach((k) => {
    const lk = k.toLowerCase();
    if (lk === "authorization" || lk === "cookie" || lk === "x-token" || lk === "token") keep[k] = headers[k];
  });
  return keep;
}

if (typeof $request !== "undefined" && $request && $request.url) {
  // 抓参模式
  const url = $request.url;
  const method = ($request.method || "GET").toUpperCase();
  const auth = pickAuthHeaders($request.headers);
  if (Object.keys(auth).length > 0) {
    storeWrite(JSON.stringify(auth), KEY_AUTH);
  }
  const isCandidate =
    method === "POST" && /\/checkin(\?|$)/i.test(url);
  if (isCandidate) {
    const saved = {
      url: url,
      method: method,
      headers: $request.headers || {},
      body: $request.body || "",
    };
    const old = storeRead(KEY_REQ);
    storeWrite(JSON.stringify(saved), KEY_REQ);
    if (!old || JSON.parse(old).url !== url) {
      notify("Ringbeta签到", "签到请求抓取成功", url);
    }
  } else if (/points/i.test(url) && !/\.js(\?|$)|\.css(\?|$)/i.test(url)) {
    // 积分查询请求：打开积分页时页面自己发的，抓下来签到后原样重放
    const savedP = { url: url, method: method, headers: $request.headers || {}, body: $request.body || "" };
    const oldP = storeRead(KEY_POINTS_REQ);
    storeWrite(JSON.stringify(savedP), KEY_POINTS_REQ);
    if (!oldP || JSON.parse(oldP).url !== url) {
      notify("Ringbeta签到", "积分查询请求抓取成功", url);
    }
  } else if (method === "POST" && /api\.ringbeta\.com/i.test(url)) {
    // 不是预想的签到接口名时，把路径报出来方便排查（只报路径，不报参数）
    console.log("Ringbeta POST: " + url);
  }
  $done({});
} else {
  // 定时签到模式
  const raw = storeRead(KEY_REQ);
  if (!raw) {
    notify("Ringbeta签到", "还没抓到签到请求", "先开着代理打开 Ringbeta 积分页，手动点一次 Check-in Now");
    $done();
  } else {
    const req = JSON.parse(raw);
    const authRaw = storeRead(KEY_AUTH);
    const headers = Object.assign({}, req.headers || {});
    if (authRaw) Object.assign(headers, JSON.parse(authRaw));
    delete headers["Content-Length"];
    delete headers["content-length"];
    // 旧版可能存的是积分历史请求，签到接口是同目录下的 checkin
    const isCheckin = /\/checkin(\?|$)/i.test(req.url);
    const url = isCheckin
      ? req.url
      : req.url.replace(/\/points\/history.*$/i, "/checkin");
    const client = typeof $httpClient !== "undefined" ? $httpClient : null;
    if (!client) {
      notify("Ringbeta签到", "脚本环境不支持发请求", "");
      $done();
    } else {
      // 签到接口是 POST。没抓到签到请求体时，依次试几种常见格式，400 就换下一种
      const bodies = isCheckin
        ? [req.body || ""]
        : ["{}", req.body || "", ""].filter(
            (v, i, a) => a.indexOf(v) === i
          );
      let idx = 0;
      const attempt = () => {
        const body = bodies[idx];
        const h = Object.assign({}, headers);
        if (body === "{}") {
          h["Content-Type"] = "application/json";
          delete h["content-type"];
        }
        client.post({ url: url, headers: h, body: body }, (error, response, data) => {
          const status = response ? response.status : 0;
          if (!error && status === 400 && idx < bodies.length - 1) {
            idx++;
            attempt();
            return;
          }
          if (error) {
            notify("Ringbeta签到", "请求失败", String(error));
            $done();
          } else if (status === 401 || status === 403) {
            // 登录参数过期：直接说清怎么补，不再查积分（查了也是 401，只会多拼一句查不到）
            notify("Ringbeta签到", "", "登录过期了，今天还没签上。开着代理打开 Ringbeta 积分页刷新一下，再手动运行一次签到脚本补上");
            $done();
          } else {
            let msg = data || "";
            let checkinData = null;
            try {
              const j = JSON.parse(data);
              checkinData = j;
              msg = j.msg || j.message || JSON.stringify(j.data || j);
            } catch (e) {}
            if (/log in|login|unauthorized/i.test(String(msg))) {
              msg = "登录过期了，开着代理打开 Ringbeta 积分页刷新一下，再等下一次签到";
            } else {
              // 服务器返回的英文提示翻成中文再弹窗
              const m = String(msg);
              const ok = m.match(/check-?in successful[^0-9]*(\d+)\s*consecutive day\(s\)[^0-9]*earned\s*(\d+)\s*points/i);
              if (ok) {
                msg = "签到成功，连续 " + ok[1] + " 天，获得 " + ok[2] + " 积分";
              } else if (/already.*check-?in|checked in today/i.test(m)) {
                msg = "今日已签到";
              } else if (/check-?in successful/i.test(m)) {
                msg = "签到成功";
              }
            }
            // 签完再查一次积分历史，弹窗里带上最新积分（查不到也不影响签到结果）
            const historyUrl = /\/points\/history/i.test(req.url)
              ? req.url
              : url.replace(/\/checkin(\?.*)?$/i, "/points/history");
            const pickNum = (obj, names, depth) => {
              // 只看汇总对象，不进历史记录数组，避免把单次奖励当成总积分
              if (!obj || typeof obj !== "object" || Array.isArray(obj) || depth > 3) return null;
              for (const k of Object.keys(obj)) {
                const lk = k.toLowerCase();
                if (names.indexOf(lk) >= 0 && (typeof obj[k] === "number" || /^\d+$/.test(String(obj[k])))) return obj[k];
              }
              for (const k of Object.keys(obj)) {
                if (["data", "user", "profile", "account", "summary", "points"].indexOf(k.toLowerCase()) < 0) continue;
                const v = pickNum(obj[k], names, depth + 1);
                if (v !== null) return v;
              }
              return null;
            };
            const extractBalance = (j) => {
              if (!j || typeof j !== "object") return null;
              const names = ["balance", "total_points", "points_balance", "current_points", "available_points"];
              const v = pickNum(j, names, 0);
              if (v !== null) return v;
              if (j.data && j.data.summary && typeof j.data.summary.points === "number") return j.data.summary.points;
              if (j.data && j.data.user && typeof j.data.user.points === "number") return j.data.user.points;
              if (j.data && typeof j.data.points === "number") return j.data.points;
              if (typeof j.points === "number") return j.points;
              return null;
            };
            const finish = (bal, lastStatus) => {
              // 最新积分写进正文，不放副标题，避免通知中心折叠时看不到
              let body = String(msg).slice(0, 200);
              if (bal !== null && bal !== undefined) {
                body += "，最新积分 " + bal;
              } else {
                body += "（最新积分没查到" + (lastStatus ? "，查询状态 " + lastStatus : "") + "）";
              }
              notify("Ringbeta签到", "", body);
              $done();
            };
            const balFromCheckin = extractBalance(checkinData);
            if (balFromCheckin !== null) {
              finish(balFromCheckin);
              return;
            }
            const infoUrl = url.replace(/\/checkin(\?.*)?$/i, "/points/info");
            const isHistory = /\/points\/history/i.test(req.url);
            const queries = [];
            const pointsRaw = storeRead(KEY_POINTS_REQ);
            if (pointsRaw) {
              const pr = JSON.parse(pointsRaw);
              queries.push({ method: (pr.method || "GET").toLowerCase(), url: pr.url, body: pr.body || "", headers: pr.headers || {} });
            }
            queries.push({ method: "get", url: "https://api.ringbeta.com/api/v1/user/points", body: "" });
            queries.push({ method: "get", url: "https://ringbeta.com/action/user/points", body: "" });
            if (isHistory) queries.push({ method: "post", url: historyUrl, body: req.body || "" });
            queries.push({ method: "post", url: historyUrl, body: "{}" });
            queries.push({ method: "get", url: historyUrl, body: "" });
            queries.push({ method: "get", url: infoUrl, body: "" });
            queries.push({ method: "post", url: infoUrl, body: "{}" });
            const seen = {};
            const uniqQueries = queries.filter((q) => {
              const k = q.method + " " + q.url + " " + q.body;
              if (seen[k]) return false;
              seen[k] = true;
              return true;
            });
            let qi = 0;
            let lastStatus = 0;
            const tryQuery = () => {
              if (qi >= uniqQueries.length) {
                finish(null, lastStatus);
                return;
              }
              const q = uniqQueries[qi++];
              const opts = {
                url: q.url,
                headers: Object.assign({}, headers, q.headers || {}, { "Content-Type": "application/json" }),
              };
              delete opts.headers["Content-Length"];
              delete opts.headers["content-length"];
              if (q.method === "post") opts.body = q.body;
              const cb = (e2, r2, d2) => {
                lastStatus = r2 ? r2.status : e2 ? "请求失败" : 0;
                let bal = null;
                try {
                  bal = extractBalance(JSON.parse(d2));
                } catch (e) {}
                if (bal !== null) finish(bal);
                else tryQuery();
              };
              if (q.method === "get" && client.get) client.get(opts, cb);
              else client.post(opts, cb);
            };
            tryQuery();
          }
        });
      };
      attempt();
    }
  }
}
