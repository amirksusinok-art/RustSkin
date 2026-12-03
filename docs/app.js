import { chanceTenths } from './rules.js';
import { animateWheel, stopAngle, wheelAudio } from './wheel.js';

const $ = selector => document.querySelector(selector);
const pages = {upgrade:'Апгрейд',shop:'Магазин',inventory:'Инвентарь',profile:'Профиль',rewards:'Бесплатный Scrap'};
const cats = ['Одежда','Оружие','Броня','Двери','Предметы базы','Инструменты','Декор'];
const tiers = {Common:'Обычный',Uncommon:'Необычный',Rare:'Редкий',Epic:'Эпический',Legendary:'Легендарный',Mythic:'Мифический'};
const money = new Intl.NumberFormat('ru');
const percent = new Intl.NumberFormat('ru', {minimumFractionDigits:1, maximumFractionDigits:1});
const formatDate = new Intl.DateTimeFormat('ru', {dateStyle:'medium',timeStyle:'short'});
const apiBase = location.hostname.endsWith('.github.io') ? 'https://rustskin-api.onrender.com' : '';
const pendingKey = 'rustskin-pending';
let token = localStorage.getItem('rustskin-session');
if (!token) {
  token = Array.from(crypto.getRandomValues(new Uint8Array(32)), byte => byte.toString(16).padStart(2,'0')).join('');
  localStorage.setItem('rustskin-session', token);
}
let current = 'upgrade';
let items = [];
let catalog = new Map();
let state;
let busy = false;
let activeRound = false;
let selected = {};
let target;
let scrap = 0;
let latest;
let quote;
let quoteTimer;
let quoteRequest = 0;
let angle = 0;
let chooser = false;
let sound = localStorage.getItem('rustskin-sound') === 'true';
let reduced = localStorage.getItem('rustskin-motion') === 'true';
let audio;
let toastTimer;
const filters = Object.fromEntries(['upgrade','shop','inventory'].map(page => [page,{query:'',category:'',rarity:'',min:'',max:'',sort:'',favorites:false,limit:12,open:false}]));
const e = value => String(value ?? '').replace(/[&<>"']/g,char => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'})[char]);
const cash = value => `${money.format(value)} <span class="unit">Scrap</span>`;
const icons = {
  plus:'<path d="M8 3v10M3 8h10"/>', down:'<path d="M8 2.5v10m-4-4 4 4 4-4"/>',
  search:'<circle cx="7" cy="7" r="4"/><path d="m10 10 3.5 3.5"/>',
  sound:'<path d="M3 6h2l4-3v10l-4-3H3zm8.5-.5a4 4 0 0 1 0 5m1.5-6.5a6 6 0 0 1 0 8"/>',
  mute:'<path d="M3 6h2l4-3v10l-4-3H3zm8 0 4 4m0-4-4 4"/>',
  motion:'<circle cx="9" cy="8" r="4.5"/><path d="M9 5.5v3l1.5 1M2 5h1M1 8h2M2 11h1"/>',
  star:'<path d="m8 2 1.8 3.8 4.2.6-3 2.9.7 4.1L8 11.5l-3.7 1.9.7-4.1-3-2.9 4.2-.6z"/>',
};
const icon = name => `<svg class="ui-icon" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.35" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${icons[name]}</svg>`;
const button = (label, action, attrs = '', kind = 'neutral') => `<button type="button" class="button ${kind}" data-action="${action}" ${attrs}>${label}</button>`;
const image = item => `<img loading="lazy" decoding="async" src="${e(item.image)}" alt="${e(item.name)}"><span class="image-fallback" hidden>Иконка недоступна</span>`;
const sum = () => Object.entries(selected).reduce((total,[id,n]) => total + catalog.get(id).price*n,scrap);
const odds = () => chanceTenths(sum(),target?.price || 0);
const waiting = () => Boolean(localStorage.getItem(pendingKey));
const reducedMotion = () => reduced || matchMedia('(prefers-reduced-motion: reduce)').matches;
const effects = () => wheelAudio(audio,()=>sound);

async function api(path, body) {
  const headers = {Authorization:`Bearer ${token}`};
  if (body) headers['Content-Type'] = 'application/json';
  const response = await fetch(`${apiBase}/api/${path}`, {method:body?'POST':'GET',headers,body:body && JSON.stringify(body),signal:AbortSignal.timeout(75000)});
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    const error = new Error(data.error || 'Сервер временно недоступен');
    error.status = response.status;
    throw error;
  }
  return data;
}

function toast(message, error = false) {
  const el = $('#alert');
  el.textContent = message;
  el.className = `toast ${error ? 'error' : ''}`;
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.hidden = true; },4500);
}

function banner(message, retry = false) {
  const node = $('#connection');
  node.hidden = !message;
  node.innerHTML = message ? `<span>${e(message)}</span>${retry ? button('Повторить','connect') : ''}` : '';
}

async function connect() {
  banner('Подключаем игровой сервер…');
  try {
    ({state} = await api('state'));
    refresh();
    const saved = localStorage.getItem(pendingKey);
    if (saved) await operation(JSON.parse(saved),true);
    if (!waiting()) banner('');
  } catch {
    banner('Игровой сервер пока недоступен. Каталог можно просматривать.',true);
  }
  refresh();
}

function headline(title) {
  return `<div class="page-head"><h1>${title}</h1></div>`;
}

function upgrade() {
  return `${headline(pages.upgrade)}
    <section class="workbench" aria-label="Колесо апгрейда">
      <section class="bench-center">
        <div class="wheel-tools">
          ${button(icon(sound?'sound':'mute'),'sound',`aria-label="Звук" title="Звук" aria-pressed="${sound}"`,'icon-button')}
          ${button(icon('motion'),'motion',`aria-label="Уменьшить анимацию" title="Уменьшить анимацию" aria-pressed="${reduced}"`,'icon-button')}
        </div>
        <div class="wheel-shell" aria-hidden="true">
          <div class="wheel-dial" id="wheel-dial">
            <img class="disk" src="./assets/disk.webp" width="720" height="720" fetchpriority="high" alt="">
            <img class="wheel-color" id="wheel-color" src="./assets/disk-alternate.webp" width="720" height="720" alt="">
          </div>
          <img class="pointer" src="./assets/pointer.webp" alt="">
        </div>
      </section>
      <div class="bench-controls">
        <section class="bench-side stake-side">
          <div class="bench-title"><h2>Ставка</h2><strong id="stake-total"></strong></div>
          <div class="stake-controls">
            ${button(`${icon('plus')} Из инвентаря`,'chooser',`aria-controls="chooser" aria-expanded="${chooser}"`)}
            <label class="scrap-field" for="scrap"><input id="scrap" type="number" aria-label="Добавить Scrap" min="0" max="${state?.balance || 0}" step="1" value="${scrap || ''}" placeholder="0"><span>Scrap</span></label>
          </div>
          <div id="stake-preview"></div>
          <div id="chooser" class="chooser" ${chooser?'':'hidden'} aria-label="Выбор предметов ставки"><div id="chooser-items"></div></div>
        </section>
        <section class="bench-side target-side">
          <div class="bench-title"><h2>Цель</h2><strong id="target-total"></strong></div>
          <div id="target-preview"></div>
        </section>
        <div class="bench-action">
          <div class="chance" aria-live="polite"><span>Шанс успеха</span> <strong id="chance"></strong></div>
          ${button('Крутить колесо','upgrade','id="spin"','primary')}
          <div id="result" class="round-status" aria-live="polite"></div>
        </div>
      </div>
    </section>
    ${catalogSection('Каталог')}`;
}

function renderRound() {
  const candidate = odds();
  const fingerprint = JSON.stringify([selected,target?.id,scrap]);
  const verified = quote?.key===fingerprint ? quote.chance : undefined;
  const chance = latest?.chance ?? verified ?? candidate;
  const level = chance / 10;
  $('#stake-total').innerHTML = cash(sum());
  $('#target-total').innerHTML = target ? cash(target.price) : '—';
  $('#chance').textContent = chance ? `${percent.format(level)}%` : '—';
  const stage = $('.bench-center');
  stage.dataset.wheel = latest && !busy ? (latest.won?'win':'loss') : '';
  $('#wheel-dial').style.rotate = `${angle}deg`;
  const from = Math.min(50,level);
  const to = Math.max(50,level);
  const alternate = $('#wheel-color');
  alternate.hidden = !chance || level===50;
  alternate.style.maskImage = `conic-gradient(transparent 0 ${from}%, #000 ${from}% ${to}%, transparent ${to}% 100%)`;
  $('#spin').disabled = busy || !verified || !state || waiting() || Boolean(latest);
  $('#spin').hidden = Boolean(latest && !busy);
  $('#spin').textContent = activeRound ? (latest?'Колесо вращается…':'Запускаем…') : 'Крутить колесо';
  $('#scrap').disabled = busy || !state;
  $('#stake-preview').innerHTML = Object.keys(selected).length ? `<div class="stake-stack">${Object.entries(selected).map(([id,count]) => {
    const item = catalog.get(id);
    return `<div class="stake-item"><div class="tiny-image">${image(item)}</div><span>${e(item.name)} <b>×${count}</b></span>${button('−','remove',`data-id="${item.id}" aria-label="Убрать ${e(item.name)}" ${busy?'disabled':''}`)}</div>`;
  }).join('')}</div>` : '';
  const targetLink = `<a class="button catalog-link" href="#catalog-list">${target?'Сменить':'Из каталога'} ${icon('down')}</a>`;
  $('#target-preview').innerHTML = target ? `<div class="target-card ${target.rarity.toLowerCase()}"><div class="target-image">${image(target)}</div><div><strong>${e(target.name)}</strong><small>${tiers[target.rarity]}</small></div>${targetLink}</div>`
    : targetLink;
  const inventory = items.filter(item => state?.inventory[item.id]);
  $('#chooser-items').innerHTML = inventory.length ? `<div class="chooser-grid">${inventory.map(item =>
    `<div class="chooser-item"><div class="tiny-image">${image(item)}</div><div><strong>${e(item.name)}</strong><small>${selected[item.id] || 0} / ${state.inventory[item.id]}</small></div>${button('+','add',`data-id="${item.id}" aria-label="Добавить ${e(item.name)}" ${busy || (selected[item.id] || 0) >= state.inventory[item.id] ? 'disabled' : ''}`)}</div>`).join('')}</div>`
    : '<div class="empty">В инвентаре пока пусто. <a href="#shop">Перейти в магазин</a></div>';
  $('#result').classList.toggle('visually-hidden',activeRound);
  if (activeRound) $('#result').textContent = latest ? 'Колесо вращается…' : 'Запускаем апгрейд…';
  else if (busy) $('#result').textContent = '';
  else if (latest) {
    const outcome = latest.training ? 'Учебная попытка · начислено 150 Scrap' :
      latest.won ? `Успех · получен ${catalog.get(latest.target).name}` : 'Неудача · ставка списана';
    const delta = !latest.training && latest.scrap ? ` · −${money.format(latest.scrap)} Scrap` : '';
    $('#result').innerHTML = `<div class="result ${latest.won?'win':'loss'}"><strong>${e(outcome + delta)}</strong><div>${button('Ещё раз','reset')}<a href="#inventory">В инвентарь</a></div></div>`;
  } else $('#result').textContent = sum() && target && !chance ? 'Цель должна быть дороже ставки.' : (chance ? 'Ставка спишется при запуске.' : '');
  if (!busy && !latest && state && candidate && verified===undefined && quote?.key!==fingerprint) {
    const request = ++quoteRequest;
    clearTimeout(quoteTimer);
    const payload = {items:{...selected},target:target.id,scrap};
    quoteTimer = setTimeout(async ()=>{
      try {
        const {chance: confirmed} = await api('quote',payload);
        if (request===quoteRequest) quote = {key:fingerprint,chance:confirmed};
      } catch (error) {
        if (request===quoteRequest) {
          quote = {key:fingerprint,chance:0};
          toast(error.message,true);
        }
      }
      if (current==='upgrade' && request===quoteRequest && !busy) {
        $('#spin').disabled = !quote?.chance || waiting() || Boolean(latest);
        $('#chance').textContent = quote?.chance ? `${percent.format(quote.chance/10)}%` : '—';
      }
    },160);
  }
}

function catalogSection(title, standalone = false) {
  return `<section id="catalog-list" class="catalog" aria-label="${title}">
    ${standalone?'':`<div class="section-head"><h2>${title}</h2></div>`}
    ${filterBar()}<div id="cards"></div></section>`;
}

function browse() {
  if (current==='shop') return headline('Магазин') + catalogSection('Магазин',true);
  return headline('Инвентарь') + catalogSection('Инвентарь',true) +
    (state ? historyPanel('История предметов',state.history.filter(entry=>['buy','upgrade'].includes(entry.type)),true) : '');
}

function filterBar() {
  const f = filters[current];
  const select = (name,label,list) => `<select aria-label="${label}" name="${name}">${list.map(([val,text]) =>
    `<option value="${val}" ${f[name]===val?'selected':''}>${text}</option>`).join('')}</select>`;
  return `<div class="filter-panel">
    <label class="search">${icon('search')}<input type="search" name="query" placeholder="Поиск скина" aria-label="Поиск по названию" value="${e(f.query)}"></label>
    ${select('sort','Сортировка',[['','По умолчанию'],['low','Сначала дешевле'],['high','Сначала дороже'],['new','Сначала новые'],['popular','Популярные в профиле']])}
    <details ${f.open?'open':''}><summary>Фильтры</summary><div class="extra-filters">
      ${select('rarity','Редкость',[['','Все редкости'],...Object.entries(tiers)])}
      <input type="number" name="min" min="0" placeholder="От, Scrap" aria-label="Минимум Scrap" value="${e(f.min)}">
      <input type="number" name="max" min="0" placeholder="До, Scrap" aria-label="Максимум Scrap" value="${e(f.max)}">
      <label class="favorite-filter"><input type="checkbox" name="favorites" ${f.favorites?'checked':''}> Избранное</label>
    </div></details>
    <div class="categories" aria-label="Категории">${['Все категории',...cats].map((name,index) => {
      const id = index ? String(index-1) : '';
      return `<button type="button" data-action="category" data-id="${id}" aria-pressed="${f.category===id}">${name}</button>`;
    }).join('')}</div></div>`;
}

function renderCatalog() {
  const f = filters[current];
  const query = f.query.trim().toLowerCase();
  const list = items.filter(item => (current!=='inventory'||state?.inventory[item.id]) &&
    (!query||`${item.name} ${item.base}`.toLowerCase().includes(query)) &&
    (f.category===''||+f.category===item.category) && (!f.rarity||f.rarity===item.rarity) &&
    item.price>=+f.min && item.price<=(f.max===''?Infinity:+f.max) && (!f.favorites||state?.favorites.includes(item.id)));
  const sort = {low:(a,b)=>a.price-b.price,high:(a,b)=>b.price-a.price,new:(a,b)=>b.date.localeCompare(a.date),
    popular:(a,b)=>(state?.popularity?.[b.id]||0)-(state?.popularity?.[a.id]||0)}[f.sort];
  if (sort) list.sort(sort);
  $('#cards').innerHTML = list.length ? `<div class="cards">${list.slice(0,f.limit).map(card).join('')}</div>
    ${list.length>f.limit?`<div class="more">${button('Показать ещё','more')}</div>`:''}` :
    `<div class="empty">${current==='inventory'&&!state?'Инвентарь загрузится после подключения.':'Предметы не найдены.'}</div>`;
}

function card(item) {
  const owned = state?.inventory[item.id]||0;
  const favorite = state?.favorites.includes(item.id);
  const picked = current==='upgrade'&&target?.id===item.id;
  const label = current==='upgrade'?(picked?'Выбрано':'Выбрать'):current==='shop'?'Купить':'В ставку';
  const action = current==='upgrade'?'target':current==='shop'?'buy':'add';
  const disabled = busy || (action==='buy'&&(!state||item.price>state.balance)) || (action==='add'&&(selected[item.id]||0)>=owned);
  return `<article class="card ${item.rarity.toLowerCase()} ${picked?'picked':''}">
    <div class="card-art">${image(item)}<small>${tiers[item.rarity]}</small>
      ${button(icon('star'),'favorite',`data-id="${item.id}" aria-label="Избранное · ${e(item.name)}" aria-pressed="${Boolean(favorite)}" ${!state||busy?'disabled':''}`,'star')}
      ${current==='inventory'?`<span class="quantity">×${owned}</span>`:''}</div>
    <div class="card-body"><h3>${e(item.name)}</h3><span>${e(item.base)}</span><div class="card-bottom"><strong>${cash(item.price)}</strong>
    ${button(label,action,`data-id="${item.id}" aria-label="${label} · ${e(item.name)}" ${disabled?'disabled':''}`)}</div></div></article>`;
}

function profile() {
  const head = headline('Профиль');
  if (!state) return head + '<div class="empty">Профиль появится после подключения к серверу.</div>';
  const total = Object.entries(state.inventory).reduce((n,[id,qty]) => n+(catalog.get(id)?.price||0)*qty,0);
  const best = catalog.get(state.best);
  const stats = [['Апгрейды',state.count],['Победы',state.wins],['Неудачи',state.count-state.wins],['Инвентарь',cash(total)]];
  const badges = [['first','Первая победа'],['streak','Три победы подряд'],['collector','Коллекционер'],['legend','Легендарный предмет']];
  const collections = ['Heat Seeker','Whiteout','Island Assault Team'];
  return `${head}<div class="panel profile-banner"><div class="avatar">${e(state.avatar)}</div><div><h2>${e(state.nickname)}</h2><p>Уровень ${1+Math.floor(state.count/5)} · ${cash(state.balance)}</p></div>
    <form id="profile-form"><input name="nickname" aria-label="Ник" value="${e(state.nickname)}" maxlength="24" required>
    <select name="avatar" aria-label="Аватар">${['RS','⚙','◆','▲'].map(symbol=>`<option ${state.avatar===symbol?'selected':''}>${symbol}</option>`).join('')}</select>
    <button class="button neutral" ${busy?'disabled':''}>Сохранить</button></form></div>
    <div class="stats">${stats.map(([label,value])=>`<div class="panel"><span>${label}</span><strong>${value}</strong></div>`).join('')}</div>
    <div class="profile-grid">
      <section class="panel"><h2>Лучший дроп</h2><p>${best?`${e(best.name)} · ${cash(best.price)}`:'Появится после первой победы.'}</p>
      <h2>Достижения</h2><ul class="simple-list">${badges.map(([id,label])=>`<li>${label}<span>${state.badges.includes(id)?'Получено':'100 Scrap'}</span></li>`).join('')}</ul></section>
      <section class="panel"><h2>Коллекции</h2><ul class="simple-list">${collections.map(label=>{
        const set = items.filter(item=>item.name.startsWith(label));
        return `<li>${label}<span>${set.filter(item=>state.inventory[item.id]).length} / ${set.length}</span></li>`;
      }).join('')}</ul><a href="#shop">В магазин ↗</a></section>
    </div>
    ${historyPanel('История операций',state.history)}`;
}

function historyPanel(title, entries, inventory = false) {
  return `<section class="panel history" aria-label="${title}"><h2>${title}</h2>${entries.length ? `<ol class="simple-list">${entries.map(entry=>{
    const delta = entry.amount ? `${entry.amount>0?'+':'−'}${cash(Math.abs(entry.amount))}` : '—';
    const used = entry.items ? Object.entries(entry.items).map(([id,quantity])=>`${catalog.get(id)?.name || id} ×${quantity}`).join(', ') : '';
    return `<li><div><strong>${e(entry.label)}</strong>${used ? `<small>Ставка · ${e(used)}</small>` : ''}<small>${formatDate.format(new Date(entry.timestamp))}</small></div>
    ${inventory ? '' : `<div>${delta}<small>Баланс ${cash(entry.balance)}</small></div>`}</li>`;
  }).join('')}</ol>` : '<p>Операций пока нет.</p>'}</section>`;
}

function rewards() {
  const unavailable = !state || busy;
  const wasDaily = state?.daily === state?.today;
  const wasWeekly = state?.weekly === state?.currentWeek;
  const attempts = state?.week === state?.currentWeek ? state?.weekAttempts || 0 : 0;
  return `${headline('Бесплатный Scrap')}
    <div class="rewards-grid">
      <section class="panel reward"><div><h2>Ежедневная награда</h2><p>Обновляется в 00:00 UTC.</p></div><strong>${cash(250)}</strong>${button(wasDaily&&state?'Получено':'Получить','daily',unavailable||wasDaily?'disabled':'','primary')}</section>
      <section class="panel reward"><div><h2>Еженедельное задание</h2><p>Попытки апгрейда · ${Math.min(attempts,3)} из 3</p></div><strong>${cash(400)}</strong>${button(wasWeekly&&state?'Получено':'Получить','weekly',unavailable||wasWeekly||attempts<3?'disabled':'','primary')}</section>
      <section class="panel reward"><div><h2>Учебная попытка</h2><p>Шанс 60%. Предметы остаются в инвентаре.</p></div><strong>${cash(150)}</strong>${button(state?.tutorial?'Пройдено':'Начать обучение','training',unavailable||state?.tutorial?'disabled':'','primary')}</section>
      <section class="panel reward"><div><h2>Промокод</h2><p><b>WORKSHOP</b> действует до 3 января 2027 г., 00:00 UTC.</p></div><strong>${cash(200)}</strong>
      <form id="promo-form"><input name="code" aria-label="Промокод" placeholder="Введите код" pattern="[A-Za-z0-9]+" maxlength="32" required ${unavailable||state?.promo?'disabled':''}><button class="button neutral" ${unavailable||state?.promo?'disabled':''}>${state?.promo?'Активирован':'Активировать'}</button></form></section>
    </div>`;
}

function refresh() {
  $('#balance').textContent = state?money.format(state.balance):'—';
  document.querySelectorAll('nav a').forEach(link => {
    if (link.hash===`#${current}`) link.setAttribute('aria-current','page');
    else link.removeAttribute('aria-current');
  });
  document.title = `RustSkin — ${pages[current]}`;
  $('#screen').innerHTML = ({upgrade,shop:browse,inventory:browse,profile,rewards})[current]();
  if (current==='upgrade') renderRound();
  if (filters[current]) renderCatalog();
}

async function animate(result) {
  latest = result;
  target = catalog.get(result.target);
  if (result.training && current==='rewards') {
    current = 'upgrade';
    history.replaceState(null,'','#upgrade');
    refresh();
    window.scrollTo(0,0);
  }
  if (current!=='upgrade') return;
  renderRound();
  const stage = $('.bench-center');
  const workbench = $('.workbench');
  const surface = workbench.offsetHeight < window.innerHeight - 24 ? workbench : stage;
  const bounds = surface.getBoundingClientRect();
  if (bounds.top < 12 || bounds.bottom > window.innerHeight - 12) {
    surface.scrollIntoView({block:'center',behavior:reducedMotion()?'instant':'smooth'});
  }
  angle = await animateWheel({
    stage, dial:$('#wheel-dial'), pointer:$('.pointer'), start:angle,
    result, reducedMotion, audio:effects(),
  });
}

async function operation(body,recovering=false) {
  if (busy) return;
  if (!recovering && waiting()) return toast('Сначала подтвердите предыдущую операцию.',true);
  busy = true;
  activeRound = ['upgrade','training'].includes(body.action);
  localStorage.setItem(pendingKey,JSON.stringify(body));
  refresh();
  try {
    const response = await api('action',body);
    if (response.result && !recovering) await animate(response.result);
    state = response.state;
    if (response.result) {
      latest = response.result;
      target = catalog.get(latest.target);
      angle = stopAngle(latest.roll);
      selected = {};
      scrap = 0;
      quote = undefined;
      if (recovering || current!=='upgrade') toast(latest.won?'Апгрейд удался':'Апгрейд не удался');
    } else {
      const message = {buy:'Предмет добавлен в инвентарь',daily:'Начислено 250 Scrap',weekly:'Начислено 400 Scrap',promo:'Начислено 200 Scrap',profile:'Профиль сохранён'}[body.action];
      if (message) toast(message);
    }
    localStorage.removeItem(pendingKey);
    banner('');
  } catch (error) {
    if (error.status && error.status<500 && error.status!==429) localStorage.removeItem(pendingKey);
    else banner('Связь прервалась. Повторите подключение, чтобы проверить операцию.',true);
    toast(error.message,true);
  } finally {
    const showOutcome = activeRound && latest && current==='upgrade';
    busy = false;
    activeRound = false;
    refresh();
    if (showOutcome) {
      $('.result button')?.focus({preventScroll:true});
      if (matchMedia('(max-width: 700px)').matches) $('#result').scrollIntoView({block:'nearest',behavior:reducedMotion()?'instant':'smooth'});
    }
  }
}

function handleRoute() {
  const page = location.hash.slice(1);
  if (['main','catalog-list'].includes(page)) {
    if (!$('#catalog-list')) refresh();
    return;
  }
  current = Object.hasOwn(pages,page)?page:'upgrade';
  refresh();
  window.scrollTo(0,0);
}

function resetResult() {
  quote = undefined;
  quoteRequest += 1;
  clearTimeout(quoteTimer);
  latest = undefined;
}

document.addEventListener('click',event => {
  const control = event.target.closest('[data-action]');
  if (!control) return;
  const {action,id} = control.dataset;
  if (action==='connect') return void connect();
  if (action==='sound') {
    sound = !sound;
    localStorage.setItem('rustskin-sound',sound);
    if (sound && window.AudioContext) {
      audio ??= new AudioContext();
      void audio.resume().then(()=>effects().tick(.5)).catch(()=>{});
    }
    control.setAttribute('aria-pressed',sound);
    control.innerHTML = icon(sound?'sound':'mute');
    return;
  }
  if (action==='motion') {
    reduced = !reduced;
    localStorage.setItem('rustskin-motion',reduced);
    control.setAttribute('aria-pressed',reduced);
    return;
  }
  if (action==='more') {
    const f = filters[current];
    const previousLimit = f.limit;
    f.limit += 12;
    renderCatalog();
    document.querySelectorAll('.card .card-bottom button')[previousLimit]?.focus({preventScroll:true});
    return;
  }
  if (action==='category') {
    filters[current].category = id;
    filters[current].limit = 12;
    document.querySelectorAll('[data-action="category"]').forEach(category=>category.setAttribute('aria-pressed',category===control));
    renderCatalog();
    return;
  }
  if (busy) return;
  if (action==='chooser') {
    chooser = !chooser;
    $('#chooser').hidden = !chooser;
    const trigger = $('[aria-controls="chooser"]');
    trigger.setAttribute('aria-expanded',chooser);
    if (chooser) $('#chooser').scrollIntoView({block:'nearest'});
    else trigger.focus();
    return;
  }
  if (action==='add' || action==='remove') {
    resetResult();
    if (action==='add' && (selected[id]||0)<(state?.inventory[id]||0)) selected[id]=(selected[id]||0)+1;
    if (action==='remove' && selected[id] && !--selected[id]) delete selected[id];
    if (current==='upgrade') {
      renderRound();
      document.querySelector(`[data-action="${action}"][data-id="${id}"]:not(:disabled)`)?.focus({preventScroll:true});
    } else {
      toast('Предмет добавлен в ставку');
      renderCatalog();
    }
    return;
  }
  if (action==='target' || action==='reset') {
    resetResult();
    if (action==='target') target = catalog.get(id);
    renderRound();
    renderCatalog();
    if (action==='target') {
      chooser = false;
      $('#chooser').hidden = true;
      $('[aria-controls="chooser"]').setAttribute('aria-expanded',false);
      $('#target-preview a').focus({preventScroll:true});
      $('.target-side').scrollIntoView({block:'nearest',behavior:reducedMotion()?'instant':'smooth'});
    }
    else $('#scrap').focus();
    return;
  }
  if (!state) return;
  if (['training','upgrade'].includes(action) && sound && window.AudioContext) {
    audio ??= new AudioContext();
    void audio.resume().catch(()=>{});
  }
  const body = {id:crypto.randomUUID(),action};
  if (action==='upgrade') Object.assign(body,{items:selected,target:target.id,scrap,chance:quote.chance});
  if (['buy','favorite'].includes(action)) body.target = id;
  void operation(body);
});

function filterInput(event) {
  const field = event.target;
  const f = filters[current];
  if (f && Object.hasOwn(f,field.name) && field.closest('.filter-panel')) {
    const updateEvent = field.matches('select, input[type="checkbox"]') ? 'change' : 'input';
    if (event.type!==updateEvent) return;
    f[field.name] = field.type==='checkbox'?field.checked:field.value;
    f.limit = 12;
    renderCatalog();
  }
  if (field.id==='scrap' && event.type==='input') {
    resetResult();
    scrap = Math.max(0,Math.min(state?.balance||0,Math.floor(Number(field.value)||0)));
    if (field.value && Number(field.value)!==scrap) field.value=scrap;
    renderRound();
  }
}

document.addEventListener('input',filterInput);
document.addEventListener('change',filterInput);
document.addEventListener('toggle',event=>{
  if (event.target.isConnected && event.target.matches?.('.filter-panel details')) filters[current].open = event.target.open;
},true);
document.addEventListener('error',event=>{
  if (event.target instanceof HTMLImageElement && event.target.nextElementSibling?.classList.contains('image-fallback')) {
    event.target.hidden = true;
    event.target.nextElementSibling.hidden = false;
  }
},true);
document.addEventListener('submit',event=>{
  const form = event.target;
  if (!['promo-form','profile-form'].includes(form.id)) return;
  event.preventDefault();
  const data = Object.fromEntries(new FormData(form));
  if (form.id==='promo-form') void operation({id:crypto.randomUUID(),action:'promo',code:data.code.trim().toUpperCase()});
  else void operation({id:crypto.randomUUID(),action:'profile',nickname:data.nickname,avatar:data.avatar});
});
window.addEventListener('hashchange',handleRoute);

try {
  const response = await fetch('./catalog.json');
  if (!response.ok) throw new Error();
  items = await response.json();
  catalog = new Map(items.map(item=>[item.id,item]));
  handleRoute();
  void connect();
} catch {
  banner('Каталог не загрузился. Обновите страницу.');
}
