/* 网约车业务团队工作台 · 独立版（零平台依赖：自带 REST 后端 + 文件存储） */
(function () {
  'use strict';

  // ---------- 数据客户端：Supabase REST（纯静态，无后端、无服务器） ----------
  // 在 config.js 中填写 supabaseUrl 与 supabaseKey（anon public key）即可使用。
  var CFG = window.__CLOUD_CONFIG__ || {};
  var SUPABASE_URL = (CFG.supabaseUrl || '').replace(/\/$/, '');
  var SUPABASE_KEY = CFG.supabaseKey || '';
  var POLL_MS = Number(CFG.pollMs || 30000); // 免费额度友好：默认 30 秒同步一次

  // PostgREST 风格极简客户端，对接 Supabase 的 /rest/v1/:table。
  function makeRestDb() {
    if (!SUPABASE_URL || !SUPABASE_KEY) return null;
    var base = SUPABASE_URL + '/rest/v1';
    function Q(table) {
      this.t = table; this.m = 'GET'; this.body = null; this.filters = [];
      this.orderBy = ''; this.limitN = 0; this.rep = false; this.cols = '*';
    }
    Q.prototype.select = function (cols) {
      if (cols && cols !== '*') this.cols = cols;
      if (this.m !== 'GET') this.rep = true;
      return this;
    };
    Q.prototype.order = function (col, opt) {
      this.orderBy = col + '.' + (opt && opt.ascending === false ? 'desc' : 'asc');
      return this;
    };
    Q.prototype.limit = function (n) { this.limitN = n; return this; };
    Q.prototype.insert = function (p) { this.m = 'POST'; this.body = p; return this; };
    Q.prototype.update = function (p) { this.m = 'PATCH'; this.body = p; return this; };
    Q.prototype.delete = function () { this.m = 'DELETE'; return this; };
    Q.prototype.eq = function (col, val) {
      this.filters.push(encodeURIComponent(col) + '=eq.' + encodeURIComponent(val));
      return this;
    };
    Q.prototype.then = function (resolve, reject) {
      var qs = [];
      if (this.m === 'GET') qs.push('select=' + encodeURIComponent(this.cols));
      if (this.orderBy) qs.push('order=' + encodeURIComponent(this.orderBy));
      if (this.limitN) qs.push('limit=' + this.limitN);
      qs = qs.concat(this.filters);
      var url = base + '/' + encodeURIComponent(this.t) + (qs.length ? '?' + qs.join('&') : '');
      var headers = {
        'Accept': 'application/json',
        'apikey': SUPABASE_KEY,
        'Authorization': 'Bearer ' + SUPABASE_KEY
      };
      if (this.body) headers['Content-Type'] = 'application/json';
      if (this.rep || this.m !== 'GET') headers['Prefer'] = 'return=representation';
      var opt = { method: this.m, headers: headers };
      if (this.body) opt.body = JSON.stringify(this.body);
      return fetch(url, opt).then(function (r) {
        return r.text().then(function (txt) {
          var data = null;
          try { data = txt ? JSON.parse(txt) : null; } catch (e) { data = null; }
          if (!r.ok) return { data: null, error: { message: (data && (data.message || data.error)) || ('HTTP ' + r.status) } };
          return { data: data, error: null };
        });
      }).catch(function (e) {
        return { data: null, error: { message: e.message || '网络请求失败' } };
      }).then(resolve, reject);
    };
    return { from: function (t) { return new Q(t); } };
  }

  var db = makeRestDb();

  var ROLE = { LEADER: '团队负责人', ADMIN: '管理员', MEMBER: '团队成员' };
  var STATUS_TASK = ['未开始', '进行中', '已完成', '已延期'];
  var STATUS_TODO = ['待办', '进行中', '已完成'];
  var PRIORITY = ['高', '中', '低'];
  var QUARTERS = ['第一季度', '第二季度', '第三季度', '第四季度'];
  var TABLE_KEYS = ['accounts', 'tasks', 'worklogs', 'todos', 'messages', 'placements', 'plans'];

  var S = {
    user: null,
    view: '',
    data: { accounts: [], tasks: [], worklogs: [], todos: [], messages: [], placements: [], plans: [] },
    loaded: false,
    boardTab: 'actual',
    taskFilter: 'all',
    todoFilter: 'all',
    histFrom: '',          // 成员任务历史：时间区段起（按任务开始日期）
    histTo: '',            // 成员任务历史：时间区段止
    histMember: '',        // 当前下钻的成员账号（用于进度流返回）
    lastSync: '',
    fingerprint: '',
    knownMsgIds: {},
    polling: false,
    timer: null
  };

  // ---------- 工具 ----------
  function $(id) { return document.getElementById(id); }
  function esc(s) {
    if (s === null || s === undefined) return '';
    return String(s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function pad(n) { return n < 10 ? '0' + n : '' + n; }
  function todayISO() {
    var d = new Date();
    return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());
  }
  function nowISO() {
    var d = new Date();
    return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()) +
      'T' + pad(d.getHours()) + ':' + pad(d.getMinutes()) + ':' + pad(d.getSeconds());
  }
  function clockNow() {
    var d = new Date();
    return pad(d.getHours()) + ':' + pad(d.getMinutes()) + ':' + pad(d.getSeconds());
  }
  function dayOnly(v) {
    if (!v) return '';
    var s = String(v);
    var m = s.match(/^(\d{4}-\d{2}-\d{2})/);
    return m ? m[1] : s.slice(0, 10);
  }
  function toast(msg, type) {
    var el = $('toast');
    el.textContent = msg;
    el.className = 'toast show' + (type ? ' ' + type : '');
    clearTimeout(el._t);
    el._t = setTimeout(function () { el.className = 'toast'; }, 3200);
  }
  function dateDiffDays(a, b) {
    var da = new Date(dayOnly(a)), db2 = new Date(dayOnly(b));
    return Math.round((db2 - da) / 86400000);
  }
  function lastDay(y, m) { return new Date(y, m, 0).getDate(); }
  // 云数据库返回数字 id；统一兼容 _id
  function rid(row) { return row && (row.id !== undefined ? row.id : row._id); }
  function byId(key, id) {
    return (S.data[key] || []).filter(function (r) { return String(rid(r)) === String(id); })[0];
  }

  // ---------- 数据访问：WorkBuddy Cloud（supabase 风格） ----------
  function unwrapProps(props) {
    var out = {};
    Object.keys(props || {}).forEach(function (k) {
      var v = props[k];
      if (v && typeof v === 'object' && !Array.isArray(v)) {
        out[k] = v.text !== undefined ? v.text
          : v.select !== undefined ? v.select
          : v.number !== undefined ? v.number
          : v.currency !== undefined ? v.currency
          : v.date !== undefined ? v.date
          : v.phone_number !== undefined ? v.phone_number
          : v.checkbox !== undefined ? v.checkbox
          : v.multi_select !== undefined ? v.multi_select
          : v.url !== undefined ? v.url : v;
      } else out[k] = v;
    });
    return out;
  }
  function rowsOf(res) {
    if (res && res.error) throw new Error(res.error.message || '数据库请求失败');
    return (res && res.data) || [];
  }
  function loadTable(key) {
    if (!db) return Promise.resolve([]);
    return db.from(key).select('*').order('id', { ascending: true }).limit(10000).then(rowsOf);
  }
  function loadAllData() {
    var chain = Promise.resolve();
    TABLE_KEYS.forEach(function (k) {
      chain = chain.then(function () {
        return loadTable(k).then(function (rows) { S.data[k] = rows; });
      });
    });
    return chain.then(function () {
      S.loaded = true;
      S.fingerprint = JSON.stringify(S.data);
      S.lastSync = clockNow();
    });
  }
  function addRec(key, properties) {
    if (!db) return Promise.reject(new Error('未连接云端数据服务'));
    return db.from(key).insert(unwrapProps(properties)).select().then(rowsOf);
  }
  function updateRec(key, id, properties) {
    if (!db) return Promise.reject(new Error('未连接云端数据服务'));
    var props = unwrapProps(properties);
    delete props.id;
    return db.from(key).update(props).eq('id', Number(id)).select().then(rowsOf);
  }
  function deleteRec(key, id) {
    if (!db) return Promise.reject(new Error('未连接云端数据服务'));
    return db.from(key).delete().eq('id', Number(id)).select().then(rowsOf);
  }
  function refreshThen(cb) {
    return loadAllData().then(function () { render(); if (cb) cb(); })
      .catch(function (e) { toast('刷新数据失败：' + (e && e.message || e), 'err'); });
  }
  function pushMessage(acc, name, content, related) {
    return addRec('messages', {
      '接收人账号': { text: acc }, '接收人': { text: name }, '发送人': { text: S.user.姓名 },
      '消息内容': { text: content }, '关联待办': { text: related || '' },
      '状态': { select: '未读' }, '发送时间': { date: nowISO() }
    });
  }

  // ---------- 实时同步（8 秒轮询，数据变化才重绘） ----------
  function detectNewMessages() {
    var mine = (S.data.messages || []).filter(function (m) { return m.接收人账号 === S.user.账号; });
    var fresh = mine.filter(function (m) { return !S.knownMsgIds[rid(m)]; });
    mine.forEach(function (m) { S.knownMsgIds[rid(m)] = 1; });
    return fresh.length ? (fresh[0].消息内容 || '新指令') : '';
  }
  function poll() {
    if (!S.user || S.polling || $('modalRoot').innerHTML) { S.polling = false; return; }
    S.polling = true;
    var oldFp = S.fingerprint;
    loadAllData().then(function () {
      S.polling = false;
      var fresh = detectNewMessages();
      if (S.fingerprint !== oldFp) render(); else updateSync();
      if (fresh) toast('新指令：' + fresh, 'ok');
    }).catch(function () { S.polling = false; S.lastSync = clockNow(); updateSync(); });
  }
  function startPolling() {
    if (S.timer) clearInterval(S.timer);
    if (POLL_MS <= 0) return; // 配 0 可关闭自动同步，仅保留手动刷新
    S.timer = setInterval(poll, POLL_MS);
  }
  function syncBar() {
    return '<div class="sync-bar" id="syncBar"><span class="sync-dot"></span>' +
      '<span>' + (POLL_MS > 0 ? '自动同步(' + Math.round(POLL_MS / 1000) + 's)' : '手动同步') + ' · 最后更新 <b id="syncTime">' + esc(S.lastSync || '--:--:--') + '</b></span>' +
      '<button class="btn btn-sm btn-ghost" id="manualRefresh">立即刷新</button></div>';
  }
  function updateSync() {
    var el = $('syncTime');
    if (el) el.textContent = S.lastSync || '--:--:--';
  }
  function bindSync() {
    var b = $('manualRefresh');
    if (b) b.onclick = function () { refreshThen(function () { toast('已同步', 'ok'); }); };
  }

  // ---------- 本地会话 ----------
  function saveSession() {
    try { localStorage.setItem('nctw_session', JSON.stringify({ 账号: S.user.账号 })); } catch (e) {}
  }
  function readSession() {
    try { return JSON.parse(localStorage.getItem('nctw_session') || 'null'); } catch (e) { return null; }
  }
  function clearSession() { try { localStorage.removeItem('nctw_session'); } catch (e) {} }

  // ---------- 权限 ----------
  function isLeader() { return S.user && S.user.角色 === ROLE.LEADER; }
  function isAdmin() { return S.user && S.user.角色 === ROLE.ADMIN; }
  function isMember() { return S.user && S.user.角色 === ROLE.MEMBER; }
  function canManageMembers() { return isLeader() || isAdmin(); }
  function canAssign() { return isLeader(); }
  function canEditPlacement() { return isLeader() || isAdmin(); }
  function canEditPlan() { return !!S.user; }
  function activeMembers() {
    return (S.data.accounts || []).filter(function (a) { return a.状态 === '正常'; });
  }

  // ---------- 登录 ----------
  function findAccount(account, password) {
    var list = S.data.accounts || [];
    for (var i = 0; i < list.length; i++) {
      if (list[i].账号 === account && list[i].密码 === password) return list[i];
    }
    return null;
  }
  function doLogin(account, password) {
    if (!db) { toast('当前环境未接入数据服务', 'err'); return; }
    account = (account || '').trim();
    if (!account || !password) { $('loginError').textContent = '请输入账号和密码'; return; }
    loadAllData().then(function () {
      var acc = findAccount(account, password);
      if (!acc) { $('loginError').textContent = '账号或密码错误'; return; }
      if (acc.状态 === '停用') { $('loginError').textContent = '该账号已停用，请联系负责人'; return; }
      S.user = acc;
      saveSession();
      enterApp();
    }).catch(function (e) { $('loginError').textContent = '加载数据失败：' + (e && e.message || e); });
  }
  function enterApp() {
    $('loginScreen').style.display = 'none';
    $('appShell').style.display = 'flex';
    var badge = $('roleBadge');
    badge.textContent = S.user.角色;
    badge.className = 'role-badge ' + (isLeader() ? 'leader' : isAdmin() ? 'admin' : '');
    $('userName').textContent = S.user.姓名 + '（' + S.user.账号 + '）';
    S.view = isMember() ? 'myTasks' : 'assignProgress';
    S.knownMsgIds = {};
    (S.data.messages || []).forEach(function (m) {
      if (m.接收人账号 === S.user.账号) S.knownMsgIds[rid(m)] = 1;
    });
    render();
    startPolling();
  }
  function logout() {
    clearSession();
    if (S.timer) clearInterval(S.timer);
    S.timer = null; S.user = null;
    $('appShell').style.display = 'none';
    $('loginScreen').style.display = 'flex';
    $('loginUser').value = ''; $('loginPass').value = ''; $('loginError').textContent = '';
  }

  // ---------- 系统初始化 ----------
  function openInitModal() {
    if (!db) { toast('当前环境未接入数据服务', 'err'); return; }
    loadAllData().then(function () {
      if ((S.data.accounts || []).length > 0) {
        openModal('系统已初始化', '<p style="color:var(--ink2);line-height:1.7">成员账号表中已存在 ' + S.data.accounts.length +
          ' 个账号，初始化入口已关闭。<br>后续成员准入 / 移除请由团队负责人或管理员在「成员管理」中操作。</p>',
          [{ label: '知道了', cls: 'btn-primary', act: closeModal }]);
        return;
      }
      var body =
        '<div class="field"><label>负责人账号 *</label><input id="i_acc" placeholder="如 leader01"></div>' +
        '<div class="field-row"><div class="field"><label>姓名 *</label><input id="i_name" placeholder="如 张负责人"></div>' +
        '<div class="field"><label>登录密码 *</label><input id="i_pwd" type="password" placeholder="设置密码"></div></div>' +
        '<div class="field"><label>手机号</label><input id="i_phone" placeholder="选填"></div>' +
        '<p class="hint">首次初始化将创建「团队负责人」账号。</p>';
      openModal('系统初始化 · 创建负责人', body, [
        { label: '取消', cls: 'btn-ghost', act: closeModal },
        { label: '创建并进入', cls: 'btn-primary', act: function () {
          var acc = $('i_acc').value.trim(), name = $('i_name').value.trim(), pwd = $('i_pwd').value.trim();
          if (!acc || !name || !pwd) { toast('请填写账号、姓名和密码', 'err'); return; }
          addRec('accounts', {
            '账号': { text: acc }, '密码': { text: pwd }, '姓名': { text: name },
            '角色': { select: ROLE.LEADER }, '状态': { select: '正常' },
            '手机号': { phone_number: $('i_phone').value.trim() },
            '加入日期': { date: todayISO() }, '备注': { text: '初始负责人' }
          }).then(function () { toast('初始化成功', 'ok'); return loadAllData(); })
            .then(function () { S.user = findAccount(acc, pwd); saveSession(); closeModal(); enterApp(); })
            .catch(function (e) { toast('初始化失败：' + (e && e.message || e), 'err'); });
        } }
      ]);
    }).catch(function (e) { toast('加载失败：' + (e && e.message || e), 'err'); });
  }

  // ---------- 弹窗 ----------
  function openModal(title, bodyHtml, buttons) {
    var root = $('modalRoot');
    var bts = (buttons || []).map(function (b, i) {
      return '<button class="btn ' + (b.cls || 'btn-ghost') + '" data-mb="' + i + '">' + esc(b.label) + '</button>';
    }).join('');
    root.innerHTML = '<div class="modal-mask"><div class="modal">' +
      '<div class="modal-head"><h3>' + esc(title) + '</h3><button class="modal-close" id="modalX">&times;</button></div>' +
      '<div class="modal-body">' + bodyHtml + '</div>' +
      '<div class="modal-foot">' + bts + '</div></div></div>';
    $('modalX').onclick = closeModal;
    root.querySelector('.modal-mask').addEventListener('click', function (e) {
      if (e.target === this) closeModal();
    });
    (buttons || []).forEach(function (b, i) {
      var el = root.querySelector('[data-mb="' + i + '"]');
      if (el && b.act) el.onclick = b.act;
    });
  }
  function closeModal() { $('modalRoot').innerHTML = ''; }

  // ---------- 侧边栏：三个业务入口 ----------
  function unreadCount() {
    if (!S.user) return 0;
    return (S.data.messages || []).filter(function (m) {
      return m.接收人账号 === S.user.账号 && m.状态 === '未读';
    }).length;
  }
  function navItems() {
    if (isMember()) return [
      { k: 'myTasks', ico: '▤', t: '我的任务与进度' },
      { k: 'board', ico: '▦', t: '投放进度看板' },
      { k: 'todos', ico: '✓', t: '待办与通知', badge: unreadCount() }
    ];
    return [
      { k: 'assignProgress', ico: '▤', t: '任务分配与进度' },
      { k: 'board', ico: '▦', t: '投放进度看板' },
      { k: 'todos', ico: '✓', t: '待办', badge: unreadCount() },
      { k: 'members', ico: '♙', t: '成员管理', group: '管理' }
    ];
  }
  function renderSidebar() {
    var items = navItems();
    var mainHtml = '', adminHtml = '';
    items.forEach(function (it) {
      var html = '<div class="nav-item' + (S.view === it.k ? ' active' : '') + '" data-nav="' + it.k + '">' +
        '<span class="nav-ico">' + it.ico + '</span><span>' + it.t + '</span>' +
        (it.badge ? '<span class="nav-badge">' + it.badge + '</span>' : '') + '</div>';
      if (it.group === '管理') adminHtml += html; else mainHtml += html;
    });
    $('sidebar').innerHTML = '<div class="nav-group-title">' +
      (isLeader() ? '团队负责人' : isAdmin() ? '管理员' : '团队成员') + ' · 工作入口</div>' +
      mainHtml + (adminHtml ? '<div class="nav-group-title">管理</div>' + adminHtml : '');
    Array.prototype.forEach.call($('sidebar').querySelectorAll('[data-nav]'), function (el) {
      el.onclick = function () {
        S.view = el.getAttribute('data-nav');
        render();
        if (window.innerWidth <= 720) $('sidebar').classList.remove('open');
      };
    });
  }
  function render() {
    if (!S.user) return;
    renderSidebar();
    var map = {
      assignProgress: viewAssignProgress, myTasks: viewMyTasks,
      board: viewBoard, todos: viewTodos, members: viewMembers
    };
    (map[S.view] || (isMember() ? viewMyTasks : viewAssignProgress))();
    bindSync();
  }
  function pageHead(title, sub, rightHtml) {
    return '<div class="page-head"><div><h2 class="page-title">' + esc(title) + '</h2>' +
      '<p class="page-sub">' + esc(sub) + '</p></div><div>' + (rightHtml || '') + '</div></div>';
  }
  function kpi(label, value, unit, trend, trendCls) {
    return '<div class="kpi"><div class="kpi-label">' + esc(label) + '</div>' +
      '<div class="kpi-value">' + esc(value) + (unit ? '<small>' + esc(unit) + '</small>' : '') + '</div>' +
      '<div class="kpi-trend ' + (trendCls || '') + '">' + esc(trend) + '</div></div>';
  }
  function sum(arr, field) {
    return (arr || []).reduce(function (a, r) { return a + (Number(r[field]) || 0); }, 0);
  }
  function groupSum(arr, keyField, valField) {
    var m = {};
    (arr || []).forEach(function (r) {
      var k = r[keyField] || '未分类';
      m[k] = (m[k] || 0) + (Number(r[valField]) || 0);
    });
    return m;
  }
  function unique(arr, field) {
    var s = {};
    (arr || []).forEach(function (r) { if (r[field]) s[r[field]] = 1; });
    return Object.keys(s).length;
  }
  function fmtNum(n) { return (Number(n) || 0).toLocaleString('zh-CN'); }
  function emptyChart(msg) { return '<div class="empty">' + esc(msg) + '</div>'; }
  function statusTag(st) {
    var cls = { '未开始': 'tag-gray', '进行中': 'tag-brand', '已完成': 'tag-ok', '已延期': 'tag-warn',
      '待办': 'tag-gray', '未读': 'tag-warn', '已读': 'tag-gray', '正常': 'tag-ok', '停用': 'tag-gray',
      '草稿': 'tag-gray', '已提交': 'tag-gold', '已确认': 'tag-ok', '高': 'tag-warn', '中': 'tag-gold',
      '低': 'tag-gray', '负责人待办': 'tag-brand', '成员待办': 'tag-gray', '分配指令': 'tag-teal',
      '全年': 'tag-brand', '季度': 'tag-teal', '月度': 'tag-gold' }[st] || 'tag-gray';
    return '<span class="tag ' + cls + '">' + esc(st || '-') + '</span>';
  }
  function segBtn(filterKey, value, label) {
    return '<button data-seg="' + filterKey + '" data-val="' + esc(value) + '" class="' +
      (S[filterKey] === value ? 'active' : '') + '">' + esc(label) + '</button>';
  }
  function bindSeg(filterKey) {
    Array.prototype.forEach.call(document.querySelectorAll('[data-seg="' + filterKey + '"]'), function (el) {
      el.onclick = function () { S[filterKey] = el.getAttribute('data-val'); render(); };
    });
  }
  function gantt(tasks) {
    var valid = tasks.filter(function (t) { return dayOnly(t.开始日期) && dayOnly(t.截止日期); });
    if (!valid.length) return emptyChart('暂无带日期的任务，分配任务后自动生成甘特图');
    var min = dayOnly(valid[0].开始日期), max = dayOnly(valid[0].截止日期);
    valid.forEach(function (t) {
      if (dayOnly(t.开始日期) < min) min = dayOnly(t.开始日期);
      if (dayOnly(t.截止日期) > max) max = dayOnly(t.截止日期);
    });
    var span = Math.max(1, dateDiffDays(min, max));
    var ticks = [];
    for (var i = 0; i <= 4; i++) {
      var d = new Date(dayOnly(min));
      d.setDate(d.getDate() + Math.round(span * i / 4));
      ticks.push({ p: i * 25, label: (d.getMonth() + 1) + '/' + d.getDate() });
    }
    var out = '<div class="gantt"><div class="gantt-inner"><div class="gantt-axis">' +
      ticks.map(function (t) { return '<span style="left:' + t.p + '%">' + t.label + '</span>'; }).join('') + '</div>';
    valid.forEach(function (t) {
      var s = dateDiffDays(min, dayOnly(t.开始日期)), e = dateDiffDays(min, dayOnly(t.截止日期));
      var left = s / span * 100, width = Math.max(2, (e - s) / span * 100);
      var cls = t.状态 === '已完成' ? 'done' : (t.状态 === '已延期' ? 'late' : (t.状态 === '未开始' ? 'wait' : ''));
      out += '<div class="gantt-row"><div class="gantt-label" title="' + esc(t.任务标题) + '">' + esc(t.任务标题) + '</div>' +
        '<div class="gantt-track"><div class="gantt-bar ' + cls + '" style="left:' + left + '%;width:' + width + '%">' +
        '<div class="fill" style="width:' + (100 - (Number(t.进度) || 0)) + '%;left:' + (Number(t.进度) || 0) + '%"></div>' +
        '<span class="btxt">' + esc(t.负责人 || '') + ' ' + (Number(t.进度) || 0) + '%</span></div></div></div>';
    });
    return out + '</div></div>';
  }

  // ========== 入口 1：任务分配与进度（负责人 / 管理员） ==========
  function viewAssignProgress() {
    var tasks = (S.data.tasks || []).slice().sort(function (a, b) {
      return dayOnly(b.开始日期).localeCompare(dayOnly(a.开始日期));
    });
    var doing = tasks.filter(function (t) { return t.状态 === '进行中'; }).length;
    var done = tasks.filter(function (t) { return t.状态 === '已完成'; }).length;
    var right = canAssign() ? '<button class="btn btn-primary" id="assignTaskBtn">+ 分配任务</button>' : '';
    var html = pageHead('任务分配与进度', '分配任务、明确时限与责任人；成员填写的进度实时回流到这里', right) + syncBar();

    // 顶部三项统计：任务总数 / 进行中 / 已完成
    html += '<div class="grid grid-4" style="margin-bottom:18px">' +
      kpi('任务总数', fmtNum(tasks.length), '项', '含待办转派任务', '') +
      kpi('进行中', fmtNum(doing), '项', '正在推进', 'up') +
      kpi('已完成', fmtNum(done), '项', '已交付', 'up') + '</div>';

    // 成员进行中任务条形图（替代原第四项统计卡片）
    var members = activeMembers();
    var doingByMember = members.map(function (a) {
      return { a: a, n: tasks.filter(function (t) {
        return t.负责人账号 === a.账号 && t.状态 === '进行中';
      }).length };
    });
    var maxDoing = Math.max.apply(null, doingByMember.map(function (x) { return x.n; }).concat([1]));
    html += '<div class="card" style="margin-bottom:18px"><div class="card-title"><span class="dot"></span>成员进行中任务</div>';
    if (!doingByMember.length) html += emptyChart('暂无成员');
    doingByMember.forEach(function (x) {
      var pct = Math.round(x.n / maxDoing * 100);
      html += '<div class="bar-row"><div class="bar-name">' + esc(x.a.姓名) + '</div>' +
        '<div class="bar-track"><div class="bar-fill' + (x.n ? '' : ' zero') + '" style="width:' + pct + '%"></div></div>' +
        '<div class="bar-num">' + x.n + '</div></div>';
    });
    html += '</div>';

    // 团队成员任务历史看板（替代原甘特图）
    html += '<div class="card" style="margin-bottom:18px"><div class="card-title"><span class="dot" style="background:var(--teal)"></span>团队成员任务历史看板</div>' +
      '<div class="mini-note" style="margin:0 0 12px">点击成员查看其历史任务完成情况，并可查看每条任务的进度流</div>';
    html += '<div class="mh-grid">';
    if (!members.length) html += emptyChart('暂无成员');
    members.forEach(function (a) {
      var mine = tasks.filter(function (t) { return t.负责人账号 === a.账号; });
      var mDone = mine.filter(function (t) { return t.状态 === '已完成'; }).length;
      html += '<div class="mh-card" data-hist-member="' + esc(a.账号) + '">' +
        '<div class="mh-ava">' + esc((a.姓名 || '?').slice(0, 1)) + '</div>' +
        '<div><b>' + esc(a.姓名) + '</b><div class="mh-meta">' + esc(a.角色) + ' · 共 ' + mine.length + ' 项 / 完成 ' + mDone + '</div></div>' +
        '<span class="mh-arrow">›</span></div>';
    });
    html += '</div></div>';

    html += '<div class="card"><div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:10px;margin-bottom:14px">' +
      '<div class="card-title" style="margin:0"><span class="dot" style="background:var(--gold)"></span>任务清单（' + tasks.length + '）</div>' +
      '<div class="seg">' + segBtn('taskFilter', 'all', '全部') +
      STATUS_TASK.map(function (s) { return segBtn('taskFilter', s, s); }).join('') + '</div></div>';
    var list = S.taskFilter === 'all' ? tasks : tasks.filter(function (t) { return t.状态 === S.taskFilter; });
    html += '<table class="tbl"><thead><tr><th>任务内容</th><th>责任人</th><th>任务时限</th><th>状态</th><th>进度</th><th>成员最新进展</th><th>操作</th></tr></thead><tbody>';
    if (!list.length) html += '<tr><td colspan="7">' + emptyChart('暂无任务') + '</td></tr>';
    list.forEach(function (t) {
      var logs = (S.data.worklogs || []).filter(function (l) { return l.关联任务 === t.任务标题; })
        .sort(function (a, b) { return String(b.记录时间).localeCompare(String(a.记录时间)); });
      var latest = logs[0];
      html += '<tr><td><b>' + esc(t.任务标题) + '</b>' +
        (t.任务描述 ? '<div class="mini-note">' + esc(t.任务描述) + '</div>' : '') +
        (t.来源待办ID ? '<div class="mini-note">由待办转派</div>' : '') +
        (t.优先级 === '高' ? ' <span class="tag tag-warn">高优先</span>' : '') + '</td>' +
        '<td>' + esc(t.负责人 || '-') + '</td>' +
        '<td style="white-space:nowrap">' + esc(dayOnly(t.开始日期)) + ' ~<br>' + esc(dayOnly(t.截止日期)) + '</td>' +
        '<td>' + statusTag(t.状态) + '</td>' +
        '<td style="min-width:110px"><div style="display:flex;align-items:center;gap:8px"><div class="progress"><i style="width:' + (Number(t.进度) || 0) + '%"></i></div><span style="font-size:11px;color:var(--ink2)">' + (Number(t.进度) || 0) + '%</span></div></td>' +
        '<td><div class="mini-note" style="max-width:220px">' + esc(t.最新进展 || (latest ? latest.记录内容 : '暂无')) + '</div>' +
        (t.更新时间 ? '<div class="mini-note">' + esc(dayOnly(t.更新时间)) + '</div>' : '') + '</td>' +
        '<td style="white-space:nowrap">' + (canAssign() ? '<button class="btn btn-sm btn-ghost" data-edit-task="' + rid(t) + '">编辑</button> ' : '') +
        '<button class="btn btn-sm btn-ghost" data-task-logs="' + esc(t.任务标题) + '">记录</button></td></tr>';
    });
    html += '</tbody></table></div>';

    var logs = (S.data.worklogs || []).slice().sort(function (a, b) {
      return String(b.记录时间).localeCompare(String(a.记录时间));
    }).slice(0, 8);
    html += '<div class="card" style="margin-top:18px"><div class="card-title"><span class="dot" style="background:var(--warn)"></span>成员进展记录流（实时）</div>';
    if (!logs.length) html += emptyChart('暂无进展记录');
    html += '<div class="timeline">';
    logs.forEach(function (l) {
      html += '<div class="tl-item"><div class="tl-dot"></div><div class="tl-meta"><b>' + esc(l.成员 || '') +
        '</b> · ' + esc(String(l.记录时间).replace('T', ' ')) +
        (l.关联任务 ? ' · 《' + esc(l.关联任务) + '》' : '') +
        (l.当日进展 !== undefined && l.当日进展 !== null && l.当日进展 !== '' ? ' · 进展 ' + esc(l.当日进展) + '%' : '') +
        '</div><div class="tl-body">' + esc(l.记录内容) + '</div></div>';
    });
    html += '</div></div>';

    $('main').innerHTML = html;
    if (canAssign()) $('assignTaskBtn').onclick = function () { openTaskForm(null); };
    bindSeg('taskFilter');
    Array.prototype.forEach.call(document.querySelectorAll('[data-edit-task]'), function (el) {
      el.onclick = function () { openTaskForm(byId('tasks', el.getAttribute('data-edit-task'))); };
    });
    Array.prototype.forEach.call(document.querySelectorAll('[data-task-logs]'), function (el) {
      el.onclick = function () { openTaskLogs(el.getAttribute('data-task-logs')); };
    });
    Array.prototype.forEach.call(document.querySelectorAll('[data-hist-member]'), function (el) {
      el.onclick = function () { openMemberHistory(el.getAttribute('data-hist-member')); };
    });
  }

  // ========== 成员任务历史看板：第 1 级下钻（成员 → 其任务列表，支持时间区段） ==========
  function openMemberHistory(acc) {
    var a = byAccount(acc);
    if (!a) return;
    S.histMember = acc;
    renderMemberHistoryModal();
  }

  function byAccount(acc) {
    var list = S.data.accounts || [];
    for (var i = 0; i < list.length; i++) if (list[i].账号 === acc) return list[i];
    return null;
  }

  function renderMemberHistoryModal() {
    var a = byAccount(S.histMember);
    if (!a) return;
    var from = S.histFrom, to = S.histTo;
    var all = (S.data.tasks || []).filter(function (t) { return t.负责人账号 === S.histMember; });
    // 时间区段以「任务开始日期」为准
    var inRange = all.filter(function (t) {
      var d = dayOnly(t.开始日期);
      if (from && d < from) return false;
      if (to && d > to) return false;
      return true;
    });
    var unfinished = inRange.filter(function (t) { return t.状态 !== '已完成'; })
      .sort(function (x, y) { return dayOnly(y.开始日期).localeCompare(dayOnly(x.开始日期)); });
    var finished = inRange.filter(function (t) { return t.状态 === '已完成'; })
      .sort(function (x, y) { return dayOnly(y.开始日期).localeCompare(dayOnly(x.开始日期)); });

    var body = '<div class="hist-range">' +
      '<label>时间区段（按任务开始日期）</label>' +
      '<input type="date" id="histFrom" value="' + esc(from) + '">' +
      '<span style="color:var(--ink3)">至</span>' +
      '<input type="date" id="histTo" value="' + esc(to) + '">' +
      '<button class="btn btn-sm btn-primary" id="histApply">筛选</button>' +
      '<button class="btn btn-sm btn-ghost" id="histReset">清除</button>' +
      '</div>' +
      '<div class="mini-note" style="margin:4px 0 0">共 ' + inRange.length + ' 项（未完成 ' + unfinished.length +
      ' · 已完成 ' + finished.length + '）· 点击任务查看进度流</div>';

    body += '<div class="hist-group-title">未完成（' + unfinished.length + '）</div>';
    if (!unfinished.length) body += '<div class="mini-note" style="padding-left:9px">该时段无未完成任务</div>';
    unfinished.forEach(function (t) { body += histTaskHtml(t); });

    body += '<div class="hist-group-title done">已完成（按时间顺序 · ' + finished.length + '）</div>';
    if (!finished.length) body += '<div class="mini-note" style="padding-left:9px">该时段无已完成任务</div>';
    finished.forEach(function (t) { body += histTaskHtml(t); });

    openModal(a.姓名 + ' · 任务历史', body, [{ label: '关闭', cls: 'btn-primary', act: closeModal }]);

    $('histApply').onclick = function () {
      S.histFrom = $('histFrom').value || '';
      S.histTo = $('histTo').value || '';
      if (S.histFrom && S.histTo && S.histFrom > S.histTo) { toast('开始日期不能晚于结束日期', 'err'); return; }
      renderMemberHistoryModal();
    };
    $('histReset').onclick = function () { S.histFrom = ''; S.histTo = ''; renderMemberHistoryModal(); };
    Array.prototype.forEach.call(document.querySelectorAll('[data-hist-task]'), function (el) {
      el.onclick = function () { openTaskFlow(el.getAttribute('data-hist-task')); };
    });
  }

  function histTaskHtml(t) {
    return '<div class="hist-task" data-hist-task="' + esc(t.任务标题) + '">' +
      '<div class="ht-main"><div class="ht-title">' + esc(t.任务标题) + '</div>' +
      '<div class="ht-sub">' + esc(dayOnly(t.开始日期)) + ' ~ ' + esc(dayOnly(t.截止日期)) +
      ' · 进度 ' + (Number(t.进度) || 0) + '%</div></div>' +
      statusTag(t.状态) + '<span class="mh-arrow">›</span></div>';
  }

  // ========== 成员任务历史看板：第 2 级下钻（任务 → 历史完成进度流） ==========
  function openTaskFlow(title) {
    var t = null, list = S.data.tasks || [];
    for (var i = 0; i < list.length; i++) if (list[i].任务标题 === title) { t = list[i]; break; }
    if (!t) return;
    var logs = (S.data.worklogs || []).filter(function (l) { return l.关联任务 === title; })
      .sort(function (a, b) { return String(a.记录时间).localeCompare(String(b.记录时间)); });

    var body = '<div class="flow-meta">' +
      '<span>负责人：<b>' + esc(t.负责人 || '-') + '</b></span>' +
      '<span>开始：<b>' + esc(dayOnly(t.开始日期)) + '</b></span>' +
      '<span>截止：<b>' + esc(dayOnly(t.截止日期)) + '</b></span>' +
      '<span>状态：<b>' + esc(t.状态 || '-') + '</b></span>' +
      '<span>当前进度：<b>' + (Number(t.进度) || 0) + '%</b></span></div>';

    if (t.任务描述) body += '<div class="mini-note" style="margin:0 0 12px">' + esc(t.任务描述) + '</div>';

    body += '<div class="hist-group-title">历史完成进度流</div>';
    if (!logs.length) body += emptyChart('该任务暂无历史进展记录');
    else {
      body += '<div class="timeline">';
      logs.forEach(function (l) {
        body += '<div class="tl-item"><div class="tl-dot"></div><div class="tl-meta"><b>' + esc(l.成员 || '') +
          '</b> · ' + esc(String(l.记录时间).replace('T', ' ')) +
          (l.当日进展 !== undefined && l.当日进展 !== null && l.当日进展 !== '' ? ' · 进展 ' + esc(l.当日进展) + '%' : '') +
          '</div><div class="tl-body">' + esc(l.记录内容) + '</div></div>';
      });
      body += '</div>';
    }

    openModal('任务进度流 · ' + title, body, [
      { label: '返回成员任务', cls: 'btn-ghost', act: renderMemberHistoryModal },
      { label: '关闭', cls: 'btn-primary', act: closeModal }
    ]);
  }

  function openTaskLogs(title) {
    var logs = (S.data.worklogs || []).filter(function (l) { return l.关联任务 === title; })
      .sort(function (a, b) { return String(b.记录时间).localeCompare(String(a.记录时间)); });
    var body = logs.length ? '<div class="timeline">' + logs.map(function (l) {
      return '<div class="tl-item"><div class="tl-dot"></div><div class="tl-meta"><b>' + esc(l.成员 || '') +
        '</b> · ' + esc(String(l.记录时间).replace('T', ' ')) + ' · 进展 ' + esc(l.当日进展 || 0) + '%</div>' +
        '<div class="tl-body">' + esc(l.记录内容) + '</div></div>';
    }).join('') + '</div>' : emptyChart('该任务暂无进展记录');
    openModal('任务进展记录 · ' + title, body, [{ label: '关闭', cls: 'btn-primary', act: closeModal }]);
  }

  function openTaskForm(task) {
    if (!canAssign()) { toast('仅团队负责人可分配任务', 'err'); return; }
    var isEdit = !!task;
    var opts = function (arr, cur) {
      return arr.map(function (x) { return '<option value="' + esc(x) + '"' + (x === cur ? ' selected' : '') + '>' + esc(x) + '</option>'; }).join('');
    };
    var memberOpts = activeMembers().filter(function (a) { return a.账号 !== S.user.账号; }).map(function (a) {
      return '<option value="' + esc(a.账号) + '|' + esc(a.姓名) + '"' +
        (task && task.负责人账号 === a.账号 ? ' selected' : '') + '>' + esc(a.姓名) + '（' + esc(a.角色) + '）</option>';
    }).join('');
    var body =
      '<div class="field"><label>任务内容 *</label><input id="f_title" value="' + esc(task ? task.任务标题 : '') + '" placeholder="如：梳理 2027 年一季度投放计划"></div>' +
      '<div class="field"><label>任务描述</label><textarea id="f_desc" placeholder="任务目标与交付要求">' + esc(task ? task.任务描述 : '') + '</textarea></div>' +
      '<div class="field"><label>任务分配给 *</label><select id="f_owner"><option value="">请选择成员</option>' + memberOpts + '</select></div>' +
      '<div class="field-row"><div class="field"><label>开始日期 *</label><input id="f_start" type="date" value="' + esc(task ? dayOnly(task.开始日期) : todayISO()) + '"></div>' +
      '<div class="field"><label>任务时限（截止日期）*</label><input id="f_end" type="date" value="' + esc(task ? dayOnly(task.截止日期) : todayISO()) + '"></div></div>' +
      '<div class="field-row"><div class="field"><label>状态</label><select id="f_status">' + opts(STATUS_TASK, task ? task.状态 : '未开始') + '</select></div>' +
      '<div class="field"><label>优先级</label><select id="f_prio">' + opts(PRIORITY, task ? task.优先级 : '中') + '</select></div></div>';
    openModal(isEdit ? '编辑任务' : '分配任务', body, [
      { label: '取消', cls: 'btn-ghost', act: closeModal },
      { label: isEdit ? '保存' : '确认分配', cls: 'btn-primary', act: function () {
        var title = $('f_title').value.trim();
        if (!title) { toast('请填写任务内容', 'err'); return; }
        var raw = $('f_owner').value;
        if (!raw) { toast('请选择要分配的成员', 'err'); return; }
        var p = raw.split('|'), acc = p[0], name = p[1];
        var props = {
          '任务标题': { text: title }, '任务描述': { text: $('f_desc').value.trim() },
          '负责人账号': { text: acc }, '负责人': { text: name },
          '开始日期': { date: $('f_start').value }, '截止日期': { date: $('f_end').value },
          '状态': { select: $('f_status').value }, '优先级': { select: $('f_prio').value },
          '更新时间': { date: nowISO() }
        };
        var done = isEdit ? updateRec('tasks', rid(task), props).then(function () { return []; })
          : addRec('tasks', Object.assign({}, props, {
            '进度': { number: 0 }, '分配人': { text: S.user.姓名 },
            '创建日期': { date: todayISO() }, '最新进展': { text: '' }
          }));
        done.then(function () {
          if (isEdit) return null;
          return pushMessage(acc, name, '任务分配：' + title + '（截止 ' + $('f_end').value + '）', title);
        }).then(function () {
          closeModal(); toast(isEdit ? '已保存' : '任务已分配给 ' + name + '，成员将实时收到通知', 'ok');
          return refreshThen();
        }).catch(function (e) { toast('保存失败：' + (e && e.message || e), 'err'); });
      } }
    ]);
  }

  // ========== 入口 1（成员）：我的任务与进度 ==========
  function viewMyTasks() {
    var tasks = (S.data.tasks || []).filter(function (t) { return t.负责人账号 === S.user.账号; })
      .sort(function (a, b) { return dayOnly(b.开始日期).localeCompare(dayOnly(a.开始日期)); });
    var html = pageHead('我的任务与进度', '接收负责人分配的任务，填写进度与进展记录；负责人界面实时更新', '') + syncBar();
    html += '<div class="grid grid-4" style="margin-bottom:18px">' +
      kpi('我的任务', fmtNum(tasks.length), '项', '含待办转派', '') +
      kpi('进行中', fmtNum(tasks.filter(function (t) { return t.状态 === '进行中'; }).length), '项', '', '') +
      kpi('已完成', fmtNum(tasks.filter(function (t) { return t.状态 === '已完成'; }).length), '项', '', 'up') +
      kpi('平均进度', tasks.length ? Math.round(sum(tasks, '进度') / tasks.length) : 0, '%', '实时', '') + '</div>';
    html += '<div class="card" style="margin-bottom:18px"><div class="card-title"><span class="dot"></span>我的任务甘特图</div>' + gantt(tasks) + '</div>';
    html += '<div class="card"><div class="card-title"><span class="dot" style="background:var(--teal)"></span>任务清单（' + tasks.length + '）</div>' +
      '<table class="tbl"><thead><tr><th>任务内容</th><th>分配人</th><th>时限</th><th>状态</th><th>进度</th><th>操作</th></tr></thead><tbody>';
    if (!tasks.length) html += '<tr><td colspan="6">' + emptyChart('暂无分配给你的任务') + '</td></tr>';
    tasks.forEach(function (t) {
      html += '<tr><td><b>' + esc(t.任务标题) + '</b>' +
        (t.任务描述 ? '<div class="mini-note">' + esc(t.任务描述) + '</div>' : '') +
        (t.来源待办ID ? '<div class="mini-note">来自负责人待办</div>' : '') + '</td>' +
        '<td>' + esc(t.分配人 || '-') + '</td><td style="white-space:nowrap">' + esc(dayOnly(t.开始日期)) + ' ~<br>' + esc(dayOnly(t.截止日期)) + '</td>' +
        '<td>' + statusTag(t.状态) + '</td>' +
        '<td style="min-width:110px"><div style="display:flex;align-items:center;gap:8px"><div class="progress"><i style="width:' + (Number(t.进度) || 0) + '%"></i></div><span style="font-size:11px;color:var(--ink2)">' + (Number(t.进度) || 0) + '%</span></div></td>' +
        '<td><button class="btn btn-sm btn-primary" data-upd-prog="' + rid(t) + '">填写进度</button></td></tr>';
    });
    html += '</tbody></table></div>';
    var logs = (S.data.worklogs || []).filter(function (l) { return l.成员账号 === S.user.账号; })
      .sort(function (a, b) { return String(b.记录时间).localeCompare(String(a.记录时间)); });
    html += '<div class="card" style="margin-top:18px"><div class="card-title"><span class="dot" style="background:var(--warn)"></span>我的进展记录（' + logs.length + '）</div>';
    if (!logs.length) html += emptyChart('暂无记录，点击任务的「填写进度」开始');
    html += '<div class="timeline">' + logs.map(function (l) {
      return '<div class="tl-item"><div class="tl-dot"></div><div class="tl-meta">' +
        esc(String(l.记录时间).replace('T', ' ')) + (l.关联任务 ? ' · 《' + esc(l.关联任务) + '》' : '') +
        (l.当日进展 !== undefined && l.当日进展 !== null ? ' · 进展 ' + esc(l.当日进展) + '%' : '') +
        '</div><div class="tl-body">' + esc(l.记录内容) + '</div></div>';
    }).join('') + '</div></div>';
    $('main').innerHTML = html;
    Array.prototype.forEach.call(document.querySelectorAll('[data-upd-prog]'), function (el) {
      el.onclick = function () { openProgressForm(byId('tasks', el.getAttribute('data-upd-prog'))); };
    });
  }
  function openProgressForm(task) {
    if (!task) return;
    var body =
      '<div class="mini-note" style="margin-bottom:12px">任务：<b>' + esc(task.任务标题) + '</b> · 截止 ' + esc(dayOnly(task.截止日期)) + '</div>' +
      '<div class="field-row"><div class="field"><label>当前进度（%）*</label><input id="u_prog" type="number" min="0" max="100" value="' + (Number(task.进度) || 0) + '"></div>' +
      '<div class="field"><label>状态</label><select id="u_status">' + STATUS_TASK.map(function (s) {
        return '<option' + (s === task.状态 ? ' selected' : '') + '>' + s + '</option>'; }).join('') + '</select></div></div>' +
      '<div class="field"><label>进展说明 *</label><textarea id="u_note" placeholder="今日完成内容、遇到的问题、下一步计划…"></textarea></div>' +
      '<p class="hint">提交后负责人界面会在数秒内自动更新该任务的进度与最新进展。</p>';
    openModal('填写任务进度', body, [
      { label: '取消', cls: 'btn-ghost', act: closeModal },
      { label: '提交进度', cls: 'btn-primary', act: function () {
        var note = $('u_note').value.trim();
        if (!note) { toast('请填写进展说明', 'err'); return; }
        var prog = Math.max(0, Math.min(100, Number($('u_prog').value) || 0));
        var st = $('u_status').value;
        if (prog === 100) st = '已完成';
        var stamp = nowISO();
        updateRec('tasks', rid(task), {
          '进度': { number: prog }, '状态': { select: st },
          '最新进展': { text: note }, '更新时间': { date: stamp }
        }).then(function () {
          return addRec('worklogs', {
            '关联任务': { text: task.任务标题 }, '成员账号': { text: S.user.账号 },
            '成员': { text: S.user.姓名 }, '记录内容': { text: note },
            '记录时间': { date: stamp }, '当日进展': { number: prog }
          });
        }).then(function () {
          closeModal(); toast('进度已提交，负责人将实时看到', 'ok'); return refreshThen();
        }).catch(function (e) { toast('提交失败：' + (e && e.message || e), 'err'); });
      } }
    ]);
  }

  // ========== 入口 2：投放进度看板 ==========
  function periodRange(p) {
    var y = Number(p.年份);
    if (!y) {
      var mm = /^(\d{4})-(\d{2})$/.exec(String(p.周期 || ''));
      if (mm) { var yy = Number(mm[1]), mo = Number(mm[2]); return [yy + '-' + pad(mo) + '-01', yy + '-' + pad(mo) + '-' + pad(lastDay(yy, mo))]; }
      return null;
    }
    var t = p.周期类型;
    if (t === '全年') return [y + '-01-01', y + '-12-31'];
    if (t === '季度') {
      var qi = QUARTERS.indexOf(p.季度);
      if (qi < 0) return null;
      var sm = qi * 3 + 1, em = qi * 3 + 3;
      return [y + '-' + pad(sm) + '-01', y + '-' + pad(em) + '-' + pad(lastDay(y, em))];
    }
    if (t === '月度') {
      var m = Number(p.月份);
      if (!m) return null;
      return [y + '-' + pad(m) + '-01', y + '-' + pad(m) + '-' + pad(lastDay(y, m))];
    }
    return null;
  }
  function actualInRange(pl, range) {
    if (!range) return 0;
    return (pl || []).reduce(function (s, r) {
      var d = dayOnly(r.投放日期);
      return s + (d && d >= range[0] && d <= range[1] ? (Number(r.实际投放数) || 0) : 0);
    }, 0);
  }
  function chartPeriodCompare(plans, pl) {
    var buckets = {};
    (plans || []).forEach(function (p) {
      var key = p.周期排序 || p.周期 || '未标注';
      if (!buckets[key]) buckets[key] = { label: p.周期 || key, plan: 0, act: 0, range: periodRange(p) };
      buckets[key].plan += Number(p.计划投放数) || 0;
    });
    var keys = Object.keys(buckets).sort();
    if (!keys.length) return emptyChart('暂无投放计划，客户经理填报后自动生成计划 vs 实际对比');
    keys.forEach(function (k) { buckets[k].act = actualInRange(pl, buckets[k].range); });
    var W = 680, H = 280, left = 50, right = 16, top = 24, bottom = 62;
    var max = 1;
    keys.forEach(function (k) { max = Math.max(max, buckets[k].plan, buckets[k].act); });
    max = niceMax(max);
    var plotW = W - left - right, plotH = H - top - bottom, band = plotW / keys.length;
    var s = '<svg viewBox="0 0 ' + W + ' ' + H + '" role="img" aria-label="按周期的投放计划与实际对比">';
    for (var i = 0; i <= 4; i++) {
      var y = top + plotH - plotH * i / 4;
      s += '<line x1="' + left + '" y1="' + y + '" x2="' + (W - right) + '" y2="' + y + '" stroke="#eef1f7"/>';
      s += '<text x="' + (left - 8) + '" y="' + (y + 4) + '" text-anchor="end" font-size="11" fill="#8a93ab">' + Math.round(max * i / 4) + '</text>';
    }
    keys.forEach(function (k, idx) {
      var b = buckets[k], cx = left + band * idx + band / 2;
      var pw = Math.min(24, band / 3);
      var ph = plotH * b.plan / max, ah = plotH * b.act / max;
      s += '<rect x="' + (cx - pw - 2) + '" y="' + (top + plotH - ph) + '" width="' + pw + '" height="' + ph + '" rx="3" fill="#9bb4ee"/>';
      s += '<rect x="' + (cx + 2) + '" y="' + (top + plotH - ah) + '" width="' + pw + '" height="' + ah + '" rx="3" fill="#1e4fd8"/>';
      if (b.plan) s += '<text x="' + (cx - pw / 2 - 2) + '" y="' + (top + plotH - ph - 5) + '" text-anchor="middle" font-size="10" fill="#5a6480">' + b.plan + '</text>';
      if (b.act) s += '<text x="' + (cx + pw / 2 + 2) + '" y="' + (top + plotH - ah - 5) + '" text-anchor="middle" font-size="10" fill="#1e4fd8">' + b.act + '</text>';
      var rate = b.plan ? Math.round(b.act / b.plan * 100) : 0;
      s += '<text x="' + cx + '" y="' + (H - bottom + 18) + '" text-anchor="middle" font-size="11" fill="#1a2340">' + esc(b.label) + '</text>';
      s += '<text x="' + cx + '" y="' + (H - bottom + 34) + '" text-anchor="middle" font-size="10" fill="' + (rate >= 100 ? '#12a06a' : '#8a93ab') + '">完成 ' + rate + '%</text>';
    });
    s += '<rect x="' + (W - 150) + '" y="6" width="10" height="10" rx="2" fill="#9bb4ee"/><text x="' + (W - 136) + '" y="15" font-size="11" fill="#5a6480">投放计划</text>';
    s += '<rect x="' + (W - 70) + '" y="6" width="10" height="10" rx="2" fill="#1e4fd8"/><text x="' + (W - 56) + '" y="15" font-size="11" fill="#5a6480">实际</text>';
    return s + '</svg>';
  }
  function niceMax(m) {
    if (m <= 5) return 5;
    var p = Math.pow(10, Math.floor(Math.log(m) / Math.LN10));
    return Math.ceil(m / p) * p;
  }
  function chartCompare(plans, pl) {
    var planBy = groupSum(plans, '城市', '计划投放数');
    var actBy = groupSum(pl, '城市', '实际投放数');
    var keys = Object.keys(planBy);
    Object.keys(actBy).forEach(function (k) { if (keys.indexOf(k) < 0) keys.push(k); });
    if (!keys.length) return emptyChart('暂无投放数据');
    var W = 680, H = 250, left = 46, right = 16, top = 20, bottom = 46;
    var max = 1;
    keys.forEach(function (k) { max = Math.max(max, planBy[k] || 0, actBy[k] || 0); });
    max = niceMax(max);
    var plotW = W - left - right, plotH = H - top - bottom, band = plotW / keys.length;
    var s = '<svg viewBox="0 0 ' + W + ' ' + H + '" role="img" aria-label="按城市的计划与实际对比">';
    for (var i = 0; i <= 4; i++) {
      var y = top + plotH - plotH * i / 4;
      s += '<line x1="' + left + '" y1="' + y + '" x2="' + (W - right) + '" y2="' + y + '" stroke="#eef1f7"/>';
      s += '<text x="' + (left - 8) + '" y="' + (y + 4) + '" text-anchor="end" font-size="11" fill="#8a93ab">' + Math.round(max * i / 4) + '</text>';
    }
    keys.forEach(function (k, idx) {
      var cx = left + band * idx + band / 2, pw = Math.min(22, band / 3);
      var pv = planBy[k] || 0, av = actBy[k] || 0;
      var ph = plotH * pv / max, ah = plotH * av / max;
      s += '<rect x="' + (cx - pw - 2) + '" y="' + (top + plotH - ph) + '" width="' + pw + '" height="' + ph + '" rx="3" fill="#9bb4ee"/>';
      s += '<rect x="' + (cx + 2) + '" y="' + (top + plotH - ah) + '" width="' + pw + '" height="' + ah + '" rx="3" fill="#0e9f8a"/>';
      s += '<text x="' + cx + '" y="' + (H - bottom + 18) + '" text-anchor="middle" font-size="11" fill="#5a6480">' + esc(k) + '</text>';
    });
    s += '<rect x="' + (W - 150) + '" y="6" width="10" height="10" rx="2" fill="#9bb4ee"/><text x="' + (W - 136) + '" y="15" font-size="11" fill="#5a6480">计划</text>';
    s += '<rect x="' + (W - 92) + '" y="6" width="10" height="10" rx="2" fill="#0e9f8a"/><text x="' + (W - 78) + '" y="15" font-size="11" fill="#5a6480">实际</text>';
    return s + '</svg>';
  }
  function chartTrend(pl) {
    var byDate = {};
    (pl || []).forEach(function (r) {
      var d = dayOnly(r.投放日期) || '未标注';
      byDate[d] = (byDate[d] || 0) + (Number(r.实际投放数) || 0);
    });
    var keys = Object.keys(byDate).sort();
    if (!keys.length) return emptyChart('暂无已投放数据');
    var W = 460, H = 230, left = 40, right = 14, top = 18, bottom = 40;
    var plotW = W - left - right, plotH = H - top - bottom;
    var max = niceMax(Math.max.apply(null, keys.map(function (k) { return byDate[k]; })));
    var s = '<svg viewBox="0 0 ' + W + ' ' + H + '" role="img" aria-label="投放趋势">';
    for (var i = 0; i <= 4; i++) {
      var y = top + plotH - plotH * i / 4;
      s += '<line x1="' + left + '" y1="' + y + '" x2="' + (W - right) + '" y2="' + y + '" stroke="#eef1f7"/>';
      s += '<text x="' + (left - 6) + '" y="' + (y + 4) + '" text-anchor="end" font-size="10" fill="#8a93ab">' + Math.round(max * i / 4) + '</text>';
    }
    var pts = keys.map(function (k, idx) {
      return [left + (keys.length === 1 ? plotW / 2 : plotW * idx / (keys.length - 1)),
        top + plotH - plotH * byDate[k] / max, k];
    });
    s += '<path d="' + pts.map(function (p, i) { return (i ? 'L' : 'M') + p[0] + ',' + p[1]; }).join(' ') +
      '" fill="none" stroke="#0e9f8a" stroke-width="2.5"/>';
    pts.forEach(function (p, idx) {
      s += '<circle cx="' + p[0] + '" cy="' + p[1] + '" r="3.5" fill="#0e9f8a"/>';
      if (idx % Math.max(1, Math.ceil(keys.length / 5)) === 0 || idx === keys.length - 1)
        s += '<text x="' + p[0] + '" y="' + (H - bottom + 16) + '" text-anchor="middle" font-size="10" fill="#8a93ab">' + esc(p[2].slice(5)) + '</text>';
    });
    return s + '</svg>';
  }
  function chartDonut(pl) {
    var by = groupSum(pl, '渠道', '实际投放数');
    var keys = Object.keys(by).filter(function (k) { return by[k] > 0; });
    if (!keys.length) return emptyChart('暂无渠道占比数据');
    var total = keys.reduce(function (a, k) { return a + by[k]; }, 0);
    var colors = ['#1e4fd8', '#3b7be7', '#0e9f8a', '#e79a16', '#e2573d', '#8a63d2'];
    var cx = 130, cy = 115, r = 82, ir = 50;
    var s = '<svg viewBox="0 0 460 230" role="img" aria-label="渠道占比" style="max-width:460px">';
    var ang = -Math.PI / 2;
    keys.forEach(function (k, i) {
      var frac = by[k] / total, a2 = ang + frac * Math.PI * 2, large = frac > 0.5 ? 1 : 0;
      var x1 = cx + r * Math.cos(ang), y1 = cy + r * Math.sin(ang);
      var x2 = cx + r * Math.cos(a2), y2 = cy + r * Math.sin(a2);
      var x3 = cx + ir * Math.cos(a2), y3 = cy + ir * Math.sin(a2);
      var x4 = cx + ir * Math.cos(ang), y4 = cy + ir * Math.sin(ang);
      s += '<path d="M' + x1 + ',' + y1 + ' A' + r + ',' + r + ' 0 ' + large + ' 1 ' + x2 + ',' + y2 +
        ' L' + x3 + ',' + y3 + ' A' + ir + ',' + ir + ' 0 ' + large + ' 0 ' + x4 + ',' + y4 + ' Z" fill="' + colors[i % colors.length] + '"/>';
      ang = a2;
    });
    s += '<text x="' + cx + '" y="' + (cy - 4) + '" text-anchor="middle" font-size="20" font-weight="700" fill="#1a2340">' + fmtNum(total) + '</text>';
    s += '<text x="' + cx + '" y="' + (cy + 16) + '" text-anchor="middle" font-size="11" fill="#8a93ab">总投放(台)</text>';
    keys.forEach(function (k, i) {
      var y = 40 + i * 26;
      s += '<rect x="270" y="' + (y - 10) + '" width="12" height="12" rx="3" fill="' + colors[i % colors.length] + '"/>';
      s += '<text x="290" y="' + y + '" font-size="12" fill="#5a6480">' + esc(k) + ' ' + (by[k] / total * 100).toFixed(1) + '%</text>';
    });
    return s + '</svg>';
  }

  function viewBoard() {
    var pl = (S.data.placements || []).slice();
    var plans = (S.data.plans || []).slice();
    var totalAct = sum(pl, '实际投放数'), totalPlan = sum(plans, '计划投放数');
    var rate = totalPlan > 0 ? totalAct / totalPlan * 100 : 0;
    var html = pageHead('投放进度看板', '已投放数据与投放计划同轴可视化 · 计划由客户经理按时间维度填报，可随时更新', '') + syncBar();
    html += '<div class="grid grid-4" style="margin-bottom:18px">' +
      kpi('累计已投放', fmtNum(totalAct), '台', fmtNum(pl.length) + ' 条已投放记录', '') +
      kpi('累计投放计划', fmtNum(totalPlan), '台', fmtNum(plans.length) + ' 条计划', '') +
      kpi('整体完成率', rate.toFixed(1), '%', '实际 / 计划', rate >= 100 ? 'up' : 'down') +
      kpi('覆盖城市', fmtNum(unique(pl, '城市')), '个', '计划覆盖 ' + unique(plans, '城市') + ' 个', '') + '</div>';

    html += '<div class="card" style="margin-bottom:18px"><div class="card-title"><span class="dot"></span>投放进度：按时间维度的计划 vs 实际</div>' +
      '<div class="chart-wrap">' + chartPeriodCompare(plans, pl) + '</div>' +
      '<p class="mini-note" style="margin-top:8px">说明：实际投放数按计划周期覆盖的日期区间归集；若同时存在重叠周期（如全年与月度），同一笔实际投放会在多个周期中分别计入。</p></div>';
    html += '<div class="grid grid-2" style="margin-bottom:18px">' +
      '<div class="card"><div class="card-title"><span class="dot" style="background:var(--teal)"></span>计划 vs 实际（按城市）</div><div class="chart-wrap">' + chartCompare(plans, pl) + '</div></div>' +
      '<div class="card"><div class="card-title"><span class="dot" style="background:var(--gold)"></span>已投放趋势</div><div class="chart-wrap">' + chartTrend(pl) + '</div></div>' + '</div>';
    html += '<div class="card" style="margin-bottom:18px"><div class="card-title"><span class="dot" style="background:var(--warn)"></span>渠道投放占比（已投放）</div><div class="chart-wrap">' + chartDonut(pl) + '</div></div>';

    var right = '';
    if (S.boardTab === 'actual' && canEditPlacement()) right = '<button class="btn btn-primary" id="addPlBtn">+ 上传投放数据</button>';
    if (S.boardTab === 'plan' && canEditPlan()) right = '<button class="btn btn-primary" id="addPlanBtn">+ 填报投放计划</button>';
    html += '<div class="card"><div class="tabs">' +
      '<button data-tab="actual" class="' + (S.boardTab === 'actual' ? 'active' : '') + '">已投放数据（' + pl.length + '）</button>' +
      '<button data-tab="plan" class="' + (S.boardTab === 'plan' ? 'active' : '') + '">投放计划（' + plans.length + '）</button>' +
      '</div><div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:10px;margin-bottom:12px">' +
      '<div class="mini-note">' + (S.boardTab === 'actual' ? '由管理员 / 负责人不定时上传，上传后图表即时更新' :
        '由客户经理（团队成员）填报，支持全年 / 季度 / 月度时间维度，可随时编辑更新') + '</div><div>' + right + '</div></div>';

    if (S.boardTab === 'actual') {
      var a = pl.slice().sort(function (x, y) { return String(y.投放日期).localeCompare(String(x.投放日期)); });
      html += '<table class="tbl"><thead><tr><th>投放日期</th><th>渠道</th><th>城市</th><th>已投放数</th><th>投放金额</th><th>上传人</th><th>上传时间</th></tr></thead><tbody>';
      if (!a.length) html += '<tr><td colspan="7">' + emptyChart('暂无已投放数据') + '</td></tr>';
      a.forEach(function (r) {
        html += '<tr><td>' + esc(dayOnly(r.投放日期)) + '</td><td>' + statusTag(r.渠道) + '</td><td>' + esc(r.城市 || '-') + '</td>' +
          '<td><b>' + fmtNum(r.实际投放数) + '</b></td><td>¥' + fmtNum(r.投放金额) + '</td>' +
          '<td>' + esc(r.上传人 || '-') + '</td><td>' + esc(dayOnly(r.上传日期) || '-') + '</td></tr>';
      });
      html += '</tbody></table>';
    } else {
      var p = plans.slice().sort(function (x, y) {
        return String(x.周期排序 || x.周期 || '').localeCompare(String(y.周期排序 || y.周期 || ''));
      });
      html += '<table class="tbl"><thead><tr><th>时间维度</th><th>维度类型</th><th>投放城市</th><th>投放量</th><th>该周期实际</th><th>完成率</th><th>渠道</th><th>客户经理</th><th>状态</th><th>操作</th></tr></thead><tbody>';
      if (!p.length) html += '<tr><td colspan="10">' + emptyChart('暂无投放计划，点击「填报投放计划」开始') + '</td></tr>';
      p.forEach(function (r) {
        var act = actualInRange(pl, periodRange(r));
        var rt = (Number(r.计划投放数) || 0) ? Math.round(act / r.计划投放数 * 100) : 0;
        var canEdit = canEditPlan() && (isMember() ? r.填报人 === S.user.姓名 : true);
        html += '<tr><td><b>' + esc(r.周期 || '-') + '</b></td><td>' + statusTag(r.周期类型 || '月度') + '</td>' +
          '<td>' + esc(r.城市 || '-') + '</td><td><b>' + fmtNum(r.计划投放数) + '</b></td>' +
          '<td>' + fmtNum(act) + '</td><td><span style="color:' + (rt >= 100 ? 'var(--ok)' : 'var(--ink2)') + '">' + rt + '%</span></td>' +
          '<td>' + esc(r.渠道 || '-') + '</td><td>' + esc(r.填报人 || '-') + '</td><td>' + statusTag(r.状态) + '</td>' +
          '<td>' + (canEdit ? '<button class="btn btn-sm btn-ghost" data-edit-plan="' + rid(r) + '">更新</button>' : '<span class="mini-note">-</span>') + '</td></tr>';
      });
      html += '</tbody></table>';
    }
    html += '</div>';
    $('main').innerHTML = html;
    Array.prototype.forEach.call(document.querySelectorAll('[data-tab]'), function (el) {
      el.onclick = function () { S.boardTab = el.getAttribute('data-tab'); render(); };
    });
    if ($('addPlBtn')) $('addPlBtn').onclick = function () { openPlacementForm(); };
    if ($('addPlanBtn')) $('addPlanBtn').onclick = function () { openPlanForm(null); };
    Array.prototype.forEach.call(document.querySelectorAll('[data-edit-plan]'), function (el) {
      el.onclick = function () { openPlanForm(byId('plans', el.getAttribute('data-edit-plan'))); };
    });
  }

  function openPlacementForm() {
    var body =
      '<div class="field-row"><div class="field"><label>投放日期 *</label><input id="p_date" type="date" value="' + todayISO() + '"></div>' +
      '<div class="field"><label>渠道 *</label><input id="p_ch" placeholder="如 滴滴 / 曹操 / T3"></div></div>' +
      '<div class="field-row"><div class="field"><label>投放城市 *</label><input id="p_city" placeholder="如 西安"></div>' +
      '<div class="field"><label>实际投放数（台）*</label><input id="p_num" type="number" min="0" placeholder="台"></div></div>' +
      '<div class="field"><label>投放金额（元）</label><input id="p_amt" type="number" min="0" step="0.01" placeholder="选填"></div>';
    openModal('上传投放数据', body, [
      { label: '取消', cls: 'btn-ghost', act: closeModal },
      { label: '上传', cls: 'btn-primary', act: function () {
        var ch = $('p_ch').value.trim(), city = $('p_city').value.trim();
        if (!ch || !city || !$('p_num').value) { toast('请填写渠道、投放城市与实际投放数', 'err'); return; }
        addRec('placements', {
          '投放日期': { date: $('p_date').value }, '渠道': { text: ch }, '城市': { text: city },
          '实际投放数': { number: Number($('p_num').value) || 0 }, '投放金额': { currency: Number($('p_amt').value) || 0 },
          '备注': { text: '' }, '上传人': { text: S.user.姓名 }, '上传日期': { date: nowISO() }
        }).then(function () { closeModal(); toast('已投放数据已上传，看板自动更新', 'ok'); return refreshThen(); })
          .catch(function (e) { toast('上传失败：' + (e && e.message || e), 'err'); });
      } }
    ]);
  }

  // 客户经理（团队成员）填报 / 更新投放计划
  function openPlanForm(plan) {
    var isEdit = !!plan;
    var yr = [];
    var nowY = new Date().getFullYear();
    for (var y = nowY - 1; y <= nowY + 5; y++) yr.push(y);
    var curYear = plan ? (plan.年份 || String(nowY)) : String(nowY);
    var curType = plan ? (plan.周期类型 || '月度') : '月度';
    var body =
      '<div class="field-row"><div class="field"><label>年份 *</label><select id="q_year">' +
      yr.map(function (y) { return '<option value="' + y + '"' + (String(y) === String(curYear) ? ' selected' : '') + '>' + y + '</option>'; }).join('') +
      '</select></div><div class="field"><label>时间维度 *</label><select id="q_type">' +
      ['全年', '季度', '月度'].map(function (t) { return '<option' + (t === curType ? ' selected' : '') + '>' + t + '</option>'; }).join('') +
      '</select></div></div>' +
      '<div class="field-row"><div class="field" id="q_qwrap"><label>季度</label><select id="q_q">' +
      QUARTERS.map(function (q) { return '<option value="' + q + '"' + (plan && plan.季度 === q ? ' selected' : '') + '>' + q + '</option>'; }).join('') +
      '</select></div><div class="field" id="q_mwrap"><label>月份</label><select id="q_m">' +
      Array.apply(null, Array(12)).map(function (_, i) {
        return '<option value="' + (i + 1) + '"' + (plan && Number(plan.月份) === i + 1 ? ' selected' : '') + '>' + (i + 1) + ' 月</option>';
      }).join('') + '</select></div></div>' +
      '<div class="field-row"><div class="field"><label>投放城市 *</label><input id="q_city" value="' + esc(plan ? plan.城市 : '') + '" placeholder="如 西安"></div>' +
      '<div class="field"><label>投放量（台）*</label><input id="q_num" type="number" min="0" value="' + (plan ? (Number(plan.计划投放数) || 0) : '') + '"></div></div>' +
      '<div class="field-row"><div class="field"><label>渠道</label><input id="q_ch" value="' + esc(plan ? plan.渠道 : '') + '" placeholder="选填，如 滴滴"></div>' +
      '<div class="field"><label>状态</label><select id="q_status">' +
      ['已提交', '草稿', '已确认'].map(function (s) { return '<option' + (plan && plan.状态 === s ? ' selected' : '') + '>' + s + '</option>'; }).join('') +
      '</select></div></div>' +
      '<p class="hint">时间维度示例：2027 全年、2027 第一季度、2027 年 3 月。填报后投放进度看板自动更新，可随时回来「更新」。</p>';
    openModal(isEdit ? '更新投放计划' : '填报投放计划', body, [
      { label: '取消', cls: 'btn-ghost', act: closeModal },
      { label: isEdit ? '保存更新' : '提交计划', cls: 'btn-primary', act: function () {
        var y = $('q_year').value, type = $('q_type').value;
        var city = $('q_city').value.trim();
        if (!city || !$('q_num').value) { toast('请填写投放城市与投放量', 'err'); return; }
        var label, sortKey, quarter = '', month = '';
        if (type === '全年') { label = y + '全年'; sortKey = String(y); }
        else if (type === '季度') {
          quarter = $('q_q').value;
          label = y + quarter; sortKey = y + '-Q' + (QUARTERS.indexOf(quarter) + 1);
        } else {
          month = String($('q_m').value);
          label = y + '年' + month + '月'; sortKey = y + '-' + pad(Number(month));
        }
        var props = {
          '周期': { text: label }, '周期类型': { text: type }, '年份': { text: String(y) },
          '季度': { text: quarter }, '月份': { text: month }, '周期排序': { text: sortKey },
          '城市': { text: city }, '计划投放数': { number: Number($('q_num').value) || 0 },
          '渠道': { text: $('q_ch').value.trim() }, '计划金额': { currency: 0 },
          '填报人': { text: S.user.姓名 }, '状态': { select: $('q_status').value }
        };
        var done = isEdit ? updateRec('plans', rid(plan), props)
          : addRec('plans', Object.assign({}, props, { '填报日期': { date: nowISO() } }));
        done.then(function () {
          closeModal(); toast(isEdit ? '计划已更新' : '计划已填报：' + label, 'ok'); return refreshThen();
        }).catch(function (e) { toast('保存失败：' + (e && e.message || e), 'err'); });
      } }
    ]);
    var sync = function () {
      var t = $('q_type').value;
      $('q_qwrap').style.display = t === '季度' ? '' : 'none';
      $('q_mwrap').style.display = t === '月度' ? '' : 'none';
    };
    $('q_type').onchange = sync;
    sync();
  }

  // ========== 入口 3：待办（含一键分配与指令通知） ==========
  function viewTodos() {
    var todos = (S.data.todos || []).slice();
    var myMsgs = (S.data.messages || []).filter(function (m) { return m.接收人账号 === S.user.账号; })
      .sort(function (a, b) { return String(b.发送时间).localeCompare(String(a.发送时间)); });
    var html = '';
    if (isLeader()) {
      html += pageHead('待办', '写下待办后点「任务分配」直接派给成员；成员实时收到指令，进度回流到「任务分配与进度」') + syncBar();
      html += '<div class="notice">待办 → 任务分配 → 成员指令通知 → 成员填进度 → 负责人界面实时更新</div>';
    } else if (isMember()) {
      html += pageHead('待办与通知', '接收负责人派发的工作指令，可在「我的任务与进度」中回填进展') + syncBar();
      if (unreadCount()) html += '<div class="notice notice-alert">你有 <b>' + unreadCount() + '</b> 条未读指令，请查看下方「指令通知」</div>';
    } else {
      html += pageHead('待办', '记录待办事项与工作指令') + syncBar();
    }
    html += '<div style="margin-bottom:18px"><button class="btn btn-primary" id="addTodoBtn">+ 新建待办</button></div>';

    var msgs = isMember() ? myMsgs : (S.data.messages || []).slice()
      .sort(function (a, b) { return String(b.发送时间).localeCompare(String(a.发送时间)); });
    html += '<div class="card" style="margin-bottom:18px"><div class="card-title"><span class="dot" style="background:var(--warn)"></span>' +
      (isMember() ? '指令通知（' + msgs.length + '）' : '已发出的指令（' + msgs.length + '）') + '</div>';
    if (!msgs.length) html += emptyChart('暂无指令消息');
    msgs.forEach(function (m) {
      var unread = isMember() && m.状态 === '未读';
      html += '<div class="msg-item ' + (unread ? 'unread' : '') + '"><div class="msg-ico">✉</div><div class="msg-main">' +
        '<div class="msg-title">' + esc(isMember() ? (m.发送人 || '系统') : ('致 ' + (m.接收人 || '-'))) + ' ' + statusTag(m.状态) + '</div>' +
        '<div class="msg-content">' + esc(m.消息内容) + '</div>' +
        '<div class="msg-time">' + esc(String(m.发送时间).replace('T', ' ')) +
        (unread ? ' · <a href="#" data-read="' + rid(m) + '">标为已读</a>' : '') + '</div></div></div>';
    });
    html += '</div>';

    var list = todos.slice();
    if (isMember()) list = list.filter(function (t) {
      return t.创建人账号 === S.user.账号 || t.指派给账号 === S.user.账号;
    });
    if (S.todoFilter === 'unassigned') list = list.filter(function (t) { return !t.指派给账号 && t.状态 !== '已完成'; });
    else if (S.todoFilter === 'assigned') list = list.filter(function (t) { return !!t.指派给账号; });
    else if (S.todoFilter !== 'all') list = list.filter(function (t) { return t.状态 === S.todoFilter; });
    list.sort(function (a, b) { return String(b.创建时间).localeCompare(String(a.创建时间)); });

    html += '<div class="card"><div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:10px;margin-bottom:14px">' +
      '<div class="card-title" style="margin:0"><span class="dot" style="background:var(--teal)"></span>待办清单（' + list.length + '）</div>' +
      '<div class="seg">' + segBtn('todoFilter', 'all', '全部') + segBtn('todoFilter', 'unassigned', '未分配') +
      segBtn('todoFilter', 'assigned', '已分配') + STATUS_TODO.map(function (s) { return segBtn('todoFilter', s, s); }).join('') + '</div></div>' +
      '<table class="tbl"><thead><tr><th>待办内容</th><th>创建人</th><th>截止</th><th>状态</th><th>指派给</th><th>关联任务进度</th><th>操作</th></tr></thead><tbody>';
    if (!list.length) html += '<tr><td colspan="7">' + emptyChart('暂无待办') + '</td></tr>';
    list.forEach(function (t) {
      var task = t.关联任务ID ? byId('tasks', t.关联任务ID) : null;
      var ops = '';
      if (t.状态 !== '已完成' && (t.创建人账号 === S.user.账号 || t.指派给账号 === S.user.账号))
        ops += '<button class="btn btn-sm btn-ok" data-done="' + rid(t) + '">完成</button> ';
      if (canAssign() && t.状态 !== '已完成')
        ops += '<button class="btn btn-sm btn-primary" data-assign="' + rid(t) + '">任务分配</button>';
      html += '<tr><td><b>' + esc(t.待办内容) + '</b>' +
        (t.指令消息 ? '<div class="mini-note">指令：' + esc(t.指令消息) + '</div>' : '') +
        '<div class="mini-note">' + esc(t.来源 || '') + '</div></td>' +
        '<td>' + esc(t.创建人 || '-') + '</td><td>' + esc(dayOnly(t.截止日期) || '-') + '</td><td>' + statusTag(t.状态) + '</td>' +
        '<td>' + (t.指派给 ? esc(t.指派给) : '<span style="color:var(--ink3)">未分配</span>') + '</td>' +
        '<td>' + (task ? '<div style="display:flex;align-items:center;gap:6px"><div class="progress" style="width:70px"><i style="width:' + (Number(task.进度) || 0) + '%"></i></div>' + (Number(task.进度) || 0) + '%</div>' : '<span class="mini-note">-</span>') + '</td>' +
        '<td style="white-space:nowrap">' + (ops || '<span class="mini-note">-</span>') + '</td></tr>';
    });
    html += '</tbody></table></div>';
    $('main').innerHTML = html;
    $('addTodoBtn').onclick = function () { openTodoForm(); };
    bindSeg('todoFilter');
    Array.prototype.forEach.call(document.querySelectorAll('[data-read]'), function (el) {
      el.onclick = function (e) {
        e.preventDefault();
        updateRec('messages', el.getAttribute('data-read'), { '状态': { select: '已读' } })
          .then(function () { return refreshThen(); }).catch(function () { toast('操作失败', 'err'); });
      };
    });
    Array.prototype.forEach.call(document.querySelectorAll('[data-done]'), function (el) {
      el.onclick = function () {
        updateRec('todos', el.getAttribute('data-done'), { '状态': { select: '已完成' } })
          .then(function () { toast('已完成', 'ok'); return refreshThen(); })
          .catch(function (e) { toast('操作失败：' + (e && e.message || e), 'err'); });
      };
    });
    Array.prototype.forEach.call(document.querySelectorAll('[data-assign]'), function (el) {
      el.onclick = function () { openAssignTodo(byId('todos', el.getAttribute('data-assign'))); };
    });
  }

  function openTodoForm() {
    var body =
      '<div class="field"><label>待办内容 *</label><textarea id="t_content" placeholder="需要跟进的事项，写好后可点「任务分配」派给成员"></textarea></div>' +
      '<div class="field"><label>截止日期</label><input id="t_due" type="date" value="' + todayISO() + '"></div>' +
      (canAssign() ? '<p class="hint">创建后在待办清单点击「任务分配」，即可指派给团队成员并推送指令通知。</p>' : '');
    openModal('新建待办', body, [
      { label: '取消', cls: 'btn-ghost', act: closeModal },
      { label: '提交', cls: 'btn-primary', act: function () {
        var c = $('t_content').value.trim();
        if (!c) { toast('请填写待办内容', 'err'); return; }
        addRec('todos', {
          '待办内容': { text: c }, '创建人账号': { text: S.user.账号 }, '创建人': { text: S.user.姓名 },
          '状态': { select: '待办' }, '截止日期': { date: $('t_due').value },
          '来源': { select: isLeader() ? '负责人待办' : '成员待办' }, '创建时间': { date: nowISO() },
          '关联任务ID': { text: '' }
        }).then(function () { closeModal(); toast('待办已创建', 'ok'); return refreshThen(); })
          .catch(function (e) { toast('创建失败：' + (e && e.message || e), 'err'); });
      } }
    ]);
  }

  // 待办 → 一键任务分配：生成任务 + 更新待办 + 推送成员指令
  function openAssignTodo(todo) {
    if (!todo || !canAssign()) return;
    var memberOpts = activeMembers().filter(function (a) { return a.账号 !== S.user.账号; }).map(function (a) {
      return '<option value="' + esc(a.账号) + '|' + esc(a.姓名) + '"' +
        (todo.指派给账号 === a.账号 ? ' selected' : '') + '>' + esc(a.姓名) + '（' + esc(a.角色) + '）</option>';
    }).join('');
    var body =
      '<div class="mini-note" style="margin-bottom:12px">待办内容：<b>' + esc(todo.待办内容) + '</b></div>' +
      '<div class="field"><label>分配给成员 *</label><select id="a_member"><option value="">请选择成员</option>' + memberOpts + '</select></div>' +
      '<div class="field-row"><div class="field"><label>任务开始日期</label><input id="a_start" type="date" value="' + todayISO() + '"></div>' +
      '<div class="field"><label>任务时限（截止）*</label><input id="a_due" type="date" value="' + esc(dayOnly(todo.截止日期) || todayISO()) + '"></div></div>' +
      '<div class="field"><label>优先级</label><select id="a_prio">' + PRIORITY.map(function (p) {
        return '<option' + (p === '中' ? ' selected' : '') + '>' + p + '</option>'; }).join('') + '</select></div>' +
      '<div class="field"><label>指令消息</label><textarea id="a_msg" placeholder="向成员说明要求与交付时间（选填）"></textarea></div>' +
      '<p class="hint">分配后：① 自动生成任务进入「任务分配与进度」；② 成员实时收到指令通知；③ 成员填写的进度会回流到该任务。</p>';
    openModal('任务分配 · 指派给成员', body, [
      { label: '取消', cls: 'btn-ghost', act: closeModal },
      { label: '确认分配', cls: 'btn-primary', act: function () {
        var raw = $('a_member').value;
        if (!raw) { toast('请选择成员', 'err'); return; }
        var p = raw.split('|'), acc = p[0], name = p[1];
        var msg = $('a_msg').value.trim();
        var due = $('a_due').value, start = $('a_start').value;
        var existing = todo.关联任务ID ? byId('tasks', todo.关联任务ID) : null;
        var taskPromise = existing ? Promise.resolve([existing]) : addRec('tasks', {
          '任务标题': { text: todo.待办内容 }, '任务描述': { text: msg },
          '负责人账号': { text: acc }, '负责人': { text: name },
          '开始日期': { date: start }, '截止日期': { date: due },
          '状态': { select: '进行中' }, '优先级': { select: $('a_prio').value },
          '进度': { number: 0 }, '分配人': { text: S.user.姓名 },
          '创建日期': { date: todayISO() }, '来源待办ID': { text: String(rid(todo)) },
          '最新进展': { text: '' }, '更新时间': { date: nowISO() }
        });
        taskPromise.then(function (rows) {
          var newTask = rows && rows[0];
          var taskId = String(rid(newTask) || '');
          return updateRec('todos', rid(todo), {
            '指派给账号': { text: acc }, '指派给': { text: name },
            '来源': { select: '分配指令' }, '状态': { select: '进行中' },
            '截止日期': { date: due }, '指令消息': { text: msg },
            '关联任务ID': { text: taskId }
          });
        }).then(function () {
          if (existing) {
            return updateRec('tasks', rid(existing), {
              '负责人账号': { text: acc }, '负责人': { text: name },
              '截止日期': { date: due }, '更新时间': { date: nowISO() }
            });
          }
          return Promise.resolve();
        }).then(function () {
          return pushMessage(acc, name,
            '待办分配：' + todo.待办内容 + '（时限 ' + due + '）' + (msg ? '｜' + msg : ''), todo.待办内容);
        }).then(function () {
          closeModal(); toast('已分配给 ' + name + '，成员将实时收到指令', 'ok');
          return refreshThen();
        }).catch(function (e) { toast('分配失败：' + (e && e.message || e), 'err'); });
      } }
    ]);
  }

  // ========== 成员管理（管理分区） ==========
  function viewMembers() {
    var list = S.data.accounts || [];
    var html = pageHead('成员管理', '团队负责人与管理员可进行成员准入、角色调整与移除',
      '<button class="btn btn-primary" id="addMemberBtn">+ 准入新成员</button>') + syncBar();
    html += '<div class="card"><div class="card-title"><span class="dot"></span>团队成员（' + list.length + '）</div>' +
      '<table class="tbl"><thead><tr><th>姓名</th><th>账号</th><th>角色</th><th>手机号</th><th>状态</th><th>加入日期</th><th>操作</th></tr></thead><tbody>';
    list.forEach(function (a) {
      var ops = '<button class="btn btn-sm btn-ghost" data-edit-mem="' + rid(a) + '">编辑</button> ';
      if (a.账号 !== S.user.账号) {
        ops += '<button class="btn btn-sm ' + (a.状态 === '正常' ? 'btn-warn' : 'btn-ok') + '" data-toggle="' + rid(a) + '">' +
          (a.状态 === '正常' ? '停用' : '启用') + '</button> ' +
          '<button class="btn btn-sm btn-ghost" data-remove-mem="' + rid(a) + '">移除</button>';
      } else ops += '<span class="mini-note">（我）</span>';
      html += '<tr><td><b>' + esc(a.姓名) + '</b></td><td>' + esc(a.账号) + '</td><td>' + statusTag(a.角色) + '</td>' +
        '<td>' + esc(a.手机号 || '-') + '</td><td>' + statusTag(a.状态) + '</td><td>' + esc(dayOnly(a.加入日期)) + '</td>' +
        '<td style="white-space:nowrap">' + ops + '</td></tr>';
    });
    html += '</tbody></table><p class="mini-note">账号与密码在此维护，成员凭账号密码从任意网络登录本工作台。</p></div>';
    $('main').innerHTML = html;
    $('addMemberBtn').onclick = function () { openMemberForm(null); };
    Array.prototype.forEach.call(document.querySelectorAll('[data-edit-mem]'), function (el) {
      el.onclick = function () { openMemberForm(byId('accounts', el.getAttribute('data-edit-mem'))); };
    });
    Array.prototype.forEach.call(document.querySelectorAll('[data-toggle]'), function (el) {
      el.onclick = function () {
        var a = byId('accounts', el.getAttribute('data-toggle'));
        updateRec('accounts', rid(a), { '状态': { select: a.状态 === '正常' ? '停用' : '正常' } })
          .then(function () { toast(a.状态 === '正常' ? '已停用' : '已启用', 'ok'); return refreshThen(); })
          .catch(function () { toast('操作失败', 'err'); });
      };
    });
    Array.prototype.forEach.call(document.querySelectorAll('[data-remove-mem]'), function (el) {
      el.onclick = function () {
        var a = byId('accounts', el.getAttribute('data-remove-mem'));
        openModal('确认移除成员', '<p style="line-height:1.8">确定移除成员 <b>' + esc(a.姓名) + '</b>（' + esc(a.账号) +
          '）吗？该账号将无法再登录，其历史任务与记录会保留。</p>', [
          { label: '取消', cls: 'btn-ghost', act: closeModal },
          { label: '确认移除', cls: 'btn-warn', act: function () {
            deleteRec('accounts', rid(a)).then(function () { closeModal(); toast('已移除 ' + a.姓名, 'ok'); return refreshThen(); })
              .catch(function () { toast('移除失败', 'err'); });
          } }
        ]);
      };
    });
  }
  function openMemberForm(member) {
    var isEdit = !!member;
    var roleOpts = [ROLE.LEADER, ROLE.ADMIN, ROLE.MEMBER].map(function (r) {
      return '<option' + (member && member.角色 === r ? ' selected' : '') + '>' + r + '</option>'; }).join('');
    var body =
      '<div class="field-row"><div class="field"><label>姓名 *</label><input id="m_name" value="' + esc(member ? member.姓名 : '') + '"></div>' +
      '<div class="field"><label>账号 *</label><input id="m_acc" value="' + esc(member ? member.账号 : '') + '"' + (isEdit ? ' disabled' : '') + '></div></div>' +
      '<div class="field-row"><div class="field"><label>密码 *</label><input id="m_pwd" value="' + esc(member ? member.密码 : '') + '"></div>' +
      '<div class="field"><label>角色</label><select id="m_role">' + roleOpts + '</select></div></div>' +
      '<div class="field"><label>手机号</label><input id="m_phone" value="' + esc(member ? member.手机号 : '') + '"></div>' +
      '<div class="field"><label>状态</label><select id="m_status"><option' + (!member || member.状态 === '正常' ? ' selected' : '') + '>正常</option>' +
      '<option' + (member && member.状态 === '停用' ? ' selected' : '') + '>停用</option></select></div>';
    openModal(isEdit ? '编辑成员' : '准入新成员', body, [
      { label: '取消', cls: 'btn-ghost', act: closeModal },
      { label: isEdit ? '保存' : '准入', cls: 'btn-primary', act: function () {
        var name = $('m_name').value.trim(), acc = $('m_acc').value.trim(), pwd = $('m_pwd').value.trim();
        if (!name || !acc || !pwd) { toast('请填写姓名、账号和密码', 'err'); return; }
        if (!isLeader() && $('m_role').value === ROLE.LEADER) { toast('只有团队负责人可设置负责人角色', 'err'); return; }
        if (!isEdit && S.data.accounts.some(function (a) { return a.账号 === acc; })) { toast('该账号已存在', 'err'); return; }
        var props = {
          '姓名': { text: name }, '密码': { text: pwd }, '角色': { select: $('m_role').value },
          '状态': { select: $('m_status').value }, '手机号': { phone_number: $('m_phone').value.trim() }
        };
        var done = isEdit ? updateRec('accounts', rid(member), props)
          : addRec('accounts', Object.assign({}, props, {
            '账号': { text: acc }, '加入日期': { date: todayISO() }, '备注': { text: '由' + S.user.姓名 + '准入' }
          }));
        done.then(function () { closeModal(); toast(isEdit ? '已保存' : '已准入 ' + name, 'ok'); return refreshThen(); })
          .catch(function (e) { toast('保存失败：' + (e && e.message || e), 'err'); });
      } }
    ]);
  }

  // ========== 启动 ==========
  function boot() {
    $('loginForm').addEventListener('submit', function (e) { e.preventDefault(); doLogin($('loginUser').value, $('loginPass').value); });
    $('initLink').onclick = function (e) { e.preventDefault(); openInitModal(); };
    $('logoutBtn').onclick = logout;
    $('menuToggle').onclick = function () { $('sidebar').classList.toggle('open'); };
    if (!db) { $('loginError').textContent = '云端数据服务连接失败，请检查网络后刷新页面'; return; }
    var sess = readSession();
    if (sess && sess.账号) {
      loadAllData().then(function () {
        var acc = (S.data.accounts || []).filter(function (a) { return a.账号 === sess.账号; })[0];
        if (acc && acc.状态 === '正常') { S.user = acc; enterApp(); }
        else clearSession();
      }).catch(function () { clearSession(); });
    }
  }

  boot();
})();
