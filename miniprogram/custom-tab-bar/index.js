// custom-tab-bar —— 双角色底部导航（spec v1.7 §5.5）
// 原生 tabBar 的 list 是静态配置，不能按角色切 pagePath；因此用自定义组件按登录态角色渲染两套三项。
// 角色仅取 mock 演示态；真实后端角色由云函数按 openid 查 users.role，前端无法提权。
import { getRole } from '../services/config';

const HOME = '/pages/manager/activity-list/activity-list';
const MINE = '/pages/common/profile-home/profile-home';

// 深绿实底导航统一用纯白图标；选中态由半透明白色胶囊 + 字重区分，不再依赖彩色图标。
const icon = (key) => `/assets/tabbar/tab-${key}-white.png`;

const MANAGER_TABS = [
  { key: 'home', text: '首页', pagePath: HOME, iconPath: icon('home'), selectedIconPath: icon('home') },
  { key: 'create', text: '创建志愿', pagePath: '/pages/manager/activity-create/activity-create', iconPath: icon('create'), selectedIconPath: icon('create') },
  { key: 'mine', text: '我的', pagePath: MINE, iconPath: icon('mine'), selectedIconPath: icon('mine') }
];

const VOLUNTEER_TABS = [
  { key: 'home', text: '首页', pagePath: HOME, iconPath: icon('home'), selectedIconPath: icon('home') },
  { key: 'signups', text: '我的接龙', pagePath: '/pages/volunteer/my-signups/my-signups', iconPath: icon('signups'), selectedIconPath: icon('signups') },
  { key: 'mine', text: '我的', pagePath: MINE, iconPath: icon('mine'), selectedIconPath: icon('mine') }
];

Component({
  data: {
    role: '',
    active: 0,
    list: VOLUNTEER_TABS
  },
  lifetimes: {
    attached() {
      this.refresh();
    }
  },
  methods: {
    // 供页面 onShow 调用：角色切换后即时重渲染，无需重启小程序
    refresh() {
      const role = getRole();
      const list = role === 'manager' ? MANAGER_TABS : VOLUNTEER_TABS;
      if (role !== this.data.role) this.setData({ role, list });
    },
    onTap(e) {
      const { index, url } = e.currentTarget.dataset;
      if (Number(index) === this.data.active) return;
      wx.vibrateShort({ type: 'light', fail() {} });
      wx.switchTab({ url, fail: () => wx.reLaunch({ url }) });
    }
  }
});
