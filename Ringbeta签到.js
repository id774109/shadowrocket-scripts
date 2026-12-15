// Ringbeta 每日签到脚本（Shadowrocket / 小火箭）
// 原理：打开 Ringbeta 积分页手动签到一次时，抓下签到请求和登录参数存本地；
// 之后每天定时用最新登录参数重放这个签到请求。登录参数只存在你的小火箭里，不外传。

const KEY_REQ = "ringbeta_checkin_req_v1";
const KEY_AUTH = "ringbeta_auth_headers_v1";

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
  } else if (method === "POST" && /api\.ringbeta\.com/i.test(url)) {
    // 不是预想的签到接口名时，把路径报出来方便排查（只报路径，不报参数）
    console.log("Ringbeta POST: " + url);
  }
  $done({});
} else {
  // 定时签到模式
  const raw = storeRead(KEY_REQ);
  if (!raw) {
    notify("Ringbeta签到", "还没抓到签到请求", "先开着小火箭打开 Ringbeta 积分页，手动点一次 Check-in Now");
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
          } else {
            let msg = data || "";
            try {
              const j = JSON.parse(data);
              msg = j.msg || j.message || JSON.stringify(j.data || j);
            } catch (e) {}
            if (/log in|login|unauthorized/i.test(String(msg))) {
              msg = "登录过期了，开着小火箭打开 Ringbeta 积分页刷新一下，再等下一次签到";
            }
            // 签完再查一次积分历史，弹窗里带上最新积分（查不到也不影响签到结果）
            const historyUrl = /\/points\/history/i.test(req.url)
              ? req.url
              : url.replace(/\/checkin(\?.*)?$/i, "/points/history");
            const pickNum = (obj, names, depth) => {
              // 只看顶层和 data/user/profile 这类汇总对象，不进历史记录数组，避免把单次 +40 当成总积分
              if (!obj || typeof obj !== "object" || Array.isArray(obj) || depth > 1) return null;
              for (const k of Object.keys(obj)) {
                const lk = k.toLowerCase();
                if (names.indexOf(lk) >= 0 && (typeof obj[k] === "number" || /^\d+$/.test(String(obj[k])))) return obj[k];
              }
              for (const k of Object.keys(obj)) {
                if (["data", "user", "profile", "account"].indexOf(k.toLowerCase()) < 0) continue;
                const v = pickNum(obj[k], names, depth + 1);
                if (v !== null) return v;
              }
              return null;
            };
            const finish = (extra) => {
              notify(
                "Ringbeta签到",
                extra || "",
                String(msg).slice(0, 200)
              );
              $done();
            };
            const isHistory = /\/points\/history/i.test(req.url);
            const queryOpts = isHistory
              ? { url: historyUrl, headers: headers, body: req.body || "" }
              : { url: historyUrl, headers: Object.assign({}, headers, { "Content-Type": "application/json" }), body: "{}" };
            client.post(queryOpts, (e2, r2, d2) => {
              let extra = "";
              try {
                const j2 = JSON.parse(d2);
                const bal = j2.data && j2.data.summary && j2.data.summary.points
                  ? j2.data.summary.points.balance
                  : null;
                if (bal !== null && bal !== undefined) extra = "最新积分 " + bal;
              } catch (e) {}
              finish(extra);
            });
          }
        });
      };
      attempt();
    }
  }
}
