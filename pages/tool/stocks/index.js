const { stockRequest, rulePayload, rulePresentation, scanRequestFromOptions, normalizeCode, normalizeBarkKey } = require('../../../utils/stocks')
const { ensureToolLogin } = require('../../../utils/tool-access')

const emptyForm = () => ({ requestId: `rule-${Date.now()}-${Math.random().toString(36).slice(2)}`, symbol: '', metric: 'PRICE', comparison: 'HIT', threshold: '', repeatMode: 'ONCE', enabled: true, matchCurrent: true })
function displayTime(input) {
  const date = new Date(input)
  return Number.isNaN(date.getTime()) ? '—' : date.toLocaleString('zh-CN', { hour12: false })
}

Page({
  data: { tab: 'watch', providerState: '连接中', error: '', watchlist: [], rules: [], events: [], devices: [],
    keyword: '', searchResults: [], form: emptyForm(), editingId: null, pairCode: '', barkKey: '', barkConfigured: false, busy: false },
  onLoad(options) { this.scanRequestId = scanRequestFromOptions(options) },
  async onShow() {
    this.visible = true
    const generation = this.showGeneration = (this.showGeneration || 0) + 1
    clearInterval(this.timer)
    if (!await ensureToolLogin('stocks') || !this.visible || generation !== this.showGeneration) return
    const entry = typeof wx.getEnterOptionsSync === 'function' ? wx.getEnterOptionsSync() : null
    if (entry && entry.path === 'pages/tool/stocks/index') this.scanRequestId = scanRequestFromOptions(entry.query) || this.scanRequestId
    await this.refreshAll()
    if (this.scanRequestId && this.visible && generation === this.showGeneration) await this.confirmScanLogin(this.scanRequestId)
    if (!this.visible || generation !== this.showGeneration) return
    this.timer = setInterval(() => this.refreshDashboard(), 3000)
  },
  onHide() { this.visible = false; clearInterval(this.timer) },
  onUnload() { this.visible = false; clearInterval(this.timer) },
  async onPullDownRefresh() { try { await this.refreshAll() } finally { wx.stopPullDownRefresh() } },
  selectTab(e) { this.setData({ tab: e.currentTarget.dataset.tab }); if (e.currentTarget.dataset.tab !== 'watch') this.refreshAll() },
  async refreshDashboard() {
    if (this.refreshing || !this.visible) return
    this.refreshing = true
    try {
      const result = await stockRequest('stocks/dashboard')
      if (!this.visible) return
      this.setData({ providerState: result.providerState, barkConfigured: result.barkConfigured, error: '',
        watchlist: result.watchlist.map(item => ({ ...item, priceText: item.price == null ? '待更新' : Number(item.price).toFixed(2),
          changeText: item.changePercent == null ? '—' : `${Number(item.changePercent).toFixed(2)}%`,
          sourceText: item.sourceTime ? displayTime(item.sourceTime) : '等待有效行情', stale: item.fresh !== true })),
        gaps: (result.gaps || []).map(item => ({ ...item, text: `${displayTime(item.startedAt)} · ${item.reason} · 区间行情未确认` })) })
    } catch (error) { if (this.visible) this.setData({ error: error.message }) }
    finally { this.refreshing = false }
  },
  async refreshAll() {
    await this.refreshDashboard()
    try {
      const [rules, events, devices] = await Promise.all([stockRequest('stocks/rules'), stockRequest('stocks/events'), stockRequest('stock-devices')])
      if (this.visible) this.setData({ rules: rules.map(r => ({ ...r, ...rulePresentation(r) })),
        events: events.map(e => ({ ...e, title: e.stockName && !e.title.includes(e.stockName) ? `${e.stockName}（${e.symbol}） ${e.title}` : e.title, timeText: displayTime(e.sourceTime) })), devices })
    } catch (error) { if (this.visible) this.setData({ error: error.message }) }
  },
  inputKeyword(e) { this.setData({ keyword: e.detail.value }) },
  async search() {
    try { this.setData({ searchResults: await stockRequest(`stocks/search?q=${encodeURIComponent(this.data.keyword.trim())}`) }) }
    catch (error) { this.alert(error) }
  },
  async addResult(e) {
    const item = this.data.searchResults[e.currentTarget.dataset.index]
    await this.perform(async () => { await stockRequest('stocks/watchlist', 'POST', item); this.setData({ keyword: '', searchResults: [] }); await this.refreshAll() })
  },
  async addCode() {
    await this.perform(async () => { const symbol = normalizeCode(this.data.keyword); await stockRequest('stocks/watchlist', 'POST', { symbol }); this.setData({ keyword: '' }); await this.refreshAll() })
  },
  async removeStock(e) {
    const symbol = e.currentTarget.dataset.symbol
    wx.showModal({ title: '移除自选', content: `移除 ${symbol} 并删除它的监控规则？历史告警会保留。`, success: async r => {
      if (r.confirm) await this.perform(async () => { await stockRequest(`stocks/watchlist/${symbol}`, 'DELETE'); await this.refreshAll() })
    } })
  },
  newRule(e) { this.setData({ form: { ...emptyForm(), symbol: e.currentTarget.dataset.symbol }, editingId: null, tab: 'rules' }) },
  editRule(e) {
    const rule = this.data.rules.find(r => String(r.id) === String(e.currentTarget.dataset.id))
    if (!rule) return
    this.editingRule = rule
    this.setData({ form: { ...rule, metric: 'PRICE', comparison: 'HIT', threshold: rule.metric === 'PRICE' ? String(rule.threshold) : '', repeatMode: rule.repeatMode === 'PERMANENT' ? 'PERMANENT' : 'ONCE', matchCurrent: true }, legacyRule: !['HIT', 'EQ'].includes(rule.comparison), editingId: rule.id })
  },
  inputThreshold(e) { this.setData({ 'form.threshold': e.detail.value }) },
  repeat(e) { this.setData({ 'form.repeatMode': Number(e.detail.value) === 0 ? 'ONCE' : 'PERMANENT' }) },
  enabled(e) { this.setData({ 'form.enabled': e.detail.value }) },
  async saveRule() {
    await this.perform(async () => {
      const body = rulePayload(this.data.form, this.data.editingId ? this.editingRule : null)
      await stockRequest(this.data.editingId ? `stocks/rules/${this.data.editingId}` : 'stocks/rules', this.data.editingId ? 'PUT' : 'POST', body)
      this.setData({ form: emptyForm(), editingId: null }); await this.refreshAll()
    })
  },
  async deleteRule(e) { await this.perform(async () => { await stockRequest(`stocks/rules/${e.currentTarget.dataset.id}`, 'DELETE'); await this.refreshAll() }) },
  async confirmScanLogin(id) {
    if (this.scanConfirming || this.scanHandledRequest === id) return
    this.scanConfirming = true
    try {
      const device = await stockRequest(`stock-devices/scan-login/${id}`)
      if (!this.visible) return
      this.scanHandledRequest = id
      const result = await new Promise(resolve => wx.showModal({ title: '确认电脑登录', content: `允许“${device.name}”登录你的股票监控，查看自选并配置提醒？`, success: resolve, fail: () => resolve({ confirm: false }) }))
      if (result.confirm) {
        await stockRequest(`stock-devices/scan-login/${id}/approve`, 'POST')
        this.setData({ scanLoginStatus: '已确认，请回到 Mac 选择仅本次使用或保存登录。' })
        wx.showToast({ title: '已确认电脑登录', icon: 'success' })
      } else this.setData({ scanLoginStatus: '已取消本次确认。需要登录时请在 Mac 刷新二维码后重新扫描。' })
    } catch (error) { this.scanHandledRequest = id; this.setData({ scanLoginStatus: '登录未完成：' + (error.message || '请在 Mac 刷新二维码后重试') }); this.alert(error) }
    finally { this.scanConfirming = false }
  },
  inputPair(e) { this.setData({ pairCode: e.detail.value }) },
  async approvePair() {
    const code = this.data.pairCode.trim()
    if (!/^\d{8}$/.test(code)) { this.alert(new Error('请输入 Mac 上显示的8位配对码')); return }
    let device
    try { device = await stockRequest(`stock-devices/pair-info?code=${code}`) } catch (error) { this.alert(error); return }
    wx.showModal({ title: '确认 Mac 配对', content: `允许设备“${device.name}”（配对码 ${code}）访问股票监控？`, success: async r => {
      if (r.confirm) await this.perform(async () => { await stockRequest('stock-devices/approve', 'POST', { code }); this.setData({ pairCode: '' }); await this.refreshAll() })
    } })
  },
  async revoke(e) { await this.perform(async () => { await stockRequest(`stock-devices/${e.currentTarget.dataset.id}`, 'DELETE'); await this.refreshAll() }) },
  inputBark(e) { this.setData({ barkKey: e.detail.value.trim() }) },
  async saveBark() { await this.perform(async () => { await stockRequest('stocks/notifications/bark', 'PUT', { key: normalizeBarkKey(this.data.barkKey) }); this.setData({ barkKey: '' }); await this.refreshDashboard() }) },
  async disableBark() { await this.perform(async () => { await stockRequest('stocks/notifications/bark', 'DELETE'); await this.refreshDashboard() }) },
  async testNotification() { await this.perform(async () => { await stockRequest('stocks/notifications/test', 'POST'); wx.showToast({ title: '已创建测试通知', icon: 'none' }); await this.refreshAll() }) },
  async authorize() { await this.perform(async () => { const result = await stockRequest('stocks/provider/authorization', 'POST'); wx.setClipboardData({ data: result.url, success: () => wx.showModal({ title: '链接已复制', content: '请在浏览器打开链接，登录富途并只授权行情读取。完成后回到这里刷新。', showCancel: false }) }) }) },
  async perform(action) {
    if (this.data.busy) return
    this.setData({ busy: true })
    try { await action() } catch (error) { this.alert(error) } finally { this.setData({ busy: false }) }
  },
  alert(error) { wx.showToast({ title: error.message || '操作失败', icon: 'none', duration: 3000 }) }
})
