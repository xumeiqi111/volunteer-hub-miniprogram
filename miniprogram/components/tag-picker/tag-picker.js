// components/tag-picker/tag-picker.js
// 技能标签多选：上限 5 个，第 6 个被点整组抖动 + 触感 + Toast
// 用法：<tag-picker options="{{tags}}" max="{{5}}" bind:change="onTagChange" />
// options: [{ id, name, selected }]；组件内部维护 _list，向外抛 change 携带最新列表
Component({
  properties: {
    options: { type: Array, value: [] },
    max: { type: Number, value: 5 }
  },

  data: {
    _list: [],      // 内部选中态副本（不直接改 property）
    isShaking: false
  },

  observers: {
    'options': function (opts) {
      this.setData({ _list: opts.map((t) => ({ ...t })) });
    }
  },

  methods: {
    toggleTag(e) {
      const index = e.currentTarget.dataset.index;
      const list = this.data._list.slice();
      const cur = list[index];
      if (!cur) return;
      if (!cur.selected) {
        const selectedCount = list.filter((t) => t.selected).length;
        if (selectedCount >= this.properties.max) {
          // 超限：整组抖动 + 触感 + Toast，不改变选中态
          wx.vibrateShort({ type: 'heavy', fail() {} });
          this.setData({ isShaking: true });
          setTimeout(() => this.setData({ isShaking: false }), 400);
          wx.showToast({ title: `最多选 ${this.properties.max} 个标签`, icon: 'none' });
          return;
        }
      }
      list[index] = { ...cur, selected: !cur.selected };
      this.setData({ _list: list });
      this.triggerEvent('change', { options: list });
    }
  }
});
