// 切换模式 · Loon 版（对标 Stash 面板“一键切换模式”）
// 在插件里点“切换模式”就跑这个脚本：循环切换 全局直连(0) -> 分流(1) -> 全局代理(2) -> 全局直连…
// 依据：Loon 官方 Script API 文档 https://nsloon.app/docs/Script/script_api/
//   $config.getConfig() 返回 running_model（0=全局直连，1=分流，2=全局代理）
//   $config.setRunningModel(model) 同步设置运行模式，成功返回 true

(function () {
  var NAMES = ['全局直连', '分流', '全局代理'];

  function finish(title, content) {
    try { $notification.post('节点面板', title, content); } catch (e) {}
    $done({ title: title, content: content });
  }

  try {
    var cfg = JSON.parse($config.getConfig() || '{}');
    var cur = (typeof cfg.running_model === 'number') ? cfg.running_model : 1;
    if (cur < 0 || cur > 2) cur = 1;
    var next = (cur + 1) % 3;
    var ok = false;
    try { ok = $config.setRunningModel(next); } catch (e) { ok = false; }
    if (ok) {
      finish('模式已切换', '当前模式：' + NAMES[next] + '（' + NAMES[cur] + ' → ' + NAMES[next] + '）');
    } else {
      finish('切换失败', 'Loon 拒绝了模式切换，请在 Loon 里手动切换。');
    }
  } catch (e) {
    finish('切换失败', '出错了：' + (e && e.message ? e.message : '未知错误'));
  }
})();
