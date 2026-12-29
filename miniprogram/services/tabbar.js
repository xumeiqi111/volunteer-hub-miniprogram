// services/tabbar.js —— 页面与自定义 tabBar 的同步 helper
// 用法：tab 页 onShow 里 syncTabBar(this, 0|1|2)；不在页面里直接操作组件实例。
import { getRole } from './config';

export function syncTabBar(page, active) {
  if (typeof page.getTabBar !== 'function') return;
  const bar = page.getTabBar();
  if (!bar) return;
  bar.refresh();
  bar.setData({ active: Number(active), role: getRole() });
}

// 两角色首页当前共用 activity-list 页（同页按 role 渲染双视图）；
// 拆页时只需改这里，登录/演示设置分流自动跟随。
export function homeUrl(role) {
  return role === 'manager'
    ? '/pages/manager/activity-list/activity-list'
    : '/pages/manager/activity-list/activity-list';
}
