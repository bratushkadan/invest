import React, { useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import './styles.css';
import { calculateBond, loadSettings, moscowToday, parseSettings, saveSettings } from './calculations.js';

const number = (value, digits = 2) => value == null ? '—' : new Intl.NumberFormat('ru-RU', { minimumFractionDigits: digits, maximumFractionDigits: digits }).format(value);
const percent = value => value == null ? '—' : `${number(value)} %`;
const money = (value, currency) => value == null ? '—' : `${number(value)} ${currency === 'RUB' ? '₽' : currency || ''}`;
const date = value => value ? new Intl.DateTimeFormat('ru-RU').format(new Date(`${value}T12:00:00`)) : '—';
const timestamp = value => value ? new Intl.DateTimeFormat('ru-RU', { dateStyle: 'short', timeStyle: 'short' }).format(new Date(value)) : '—';

function Icon({ name, size = 20, ...props }) {
  const paths = {
    chart: <><path d="M4 19h16M7 15v-4m5 4V5m5 10V8" /></>,
    grid: <><rect x="4" y="4" width="6" height="6" rx="1"/><rect x="14" y="4" width="6" height="6" rx="1"/><rect x="4" y="14" width="6" height="6" rx="1"/><rect x="14" y="14" width="6" height="6" rx="1"/></>,
    calculator: <><rect x="5" y="3" width="14" height="18" rx="3"/><path d="M8 7h8M8 11h1m6 0h1m-8 4h1m6 0h1m-8 3h1m6 0h1"/></>,
    plus: <path d="M12 5v14M5 12h14"/>,
    refresh: <><path d="M20 11a8 8 0 0 0-14-5L3 9m0-5v5h5M4 13a8 8 0 0 0 14 5l3-3m0 5v-5h-5"/></>,
    trash: <><path d="M3 6h18M9 6V3h6v3M6 6l1 15h10l1-15M10 10v7m4-7v7"/></>,
    arrow: <path d="M5 12h14m-5-5 5 5-5 5"/>,
    shield: <><path d="m12 3 8 3v6c0 5-8 9-8 9s-8-4-8-9V6z"/><path d="m8 12 3 3 5-6"/></>,
  };
  return <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" {...props}>{paths[name]}</svg>;
}

async function request(path, options = {}) {
  const response = await fetch(`/api${path}`, { ...options, headers: { 'Content-Type': 'application/json', ...options.headers } });
  if (response.status === 204) return null;
  let data;
  try { data = await response.json(); } catch { throw new Error('Сервер вернул неожиданный ответ. Проверьте, что Go-сервис запущен.'); }
  if (!response.ok) throw new Error(data.error || 'Не удалось выполнить запрос.');
  return data;
}

function Metric({ label, children, hint }) {
  return <div className="metric"><dt>{label}</dt><dd>{children}</dd>{hint && <small>{hint}</small>}</div>;
}

function BondCard({ bond: b, settings, today, busy, onRemove, onRefresh }) {
  const calculation = calculateBond(b, settings, today);
  const months = b.couponPeriodMonths == null ? '—' : number(b.couponPeriodMonths, Number.isInteger(b.couponPeriodMonths) ? 0 : 1);
  const [confirmDelete, setConfirmDelete] = useState(false);
  return <article className="bond-card" aria-label={b.name}>
    <header className="card-header">
      <div className="bond-symbol"><Icon name="chart" size={24}/></div>
      <div className="bond-identity"><h2>{b.name || b.ticker}</h2><span className="ticker">{b.ticker}</span></div>
      <button className="icon-button delete-button" aria-label={`Удалить ${b.ticker}`} title="Удалить облигацию" disabled={busy} onClick={() => setConfirmDelete(v => !v)}><Icon name="trash" size={18}/></button>
    </header>
    {confirmDelete && <div className="delete-confirm"><span>Удалить из списка?</span><button disabled={busy} onClick={onRemove}>Удалить</button><button onClick={() => setConfirmDelete(false)}>Отмена</button></div>}
    <div className="badges"><span className="badge"><Icon name="shield" size={13}/>{b.listingLevel || 'Листинг: нет данных'}</span><span className="rating" title="В используемом ответе ISS нет подтверждённого кредитного рейтинга">Рейтинг: {b.creditRating || 'нет данных'}</span></div>
    <div className="card-highlight">
      <div><span>Купон к текущей цене <span className="annual-label">/ год</span></span><strong className="yield">{percent(calculation.annualCouponYield)}</strong><small>После НДФЛ · с комиссией</small></div>
      <div><span>Текущая стоимость</span><strong>{money(calculation.purchasePrice, b.currency)}</strong><small>{b.currentPrice == null ? 'Нет доступной котировки' : `Цена ${money(b.currentPrice, b.currency)} + комиссия ${money(calculation.commissionAmount, b.currency)} · без НКД`}</small></div>
      <div className="ytm-column"><span>Доходность к погашению <span className="annual-label">/ год</span></span><strong className="yield">{percent(calculation.yieldToMaturity)}</strong><small>{calculation.ytmReason || `Простая · без реинвестирования${calculation.ldvApplied ? ' · ЛДВ учтена' : ''}`}</small></div>
    </div>
    <dl className="metrics">
      <Metric label="Номинал">{money(b.faceValue, b.currency)}</Metric>
      <Metric label="Дата погашения">{date(b.maturityDate)}</Metric>
      <Metric label="Периодичность выплат" hint="Месяцы — приблизительно, по числу выплат в год">{b.couponPeriodMonths != null ? '≈ ' : ''}{months} мес. / {number(b.couponPeriodDays, 0)} дн.</Metric>
      <Metric label="Следующий купон">{date(b.nextCoupon)}</Metric>
      <Metric label="Ставка купона" hint={`После НДФЛ: ${percent(calculation.netCouponRate)} годовых`}>{percent(b.couponRate)}<small className="inline-note"> годовых</small></Metric>
      <Metric label="Сумма купона после НДФЛ" hint={`До НДФЛ: ${money(b.couponValue, b.currency)}`}>{money(calculation.netCoupon, b.currency)}</Metric>
      <Metric label="Накопленный купон (НКД)">{money(b.accruedInterest, b.currency)}</Metric>
      <Metric label="Стоимость с НКД и комиссией">{money(calculation.dirtyPurchasePrice, b.currency)}</Metric>
      <Metric label="Прибыль за весь срок" hint={calculation.totalReturnPercent == null ? calculation.ytmReason : `${percent(calculation.totalReturnPercent)} за ${number(calculation.holdingPeriodYears)} лет · после НДФЛ`}>{money(calculation.totalProfit, b.currency)}</Metric>
      <Metric label="Эффективная доходность, % годовых" hint={calculation.ytmReason || calculation.effectiveYieldReason || 'Для сравнения по датам выплат; не прогноз реинвестирования'}>{percent(calculation.effectiveYieldToMaturity)}</Metric>
    </dl>
    <footer className="card-footer"><div><span>{b.priceSource === 'last' ? 'Последняя сделка' : b.priceSource === 'previous_close' ? 'Предыдущее закрытие' : 'Котировка недоступна'}{b.board ? ` · ${b.board}` : ''}</span>{b.quoteTime && <small>Данные торгов: {b.quoteTime} МСК</small>}<small>Загружено: {timestamp(b.updatedAt)}</small></div><button className="icon-button" title="Обновить данные" aria-label={`Обновить ${b.ticker}`} disabled={busy} onClick={onRefresh}><Icon name="refresh" size={17} className={busy ? 'spin' : ''}/></button></footer>
  </article>;
}

function App() {
  const calculator = window.location.pathname === '/bonds';
  const [bonds, setBonds] = useState([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [ticker, setTicker] = useState('');
  const [adding, setAdding] = useState(false);
  const [busy, setBusy] = useState(new Set());
  const [settings, setSettings] = useState(loadSettings);
  const [today, setToday] = useState(moscowToday);
  const parsedSettings = parseSettings(settings);
  const input = useRef(null);

  useEffect(() => { saveSettings(settings); }, [settings]);
  useEffect(() => { const id = setInterval(() => setToday(moscowToday()), 60_000); return () => clearInterval(id); }, []);

  async function load(signal) {
    setLoading(true); setLoadError('');
    try { const data = await request('/bonds', { signal }); setBonds(data); }
    catch (e) { if (e.name !== 'AbortError') setLoadError(e.message); }
    finally { if (!signal?.aborted) setLoading(false); }
  }
  useEffect(() => { const controller = new AbortController(); load(controller.signal); return () => controller.abort(); }, []);

  async function add(event) {
    event.preventDefault(); if (adding || !ticker.trim()) return;
    setAdding(true); setError(''); setNotice('');
    try {
      const b = await request('/bonds', { method: 'POST', body: JSON.stringify({ ticker: ticker.trim() }) });
      setBonds(items => [...items.filter(item => item.ticker !== b.ticker), b]); setTicker(''); setNotice(`${b.name} добавлена в список.`); input.current?.focus();
    } catch (e) { setError(e.message); }
    finally { setAdding(false); }
  }
  async function change(b, action) {
    setBusy(items => new Set(items).add(b.ticker)); setError(''); setNotice('');
    try {
      const result = await request(`/bonds/${encodeURIComponent(b.ticker)}${action === 'refresh' ? '/refresh' : ''}`, { method: action === 'refresh' ? 'POST' : 'DELETE' });
      setBonds(items => action === 'refresh' ? items.map(item => item.ticker === b.ticker ? result : item) : items.filter(item => item.ticker !== b.ticker));
      setNotice(action === 'refresh' ? `Данные ${b.ticker} обновлены.` : `${b.ticker} удалена из списка.`);
    } catch (e) { setError(e.message); }
    finally { setBusy(items => { const next = new Set(items); next.delete(b.ticker); return next; }); }
  }
  const nextCoupon = bonds.map(b => b.nextCoupon).filter(d => d && d >= today).sort()[0];
  return <div className="app-shell">
    <aside className="sidebar">
      <a href="/" className="brand"><span className="brand-mark"><Icon name="chart" size={23}/></span>инвест<span className="brand-dot">.</span></a>
      <div className="nav-caption">РАБОЧЕЕ ПРОСТРАНСТВО</div>
      <nav aria-label="Главная навигация"><a className={!calculator ? 'nav-item active' : 'nav-item'} href="/" aria-current={!calculator ? 'page' : undefined}><Icon name="grid"/>Обзор</a><a className={calculator ? 'nav-item active' : 'nav-item'} href="/bonds" aria-current={calculator ? 'page' : undefined}><Icon name="calculator"/><span>Калькулятор облигаций<small>Постоянный доход</small></span></a></nav>
      <div className="sidebar-bottom"><span className="source-dot"/><div>Московская биржа<small>Источник рыночных данных</small></div></div>
    </aside>
    <div className="workspace">
      <header className="topbar"><span>Анализ инвестиций <span className="breadcrumb">/ {calculator ? 'Облигации с ПД' : 'Обзор'}</span></span><span className="local-badge">Личное пространство</span></header>
      <main>
        <div className="eyebrow">ИНСТРУМЕНТЫ ИНВЕСТОРА</div>
        <div className="page-heading"><div><h1>{calculator ? 'Калькулятор доходности облигаций с ПД' : 'Ваш инвестиционный обзор'}</h1><p>{calculator ? 'Сравнивайте облигации с фиксированным купоном в одном списке.' : 'Сохранённые инструменты и ближайшие купонные выплаты.'}</p></div><span className="page-icon"><Icon name={calculator ? 'calculator' : 'grid'} size={28}/></span></div>
        {loadError && <div role="alert" className="message error">{loadError}<button onClick={() => load()}>Повторить загрузку</button></div>}
        {calculator ? <>
          <section className="calculation-settings" aria-label="Настройки расчёта">
            <div className="settings-title"><h2>Параметры расчёта</h2><p>Покупка сегодня · {date(today)}</p></div>
            <div className="setting-field"><label htmlFor="commission">Комиссия на сделку</label><input id="commission" type="number" min="0" max="1" step="0.0001" inputMode="decimal" value={settings.commission} onChange={e => setSettings(s => ({ ...s, commission: e.target.value }))} aria-describedby="commission-hint" aria-invalid={!Number.isFinite(Number(settings.commission)) || settings.commission === '' || Number(settings.commission) < 0 || Number(settings.commission) > 1}/><small id="commission-hint">Доля от цены{settings.commission !== '' && Number.isFinite(Number(settings.commission)) ? ` · ${number(Number(settings.commission) * 100)} %` : ''}</small></div>
            <div className="setting-field"><label htmlFor="tax">НДФЛ, %</label><input id="tax" type="number" min="0" max="100" step="0.1" inputMode="decimal" value={settings.taxPercent} onChange={e => setSettings(s => ({ ...s, taxPercent: e.target.value }))} aria-describedby="tax-hint" aria-invalid={!Number.isFinite(Number(settings.taxPercent)) || settings.taxPercent === '' || Number(settings.taxPercent) < 0 || Number(settings.taxPercent) > 100}/><small id="tax-hint">На купоны и прибыль при погашении</small></div>
            <div className="ldv-setting"><button type="button" role="switch" aria-checked={settings.applyLdv} aria-labelledby="ldv-label" aria-describedby="ldv-hint" className={`switch ${settings.applyLdv ? 'on' : ''}`} onClick={() => setSettings(s => ({ ...s, applyLdv: !s.applyLdv }))}><span/></button><div><span id="ldv-label">Применять ЛДВ</span><small id="ldv-hint">Спред без НДФЛ при сроке ≥ 3 лет.<br/>Купоны облагаются всегда.</small></div></div>
          </section>
          {!parsedSettings && <div className="message error" role="alert">Комиссия должна быть от 0 до 1 (доля), НДФЛ — от 0 до 100%. Заполните оба поля, чтобы рассчитать доходность.</div>}
          <section className="add-section" aria-label="Добавление облигации"><div><h2>Добавить облигацию</h2><p>Введите биржевой тикер (SECID)</p></div><form onSubmit={add}><label className="sr-only" htmlFor="ticker">Тикер облигации</label><input id="ticker" ref={input} placeholder="Например, SU26238RMFS4" value={ticker} maxLength={36} onChange={e => setTicker(e.target.value)} required disabled={adding || loading || !!loadError} autoComplete="off" spellCheck="false"/><button className="primary-button" disabled={adding || loading || !!loadError || !ticker.trim()}><Icon name={adding ? 'refresh' : 'plus'} size={18} className={adding ? 'spin' : ''}/>{adding ? 'Загружаем…' : 'Добавить'}</button></form></section>
          <details className="formula-note calculation-explanation"><summary>Как считаются доходность, комиссия и налоги</summary><div><p>Основной показатель — простая годовая доходность без реинвестирования: прибыль за весь срок / первоначальные затраты / число лет × 100%. Купоны просто лежат деньгами и ничего дополнительно не зарабатывают.</p><p>Прибыль = все будущие купоны после НДФЛ + погашение после НДФЛ − цена покупки − НКД − комиссия. Первоначальные затраты = цена покупки + НКД + комиссия. Срок в годах = дни до погашения / 365.</p><p>Купонная доходность = купон × (1 − НДФЛ) × выплаты в год / (цена + комиссия). Комиссия = цена × указанная доля. В налоговой базе спреда комиссия не вычитается: max(погашение − цена, 0).</p><p>Эффективная доходность показана отдельно для сравнения: это годовая ставка, уравнивающая затраты на покупку и будущие выплаты с учётом их дат. Это не прогноз будущих ставок, цен или заработка от повторной покупки облигаций на купоны.</p><p>В сценарии ЛДВ налог со спреда равен нулю, если погашение в дату третьей годовщины покупки или позже. Купоны остаются с НДФЛ. Налоги и ЛДВ моделируются по заданным параметрам, без проверки персонального права на вычет и его лимита; убыток не даёт налогового возврата.</p></div></details>
          {error && <div role="alert" className="message error">{error}<button aria-label="Скрыть ошибку" onClick={() => setError('')}>×</button></div>}
          <div className="sr-only" role="status" aria-live="polite">{notice}</div>
          <div className="list-heading"><h2>Мои облигации <span>{bonds.length}</span></h2><span>Данные сохраняются автоматически</span></div>
          {loading ? <div className="empty-state" role="status"><Icon name="refresh" className="spin"/><h2>Загружаем ваш список…</h2></div> : !bonds.length ? !loadError && <div className="empty-state"><span className="empty-icon"><Icon name="chart" size={30}/></span><h2>Первая облигация — начало анализа</h2><p>Добавьте тикер, чтобы увидеть цену, купоны<br/>и текущую годовую доходность.</p><button className="example-button" onClick={() => { setTicker('SU26238RMFS4'); input.current?.focus(); }}>Попробовать SU26238RMFS4 <Icon name="arrow" size={16}/></button></div> : <div className="bond-grid">{bonds.map(b => <BondCard key={b.ticker} bond={b} settings={parsedSettings} today={today} busy={busy.has(b.ticker)} onRefresh={() => change(b, 'refresh')} onRemove={() => change(b, 'delete')}/>)}</div>}
          <div className="data-note"><span className="source-dot"/><p>Источник: MOEX ISS. Котировки могут поступать с задержкой. Список хранит последний загруженный снимок; для актуализации нажмите ↻ в карточке. Рейтинг AAA и уровень листинга — разные показатели; кредитный рейтинг в используемом ответе ISS отсутствует.</p></div>
        </> : <>
          <section className="overview-grid"><div className="overview-stat"><span>Облигаций в списке</span><strong>{loading ? '—' : bonds.length}</strong><small>Сохранено для анализа</small></div><div className="overview-stat"><span>Ближайший купон</span><strong>{date(nextCoupon)}</strong><small>Среди добавленных выпусков</small></div><div className="overview-stat"><span>С доступной котировкой</span><strong>{loading ? '—' : bonds.filter(b => b.currentPrice != null).length}</strong><small>По последнему снимку данных</small></div></section>
          <section className="overview-cta"><span className="empty-icon"><Icon name="calculator" size={30}/></span><div><h2>Калькулятор доходности облигаций с ПД</h2><p>Добавляйте выпуски, изучайте купоны и сравнивайте текущую доходность.</p><a className="primary-button" href="/bonds">Открыть калькулятор <Icon name="arrow" size={18}/></a></div></section>
        </>}
        <footer className="page-footer"><span>инвест. <span>Данные для ваших решений</span></span><a href="https://www.moex.com/a8531" target="_blank" rel="noreferrer">О данных Мосбиржи ↗</a></footer>
      </main>
    </div>
  </div>;
}

createRoot(document.getElementById('root')).render(<React.StrictMode><App/></React.StrictMode>);
