// api.js
import { config } from './config';
import { mockHandler } from './mock';

export const api = {
  async call(action, payload = {}) {
    // 1. 如果开启了 Mock，直接走模拟数据
    if (config.USE_MOCK) {
      return await mockHandler(action, payload);
    }

    // 2. 否则走真实的微信云函数
    try {
      const res = await wx.cloud.callFunction({
        name: 'api',
        data: { action, ...payload }
      });
      return res.result; // 云函数直接返回 {status, data, ...}
    } catch (err) {
      console.error('云函数调用失败', err);
      return {
        status: 'error',
        data: null,
        message: '网络请求失败，请重试',
        node_name: action,
        latency_ms: 0
      };
    }
  }
};