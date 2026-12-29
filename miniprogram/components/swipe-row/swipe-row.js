// components/swipe-row/swipe-row.js
// 左滑行：左滑露出右侧操作区、松手按 30% 阈值回弹/停留
// 用法：<swipe-row> 主内容 <view slot="actions">操作按钮</view> </swipe-row>
Component({
  properties: {
    disabled: { type: Boolean, value: false }, // 多选模式下禁用滑动
    threshold: { type: Number, value: 0.3 },   // 露出比例阈值
    hint: { type: Boolean, value: true }       // 是否显示"可左滑"边缘暗示
  },

  data: {
    offsetX: 0,       // 主内容水平位移(px)，负值=左滑
    dragging: false,
    actionWidth: 0,   // 操作区宽度
    showHint: true    // 暗示可见性，与 hint/disabled/offsetX 联动
  },

  observers: {
    'hint, disabled'() {
      this.setData({ showHint: !!this.properties.hint && !this.properties.disabled && this.data.offsetX === 0 });
    }
  },

  lifetimes: {
    attached() {
      wx.createSelectorQuery()
        .in(this)
        .select('.sw-actions')
        .boundingClientRect((rect) => {
          if (rect) this.setData({ actionWidth: rect.width });
        })
        .exec();
    }
  },

  methods: {
    onTouchStart(e) {
      if (this.properties.disabled) return;
      this._startX = e.touches[0].clientX;
      this._startY = e.touches[0].clientY;
      this._baseX = this.data.offsetX;
      this._horizontal = null; // 首次移动判定方向
      this.setData({ dragging: true });
    },
    onTouchMove(e) {
      if (this.properties.disabled || this._startX === undefined) return;
      const dx = e.touches[0].clientX - this._startX;
      const dy = e.touches[0].clientY - this._startY;
      // 首次移动判定：水平位移大于垂直才接管，否则交还给页面滚动
      if (this._horizontal === null) this._horizontal = Math.abs(dx) > Math.abs(dy);
      if (!this._horizontal) return;
      const w = this.data.actionWidth || 160;
      let next = this._baseX + dx;
      if (next > 0) next = 0;        // 不允许右滑超出
      if (next < -w) next = -w;      // 不允许左滑超出操作区宽度
      this.setData({
        offsetX: next,
        showHint: !!this.properties.hint && next === 0
      });
    },
    onTouchEnd() {
      if (this.properties.disabled) return;
      const w = this.data.actionWidth || 160;
      const shouldOpen = -this.data.offsetX > w * this.properties.threshold;
      this.setData({
        offsetX: shouldOpen ? -w : 0,
        dragging: false,
        showHint: !!this.properties.hint && !shouldOpen
      });
    },
    // 供外部在多选模式切换时强制归位
    reset() {
      this.setData({ offsetX: 0, dragging: false, showHint: !!this.properties.hint });
    },
    noop() {}
  }
});
