(() => {
  'use strict';

  const weekdays = ['一', '二', '三', '四', '五', '六', '日'];
  const statuses = {
    trained: { label: '已练', detail: '实际训练' },
    planned: { label: '计划', detail: '计划训练' },
    rest: { label: '休息', detail: '安排休息', title: '休息日', note: '这天安排休息。' },
    gap: { label: '空档', detail: '暂无安排', title: '暂无安排', note: '这天没有训练记录或计划。' },
  };

  const workouts = {
    push: {
      title: '胸肩力量', minutes: 42,
      exercises: [
        { name: '杠铃卧推', area: '胸部', sets: 4, perSet: '8 次' },
        { name: '哑铃推举', area: '肩部', sets: 3, perSet: '10 次' },
        { name: '绳索下压', area: '肱三头肌', sets: 3, perSet: '12 次' },
      ],
    },
    pull: {
      title: '背部力量', minutes: 36,
      exercises: [
        { name: '高位下拉', area: '背部', sets: 3, perSet: '10 次' },
        { name: '坐姿划船', area: '背部', sets: 3, perSet: '10 次' },
        { name: '哑铃弯举', area: '肱二头肌', sets: 3, perSet: '12 次' },
      ],
    },
    lower: {
      title: '腿臀力量', minutes: 45,
      exercises: [
        { name: '杠铃深蹲', area: '腿部', sets: 4, perSet: '6 次' },
        { name: '杠铃臀推', area: '臀部', sets: 3, perSet: '10 次' },
        { name: '保加利亚分腿蹲', area: '腿部', sets: 3, perSet: '8 次/侧' },
      ],
    },
    full: {
      title: '全身力量', minutes: 40,
      exercises: [
        { name: '壶铃杯式深蹲', area: '腿部', sets: 3, perSet: '10 次' },
        { name: '哑铃划船', area: '背部', sets: 3, perSet: '10 次/侧' },
        { name: '平板支撑', area: '核心', sets: 3, perSet: '30 秒' },
      ],
    },
    core: {
      title: '核心稳定', minutes: 18,
      exercises: [
        { name: '死虫式', area: '核心', sets: 3, perSet: '10 次/侧' },
        { name: '侧平板支撑', area: '核心', sets: 3, perSet: '25 秒/侧' },
      ],
    },
  };

  const dayOff = { status: 'rest', scheduled: false, exercises: [] };
  const gap = { status: 'gap', scheduled: false, exercises: [] };
  const completed = (workout, scheduled = true) => ({ ...workout, status: 'trained', scheduled });
  const planned = (workout) => ({ ...workout, status: 'planned', scheduled: true });
  const sampleWeeks = new Map([
    [-1, [completed(workouts.push), dayOff, completed(workouts.pull), gap, completed(workouts.lower), dayOff, completed(workouts.core, false)]],
    [0, [completed(workouts.push), dayOff, completed(workouts.pull), planned(workouts.lower), gap, planned(workouts.full), dayOff]],
    [1, [planned(workouts.push), dayOff, planned(workouts.pull), gap, planned(workouts.lower), planned(workouts.core), dayOff]],
  ]);

  const today = new Date();
  const todayIndex = (today.getDay() + 6) % 7;
  const thisMonday = moveDays(today, -todayIndex);
  const todayKey = dateKey(today);
  const announcement = document.querySelector('[data-announcement]');
  const weekNavigation = document.getElementById('week-navigation');
  const switches = [...document.querySelectorAll('[data-switch]')];
  const samples = [...document.querySelectorAll('[data-sample]')].map(connectSample);
  const gauge = document.querySelector('[data-gauge]');
  const gaugeCanvas = gauge.querySelector('canvas');

  let weekOffset = 0;
  let dayIndex = todayIndex;
  let drawnProgress = 0;
  let days = [];

  function moveDays(date, count) {
    return new Date(date.getFullYear(), date.getMonth(), date.getDate() + count, 12);
  }

  function two(value) {
    return String(value).padStart(2, '0');
  }

  function dateKey(date) {
    return [date.getFullYear(), two(date.getMonth() + 1), two(date.getDate())].join('-');
  }

  function isoWeek(monday) {
    const thursday = moveDays(monday, 3);
    const year = thursday.getFullYear();
    const date = Date.UTC(year, thursday.getMonth(), thursday.getDate());
    return Math.ceil(((date - Date.UTC(year, 0, 1)) / 86_400_000 + 1) / 7);
  }

  function rangeDate(date, style, includeYear) {
    if (style === 'summary') {
      const year = includeYear ? date.getFullYear() + '年' : '';
      return year + (date.getMonth() + 1) + '月' + date.getDate() + '日';
    }
    const year = includeYear ? date.getFullYear() + '.' : '';
    return year + two(date.getMonth() + 1) + '.' + two(date.getDate());
  }

  function fullDate(date) {
    return rangeDate(date, 'summary', true);
  }

  function showDate(element, date, style, includeYear) {
    element.textContent = rangeDate(date, style, includeYear);
    element.dateTime = dateKey(date);
  }

  function connectSample(root) {
    const name = root.dataset.sample;
    const journal = name === 'journal';
    const daysContainer = root.querySelector('[data-days]');
    const journalDetail = root.querySelector('[data-journal-detail]');
    root.querySelector('[data-week-navigation]').append(weekNavigation.content.cloneNode(true));
    const pick = (field) => root.querySelector('[data-' + field + ']');
    const buttons = weekdays.map((weekday, index) => {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'day-button';
      button.setAttribute('aria-controls', name + '-detail');
      button.innerHTML = journal
        ? '<span class="timeline-date"><span>周' + weekday + '</span><time></time></span>' +
          '<span class="day-marker" aria-hidden="true"></span><span class="timeline-copy"><strong></strong><span class="day-areas"></span></span>' +
          '<span class="timeline-status"></span>'
        : '<span class="day-weekday">' + weekday + '</span><time></time>' +
          '<span class="strip-status"><span class="day-marker" aria-hidden="true"></span><span class="day-status-text"></span></span>';
      button.addEventListener('click', () => chooseDay(index, name));
      if (journal) {
        const row = document.createElement('li');
        row.append(button);
        daysContainer.append(row);
      } else {
        daysContainer.append(button);
      }
      return button;
    });

    daysContainer.addEventListener('keydown', (event) => {
      const index = buttons.indexOf(event.target);
      if (index === -1 || event.altKey || event.metaKey || event.ctrlKey) return;
      let nextIndex;
      switch (event.key) {
        case 'ArrowLeft': nextIndex = (index + 6) % 7; break;
        case 'ArrowRight': nextIndex = (index + 1) % 7; break;
        case 'ArrowUp': if (journal) nextIndex = (index + 6) % 7; break;
        case 'ArrowDown': if (journal) nextIndex = (index + 1) % 7; break;
        case 'Home': nextIndex = 0; break;
        case 'End': nextIndex = 6; break;
      }
      if (nextIndex === undefined) return;
      event.preventDefault();
      chooseDay(nextIndex, name);
      buttons[nextIndex].focus({ preventScroll: true });
      buttons[nextIndex].scrollIntoView({ block: 'nearest' });
    });

    root.querySelectorAll('[data-week-step]').forEach((button) => {
      button.addEventListener('click', () => goToWeek(weekOffset + Number(button.dataset.weekStep)));
    });
    pick('week-home').addEventListener('click', () => goToWeek(0, todayIndex));

    return { root, name, journal, buttons, pick, journalDetail };
  }

  function describeDay(day, index) {
    const status = statuses[day.status].detail;
    const areas = day.areas.length ? '，' + day.areas.join('、') : '';
    return fullDate(day.date) + ' 周' + weekdays[index] + '，' + status + areas;
  }

  function renderButtons(sample) {
    sample.buttons.forEach((button, index) => {
      const day = days[index];
      const status = statuses[day.status];
      const current = day.key === todayKey;
      button.dataset.status = day.status;
      button.setAttribute('aria-label', describeDay(day, index));
      button.setAttribute(sample.journal ? 'aria-expanded' : 'aria-pressed', String(index === dayIndex));
      if (current) button.setAttribute('aria-current', 'date');
      else button.removeAttribute('aria-current');
      const time = button.querySelector('time');
      time.textContent = String(day.date.getDate());
      time.dateTime = day.key;

      const statusText = button.querySelector(sample.journal ? '.timeline-status' : '.day-status-text');
      statusText.textContent = status.label;
      if (sample.journal) {
        button.querySelector('.timeline-copy strong').textContent = day.title || status.title;
        const areas = button.querySelector('.day-areas');
        areas.textContent = day.areas.join(' · ');
        areas.hidden = !day.areas.length;
      }
    });
  }

  function renderDay(sample) {
    const { pick, journalDetail, buttons } = sample;
    const day = days[dayIndex];
    const status = statuses[day.status];
    const date = day.date;
    const hasExercises = day.exercises.length > 0;
    const detail = sample.root.querySelector('.day-detail');
    const title = pick('day-title');
    const badge = pick('day-status');
    const dateDisplay = pick('day-date');
    const dayNumber = pick('day-number');

    detail.dataset.status = day.status;
    if (title) title.textContent = day.title || status.title;
    if (badge) badge.textContent = status.detail;
    if (dateDisplay) {
      const weekday = '周' + weekdays[dayIndex] + (day.key === todayKey ? ' · 今天' : '');
      dateDisplay.textContent = dayNumber ? weekday : rangeDate(date, 'summary', false) + ' ' + weekday;
    }
    if (dayNumber) {
      dayNumber.textContent = two(date.getDate());
      dayNumber.dateTime = day.key;
    }

    const duration = (day.status === 'planned' ? '预计 ' : '') + day.minutes + ' 分钟';
    const metrics = sample.journal ? [duration] : [day.areas.join(' · '), duration];
    pick('day-meta').textContent = hasExercises ? metrics.join(' ／ ') : status.note;
    const list = pick('exercises');
    list.hidden = !hasExercises;
    list.replaceChildren(...day.exercises.map(exerciseRow));

    const summaryActions = pick('summary-actions');
    if (summaryActions) {
      summaryActions.hidden = !hasExercises;
      pick('actions-title').textContent = day.status === 'planned' ? '计划动作' : '已练动作';
    }
    if (journalDetail) {
      const row = buttons[dayIndex].parentElement;
      if (journalDetail.parentElement !== row) row.append(journalDetail);
      journalDetail.setAttribute('aria-label', (day.title || status.title) + '详情');
    }
  }

  function exerciseRow(exercise) {
    const row = document.createElement('li');
    const name = document.createElement('strong');
    const area = document.createElement('span');
    const sets = document.createElement('span');
    name.textContent = exercise.name;
    area.className = 'exercise-area';
    area.textContent = exercise.area;
    sets.className = 'exercise-sets';
    sets.textContent = exercise.sets + ' 组 × ' + exercise.perSet;
    row.append(name, area, sets);
    return row;
  }

  function renderWeek() {
    const monday = moveDays(thisMonday, weekOffset * 7);
    const sunday = moveDays(monday, 6);
    const source = sampleWeeks.get(weekOffset) || weekdays.map(() => gap);
    days = source.map((sampleDay, index) => {
      const date = moveDays(monday, index);
      const futureLog = weekOffset === 0 && index > todayIndex && sampleDay.status === 'trained';
      const day = futureLog ? planned(sampleDay) : sampleDay;
      const areas = [...new Set(day.exercises.map((exercise) => exercise.area))];
      return { ...day, date, key: dateKey(date), areas };
    });
    const trained = days.filter((day) => day.status === 'trained');
    const planTotal = days.filter((day) => day.scheduled).length;
    const planDone = trained.filter((day) => day.scheduled).length;
    const minutes = trained.reduce((sum, day) => sum + day.minutes, 0);
    drawnProgress = planTotal ? planDone / planTotal : 0;
    gauge.dataset.hasPlan = String(planTotal > 0);
    gauge.setAttribute('aria-label', planTotal
      ? '计划训练 ' + planTotal + ' 天，完成 ' + planDone + ' 天，达成率 ' + Math.round(drawnProgress * 100) + '%'
      : '所选周没有计划训练日');

    samples.forEach((sample) => {
      const { pick, name } = sample;
      const crossYear = monday.getFullYear() !== sunday.getFullYear();
      const otherYear = monday.getFullYear() !== today.getFullYear();
      showDate(pick('week-start'), monday, name, crossYear || otherYear);
      showDate(pick('week-end'), sunday, name, crossYear);
      const home = pick('week-home');
      home.textContent = weekOffset === 0 ? '本周' : '回本周';
      home.setAttribute('aria-disabled', String(weekOffset === 0));
      pick('trained-count').textContent = trained.length;
      pick('trained-minutes').textContent = minutes;
      pick('plan-total').textContent = name === 'dashboard' ? two(planTotal) : planTotal;
      if (name === 'dashboard') {
        pick('plan-done').textContent = two(planDone);
        pick('week-index').textContent = '第 ' + two(isoWeek(monday)) + ' 周';
      }
      renderButtons(sample);
      renderDay(sample);
    });
    drawGauge();
  }

  function goToWeek(offset, index = dayIndex) {
    if (weekOffset === offset) return;
    weekOffset = offset;
    dayIndex = index;
    renderWeek();
    announcement.textContent = '训练周 ' + fullDate(days[0].date) + ' 至 ' + fullDate(days[6].date) +
      '。已选择 ' + describeDay(days[dayIndex], dayIndex) + '。';
  }

  function chooseDay(index, name) {
    if (dayIndex !== index) {
      dayIndex = index;
      samples.forEach((sample) => {
        renderButtons(sample);
        renderDay(sample);
      });
      announcement.textContent = '已选择 ' + describeDay(days[index], index) + '。';
    }
    if (name === 'journal' && window.matchMedia('(max-width: 1023px)').matches) {
      const detail = document.getElementById('journal-detail');
      const delta = detail.getBoundingClientRect().top + 76 - window.innerHeight;
      if (delta > 0) window.scrollBy(0, delta);
    }
  }

  function drawGauge() {
    const width = gauge.clientWidth;
    const height = gauge.clientHeight;
    if (!width || !height) return;
    const scale = window.devicePixelRatio || 1;
    gaugeCanvas.width = Math.round(width * scale);
    gaugeCanvas.height = Math.round(height * scale);
    const context = gaugeCanvas.getContext('2d');
    if (!context) return;
    context.scale(scale, scale);

    const x = width / 2;
    const y = height * .60;
    const radius = Math.min(width * .33, height * .435);
    const start = Math.PI * 5 / 6;
    const length = Math.PI * 4 / 3;
    const point = (distance, angle) => [x + Math.cos(angle) * distance, y + Math.sin(angle) * distance];

    function arc(distance, end, color, lineWidth) {
      context.beginPath();
      context.arc(x, y, distance, start, end);
      context.strokeStyle = color;
      context.lineWidth = lineWidth;
      context.lineCap = 'round';
      context.stroke();
    }

    arc(radius - 22, start + length, '#304447', 1);
    arc(radius - 9, start + length, '#263b3e', 9);
    if (drawnProgress > 0) {
      const gradient = context.createLinearGradient(x - radius, y, x + radius, y);
      gradient.addColorStop(0, '#66c9ba');
      gradient.addColorStop(.55, '#b1e3bd');
      gradient.addColorStop(1, '#f2c784');
      arc(radius - 9, start + length * drawnProgress, gradient, 9);
    }

    for (let tick = 0; tick <= 20; tick += 1) {
      const angle = start + length * tick / 20;
      const major = tick % 5 === 0;
      context.beginPath();
      context.moveTo(...point(radius + 2, angle));
      context.lineTo(...point(radius + (major ? 9 : 6), angle));
      context.lineWidth = major ? 1.5 : 1;
      context.strokeStyle = major ? '#eec591' : '#608982';
      context.stroke();
    }
    context.font = '11px ui-monospace, monospace';
    context.fillStyle = '#b7c5c2';
    context.textAlign = 'center';
    context.textBaseline = 'middle';
    context.fillText('0%', ...point(radius + 25, start));
    context.fillText('50%', x, y - radius - 17);
    context.fillText('100%', ...point(radius + 28, start + length));
  }

  switches.forEach((button) => {
    button.addEventListener('click', () => {
      const target = button.dataset.switch;
      switches.forEach((tab) => tab.setAttribute('aria-pressed', String(tab === button)));
      samples.forEach(({ root, name }) => { root.dataset.active = String(name === target); });
      if (target === 'dashboard') drawGauge();
    });
  });

  renderWeek();
  if ('ResizeObserver' in window) {
    const gaugeObserver = new ResizeObserver(drawGauge);
    gaugeObserver.observe(gauge);
  }
})();
