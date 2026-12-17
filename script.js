/**
 * КВН — подсчёт оценок.
 * 4 команды, 5 членов жюри, 3 конкурса (Приветствие, Разминка, Музыкальный),
 * оценка по 5-балльной шкале. Средние баллы и общая турнирная таблица
 * считаются автоматически.
 *
 * Backend: Supabase.
 *  - состояние (названия команд и оценки) хранится в таблице public.game_state,
 *    запись id = 1, поле state (jsonb);
 *  - вход по email/паролю через Supabase Auth (регистрация только на стороне Supabase);
 *  - Realtime-подписка синхронизирует изменения между устройствами;
 *  - RLS настраивается на стороне Supabase — клиент его не отключает.
 *
 * Секретных ключей здесь нет: используется публичный (publishable) ключ,
 * предназначенный для работы в браузере. Доступ регулируется RLS.
 */
(function () {
  "use strict";

  /* ------------------------------ Конфигурация ------------------------------ */

  var SUPABASE_URL = "https://vebxrvxsznvrrjyeribb.supabase.co";
  var SUPABASE_PUBLISHABLE_KEY = "sb_publishable_udZhRWZyJtY_SJwGrp6SpA_8CMBGI-r";
  var ROW_ID = 1;              // запись в public.game_state
  var SAVE_DEBOUNCE_MS = 600;  // задержка перед сохранением (антидребезг)

  var TEAM_COUNT = 4;
  var JURY_COUNT = 5;
  var MAX_SCORE = 5;

  var CONTESTS = [
    { id: "greeting", title: "Приветствие" },
    { id: "warmup", title: "Разминка" },
    { id: "music", title: "Музыкальный конкурс" }
  ];

  var DEFAULT_TEAMS = [
    "Сборная мечты",
    "Весёлые ребята",
    "Оптимисты",
    "Новые голоса"
  ];

  var DEFAULT_JURY = ["Жюри 1", "Жюри 2", "Жюри 3", "Жюри 4", "Жюри 5"];

  // Уникальный идентификатор этой вкладки/клиента — нужен для отсечения
  // собственных Realtime-событий (эхо) и обнаружения конфликтов.
  var clientId = createClientId();

  /* ------------------------------ DOM-элементы ------------------------------ */

  var contestTabs = document.getElementById("contestTabs");
  var scoreGrid = document.getElementById("scoreGrid");
  var scoreBody = document.getElementById("scoreBody");
  var standingsHead = document.getElementById("standingsHead");
  var standingsBody = document.getElementById("standingsBody");
  var resetBtn = document.getElementById("resetBtn");
  var statusLine = document.getElementById("statusLine");

  var loginForm = document.getElementById("loginForm");
  var emailInput = document.getElementById("emailInput");
  var passwordInput = document.getElementById("passwordInput");
  var authUser = document.getElementById("authUser");
  var userEmail = document.getElementById("userEmail");
  var logoutBtn = document.getElementById("logoutBtn");
  var connIndicator = document.getElementById("connIndicator");
  var connText = document.getElementById("connText");
  var noticeEl = document.getElementById("notice");

  var quickModal = document.getElementById("quickModal");
  var quickDialog = document.getElementById("quickDialog");
  var quickBackdrop = document.getElementById("quickBackdrop");
  var quickClose = document.getElementById("quickClose");
  var quickTeam = document.getElementById("quickTeam");
  var quickContest = document.getElementById("quickContest");
  var quickProgress = document.getElementById("quickProgress");
  var quickJury = document.getElementById("quickJury");
  var quickSequence = document.getElementById("quickSequence");
  var quickPad = document.getElementById("quickPad");

  /* ------------------------------- Supabase -------------------------------- */

  var db = window.supabase.createClient(SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY);

  /* ------------------------------ Состояние -------------------------------- */

  // session — текущая сессия Supabase Auth (null для гостя).
  // canEdit — можно ли изменять данные (только для авторизованных).
  var session = null;
  var canEdit = false;

  // state.meta хранится внутри jsonb вместе с teams:
  //   { updatedAt: <ms>, clientId: <строка> }
  // baseUpdatedAt — время последней версии, которую мы получили из БД
  // (или успешно записали сами). Используется для защиты от перезаписи.
  var state = createInitialState();
  var baseUpdatedAt = 0;

  // Снимок последнего сохранённого/полученного состояния, чтобы не писать зря.
  var lastSyncedJson = null;

  // Антидребезг записи и защита от параллельных сохранений.
  var saveTimer = null;
  var isSaving = false;
  var pendingSave = false;

  /* ------------------------------ Утилиты ---------------------------------- */

  function createClientId() {
    return "c-" + Date.now().toString(36) + "-" + Math.random().toString(36).slice(2, 10);
  }

  /** Метка времени, гарантированно больше предыдущей. */
  function nextTimestamp(previous) {
    var now = Date.now();
    return now > previous ? now : previous + 1;
  }

  /* --------------------------- Структура состояния -------------------------- */

  /** Начальное состояние: команды, пустые оценки по каждому конкурсу. */
  function createInitialState() {
    var teams = [];
    for (var i = 0; i < TEAM_COUNT; i++) {
      var contests = {};
      CONTESTS.forEach(function (contest) {
        contests[contest.id] = new Array(JURY_COUNT).fill(null);
      });
      teams.push({
        name: DEFAULT_TEAMS[i] || "Команда " + (i + 1),
        contests: contests
      });
    }
    return {
      teams: teams,
      jury: DEFAULT_JURY.slice(),
      activeContest: CONTESTS[0].id,
      meta: { updatedAt: 0, clientId: null }
    };
  }

  /**
   * Привести произвольные данные к актуальной структуре.
   * Возвращает null, если данные не похожи на состояние приложения
   * (например, первоначальное тестовое содержимое записи).
   */
  function normalizeState(raw) {
    if (!raw || !Array.isArray(raw.teams)) {
      return null;
    }
    var teams = [];
    for (var i = 0; i < TEAM_COUNT; i++) {
      var source = raw.teams[i] || {};
      var contests = {};
      CONTESTS.forEach(function (contest) {
        var values = source.contests && source.contests[contest.id];
        var normalized = new Array(JURY_COUNT).fill(null);
        if (Array.isArray(values)) {
          for (var j = 0; j < JURY_COUNT; j++) {
            var value = values[j];
            if (typeof value === "number" && value >= 1 && value <= MAX_SCORE) {
              normalized[j] = value;
            }
          }
        }
        contests[contest.id] = normalized;
      });
      teams.push({
        name: typeof source.name === "string" && source.name.trim() !== ""
          ? source.name
          : (DEFAULT_TEAMS[i] || "Команда " + (i + 1)),
        contests: contests
      });
    }

    // Имена членов жюри. Обратная совместимость: если поле отсутствует
    // (старые сохранённые данные), используются имена по умолчанию.
    var rawJury = Array.isArray(raw.jury) ? raw.jury : [];
    var jury = [];
    for (var k = 0; k < JURY_COUNT; k++) {
      jury.push(
        typeof rawJury[k] === "string" && rawJury[k].trim() !== ""
          ? rawJury[k]
          : (DEFAULT_JURY[k] || "Жюри " + (k + 1))
      );
    }

    var meta = (raw.meta && typeof raw.meta === "object") ? raw.meta : {};
    return {
      teams: teams,
      jury: jury,
      activeContest: CONTESTS[0].id,
      meta: {
        updatedAt: Number(meta.updatedAt) || 0,
        clientId: typeof meta.clientId === "string" ? meta.clientId : null
      }
    };
  }

  /** Собрать payload для записи в поле state (teams + служебные метаданные). */
  function buildPayload() {
    return {
      teams: state.teams,
      jury: state.jury,
      meta: { updatedAt: state.meta.updatedAt, clientId: state.meta.clientId }
    };
  }

  /* ------------------------------ Расчёты ---------------------------------- */

  /** Среднее по массиву оценок или null, если ничего не выставлено. */
  function averageOfScores(scores) {
    var sum = 0;
    var count = 0;
    for (var i = 0; i < scores.length; i++) {
      if (typeof scores[i] === "number") {
        sum += scores[i];
        count++;
      }
    }
    if (count === 0) {
      return null;
    }
    return sum / count;
  }

  /**
   * Средний балл команды за конкретный конкурс.
   * Считается только когда выставлены ВСЕ оценки конкурса;
   * отсутствующие оценки не считаются нулевыми.
   */
  function contestAverage(team, contestId) {
    var scores = team.contests[contestId];
    for (var i = 0; i < scores.length; i++) {
      if (typeof scores[i] !== "number") {
        return null;
      }
    }
    return averageOfScores(scores);
  }

  /** Итог команды: сумма средних баллов по всем конкурсам (или null). */
  function totalOf(team) {
    var sum = 0;
    var hasAny = false;
    CONTESTS.forEach(function (contest) {
      var avg = contestAverage(team, contest.id);
      if (avg !== null) {
        sum += avg;
        hasAny = true;
      }
    });
    return hasAny ? sum : null;
  }

  /** Форматирование числа с двумя знаками после запятой. */
  function formatValue(value) {
    return value.toFixed(2);
  }

  /* ------------------------------ Отрисовка -------------------------------- */

  /** Построить вкладки конкурсов. */
  function renderTabs() {
    contestTabs.innerHTML = "";
    CONTESTS.forEach(function (contest) {
      var tab = document.createElement("button");
      tab.type = "button";
      tab.className = "tab" + (contest.id === state.activeContest ? " is-active" : "");
      tab.textContent = contest.title;
      tab.setAttribute("role", "tab");
      tab.setAttribute("aria-selected", contest.id === state.activeContest ? "true" : "false");
      tab.addEventListener("click", function () {
        if (state.activeContest === contest.id) {
          return;
        }
        state.activeContest = contest.id;
        renderTabs();
        renderScoreTable();
      });
      contestTabs.appendChild(tab);
    });
  }

  /** Создать выпадающий список оценок 1..5 с пустым значением. */
  function createScoreSelect(teamIndex, contestId, juryIndex, value) {
    var select = document.createElement("select");
    select.className = "score-select";
    select.setAttribute(
      "aria-label",
      "Оценка жюри №" + (juryIndex + 1) + " для команды " + (teamIndex + 1)
    );

    var emptyOption = document.createElement("option");
    emptyOption.value = "";
    emptyOption.textContent = "—";
    select.appendChild(emptyOption);

    for (var score = 1; score <= MAX_SCORE; score++) {
      var option = document.createElement("option");
      option.value = String(score);
      option.textContent = String(score);
      select.appendChild(option);
    }

    select.value = value === null || value === undefined ? "" : String(value);
    select.disabled = !canEdit;

    select.addEventListener("change", function () {
      if (!canEdit) {
        return;
      }
      var parsed = select.value === "" ? null : Number(select.value);
      state.teams[teamIndex].contests[contestId][juryIndex] = parsed;
      updateSelectEmptyState(select, parsed);
      markDirty();
      renderScoreTable();
      renderStandings();
    });

    updateSelectEmptyState(select, value);
    return select;
  }

  /** Подсветить «пустой» селект приглушённым цветом. */
  function updateSelectEmptyState(select, value) {
    if (value === null || value === undefined) {
      select.classList.add("is-empty");
    } else {
      select.classList.remove("is-empty");
    }
  }

  /** Построить заголовок таблицы оценок (редактируемые имена жюри). */
  function renderHeader() {
    var headRow = scoreGrid.querySelector("thead tr");
    var cells = Array.prototype.slice.call(headRow.children);
    cells.forEach(function (cell) {
      if (
        !cell.classList.contains("grid__team-col") &&
        !cell.classList.contains("grid__avg-col") &&
        !cell.classList.contains("grid__quick-col")
      ) {
        headRow.removeChild(cell);
      }
    });

    var avgHeader = headRow.querySelector(".grid__avg-col");
    for (var j = 0; j < JURY_COUNT; j++) {
      var th = document.createElement("th");
      th.appendChild(createJuryNameInput(j));
      headRow.insertBefore(th, avgHeader);
    }
  }

  /** Поле редактирования имени члена жюри (в заголовке таблицы). */
  function createJuryNameInput(juryIndex) {
    var input = document.createElement("input");
    input.type = "text";
    input.className = "jury-name__text";
    input.value = state.jury[juryIndex] || "Жюри " + (juryIndex + 1);
    input.readOnly = !canEdit;
    input.setAttribute("aria-label", "Имя члена жюри " + (juryIndex + 1));
    input.addEventListener("input", function () {
      if (!canEdit) {
        return;
      }
      state.jury[juryIndex] = input.value;
      markDirty();
    });
    input.addEventListener("blur", function () {
      if (!canEdit) {
        return;
      }
      if (input.value.trim() === "") {
        input.value = "Жюри " + (juryIndex + 1);
        state.jury[juryIndex] = input.value;
        markDirty();
      }
    });
    return input;
  }

  /** Построить таблицу ввода оценок для активного конкурса. */
  function renderScoreTable() {
    var contestId = state.activeContest;
    scoreBody.innerHTML = "";

    state.teams.forEach(function (team, teamIndex) {
      var row = document.createElement("tr");

      // Название команды (редактируемое).
      var nameCell = document.createElement("td");
      nameCell.className = "team-name";

      var badge = document.createElement("span");
      badge.className = "team-name__badge";
      badge.textContent = String(teamIndex + 1);

      var input = document.createElement("input");
      input.type = "text";
      input.className = "team-name__text";
      input.value = team.name;
      input.readOnly = !canEdit;
      input.setAttribute("aria-label", "Название команды " + (teamIndex + 1));
      input.addEventListener("input", function () {
        if (!canEdit) {
          return;
        }
        state.teams[teamIndex].name = input.value;
        markDirty();
        renderStandings();
      });
      input.addEventListener("blur", function () {
        if (!canEdit) {
          return;
        }
        if (input.value.trim() === "") {
          input.value = "Команда " + (teamIndex + 1);
          state.teams[teamIndex].name = input.value;
          markDirty();
          renderStandings();
        }
      });

      nameCell.appendChild(badge);
      nameCell.appendChild(input);
      row.appendChild(nameCell);

      // Оценки жюри за текущий конкурс.
      for (var j = 0; j < JURY_COUNT; j++) {
        var scoreCell = document.createElement("td");
        scoreCell.style.textAlign = "center";
        scoreCell.appendChild(
          createScoreSelect(teamIndex, contestId, j, team.contests[contestId][j])
        );
        row.appendChild(scoreCell);
      }

      // Средний балл за конкурс.
      var avgCell = document.createElement("td");
      avgCell.className = "avg-cell";
      var avg = contestAverage(team, contestId);
      var avgValue = document.createElement("span");
      avgValue.className = "avg-value";
      if (avg === null) {
        avgValue.classList.add("is-empty");
        avgValue.textContent = "—";
      } else {
        avgValue.textContent = formatValue(avg);
      }
      avgCell.appendChild(avgValue);
      row.appendChild(avgCell);

      // Быстрый ввод оценок за текущий конкурс (только для редакторов).
      var quickCell = document.createElement("td");
      quickCell.className = "grid__quick-cell";
      if (canEdit) {
        var quickBtn = document.createElement("button");
        quickBtn.type = "button";
        quickBtn.className = "btn btn--quick";
        quickBtn.textContent = "Ввести оценки";
        quickBtn.setAttribute(
          "aria-label",
          "Быстрый ввод оценок для команды " + team.name
        );
        quickBtn.addEventListener("click", function () {
          openQuick(teamIndex);
        });
        quickCell.appendChild(quickBtn);
      }
      row.appendChild(quickCell);

      scoreBody.appendChild(row);
    });
  }

  /** Построить заголовок общей турнирной таблицы. */
  function renderStandingsHeader() {
    // Удаляем прежние динамические столбцы (всё после «Команда»).
    while (standingsHead.children.length > 2) {
      standingsHead.removeChild(standingsHead.lastElementChild);
    }
    CONTESTS.forEach(function (contest) {
      var th = document.createElement("th");
      th.className = "standings__num-col";
      th.textContent = contest.title;
      standingsHead.appendChild(th);
    });
    var totalTh = document.createElement("th");
    totalTh.className = "standings__num-col";
    totalTh.textContent = "Итог";
    standingsHead.appendChild(totalTh);
  }

  /** Построить общую турнирную таблицу по итогам всех конкурсов. */
  function renderStandings() {
    standingsBody.innerHTML = "";

    var rows = state.teams.map(function (team, index) {
      var contestScores = CONTESTS.map(function (contest) {
        return contestAverage(team, contest.id);
      });
      return {
        index: index,
        name: team.name,
        contestScores: contestScores,
        total: totalOf(team)
      };
    });

    rows.sort(function (a, b) {
      if (a.total === null && b.total === null) {
        return a.index - b.index;
      }
      if (a.total === null) {
        return 1;
      }
      if (b.total === null) {
        return -1;
      }
      if (b.total !== a.total) {
        return b.total - a.total;
      }
      return a.index - b.index;
    });

    var hasAny = rows.some(function (r) {
      return r.total !== null;
    });

    var currentRank = 0;
    var prevTotal = null;

    rows.forEach(function (item, position) {
      var tr = document.createElement("tr");

      // Место с учётом ничьих.
      if (item.total === null) {
        currentRank = 0;
      } else if (prevTotal !== null && Math.abs(item.total - prevTotal) < 1e-9) {
        // та же ничья — место не меняется
      } else {
        currentRank = position + 1;
        prevTotal = item.total;
      }

      if (hasAny && currentRank === 1) {
        tr.classList.add("is-leader");
      }

      // Место.
      var rankCell = document.createElement("td");
      rankCell.className = "standings__rank-col";
      var rank = document.createElement("span");
      rank.className = "rank" + (currentRank >= 1 && currentRank <= 3 ? " rank--" + currentRank : "");
      if (item.total === null) {
        rank.textContent = "—";
      } else {
        rank.textContent = String(currentRank);
      }
      rankCell.appendChild(rank);
      tr.appendChild(rankCell);

      // Название команды.
      var nameCell = document.createElement("td");
      nameCell.textContent = item.name;
      tr.appendChild(nameCell);

      // Баллы за каждый конкурс.
      item.contestScores.forEach(function (score) {
        var cell = document.createElement("td");
        cell.className = "standings__contest";
        if (score === null) {
          cell.classList.add("is-empty");
          cell.textContent = "—";
        } else {
          cell.textContent = formatValue(score);
        }
        tr.appendChild(cell);
      });

      // Итог.
      var totalCell = document.createElement("td");
      totalCell.className = "standings__total";
      if (item.total === null) {
        totalCell.classList.add("is-empty");
        totalCell.textContent = "—";
      } else {
        totalCell.textContent = formatValue(item.total);
      }
      tr.appendChild(totalCell);

      standingsBody.appendChild(tr);
    });

    updateStatus(rows, hasAny);
  }

  /** Обновить строку состояния под таблицами. */
  function updateStatus(rows, hasAny) {
    if (!hasAny) {
      statusLine.textContent = canEdit
        ? "Заполните оценки жюри — таблица обновится автоматически."
        : "Режим просмотра. Войдите, чтобы изменять оценки.";
      return;
    }
    var leader = rows[0];
    statusLine.textContent =
      "Лидер: " + leader.name + " — итог " + formatValue(leader.total) + " балла.";
  }

  /** Полная перерисовка интерфейса. */
  function renderAll() {
    renderHeader();
    renderTabs();
    renderScoreTable();
    renderStandings();
    resetBtn.disabled = !canEdit;
  }

  /* --------------------------- Быстрый ввод оценок -------------------------- */

  // Состояние модального окна быстрого ввода.
  // Каждая оценка сохраняется в основное состояние сразу при вводе,
  // поэтому отдельный локальный черновик не используется.
  var quick = {
    active: false,
    teamIndex: null,
    contestId: null,
    index: 0
  };

  /** Название конкурса по его идентификатору. */
  function getContestTitle(contestId) {
    for (var i = 0; i < CONTESTS.length; i++) {
      if (CONTESTS[i].id === contestId) {
        return CONTESTS[i].title;
      }
    }
    return "";
  }

  /** Индекс первого пустого члена жюри (или 0, если всё заполнено). */
  function firstEmptyIndex(scores) {
    for (var i = 0; i < scores.length; i++) {
      if (scores[i] === null || scores[i] === undefined) {
        return i;
      }
    }
    return 0;
  }

  /** Открыть модальное окно быстрого ввода для команды. */
  function openQuick(teamIndex) {
    if (!canEdit) {
      return;
    }
    var contestId = state.activeContest;
    quick.active = true;
    quick.teamIndex = teamIndex;
    quick.contestId = contestId;
    // Продолжаем с первого члена жюри, у которого нет оценки.
    quick.index = firstEmptyIndex(state.teams[teamIndex].contests[contestId]);

    quickModal.hidden = false;
    document.body.classList.add("is-modal-open");
    renderQuick();
    if (quickDialog && typeof quickDialog.focus === "function") {
      quickDialog.focus();
    }
  }

  /** Закрыть модальное окно. Введённые оценки уже сохранены в состоянии. */
  function closeQuick() {
    if (!quick.active) {
      return;
    }
    quick.active = false;
    quickModal.hidden = true;
    document.body.classList.remove("is-modal-open");
  }

  /**
   * Записать оценку члена жюри в основное состояние и сразу сохранить.
   * @param {number} juryIndex индекс члена жюри
   * @param {number|null} value оценка или null для очистки
   */
  function quickSetScore(juryIndex, value) {
    state.teams[quick.teamIndex].contests[quick.contestId][juryIndex] = value;
    markDirty();
    renderScoreTable();
    renderStandings();
  }

  /** Записать оценку текущему члену жюри и перейти к следующему. */
  function quickEnterScore(score) {
    if (!quick.active || !canEdit) {
      return;
    }
    if (typeof score !== "number" || score < 1 || score > MAX_SCORE) {
      return; // игнорируем значения вне допустимого диапазона
    }
    // Оценка сразу сохраняется в основном состоянии и синхронизируется.
    quickSetScore(quick.index, score);

    if (quick.index >= JURY_COUNT - 1) {
      // Последняя оценка — окно закрывается автоматически.
      closeQuick();
      return;
    }
    quick.index++;
    renderQuick();
  }

  /**
   * Вернуться к предыдущему члену жюри и очистить его оценку.
   * Повторные нажатия последовательно отменяют введённые оценки.
   */
  function quickBack() {
    if (!quick.active || !canEdit) {
      return;
    }
    if (quick.index > 0) {
      quick.index--;
    }
    quickSetScore(quick.index, null);
    renderQuick();
  }

  /** Перерисовать содержимое модального окна. */
  function renderQuick() {
    var team = state.teams[quick.teamIndex];
    var scores = team.contests[quick.contestId];
    quickTeam.textContent = team.name;
    quickContest.textContent = getContestTitle(quick.contestId);
    quickProgress.textContent = (quick.index + 1) + " из " + JURY_COUNT;
    quickJury.textContent = state.jury[quick.index] || "Жюри " + (quick.index + 1);

    quickSequence.innerHTML = "";
    for (var j = 0; j < JURY_COUNT; j++) {
      var hasValue = typeof scores[j] === "number";
      var chip = document.createElement("div");
      chip.className = "qseq" +
        (j === quick.index ? " is-current" : "") +
        (hasValue ? "" : " is-empty");

      var name = document.createElement("span");
      name.className = "qseq__name";
      name.textContent = state.jury[j] || "Жюри " + (j + 1);

      var value = document.createElement("span");
      value.className = "qseq__val";
      value.textContent = hasValue ? String(scores[j]) : "—";

      chip.appendChild(name);
      chip.appendChild(value);
      quickSequence.appendChild(chip);
    }
  }

  /** Построить цифровую панель (для сенсорных устройств). */
  function buildQuickPad() {
    quickPad.innerHTML = "";
    for (var score = 1; score <= MAX_SCORE; score++) {
      (function (value) {
        var btn = document.createElement("button");
        btn.type = "button";
        btn.className = "qpad__btn";
        btn.textContent = String(value);
        btn.setAttribute("aria-label", "Оценка " + value);
        btn.addEventListener("click", function () {
          quickEnterScore(value);
        });
        quickPad.appendChild(btn);
      })(score);
    }

    var backBtn = document.createElement("button");
    backBtn.type = "button";
    backBtn.className = "qpad__btn qpad__btn--back";
    backBtn.textContent = "⌫";
    backBtn.setAttribute("aria-label", "Назад к предыдущему члену жюри");
    backBtn.addEventListener("click", function () {
      quickBack();
    });
    quickPad.appendChild(backBtn);
  }

  // Обработка клавиатуры во время быстрого ввода.
  document.addEventListener("keydown", function (event) {
    if (!quick.active) {
      return;
    }
    if (event.ctrlKey || event.metaKey || event.altKey) {
      return;
    }
    // Игнорируем удержание клавиши (автоповтор).
    if (event.repeat) {
      return;
    }

    if (event.key === "Escape") {
      event.preventDefault();
      closeQuick();
      return;
    }
    if (event.key === "Backspace") {
      event.preventDefault();
      quickBack();
      return;
    }

    var digit = null;
    if (/^[1-9]$/.test(event.key)) {
      digit = Number(event.key);
    } else if (/^Numpad[1-9]$/.test(event.code)) {
      digit = Number(event.code.slice(6));
    }
    if (digit !== null) {
      event.preventDefault();
      quickEnterScore(digit); // значения > MAX_SCORE игнорируются внутри
    }
  });

  // Закрытие по кнопке и по фону (введённые оценки уже сохранены).
  quickClose.addEventListener("click", function () {
    closeQuick();
  });
  quickBackdrop.addEventListener("click", function () {
    closeQuick();
  });

  buildQuickPad();

  /* ------------------------- Уведомления и статусы -------------------------- */

  var noticeTimer = null;

  /**
   * Показать уведомление.
   * @param {string} message текст
   * @param {string} type "info" | "ok" | "error"
   * @param {boolean} autoHide скрыть через несколько секунд
   */
  function setNotice(message, type, autoHide) {
    if (!noticeEl) {
      return;
    }
    if (noticeTimer) {
      clearTimeout(noticeTimer);
      noticeTimer = null;
    }
    if (!message) {
      noticeEl.hidden = true;
      noticeEl.textContent = "";
      return;
    }
    noticeEl.hidden = false;
    noticeEl.textContent = message;
    noticeEl.className = "notice notice--" + (type || "info");
    if (autoHide) {
      noticeTimer = setTimeout(function () {
        noticeEl.hidden = true;
        noticeEl.textContent = "";
      }, 3000);
    }
  }

  /** Обновить индикатор подключения Realtime. */
  function setConnection(status, detail) {
    if (!connIndicator || !connText) {
      return;
    }
    connIndicator.className = "conn";
    if (status === "online") {
      connIndicator.classList.add("conn--online");
      connText.textContent = "Подключено к серверу";
    } else if (status === "connecting") {
      connIndicator.classList.add("conn--connecting");
      connText.textContent = "Подключение…";
    } else {
      connIndicator.classList.add("conn--error");
      connText.textContent = detail ? "Нет связи: " + detail : "Нет связи";
    }
  }

  /* ------------------------------ Изменения -------------------------------- */

  /**
   * Отметить состояние как изменённое и запланировать сохранение.
   * Вызывается только при наличии прав на редактирование.
   */
  function markDirty() {
    if (!canEdit) {
      return;
    }
    state.meta.updatedAt = nextTimestamp(state.meta.updatedAt);
    state.meta.clientId = clientId;
    scheduleSave();
  }

  /** Запланировать запись с антидребезгом. */
  function scheduleSave() {
    if (!canEdit) {
      return;
    }
    if (saveTimer) {
      clearTimeout(saveTimer);
    }
    saveTimer = setTimeout(function () {
      saveTimer = null;
      doSave();
    }, SAVE_DEBOUNCE_MS);
  }

  /**
   * Сохранить состояние в Supabase (public.game_state, id = 1).
   * Перед записью проверяем, не изменил ли запись кто-то другой
   * (защита от перезаписи при одновременном редактировании).
   */
  function doSave() {
    if (!canEdit) {
      return;
    }
    if (isSaving) {
      pendingSave = true;
      return;
    }

    var payload = buildPayload();
    var json = JSON.stringify(payload);
    if (json === lastSyncedJson) {
      return; // ничего не изменилось
    }

    isSaving = true;

    db
      .from("game_state")
      .select("state")
      .eq("id", ROW_ID)
      .single()
      .then(function (readResult) {
        var current = readResult && readResult.data ? readResult.data.state : null;
        var remoteMeta = current && current.meta ? current.meta : null;

        var remoteIsNewerFromOther =
          remoteMeta &&
          typeof remoteMeta.clientId === "string" &&
          remoteMeta.clientId !== clientId &&
          (Number(remoteMeta.updatedAt) || 0) > baseUpdatedAt;

        if (remoteIsNewerFromOther) {
          // Кто-то другой изменил данные после нашей последней синхронизации —
          // не перезаписываем, показываем актуальную версию.
          var normalized = normalizeState(current);
          if (normalized) {
            state = normalized;
            baseUpdatedAt = normalized.meta.updatedAt;
            lastSyncedJson = JSON.stringify(buildPayload());
            renderAll();
          }
          isSaving = false;
          setNotice(
            "Данные были изменены другим пользователем. Ваши правки не сохранены — загружена актуальная версия.",
            "error"
          );
          return null;
        }

        return db
          .from("game_state")
          .update({ state: payload })
          .eq("id", ROW_ID)
          .then(function (writeResult) {
            isSaving = false;
            if (writeResult && writeResult.error) {
              setNotice("Ошибка сохранения: " + writeResult.error.message, "error");
              return;
            }
            lastSyncedJson = json;
            if (state.meta.updatedAt > baseUpdatedAt) {
              baseUpdatedAt = state.meta.updatedAt;
            }
            setNotice("Сохранено", "ok", true);
            if (pendingSave) {
              pendingSave = false;
              scheduleSave();
            }
          });
      })
      .catch(function (error) {
        isSaving = false;
        setNotice("Ошибка сохранения: " + (error && error.message ? error.message : error), "error");
      });
  }

  /* ------------------------------- Realtime -------------------------------- */

  /**
   * Применить состояние, полученное по Realtime.
   * Игнорируем собственное эхо и устаревшие версии — это предотвращает
   * циклические обновления.
   */
  function handleRemote(rawState) {
    var normalized = normalizeState(rawState);
    if (!normalized) {
      return;
    }
    var meta = normalized.meta;

    // Собственное эхо от нашей записи — только синхронизируем метку.
    if (meta.clientId === clientId) {
      if (meta.updatedAt > baseUpdatedAt) {
        baseUpdatedAt = meta.updatedAt;
      }
      return;
    }

    // Устаревшая версия — игнорируем.
    if (meta.updatedAt <= state.meta.updatedAt) {
      return;
    }

    state = normalized;
    baseUpdatedAt = meta.updatedAt;
    lastSyncedJson = JSON.stringify(buildPayload());
    renderAll();
    // Если открыт быстрый ввод, обновить и его содержимое.
    if (quick.active) {
      renderQuick();
    }
    setNotice("Данные обновлены другим пользователем.", "info", true);
  }

  /** Подписаться на изменения записи game_state (id = 1). */
  function subscribeRealtime() {
    setConnection("connecting");
    db
      .channel("game_state_changes")
      .on(
        "postgres_changes",
        {
          event: "UPDATE",
          schema: "public",
          table: "game_state",
          filter: "id=eq." + ROW_ID
        },
        function (payload) {
          if (payload && payload.new && payload.new.state) {
            handleRemote(payload.new.state);
          }
        }
      )
      .subscribe(function (status, error) {
        if (status === "SUBSCRIBED") {
          setConnection("online");
        } else if (status === "CHANNEL_ERROR") {
          setConnection("error", error && error.message ? error.message : "channel error");
        } else if (status === "TIMED_OUT") {
          setConnection("error", "таймаут");
        } else if (status === "CLOSED") {
          setConnection("error", "соединение закрыто");
        }
      });
  }

  /* -------------------------- Загрузка из Supabase ------------------------- */

  /** Загрузить состояние из БД. Первоначальное тестовое содержимое игнорируется. */
  function loadInitial() {
    return db
      .from("game_state")
      .select("state")
      .eq("id", ROW_ID)
      .single()
      .then(function (result) {
        if (result && result.error) {
          setNotice("Не удалось загрузить данные: " + result.error.message, "error");
          return;
        }
        var raw = result && result.data ? result.data.state : null;
        var normalized = normalizeState(raw);
        if (normalized) {
          // Применяем только если загруженная версия не старше уже известной
          // (защита от гонки с Realtime-обновлением, пришедшим раньше ответа).
          if (normalized.meta.updatedAt >= state.meta.updatedAt) {
            state = normalized;
            baseUpdatedAt = normalized.meta.updatedAt;
            lastSyncedJson = JSON.stringify(buildPayload());
          }
        } else {
          // Тестовое/некорректное содержимое: показываем значения по умолчанию,
          // но НЕ записываем их — запись обновится только при правке пользователем.
          state = createInitialState();
          baseUpdatedAt = 0;
          lastSyncedJson = null;
          setNotice("Данные ещё не заполнены. Войдите, чтобы внести оценки.", "info");
        }

        // Перерисовать интерфейс загруженными данными независимо от авторизации:
        // иначе гость видит пустые значения до первого Realtime-события.
        renderAll();
      })
      .catch(function (error) {
        setNotice("Не удалось загрузить данные: " + (error && error.message ? error.message : error), "error");
      });
  }

  /* ------------------------------- Авторизация ----------------------------- */

  /** Применить сессию: переключить интерфейс между правкой и просмотром. */
  function applySession(newSession) {
    session = newSession || null;
    canEdit = !!session;

    if (canEdit) {
      loginForm.hidden = true;
      authUser.hidden = false;
      userEmail.textContent = session.user && session.user.email ? session.user.email : "пользователь";
    } else {
      loginForm.hidden = false;
      authUser.hidden = true;
      userEmail.textContent = "";
    }

    // Перерисовать таблицы, чтобы обновить доступность полей ввода.
    renderAll();
  }

  function initAuth() {
    db.auth.getSession().then(function (result) {
      var active = result && result.data ? result.data.session : null;
      applySession(active);
    });

    db.auth.onAuthStateChange(function (_event, newSession) {
      applySession(newSession);
    });
  }

  loginForm.addEventListener("submit", function (event) {
    event.preventDefault();
    if (!emailInput.value.trim() || !passwordInput.value) {
      setNotice("Введите email и пароль.", "error");
      return;
    }
    setNotice("Вход…", "info", true);
    db.auth
      .signInWithPassword({
        email: emailInput.value.trim(),
        password: passwordInput.value
      })
      .then(function (result) {
        if (result && result.error) {
          setNotice("Ошибка входа: " + result.error.message, "error");
          return;
        }
        passwordInput.value = "";
        setNotice("Вы вошли как " + (result.data.user ? result.data.user.email : ""), "ok", true);
      })
      .catch(function (error) {
        setNotice("Ошибка входа: " + (error && error.message ? error.message : error), "error");
      });
  });

  logoutBtn.addEventListener("click", function () {
    // Перед выходом сохраняем несохранённые правки.
    if (saveTimer) {
      clearTimeout(saveTimer);
      saveTimer = null;
    }
    var flush = (jsonHasPending()) ? doSave() : Promise.resolve();
    Promise.resolve(flush)
      .catch(function () { /* ошибка уже показана в doSave */ })
      .then(function () {
        return db.auth.signOut();
      })
      .then(function () {
        setNotice("Вы вышли из аккаунта. Режим просмотра.", "info", true);
      });
  });

  /** Есть ли несохранённые изменения относительно последней синхронизации. */
  function jsonHasPending() {
    return canEdit && JSON.stringify(buildPayload()) !== lastSyncedJson;
  }

  /* ------------------------------ Сброс данных ----------------------------- */

  /** Сброс всех оценок и названий команд (с сохранением в БД). */
  function resetAll() {
    if (!canEdit) {
      return;
    }
    if (quick.active) {
      closeQuick();
    }
    state = createInitialState();
    state.meta.updatedAt = nextTimestamp(state.meta.updatedAt);
    state.meta.clientId = clientId;
    scheduleSave();
    renderAll();
  }

  resetBtn.addEventListener("click", resetAll);

  // Сохранение несохранённых правок при уходе со страницы (best effort).
  window.addEventListener("beforeunload", function () {
    if (jsonHasPending()) {
      doSave();
    }
  });
  window.addEventListener("pagehide", function () {
    if (jsonHasPending()) {
      doSave();
    }
  });
  document.addEventListener("visibilitychange", function () {
    if (document.visibilityState === "hidden" && jsonHasPending()) {
      doSave();
    }
  });

  /* ------------------------------- Запуск ---------------------------------- */

  renderStandingsHeader();
  renderAll();

  initAuth();
  loadInitial();
  subscribeRealtime();
})();
