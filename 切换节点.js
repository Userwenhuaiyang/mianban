// 切换节点 · Loon 版（对标 Stash 面板“桌面策略组选节点”）
// 在插件里点“切换节点”就跑这个脚本：
//   - 插件设置里“指定节点”留空：循环切换到策略组里的下一个节点
//   - 填了节点名：直接切到那个节点
// 依据：Loon 官方 Script API 文档 https://nsloon.app/docs/Script/script_api/
//   $config.getSubPolicies(policyName, callback) 异步读策略组可选策略（callback 收到 JSON 字符串，
//     不存在的策略组返回空字符串）
//   $config.getSelectedPolicy(policyName) 同步读当前选择
//   $config.setSelectPolicy(policyName, selectName) 同步切换，成功返回 true
// 注意：[Argument] 的 select 选项是写死在插件里的静态字符串，节点列表是订阅动态变的，
//   没法用 select 让他选，所以用“循环切换 + 手填节点名”实现。

(function () {
  var arg = (typeof $argument === 'object' && $argument) ? $argument : {};
  var group = (arg.policy_group && String(arg.policy_group).trim()) || '节点选择';
  var target = (arg.target_node && String(arg.target_node).trim()) || '';
  var finished = false;

  function finish(title, content) {
    if (finished) return;
    finished = true;
    try { $notification.post('节点面板', title, content); } catch (e) {}
    $done({ title: title, content: content });
  }

  function doSwitch(name, list) {
    var ok = false;
    try { ok = $config.setSelectPolicy(group, name); } catch (e) { ok = false; }
    if (ok) {
      var idx = list.indexOf(name);
      finish('已切换节点', '策略组：' + group + '\n当前节点：' + name + (idx >= 0 ? '（第 ' + (idx + 1) + '/' + list.length + ' 个）' : ''));
    } else {
      finish('切换失败', 'Loon 拒绝切换到“' + name + '”，请检查节点名是否正确。');
    }
  }

  // 25 秒看门狗：getSubPolicies 万一不回调，脚本也不会一直挂着（插件里 timeout=30）
  setTimeout(function () {
    finish('切换失败', '读策略组超时，请确认策略组名“' + group + '”没错、再点一次。');
  }, 25000);

  try {
    $config.getSubPolicies(group, function (text) {
      try {
        var list = text ? JSON.parse(text) : [];
        if (!list || !list.length) {
          finish('切换失败', '策略组“' + group + '”不存在或没有可选节点，请在插件设置里把“策略组”改成正确的名字。');
          return;
        }
        if (target) {
          if (list.indexOf(target) === -1) {
            finish('切换失败', '策略组“' + group + '”里没有“' + target + '”。\n可选：' + list.join('、'));
            return;
          }
          doSwitch(target, list);
          return;
        }
        var cur = '';
        try { cur = $config.getSelectedPolicy(group) || ''; } catch (e) {}
        var i = list.indexOf(cur);
        var next = list[(i + 1) % list.length];
        doSwitch(next, list);
      } catch (e) {
        finish('切换失败', '出错了：' + (e && e.message ? e.message : '未知错误'));
      }
    });
  } catch (e) {
    finish('切换失败', '出错了：' + (e && e.message ? e.message : '未知错误'));
  }
})();
