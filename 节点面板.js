// 节点面板 · Loon 版（对标 Stash 主面板“经典中号”布局）
// 在插件里点“节点面板”就跑这个脚本，一条通知显示：当前节点、运行模式、IPPure 健康分、
// 延迟实测与历史平均/可用率、订阅用量。
//
// Loon 没有 iOS 桌面小组件：面板是在 Loon 里点着用的，不是桌面 widget。
// 能做（依据：Loon 官方 Script API 文档 https://nsloon.app/docs/Script/script_api/）：
//   - 读当前策略组选择：$config.getSelectedPolicy（Egern 拿不到这个，Loon 可以）
//   - 读运行模式：$config.getConfig().running_model（0=全局直连，1=分流，2=全局代理）
//   - 延迟实测与历史：$httpClient 计时 + $persistentStore 存最近 24 次
//   - 订阅用量：读 Subscription-Userinfo 响应头（Argument 填 SUB_URL 才显示）
// 做不了：
//   - 实时/累计流量：公开 Script API 清单（文档第 12 节）里没有流量接口，
//     只能去 Loon 的连接/统计页面看。
//
// 参数（插件 [Argument]）：
//   policy_group  策略组名，默认“节点选择”，要和 Loon 里的策略组名一字不差
//   sub_url       可选，订阅地址，填了才显示用量（只读响应头，不把链接写进文件）
//   sub_name      可选，订阅显示名
//
// 数据源：IPPure https://my.ippure.com/v1/info（公开接口，不用 token）
//   健康分 = 100 - IPPure 系数（fraudScore，0-100，越高风险越大）
// 如果 IPPure 没给系数（例如出口是 IPv6），会用 ipinfo + ip-api 兜底算分。

function getNodeName() {
  try {
    if (typeof $environment !== 'undefined' && $environment && $environment.params) {
      var p = $environment.params;
      if (typeof p.node === 'string' && p.node) return p.node;
      if (p.nodeInfo) {
        if (typeof p.nodeInfo === 'string') return p.nodeInfo;
        return p.nodeInfo.name || p.nodeInfo.nodeName || p.nodeInfo.policy || null;
      }
    }
  } catch (e) {}
  return null;
}

function riskLabel(fraud) {
  if (fraud <= 15) return '极低风险';
  if (fraud <= 25) return '低风险';
  if (fraud <= 40) return '轻度风险';
  if (fraud <= 50) return '中轻度风险';
  if (fraud <= 70) return '中度风险';
  if (fraud <= 90) return '高风险';
  return '极高风险';
}

function gradeFor(score) {
  if (score >= 90) return { grade: '非常干净', advice: '放心用，注册重要账号也可以' };
  if (score >= 70) return { grade: '比较干净', advice: '可以用' };
  if (score >= 50) return { grade: '一般', advice: '重要账号慎用' };
  if (score >= 30) return { grade: '比较脏', advice: '重要账号别用' };
  return { grade: '很脏', advice: '别用这个节点' };
}

var HOSTING_ORGS = [
  'hytron', 'akile', 'squirrel', 'reliablesite', '1gservers', 'hostus',
  'choopa', 'vultr', 'digitalocean', 'linode', 'akamai', 'ovh', 'hetzner',
  'contabo', 'amazon', 'google cloud', 'microsoft', 'azure', 'alibaba cloud',
  'tencent cloud', 'novamatrix', 'm247', 'datacamp', 'leaseweb', 'hosting',
  'datacenter', 'data center', 'cloud', 'server'
];

function fallbackScore(api, info) {
  var score = 100;
  var hosting = api ? api.hosting === true : false;
  var proxy = api ? api.proxy === true : false;
  var mobile = api ? api.mobile === true : false;
  var orgText = [
    info && info.org ? info.org : '',
    api && api.isp ? api.isp : '',
    api && api.org ? api.org : ''
  ].join(' ').toLowerCase();
  var knownHosting = false;
  for (var i = 0; i < HOSTING_ORGS.length; i++) {
    if (orgText.indexOf(HOSTING_ORGS[i]) !== -1) { knownHosting = true; break; }
  }
  if (hosting) score -= 55;
  else if (knownHosting) score -= 50;
  if (proxy) score -= 45;
  if (mobile) score -= 10;
  if (!info || !api) score -= 10;
  return { score: Math.max(0, score), hosting: hosting, proxy: proxy, mobile: mobile, knownHosting: knownHosting };
}

function fmtSize(bytes) {
  if (!isFinite(bytes) || bytes < 0) return '—';
  if (bytes < 1024 * 1024) return Math.round(bytes / 1024) + ' KB';
  if (bytes < 1024 * 1024 * 1024) return (bytes / (1024 * 1024)).toFixed(0) + ' MB';
  return (bytes / (1024 * 1024 * 1024)).toFixed(1) + ' GB';
}

function parseUserinfo(header) {
  var m = {};
  String(header).split(';').forEach(function (part) {
    var kv = part.trim().split('=');
    if (kv.length === 2) m[kv[0].trim()] = Number(kv[1].trim());
  });
  if (!isFinite(m.total) || m.total <= 0) return null;
  return { upload: m.upload || 0, download: m.download || 0, total: m.total, expire: m.expire || 0 };
}

var SPARKS = ['▁', '▂', '▃', '▄', '▅', '▆', '▇'];
function sparkline(vals) {
  var nums = vals.filter(function (v) { return typeof v === 'number'; });
  if (!nums.length) return '暂无历史';
  var max = Math.max.apply(null, nums);
  var min = Math.min.apply(null, nums);
  var range = max - min || 1;
  return vals.map(function (v) {
    if (v === null || v === undefined) return '·';
    return SPARKS[Math.min(6, Math.floor(((v - min) / range) * 6))];
  }).join('');
}

function loadHist(key) {
  try {
    var s = $persistentStore.read(key);
    if (!s) return [];
    var v = JSON.parse(s);
    return Array.isArray(v) ? v : [];
  } catch (e) { return []; }
}

function saveHist(key, value) {
  try { $persistentStore.write(JSON.stringify(value), key); } catch (e) { /* 忽略持久化失败 */ }
}

// $httpClient 是回调式的，包一层 Promise；自带超时竞速，回调一直不来也不挂住
function getRaw(url, node, timeoutMs) {
  return new Promise(function (resolve) {
    var done = false;
    var ms = timeoutMs || 8000;
    setTimeout(function () {
      if (!done) { done = true; resolve(null); }
    }, ms);
    var opts = { url: url, timeout: ms, headers: { 'Accept': 'application/json', 'User-Agent': 'Loon' } };
    if (node) opts.node = node;
    try {
      $httpClient.get(opts, function (error, response, data) {
        if (done) return;
        done = true;
        if (error || !response) { resolve(null); return; }
        resolve({ status: response.status, headers: response.headers || {}, data: data });
      });
    } catch (e) {
      if (!done) { done = true; resolve(null); }
    }
  });
}

function getJSON(url, node, timeoutMs) {
  return getRaw(url, node, timeoutMs).then(function (r) {
    if (!r || r.status !== 200) return null;
    try {
      var s = (typeof r.data === 'string') ? r.data : String(r.data);
      return JSON.parse(s);
    } catch (e) { return null; }
  });
}

function getHeader(headers, name) {
  if (!headers) return null;
  var want = String(name).toLowerCase();
  var keys = Object.keys(headers);
  for (var i = 0; i < keys.length; i++) {
    if (keys[i].toLowerCase() === want) return headers[keys[i]];
  }
  if (typeof headers.get === 'function') {
    try { return headers.get(name); } catch (e) { return null; }
  }
  return null;
}

(async function () {
  var arg = (typeof $argument === 'object' && $argument) ? $argument : {};
  var group = (arg.policy_group && String(arg.policy_group).trim()) || '节点选择';
  var subUrl = (arg.sub_url && String(arg.sub_url).trim()) || '';
  var subName = (arg.sub_name && String(arg.sub_name).trim()) || '订阅';

  function fail(title, content) {
    try { $notification.post('节点面板', title, content); } catch (e) {}
    $done({ title: title, content: content });
  }

  // 当前节点与运行模式（Loon 脚本能直接读，Egern 拿不到）
  var node = null;
  try { node = $config.getSelectedPolicy(group) || null; } catch (e) {}
  if (!node) node = getNodeName();
  var modeName = '未知';
  try {
    var cfg = JSON.parse($config.getConfig() || '{}');
    var m = cfg.running_model;
    modeName = m === 0 ? '全局直连' : m === 1 ? '分流' : m === 2 ? '全局代理' : '未知';
  } catch (e) {}

  // 延迟实测：对一个极小的 204 接口计时，主备两个目标；请求走策略组当前节点
  function probeLatency() {
    var targets = ['https://www.google.com/generate_204', 'https://cp.cloudflare.com/generate_204'];
    var chain = Promise.resolve(null);
    targets.forEach(function (url) {
      chain = chain.then(function (prev) {
        if (prev !== null) return prev;
        var t0 = Date.now();
        return getRaw(url, group, 5000).then(function (r) {
          if (r && r.status >= 200 && r.status < 300) return Date.now() - t0;
          return null;
        });
      });
    });
    return chain;
  }

  // 订阅用量：只读 Subscription-Userinfo 响应头
  function fetchSub() {
    if (!subUrl) return Promise.resolve(null);
    return getRaw(subUrl, null, 8000).then(function (r) {
      if (!r) return { error: '无响应' };
      var h = getHeader(r.headers, 'subscription-userinfo');
      if (!h) return { error: '订阅未返回用量信息' };
      var info = parseUserinfo(h);
      return info ? { info: info } : { error: '用量头解析失败' };
    }).catch(function () { return { error: '订阅读取失败' }; });
  }

  var results = await Promise.all([
    getJSON('https://my.ippure.com/v1/info', group, 8000),
    probeLatency(),
    fetchSub()
  ]);
  var pure = results[0];
  var latency = results[1];
  var sub = results[2];

  var ip = pure && pure.ip ? pure.ip : null;
  var fraud = (pure && typeof pure.fraudScore === 'number') ? pure.fraudScore : null;
  var score = null, source = 'IPPure';
  var place = '', org = '', ipSource = '', ipAttr = '';

  if (pure) {
    place = [pure.countryCode || pure.country || '', pure.region || '', pure.city || ''].filter(Boolean).join(' ');
    org = pure.asOrganization || '';
    if (pure.asn) org = org ? org + ' AS' + pure.asn : 'AS' + pure.asn;
    if (typeof pure.isBroadcast === 'boolean') ipSource = pure.isBroadcast ? '广播IP' : '原生IP';
    else if (typeof pure.isNative === 'boolean') ipSource = pure.isNative ? '原生IP' : '广播IP';
    var dc = pure.isDatacenter || pure.isDataCenter || pure.isDC || pure.datacenter;
    if (dc === true) ipAttr = '机房IP';
    else if (pure.isResidential === true) ipAttr = '住宅IP';
    else if (pure.isResidential === false) ipAttr = '机房IP';
    if (pure.isMobile === true) ipAttr = '移动IP';
  }

  if (fraud !== null) {
    score = Math.max(0, 100 - fraud);
  } else {
    // 兜底：IPPure 没给分（常见于 IPv6 出口），用 ipinfo + ip-api 算
    var info = await getJSON('https://ipinfo.io/json', group, 8000);
    var api = await getJSON('https://ip-api.com/json?lang=zh-CN', group, 8000);
    if (!ip) ip = (info && info.ip) || (api && api.query) || null;
    if (!ip) {
      fail('节点面板加载失败', 'IPPure 和备用接口都没返回数据，请确认节点已连通、策略组名“' + group + '”没错，再点一次。');
      return;
    }
    if (!place) place = [info && info.country, info && info.region, info && info.city].filter(Boolean).join(' ');
    if (!org) org = (info && info.org) || (api && (api.as || api.org)) || '';
    var fb = fallbackScore(api, info);
    score = fb.score;
    if (!ipAttr) ipAttr = fb.mobile ? '移动IP' : (fb.hosting || fb.knownHosting) ? '机房IP' : '住宅IP';
    if (!ipSource) ipSource = '未知';
    source = '备用算法（IPPure 没给分）';
  }

  var g = gradeFor(score);

  // 延迟历史：最近 24 次，存 $persistentStore，算平均与可用率
  var hist = loadHist('loon-panel-latency');
  hist.push({ t: Date.now(), ms: latency });
  hist = hist.slice(-24);
  saveHist('loon-panel-latency', hist);
  var okHist = hist.filter(function (h) { return typeof h.ms === 'number'; });
  var avg = okHist.length ? Math.round(okHist.reduce(function (a, h) { return a + h.ms; }, 0) / okHist.length) : null;
  var avail = hist.length ? Math.round((okHist.length / hist.length) * 100) : 0;
  var spark = sparkline(hist.slice(-14).map(function (h) { return h.ms; }));
  var latencyText = latency === null ? '测速失败' : latency + 'ms';

  // 订阅用量行
  var subLines = [];
  if (subUrl) {
    if (sub && sub.info) {
      var used = sub.info.upload + sub.info.download;
      var total = sub.info.total;
      var pct = Math.round((used / total) * 100);
      var remain = Math.max(0, total - used);
      var expireText = '无到期日';
      var daysLeft = null;
      if (sub.info.expire > 0) {
        expireText = new Date(sub.info.expire * 1000).toISOString().slice(0, 10);
        daysLeft = Math.ceil((sub.info.expire * 1000 - Date.now()) / 86400000);
      }
      var snaps = loadHist('loon-panel-sub');
      var today = new Date().toISOString().slice(0, 10);
      var idx = -1;
      for (var i = 0; i < snaps.length; i++) { if (snaps[i].d === today) { idx = i; break; } }
      if (idx >= 0) snaps[idx] = { d: today, used: used };
      else snaps.push({ d: today, used: used });
      snaps = snaps.slice(-14);
      saveHist('loon-panel-sub', snaps);
      var dailyAvg = null;
      if (snaps.length >= 2) {
        var first = snaps[0], last = snaps[snaps.length - 1];
        var daySpan = Math.max(1, Math.round((new Date(last.d) - new Date(first.d)) / 86400000));
        if (daySpan >= 1 && last.used > first.used) dailyAvg = (last.used - first.used) / daySpan;
      }
      subLines.push(subName + '：已用 ' + fmtSize(used) + ' / 共 ' + fmtSize(total) + '（' + pct + '%）· 剩 ' + fmtSize(remain));
      var line2 = '到期：' + expireText + (daysLeft === null ? '' : daysLeft < 0 ? '（已过期）' : ' · 剩 ' + daysLeft + ' 天');
      if (dailyAvg !== null) line2 += ' · 日均约 ' + fmtSize(dailyAvg);
      subLines.push(line2);
    } else {
      subLines.push(subName + '：' + (sub && sub.error ? sub.error : '读取失败'));
    }
  }

  var lines = [];
  lines.push('当前节点：' + (node || '未知（策略组名可能不对）') + '（策略组 ' + group + '）');
  lines.push('运行模式：' + modeName);
  lines.push('健康分 ' + score + '分 · ' + g.grade + ' · ' + g.advice);
  lines.push('延迟 ' + latencyText + ' · 平均 ' + (avg === null ? '—' : avg + 'ms') + ' · 可用率 ' + avail + '%');
  lines.push('延迟历史 ' + spark);
  lines.push('IP：' + ip + (place ? ' · ' + place : ''));
  lines.push('运营商：' + (org || '未知'));
  lines.push('IP来源：' + (ipSource || '未知') + '　IP属性：' + (ipAttr || '未知'));
  if (fraud !== null) lines.push('IPPure系数：' + fraud + '% ' + riskLabel(fraud));
  lines = lines.concat(subLines);
  lines.push('数据来源：' + source);

  var title = '节点面板 · 健康分 ' + score + '分';
  var subtitle = '节点：' + (node || '未知') + ' · ' + modeName;
  var body = lines.join('\n');
  try { $notification.post(title, subtitle, body); } catch (e) {}
  $done({ title: title, content: 'IP: ' + ip + '\n' + body });
})().catch(function (e) {
  var msg = '脚本出错了：' + (e && e.message ? e.message : '未知错误');
  try { $notification.post('节点面板加载失败', '', msg); } catch (err) {}
  $done({ title: '节点面板加载失败', content: msg });
});
