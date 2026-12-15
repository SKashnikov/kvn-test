/**
 * КВН — подсчёт оценок.
 * 4 команды, 5 членов жюри, 3 конкурса (Приветствие, Разминка, Музыкальный),
 * оценка по 5-балльной шкале. Средние баллы и общая турнирная таблица
 * считаются автоматически, данные сохраняются в localStorage.
 */
(function () {
  "use strict";

  var TEAM_COUNT = 4;
  var JURY_COUNT = 5;
  var MAX_SCORE = 5;
  var STORAGE_KEY = "kvn-scores-v1";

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

  var contestTabs = document.getElementById("contestTabs");
  var scoreGrid = document.getElementById("scoreGrid");
  var scoreBody = document.getElementById("scoreBody");
  var standingsHead = document.getElementById("standingsHead");
  var standingsBody = document.getElementById("standingsBody");
  var resetBtn = document.getElementById("resetBtn");
  var statusLine = document.getElementById("statusLine");

  var state = createInitialState();

  /* ----------------------------- Состояние ------------------------------ */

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
    return { teams: teams, activeContest: CONTESTS[0].id };
  }

  /** Привести загруженные данные к актуальной структуре. */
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
    return { teams: teams, activeContest: CONTESTS[0].id };
  }

  /* ---------------------------- localStorage ---------------------------- */

  /** Сохранить состояние в localStorage. */
  function save() {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify({ teams: state.teams }));
    } catch (error) {
      /* localStorage может быть недоступен (приватный режим и т.п.) */
    }
  }

  /** Загрузить состояние из localStorage (или null). */
  function load() {
    try {
      var raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) {
        return null;
      }
      return normalizeState(JSON.parse(raw));
    } catch (error) {
      return null;
    }
  }

  /* ------------------------------ Расчёты ------------------------------- */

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

  /** Средний балл команды за конкретный конкурс. */
  function contestAverage(team, contestId) {
    return averageOfScores(team.contests[contestId]);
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

  /* ------------------------------ Отрисовка ----------------------------- */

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

    select.addEventListener("change", function () {
      var parsed = select.value === "" ? null : Number(select.value);
      state.teams[teamIndex].contests[contestId][juryIndex] = parsed;
      updateSelectEmptyState(select, parsed);
      save();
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

  /** Построить заголовок таблицы оценок (столбцы жюри). */
  function renderHeader() {
    var headRow = scoreGrid.querySelector("thead tr");
    var cells = Array.prototype.slice.call(headRow.children);
    cells.forEach(function (cell) {
      if (
        !cell.classList.contains("grid__team-col") &&
        !cell.classList.contains("grid__avg-col")
      ) {
        headRow.removeChild(cell);
      }
    });

    var avgHeader = headRow.querySelector(".grid__avg-col");
    for (var j = 0; j < JURY_COUNT; j++) {
      var th = document.createElement("th");
      th.textContent = "Жюри " + (j + 1);
      headRow.insertBefore(th, avgHeader);
    }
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
      input.setAttribute("aria-label", "Название команды " + (teamIndex + 1));
      input.addEventListener("input", function () {
        state.teams[teamIndex].name = input.value;
        save();
        renderStandings();
      });
      input.addEventListener("blur", function () {
        if (input.value.trim() === "") {
          input.value = "Команда " + (teamIndex + 1);
          state.teams[teamIndex].name = input.value;
          save();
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
      statusLine.textContent = "Заполните оценки жюри — таблица обновится автоматически.";
      return;
    }
    var leader = rows[0];
    statusLine.textContent =
      "Лидер: " + leader.name + " — итог " + formatValue(leader.total) + " балла.";
  }

  /** Сброс всех оценок и названий команд (с очисткой localStorage). */
  function resetAll() {
    state = createInitialState();
    try {
      localStorage.removeItem(STORAGE_KEY);
    } catch (error) {
      /* ignore */
    }
    renderTabs();
    renderScoreTable();
    renderStandings();
  }

  resetBtn.addEventListener("click", resetAll);

  // Сохранение при закрытии и обновлении страницы.
  window.addEventListener("beforeunload", save);
  window.addEventListener("pagehide", save);
  document.addEventListener("visibilitychange", function () {
    if (document.visibilityState === "hidden") {
      save();
    }
  });

  /* ------------------------------- Запуск ------------------------------- */

  var loaded = load();
  if (loaded) {
    state = loaded;
  }

  renderHeader();
  renderStandingsHeader();
  renderTabs();
  renderScoreTable();
  renderStandings();
})();
