const cloud = require('wx-server-sdk')
const axios = require('axios') // 引入 axios

cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV })

exports.main = async (event, context) => {
  const start = Date.now()

  // 1. 测试超时：sleep 15 秒
  await new Promise(resolve => setTimeout(resolve, 15000))
  const sleepMs = Date.now() - start

  // 2. 测试出网：使用 axios 访问 DeepSeek
  let outbound = 'unknown'
  try {
    const res = await axios.head('https://api.deepseek.com', { timeout: 5000 })
    outbound = `HTTP ${res.status}`
  } catch (e) {
    // 如果返回 401/403 也算网络通，因为对方服务器有响应了
    if (e.response) {
      outbound = `HTTP ${e.response.status} (网络已通)`
    } else {
      outbound = `FAILED: ${e.message}`
    }
  }

  return {
    sleepMs,
    outbound,
    totalMs: Date.now() - start,
    node_name: 'test-timeout',
    latency_ms: Date.now() - start,
    status: 'success'
  }
}