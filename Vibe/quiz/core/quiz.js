/* 刷题页通用内核：渲染、判分、记录、筛选、键盘与速刷。
   页面侧只需提供 window.QUIZ_DATA（题库）与 window.QUIZ_CONFIG（key/prefsKey）。 */
(function(){
  'use strict';
  var DATA = window.QUIZ_DATA;
  var fail = function(msg){
    var el = document.getElementById('qText');
    if (el) el.textContent = msg;
  };
  if (!DATA || !DATA.questions || !DATA.questions.length) {
    fail('题库加载失败：请确认 questions.js 与本页面在同一目录。');
    return;
  }
  var META = DATA.meta || {};
  var ALL = DATA.questions;
  var BY_ID = {};
  ALL.forEach(function(q){ BY_ID[q.id] = q; });
  var CFG = window.QUIZ_CONFIG || {};
  var KEY = CFG.key || 'quiz.v1';
  var LETTERS = ['A','B','C','D'];

  // ---------- 偏好 ----------
  var PREFS_KEY = CFG.prefsKey || (KEY + '.prefs');
  var prefs = (function(){
    try {
      var o = JSON.parse(localStorage.getItem(PREFS_KEY) || '{}');
      return {fast: o.fast !== false};
    } catch (e) { return {fast: true}; }
  })();
  function savePrefs(){ try { localStorage.setItem(PREFS_KEY, JSON.stringify(prefs)); } catch (e) {} }

  // ---------- 状态 ----------
  // store[qid] = {v: 应答值, ok: true/false}；blank 的 v 为字符串，single 为下标，multi 为下标数组的 json
  var store = loadStore();
  var pending = {};                 // 多选未提交时的临时选择：qid -> [下标]
  var paper = 'all';
  var mode = 'normal';              // normal | wrong | unseen
  var shuffled = null;              // 乱序的 id 顺序
  var view = [];
  var idx = 0;
  var activeTags = loadTags();

  // ---------- 标签（不在题面展示，只用于筛题）----------
  function loadTags(){
    try {
      var raw = localStorage.getItem(KEY + '.tags');
      var a = raw ? JSON.parse(raw) : [];
      return Array.isArray(a) ? a : [];
    } catch (e) { return []; }
  }
  function saveTags(){
    try { localStorage.setItem(KEY + '.tags', JSON.stringify(activeTags)); } catch (e) {}
  }
  function hasTag(q, t){ return (q.tags || []).indexOf(t) !== -1; }
  function tagOk(q){
    if (!activeTags.length) return true;
    var facets = META.tagFacets || [];
    for (var i = 0; i < facets.length; i++) {
      var on = facets[i].values.filter(function(v){ return activeTags.indexOf(v) >= 0; });
      if (!on.length) continue;
      var hit = false;
      for (var j = 0; j < on.length; j++) if (hasTag(q, on[j])) { hit = true; break; }
      if (!hit) return false;
    }
    return true;
  }
  function countTag(t){
    var n = 0;
    for (var i = 0; i < ALL.length; i++) if (hasTag(ALL[i], t)) n++;
    return n;
  }
  function toggleTag(t){
    var i = activeTags.indexOf(t);
    if (i >= 0) activeTags.splice(i, 1); else activeTags.push(t);
    saveTags(); rebuild();
  }
  function buildFilters(){
    var box = document.getElementById('filters');
    if (!box) return;
    var facets = META.tagFacets || [];
    var html = '';
    facets.forEach(function(f){
      html += '<div class="frow"><span class="fname">' + f.label + '</span>';
      f.values.forEach(function(v){
        var n = countTag(v);
        var on = activeTags.indexOf(v) >= 0 ? ' on' : '';
        html += '<button type="button" class="fchip' + on + '" data-tag="' + v + '">' +
                v + (n ? '<em>' + n + '</em>' : '') + '</button>';
      });
      html += '</div>';
    });
    html += '<div class="fsum"><span>匹配 <b>' + view.length + '</b> 题</span>' +
            '<button type="button" class="ghost" data-clear="1">清空筛选</button></div>';
    box.innerHTML = html;
    Array.prototype.forEach.call(box.querySelectorAll('[data-tag]'), function(b){
      b.onclick = function(){ toggleTag(b.getAttribute('data-tag')); };
    });
    var clr = box.querySelector('[data-clear]');
    if (clr) clr.onclick = function(){ activeTags = []; saveTags(); rebuild(); };
  }
  function toggleFilterPanel(){
    var box = document.getElementById('filters');
    if (!box) return;
    box.classList.toggle('on');
  }

  function loadStore(){
    try {
      var raw = localStorage.getItem(KEY);
      if (!raw) return {};
      var o = JSON.parse(raw);
      return (o && typeof o === 'object') ? o : {};
    } catch (e) { return {}; }
  }
  function saveStore(){
    try { localStorage.setItem(KEY, JSON.stringify(store)); } catch (e) {}
  }

  function isDone(q){ return Object.prototype.hasOwnProperty.call(store, q.id); }
  function isRight(q){ return isDone(q) && store[q.id].ok === true; }
  function selOf(q){
    if (!isDone(q)) return pending[q.id] || [];
    var v = store[q.id].v;
    return q.type === 'multi' ? v.slice() : [v];
  }

  function norm(s){
    return String(s == null ? '' : s)
      .replace(/[\uFF01-\uFF5E]/g, function(c){ return String.fromCharCode(c.charCodeAt(0) - 0xFEE0); })
      .replace(/[−–—]/g, '-')
      .replace(/√/g, 'sqrt')
      .replace(/，/g, ',')
      .replace(/\s+/g, '')
      .replace(/^\((.*)\)$/, '$1')
      .toLowerCase();
  }

  var KOPTS = {delimiters: [
    {left: '$$', right: '$$', display: true},
    {left: '$', right: '$', display: false},
    {left: '\[', right: '\]', display: true},
    {left: '\(', right: '\)', display: false}
  ], throwOnError: false};

  // 注意：auto-render 把入口挂在 window.renderMathInElement 上，不在 window.katex 里
  function katexRender(el){
    var fn = (window.katex && window.katex.renderMathInElement) || window.renderMathInElement;
    if (typeof fn !== 'function') return false;
    try { fn(el, KOPTS); return true; } catch (e) { return false; }
  }

  function typeset(el){
    if (!el) return;
    katexRender(el);
  }

  function correctText(q){
    if (q.type === 'blank') return String((q.accept && q.accept[0]) || '');
    if (q.type === 'multi') return q.a.map(function(i){ return LETTERS[i]; }).join('');
    return LETTERS[q.a];
  }

  // ---------- 题组 ----------
  function baseList(){
    var list = ALL;
    if (activeTags.length) list = list.filter(tagOk);
    if (paper !== 'all') list = list.filter(function(q){ return q.paper === paper; });
    if (mode === 'wrong') list = list.filter(function(q){ return isDone(q) && !isRight(q); });
    if (mode === 'unseen') list = list.filter(function(q){ return !isDone(q); });
    if (shuffled) {
      var pos = {}, i;
      for (i = 0; i < shuffled.length; i++) pos[shuffled[i]] = i;
      list = list.slice().sort(function(a, b){
        var pa = pos[a.id], pb = pos[b.id];
        if (pa == null && pb == null) return a.id - b.id;
        if (pa == null) return 1;
        if (pb == null) return -1;
        return pa - pb;
      });
    }
    return list;
  }

  function rebuild(keepId){
    var cur = (keepId != null) ? keepId : (view[idx] ? view[idx].id : null);
    view = baseList();
    idx = 0;
    if (cur != null) {
      for (var i = 0; i < view.length; i++) if (view[i].id === cur) { idx = i; break; }
    }
    if (idx > view.length - 1) idx = Math.max(0, view.length - 1);
    buildFilters();
    render();
  }

  // ---------- 统计 ----------
  function renderStats(){
    var done = 0, right = 0;
    ALL.forEach(function(q){
      if (isDone(q)) { done++; if (isRight(q)) right++; }
    });
    document.getElementById('stDone').textContent = done;
    document.getElementById('stAll').textContent = ALL.length;
    document.getElementById('stRight').textContent = right;
    document.getElementById('stRate').textContent = done ? Math.round(right / done * 100) + '%' : '—';
    document.getElementById('stBar').style.width = (ALL.length ? done / ALL.length * 100 : 0) + '%';
  }

  // ---------- 渲染 ----------
  function render(){
    renderStats();
    var card = document.getElementById('card');
    var empty = document.getElementById('emptyTip');
    if (!view.length) {
      card.style.display = 'none';
      empty.style.display = '';
      empty.textContent = mode === 'wrong' ? '没有做错的题。'
        : (mode === 'unseen' ? '当前范围没有未做的题。' : '这个范围没有题目。');
      renderGrid();
      return;
    }
    card.style.display = '';
    empty.style.display = 'none';
    if (idx < 0) idx = 0;
    if (idx > view.length - 1) idx = view.length - 1;
    var q = view[idx];

    document.getElementById('qSrc').textContent = q.src || q.paper || '—';
    document.getElementById('qType').textContent = q.type === 'multi' ? '多选题'
      : (q.type === 'blank' ? '填空题' : '单选题');
    document.getElementById('qTopic').textContent = q.topic || '';

    var qc = document.getElementById('qCtx');
    if (q.ctx) { qc.style.display = ''; qc.innerHTML = q.ctx; typeset(qc); }
    else { qc.style.display = 'none'; qc.innerHTML = ''; }

    var qt = document.getElementById('qText');
    qt.innerHTML = q.q;
    typeset(qt);

    var optsBox = document.getElementById('qOpts');
    var blankBox = document.getElementById('qBlank');
    var fb = document.getElementById('feedback');
    optsBox.innerHTML = '';
    fb.className = 'fb';
    fb.innerHTML = '<div class="verdict" id="fbVerdict"></div><div class="exp" id="fbExp"></div>';
    document.getElementById('btnPrev').disabled = idx === 0;
    document.getElementById('btnNext').disabled = idx === view.length - 1;
    document.getElementById('posInfo').textContent = (idx + 1) + ' / ' + view.length;

    if (q.type === 'blank') {
      optsBox.style.display = 'none';
      blankBox.style.display = '';
      document.getElementById('qSubmitRow').style.display = '';
      var inp = document.getElementById('blankInput');
      var btn = document.getElementById('btnSubmit');
      var done = isDone(q);
      inp.disabled = done;
      btn.disabled = done;
      inp.placeholder = q.hint || '填答案';
      inp.value = done ? String(store[q.id].v) : (pending[q.id] || '');
      inp.oninput = function(){ pending[q.id] = inp.value; };
      inp.onkeydown = function(e){ if (e.key === 'Enter') { e.preventDefault(); submitBlank(); } };
      btn.textContent = '提交';
      btn.onclick = submitBlank;
      if (done) showFeedback(q);
      renderGrid();
      return;
    }

    blankBox.style.display = 'none';
    document.getElementById('qSubmitRow').style.display = (q.type === 'multi' && !isDone(q)) ? '' : 'none';
    var mbtn = document.getElementById('btnSubmit');
    mbtn.textContent = '提交答案';
    mbtn.onclick = submitMulti;
    mbtn.disabled = false;
    optsBox.style.display = '';
    var sel = selOf(q);
    q.opts.forEach(function(txt, i){
      var b = document.createElement('button');
      b.type = 'button';
      b.className = 'opt ' + (q.type === 'multi' ? 'square' : 'round');
      b.setAttribute('data-i', String(i));
      var k = document.createElement('span');
      k.className = 'k';
      k.textContent = (q.type === 'multi' && sel.indexOf(i) >= 0) ? '✓' : LETTERS[i];
      var t = document.createElement('span');
      t.className = 't';
      t.innerHTML = txt;
      b.appendChild(k); b.appendChild(t);
      if (sel.indexOf(i) >= 0) b.classList.add('sel');
      if (isDone(q)) {
        b.disabled = true;
        var good = q.type === 'multi' ? (q.a.indexOf(i) >= 0) : (q.a === i);
        if (good) b.classList.add('right');
        else if (sel.indexOf(i) >= 0) b.classList.add('wrong');
      }
      b.onclick = function(){ pick(q, i); };
      optsBox.appendChild(b);
    });
    typeset(optsBox);
    if (isDone(q)) showFeedback(q);
    renderGrid();
  }

  function showFeedback(q){
    var ok = isRight(q);
    var fb = document.getElementById('feedback');
    fb.className = 'fb show ' + (ok ? 'ok' : 'bad');
    var wrongAnswer = ok ? '' : ('你的答案：' + mineText(q) + '；');
    document.getElementById('fbVerdict').textContent = ok
      ? '✓ 正确'
      : '✗ ' + wrongAnswer + '正确答案：' + correctText(q);
    var exp = document.getElementById('fbExp');
    exp.innerHTML = q.exp || '';
    typeset(exp);
  }

  function mineText(q){
    if (q.type === 'blank') return String(store[q.id].v);
    var v = store[q.id].v;
    var arr = q.type === 'multi' ? v : [v];
    return arr.map(function(i){ return LETTERS[i]; }).join('');
  }

  // ---------- 作答 ----------
  function pick(q, i){
    if (isDone(q)) return;
    if (q.type === 'single') {
      store[q.id] = {v: i, ok: i === q.a};
      saveStore();
      render();
      if (prefs.fast && i === q.a && idx < view.length - 1) {
        var qid = q.id;
        setTimeout(function(){
          // 只在这一题仍然是当前题、仍开启速刷时前进，避免手动翻页后多跳一题
          if (!prefs.fast) return;
          if (idx < view.length - 1 && view[idx] && view[idx].id === qid) { idx++; render(); }
        }, 430);
      }
      return;
    }
    var cur = pending[q.id] || [];
    var p = cur.indexOf(i);
    if (p >= 0) cur.splice(p, 1); else cur.push(i);
    cur.sort(function(a, b){ return a - b; });
    pending[q.id] = cur;
    render();
  }

  function submitMulti(){
    var q = view[idx];
    if (!q || q.type !== 'multi' || isDone(q)) return;
    var cur = pending[q.id] || [];
    if (!cur.length) {
      document.getElementById('fbVerdict').textContent = '';
      document.getElementById('feedback').className = 'fb';
      return;
    }
    var ok = cur.length === q.a.length && cur.every(function(x, j){ return x === q.a[j]; });
    store[q.id] = {v: cur.slice(), ok: ok};
    delete pending[q.id];
    saveStore();
    render();
  }

  function submitBlank(){
    var q = view[idx];
    if (!q || q.type !== 'blank' || isDone(q)) return;
    var raw = String(pending[q.id] || '');
    if (!raw.trim()) return;
    var n = norm(raw);
    var ok = (q.accept || []).some(function(a){ return norm(a) === n; });
    store[q.id] = {v: raw.trim(), ok: ok};
    delete pending[q.id];
    saveStore();
    render();
  }

  // ---------- 导航 ----------
  function go(d){
    var n = idx + d;
    if (n < 0 || n >= view.length) return;
    idx = n;
    render();
  }

  // ---------- 题号 ----------
  function renderGrid(){
    var grid = document.getElementById('grid');
    grid.innerHTML = '';
    view.forEach(function(q, i){
      var b = document.createElement('button');
      b.type = 'button';
      b.textContent = String(q.id);
      if (isDone(q)) b.classList.add(isRight(q) ? 'done' : 'err');
      if (i === idx) b.classList.add('cur');
      b.onclick = function(){ idx = i; render(); closeDrawer(); };
      grid.appendChild(b);
    });
    document.getElementById('gridInfo').textContent = view.length + ' 题';
  }
  function openDrawer(){
    if (!view.length) return;
    document.getElementById('drawer').classList.add('open');
  }
  function closeDrawer(){ document.getElementById('drawer').classList.remove('open'); }

  // ---------- 工具栏 ----------
  var sel = document.getElementById('paperSel');
  var opts = [{k: 'all', label: '全部题目（' + ALL.length + '）'}];
  (META.papers || []).forEach(function(p){ opts.push({k: p.key, label: p.label + '（' + p.count + '）'}); });
  opts.forEach(function(o){
    var el = document.createElement('option');
    el.value = o.k;
    el.textContent = o.label;
    sel.appendChild(el);
  });
  sel.onchange = function(){ paper = sel.value; mode = 'normal'; shuffled = null; rebuild(); };

  document.getElementById('btnShuffle').onclick = function(){
    shuffled = view.map(function(q){ return q.id; });
    for (var i = shuffled.length - 1; i > 0; i--) {
      var j = Math.floor(Math.random() * (i + 1));
      var t = shuffled[i]; shuffled[i] = shuffled[j]; shuffled[j] = t;
    }
    rebuild();
  };
  document.getElementById('btnWrong').onclick = function(){
    mode = (mode === 'wrong') ? 'normal' : 'wrong';
    rebuild();
  };
  document.getElementById('btnUnseen').onclick = function(){
    mode = (mode === 'unseen') ? 'normal' : 'unseen';
    rebuild();
  };
  document.getElementById('btnReset').onclick = function(){
    if (!window.confirm('清除全部作答记录？')) return;
    store = {}; pending = {}; shuffled = null; mode = 'normal';
    saveStore();
    rebuild();
  };
  // 「更多」菜单：点外部或按 Esc 关闭
  var moreBox = document.getElementById('moreBox');
  if (moreBox) {
    document.addEventListener('click', function(e){
      if (moreBox.open && !moreBox.contains(e.target)) moreBox.open = false;
    });
    moreBox.addEventListener('click', function(e){
      var b = e.target.closest('button');
      if (b) moreBox.open = false;
    });
  }

  document.getElementById('btnFilter').onclick = toggleFilterPanel;
  function renderFast(){
    var b = document.getElementById('btnFast');
    if (!b) return;
    b.setAttribute('aria-pressed', prefs.fast ? 'true' : 'false');
    b.textContent = prefs.fast ? '速刷 · 开' : '速刷 · 关';
    b.classList.toggle('on', prefs.fast);
  }
  document.getElementById('btnFast').onclick = function(){
    prefs.fast = !prefs.fast;
    savePrefs();
    renderFast();
  };
  renderFast();
  document.getElementById('btnGrid').onclick = openDrawer;
  document.getElementById('btnCloseDrawer').onclick = closeDrawer;
  document.getElementById('mask').onclick = closeDrawer;
  document.getElementById('btnPrev').onclick = function(){ go(-1); };
  document.getElementById('btnNext').onclick = function(){ go(1); };


  // ---------- 防晕车（无障碍朗读）模式 ----------
  // 入口：quiz.html?a11y=1；只用单选题；TTS 用浏览器原生 speechSynthesis
  var A11Y = /(^|[?&])a11y=1(&|$)/.test(location.search);
  var TTS_OK = !!(window.speechSynthesis && window.SpeechSynthesisUtterance);
  var a11yList = [], a11yPos = 0, a11yCand = -1, a11yTimer = null, a11yAnswered = false;

  function plain(src){
    var s = String(src || '');
    s = s.replace(/<[^>]+>/g, ' ');
    s = s.replace(/\$\$?/g, ' ');
    s = s.replace(/\\[dt]?frac\s*\{([^{}]*)\}\s*\{([^{}]*)\}/g, ' $1 除以 $2 ');
    s = s.replace(/\\sqrt\s*\{([^{}]*)\}/g, ' 根号 $1 ');
    s = s.replace(/\^\{?2\}?/g, ' 的平方 ');
    s = s.replace(/\^\{?3\}?/g, ' 的立方 ');
    s = s.replace(/\^\{?([A-Za-z0-9]+)\}?/g, ' 的 $1 次方 ');
    var map = { '\\times': '乘', '\\cdot': '乘', '\\leq': '小于等于', '\\le': '小于等于',
      '\\geq': '大于等于', '\\ge': '大于等于', '\\neq': '不等于', '\\to': '趋于',
      '\\infty': '无穷', '\\alpha': '阿尔法', '\\beta': '贝塔', '\\gamma': '伽马',
      '\\theta': '西塔', '\\lambda': '兰布达', '\\pi': '派', '\\sum': '求和',
      '\\int': '积分', '\\ln': '自然对数', '\\sin': '正弦', '\\cos': '余弦',
      '\\tan': '正切', '\\approx': '约等于', '\\mathrm': ' ', '\\text': ' ' };
    Object.keys(map).forEach(function(k){ s = s.split(k).join(map[k]); });
    s = s.replace(/\\[a-zA-Z]+/g, ' ');
    s = s.replace(/[{}]/g, ' ');
    s = s.replace(/\s+/g, ' ').trim();
    return s;
  }

  function speakSeq(parts, done){
    if (!TTS_OK) { if (done) done(); return; }
    try { speechSynthesis.cancel(); } catch (e) {}
    var list = (parts || []).filter(function(t){ return t && String(t).trim(); });
    if (!list.length) { if (done) done(); return; }
    var i = 0;
    function next(){
      if (i >= list.length) { if (done) done(); return; }
      var u = new SpeechSynthesisUtterance(String(list[i++]));
      u.lang = 'zh-CN'; u.rate = 0.95; u.pitch = 1;
      u.onend = next; u.onerror = next;
      try { speechSynthesis.speak(u); } catch (e) { next(); }
    }
    next();
  }

  function a11yLive(text){
    var el = document.getElementById('a11yLive');
    if (el) el.textContent = text;
  }

  function a11yRender(){
    var q = a11yList[a11yPos];
    if (!q) return;
    document.getElementById('a11yPos').textContent = '第 ' + (a11yPos + 1) + ' / ' + a11yList.length + ' 题';
    var t = document.getElementById('a11yText');
    t.innerHTML = q.q; typeset(t);
    var c = document.getElementById('a11yCtx');
    if (q.ctx) { c.style.display = ''; c.innerHTML = q.ctx; typeset(c); }
    else { c.style.display = 'none'; c.innerHTML = ''; }
    var box = document.getElementById('a11yCands');
    box.innerHTML = '';
    q.opts.forEach(function(txt, i){
      var b = document.createElement('span');
      var cls = 'a11y-cand';
      if (i === a11yCand) cls += ' on';
      if (a11yAnswered) {
        if (i === q.a) cls += ' right';
        else if (i === a11yCand) cls += ' wrong';
      }
      b.className = cls;
      b.textContent = LETTERS[i];
      box.appendChild(b);
    });
    var big = document.getElementById('a11yBig');
    big.textContent = a11yAnswered ? '下一题' : '作答';
    big.setAttribute('aria-label', a11yAnswered ? '进入下一题' : '切换候选答案');
    var fb = document.getElementById('a11yFast');
    fb.textContent = prefs.fast ? '速刷 · 开' : '速刷 · 关';
    fb.classList.toggle('on', prefs.fast);
  }

  function a11ySpeakQuestion(){
    var q = a11yList[a11yPos];
    if (!q) return;
    var parts = ['第 ' + (a11yPos + 1) + ' 题，单选题。题干：' + plain(q.q)];
    if (q.ctx) parts.push('共用已知条件：' + plain(q.ctx));
    q.opts.forEach(function(t, i){ parts.push('选项 ' + LETTERS[i] + '。' + plain(t)); });
    a11yLive(parts.join(' '));
    speakSeq(parts);
  }

  function a11yNext(){
    if (a11yPos >= a11yList.length - 1) { speakSeq(['已经是最后一题了。']); return; }
    a11yPos++; a11yCand = -1; a11yAnswered = false;
    clearTimeout(a11yTimer); a11yTimer = null;
    a11yRender();
    a11ySpeakQuestion();
  }

  function a11yConfirm(){
    var q = a11yList[a11yPos];
    if (!q || a11yAnswered || a11yCand < 0) return;
    a11yTimer = null;
    var ok = a11yCand === q.a;
    store[q.id] = { v: a11yCand, ok: ok };
    saveStore(); renderStats();
    a11yAnswered = true;
    a11yRender();
    var parts = [ok ? '回答正确。' : ('回答错误。正确答案是 ' + LETTERS[q.a] + '。')];
    if (!prefs.fast || !ok) parts.push(plain(q.exp));
    a11yLive(parts.join(' '));
    speakSeq(parts, function(){ if (prefs.fast && ok) a11yNext(); });
  }

  function a11yTap(){
    var q = a11yList[a11yPos];
    if (!q) return;
    if (a11yAnswered) { a11yNext(); return; }
    a11yCand = (a11yCand + 1) % q.opts.length;
    a11yRender();
    speakSeq(['选项 ' + LETTERS[a11yCand] + '。' + plain(q.opts[a11yCand])]);
    clearTimeout(a11yTimer);
    a11yTimer = setTimeout(a11yConfirm, 1500);
  }

  function a11yBoot(){
    document.body.classList.add('a11y-on');
    var wrap = document.querySelector('.wrap');
    if (wrap) wrap.style.display = 'none';
    var sec = document.createElement('section');
    sec.id = 'a11y';
    sec.innerHTML =
      '<div class="a11y-top"><span id="a11yPos">—</span>' +
      '<button type="button" class="ghost" id="a11yFast">速刷 · 开</button>' +
      '<a class="ghost" id="a11yExit" href="?">退出朗读</a></div>' +
      '<details class="a11y-stem"><summary>题干（点击展开）</summary>' +
      '<div class="qtext" id="a11yText"></div>' +
      '<div class="ctx" id="a11yCtx" style="display:none"></div></details>' +
      '<div class="a11y-cands" id="a11yCands"></div>' +
      '<div class="a11y-actions">' +
      '<button type="button" id="a11yBig" class="a11y-big">作答</button>' +
      '<button type="button" class="ghost" id="a11yRepeat">重读</button></div>' +
      '<div class="a11y-live" id="a11yLive" aria-live="polite"></div>' +
      '<p class="a11y-tip">单击答题键切换候选，停手 1.5 秒确认。本模式只含单选题。</p>';
    document.body.appendChild(sec);

    document.getElementById('a11yBig').onclick = a11yTap;
    document.getElementById('a11yRepeat').onclick = function(){
      var q = a11yList[a11yPos];
      if (!q) return;
      if (a11yAnswered) {
        var head = (a11yCand === q.a) ? '回答正确。' : ('回答错误。正确答案是 ' + LETTERS[q.a] + '。');
        var parts = [head, plain(q.exp)];
        a11yLive(parts.join(' ')); speakSeq(parts);
      } else a11ySpeakQuestion();
    };
    document.getElementById('a11yFast').onclick = function(){
      prefs.fast = !prefs.fast; savePrefs(); a11yRender();
    };

    a11yList = ALL.filter(function(q){ return q.type === 'single'; });
    a11yPos = 0; a11yCand = -1; a11yAnswered = false;
    a11yRender();
    a11ySpeakQuestion();
  }

  // ---------- 键盘 ----------
  document.addEventListener('keydown', function(e){
    if (A11Y) return;
    var tag = e.target && e.target.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') {
      if (e.key === 'Escape') e.target.blur();
      return;
    }
    var q = view[idx];
    if (!q) return;
    var k = e.key;
    if (k === 'ArrowLeft') { e.preventDefault(); go(-1); return; }
    if (k === 'ArrowRight') { e.preventDefault(); go(1); return; }
    if (k === 'g' || k === 'G') { openDrawer(); return; }
    if (k === 'Escape') { closeDrawer(); return; }
    if (q.type === 'blank' || isDone(q)) return;
    var i = -1;
    if (/^[1-4]$/.test(k)) i = Number(k) - 1;
    else if (/^[a-dA-D]$/.test(k)) i = k.toLowerCase().charCodeAt(0) - 97;
    if (i >= 0 && i < q.opts.length) { e.preventDefault(); pick(q, i); }
  });

  rebuild();

  if (A11Y) a11yBoot();
  else {
    var tb = document.querySelector('.toolbar');
    if (tb) {
      var lnk = document.createElement('a');
      lnk.className = 'ghost only-touch'; lnk.href = '?a11y=1'; lnk.textContent = '🔊 朗读';
      lnk.title = '防晕车 / 无障碍朗读模式（只用单选题）';
      lnk.style.textDecoration = 'none';
      tb.appendChild(lnk);
    }
  }

  // KaTeX 已本地化：defer 脚本执行完（DOMContentLoaded）后统一排版一次，并解除防闪烁
  function unlockMath(){
    document.documentElement.classList.remove('math-pending');
    document.body.classList.add('math-ready');
  }
  function renderAll(){
    if (!katexRender(document.body)) return false;
    unlockMath();
    return true;
  }
  function mathFallback(){
    if (renderAll()) return;
    unlockMath();
    var tip = document.createElement('div');
    tip.className = 'offline-tip';
    tip.textContent = '公式渲染库未能加载：公式暂以 LaTeX 源码显示，刷题、判分与记录均不受影响。';
    var wrap = document.querySelector('.wrap');
    if (wrap) wrap.insertBefore(tip, wrap.firstChild);
  }
  document.addEventListener('DOMContentLoaded', function(){
    if (renderAll()) return;
    // 本地脚本理论上随 DOMContentLoaded 就绪；留一次 800ms 兜底，避免字体/解码慢时白屏
    setTimeout(mathFallback, 800);
  });
})();
