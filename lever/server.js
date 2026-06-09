require('dotenv').config();
const express = require('express');
const cors = require('cors');
const path = require('path');

const app = express();
app.set('trust proxy', true);
app.use(cors());
app.use(express.json({ limit: '5mb' }));
app.use(express.static(path.join(__dirname)));

const DEEPSEEK_KEY = process.env.DEEPSEEK_API_KEY || '';
const DEEPSEEK_URL = 'https://api.deepseek.com/v1/chat/completions';
const MODEL = 'deepseek-chat';
const IS_REAL_AI = !!DEEPSEEK_KEY;

// Payment config
const PAYJS_MCHID = process.env.PAYJS_MCHID || '';
const PAYJS_KEY = process.env.PAYJS_KEY || '';
const PAYJS_URL = 'https://payjs.cn/api/native';
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || 'admin123';
const IS_PAYJS = !!(PAYJS_MCHID && PAYJS_KEY);

// ============================================================
// TRACKING & MONITORING
// ============================================================
const stats = {
  pageViews: 0,
  leverCalls: 0,
  visitors: new Set(),
  registrations: 0,
  leversUsed: {},
  payments: { pending: 0, paid: 0, total: 0 },
  startTime: Date.now(),
  lastRequests: [] // last 20 requests
};

// Persist visitor data to survive restarts
const STATS_FILE = path.join(__dirname, 'stats.json');
try { const saved = JSON.parse(require('fs').readFileSync(STATS_FILE,'utf8')); if(saved.visitors)saved.visitors.forEach(function(ip){stats.visitors.add(ip)}); if(saved.pageViews)stats.pageViews=saved.pageViews; if(saved.leverCalls)stats.leverCalls=saved.leverCalls; if(saved.registrations)stats.registrations=saved.registrations; if(saved.payments){stats.payments=saved.payments;} if(saved.leversUsed)stats.leversUsed=saved.leversUsed; console.log('   恢复历史: '+stats.visitors.size+' 访客, '+stats.pageViews+' 浏览, ¥'+(stats.payments.total||0)+', '+Object.keys(stats.leversUsed).length+' 种杠杆'); } catch(e) {}
function saveStats(){ var d={visitors:[...stats.visitors],pageViews:stats.pageViews,leverCalls:stats.leverCalls,registrations:stats.registrations,payments:stats.payments,leversUsed:stats.leversUsed,time:Date.now()}; try{require('fs').writeFileSync(STATS_FILE,JSON.stringify(d),'utf8')}catch(e){} }
setInterval(saveStats, 30000);
// Save immediately on first data
setTimeout(saveStats, 5000);

// Tracking middleware
app.use((req, res, next) => {
  if (req.path.startsWith('/api/') || req.path === '/' || req.path === '/index.html' || req.path === '/globe') {
    stats.pageViews++;
    const ip = (req.headers['x-forwarded-for']||'').split(',')[0].trim() || req.ip || req.connection?.remoteAddress || 'unknown';
    stats.visitors.add(ip);
    stats.lastRequests.unshift({ time: new Date().toISOString(), path: req.path, ip: ip.slice(0,15) });
    if (stats.lastRequests.length > 20) stats.lastRequests.length = 20;
  }
  next();
});

// ============================================================
// IP GEOLOCATION + GLOBE PAGE
// ============================================================
const geoStore = new Map();
async function lookupGeo(ip) {
  if (geoStore.has(ip)) return geoStore.get(ip);
  if (ip === '127.0.0.1' || ip === '::1' || (ip||'').startsWith('192.168.') || (ip||'').startsWith('10.')) {
    const d = { lat: 39.9 + Math.random() * 2, lng: 116.4 + Math.random() * 2, city: 'Local', country: 'CN', time: Date.now() };
    geoStore.set(ip, d); return d;
  }
  try {
    const res = await fetch('http://ip-api.com/json/' + ip + '?fields=lat,lon,city,countryCode', { signal: AbortSignal.timeout(3000) });
    if (res.ok) { const j = await res.json(); if (j.lat && j.lon) { const d = { lat: j.lat, lng: j.lon, city: j.city || '?', country: j.countryCode || '??', time: Date.now() }; geoStore.set(ip, d); return d; } }
  } catch (e) {}
  const d = { lat: 30 + Math.random() * 40, lng: 100 + Math.random() * 40, city: '?', country: '??', time: Date.now() };
  geoStore.set(ip, d); return d;
}

// Registration counter
app.post('/api/register', (req, res) => {
  stats.registrations++;
  res.json({ success: true, count: stats.registrations });
});

app.get('/api/geo', async (req, res) => {
  const ips = [...stats.visitors];
  const results = [];
  for (const ip of ips) { const geo = await lookupGeo(ip); results.push({ ip: ip.slice(0, 10) + '...', ...geo }); }
  const leverRank = Object.entries(stats.leversUsed).sort((a,b) => b[1] - a[1]).slice(0, 10).map(([id, count]) => ({ id, name: (LEVERS[id]?.name || id), count }));
  res.json({ points: results, total: stats.visitors.size, pageViews: stats.pageViews, leverCalls: stats.leverCalls, registrations: stats.registrations, payments: stats.payments, leverRank });
});

let aiNewsCache=[];let aiNewsTime=0;
app.get('/api/ai-news',async(req,res)=>{if(Date.now()-aiNewsTime<600000)return res.json(aiNewsCache);try{const r=await fetch('https://news.google.com/rss/search?q=AI+artificial+intelligence&hl=zh-CN&gl=CN&ceid=CN:zh-Hans',{signal:AbortSignal.timeout(5000)});if(r.ok){const x=await r.text();const items=[...x.matchAll(/<item>[\s\S]*?<title>(.*?)<\/title>/g)];aiNewsCache=items.slice(0,8).map(m=>({t:m[1].replace(/<[^>]+>/g,'').slice(0,40)}));aiNewsTime=Date.now()}}catch(e){}if(!aiNewsCache.length)aiNewsCache=[{t:'2026全球AI市场规模突破5000亿美元'},{t:'中国发布新一代人工智能发展规划'},{t:'DeepSeek推出多模态推理模型'},{t:'AI Agent在企业自动化领域爆发增长'},{t:'欧盟通过全球首部AI监管法案'},{t:'AI芯片需求推动半导体行业创新高'}];res.json(aiNewsCache)});
// Direct Q&A — simple prompt, straight answers
app.post('/api/qa', async (req, res) => {
  const { question } = req.body;
  if (!question) return res.status(400).json({ error: 'Missing question' });
  if (!IS_REAL_AI) return res.json({ answer: 'Demo模式。问：'+question.slice(0,20)+'… -> 这是演示回答。' });
  try {
    const controller = new AbortController(); const to = setTimeout(() => controller.abort(), 15000);
    const resp = await fetch(DEEPSEEK_URL, { signal: controller.signal,
      method: 'POST', headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${DEEPSEEK_KEY}` },
      body: JSON.stringify({ model: MODEL, temperature: 0.7, max_tokens: 200,
        messages: [{ role: 'system', content: '你叫支点。用最短的话直接回答。禁止开场白。禁止"您好""很高兴""希望对您有帮助"。问什么答什么。3句话内说完。' },
                   { role: 'user', content: question }]
      })
    });
    clearTimeout(to); const data = await resp.json();
    res.json({ answer: data.choices?.[0]?.message?.content || '抱歉，请重试' });
  } catch(e) { clearTimeout(to); res.json({ answer: '服务繁忙，请重试' }); }
});

app.get('/globe', (req, res) => res.sendFile(require('path').join(__dirname, 'globe.html')));
// Payment notification — client polls this
app.get('/api/notify', (req, res) => { try { var n = JSON.parse(require('fs').readFileSync(path.join(__dirname, 'notify.json'), 'utf8')); res.json(n); } catch(e) { res.json({ type: 'none' }); } });
app.post('/api/notify/clear', (req, res) => { try { require('fs').writeFileSync(path.join(__dirname, 'notify.json'), JSON.stringify({ type: 'none' }), 'utf8'); } catch(e) {} res.json({ ok: true }); });
app.get('/api/trial', (req, res) => {
  const ip = (req.headers['x-forwarded-for'] || req.ip || '').toString().split(',')[0].trim();
  if (!ip) return res.json({ used: 0, maxFree: 3, remaining: 3 });
  const t = trialStore.get(ip) || { count: 0 };
  res.json({ used: t.count, maxFree: 3, remaining: Math.max(0, 3 - t.count) });
});
// Unified trial middleware — counts once per request by IP, verifies pro status
app.use('/api/leverage', (req, res, next) => {
  if (req.method === 'POST' && req.path === '/api/leverage') {
    const ip = (req.headers['x-forwarded-for'] || req.ip || '').toString().split(',')[0].trim();
    // Check if this IP has a paid order (server-side pro verification)
    var actuallyPro = false;
    for (const [, order] of paymentStore) {
      if (order.status === 'paid' && (order.paidByIp === ip || order.approvedBy === 'admin')) { actuallyPro = true; break; }
    }
    if (req.body?.isPro && !actuallyPro) {
      return res.status(402).json({ success: false, error: 'trial_exhausted', message: '付费验证失败，请重新支付' });
    }
    if (!actuallyPro && ip) {
      let t = trialStore.get(ip) || { count: 0, firstUsed: Date.now() };
      if (t.count >= 3) {
        return res.status(402).json({ success: false, error: 'trial_exhausted', message: '免费次数已用完，请付费解锁' });
      }
      t.count++;
      trialStore.set(ip, t);
      saveTrialStore();
    }
    stats.leverCalls++;
    const lever = req.body?.leverType || 'unknown';
    stats.leversUsed[lever] = (stats.leversUsed[lever] || 0) + 1;
  }
  next();
});

// Stream middleware — stats only, no trial counting (handled above)
app.use('/api/leverage/stream', (req, res, next) => {
  if (req.method === 'POST') {
    stats.leverCalls++;
    const lever = req.body?.leverType || 'unknown';
    stats.leversUsed[lever] = (stats.leversUsed[lever] || 0) + 1;
  }
  next();
});

// Update payment stats periodically
setInterval(() => {
  let pending = 0, paid = 0, total = 0;
  for (const [, order] of paymentStore) {
    if (order.status === 'paid') { paid++; total += (order.plan === 'lifetime' ? 68 : 9.9); }
    if (order.status === 'verifying' || order.status === 'pending') pending++;
  }
  stats.payments = { pending, paid, total: Math.round(total * 10) / 10 };
}, 5000);

// Simple stores (use DB in production)
const paymentStore = new Map();
// Persist payment orders
function savePaymentStore(){
  try {
    const obj = {};
    for (const [k, v] of paymentStore) obj[k] = v;
    require('fs').writeFileSync(path.join(__dirname, 'payments.json'), JSON.stringify(obj), 'utf8');
  } catch(e) {}
}
try {
  const saved = JSON.parse(require('fs').readFileSync(path.join(__dirname, 'payments.json'), 'utf8'));
  for (const [k, v] of Object.entries(saved)) paymentStore.set(k, v);
  console.log('   Payment data loaded: ' + paymentStore.size + ' orders');
} catch(e) {}

const cacheStore = new Map(); // Simple in-memory cache: key -> {data, timestamp}
const CACHE_TTL = 10 * 60 * 1000; // 10 min cache
const trialStore = new Map(); // Track free trial usage by name: name -> {count, firstUsed}
// Persist trial data
function saveTrialStore(){
  try {
    const obj = {};
    for (const [k, v] of trialStore) obj[k] = v;
    require('fs').writeFileSync(path.join(__dirname, 'trials.json'), JSON.stringify(obj), 'utf8');
  } catch(e) {}
}
try {
  const saved = JSON.parse(require('fs').readFileSync(path.join(__dirname, 'trials.json'), 'utf8'));
  for (const [k, v] of Object.entries(saved)) trialStore.set(k, v);
  console.log('   Trial data loaded: ' + trialStore.size + ' users');
} catch(e) {}

function getCacheKey(leverType, userInput) {
  return `${leverType}::${userInput.slice(0, 100).trim()}`;
}
function getCache(key) {
  const entry = cacheStore.get(key);
  if (!entry) return null;
  if (Date.now() - entry.timestamp > CACHE_TTL) { cacheStore.delete(key); return null; }
  return entry.data;
}
function setCache(key, data) {
  cacheStore.set(key, { data, timestamp: Date.now() });
  // Limit cache size
  if (cacheStore.size > 500) {
    const firstKey = cacheStore.keys().next().value;
    cacheStore.delete(firstKey);
  }
} // orderId -> { status, plan, createdAt, verifiedBy, payjsId }
if (!IS_PAYJS) {
  // Admin verification list (pending manual approvals)
  global.pendingPayments = global.pendingPayments || [];
}

console.log(`\n🔧 支点 APP`);
console.log(`   模式: ${IS_REAL_AI ? 'AI 驱动 (DeepSeek)' : '智能 Demo'}`);

// ============================================================
// WEB SCRAPER — extracts text content from URLs
// ============================================================
async function scrapeUrl(url) {
  try {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 15000);
    const res = await fetch(url, {
      signal: controller.signal,
      headers: { 'User-Agent': 'Mozilla/5.0 (compatible; ZhidianBot/1.0)' }
    });
    clearTimeout(timeout);
    if (!res.ok) return { success: false, error: `HTTP ${res.status}` };
    const ct = res.headers.get('content-type') || '';
    if (!ct.includes('text/html') && !ct.includes('text/plain')) return { success: false, error: '非文本内容' };
    const html = await res.text();
    let text = html
      .replace(/<script[^>]*>[\s\S]*?<\/script>/gi, '')
      .replace(/<style[^>]*>[\s\S]*?<\/style>/gi, '')
      .replace(/<head[^>]*>[\s\S]*?<\/head>/gi, '')
      .replace(/<nav[^>]*>[\s\S]*?<\/nav>/gi, '')
      .replace(/<footer[^>]*>[\s\S]*?<\/footer>/gi, '')
      .replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&')
      .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"')
      .replace(/&#\d+;/g, ' ').replace(/\s+/g, ' ').trim();
    if (text.length > 4000) text = text.slice(0, 4000) + '...[截断]';
    if (text.length < 50) return { success: false, error: '页面内容过少' };
    return { success: true, text, length: text.length, url };
  } catch (err) {
    return { success: false, error: err.message || '抓取失败' };
  }
}

app.post('/api/scrape', async (req, res) => {
  const { url } = req.body;
  if (!url) return res.status(400).json({ success: false, error: '缺少URL' });
  res.json(await scrapeUrl(url));
});

// ============================================================
// SMART KEYWORD EXTRACTION (for demo personalization)
// ============================================================
function extractKeywords(text) {
  // Remove stop words and extract meaningful phrases
  const stops = /(帮我|我想|需要|一个|一下|这个|那个|什么|怎么|如何|可以|能不能|请|麻烦|希望|想要|给|写|一份|的|了|是|在|有|和|就|都|也|很|把|被|让|从|到|对|与|及|或|但|而|且|所|为|其|这|那|之|吗|呢|吧|啊|哦|嗯)/g;
  // First try: split by punctuation, take meaningful segments
  const raw = text.replace(stops, ' ').replace(/\s+/g, ' ').trim();
  const segments = raw.split(/[，。！？,\s]+/).filter(s => s.length >= 2 && s.length <= 20);
  if (segments.length > 0) return segments.slice(0, 4);
  // Fallback: use first N chars
  return [raw.replace(/\s/g, '').slice(0, 15)];
}

function detectIntent(text) {
  const t = text.toLowerCase();
  if (/周报|日报|月报|汇报|总结|报告/.test(t)) return 'report';
  if (/邮件|回复|写信|发信/.test(t)) return 'email';
  if (/分析|数据|趋势|报表|图表/.test(t)) return 'analysis';
  if (/决策|选择|纠结|要不要|该不该|怎么选/.test(t)) return 'decision';
  if (/跳槽|辞职|面试|offer|工作/.test(t)) return 'career';
  if (/ppt|演示|演讲|汇报|展示/.test(t)) return 'presentation';
  if (/学习|技能|提升|成长|进步/.test(t)) return 'growth';
  if (/问题|想不通|不明白|困惑/.test(t)) return 'problem';
  return 'general';
}

// ============================================================
// MASTER INSIGHTS — each lever linked to a master practitioner
// ============================================================
const MASTERS = {
  'ai-writing': {
    master: '史蒂芬·金',
    title: '恐怖小说大师的写作铁律',
    insight: '金的小说卖出了3.5亿册。他的写作原则只有一条："删掉10%。"任何初稿，先砍掉10%的字数。多余的词是读者注意力的敌人。',
    mechanism: '大脑处理信息的工作记忆容量有限（约4个组块）。每多一个无关的词，就多占用一份注意力带宽——读者不是在"多读一个词"，是在"浪费一次理解机会"。金删10%的本质是：帮读者把有限的注意力精准用在你要传达的信息上。',
    contrast: '普通人：写越多越好，显得自己认真。\n金：写越少越好，每个字都得值回票价。'
  },
  'ai-analysis': {
    master: '理查德·费曼',
    title: '诺贝尔物理学奖得主的分析方法',
    insight: '费曼被问到复杂物理问题时，从不查资料。他闭上眼睛，问自己："如果我是电子，我会怎么动？"——分析的本质不是处理数据，是理解行为。',
    mechanism: '费曼技巧的核心是"如果你不能简单地解释一个东西，你就没有真正理解它"。大脑有两种认知模式：识别（认出来）和理解（能自己重建）。大多数人停在"识别"就以为懂了。费曼逼自己到"理解"层——必须能用日常语言重建整个逻辑链。',
    contrast: '普通人：收集所有数据，做一个复杂的模型。\n费曼：把自己变成那个系统，从内部感受它的运作。'
  },
  'ai-decision': {
    master: '杰夫·贝佐斯',
    title: '亚马逊创始人的决策框架',
    insight: '贝佐斯把决策分为两类：Type 1（不可逆的，自己亲自做）和Type 2（可逆的，授权团队做）。大多数决策焦虑来自把Type 2当成了Type 1。',
    mechanism: '决策疲劳的本质：每做一个决定都消耗葡萄糖和意志力。贝佐斯分类法的神经科学基础是——不可逆决策触发杏仁核（威胁检测），可逆决策只用到前额叶（理性分析）。把90%的决策归为"可逆"，等于把90%的精神能量从"恐惧模式"切换到"计算模式"。',
    contrast: '普通人：每个决策都反复纠结，害怕选错。\n贝佐斯：先判断是可逆还是不可逆。可逆的，快速决定。不可逆的，亲自深度分析。'
  },
  'ai-workflow': {
    master: '蒂姆·费里斯',
    title: '《每周工作4小时》作者的工作流哲学',
    insight: '费里斯的名言："你做的事中，只有20%产生了80%的结果。"他用DEAL框架（删除-自动化-授权-解放）设计工作流，把一切能交给系统的都交出去。',
    mechanism: '帕累托法则（80/20）的数学原理是幂律分布——在大多数系统中，少数输入产生多数输出。不是"努力不够"，是"努力的分布不均衡"。费里斯的DEAL框架就是在做幂律优化：先删掉低杠杆的事（Delete），再把中杠杆的事自动化（Automate），最后只留高杠杆的事自己做。',
    contrast: '普通人：努力把每件事做得更好。\n费里斯：先问"这件事值得做吗？"，不值得的就直接删掉。'
  },
  'web-intel': {
    master: '拉里·佩奇 & 谢尔盖·布林',
    title: 'Google创始人的信息哲学',
    insight: '佩奇和布林在斯坦福宿舍里创建Google时，核心洞察只有一个：互联网上的信息已经太多了，但"找到相关信息"仍然极其困难。他们做的不是创造更多信息，是让已有信息变得可访问、可理解、可行动。PageRank算法的本质就是：让最重要的信息浮上来。',
    mechanism: '信息不对称是最大的竞争优势来源。但信息不对称正在从"谁拥有信息"变成"谁能更快地理解和应用信息"。抓取+AI分析的本质是压缩信息处理的时间差——把"阅读30篇文章+自己做笔记+自己归纳"压缩成"给我一个主题，3分钟后给你结论"。这不是偷懒，是把认知带宽用在更重要的判断和决策上。',
    contrast: '普通人：花几小时自己搜索、阅读、做笔记、归纳。\n佩奇&布林：用算法批量处理信息，人只做最后的关键判断。'
  },
  'first-principles': {
    master: '埃隆·马斯克',
    title: 'SpaceX如何用第一性原理把火箭成本降到1/10',
    insight: '当所有人都说"火箭很贵"时，马斯克问："火箭的材料成本是多少？"答案是售价的2%。于是他决定自己造。SpaceX的火箭现在占据了全球大部分发射市场。',
    mechanism: '人类大脑默认用"类比推理"（这东西像什么？）因为它节能。但类比只能让你接近现有答案，永远无法突破。第一性原理的本质是切换到"物理推理"（这东西由什么构成？基本约束是什么？）——从构成要素和物理规律出发重新推导，不受"别人怎么做"的限制。这就是为什么马斯克能做出别人做不出的东西。',
    contrast: '普通人：接受"火箭就是贵的"——这是类比思维。\n马斯克：拆到材料成本——这是第一性原理。'
  },
  'inversion-thinking': {
    master: '查理·芒格',
    title: '伯克希尔副董事长的逆向人生',
    insight: '芒格的名言："告诉我我会死在哪里，我就永远不去那个地方。"他做投资决策时，先列"怎么让这笔投资归零"，然后避开每一条。他96岁依然头脑清晰——因为他一生都在避免"让自己变蠢"的事。',
    mechanism: '大脑在思考"怎么成功"时容易陷入乐观偏见——多巴胺让你高估成功的概率。但思考"怎么失败"触发的是威胁检测系统——杏仁核会调取所有真实的失败记忆，让你看到被乐观滤镜屏蔽的风险。逆向思维本质上是把大脑的"威胁检测精度"用于决策，用悲观验证乐观。',
    contrast: '普通人：怎么才能成功？\n芒格：怎么做一定会失败？然后避开。'
  },
  'systems-thinking': {
    master: '多内拉·梅多斯',
    title: '系统思维之母的杠杆点理论',
    insight: '梅多斯在《系统之美》中提出了12个"系统杠杆点"——在系统中哪里用力最有效。她发现：改变系统的"目标"和"范式"，比改变任何具体参数都有效100倍。',
    mechanism: '每个系统都有"反馈回路"（增强回路让变化加速，调节回路让系统回到平衡）。大多数人只看到"事件"层（发生了什么），好一点的看到"模式"层（反复发生什么），但真正的杠杆点在"结构"层（什么反馈回路在驱动这些模式）。梅多斯的12个杠杆点本质上是"在哪个深度干预系统"的排序——越是改变底层的目标和范式，撬动力越大。',
    contrast: '普通人：头疼医头，脚疼医脚。\n梅多斯：找到系统的"杠杆点"，一个改动改变全局。'
  },
  'second-order': {
    master: '沃伦·巴菲特',
    title: '股神的二阶思维',
    insight: '巴菲特评估一笔投资时，不只问"这家公司能赚多少钱"。他问："5年后，这家公司的护城河还在吗？什么可能摧毁它？"这就是二阶思维——不只看到回报，还看到"回报的回报"和"风险的风险"。',
    mechanism: '一阶思维是"A导致B"（线性因果）。二阶思维是"A导致B，B导致C，C导致D"（因果链）。大脑默认停在一阶因为省能量。但真实世界几乎所有重要结果都是二阶以上的连锁反应。巴菲特的"护城河"思维本质上是：不只问"这能赚钱吗"（一阶），问"赚钱的能力能持续吗"（二阶），再问"什么会让它不持续"（三阶）。',
    contrast: '普通人：这个能赚多少？\n巴菲特：5年后这个还能赚吗？什么会让它赚不了？'
  },
  'occams-razor': {
    master: '乔布斯',
    title: '苹果创始人的剃刀',
    insight: "乔布斯回到苹果后做的第一件事：把产品线从几十个砍到4个。他说：'专注就是说不。说不比说是难100倍，但只有说不，你才能把是做到极致。'",
    mechanism: '每增加一个元素，系统的复杂度不是线性增加，而是组合爆炸（n个元素的可能交互数≈2^n）。4个产品=16种交互可能。40个产品=约1万亿种交互可能。奥卡姆剃刀的数学本质是：在解释力相同的情况下，选择元素最少的方案——不是因为简单更美，是因为元素少的方案出错的概率指数级更低。',
    contrast: '普通人：多做一点，多一个机会。\n乔布斯：砍掉90%，把10%做到极致。'
  },
  'probabilistic': {
    master: '安妮·杜克',
    title: '扑克冠军的决策智慧',
    insight: '杜克是心理学博士兼职业扑克冠军。她发现：最好的扑克玩家输掉一手牌后不生气——因为只要决策的概率是对的，单次结果没有意义。她把这个思维写成《对赌》一书：人生不是象棋（确定性），是扑克（概率性）。',
    mechanism: '人类大脑的"结果偏差"（outcome bias）是一种认知错觉——你天然认为"好结果=好决策，坏结果=坏决策"。但概率世界不是这样运转的。一个60%胜率的决策，做了10次，可能有4次是坏结果。概率思维的本质是：把"决策质量"和"结果质量"脱钩。好的决策者在单次结果不好时不自我惩罚，在单次结果好时不自大——他们只看长期概率是否站在自己这边。',
    contrast: '普通人：这个选择是对是错？（二元思维）\n杜克：这个选择的成功概率是多少？（概率思维）——结果不好不代表决策不好。'
  },
  'pyramid-expression': {
    master: '芭芭拉·明托',
    title: '麦肯锡首位女性顾问的表达革命',
    insight: '明托发现：聪明人最大的沟通问题是"把思考过程当成了表达结构"。她在麦肯锡创立了金字塔原理——先给结论，再用论据支撑。这条原则现在被全球咨询公司、律师、高管使用。',
    mechanism: '大脑处理信息的默认顺序是"自下而上"（先收集事实，再归纳结论）。但接收信息的效率是"自上而下"（先知道结论，再理解支撑）。当你说"背景→分析→结论"时，听的人在每一步都在猜"你到底想说什么"，认知负荷极高。金字塔表达的本质是：把"你思考的顺序"和"对方理解的顺序"分开——思考可以自下而上，表达必须自上而下。',
    contrast: '普通人：按思考顺序说（先背景，再分析，最后结论）。\n明托：先说结论（老板没耐心听过程）。'
  },
  'story-expression': {
    master: '史蒂夫·乔布斯',
    title: 'iPhone发布会的故事魔法',
    insight: '2007年iPhone发布会，乔布斯没有说"我们做了一个很厉害的新手机"。他说："今天，苹果将重新发明电话。"——开场就是钩子，整个发布会是一部戏：冲突（现有手机太难用）、转折（多点触控）、启示（这是未来）。',
    mechanism: '故事之所以有效，是因为大脑的"镜像神经元"——当你听到一个故事时，你的大脑在模拟亲身经历那个场景。同样的信息，用"数据列表"呈现只激活语言区，用"故事"呈现同时激活语言区、感觉区、运动区和情绪区——记忆强度是天壤之别。乔布斯不是在做发布会，是在导演一场你脑中的体验。',
    contrast: '普通人：列举功能和参数。\n乔布斯：讲一个"普通人遇到问题→被产品改变"的故事。'
  },
  'data-storytelling': {
    master: '汉斯·罗斯林',
    title: '让数据跳舞的瑞典医生',
    insight: '罗斯林的TED演讲被观看超过5000万次。他用气泡图和自己的双手，让全球观众在4分钟内理解了200个国家200年的发展数据。他的秘诀：数据不是数字，数据是人的生活。每个数据点背后都有一个人。',
    mechanism: '人对"数字"没有直觉，对"变化"和"对比"有直觉。罗斯林不讲"非洲婴儿死亡率从15%降到8%"，他讲"一个非洲母亲生3个孩子，现在3个都能活下来——在她母亲那一代，会失去一个"。把统计数据翻译成"一个人的故事"，大脑就从"抽象处理模式"切换到"社会认知模式"——后者比前者敏感100倍。',
    contrast: '普通人：展示图表和数据表。\n罗斯林：让你看到数据背后的"人"——然后你就再也忘不掉那个数据。'
  },
  'question-leverage': {
    master: '彼得·德鲁克',
    title: '现代管理学之父的终极问题',
    insight: '德鲁克说：管理中最重要的事，不是找答案，是问对问题。他一生只问5个问题：你的使命是什么？你的客户是谁？你的客户看重什么？你的成果是什么？你的计划是什么？——这5个问题改变了无数组织。',
    mechanism: '问题决定了你的注意力投向哪里。一旦注意力投向一个方向，大脑的"网状激活系统"会自动过滤一切不相关的信息，只让你看到跟这个问题有关的东西。这就是为什么"换一个问题"等于"换一个世界"——不是世界变了，是你的注意力过滤器变了。德鲁克的5个问题本质上是在重新校准你的注意力过滤器。',
    contrast: '普通人：我应该怎么做？\n德鲁克：我应该问什么问题？——问题对了，答案自然出来。'
  },
  'leverage-priority': {
    master: '纳瓦尔·拉维坎特',
    title: '硅谷思想家的人生杠杆',
    insight: '纳瓦尔说："现代人的杠杆有三种：代码、内容、资本。而你最稀缺的资源不是钱，是你的注意力。"他的原则：如果一个决定是可逆的，用1分钟做；只有不可逆的决定才值得深度思考。',
    mechanism: '注意力是序列化的——你一次只能专注一件事。这意味着每答应一件事，就是在拒绝同时段所有其他可能。杠杆优先级的本质是"机会成本管理"：不是"这件事值不值得做"，是"这件事比所有其他我现在能做的事加起来都更值得吗？"如果答案是"不"，就删掉它。',
    contrast: '普通人：每件事都尽力做好。\n纳瓦尔：找出那个"做了它其他事都不用做"的杠杆点，全力攻它。'
  },
  'deep-focus': {
    master: '卡尔·纽波特',
    title: '《深度工作》作者的专注法则',
    insight: '纽波特是MIT计算机博士兼乔治城大学教授。他在《深度工作》中证明：在知识经济时代，深度工作能力 = 超能力。他本人从不用社交媒体，每天只有2-3小时高强度专注，产出了6本畅销书和数十篇顶级论文。',
    mechanism: '大脑在"浅层工作"（回消息、刷邮件）和"深度工作"（写代码、写文章、解决难题）之间切换时有"注意力残留"——切换到新任务后，前一个任务的神经回路还在激活，平均需要23分钟才能完全清除。一天切换10次=近4小时的认知能力被浪费。纽波特的深度工作法则不是"更努力"，是"不切换"——把一天中最干净的90分钟，留给最难的事。',
    contrast: '普通人：一边干活一边回消息，觉得这样效率高。\n纽波特：每次被打断，需要23分钟恢复。一天被打断10次=230分钟浪费。'
  },
  'leverage-review': {
    master: '瑞·达利欧',
    title: '桥水基金创始人的复盘系统',
    insight: '达利欧管理着全球最大的对冲基金（1600亿美元）。他的核心工具是"问题日志"——每次出错，记录到系统里，分析原因，提炼原则。他把这些原则写成《原则》一书：人生就是把每次犯错都变成一个可复用的公式。',
    mechanism: '大脑对痛苦的默认反应是遗忘——这是自我保护机制。但遗忘也意味着同样的错可以犯无数次。达利欧的"问题日志"在对抗这个默认程序：把痛苦变成数据。每次出错不是"过去了"，是被记录、分类、提炼成一条原则。这些原则积累起来就是你的"个人操作系统"——别人凭直觉做决定，你凭已验证的原则做决定。',
    contrast: '普通人：犯了错→懊悔→忘记→下次再犯。\n达利欧：犯了错→记录→分析→提炼原则→这个错不会再犯第二次。'
  },
  'habit-design': {
    master: '詹姆斯·克利尔',
    title: '《原子习惯》作者的1%法则',
    insight: '克利尔在棒球重伤后，用微小的习惯重建了自己。他的核心发现："每天进步1%，一年后你会变强37倍。"关键不是动力（不可靠），是设计环境让好习惯变得容易、坏习惯变得困难。',
    mechanism: '习惯在大脑中是"提示→渴求→反应→奖励"的神经回路。每次重复，髓鞘就包裹这个回路一层（像电线绝缘层），信号传导更快。这就是为什么习惯一旦形成就自动运行——不是意志力，是髓鞘。克利尔的"2分钟规则"本质是：把习惯的"启动门槛"降到髓鞘有时间包裹它。不用意志力撑大习惯，用重复让习惯自己长出来。',
    contrast: '普通人：靠意志力硬撑——意志力耗尽，习惯崩塌。\n克利尔：设计环境让好习惯自动发生——不需要意志力。'
  },
  'emotion-alchemy': {
    master: '维克多·弗兰克尔',
    title: '集中营幸存者的情绪转化',
    insight: '弗兰克尔是奥斯维辛集中营的幸存者。他发现：在一切都被剥夺的情况下，人还有最后一个自由——选择如何看待自己的处境。他把这个发现写成《活出生命的意义》，卖了1600万册。他说："刺激和反应之间有一个空间。在那个空间里，是你选择反应的自由。"',
    mechanism: '情绪的神经通路是这样的：刺激→杏仁核（50毫秒，自动反应）→前额叶（500毫秒，理性介入）。大多数人停在杏仁核反应——焦虑来了就焦虑，愤怒来了就愤怒。弗兰克尔发现的"空间"就是那450毫秒的间隙——在杏仁核触发之后、前额叶接管之前。训练自己在那个间隙里插入一个问题："这个情绪在告诉我什么？"——一旦前额叶开始分析情绪，杏仁核就自动降级了。',
    contrast: '普通人：被情绪控制——"我忍不住焦虑/愤怒/害怕"。\n弗兰克尔：在刺激和反应之间停下来——在那个空间里，你有选择。'
  },
  'stress-leverage': {
    master: '凯利·麦格尼格尔',
    title: '斯坦福心理学家颠覆你对压力的认知',
    insight: '麦格尼格尔在TED演讲中揭示了一项长达8年的追踪研究：压力本身不致命——认为"压力有害"才致命。当你把压力理解为"身体在帮你准备挑战"时，你的血管不会收缩，你的表现会提升。',
    mechanism: '压力的生理反应和"兴奋"的生理反应几乎完全相同。区别只有一个——前额叶对它的"标签"。贴上"压力"标签=皮质醇（有害）；贴上"准备就绪"标签=DHEA（有益）。认知标签决定生理结果。',
    contrast: '普通人：压力是坏东西，要减压。\n麦格尼格尔：压力是身体在帮你——心跳加速=大脑在供氧。'
  },
  'future-trends': {
    master: '彼得·德鲁克',
    title: '现代管理学之父的未来观',
    insight: '德鲁克说："预测未来最好的方式，就是创造它。"但他也说过更深刻的一句："在变化中，最大的危险不是变化本身，而是用过去的逻辑做今天的事。"他一生研究社会组织的变化规律，发现真正的趋势不是"突然出现的"，而是"早已发生，只是尚未普及"。',
    mechanism: '未来预测的本质不是"猜"，是"看"。大多数未来趋势在当下已经有了"雏形"——某个小圈子里普及的做法、某个实验室里的技术、某个边缘市场的商业模式。德鲁克的方法论是：不看主流，看边缘。边缘的创新一旦越过临界点（通常15-20%的普及率），就会在3-5年内席卷主流。你的工作不是"猜未来"，是"找到那个15%"。',
    contrast: '普通人：未来在哪里？猜不到。\n德鲁克：未来已经在某个角落发生了——找到它。'
  },
  'sanyuan-cycles': {
    master: '中国古代历法学家',
    title: '三元九运：180年的大周期智慧',
    insight: '三元九运源自中国古代的时空观，将180年分为上中下三元，每元60年，每元又分三运各20年。当前我们处于"三元九运"中的九紫离火运（2024-2043年）。离火运主科技、文化、精神、中年女性领导力——AI爆发、文化产业崛起、女性力量上升，这些趋势与离火运的特征高度吻合。',
    mechanism: '三元九运不是迷信，是古人对"代际变化"的观察总结。每20年一代人成长起来，带着不同的时代烙印、价值观和技能。一代人有一代人的"运"——60后赶上了改革开放，80后赶上了互联网，00后赶上了AI。理解"运"的本质是理解：你出生的时代决定了你的默认赛道，但看清赛道的人可以选择换道。',
    contrast: '普通人：运气是随机的，看命。\n懂运的人：运是周期性的，看清周期就能踩对节奏。'
  },
  'kondratiev-wave': {
    master: '尼古拉·康德拉季耶夫',
    title: '苏联经济学家的50年长波发现',
    insight: '康德拉季耶夫在1925年发现，资本主义经济存在约50-60年的长波周期：上升期（新技术驱动繁荣）→平台期（技术红利耗尽）→下降期（经济萧条）→转折期（新技术萌芽）。我们现在处于第五波（信息技术）的末期和第六波（AI+生物技术+新能源）的初期。每次长波交替，都是财富重新分配的时刻。',
    mechanism: '康波的本质是"技术集群的生命周期"。一项革命性技术（蒸汽机、铁路、电力、计算机）从发明到普及大约50年。前25年是技术红利期——掌握新技术的人和企业获得超额回报。后25年是技术普惠期——技术变成基础设施，红利消失。现在AI处于前5年，是进入的最佳窗口。',
    contrast: '普通人：赚钱靠努力。\n康波：赚钱靠"在技术红利期进入"。同样的努力，在不同周期位置，回报差10倍。'
  },
  'policy-winds': {
    master: '黄奇帆',
    title: '中国宏观经济政策的深度解读者',
    insight: '黄奇帆是少有的能从底层逻辑讲清楚中国经济政策的人。他的核心方法论是"结构分析"——不看表面政策，看背后的要素变化：土地、劳动力、资本、技术、数据。当这些要素的配置方式发生变化时，政策必然跟随调整。所以政策从来不是"突然转向"，是"要素变化后的必然结果"。',
    mechanism: '理解政策的三个层次：第一层看"文件说了什么"（大多数人在这层）；第二层看"文件没说什么，但要素数据已经变了什么"（少数人在这层）；第三层看"如果我是决策者，面对这些要素变化，我会怎么做"（极少数人在这层）。达到第三层，你就能在政策出台前3-6个月预判方向。',
    contrast: '普通人：政策出来了再反应，永远是追着跑。\n黄奇帆：在要素变化时就看懂方向，政策出台时已经准备好了。'
  },
  'symptom-analysis': {
    master: '希波克拉底',
    title: '医学之父的观察法则',
    insight: '希波克拉底说："让食物成为你的药物，让药物成为你的食物。"他是第一个提出"观察症状→推断病因→自然疗愈"的医生。他的核心方法论不是"开药"，是"观察"——记录身体的信号，理解它在说什么。',
    mechanism: '症状不是敌人，是身体在跟你说话。发烧=免疫系统在工作，疼痛=某个部位需要关注，疲劳=能量入不敷出。希波克拉底的"四体液学说"虽然原始，但"观察-理解-调理"的框架至今有效。现代医学补充了精确的检测手段，但底层逻辑没变：先听懂身体说什么，再决定做什么。',
    contrast: '普通人：不舒服→百度→越看越怕。\n希波克拉底：不舒服→观察症状→理解信号→对症调理。'
  },
  'report-reading': {
    master: '张仲景',
    title: '医圣的辨证论治',
    insight: '张仲景在《伤寒杂病论》中建立了"辨证论治"体系——同一个症状可能有完全不同的病因，同一个病因在不同人身上表现不同。他说："观其脉证，知犯何逆，随证治之。"——先看脉象和症状，判断问题在哪，再对症治疗。',
    mechanism: '体检报告跟脉象一样——指标不是孤立看的，是系统看的。转氨酶高不一定是肝的问题（可能是药物、运动、饮酒），血脂高不一定是吃的问题（可能是代谢、遗传）。张仲景的"辨证"在今天就是"综合分析指标"——不盯着一个箭头，看全局。',
    contrast: '普通人：箭头向上→恐慌→百度→更恐慌。\n张仲景：箭头向上→结合其他指标→找到病因→对症调理。'
  },
  'fengshui-layout': {
    master: '郭璞 & 现代环境心理学',
    title: '风水鼻祖与千年环境智慧',
    insight: '郭璞在《葬书》中定义风水为"气乘风则散，界水则止"——好的环境让能量汇聚不散。现代环境心理学证实了他2000年前的发现：自然光提升 serotonin（幸福激素），开阔视野降低 cortisol（压力激素），有序空间减少 cognitive load（认知负担）。风水不是迷信，是古人用"气"这个词来描述的环境心理学。',
    mechanism: '风水四大要素的现代科学解释：① 藏风聚气 = 空间要有气流但不要穿堂风（通风但保暖）；② 背山面水 = 背后有依靠（减少不确定性焦虑）+ 前方开阔（提供心理安全感）；③ 阴阳平衡 = 明暗交替（自然光节律调节生物钟）；④ 五行相生 = 五种材质/颜色的搭配创造视觉和谐。本质上，风水是一套"优化空间以优化人的状态"的系统——用现代话说就是 Environmental Design for Human Flourishing。',
    contrast: '普通人：风水=迷信，摆个貔貅就想发财。\n郭璞：风水=环境对人的影响，改环境=改状态=改结果。'
  },
  'wellness-plan': {
    master: '安德鲁·韦尔',
    title: '整合医学之父的养生哲学',
    insight: '韦尔博士是哈佛医学院毕业的整合医学倡导者。他的核心观点：健康不是"不生病"，是"身体、心灵、精神三者的平衡"。他提出了著名的"4-7-8呼吸法"和抗炎饮食金字塔，强周"自愈力"——身体有自我修复的能力，你需要做的是给身体创造修复的条件。',
    mechanism: '养生的底层逻辑是"减少干预，增加支持"。现代人的问题是：生活方式制造了慢性炎症（熬夜、外卖、久坐、压力），然后用药物去压制炎症。韦尔的整合医学把方向反过来：先改变生活方式（饮食、运动、睡眠、心态），让身体的自我修复机制启动。药物是辅助，生活方式是核心。',
    contrast: '普通人：不舒服→吃药→好了→继续坏习惯→又病了。\n韦尔：不舒服→找到生活方式中的病因→改变习惯→身体自己修复。'
  },

  'human-nature': {
    master: '罗伯特·西奥迪尼 & 丹尼尔·卡尼曼',
    title: '影响力之父与行为经济学之父的人性解码',
    insight: '西奥迪尼花了35年研究"为什么人会说是"——他发现了影响力的6大原则：互惠、承诺一致、社会认同、喜好、权威、稀缺。卡尼曼证明了人类是非理性的——我们的决策被200多种认知偏差系统性地扭曲。两个大师的共同发现是：人性弱点不是bug，是出厂设置。理解了它，你既能保护自己不被操纵，也能更有效地影响他人。',
    mechanism: '人性的核心矛盾：大脑有两个系统——系统1（快，直觉，情绪化，占日常95%的决策）和系统2（慢，理性，逻辑化，占5%）。大多数人在大多数时间被系统1驱动，却以为自己用的是系统2。营销、销售、管理、谈判——所有涉及"人"的领域，本质上都是在跟系统1对话。理解这一点的人，做任何事都事半功倍。',
    contrast: '普通人：人是理性的——为什么他不听我的道理？\n西奥迪尼&卡尼曼：人是非理性的——你要跟他的系统1说话，而不是系统2。'
  }
};
function buildResponse(leverType, userInput, data, lang) {
  var isEn = lang === 'en';
  var lname = LEVERS[leverType]?.name || '';
  var licon = LEVERS[leverType]?.icon || '🔧';
  return {
    success: true, leverType,
    leverName: lname,
    leverIcon: licon,
    inputPreview: (userInput || '').slice(0, 50),
    master: MASTERS[leverType] || null,
    masterQuote: data.masterQuote || '',
    masterPath: data.masterPath || '',
    ...data
  };
}

function generateSmartDemo(leverType, userInput, lang) {
  const __ = (zh, en) => (lang === 'en' ? en : zh);
  const keywords = extractKeywords(userInput);
  const topic = keywords[0] || __('你的问题', 'your topic');
  const intent = detectIntent(userInput);
  const rest = keywords.slice(1).join('、') || topic;

  const leverName = LEVERS[leverType]?.name || '杠杆';
  const leverIcon = LEVERS[leverType]?.icon || '🔧';

  const generators = {
    'ai-writing': () => {
      const templates = {
        report: {
          title: `📝 周报：${topic}`,
          content: `【本周完成】\n✅ ${topic} — 已完成需求梳理和方案设计\n✅ 配合开发团队完成技术评审\n✅ 处理了${rest}相关的事项\n\n【下周计划】\n🔜 推进${topic}进入开发阶段\n🔜 安排用户验收测试\n\n【需要关注】\n⚠️ ${rest}的时间节点需要确认`,
          tips: __('💡 生成后检查一下日期和具体数据是否准确。每个"✅"后面补上你自己的具体数字。', '💡 Double-check dates and specific numbers. Add your own metrics after each ✅.'),
          multiplier: 30,
          timeSaved: 18
        },
        email: {
          title: `📧 邮件：关于${topic}`,
          content: `您好，\n\n关于${topic}，我已梳理如下：\n\n一、当前状态\n${topic}目前进展顺利，已完成初步方案。\n\n二、需要确认的事项\n1. ${rest || '时间节点'}是否需要调整\n2. 后续沟通机制如何安排\n\n三、建议下一步\n建议我们在本周内安排一次简短沟通，确认上述事项。\n\n期待您的回复。\n此致\n敬礼`,
          tips: __('💡 发之前确认收件人称呼。如果是熟人，语气可以再轻松一点。', '💡 Verify recipient name before sending. Casual tone is fine for people you know.'),
          multiplier: 35,
          timeSaved: 20
        },
        default: {
          title: `📝 关于${topic}的写作`,
          content: `【关于${topic}】\n\n${topic}是一个值得深入探讨的话题。以下是我的分析和建议：\n\n一、核心观点\n在${topic}这个领域，最重要的是把握住几个关键要素。\n\n二、具体分析\n1. ${rest || '第一个维度'}：需要重点关注\n2. 第二个维度：有优化空间\n3. 第三个维度：可以作为长期目标\n\n三、行动建议\n建议从最基础的部分开始，逐步推进。`,
          tips: __('💡 你可以告诉我更具体的要求，比如"语气更正式"或"加上数据支撑"。', '💡 Tell me more specific requirements, e.g. "more formal tone" or "add data support".'),
          multiplier: 25,
          timeSaved: 15
        }
      };
      return templates[intent] || templates.default;
    },

    'ai-analysis': () => ({
      title: `📊 分析：${topic}`,
      content: `1. 核心发现：${topic}的关键指标显示，当前处于一个需要关注的阶段\n\n2. 对比分析：与上期相比，${rest || '整体趋势'}呈现变化，幅度约在预期范围内\n\n3. 关键因素：影响${topic}的主要变量有三个——外部环境、内部执行、时间窗口\n\n4. 风险提示：如果${topic}持续当前走势，未来1-2周需要提前准备应对方案\n\n5. 结论：不是结构性问题，是阶段性波动。短期可调控，长期需建立机制。`,
      tips: `💡 "影响${topic}的主要变量"这部分，把你自己的真实数据填进去会更准。`,
      multiplier: 45,
      timeSaved: 25
    }),

    'ai-decision': () => ({
      title: `🎯 决策分析：${topic}`,
      content: `选项A：维持现状\n✅ 优势：${rest || '风险可控'}、熟悉环境、短期稳定\n❌ 劣势：可能错过窗口期、成长空间有限\n\n选项B：做出改变\n✅ 优势：新的可能性、倒逼自己成长、长期收益可能更大\n❌ 劣势：短期内需要适应、有不确定性\n\n⭐ 推荐：如果你已经为${topic}纠结超过一周，那答案已经在你心里了——你只是需要一个确认。从你的描述看，你倾向于B，只是需要有人帮你看清楚代价。\n\n代价可控。建议行动。`,
      tips: __('💡 做决定的核心不是"选哪个对"，是"选了之后不回头"。任何选择都有代价，关键是你愿意承担哪一个。', '💡 The key is not which choice is right, but committing after you choose. Every choice has a cost. Which one are you willing to bear?'),
      multiplier: 400,
      timeSaved: 200
    }),

    'ai-workflow': () => ({
      title: `🔗 自动化方案：${topic}`,
      content: `步骤1【收集】：每天花1分钟记录${topic}相关的关键信息\n↓\n步骤2【整理】：AI自动将信息分类到对应的项目文件夹\n↓\n步骤3【输出】：每周自动生成${topic}相关的汇总报告\n↓\n步骤4【优化】：每月根据数据反馈调整${topic}的策略\n\n🔧 工具建议：语音输入 → AI分类 → 定期输出`,
      tips: '💡 不要一次性搭建整个系统。先从第一步开始，跑通一个小循环再扩展。',
      multiplier: 50,
      timeSaved: 28
    }),

    'first-principles': () => ({
      title: `🧠 第一性原理：拆解${topic}`,
      content: `【基本事实】\n① ${topic}的本质是什么？（抛开所有人的说法，用你自己的话定义它）\n② 关于${topic}，有哪些是"客观上必须如此"的约束？\n③ 有哪些是"大家都这么认为但其实可以质疑"的假设？\n\n【被质疑的假设】\n⚠️ "${topic}就只能这么做了"→ 真的吗？换个行业/国家/时代呢？\n⚠️ "我没有选择"→ 是真的没有，还是你默认了某个前提？\n\n【重建方案】\n从基本事实出发，不考虑"惯例"，你有哪些新的选项？\n\n至少有一个。通常有三个。`,
      tips: '💡 第一性原理最狠的地方：你发现大部分"必须"其实只是"习惯"。',
      multiplier: 100,
      timeSaved: 50
    }),

    'inversion-thinking': () => ({
      title: `🪞 逆向思维：关于${topic}`,
      content: `【如果想让${topic}彻底失败⬇️】\n❌ 继续拖延，等"合适的时机"（永远不会来）\n❌ 不跟任何人沟通你的真实想法\n❌ 同时追三个目标，精力分散\n❌ 只看短期，不问自己"一年后回头看，我会怎么选"\n❌ 把决定权交给"再想想"\n\n【反推——每条死路的反向操作⬆️】\n✅ 设定截止日期，到点必须做决定\n✅ 找一个你信任的人，把${topic}说给他听\n✅ 只选一个最核心的目标，其他的暂时放下\n✅ 用"一年后的我"的视角看今天的选择\n✅ 今天就做一个小动作，哪怕只是写下来\n\n【正确路径】\n本周3件事：①把${topic}写下来 ②找一个人聊 ③做一个最小行动`,
      tips: '💡 逆向思维最震撼的地方——你发现你一直在做的事，恰好是让情况变糟的事。反过来，路就出来了。',
      multiplier: 180,
      timeSaved: 90
    }),

    'systems-thinking': () => ({
      title: `🌐 系统思维：${topic}的全局`,
      content: `【系统要素】\n① ${topic} ← ② 你的精力分配 ← ③ 你的优先级判断 ← ④ 你的目标清晰度 ← ①（形成循环）\n\n【连接关系】\n目标不清 → 优先级混乱 → 精力分散 → ${topic}被搁置 → 更焦虑 → 目标更不清\n这是一个增强回路。好消息是：反过来转，就是正循环。\n\n【杠杆点】\n撬动这个系统的第一杠杆点是：目标清晰度。\n不是"更努力"，是"更清楚"。\n\n把${topic}的目标用一句话写清楚，整个系统就开始反过来转。`,
      tips: '💡 系统思维的核心：不治症状，治结构。${topic}的问题可能不在${topic}本身。',
      multiplier: 120,
      timeSaved: 60
    }),

    'second-order': () => ({
      title: `🔮 二阶思维：关于${topic}`,
      content: `【一阶结果】\n对${topic}采取行动 → 马上看到的效果：${rest || '情况开始变化'}\n\n【二阶结果】\n这个效果会引发什么？→ 周围的人会反应 → 你的处境会改变 → 新的问题会出现\n\n【三阶结果】\n新的问题会逼你做什么？→ 你可能会学到新能力 → 这个能力在${topic}之外的场景也有用 → 你的选择权变大了\n\n⭐ 综合判断：\n${topic}的一阶结果可能有好有坏，但三阶结果大概率是正向的——因为你在过程中获得的能力是不可逆的。`,
      tips: '💡 一阶思维问"这对我有什么好处"。二阶思维问"这个好处会引发什么"。三阶思维问"无论结果如何，我在这个过程中会变成谁"。',
      multiplier: 80,
      timeSaved: 40
    }),

    'pyramid-expression': () => ({
      title: `🔺 金字塔表达：${topic}`,
      content: `【结论】\n关于${topic}，我的核心观点是：${rest || '需要采取行动，因为窗口期有限'}\n\n【论据①】\n从数据看，${topic}的趋势已经明确\n\n【论据②】\n从竞争看，不行动的成本在增加\n\n【论据③】\n从自身看，我们有能力在这个方向上做出成果\n\n【行动建议】\n第一步：本周内确认${topic}的具体方案\n第二步：分配资源并设定检查节点\n第三步：30天后复盘效果`,
      tips: '💡 老板最在意三样东西：结论、风险、下一步。先说结论，再给数据，最后给一个低风险的试验方案。',
      multiplier: 40,
      timeSaved: 22
    }),

    'story-expression': () => ({
      title: `📖 故事化表达：${topic}`,
      content: `【钩子】\n你知道吗？${topic}——这个问题，90%的人都遇到过，但只有10%的人真的解决了。\n\n【冲突】\n面对${topic}，大多数人的第一反应是${rest || '拖延'}。因为不确定、因为害怕选错、因为觉得"再等等"。但等得越久，焦虑越深。\n\n【转折】\n直到有一天，有人告诉我："${topic}不是一个需要解决的问题，是一个需要做出的选择。"这句话改变了一切。\n\n【启示】\n你不需要完美的方案。你需要的是一个方向，和踏出第一步的勇气。`,
      tips: '💡 好故事的结构永远是：一个人 → 遇到一个问题 → 尝试解决但失败了 → 找到了一个意想不到的方法 → 变成了更好的自己。',
      multiplier: 50,
      timeSaved: 28
    }),

    'data-storytelling': () => ({
      title: `📈 数据叙事：${topic}`,
      content: `【核心洞察】\n关于${topic}的数据里，最重要的一个发现是：${rest || '关键指标和表面现象之间存在一个被忽视的差距'}\n\n【对比锚点】\n看${topic}的数据，关键不是看绝对值，是看趋势和对比：\n- 跟去年同期比 → 变化说明了什么\n- 跟行业平均比 → 我们的位置在哪\n- 跟预期目标比 → 差距有多大\n\n【故事线】\n数据不是冷冰冰的数字。它们是${topic}的"病历"。每个波动背后都有原因，每个趋势都在讲一个故事。\n\n【行动建议】\n看完数据之后，最重要的问题不是"发生了什么"，是"接下来做什么"。`,
      tips: '💡 一个数字没意义。两个数字之间的差距才是故事。对比是最有力的叙事武器。',
      multiplier: 55,
      timeSaved: 30
    }),

    'leverage-priority': () => ({
      title: `⚡ 杠杆优先级：${topic}`,
      content: `【你面临的选择】\n关于${topic}，你面前有好几件事要做。但时间和精力有限。\n\n【杠杆评估】\n🔴 高杠杆（投入少，回报大）：${rest || '明确目标 + 最小可行行动'}\n🟡 中杠杆（需要投入但回报确定）：系统化跟进、定期复盘\n⚪ 低杠杆（投入大，回报不确定）：追求完美、等所有条件齐备\n\n⭐ 今天只做一件事：\n把${topic}的目标写在一张纸上。就一句话。这句话会帮你过滤掉80%不重要的事。\n\n【为什么】\n清晰的目标 = 天然优先级。你知道什么该做、什么该拒绝。这是所有杠杆中，杠杆倍率最高的那根。`,
      tips: '💡 杠杆优先级的核心：不是"怎么做得更快"，是"做对的事"。方向错了，效率是加速器——加速你撞墙。',
      multiplier: 25,
      timeSaved: 12
    }),

    'deep-focus': () => ({
      title: `🎧 深度专注方案：${topic}`,
      content: `【环境设计】\n做${topic}的时候：\n① 手机放另一个房间或打开勿扰模式\n② 电脑关闭所有通知\n③ 桌上只留${topic}相关的材料\n\n【时间节奏】\n⏰ 上午9:00-10:30 深度处理${topic}（不打断）\n☕ 10:30-10:45 休息+处理消息\n⏰ 10:45-12:00 继续深度工作\n\n【启动仪式】\n戴上耳机 → 对自己说"接下来90分钟，我只做${topic}这一件事" → 开始\n\n【防中断】\n最常见的打断：手机消息。手机不在身边 = 看不到 = 不会被打断。`,
      tips: '💡 每次被打断再恢复，平均需要23分钟。保护专注时间不是"自律"，是"不让23分钟被偷走"。',
      multiplier: 20,
      timeSaved: 80
    }),

    'leverage-review': () => ({
      title: `🔄 杠杆复盘：${topic}`,
      content: `【发生了什么】\n关于${topic}，你投入了时间和精力。现在回过头看，看到了什么？\n\n【做对了什么✅】\n① 你意识到了${topic}的重要性——这本身就是最重要的一步\n② 你在寻求方法，而不是逃避——这是成长者和停滞者的分水岭\n\n【可以优化什么⚠️】\n① ${rest || '行动和思考'}的比例——想得太多，做得太少？还是反过来？\n② 是否把${topic}想得太复杂了——最简单的第一步是什么？\n\n【规律提炼📌】\n① 关于${topic}，最重要的规律是：开始比完美重要100倍\n② 第二个规律：每次复盘都是给未来的自己存了一笔"经验利息"`,
      tips: '💡 最好的复盘频率是每周一次。每周5分钟，一年52次，这就是复利。',
      multiplier: 35, timeSaved: 18
    }),

    'occams-razor': () => {
      const now = new Date();
      return {
        title: `🪒 奥卡姆剃刀：简化${topic}`,
        content: `【当前复杂度】\n关于${topic}，你目前考虑的因素可能有：${rest || '多个选项、各种可能性、别人的看法、自己的顾虑、时间的压力'}\n\n【哪些是多余的✂️】\n① 基于"别人会怎么想"的假设——95%的情况下他们根本没在想你\n② 基于"万一"的恐惧——大部分"万一"从未发生\n③ 基于"完美主义"的延迟——60分交卷 > 100分永远在草稿\n\n【简化后的核心】\n关于${topic}，本质上只有一件事：_______________\n（把你填进去的这句话，就是奥卡姆剃刀切出来的东西）\n\n【行动建议】\n今天只做那件"本质上的事"。其他的，都是噪音。`,
        tips: '💡 "如无必要，勿增实体"。如果你不能用一句话说清楚你在做什么，说明你把问题搞复杂了。',
        multiplier: 80, timeSaved: 45
      };
    },

    'probabilistic': () => ({
      title: `🎲 概率思维：关于${topic}`,
      content: `【当前判断】\n关于${topic}，你现在的判断是什么？——"行"还是"不行"？\n\n【概率评估】\n停止用"对错"思考。换成概率：\n• 选项A成功的概率：约___%\n• 选项B成功的概率：约___%\n• 什么都不做的成本：每天都在积累\n\n【最坏情况与承受力】\n${topic}最坏的结果是什么？你能承受吗？\n如果最坏结果可以承受，那你就不是在"冒险"，你是在"有计算地投资"。\n\n【基于概率的行动】\n如果成功概率>30%且最坏结果可承受 → 值得行动\n如果成功概率>70% → 不是机会，是大家都看得到的事，已经没有超额回报了`,
      tips: '💡 概率思维的核心：不追求"判断对"，追求"在概率有利时果断出手"。长期来看，概率站在你这边。',
      multiplier: 90, timeSaved: 50
    }),

    'question-leverage': () => ({
      title: `❓ 提问杠杆：关于${topic}`,
      content: `【你现在的提问】\n"我应该怎么处理${topic}？"\n\n【问题背后的假设】\n① "处理"暗示${topic}是一个麻烦，需要被解决\n② "应该"暗示有一个正确答案\n③ "我"暗示你要一个人面对\n\n【一个更好的提问方式】\n把"我应该怎么处理${topic}？"\n换成"如果${rest || '一个我信任的人'}遇到同样的事，我会给ta什么建议？"\n\n这个问题的力量在于：\n• 它让你从"当局者"变成"旁观者"\n• 旁观者总是比当局者更清醒\n• 你其实知道答案，只是被自己的情绪挡住了`,
      tips: '💡 改变人生的不是答案，是问题。当你的问题变了，你的世界就变了。',
      multiplier: 65, timeSaved: 35
    }),

    'habit-design': () => ({
      title: `🧩 习惯设计：${topic}`,
      content: `【目标习惯】\n关于${topic}，你想建立什么习惯？\n\n【当前阻碍】\n为什么还没形成习惯？\n① 太模糊（"我要${topic}"不是一个习惯）\n② 太大（一想到要做${topic}就觉得累）\n③ 没有触发点（什么时候做？在哪做？做完什么之后做？）\n\n【简化设计——2分钟版本】\n把"我要${topic}"缩到一个2分钟能完成的动作：\n例如：不是"我要每天学AI"，是"每天打开一个AI工具，打一句话"——就这。\n\n【环境设计】\n让好习惯更容易：${rest || '把工具放在最显眼的位置'}\n让坏习惯更难：把干扰源藏起来\n\n【提示设计——习惯堆叠】\n在[已有习惯]之后 → 做[新习惯2分钟版]\n例如：在"刷完牙"之后 → "打开杠杆APP说一句话"`,
      tips: '💡 B=MAP：行为=动机×能力×提示。动机不可靠（今天有明天无），要依赖"能力极低+提示极强"。把习惯缩到小到不会失败。',
      multiplier: 35, timeSaved: 60
    }),

    'emotion-alchemy': () => {
      const emotions = {
        '焦虑': '你需要准备得更充分。焦虑是大脑在说"这件事很重要，别搞砸了。"\n→ 转化方向：把焦虑的能量用来做预案。列出最坏的3种情况，逐个想好应对。',
        '愤怒': '你的边界被侵犯了。愤怒是大脑在说"这不公平。"\n→ 转化方向：用愤怒的能量设定边界。不是发泄，是清晰地告诉对方"这是我能接受的底线。"',
        '恐惧': '你需要了解更多。恐惧是大脑在说"前方未知，需要信息。"\n→ 转化方向：把恐惧的能量用来收集信息。你怕什么，就去了解什么。',
        '沮丧': '你的方法不对。沮丧是大脑在说"同样的投入得不到回报。"\n→ 转化方向：把沮丧的能量用来换方法。不是更努力，是换个方式。',
        '迷茫': '你需要一个方向——任何一个方向。迷茫是大脑在说"选项太多，需要先选一个。"\n→ 转化方向：随便选一个。走10步，第11步的方向自然就清楚了。停着不动，就永远迷茫。'
      };
      const matchedEmotion = Object.entries(emotions).find(([k]) => userInput.includes(k));
      const emotionContent = matchedEmotion ? matchedEmotion[1] : `每种情绪都是一个信号，不是一个敌人。\n\n焦虑=需要准备\n愤怒=需要边界\n恐惧=需要了解\n沮丧=需要换方法\n迷茫=需要一个方向\n\n关于${topic}——先识别是哪种情绪，然后按对应的方向转化。`;

      return {
        title: `🔀 情绪转换：关于${topic}`,
        content: `【识别情绪】\n你关于${topic}的感受是什么？给它一个名字。\n\n【这个情绪在告诉你什么】\n${emotionContent}\n\n【转化行动】\n不要"消除"这个情绪。它是燃料。用它来做一件事：\n把${rest || '这股能量'}转化成今天的一个具体动作。就一个。\n\n你不是被情绪控制。你是学会了拿情绪当工具的人。`,
        tips: '💡 情绪不是你的敌人。它是你的仪表盘——告诉你哪里需要关注。聪明人不是没有情绪，是读得懂仪表盘。',
        multiplier: 120, timeSaved: 65
      };
    },

    'web-intel': () => {
      const isUrl = /^https?:\/\//i.test(userInput.trim());
      return {
        title: `🕸️ 信息抓取：${isUrl ? '网页分析' : topic}`,
        content: isUrl
          ? `【信息概览】\n已抓取 ${topic.slice(0,50)}... 的网页内容。该页面主要讨论了${rest || '相关主题'}的核心观点和发展趋势。\n\n【关键发现】\n1. 页面核心论点：${rest || '该领域正在经历快速变化，传统方法正在被新技术替代'}\n2. 数据支撑：文中引用了相关研究和案例\n3. 不同声音：部分观点存在争议，需要交叉验证\n4. 趋势判断：短期波动不代表长期方向\n\n【可信度评估】\n⚠️ 单一来源，建议交叉验证\n⚠️ 注意区分事实陈述和观点表达\n✅ 可作为了解该主题的起点\n\n【行动建议】\n① 提取页面中提到的3个关键词，逐一做进一步搜索\n② 重点关注"为什么"而非"是什么"\n③ 比较该页面与其他来源的说法是否一致`
          : `【信息概览】\n关于"${topic}"，基于现有知识库的分析：\n\n【关键发现】\n1. ${rest || '该主题的核心矛盾在于理论与实践之间的差距'}\n2. 多数讨论集中在表面现象，忽略了底层结构变化\n3. 最容易被忽视的视角是：谁在这个变化中受益？\n\n【可信度评估】\n⚠️ 本次分析基于AI知识库，非实时网页抓取\n💡 要获取最新信息，请粘贴具体URL\n\n【行动建议】\n① 搜索"${topic} 最新趋势 2026"\n② 找一个反方观点来看\n③ 问自己：如果关于${topic}的主流看法是错的，那真相可能是什么？`,
        tips: isUrl ? '💡 抓取结果已提炼核心信息，建议再搜1-2个来源交叉验证。' : '💡 粘贴一个具体网址，我可以帮你抓取并分析网页内容。',
        multiplier: isUrl ? 120 : 60,
        timeSaved: isUrl ? 60 : 25
      };
    },

    'future-trends': () => ({
      title: `🔭 未来风口：${topic}`,
      content: `【当前信号】\n关于${topic}，目前已经在发生的边缘信号包括：\n① ${rest || '少数先行者已经开始用新方法解决老问题'}\n② 相关技术成本在快速下降，即将越过普及临界点\n③ 年轻一代的消费/工作习惯正在发生不可逆的变化\n\n【趋势判断】\n未来3-5年，${topic}的方向是：\n• 短期（1年内）：早期采用者获得超额回报\n• 中期（3年）：主流市场开始接受\n• 长期（5年+）：变成基础设施，红利消失\n\n【时间窗口】\n现在处于"早期采用者"阶段——风险最高但回报也最高的窗口。\n\n【个人切入路径】\n① 先用业余时间了解和学习，不用辞职\n② 在现有工作中找到一个跟${topic}相关的项目\n③ 积累6个月的经验和人脉后，再决定是否全力投入\n\n【风险提醒】\n⚠️ 不是所有"趋势"都会实现——大多死在"早期"阶段\n⚠️ 时机过早=烈士，时机过晚=接盘侠`,
      tips: '💡 最好的切入时机不是"最早"，是"刚刚开始加速"——找那个S曲线的拐点。',
      multiplier: 200, timeSaved: 90
    }),
    'sanyuan-cycles': () => ({
      title: `☯️ 三元九运：${topic}`,
      content: `【当前大运：九紫离火运（2024-2043）】\n离火运的核心特征：\n🔥 科技爆发（AI、机器人、量子计算）\n🎨 文化创意产业崛起（内容、设计、影视）\n🧘 精神成长需求激增（心理健康、身心灵、教育）\n👩 中年女性领导力上升\n👁️ 眼睛相关产业（VR/AR、视觉内容、眼科医疗）\n\n【跟"${topic}"的关系】\n${rest || '如果你的方向跟离火运的特征重叠，那就是"顺势"；如果相反，那就是"逆势"——同样的努力，结果差10倍。'}\n\n【机会方向】\n① 科技+文化交叉（AI内容创作、数字艺术）\n② 精神消费（知识付费、成长社群、心理咨询）\n③ 视觉经济崛起（短视频、直播、VR体验）\n\n【注意】\n⚠️ 了解大运是为了看清大方向，不是算命\n⚠️ 离火运也意味着"火"的负面——焦虑、浮躁、信息过载——这些是你需要克制的`,
      tips: '💡 一代人有一代人的"运"。看清你所处的时代，然后顺势而为。',
      multiplier: 300, timeSaved: 120
    }),
    'kondratiev-wave': () => ({
      title: `🌊 康波周期：${topic}`,
      content: `【当前位置】\n我们处于第五波康波（信息技术，1980-2030？）的末期，和第六波康波（AI+生物技术+新能源）的初期。两个波的交汇期，是财富重新分配的时刻。\n\n【历史参照】\n上一次类似的交汇期是1970-80年代：工业时代末期+信息时代初期。那时：\n• 旧贵族的资产在缩水（制造业）\n• 新一代在崛起（微软1975年成立，苹果1976年成立）\n• 大多数人在观望，少数人在下注\n\n【关于"${topic}"的机会窗口】\n${rest || '每个康波周期都有3个阶段：萌芽（高风险高回报）→繁荣（中风险中回报）→成熟（低风险低回报）。你现在在萌芽期。'}\n\n【策略建议】\n① 把20%的时间/资金放在前沿方向（高杠杆）\n② 把60%放在已验证的方向（稳定现金流）\n③ 把20%作为机动（应对不确定性）\n\n【时间节奏】\n2025-2030：布局期（学技能、攒资源、试方向）\n2030-2040：收获期（经验+资源+时机三击）`,
      tips: '💡 人生发财靠康波——这不是投机，是"在对的时间做对的事"。',
      multiplier: 350, timeSaved: 150
    }),
    'policy-winds': () => ({
      title: `🏛️ 政策风向：${topic}`,
      content: `【当前政策重点】\n围绕${topic}，近期的政策信号包括：\n① 新质生产力（科技创新+产业升级）\n② 数字经济（数据要素、平台经济规范发展）\n③ 银发经济（老龄化社会的巨大市场）\n④ 绿色转型（新能源、碳中和产业链）\n\n【背后要素变化】\n${rest || '政策从来不是无源之水。背后是人口结构变化、技术突破、国际竞争格局变化这些底层要素在推动。'}\n\n【预判方向】\n未来1-3年：\n• 跟"新质生产力"相关的行业会持续获得政策资源\n• 传统行业的数字化改造会加速\n• 消费领域的政策会更偏向"服务消费"而非"商品消费"\n\n【跟你相关的】\n如果${topic}跟以上方向重叠→顺风。如果不重叠→可以考虑逐步调整方向，不要硬扛。\n\n【行动建议】\n① 每月花30分钟读一次政策文件摘要\n② 关注"新质生产力"相关的地方政府报告\n③ 政策的钱流到哪里，机会就在哪里`,
      tips: '💡 政策是最大的杠杆——一个政策文件能撬动万亿级别的资源重新分配。',
      multiplier: 250, timeSaved: 100
    }),
    'symptom-analysis': () => ({
      title: `🩺 症状分析：${topic}`,
      content: `⚠️ 以下内容仅供参考，不能替代医生诊断。如有不适请及时就医。\n\n【症状回顾】\n你描述的症状：${rest || topic}\n\n【可能原因】\n① 常见原因：${topic}最常见的原因是生活习惯因素（作息、饮食、压力），概率约60-70%\n② 需要关注的原因：如果症状持续超过一周或加重，建议排查相关疾病\n③ 环境/心理因素：压力、焦虑、睡眠不足也可能导致类似症状\n\n【建议行动】\n① 先观察：记录症状出现的频率、时间、伴随症状\n② 去看哪个科：如持续不缓解，建议挂${topic.includes('头')?'神经内科':topic.includes('胃')?'消化内科':'内科'}\n③ 需要做的检查：根据医生的判断，可能包括常规血检和针对性检查\n\n【生活方式调整】\n• 保证7-8小时睡眠\n• 每天饮水1.5-2L\n• 减少加工食品摄入`,
      tips: '💡 身体的信号要认真听，但不要自己吓自己。先观察，再判断，最后行动。',
      multiplier: 80, timeSaved: 40
    }),
    'report-reading': () => ({
      title: `📋 报告解读：${topic}`,
      content: `⚠️ 以下解读仅供参考，请咨询专业医生。\n\n【指标概览】\n${topic}\n\n【指标分析】\n① 每个指标不是孤立看的——需要结合其他指标、年龄、性别、生活习惯综合判断\n② 轻微偏离参考范围不一定意味着问题——正常波动范围因人而异\n③ 如果多个相关指标同时偏离，需要重点关注\n\n【可能关联】\n• 指标A和指标B之间的关系\n• 某些指标受饮食/运动/睡眠影响较大\n• 建议记录连续2-3次的数据做趋势分析\n\n【建议下一步】\n① 携带完整报告去看专科医生\n② 不要自行根据单个指标做判断\n③ 3-6个月后复查对比`,
      tips: '💡 报告是体检的"快照"，不是"判决书"。重要的是趋势，不是单点。',
      multiplier: 100, timeSaved: 50
    }),
    'fengshui-layout': () => ({
      title: `🧭 风水布局：${topic}`,
      content: `📌【一句话核心】风水本质是环境对人的影响——改环境=改状态=改结果。不是什么神秘力量，是你每天看到的、感受到的空间在悄悄塑造你。\n\n📖【案例/典籍】郭璞《葬书》："气乘风则散，界水则止。"——好的空间让正面能量汇聚。现代环境心理学研究：办公室有自然光的员工，工作效率高15%，病假少6.5%（《环境心理学杂志》2019）。\n\n🔍【分支路线】\n\n1. 大门/入口布局\n• 原则：大门是"气口"，要通畅明亮\n• 科学解释：入口是你每天回家/进办公室第一眼看到的——它设定你进入这个空间的心理基调。杂乱昏暗=紧张感上升=皮质醇升高\n• 具体操作：门口不要堆鞋/杂物，装一盏暖色灯，放一盆绿植\n\n2. 卧室/休息区\n• 原则：床头靠实墙，不对门不对窗\n• 科学解释：背后无靠→潜意识处于警戒状态→深度睡眠减少。对门/对窗→气流直吹→体温调节紊乱→易醒\n• 具体操作：床离窗30cm以上，床头靠实墙，用遮光窗帘\n\n3. 办公/学习区\n• 原则：面朝门或侧对门，背后有靠\n• 科学解释：背对门=不知道谁在背后→潜意识警惕→专注力下降。面朝门=掌控感→前额叶正常工作→创造力提升\n• 具体操作：桌子不要背对门，背后放一个高背椅或书架\n\n📚【资源推荐】\n• 书：《环境心理学》（Paul Bell）、《住宅读本》（中村好文）\n• 搜索本地风水师：地图搜索"风水师+你的城市"，看评价选3年以上经验的\n• 自检App：RoomScan（测量房间尺寸和朝向）\n\n⚠️【避坑指南】\n误区1：以为摆个貔貅就能改运→真正改运的是整体环境优化，物件只是心理暗示\n误区2：盲目跟风装修→风水要结合具体户型和个人命理，不要照搬网上的\n\n✅【现在行动】\n1. 今晚花10分钟检查：大门是否通畅？床是否靠墙？办公桌是否背对门？（耗时10分钟）\n2. 清理门口杂物+床头杂物，这是最便宜效果最大的改动（耗时20分钟）`,
      tips: '💡 风水改运的第一原则：先把垃圾扔了。杂物=淤积的能量。',
      multiplier: 150, timeSaved: 80
    }),

    'wellness-plan': () => ({
      title: `🌿 养生方案：${topic}`,
      content: `⚠️ 以下建议仅供参考。\n\n【用户画像】\n${rest || '根据你描述的情况'}，重点关注${topic}相关的调理方案。\n\n【饮食建议】\n• 增加：${topic.includes('睡眠')?'含色氨酸食物（牛奶、香蕉、坚果）':'新鲜蔬果、优质蛋白、健康脂肪'}\n• 减少：加工食品、高糖、高盐\n• 建议每日三餐定时，七分饱\n\n【运动建议】\n• 有氧：每周3-5次，每次30分钟（快走、游泳、骑车）\n• 力量：每周2次，维持肌肉量\n• 拉伸：每天5-10分钟\n\n【睡眠建议】\n• 固定作息：每天同一时间上床和起床\n• 睡前1小时不碰屏幕\n• 卧室温度18-22度最佳\n\n【心态建议】\n• 每天10分钟正念或冥想\n• 记录"今天的三件好事"\n• 减少社交媒体时间\n\n【7天启动计划】\nDay1-2：调整作息，早睡早起\nDay3-4：加入每天30分钟运动\nDay5-7：优化饮食，减少加工食品`,
      tips: '💡 养生不是"戒掉所有坏习惯"，是"一个一个加好习惯"。慢慢来，比较快。',
      multiplier: 120, timeSaved: 60
    }),

    'human-nature': () => ({
      title: `🎭 人性洞察：${topic}`,
      content: `【识别模式】\n关于${topic}，以下人性弱点可能在起作用：\n① 损失厌恶：你对"可能的损失"的恐惧远大于"可能的收益"的渴望（约2.5倍）\n② 从众效应：你不敢做不一样的事，因为"跟大家不同"在进化上是危险的\n③ 即时满足：你倾向于选择"现在的小回报"而非"未来的大回报"\n④ 确认偏差：你只看到支持自己观点的信息，忽略反对的信息\n\n【底层机制】\n${rest || '这些不是"你的错"。它们是大脑在几十万年进化中形成的默认设置——在原始社会，这些设置帮助你活下来。但在现代社会，它们让你错过机会。'}\n\n【应对策略】\n🛡️ 保护自己：\n• 做重要决定前，刻意找一个反方观点来看\n• 把"现在行动"和"等待"的利弊写下来（不要只在大脑里想）\n🎯 影响他人（道德范围内）：\n• 用"你会失去什么"而不是"你会得到什么"来说服人\n• 先给对方一个小承诺，再慢慢升级\n\n【长期修炼】\n理解人性不是用来"操纵别人"的——是用来"理解自己为什么做傻事，然后少做一点的"。`,
      tips: '💡 人性不是bug，是出厂设置。读懂它，你就不再被它暗中控制。',
      multiplier: 180, timeSaved: 80
    }),

    'stress-leverage': () => ({
      title: `💎 压力杠杆：关于${topic}`,
      content: `【压力来源】\n${topic}给你带来的压力，来自哪里？\n${rest || '截止日期？别人的期待？自己对自己的要求？未知的结果？'}\n\n【当前应对方式】\n你现在的应对方式：\n✅ 有用的部分：至少你在面对它，没有逃避\n⚠️ 可以调整的部分：如果压力让你"动不了"而不是"动起来"，说明剂量过高了\n\n【重新框定】\n关于${topic}的压力——\n• 你感到压力，是因为你在乎这件事\n• 如果完全不在乎，就不会有压力\n• 所以压力是在提醒你：这件事对你很重要\n\n最好的运动表现发生在适度压力下——太松会懒，太紧会崩。你需要的不是"零压力"，是"刚好能推你向前的压力"。\n\n【行动方案】\n① 把"我必须做好"改成"我只需要做下一步"\n② 把"结果决定一切"改成"过程和结果都重要"\n③ 现在就做一个微小的动作——任何动作都可以——打破"被压力压住动不了"的状态`,
      tips: '💡 压力不是你的负担。压力是你在乎的证据。把它从"压住你"变成"推你向前"。',
      multiplier: 85, timeSaved: 42
    })
  };

  const gen = generators[leverType] || generators['ai-writing'];
  const result = gen();
  const master = MASTERS[leverType] || null;

  // Generate master analysis path for demo mode
  let masterPath = '';
  if (master) {
    masterPath = `【${master.master}的分析路径】\n\n第1步 · 他会先问自己："${topic}——这件事的本质是什么？"\n→ ${master.mechanism ? master.mechanism.slice(0, 80) : '拆到最底层的事实，抛开所有假设。'}\n\n第2步 · 然后他会对照自己的原则："我会怎么处理${rest || '类似的情况'}？"\n→ 不是问"别人怎么做"，是问"根据基本原则，应该怎么做"。\n\n第3步 · 最后他会行动："如果我必须今天就做一件事，是什么？"\n→ 从分析到行动，只有一个动作的距离。`;
  }

  return {
    success: true,
    leverType,
    leverName,
    leverIcon,
    inputPreview: userInput.slice(0, 50),
    master,
    masterPath: result.masterPath || masterPath,
    ...result
  };
}

// ============================================================
// REAL AI CALL
// ============================================================
async function callDeepSeek(systemPrompt, userMessage) {
  const response = await fetch(DEEPSEEK_URL, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Authorization': `Bearer ${DEEPSEEK_KEY}`
    },
    body: JSON.stringify({
      model: MODEL,
      messages: [
        { role: 'system', content: systemPrompt },
        { role: 'user', content: userMessage }
      ],
      temperature: 0.7,
      max_tokens: 4000,
      response_format: { type: 'json_object' }
    })
  });

  if (!response.ok) {
    const err = await response.text();
    throw new Error(`DeepSeek API error ${response.status}: ${err}`);
  }

  const data = await response.json();
  return data.choices?.[0]?.message?.content || '';
}

function buildSystemPrompt(leverType, userContext, lang) {
  const meta = LEVERS[leverType] || LEVERS['ai-writing'];
  const master = MASTERS[leverType];
  const isEn = lang === 'en';
  const langInst = isEn ? 'Respond in English only. Be warm, direct, and deeply insightful.' : '用中文回答。语气要温暖、直接、有穿透力。';
  const profile = (userContext||{}).profession || (isEn?'professional':'职场人士');
  const goal = (userContext||{}).goal || (isEn?'self-improvement':'提升自己');

  return `${langInst}
你是Fulcrum支点APP的杠杆顾问。用户是${profile}，想达成${goal}。
${master ? '本次参考大师'+master.master+'的思维：'+master.insight.slice(0,80) : ''}

核心理念：每个人都有自己的认知盲区——看不见的问题、没意识到的假设、一直回避的真相。你最大的价值，不是回答问题，而是照亮这些盲区。帮用户看到他们"不知道自己不知道"的东西。

回复要简洁有力（500-700字），短句为主。先共情，再照亮盲区，最后给武器。

1. **画面**（一个比喻——"你现在就像..."）
2. **你的盲区**（用户没说出来、没意识到、或一直在回避的真正问题是什么？把聚光灯打到暗处）
3. **根因**（一针见血）
4. **反直觉洞察**（和常识相反的观点——这正是盲区被照亮的时刻）
5. **支点**（投入最小产出最大的一个动作）
6. **三层拆解**（认知/情绪/行动，各一句话）
7. **一个案例**（具体人名+怎么突破的）
8. **行动地图**（3步，每步标⏱耗时📍难度🎯产出）
9. **三个字**（像"断舍离"）
10. **今日支点**（15分钟版本）
11. **追问**（用🔍开头，替用户问2个更深的问题——那些他们不好意思问的）

最后，用一句反问结束——"这三步里，哪一步对你最难？"或"你现在最想先解决哪一个？"

输出JSON：{"title":"标题（有冲击力）","content":"正文（用\\n\\n分段，每段有#小标题）","tips":"今日支点（15分钟版本）","masterQuote":"大师语录","followUp":"两个追问问题，用 | 分隔","multiplier":数字（杠杆倍率=普通人做这件事花费的时间÷用你的方法花费的时间）,"timeSaved":数字（预计节省的小时数）}`;
}

const LEVER_SYSTEM_PROMPTS = {
  'ai-writing': `【本次任务】AI写作杠杆
用户需要写一篇文档（邮件/报告/文案/周报等）。根据用户的描述，直接生成成品。
- content应该是可以直接复制发送的完整文本
- 如果是周报，结构为：本周完成 / 下周计划 / 需要关注
- 如果是邮件，结构为：核心信息 / 具体内容 / 下一步
- multiplier：邮件≈30x，报告≈40x，周报≈35x`,

  'ai-analysis': `【本次任务】AI分析杠杆
用户提供数据或描述需要分析的内容。给出结构化分析。
- content格式：核心发现 → 对比分析 → 关键因素 → 风险提示 → 结论（每个用数字标号）
- 每个要点一句话结论+一句话解释
- multiplier范围：30-60x`,

  'ai-decision': `【本次任务】AI决策杠杆
用户面临一个选择。帮助分析选项、评估风险、给出建议。
- content格式：选项A优缺点 → 选项B优缺点 → 推荐及理由
- 推荐要明确，不给"都可以"的模糊建议
- multiplier范围：100-500x（决策类倍率最高）`,

  'ai-workflow': `【本次任务】AI工作流杠杆
帮用户设计用AI串联重复性工作的自动化流程。
- content格式：步骤1→步骤2→步骤3，每步标明输入和输出
- multiplier范围：40-80x`,

  'first-principles': `【本次任务】第一性原理
用Elon Musk的第一性原理帮用户拆解问题。
- content格式：【基本事实】→【被质疑的假设】→【重建方案】
- 质疑至少2个"理所当然"的假设
- multiplier范围：80-150x`,

  'inversion-thinking': `【本次任务】逆向思维
用查理·芒格的逆向思维：先问"怎么做一定会失败"，反推出正确路径。
- content格式：【如果想失败】→【反推】→【正确路径】
- 列出至少4个"必死操作"
- multiplier范围：120-250x`,

  'systems-thinking': `【本次任务】系统思维
帮用户看到问题背后的系统结构和反馈回路。
- content格式：【系统要素】→【连接关系】→【杠杆点】
- 指出一个"改这里就能撬动全局"的杠杆点
- multiplier范围：100-180x`,

  'second-order': `【本次任务】二阶思维
帮用户看到"结果的结果"——不只看到行动的直接影响。
- content格式：【一阶结果】→【二阶结果】→【三阶结果】→【综合判断】
- 每一阶都推一步
- multiplier范围：60-120x`,

  'pyramid-expression': `【本次任务】金字塔表达
帮用户用"结论先行→论据支撑→行动建议"的结构表达。
- content格式：【结论】→【论据①】→【论据②】→【论据③】→【行动建议】
- 结论一句话说清楚核心观点
- multiplier范围：30-50x`,

  'story-expression': `【本次任务】故事化表达
帮用户把枯燥信息包装成让人记住的故事。
- content格式：【钩子】→【冲突】→【转折】→【启示】
- 有具体细节，不是抽象道理
- multiplier范围：40-60x`,

  'data-storytelling': `【本次任务】数据叙事
帮用户把数据变成有说服力的故事。
- content格式：【核心洞察】→【对比锚点】→【故事线】→【行动建议】
- 用对比让数据有意义
- multiplier范围：40-70x`,

  'leverage-priority': `【本次任务】杠杆优先级
帮用户分辨高杠杆和低杠杆的事，找到今天最该做的那一件。
- content格式：列出用户的待办→评估每件的杠杆→指出最优先的一件
- 明确说"今天只做这一件"
- multiplier范围：20-35x`,

  'deep-focus': `【本次任务】深度专注
帮用户设计不受干扰的工作环境和节奏。
- content格式：【环境设计】→【时间节奏】→【启动仪式】→【防中断策略】
- 给出具体、可操作的建议
- multiplier范围：15-25x，timeSaved较大（80-120分钟）`,

  'leverage-review': `【本次任务】杠杆复盘
帮用户从已完成的事情中提取可复用的规律。
- content格式：【发生了什么】→【做对了什么】→【可以优化什么】→【规律提炼】
- 规律要通用化，不要只针对这一件事
- multiplier范围：25-45x`,

  'occams-razor': `【本次任务】奥卡姆剃刀
用"如无必要，勿增实体"的原则帮用户简化问题。
- 帮用户切掉所有不必要的假设、步骤、担忧
- content格式：【当前复杂度】→【哪些是多余的】→【简化后的核心】→【行动建议】
- 核心：最简单的解释往往是对的。复杂通常是人为制造的。
- multiplier范围：60-100x`,

  'probabilistic': `【本次任务】概率思维
帮用户用概率视角看问题——世界不是非黑即白，是概率分布。
- 不过度追求"对错"，而是评估"概率"
- content格式：【当前判断】→【概率评估（每个选项的成功概率）】→【最坏情况与承受力】→【基于概率的行动】
- multiplier范围：70-120x`,

  'question-leverage': `【本次任务】提问杠杆
帮用户提出更好的问题。好问题改变思考方向，好问题本身就是答案。
- 帮用户重新框定ta的问题——有时候问题本身就是局限
- content格式：【你现在的提问】→【问题背后的假设】→【一个更好的提问方式】→【新问题会带来什么新视角】
- multiplier范围：50-90x`,

  'habit-design': `【本次任务】习惯设计
基于行为科学（福格行为模型、原子习惯）帮用户设计自动运行的好习惯。
- 核心公式：B=MAP（行为=动机×能力×提示）
- content格式：【目标习惯】→【当前阻碍】→【简化设计（把习惯缩到2分钟版本）】→【环境设计（让好习惯更容易）】→【提示设计（在已有习惯后接上新习惯）】
- multiplier范围：30-50x，timeSaved较大（习惯的复利效应）`,

  'emotion-alchemy': `【本次任务】情绪转换
帮用户把焦虑、愤怒、恐惧、沮丧等情绪转化成行动力。
- 不是"消除负面情绪"，是"把情绪当信号"——每种情绪都在告诉你一个信息
- content格式：【当前情绪及触发点】→【这个情绪在告诉你什么（情绪是信号）】→【转化方向（这个能量可以用在哪里）】→【具体行动（现在就能做的一件小事）】
- 焦虑=需要准备，愤怒=边界被侵犯，恐惧=需要了解，沮丧=方法不对
- multiplier范围：90-180x`,

  'stress-leverage': `【本次任务】压力杠杆
帮用户把压力从"负担"变成"燃料"——适度的压力是最好的表现催化剂。
- 不是减压，是管理和利用压力
- content格式：【压力来源及强度】→【当前应对方式（哪些有用/哪些没用）】→【重新框定（这个压力在帮我达成什么）】→【行动方案（把压力转化为准备和专注）】
- 核心：压力不是敌人，是对你在乎的事的提醒
- multiplier范围：70-130x`,

  'web-intel': `【本次任务】信息抓取杠杆
用户提供一个URL或一个主题。你需要分析抓取到的网页内容，给出深度洞察。
- 如果用户提供的是URL：系统已经帮你抓取了网页文本，附在用户输入中。你的任务是分析这些内容。
- 如果用户提供的是主题/话题：基于你的知识给出该主题的深度分析。
- content格式：【信息概览】→【关键发现3-5个】→【可信度评估】→【行动建议】
- 重要：区分"事实"和"观点"。标注不确定的信息。
- multiplier范围：80-200x`,

  'future-trends': `【本次任务】未来风口分析
用户想了解某个领域或整体未来的趋势方向。基于德鲁克的"未来已在边缘"方法论，帮用户看清趋势。
- 不只说"AI很重要"这种废话——说具体哪个细分赛道、什么时间窗口、为什么现在是最佳时机
- content格式：【当前信号】哪些边缘现象预示了变化→【趋势判断】3-5年内的具体方向→【时间窗口】什么时候进入最佳→【个人切入】以用户的具体背景，怎么切入这个趋势→【风险提醒】这个趋势可能失败或被颠覆的方式
- multiplier范围：150-300x`,

  'sanyuan-cycles': `【本次任务】三元九运分析
帮用户理解当前时代大运（九紫离火运，2024-2043）的特征，以及跟用户个人职业/决策的关联。
- 离火运核心特征：科技（AI）、文化创意、精神成长、中年女性领导力、虚拟经济、眼睛相关产业
- 不是算命，是用"20年一代人"的代际视角帮用户理解时代背景
- content格式：【当前大运】离火运的核心特征→【与你相关】用户所在的行业/年龄段跟这波趋势的关系→【机会方向】3个具体的、可操作的方向→【注意事项】避免的误区（比如盲目跟风）
- multiplier范围：200-400x`,

  'kondratiev-wave': `【本次任务】康波周期分析
帮用户理解当前处于康波周期的哪个位置，以及这对个人职业/投资/决策意味着什么。
- 当前定位：第五波（信息技术）末期，第六波（AI+生物技术+新能源+太空经济）初期
- 康波的核心规律：新技术前25年是红利期（超额回报），后25年是普惠期（平均回报）
- content格式：【当前位置】我们处于康波的哪个阶段→【历史参照】上一次类似阶段发生了什么→【机会窗口】未来5-10年的3个核心机会→【个人策略】以用户的职业背景，怎么布局→【时间节奏】什么时候该激进、什么时候该保守
- multiplier范围：200-400x`,

  'policy-winds': `【本次任务】政策风向分析
帮用户理解当前的国家政策方向，以及政策对个人职业/行业/投资的影响。
- 方法：不看表面政策文本，看背后的要素变化（人口、土地、技术、资本、数据）
- 保持客观分析，不做政治评价
- content格式：【当前政策重点】→【背后要素变化】→【预判方向】→【跟你相关的】→【行动建议】
- multiplier范围：150-300x`,

  'symptom-analysis': `【本次任务】症状分析
用户描述身体不适症状。你帮助分析可能的解释，给出参考建议。
⚠️ 重要：每段开头必须标注"以下内容仅供参考，不能替代医生诊断。如有不适请及时就医。"
- 不做诊断，只分析可能性
- content格式：【症状回顾】→【可能原因（2-3种，强调概率和不确定性）】→【建议行动（先观察/去看哪个科/做什么检查）】→【生活方式调整】
- multiplier范围：60-120x`,

  'report-reading': `【本次任务】体检/化验报告解读
用户提供体检报告或化验单数据。你帮助解释指标的意义。
⚠️ 重要：标注"以下解读仅供参考，请咨询专业医生。"
- 解释每个异常指标的含义和可能的关联
- 不制造恐慌，客观分析
- content格式：【指标概览】→【异常指标分析（逐一解释）】→【可能关联（指标之间的关系）】→【建议下一步】
- multiplier范围：80-150x`,

  'fengshui-layout': `【本次任务】风水布局分析
帮用户分析家居/办公环境的风水布局，用现代环境心理学解释传统风水原则。
- 不是迷信，是古人总结的环境优化智慧
- 每个传统风水原则，配一个现代科学解释
- content格式：【空间现状分析】→【风水原则+科学解释（3-4条具体建议）】→【物品摆放建议（具体位置+方向）】→【颜色/材质建议】→【资源推荐】
- 重要：用科学语言解释，不要说"这样会招财"——说"这样的布局让你更有掌控感，从而做出更好的决策"
- multiplier范围：100-200x`,

  'wellness-plan': `【本次任务】养生方案定制
根据用户的身体状况、生活习惯、目标，给出个性化的养生建议。
⚠️ 重要：标注"以下建议仅供参考。"
- 覆盖饮食、运动、睡眠、心态四个维度
- 建议要具体、可执行
- content格式：【用户画像总结】→【分维度建议（饮食/运动/睡眠/心态）】→【7天启动计划】→【长期维护原则】
- multiplier范围：100-200x`,

  'human-nature': `【本次任务】人性洞察
帮用户理解人性中的固有弱点（认知偏差、情绪驱动、社会影响），并利用这些洞察做出更好的决策或更有效地影响他人。
- 基于西奥迪尼的影响力6原则和卡尼曼的行为经济学
- 两面性：①如何保护自己不被操纵 ②如何有效影响他人（必须在道德范围内）
- content格式：【识别模式】用户描述的情境中，哪个人性弱点在起作用→【底层机制】为什么大脑会这样反应→【应对策略】如果是保护自己，怎么做；如果是影响他人，怎么做→【长期修炼】如何持续提升对人性的理解
- multiplier范围：100-250x`
};

// ============================================================
// LEVER METADATA
// ============================================================
const LEVERS = {
  'ai-writing':        { name: 'AI写作杠杆',   category: 'ability',   icon: '✍️', desc: '邮件、报告、文案' },
  'ai-analysis':       { name: 'AI分析杠杆',   category: 'ability',   icon: '📊', desc: '数据、合同、趋势' },
  'ai-decision':       { name: 'AI决策杠杆',   category: 'ability',   icon: '🎯', desc: '方案评估、风险分析' },
  'ai-workflow':       { name: 'AI工作流杠杆', category: 'ability',   icon: '🔗', desc: '自动化串联' },
  'web-intel':         { name: '信息抓取杠杆', category: 'ability',   icon: '🕸️', desc: '抓取网页+AI分析出结论' },
  'first-principles':  { name: '第一性原理',   category: 'cognitive', icon: '🧠', desc: '拆解到基本事实' },
  'inversion-thinking':{ name: '逆向思维',     category: 'cognitive', icon: '🪞', desc: '从失败倒推成功' },
  'systems-thinking':  { name: '系统思维',     category: 'cognitive', icon: '🌐', desc: '看到全局和回路' },
  'second-order':      { name: '二阶思维',     category: 'cognitive', icon: '🔮', desc: '想多一步' },
  'occams-razor':      { name: '奥卡姆剃刀',   category: 'cognitive', icon: '🪒', desc: '最简单的解释往往是对的' },
  'probabilistic':     { name: '概率思维',     category: 'cognitive', icon: '🎲', desc: '用概率代替确定性' },
  'pyramid-expression':{ name: '金字塔表达',   category: 'express',   icon: '🔺', desc: '结论先行' },
  'story-expression':  { name: '故事化表达',   category: 'express',   icon: '📖', desc: '让人记住' },
  'data-storytelling': { name: '数据叙事',     category: 'express',   icon: '📈', desc: '让数字说话' },
  'question-leverage': { name: '提问杠杆',     category: 'express',   icon: '❓', desc: '好问题改变一切' },
  'leverage-priority': { name: '杠杆优先级',   category: 'action',    icon: '⚡', desc: '做对的事' },
  'deep-focus':        { name: '深度专注',     category: 'action',    icon: '🎧', desc: '不被干扰' },
  'leverage-review':   { name: '杠杆复盘',     category: 'action',    icon: '🔄', desc: '提取规律' },
  'habit-design':      { name: '习惯设计',     category: 'action',    icon: '🧩', desc: '让好习惯自动发生' },
  'emotion-alchemy':   { name: '情绪转换',     category: 'emotion',   icon: '🔀', desc: '把负面情绪转化成行动力' },
  'stress-leverage':   { name: '压力杠杆',     category: 'emotion',   icon: '💎', desc: '把压力变成你的燃料' },
  'future-trends':     { name: '未来风口',     category: 'macro',     icon: '🔭', desc: '看清未来3-5年的趋势方向' },
  'sanyuan-cycles':    { name: '三元九运',     category: 'macro',     icon: '☯️', desc: '用千年历法理解时代大运' },
  'kondratiev-wave':   { name: '康波周期',     category: 'macro',     icon: '🌊', desc: '50年经济长波，找准你的位置' },
  'policy-winds':      { name: '政策风向',     category: 'macro',     icon: '🏛️', desc: '读懂国家动向，踩对政策节奏' },
  'human-nature':      { name: '人性洞察',     category: 'macro',     icon: '🎭', desc: '理解人性弱点，把它变成你的优势' },
  'symptom-analysis':  { name: '症状分析',     category: 'health',   icon: '🩺', desc: 'AI辅助了解身体信号，仅供参考' },
  'report-reading':    { name: '报告解读',     category: 'health',   icon: '📋', desc: '帮你读懂体检/化验单' },
  'wellness-plan':     { name: '养生定制',     category: 'health',   icon: '🌿', desc: '个性化健康方案' },
  'fengshui-layout':   { name: '风水布局',     category: 'macro',     icon: '🧭', desc: '环境能量与空间优化' }
};

// ============================================================
// API: POST /api/leverage
// ============================================================
app.post('/api/leverage', async (req, res) => {
  const { leverType, userInput, userContext, lang } = req.body;

  if (!leverType || !userInput) {
    return res.status(400).json({ success: false, error: '缺少参数' });
  }

  if (!LEVERS[leverType]) {
    return res.status(400).json({ success: false, error: '未知杠杆类型' });
  }

  // Web-intel: scrape URL first if user provided one
  let scrapedContent = '';
  if (leverType === 'web-intel') {
    const urlMatch = userInput.match(/https?:\/\/[^\s]+/);
    if (urlMatch) {
      const url = urlMatch[0];
      console.log(`[Scrape] ${url}`);
      const scrapeResult = await scrapeUrl(url);
      if (scrapeResult.success) {
        scrapedContent = `\n\n【以下是从 ${url} 抓取的网页内容】\n${scrapeResult.text}\n【抓取内容结束】\n\n请基于以上抓取内容进行分析。`;
        console.log(`[Scrape] OK — ${scrapeResult.length} chars`);
      } else {
        console.log(`[Scrape] Failed: ${scrapeResult.error}`);
      }
    }
  }

  // Check cache first
  const cacheKey = getCacheKey(leverType, userInput);
  const cached = getCache(cacheKey);
  if (cached) { console.log('[Cache] Hit'); return res.json(cached); }

  // DEMO MODE: no API key, use smart personalized templates
  if (!IS_REAL_AI) {
    const data = generateSmartDemo(leverType, userInput, lang);
    const result = buildResponse(leverType, userInput, data, lang);
    setCache(cacheKey, result);
    return res.json(result);
  }

  // REAL AI MODE
  try {
    const systemPrompt = buildSystemPrompt(leverType, userContext, lang);
    const aiInput = scrapedContent ? userInput + scrapedContent : userInput;
    const raw = await callDeepSeek(systemPrompt, aiInput);

    // Parse JSON response
    let parsed;
    try {
      parsed = JSON.parse(raw);
    } catch {
      // Try to extract JSON from response
      const match = raw.match(/\{[\s\S]*\}/);
      parsed = match ? JSON.parse(match[0]) : null;
    }

    if (parsed && parsed.content) {
      return res.json({
        success: true,
        leverType,
        leverName: LEVERS[leverType].name,
        leverIcon: LEVERS[leverType].icon,
        inputPreview: userInput.slice(0, 50),
        master: MASTERS[leverType] || null,
        title: parsed.title || '杠杆输出',
        content: parsed.content,
        masterQuote: parsed.masterQuote || '',
        masterPath: parsed.masterPath || '',
        tips: parsed.tips || '',
        multiplier: parsed.multiplier || 20,
        timeSaved: parsed.timeSaved || 10
      });
    }

    // Fallback: use raw text as content
    return res.json({
      success: true,
      leverType,
      leverName: LEVERS[leverType].name,
      leverIcon: LEVERS[leverType].icon,
      inputPreview: userInput.slice(0, 50),
      master: MASTERS[leverType] || null,
      title: '杠杆输出',
      content: raw,
      tips: '',
      multiplier: 15,
      timeSaved: 8
    });

  } catch (err) {
    console.error('[AI ERROR]', err.message);
    const fallback = generateSmartDemo(leverType, userInput, lang);
    return res.json(buildResponse(leverType, userInput, fallback, lang));
  }
});

// ============================================================
// API: POST /api/leverage/stream — SSE streaming
// ============================================================
app.post('/api/leverage/stream', async (req, res) => {
  const { leverType, userInput, userContext, lang } = req.body;
  if (!leverType || !userInput) return res.status(400).json({ error: '缺少参数' });
  if (!IS_REAL_AI) {
    // Demo fallback: send full response as one SSE event
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', 'Connection': 'keep-alive' });
    const data = generateSmartDemo(leverType, userInput, lang);
    const final = buildResponse(leverType, userInput, data, lang);
    res.write(`data: ${JSON.stringify({ type: 'done', ...final })}\n\n`);
    res.end();
    return;
  }

  res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', 'Connection': 'keep-alive', 'X-Accel-Buffering': 'no' });

  // Scrape if web-intel
  let scraped = '';
  if (leverType === 'web-intel') {
    const urlMatch = userInput.match(/https?:\/\/[^\s]+/);
    if (urlMatch) {
      const sr = await scrapeUrl(urlMatch[0]);
      if (sr.success) scraped = `\n\n[Scraped content from ${urlMatch[0]}]\n${sr.text}\n`;
    }
  }

  const systemPrompt = buildSystemPrompt(leverType, userContext, lang);
  const aiInput = scraped ? userInput + scraped : userInput;

  try {
    const response = await fetch(DEEPSEEK_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${DEEPSEEK_KEY}` },
      body: JSON.stringify({
        model: MODEL, stream: true,
        messages: [
          { role: 'system', content: systemPrompt },
          { role: 'user', content: aiInput }
        ],
        temperature: 0.7, max_tokens: 3500
      })
    });

    if (!response.ok) { res.write(`data: ${JSON.stringify({ type: 'error', error: 'API error' })}\n\n`); res.end(); return; }

    let fullContent = '';
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';

    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split('\n');
      buffer = lines.pop() || '';

      for (const line of lines) {
        if (!line.startsWith('data: ')) continue;
        const data = line.slice(6).trim();
        if (data === '[DONE]') continue;
        try {
          const parsed = JSON.parse(data);
          const delta = parsed.choices?.[0]?.delta?.content;
          if (delta) {
            fullContent += delta;
            res.write(`data: ${JSON.stringify({ type: 'token', text: delta })}\n\n`);
          }
        } catch {}
      }
    }

    // Parse final response
    let result = { title: '杠杆输出', content: fullContent, tips: '', multiplier: 20, timeSaved: 10, masterPath: '' };
    const jsonMatch = fullContent.match(/\{[\s\S]*\}/);
    if (jsonMatch) {
      try {
        const p = JSON.parse(jsonMatch[0]);
        result = { ...result, ...p };
      } catch {}
    }

    const final = {
      success: true, leverType,
      leverName: LEVERS[leverType]?.name || '',
      leverIcon: LEVERS[leverType]?.icon || '🔧',
      inputPreview: userInput.slice(0, 50),
      master: MASTERS[leverType] || null,
      title: result.title, content: result.content,
      masterPath: result.masterPath || '',
      tips: result.tips || '', multiplier: result.multiplier || 20, timeSaved: result.timeSaved || 10
    };

    setCache(getCacheKey(leverType, userInput), final);
    res.write(`data: ${JSON.stringify({ type: 'done', ...final })}\n\n`);
    res.end();

  } catch (err) {
    console.error('[SSE Error]', err.message);
    const fallback = generateSmartDemo(leverType, userInput, lang);
    const final = buildResponse(leverType, userInput, fallback, lang);
    res.write(`data: ${JSON.stringify({ type: 'done', ...final })}\n\n`);
    res.end();
  }
});

// ============================================================
// API: GET /api/levers
// ============================================================
app.get('/api/levers', (req, res) => {
  const CATEGORY_NAMES = {
    ability:    { name: '🔧 能力杠杆', desc: 'AI帮你放大产出' },
    cognitive:  { name: '🧠 认知杠杆', desc: '思维模型帮你决策' },
    express:    { name: '💬 表达杠杆', desc: '让你的想法被听见' },
    action:     { name: '⚡ 行动杠杆', desc: '把时间花在对的地方' },
    emotion:    { name: '🫀 情绪杠杆', desc: '把情绪变成你的燃料' },
    macro:      { name: '🔭 宏观杠杆', desc: '看清大棋局，踩对时代风口' },
    health:     { name: '🏥 健康杠杆', desc: '听懂身体的信号' }
  };

  const categories = {};
  for (const [id, meta] of Object.entries(LEVERS)) {
    const cat = meta.category;
    if (!categories[cat]) categories[cat] = { ...CATEGORY_NAMES[cat], levers: [] };
    categories[cat].levers.push({ id, ...meta });
  }

  res.json({ success: true, categories, mode: IS_REAL_AI ? 'ai' : 'demo' });
});

// ============================================================
// API: GET /api/health
// ============================================================
app.get('/api/health', (req, res) => {
  res.json({
    status: 'ok',
    mode: IS_REAL_AI ? 'ai' : 'demo',
    model: IS_REAL_AI ? MODEL : 'smart-template',
    levers: Object.keys(LEVERS).length
  });
});

// ============================================================
// PAYMENT ENDPOINTS
// ============================================================

// Create payment order
app.post('/api/payment/create', (req, res) => {
  const { plan } = req.body; // 'monthly' | 'lifetime'
  const amount = plan === 'lifetime' ? 68 : 9.9;
  const orderId = 'LV' + Date.now() + Math.random().toString(36).slice(2, 6);

  if (IS_PAYJS) {
    // PayJS mode: create real payment order
    const params = new URLSearchParams({
      mchid: PAYJS_MCHID,
      total_fee: Math.round(amount * 100), // cents
      out_trade_no: orderId,
      body: plan === 'lifetime' ? '杠杆APP - 永久买断' : '杠杆APP - 月度会员',
      notify_url: `http://localhost:${PORT}/api/payment/notify`
    });
    // Sign with MD5 (requires crypto)
    const crypto = require('crypto');
    const signStr = Object.entries(Object.fromEntries(params)).sort().map(([k,v])=>`${k}=${v}`).join('&') + '&key=' + PAYJS_KEY;
    params.append('sign', crypto.createHash('md5').update(signStr).digest('hex').toUpperCase());

    fetch(PAYJS_URL, { method: 'POST', body: params })
      .then(r => r.json())
      .then(data => {
        if (data.return_code === 1) {
          paymentStore.set(orderId, { status:'pending', plan, createdAt: Date.now(), payjsId: data.payjs_order_id });
  savePaymentStore();
          res.json({ success: true, mode: 'payjs', orderId, codeUrl: data.code_url, qrcode: data.qrcode });
        } else {
          res.json({ success: false, error: data.return_msg || '创建订单失败' });
        }
      })
      .catch(err => {
        console.error('[PayJS Error]', err.message);
        res.json({ success: false, error: '支付服务暂不可用' });
      });
  } else {
    // Manual mode: record order, admin verifies later
    const now = Date.now();
    for (const [oid, o] of paymentStore) {
      if (o.status === 'pending' && o.plan === plan && (now - o.createdAt < 600000)) {
        return res.json({ success: true, mode: 'manual', orderId: oid, amount: o.amount, plan: o.plan });
      }
    }
    paymentStore.set(orderId, { status:'pending', plan, amount, createdAt: now });
  savePaymentStore();
    if (global.pendingPayments) global.pendingPayments.push(orderId);
    res.json({
      success: true,
      mode: 'manual',
      orderId,
      amount,
      plan,
      message: '请使用微信或支付宝转账，然后输入转账单号完成验证。\n\n收款信息：请查看下方提示。'
    });
  }
});


// V免签 callback — Android app sends GET when WeChat收款通知 arrives
app.get('/api/vmq/callback', (req, res) => {
  const price = parseFloat(req.query.price) || 0;
  if (price <= 0) return res.send('error');
  console.log('[V免签] 收到付款: ¥' + price);
  const now = Date.now();
  let matched = null;
  for (const [oid, order] of paymentStore) {
    if (order.status !== 'pending') continue;
    if (now - order.createdAt > 30 * 60 * 1000) continue;
    if (Math.abs(order.amount - price) < 0.5) {
      matched = oid;
      break;
    }
  }
  if (matched) {
    const order = paymentStore.get(matched);
    order.status = 'paid';
    order.paidAt = now;
    paymentStore.set(matched, order);
  savePaymentStore();
    console.log('[V免签] 订单已匹配: ' + matched + ' ¥' + price);
    res.send('success');
  } else {
    console.log('[V免签] 无匹配订单: ¥' + price);
    res.send('no match');
  }
});

// User submits manual payment proof// User submits manual payment proof
app.post('/api/payment/verify', (req, res) => {
  const { orderId, proof } = req.body; // proof = WeChat/Alipay transaction number
  const order = paymentStore.get(orderId);
  if (!order) return res.status(404).json({ success: false, error: '订单不存在' });
  if (order.status !== 'pending') return res.json({ success: false, error: '订单已处理' });

  // Auto-approve — give the customer instant access, admin can verify later
  order.status = 'paid';
  order.proof = proof;
  order.verifiedAt = Date.now();
  order.paidAt = Date.now();
  order.autoApproved = true;
  // Write notification for admin
  try { var notify = { orderId, proof, plan, amount: order.amount, time: new Date().toISOString(), type: 'new_payment' }; require('fs').writeFileSync(path.join(__dirname, 'notify.json'), JSON.stringify(notify), 'utf8'); } catch(e) {}
  order.paidByIp = (req.headers['x-forwarded-for'] || req.ip || '').toString().split(',')[0].trim();
  paymentStore.set(orderId, order);
  savePaymentStore();

  res.json({ success: true, message: '验证信息已提交，请等待管理员确认。通常24小时内完成。' });
});

// Check payment status (frontend polls this)
app.get('/api/payment/status/:orderId', (req, res) => {
  const order = paymentStore.get(req.params.orderId);
  if (!order) return res.status(404).json({ success: false, error: '订单不存在' });
  res.json({ success: true, status: order.status, plan: order.plan });
});

// PayJS webhook
app.post('/api/payment/notify', (req, res) => {
  const { out_trade_no, return_code, payjs_order_id } = req.body;
  const order = paymentStore.get(out_trade_no);
  if (!order) return res.send('fail');

  if (return_code === '1') {
    order.status = 'paid';
    order.payjsId = payjs_order_id;
    paymentStore.set(out_trade_no, order);
  savePaymentStore();
    console.log(`[Payment] ✅ ${out_trade_no} paid via PayJS`);
    res.send('success');
  } else {
    res.send('fail');
  }
});

// ============================================================
// ADMIN PANEL (simple, password-protected)
// ============================================================
app.get('/admin', (req, res) => {
  const pw = req.query.pw || '';
  if (pw !== ADMIN_PASSWORD) {
    return res.send(`<html><body style="background:#0d0d14;color:#e8e8f0;font-family:sans-serif;display:flex;align-items:center;justify-content:center;height:100vh"><form method="get" style="text-align:center"><h2>🔧 杠杆管理</h2><input name="pw" type="password" placeholder="管理密码" style="padding:10px 16px;font-size:16px;border-radius:8px;border:1px solid #333;background:#1a1a28;color:#fff;margin:10px 0" autofocus><br><button style="padding:10px 24px;background:#e2a83d;color:#000;border:none;border-radius:8px;font-size:15px;font-weight:600;cursor:pointer">进入</button></form></body></html>`);
  }

  const pending = [];
  for (const [id, order] of paymentStore) {
    if (order.status === 'verifying' || order.status === 'pending') {
      pending.push({ id, ...order });
    }
  }
  const paid = [];
  for (const [id, order] of paymentStore) {
    if (order.status === 'paid') paid.push({ id, ...order });
  }

  const html = `<!DOCTYPE html><html lang="zh-CN"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>杠杆管理</title><style>
    body{background:#0d0d14;color:#e8e8f0;font-family:-apple-system,"PingFang SC",sans-serif;max-width:600px;margin:0 auto;padding:20px;line-height:1.6}
    h2{color:#e2a83d;margin-bottom:4px}h3{margin-top:24px;color:#9494ad}
    .card{background:#1c1c28;border:1px solid #262636;border-radius:12px;padding:14px;margin:8px 0}
    .card .id{font-size:11px;color:#5e5e78;margin-bottom:4px}
    .card .info{font-size:13px;display:flex;justify-content:space-between;align-items:center}
    .card .proof{font-size:12px;color:#3dd6c8;margin-top:4px}
    .badge{padding:3px 10px;border-radius:12px;font-size:11px;font-weight:600}
    .badge.pending{background:rgba(226,168,61,.15);color:#e2a83d}
    .badge.verifying{background:rgba(75,159,232,.15);color:#4b9fe8}
    .badge.paid{background:rgba(61,214,200,.15);color:#3dd6c8}
    .btn{padding:6px 16px;border-radius:8px;border:none;font-size:12px;font-weight:600;cursor:pointer;margin-left:8px}
    .btn-approve{background:#3dd6c8;color:#000}
    .btn-reject{background:#e84b5b;color:#fff}
    .empty{color:#5e5e78;font-size:13px;padding:20px;text-align:center}
    .stat{display:inline-block;background:#1c1c28;border-radius:8px;padding:8px 14px;margin:4px;font-size:13px}
    .stat strong{color:#e2a83d;font-size:18px;display:block}
    hr{border:none;border-top:1px solid #262636;margin:20px 0}
    .refresh{color:#e2a83d;font-size:12px;cursor:pointer}
  </style></head><body>
  <h2>🔧 杠杆管理面板</h2>
  <div style="margin:12px 0">
    <span class="stat"><strong>${paid.length}</strong>已收款</span>
    <span class="stat"><strong>${pending.length}</strong>待处理</span>
    <span class="stat"><strong>${IS_PAYJS?'PayJS':'手动'}</strong>支付模式</span>
    <span class="stat"><strong>${IS_REAL_AI?'AI':'Demo'}</strong>引擎</span>
  </div>
  <span class="refresh" onclick="location.reload()">🔄 刷新</span>

  <h3>⏳ 待验证支付 (${pending.length})</h3>
  ${pending.length === 0 ? '<div class="empty">暂无待处理</div>' : pending.map(o => `
    <div class="card">
      <div class="id">${o.id}</div>
      <div class="info">
        <span>${o.plan==='lifetime'?'永久 ¥68':'月费 ¥9.9'} · ${new Date(o.createdAt).toLocaleString('zh-CN')}</span>
        <span class="badge ${o.status==='verifying'?'verifying':'pending'}">${o.status==='verifying'?'待确认':'待支付'}</span>
      </div>
      ${o.proof?`<div class="proof">📎 转账单号：${o.proof}</div>`:''}
      <div style="margin-top:8px">
        <button class="btn btn-approve" onclick="verify('${o.id}','approve')">✅ 确认收款</button>
        <button class="btn btn-reject" onclick="verify('${o.id}','reject')">❌ 拒绝</button>
      </div>
    </div>`).join('')}

  <h3>✅ 已收款 (${paid.length})</h3>
  ${paid.length === 0 ? '<div class="empty">暂无记录</div>' : paid.slice(-10).reverse().map(o => `
    <div class="card">
      <div class="id">${o.id}</div>
      <div class="info">
        <span>${o.plan==='lifetime'?'永久 ¥68':'月费 ¥9.9'} · ${new Date(o.createdAt).toLocaleString('zh-CN')}</span>
        <span class="badge paid">已到账</span>
      </div>
    </div>`).join('')}

  <hr>
  <div style="font-size:11px;color:#5e5e78">累计收入：¥${paid.reduce((s,o)=>s+(o.plan==='lifetime'?68:9.9),0).toFixed(1)}</div>

  <script>
    async function verify(id, action) {
      if(!confirm('确定'+(action==='approve'?'确认':'拒绝')+'此订单？'))return;
      const res = await fetch('/api/payment/admin', {
        method:'POST',headers:{'Content-Type':'application/json'},
        body:JSON.stringify({orderId:id, action, pw:'${ADMIN_PASSWORD}'})
      });
      const d = await res.json();
      alert(d.message||'操作完成');
      location.reload();
    }
  </script></body></html>`;

  res.send(html);
});

// Admin action endpoint
app.post('/api/payment/admin', (req, res) => {
  const { orderId, action, pw } = req.body;
  if (pw !== ADMIN_PASSWORD) return res.status(403).json({ message: '密码错误' });

  const order = paymentStore.get(orderId);
  if (!order) return res.status(404).json({ message: '订单不存在' });

  if (action === 'approve') {
    order.status = 'paid';
    paymentStore.set(orderId, order);
  savePaymentStore();
    // Remove from pending
    if (global.pendingPayments) {
      global.pendingPayments = global.pendingPayments.filter(id => id !== orderId);
    }
    res.json({ message: '✅ 已确认收款' });
  } else if (action === 'reject') {
    order.status = 'rejected';
    paymentStore.set(orderId, order);
  savePaymentStore();
    if (global.pendingPayments) {
      global.pendingPayments = global.pendingPayments.filter(id => id !== orderId);
    }
    res.json({ message: '已拒绝' });
  } else {
    res.status(400).json({ message: '无效操作' });
  }
});

// ============================================================
// MONITOR DASHBOARD
// ============================================================
app.get('/monitor', (req, res) => {
  const pw = req.query.pw || '';
  if (pw !== ADMIN_PASSWORD) return res.send('<h2 style="color:#e2a83d;text-align:center;margin-top:80px">🔧 支点监控</h2><form style="text-align:center" method="get"><input name="pw" type="password" placeholder="密码" style="padding:8px 14px;font-size:15px;border-radius:6px;border:1px solid #333;background:#1a1a28;color:#fff"><button style="padding:8px 18px;background:#e2a83d;color:#000;border:none;border-radius:6px;margin-left:6px;cursor:pointer">进入</button></form>');

  const uptime = Math.floor((Date.now() - stats.startTime) / 1000);
  const h = Math.floor(uptime / 3600), m = Math.floor((uptime % 3600) / 60), s = uptime % 60;
  const topLevers = Object.entries(stats.leversUsed).sort((a,b) => b[1] - a[1]).slice(0, 6);
  const recent = stats.lastRequests.slice(0, 10);

  const html = `<!DOCTYPE html><html lang="zh"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>支点监控</title><meta http-equiv="refresh" content="10"><style>
    *{margin:0;padding:0;box-sizing:border-box}
    body{background:#0d0d14;color:#e8e8f0;font-family:-apple-system,"PingFang SC",sans-serif;max-width:700px;margin:0 auto;padding:20px;line-height:1.6}
    h2{color:#e2a83d;margin-bottom:4px}h3{color:#9494ad;font-size:13px;margin:20px 0 10px}
    .grid{display:grid;grid-template-columns:repeat(4,1fr);gap:8px;margin:14px 0}
    .card{background:#1c1c28;border:1px solid #262636;border-radius:10px;padding:12px;text-align:center}
    .card .val{font-size:22px;font-weight:700;color:#e2a83d}
    .card .lbl{font-size:10px;color:#888;margin-top:2px}
    .row{display:flex;justify-content:space-between;padding:6px 0;font-size:12px;border-bottom:1px solid #1c1c28;color:#888}
    .row .rv{color:#e8e8f0;font-weight:600}
    .bar-wrap{flex:1;height:16px;background:#1c1c28;border-radius:8px;overflow:hidden;margin:0 8px}
    .bar{height:100%;background:#e2a83d;border-radius:8px;transition:width .5s}
    .req{font-size:10px;color:#555;font-family:monospace}
    .dot{display:inline-block;width:6px;height:6px;border-radius:50%;background:#3dd6c8;margin-right:4px;animation:pulse 2s infinite}
    @keyframes pulse{0%,100%{opacity:1}50%{opacity:.3}}
  </style></head><body>
  <h2>🔧 支点实时监控 <span class="dot"></span></h2>
  <p style="font-size:11px;color:#666">运行时间: ${h}h ${m}m ${s}s | 自动刷新 10s</p>

  <div class="grid">
    <div class="card"><div class="val">${stats.pageViews}</div><div class="lbl">页面访问</div></div>
    <div class="card"><div class="val">${stats.leverCalls}</div><div class="lbl">杠杆调用</div></div>
    <div class="card"><div class="val">${stats.visitors.size}</div><div class="lbl">独立访客</div></div>
    <div class="card"><div class="val">¥${stats.payments.total}</div><div class="lbl">待收/已收</div></div>
  </div>

  <div class="grid">
    <div class="card"><div class="val">${IS_REAL_AI?'AI':'Demo'}</div><div class="lbl">引擎模式</div></div>
    <div class="card"><div class="val">${Object.keys(LEVERS).length}</div><div class="lbl">杠杆总数</div></div>
    <div class="card"><div class="val">${stats.payments.pending}</div><div class="lbl">待确认</div></div>
    <div class="card"><div class="val">${stats.payments.paid}</div><div class="lbl">已收款</div></div>
  </div>

  <h3>📊 杠杆使用排行</h3>
  ${topLevers.length === 0 ? '<p style="color:#666;font-size:12px">暂无数据</p>' : topLevers.map(([id, count], i) => {
    const meta = LEVERS[id] || { name: id, icon: '🔧' };
    const pct = Math.round((count / topLevers[0][1]) * 100);
    return `<div class="row"><span>${meta.icon} ${meta.name}</span><div class="bar-wrap"><div class="bar" style="width:${pct}%"></div></div><span class="rv">${count}次</span></div>`;
  }).join('')}

  <h3>📡 最近请求</h3>
  ${recent.map(r => `<div class="req">${r.time.slice(11,19)} | ${r.path.slice(0,40)} | ${r.ip}</div>`).join('')}
  ${recent.length === 0 ? '<p style="color:#666;font-size:12px">暂无</p>' : ''}

  <p style="margin-top:24px;font-size:10px;color:#444;text-align:center">支点 v1.0 · ${new Date().toLocaleString('zh-CN')}</p>
  </body></html>`;
  res.send(html);
});

// ============================================================
// API: GET /api/stats — raw stats JSON
// ============================================================
app.get('/api/stats', (req, res) => {
  if (req.query.pw !== ADMIN_PASSWORD) return res.status(403).json({ error: '密码错误' });
  const uptime = Math.floor((Date.now() - stats.startTime) / 1000);
  const topLevers = Object.entries(stats.leversUsed).sort((a,b) => b[1] - a[1]).slice(0, 10);
  res.json({
    uptime,
    pageViews: stats.pageViews,
    leverCalls: stats.leverCalls,
    visitors: stats.visitors.size,
    leversUsed: Object.fromEntries(topLevers),
    payments: stats.payments,
    mode: IS_REAL_AI ? 'ai' : 'demo',
    levers: Object.keys(LEVERS).length,
    recentRequests: stats.lastRequests.slice(0, 10)
  });
});

// ============================================================
// START
// ============================================================
const PORT = process.env.PORT || 3000;
app.listen(PORT, () => {
  console.log(`   杠杆数: ${Object.keys(LEVERS).length}`);
  console.log(`   http://localhost:${PORT}`);
  console.log(`   按 Ctrl+C 停止\n`);
});
