// components/count-up/count-up.js
// 数字滚动：value 变化时 400ms 缓出过渡到新值
// 用法：<count-up value="{{signupCount}}" duration="{{400}}" suffix=" 人" />
Component({
  properties: {
    value: { type: Number, value: 0 },
    duration: { type: Number, value: 400 },
    suffix: { type: String, value: '' }
  },

  data: { display: 0 },

  observers: {
    'value': function (next) {
      this._animateTo(next);
    }
  },

  lifetimes: {
    attached() {
      this.setData({ display: this.properties.value });
    },
    detached() {
      if (this._timer) clearInterval(this._timer);
    }
  },

  methods: {
    _animateTo(target) {
      if (this._timer) clearInterval(this._timer);
      const start = this.data.display;
      if (start === target) return;
      const diff = target - start;
      const duration = this.properties.duration || 400;
      const t0 = Date.now();
      this._timer = setInterval(() => {
        const p = Math.min((Date.now() - t0) / duration, 1);
        const eased = 1 - Math.pow(1 - p, 3); // easeOutCubic
        this.setData({ display: Math.round(start + diff * eased) });
        if (p >= 1) {
          clearInterval(this._timer);
          this.setData({ display: target });
        }
      }, 16);
    }
  }
});
